/**
 * Minimal client for the Leetify public CS2 API
 * (https://api-public.cs-prod.leetify.com), with a small in-memory cache.
 */
import { createHash } from "node:crypto";

// ── Response types ───────────────────────────────────────────────────────────

export interface Profile {
  privacy_mode: "public" | "private" | string;
  winrate: number;
  total_matches: number;
  first_match_date: string | null;
  name: string;
  bans: { platform: string; platform_nickname: string; banned_since: string }[];
  steam64_id: string;
  id: string | null;
  ranks: {
    leetify: number | null;
    premier: number | null;
    faceit: number | null;
    faceit_elo: number | null;
    wingman: number | null;
    renown: number | null;
    competitive: { map_name: string; rank: number }[];
  };
  rating: {
    aim: number;
    positioning: number;
    utility: number;
    clutch: number;
    opening: number;
    ct_leetify: number;
    t_leetify: number;
  };
  stats: Record<string, number>;
  recent_matches: RecentMatch[];
  recent_teammates: { steam64_id: string; recent_matches_count: number }[];
}

export interface RecentMatch {
  id: string;
  finished_at: string;
  data_source: string;
  outcome: string;
  rank: number;
  rank_type: number | string;
  map_name: string;
  leetify_rating: number;
  score: [number, number];
  preaim: number;
  reaction_time_ms: number;
  accuracy_enemy_spotted: number;
  accuracy_head: number;
  spray_accuracy: number;
}

/** One player's line in a match. All numeric fields Leetify returns are kept. */
export interface MatchPlayerStats {
  steam64_id: string;
  name: string;
  initial_team_number: number;
  total_kills: number;
  total_deaths: number;
  total_assists: number;
  total_damage: number;
  total_hs_kills: number;
  rounds_count: number;
  rounds_won: number;
  rounds_lost: number;
  /** Damage per round, i.e. ADR. */
  dpr: number;
  kd_ratio: number;
  leetify_rating: number;
  ct_leetify_rating: number;
  t_leetify_rating: number;
  mvps: number;
  score: number;
  multi3k: number;
  multi4k: number;
  multi5k: number;
  [key: string]: number | string | null | undefined;
}

export interface Match {
  id: string;
  finished_at: string;
  data_source: string;
  data_source_match_id?: string;
  map_name: string;
  has_banned_player: boolean;
  replay_url?: string;
  team_scores: { team_number: number; score: number }[];
  stats: MatchPlayerStats[];
}

/** Known values for the `data_source` of a match. */
export const DATA_SOURCES = ["matchmaking", "matchmaking_competitive", "faceit", "renown"] as const;

// ── Errors ───────────────────────────────────────────────────────────────────

export class LeetifyError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

// ── Client ───────────────────────────────────────────────────────────────────

interface CacheEntry {
  expires: number;
  value: Promise<unknown>;
}

const cache = new Map<string, CacheEntry>();
const MAX_CACHE_ENTRIES = 500;

/**
 * In-memory cache shared by all clients. Failures are never cached. Leetify's
 * developer guidelines allow caching for at most 8 hours (enforced in config.ts).
 */
export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.value as Promise<T>;
  const value = load();
  if (ttlMs > 0) {
    if (cache.size >= MAX_CACHE_ENTRIES) {
      for (const [k, v] of cache) if (v.expires <= now) cache.delete(k);
      if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    }
    cache.set(key, { expires: now + ttlMs, value });
    value.catch(() => cache.delete(key));
  }
  return value;
}

export interface ClientOptions {
  apiKey?: string;
  baseUrl: string;
  timeoutMs: number;
  cacheTtlMs: number;
}

export class LeetifyClient {
  private readonly keyHash: string;

  constructor(private readonly opts: ClientOptions) {
    // The cache is shared across clients (HTTP mode creates one per request),
    // so entries are partitioned by a hash of the API key.
    this.keyHash = createHash("sha256").update(opts.apiKey ?? "").digest("hex").slice(0, 16);
  }

  getProfile(player: PlayerId): Promise<Profile> {
    return this.get<Profile>("/v3/profile", playerParams(player));
  }

  /** Last (up to) 100 matches, each with the full stat lines of all players. */
  getProfileMatches(player: PlayerId): Promise<Match[]> {
    return this.get<Match[]>("/v3/profile/matches", playerParams(player));
  }

  getMatch(gameId: string): Promise<Match> {
    return this.get<Match>(`/v2/matches/${encodeURIComponent(gameId)}`);
  }

  getMatchBySource(dataSource: string, dataSourceId: string): Promise<Match> {
    return this.get<Match>(`/v2/matches/${encodeURIComponent(dataSource)}/${encodeURIComponent(dataSourceId)}`);
  }

