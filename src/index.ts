#!/usr/bin/env node
/**
 * cs-stats-mcp: an MCP server for the Leetify public CS2 API.
 *
 *   stdio (default):  npx cs-stats-mcp
 *   HTTP:             MCP_TRANSPORT=http npx cs-stats-mcp   →  http://HOST:PORT/mcp (Streamable HTTP)
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { loadConfig, type Config } from "./config.js";
import { LeetifyClient } from "./leetify.js";
import { InternalClient } from "./internal.js";
import { configuredFaceit, registerTools } from "./tools.js";
import { EloStore, startEloPolling } from "./faceit.js";
import { UNITS_GUIDE } from "./units.js";
import { ROUND_GUIDE } from "./guide.js";

const VERSION: string = createRequire(import.meta.url)("../package.json").version;

function instructions(config: Config): string {
  const who = config.defaultPlayer
    ? `When no player is given, the configured player ("me") is used.${config.allowOtherPlayers ? "" : " Only that player can be looked up."}`
    : 'The server does not know who "me" is yet. When the user asks about themselves ("my stats", "my last match") and hasn\'t said who they are, ask for their Steam custom URL name (from steamcommunity.com/id/<name>) or Steam64 ID, then call set_context once; after that, tools default to that player for the rest of the session.';
  return `Counter-Strike 2 stats from Leetify.
Players are identified by Steam64 ID (17 digits starting with 7656119), Leetify user ID, Steam/Leetify profile URL or Steam custom URL name. ${who}
Prefer the small tools (get_adr, get_kd, get_headshot_rate, get_win_rate, get_leetify_rating, get_ranks, get_ratings, get_stats_summary, get_map_stats, get_last_match) for focused questions; use get_match_history / get_match with full=true only when detailed per-player data is needed.
Per-match data covers the player's last 100 matches.
${unofficialNote(config)}
Leetify's developer guidelines apply to how you present results: credit the data with "Data Provided by Leetify", include the "View on Leetify" link that comes with each result, keep Leetify's metric names and scales (e.g. Aim 72 is a 0-100 score, not "72%"), and don't present your own re-calculations as Leetify's numbers.
${UNITS_GUIDE}`;
}

function unofficialNote(config: Config): string {
  if (!config.unofficial) {
    return "Some tools are listed as turned off (best ranks of all time, skill breakdown with crosshair placement, extended match details, clutches, opening duels, highlights, all-time teammates, progress reports, annual recaps, filtered stats…). They use undocumented internal Leetify endpoints and only work if the server operator sets LEETIFY_UNOFFICIAL=true. When the user asks for such data, tell them that, and that these endpoints are outside Leetify's official API.";
  }
  const login = config.sessionToken
    ? " The login tools (get_filtered_stats, get_round_situations, get_map_overview, get_map_details, get_position_stats, get_pro_flashes, get_flash_stats, get_stat_details, get_match_kill_timeline, get_match_journal, get_spray_control, get_period_comparison, get_weapon_stats, get_head_to_head, get_match_vs_average, get_achievements, get_duel_trends, get_gear, get_match_replay, get_club, get_focus_areas, search_players, get_account_match_history, get_all_matches, get_rank_progression, get_premier_season_matches, get_faceit_season_matches, get_sessions) read the configured player's own Leetify account."
    : " The login tools (filtered stats, spray control, period comparison, weapons, map details, kills per callout, pro flash lineups, flashes, per-weapon aim stats, kill timelines, post-match journal, club, focus areas, sessions, player search…) are off: they need a personal instance with LEETIFY_STEAM64_ID and LEETIFY_SESSION_TOKEN.";
  return `Unofficial tools are on: they use Leetify's undocumented internal API and may break when Leetify changes it; if one fails, fall back to the official tools.${login}
Player positions are available: get_round_frames (game_id, round) returns Leetify's 2D replay frame by frame in CS2 world coordinates (players, kills, shots, grenade flights, smokes, flashes, HEs, molotovs, the bomb). Narrow it down with per_second, from_s/to_s, player or include: a whole round at full detail is several MB. To name places, call get_map_callouts for the map and match the coordinates to the callout areas yourself. likely_shooter and likely_thrower are hints computed by the server, not Leetify data. For a ready-made story of a round with places use get_round_recap.
${ROUND_GUIDE}`;
}

/** @param clientKey the Leetify key the client sent when opening its session; it takes precedence over the server's. */
function buildServer(config: Config, clientKey?: string, faceit?: EloStore): McpServer {
  const server = new McpServer({ name: "cs-stats-mcp", version: VERSION }, { instructions: instructions(config) });
  registerTools(server, {
    client: new LeetifyClient({
      apiKey: clientKey ?? config.apiKey,
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      cacheTtlMs: config.cacheTtlMs,
    }),
    keySource: clientKey ? "client" : "server",
    defaultPlayer: config.defaultPlayer,
    allowOtherPlayers: config.allowOtherPlayers,
    internal: config.unofficial
      ? new InternalClient({ baseUrl: config.internalBaseUrl, timeoutMs: config.timeoutMs, cacheTtlMs: config.cacheTtlMs, sessionToken: config.sessionToken, calloutsUrl: config.calloutsUrl, mapDataUrl: config.mapDataUrl, navMeshUrl: config.navMeshUrl })
      : undefined,
    faceit,
  });
  return server;
}

