/**
 * Configuration, read from environment variables.
 *
 * Everything is optional so the same build works as a local stdio server
 * (`npx cs-stats-mcp`) and as a self-hosted HTTP server (Docker).
 */

import { CALLOUTS_URL, MAP_DATA_URL } from "./callouts.js";
import { NAVMESH_URL } from "./navmesh.js";

/**
 * There is no mode switch: the server adapts to what is configured.
 *  - A client may send its own key (X-Leetify-Api-Key header or ?leetify_key=
 *    URL parameter); it takes precedence. Every Leetify key reads the same
 *    public data, so this only spreads the rate limits.
 *  - LEETIFY_API_KEY is used for clients that send none (your own npx setup, or
 *    a team instance with one shared key). Without it (HTTP only), clients must
 *    send theirs.
 *  - LEETIFY_STEAM64_ID set: that player is "me". Otherwise each session says who
 *    "me" is with set_context, which is kept in memory for that session only.
 */
export interface Config {
  /** Leetify public API key, used when a client sends none. Without it, clients must send their own. */
  apiKey?: string;
  /** The player ("me") used whenever a tool is called without a player. Without it, set_context sets it per session. */
  defaultPlayer?: string;
  /** When false, only the configured player can be looked up. */
  allowOtherPlayers: boolean;
  baseUrl: string;
  timeoutMs: number;
  cacheTtlMs: number;
  transport: "stdio" | "http";
  host: string;
  port: number;
  /** Turns on the tools that use Leetify's undocumented internal web API (LEETIFY_UNOFFICIAL). */
  unofficial: boolean;
  /** Token of a logged-in leetify.com session, for the login tools (LEETIFY_SESSION_TOKEN). */
  sessionToken?: string;
  internalBaseUrl: string;
  /** Source of the CS2 callout volumes for get_position_stats; empty turns callouts off. */
  calloutsUrl: string;
  /** Source of Valve's radar data per map for get_round_recap; empty leaves it out. */
  mapDataUrl: string;
  /** Source of the CS2 navigation meshes for get_round_recap; empty leaves them out. */
  navMeshUrl: string;
  /** Token required by the HTTP endpoint (Bearer header or ?token=). Strongly recommended when the server holds a key. */
  authToken?: string;
  /** SQLite file that keeps the FACEIT Elo (FACEIT_ELO_DB); set, it turns the FACEIT Elo tracking on. */
  faceitEloDb?: string;
  /** How often the FACEIT Elo of the configured player is checked in the background, in minutes; 0 = never (FACEIT_ELO_POLL_MINUTES). */
  faceitPollMinutes: number;
  /** Start of the current FACEIT season (FACEIT_SEASON_START), as an ISO time; FACEIT's API has no season dates. */
  faceitSeasonStart?: string;
}

/** CS2_CALLOUTS_URL: another source of the callout volumes, or "off". */
function calloutsUrl(): string {
  const v = str("CS2_CALLOUTS_URL");
  if (v === undefined) return CALLOUTS_URL;
  return v.toLowerCase() === "off" ? "" : v;
}

/** CS2_MAP_DATA_URL: another source of the radar data per map, or "off". */
function mapDataUrl(): string {
  const v = str("CS2_MAP_DATA_URL");
  if (v === undefined) return MAP_DATA_URL;
  return v.toLowerCase() === "off" ? "" : v;
}

/** CS2_NAVMESH_URL: another source of the navigation meshes (a zip of <map>.nav files), or "off". */
function navMeshUrl(): string {
  const v = str("CS2_NAVMESH_URL");
  if (v === undefined) return NAVMESH_URL;
  return v.toLowerCase() === "off" ? "" : v;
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

  const apiKey = str("LEETIFY_API_KEY");
  const defaultPlayer = str("LEETIFY_STEAM64_ID") ?? str("LEETIFY_DEFAULT_PLAYER");
  const allowOtherPlayers = bool("LEETIFY_ALLOW_OTHER_PLAYERS", true);
  if (!apiKey && transport === "stdio") {
    throw new Error("LEETIFY_API_KEY is required (get one at https://leetify.com/app/developer). Only an HTTP server can run without one, with each client sending its own.");
  }
  if (!allowOtherPlayers && !defaultPlayer) {
    throw new Error("LEETIFY_ALLOW_OTHER_PLAYERS=false needs LEETIFY_STEAM64_ID: otherwise no player could be looked up.");
  }

  const unofficial = bool("LEETIFY_UNOFFICIAL", false);
  const sessionToken = str("LEETIFY_SESSION_TOKEN")?.replace(/^Bearer\s+/i, "");
  if (sessionToken && !unofficial) {
    throw new Error("LEETIFY_SESSION_TOKEN only works together with LEETIFY_UNOFFICIAL=true (it is used by the tools on Leetify's internal API).");
  }
  if (sessionToken && !defaultPlayer) {
    throw new Error("LEETIFY_SESSION_TOKEN needs LEETIFY_STEAM64_ID: the login tools show one account's private data, so they only run on a personal instance with that player configured.");
  }

  const faceitEloDb = str("FACEIT_ELO_DB");
  const faceitPollMinutes = int("FACEIT_ELO_POLL_MINUTES", 60);
  if (faceitPollMinutes > 0 && faceitPollMinutes < 5) {
    throw new Error(`FACEIT_ELO_POLL_MINUTES must be 0 (off) or at least 5, got ${faceitPollMinutes}.`);
  }

  const seasonStart = str("FACEIT_SEASON_START");
  const faceitSeasonStart = seasonStart ? new Date(/T/.test(seasonStart) ? seasonStart : `${seasonStart}T00:00:00.000Z`) : undefined;
  if (faceitSeasonStart && Number.isNaN(faceitSeasonStart.getTime())) {
    throw new Error(`FACEIT_SEASON_START must be a date such as 2026-10-01, got "${seasonStart}".`);
  }

  return {
    apiKey,
    defaultPlayer,
    allowOtherPlayers,
    baseUrl: (str("LEETIFY_API_BASE_URL") ?? "https://api-public.cs-prod.leetify.com").replace(/\/+$/, ""),
    timeoutMs: int("LEETIFY_TIMEOUT_MS", 15_000),
    cacheTtlMs: cacheTtl() * 1000,
    transport,
    host: str("HOST") ?? "127.0.0.1",
    port: int("PORT", 3000),
    authToken: str("MCP_AUTH_TOKEN"),
    unofficial,
    sessionToken,
    internalBaseUrl: (str("LEETIFY_INTERNAL_BASE_URL") ?? "https://api.cs-prod.leetify.com").replace(/\/+$/, ""),
    calloutsUrl: calloutsUrl(),
    mapDataUrl: mapDataUrl(),
    navMeshUrl: navMeshUrl(),
    faceitEloDb,
    faceitPollMinutes,
    faceitSeasonStart: faceitSeasonStart?.toISOString(),
  };
}