  async validateKey(): Promise<boolean> {
    try {
      await this.request("/api-key/validate", undefined, false);
      return true;
    } catch (e) {
      if (e instanceof LeetifyError && (e.status === 401 || e.status === 403)) return false;
      throw e;
    }
  }

  private get<T>(path: string, params?: URLSearchParams): Promise<T> {
    const url = this.url(path, params);
    return cached(`${this.keyHash} ${url}`, this.opts.cacheTtlMs, () => this.request(path, params, true) as Promise<T>);
  }

  private url(path: string, params?: URLSearchParams): string {
    const u = new URL(this.opts.baseUrl + path);
    if (params) for (const [k, v] of params) u.searchParams.set(k, v);
    return u.toString();
  }

  private async request(path: string, params: URLSearchParams | undefined, json: boolean): Promise<unknown> {
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "cs-stats-mcp" };
    if (this.opts.apiKey) headers.Authorization = `Bearer ${this.opts.apiKey}`;

    let res: Response;
    try {
      res = await fetch(this.url(path, params), { headers, signal: AbortSignal.timeout(this.opts.timeoutMs) });
    } catch (e) {
      const reason = e instanceof Error && e.name === "TimeoutError" ? `timed out after ${this.opts.timeoutMs} ms` : String(e);
      throw new LeetifyError(`Could not reach the Leetify API: ${reason}`);
    }

    if (!res.ok) {
      const body = (await res.text().catch(() => "")).slice(0, 300);
      throw new LeetifyError(explain(res.status, path, body, res.headers.get("retry-after")), res.status);
    }
    return json ? res.json() : res.text();
  }
}

function explain(status: number, path: string, body: string, retryAfter: string | null): string {
  switch (status) {
    case 401:
    case 403:
      return "The Leetify API rejected the API key (missing or invalid). Get one at https://leetify.com/app/developer and set LEETIFY_API_KEY (or send it as X-Leetify-Api-Key / ?leetify_key=).";
    case 404:
      return path.startsWith("/v3/profile")
        ? "Player not found on Leetify. The player may not have a Leetify account, or the Steam64 ID is wrong."
        : "Match not found on Leetify.";
    case 429:
      // Leetify allows 60 requests/minute and 10,000/day per API key.
      return `Leetify API rate limit reached (60 requests/minute, 10,000/day per key).${retryAfter ? ` Try again in ${retryAfter} seconds.` : " Try again later."}`;
    default:
      return `Leetify API error ${status} on ${path}${body ? `: ${body}` : ""}`;
  }
}

// ── Player IDs ───────────────────────────────────────────────────────────────

export type PlayerId = { steam64: string } | { leetifyId: string };
/** A parsed player argument; a Steam custom URL name still needs resolving (see steam.ts). */
export type PlayerInput = PlayerId | { vanity: string };

const STEAM64 = /^7656119\d{10}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VANITY = /^[A-Za-z0-9_-]{2,32}$/;

/**
 * Accepts a Steam64 ID, a Leetify user ID (UUID), a profile URL from
 * steamcommunity.com/profiles/…, steamcommunity.com/id/… or leetify.com/app/profile/…,
 * or a bare Steam custom URL name.
 */
export function parsePlayer(input: string): PlayerInput {
  const s = input.trim();
  if (STEAM64.test(s)) return { steam64: s };
  if (UUID.test(s)) return { leetifyId: s.toLowerCase() };

  const fromUrl = s.match(/(7656119\d{10})/)?.[1];
  if (fromUrl && /steamcommunity\.com\/profiles\/|leetify\.com\//.test(s)) return { steam64: fromUrl };
  const uuidInUrl = s.match(/leetify\.com\/.*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i)?.[1];
  if (uuidInUrl) return { leetifyId: uuidInUrl.toLowerCase() };

  const vanityInUrl = s.match(/steamcommunity\.com\/id\/([^/?#\s]+)/)?.[1];
  if (vanityInUrl) return { vanity: decodeURIComponent(vanityInUrl) };
  if (VANITY.test(s) && !/^\d+$/.test(s)) return { vanity: s };

  throw new LeetifyError(
    `"${s}" is not a valid player. Use a Steam64 ID (17 digits, starts with 7656119), a Leetify user ID, a Steam/Leetify profile URL, or a Steam custom URL name.`,
  );
}

export function samePlayer(a: PlayerId, b: PlayerId): boolean {
  if ("steam64" in a && "steam64" in b) return a.steam64 === b.steam64;
  if ("leetifyId" in a && "leetifyId" in b) return a.leetifyId === b.leetifyId;
  return false;
}

function playerParams(p: PlayerId): URLSearchParams {
  return new URLSearchParams("steam64" in p ? { steam64_id: p.steam64 } : { id: p.leetifyId });
}