const log = (...args: unknown[]) => console.error("[cs-stats-mcp]", ...args); // stdout belongs to the stdio transport

async function runStdio(config: Config, faceit?: EloStore) {
  log(describe(config));
  await buildServer(config, undefined, faceit).connect(new StdioServerTransport());
}

interface Session {
  server: McpServer;
  transport: StreamableHTTPServerTransport;
  lastSeen: number;
}

const SESSION_IDLE_MS = 30 * 60 * 1000;

function runHttp(config: Config, faceit?: EloStore) {
  if (!config.authToken) {
    log(
      config.apiKey
        ? "warning: MCP_AUTH_TOKEN is not set; anyone who can reach this port can use your Leetify API key."
        : "note: MCP_AUTH_TOKEN is not set; anyone can connect with their own Leetify key.",
    );
  }
  log(describe(config));

  // One MCP session per client; it holds that client's server instance, and with it
  // the player set via set_context. Sessions live in memory and expire when idle.
  const sessions = new Map<string, Session>();
  const sweep = setInterval(() => {
    const cutoff = Date.now() - SESSION_IDLE_MS;
    for (const [id, s] of sessions) if (s.lastSeen < cutoff) void s.transport.close();
  }, 60_000);
  sweep.unref();

  const http = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path === "/health" || path === "/healthz") return json(res, 200, { status: "ok", version: VERSION, sessions: sessions.size });
    if (path !== "/mcp") return json(res, 404, { error: "Not found. The MCP endpoint is /mcp." });

    if (config.authToken && !authorized(req, url, config.authToken)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="cs-stats-mcp"');
      return json(res, 401, { error: "Missing or invalid token (Authorization: Bearer <token>, or ?token=<token> in the URL)." });
    }

    try {
      const sessionId = header(req, "mcp-session-id");
      const existing = sessionId ? sessions.get(sessionId) : undefined;

      if (req.method === "POST") {
        let body: unknown;
        try {
          body = await readJson(req);
        } catch (e) {
          return json(res, 400, rpcError(`Invalid request body: ${e instanceof Error ? e.message : e}`, -32700));
        }

        if (existing) {
          existing.lastSeen = Date.now();
          return await existing.transport.handleRequest(req, res, body);
        }
        if (sessionId) return json(res, 404, rpcError("Session not found or expired. Start a new session."));
        if (!isInitializeRequest(body)) return json(res, 400, rpcError("No session. Send an initialize request first."));

        // A key sent by the client takes precedence: every Leetify key reads the same public
        // data, so this only moves the requests onto the client's own rate limit. Header, or
        // URL parameter for clients that can't set headers (e.g. custom connectors in chat apps).
        const clientKey = header(req, "x-leetify-api-key") ?? param(url, "leetify_key");
        if (!config.apiKey && !clientKey) {
          return json(res, 401, rpcError("Send your Leetify API key in the X-Leetify-Api-Key header or as ?leetify_key=<key> in the URL (get one at https://leetify.com/app/developer)."));
        }

        const server = buildServer(config, clientKey, faceit);
        const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            sessions.set(id, { server, transport, lastSeen: Date.now() });
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) sessions.delete(transport.sessionId);
          void server.close();
        };
        await server.connect(transport);
        return await transport.handleRequest(req, res, body);
      }

      // GET opens the server-to-client stream, DELETE ends the session.
      if (req.method === "GET" || req.method === "DELETE") {
        if (!existing) return json(res, sessionId ? 404 : 400, rpcError("Unknown or missing Mcp-Session-Id."));
        existing.lastSeen = Date.now();
        return await existing.transport.handleRequest(req, res);
      }

      res.setHeader("Allow", "GET, POST, DELETE");
      return json(res, 405, rpcError("Method not allowed."));
    } catch (e) {
      log("request failed:", e);
      if (!res.headersSent) json(res, 500, rpcError("Internal server error", -32603));
    }
  });

  http.listen(config.port, config.host, () => log(`listening on http://${config.host}:${config.port}/mcp`));
  const stop = () => {
    for (const s of sessions.values()) void s.transport.close();
    http.close(() => process.exit(0));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

function describe(config: Config): string {
  const key = config.apiKey ? "Leetify key from config (clients may send their own)" : "clients bring their own Leetify key";
  const me = config.defaultPlayer ? `"me" = ${config.defaultPlayer}` : '"me" set per session via set_context';
  const extra = config.unofficial ? `; unofficial tools on${config.sessionToken ? " (with login)" : ""}` : "";
  const poll = config.faceitPollMinutes > 0 && config.defaultPlayer && (config.apiKey || config.unofficial) ? `, checked every ${config.faceitPollMinutes} min` : "";
  const faceit = config.faceitEloDb ? `; FACEIT Elo tracking in ${config.faceitEloDb}${poll}` : "";
  return `${key}; ${me}${extra}${faceit}`;
}

/** The hourly background check of the configured player's FACEIT Elo, where it can run. */
function pollFaceit(config: Config, store: EloStore) {
  // Without a server key only the internal API can tell the Elo; without a configured player there is nobody to check.
  if (config.faceitPollMinutes <= 0 || !(config.apiKey || config.unofficial)) return;
  const f = configuredFaceit({
    faceit: store,
    defaultPlayer: config.defaultPlayer,
    client: new LeetifyClient({ apiKey: config.apiKey, baseUrl: config.baseUrl, timeoutMs: config.timeoutMs, cacheTtlMs: 0 }),
    internal: config.unofficial ? new InternalClient({ baseUrl: config.internalBaseUrl, timeoutMs: config.timeoutMs, cacheTtlMs: 0, sessionToken: config.sessionToken }) : undefined,
  });
  if (f) startEloPolling(f, config.faceitPollMinutes * 60_000, log);
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s || undefined;
}

function param(url: URL, name: string): string | undefined {
  return url.searchParams.get(name)?.trim() || undefined;
}

function authorized(req: IncomingMessage, url: URL, token: string): boolean {
  const given = header(req, "authorization")?.replace(/^Bearer\s+/i, "") ?? param(url, "token") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readJson(req: IncomingMessage, limit = 1_000_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function json(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
}

function rpcError(message: string, code = -32000) {
  return { jsonrpc: "2.0", error: { code, message }, id: null };
}

// ── Main ─────────────────────────────────────────────────────────────────────

try {
  const config = loadConfig();
  const faceit = config.faceitEloDb ? await EloStore.open(config.faceitEloDb) : undefined;
  if (faceit) pollFaceit(config, faceit);
  if (config.transport === "http") runHttp(config, faceit);
  else await runStdio(config, faceit);
} catch (e) {
  log(e instanceof Error ? e.message : e);
  process.exit(1);
}
