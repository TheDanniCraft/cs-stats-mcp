#!/usr/bin/env node
/**
 * leetify-mcp: an MCP server for the Leetify public CS2 API.
 *
 *   stdio (default):  npx leetify-mcp
 *   HTTP:             MCP_TRANSPORT=http npx leetify-mcp   →  POST http://HOST:PORT/mcp
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConfig, type Config } from "./config.js";
import { LeetifyClient } from "./leetify.js";
import { registerTools } from "./tools.js";

const VERSION = "0.1.0";

const INSTRUCTIONS = `Counter-Strike 2 stats from Leetify.
Players are identified by Steam64 ID (17 digits starting with 7656119), Leetify user ID or profile URL; when no player is given, the configured main player ("me") is used.
Prefer the small tools (get_adr, get_kd, get_headshot_rate, get_win_rate, get_leetify_rating, get_ranks, get_ratings, get_stats_summary, get_map_stats, get_last_match) for focused questions; use get_match_history / get_match with full=true only when detailed per-player data is needed.
Per-match data covers the player's last 100 matches.`;

function buildServer(config: Config, overrides: { apiKey?: string; defaultPlayer?: string } = {}): McpServer {
  const server = new McpServer({ name: "leetify-mcp", version: VERSION }, { instructions: INSTRUCTIONS });
  registerTools(server, {
    client: new LeetifyClient({
      apiKey: config.apiKey ?? overrides.apiKey, // server config always wins over client headers
      baseUrl: config.baseUrl,
      timeoutMs: config.timeoutMs,
      cacheTtlMs: config.cacheTtlMs,
    }),
    defaultPlayer: config.defaultPlayer ?? overrides.defaultPlayer,
    allowOtherPlayers: config.allowOtherPlayers,
  });
  return server;
}

const log = (...args: unknown[]) => console.error("[leetify-mcp]", ...args); // stdout belongs to the stdio transport

async function runStdio(config: Config) {
  if (!config.apiKey) log("warning: LEETIFY_API_KEY is not set; the Leetify API will reject requests.");
  await buildServer(config).connect(new StdioServerTransport());
}

function runHttp(config: Config) {
  if (!config.authToken) log("warning: MCP_AUTH_TOKEN is not set; anyone who can reach this port can use the server.");

  const http = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;

    if (path === "/health" || path === "/healthz") return json(res, 200, { status: "ok", version: VERSION });
    if (path !== "/mcp") return json(res, 404, { error: "Not found. The MCP endpoint is /mcp." });

    if (config.authToken && !authorized(req, config.authToken)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="leetify-mcp"');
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

    const overrides = config.allowClientHeaders
      ? { apiKey: header(req, "x-leetify-api-key"), defaultPlayer: header(req, "x-leetify-player") }
      : {};
    if (!config.apiKey && !overrides.apiKey) {
      return json(res, 400, rpcError("No Leetify API key configured. Set LEETIFY_API_KEY on the server or send X-Leetify-Api-Key (needs MCP_ALLOW_CLIENT_HEADERS=true)."));
    }

    const server = buildServer(config, overrides);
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
