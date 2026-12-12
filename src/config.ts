/**
 * Configuration, read from environment variables.
 *
 * Everything is optional so the same build works as a local stdio server
 * (`npx leetify-mcp`) and as a self-hosted HTTP server (Docker).
 */

export interface Config {
  /** Leetify public API key. In HTTP mode it may instead come from the `X-Leetify-Api-Key` request header. */
  apiKey?: string;
  /** Steam64 ID (or Leetify user ID) used whenever a tool is called without a player. */
  defaultPlayer?: string;
  /** When false, only the default player can be looked up ("solo mode"). */
  allowOtherPlayers: boolean;
  baseUrl: string;
  timeoutMs: number;
  cacheTtlMs: number;
  transport: "stdio" | "http";
  host: string;
  port: number;
  /** Bearer token required by the HTTP endpoint. Strongly recommended when exposed publicly. */
  authToken?: string;
  /** In HTTP mode: accept `X-Leetify-Api-Key` / `X-Leetify-Player` headers from clients. */
  allowClientHeaders: boolean;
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

export function loadConfig(argv: string[] = process.argv.slice(2)): Config {
  const transportArg = argv.find((a) => a.startsWith("--transport="))?.split("=")[1];
  const transport = (transportArg ?? str("MCP_TRANSPORT") ?? (argv.includes("--http") ? "http" : "stdio")).toLowerCase();
  if (transport !== "stdio" && transport !== "http") {
    throw new Error(`MCP_TRANSPORT must be "stdio" or "http", got "${transport}"`);
  }

  return {
    apiKey: str("LEETIFY_API_KEY"),
    defaultPlayer: str("LEETIFY_STEAM64_ID") ?? str("LEETIFY_DEFAULT_PLAYER"),
    allowOtherPlayers: bool("LEETIFY_ALLOW_OTHER_PLAYERS", true),
    baseUrl: (str("LEETIFY_API_BASE_URL") ?? "https://api-public.cs-prod.leetify.com").replace(/\/+$/, ""),
    timeoutMs: int("LEETIFY_TIMEOUT_MS", 15_000),
    cacheTtlMs: int("LEETIFY_CACHE_TTL_SECONDS", 60) * 1000,
    transport,
    host: str("HOST") ?? "127.0.0.1",
    port: int("PORT", 3000),
    authToken: str("MCP_AUTH_TOKEN"),
    allowClientHeaders: bool("MCP_ALLOW_CLIENT_HEADERS", false),
  };
}
