#!/usr/bin/env node
/**
 * cs-stats-mcp: an MCP server for the Leetify public CS2 API.
 *
 *   stdio (default):  npx cs-stats-mcp
 *   HTTP:             MCP_TRANSPORT=http npx cs-stats-mcp   →  POST http://HOST:PORT/mcp
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConfig, type Config } from "./config.js";
import { LeetifyClient } from "./leetify.js";
import { registerTools } from "./tools.js";
import { UNITS_GUIDE } from "./units.js";

const VERSION = "0.1.0";

function instructions(config: Config): string {
  const who =
    config.mode === "multi"
      ? "This is a shared instance: there is no main player, so every player tool needs an explicit player. If the user asks about \"me\" or \"my stats\", ask for their Steam64 ID or profile link."
      : config.defaultPlayer
        ? `When no player is given, the configured main player ("me") is used.${config.allowOtherPlayers ? "" : " Only the main player can be looked up."}`
        : "No main player is configured, so pass a player to every player tool.";
  return `Counter-Strike 2 stats from Leetify.
Players are identified by Steam64 ID (17 digits starting with 7656119), Leetify user ID or profile URL. ${who}
Prefer the small tools (get_adr, get_kd, get_headshot_rate, get_win_rate, get_leetify_rating, get_ranks, get_ratings, get_stats_summary, get_map_stats, get_last_match) for focused questions; use get_match_history / get_match with full=true only when detailed per-player data is needed.
Per-match data covers the player's last 100 matches.
Leetify's developer guidelines apply to how you present results: credit the data with "Data Provided by Leetify", include the "View on Leetify" link that comes with each result, keep Leetify's metric names and scales (e.g. Aim 72 is a 0-100 score, not "72%"), and don't present your own re-calculations as Leetify's numbers.
${UNITS_GUIDE}`;
}

/** @param clientKey multi mode only: the Leetify key a client sent with its request. */
function buildServer(config: Config, clientKey?: string): McpServer {
  const server = new McpServer({ name: "cs-stats-mcp", version: VERSION }, { instructions: instructions(config) });
  registerTools(server, {
    client: new LeetifyClient({
      // Multi mode: a client's own key is preferred, which spreads any rate limit across users.
      apiKey: config.mode === "multi" ? (clientKey ?? config.apiKey) : config.apiKey,
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      cacheTtlMs: config.cacheTtlMs,
    }),
    mode: config.mode,
    defaultPlayer: config.mode === "single" ? config.defaultPlayer : undefined,
    allowOtherPlayers: config.allowOtherPlayers,
  });
  return server;
}

const log = (...args: unknown[]) => console.error("[cs-stats-mcp]", ...args); // stdout belongs to the stdio transport

async function runStdio(config: Config) {
  if (!config.apiKey) log("warning: LEETIFY_API_KEY is not set; the Leetify API will reject requests.");
  log(`mode: ${config.mode}${config.defaultPlayer ? `, main player ${config.defaultPlayer}` : ""}`);
  await buildServer(config).connect(new StdioServerTransport());
}

function runHttp(config: Config) {
  if (config.mode === "single" && !config.apiKey) {
    throw new Error("LEETIFY_API_KEY is required in single mode. For a shared instance where clients bring their own key, set LEETIFY_MODE=multi.");
  }
  if (!config.authToken) {
    log(
      config.mode === "single"
        ? "warning: MCP_AUTH_TOKEN is not set; anyone who can reach this port can use your Leetify API key."
        : "note: MCP_AUTH_TOKEN is not set; this is a public instance.",
    );
  }
  log(`mode: ${config.mode}${config.defaultPlayer ? `, main player ${config.defaultPlayer}` : ""}`);

  const http = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path === "/health" || path === "/healthz") return json(res, 200, { status: "ok", version: VERSION });
    if (path !== "/mcp") return json(res, 404, { error: "Not found. The MCP endpoint is /mcp." });

    if (config.authToken && !authorized(req, config.authToken)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="cs-stats-mcp"');
      return json(res, 401, { error: "Missing or invalid bearer token." });
    }

    // Stateless mode: only POST carries JSON-RPC; no server-initiated streams or sessions.
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return json(res, 405, rpcError("Method not allowed. This server is stateless; use POST."));
    }

    let body: unknown;
    try {
      body = await readJson(req);
    } catch (e) {
      return json(res, 400, rpcError(`Invalid request body: ${e instanceof Error ? e.message : e}`, -32700));
    }

    // Single mode ignores client headers entirely: the owner's key and main player can't be overridden.
    const clientKey = config.mode === "multi" ? header(req, "x-leetify-api-key") : undefined;
    if (!config.apiKey && !clientKey) {
      return json(res, 401, rpcError("This instance has no shared Leetify API key. Send your own in the X-Leetify-Api-Key header (get one at https://leetify.com/app/developer)."));
    }

    const server = buildServer(config, clientKey);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch (e) {
      log("request failed:", e);
      if (!res.headersSent) json(res, 500, rpcError("Internal server error", -32603));
    }
  });

  http.listen(config.port, config.host, () => log(`listening on http://${config.host}:${config.port}/mcp`));
  const stop = () => http.close(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────

function header(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s || undefined;
}

function authorized(req: IncomingMessage, token: string): boolean {
  const given = header(req, "authorization")?.replace(/^Bearer\s+/i, "") ?? "";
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
  if (config.transport === "http") runHttp(config);
  else await runStdio(config);
} catch (e) {
  log(e instanceof Error ? e.message : e);
  process.exit(1);
}
