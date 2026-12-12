/**
 * Configuration, read from environment variables.
 *
 * Everything is optional so the same build works as a local stdio server
 * (`npx cs-stats-mcp`) and as a self-hosted HTTP server (Docker).
 */

/**
 * - solo: run by one person for themselves (npx, or their own instance). The
 *   Leetify key and, optionally, the player ("me") come from the config;
 *   client headers are ignored.
 * - hosted: an endpoint provided for others. It has no key and no player of
 *   its own: every client sends its own key (X-Leetify-Api-Key) and tells the
 *   server who it is with set_my_player, which lasts for the session.
 */
export type Mode = "solo" | "hosted";

export interface Config {
  mode: Mode;
  /** Solo mode only: Leetify public API key. In hosted mode clients send their own via `X-Leetify-Api-Key`. */
  apiKey?: string;
  /** Solo mode only: the player ("me") used whenever a tool is called without a player. */
  defaultPlayer?: string;
  /** Solo mode only: when false, only the configured player can be looked up. */
  allowOtherPlayers: boolean;
  baseUrl: string;
  timeoutMs: number;
  cacheTtlMs: number;
  transport: "stdio" | "http";
  host: string;
  port: number;
  /** Bearer token required by the HTTP endpoint. Strongly recommended when exposed publicly. */
  authToken?: string;
}

function str(name: string): string | undefined {
  const v = process.env[name]?.trim();
  return v ? v : undefined;
}

function bool(name: string, fallback: boolean): boolean {
  const v = str(name)?.toLowerCase();
  if (v === undefined) return fallback;
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`${name} must be true or false, got "${process.env[name]}"`);
}

function int(name: string, fallback: number): number {
  const v = str(name);
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number, got "${v}"`);
  return n;
}

/** Leetify's developer guidelines allow temporary caching of API responses for at most 8 hours. */
const MAX_CACHE_TTL_SECONDS = 8 * 60 * 60;

function cacheTtl(): number {
  const ttl = int("LEETIFY_CACHE_TTL_SECONDS", 60);
  if (ttl > MAX_CACHE_TTL_SECONDS) {
    throw new Error(`LEETIFY_CACHE_TTL_SECONDS may be at most ${MAX_CACHE_TTL_SECONDS} (8 hours, per Leetify's developer guidelines), got ${ttl}.`);
  }
  return ttl;
}

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const transportArg = argv.find((a) => a.startsWith("--transport="))?.split("=")[1];
  const transport = (transportArg ?? str("MCP_TRANSPORT") ?? (argv.includes("--http") ? "http" : "stdio")).toLowerCase();
  if (transport !== "stdio" && transport !== "http") {
    throw new Error(`MCP_TRANSPORT must be "stdio" or "http", got "${transport}"`);
  }

  const mode = (str("LEETIFY_MODE") ?? "solo").toLowerCase();
  if (mode !== "solo" && mode !== "hosted") throw new Error(`LEETIFY_MODE must be "solo" or "hosted", got "${mode}"`);

  const defaultPlayer = str("LEETIFY_STEAM64_ID") ?? str("LEETIFY_DEFAULT_PLAYER");
  const allowOtherPlayers = bool("LEETIFY_ALLOW_OTHER_PLAYERS", true);
  if (mode === "hosted") {
    if (str("LEETIFY_API_KEY")) {
      throw new Error("LEETIFY_API_KEY cannot be set with LEETIFY_MODE=hosted: a hosted instance has no key of its own, every client sends theirs in X-Leetify-Api-Key. Remove it, or use solo mode.");
    }
    if (defaultPlayer) {
      throw new Error("LEETIFY_STEAM64_ID cannot be set with LEETIFY_MODE=hosted: a hosted instance doesn't know who its users are; they use set_my_player. Remove it, or use solo mode.");
    }
    if (!allowOtherPlayers) throw new Error("LEETIFY_ALLOW_OTHER_PLAYERS=false only works in solo mode.");
    if (transport !== "http") throw new Error("LEETIFY_MODE=hosted needs MCP_TRANSPORT=http: clients send their Leetify key as an HTTP header.");
  }
  if (!allowOtherPlayers && !defaultPlayer) {
    throw new Error("LEETIFY_ALLOW_OTHER_PLAYERS=false needs LEETIFY_STEAM64_ID: otherwise no player could be looked up.");
  }

  return {
    mode,
    apiKey: str("LEETIFY_API_KEY"),
    defaultPlayer,
    allowOtherPlayers,
    baseUrl: (str("LEETIFY_API_BASE_URL") ?? "https://api-public.cs-prod.leetify.com").replace(/\/+$/, ""),
    timeoutMs: int("LEETIFY_TIMEOUT_MS", 15_000),
    cacheTtlMs: cacheTtl() * 1000,
    transport,
    host: str("HOST") ?? "127.0.0.1",
    port: int("PORT", 3000),
    authToken: str("MCP_AUTH_TOKEN"),
  };
}
