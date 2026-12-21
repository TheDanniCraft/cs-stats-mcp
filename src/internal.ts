/**
 * Client for Leetify's internal web API (https://api.cs-prod.leetify.com/api),
 * the one the leetify.com app and the browser extension use.
 *
 * UNOFFICIAL: these endpoints are undocumented, not part of Leetify's public API,
 * and can change or disappear at any time. Only used when LEETIFY_UNOFFICIAL=true.
 * The login endpoints additionally need LEETIFY_SESSION_TOKEN, the Bearer token of
 * a logged-in leetify.com session; they always read that account's own data.
 */
import { createHash } from "node:crypto";
import { type CalloutData, fetchCallouts, fetchMapData } from "./callouts.js";
import type { RadarData } from "./radar.js";
import { fetchNavMesh, type NavMesh } from "./navmesh.js";
import { cached, LeetifyError } from "./leetify.js";

/** Loosely typed: the shapes are Leetify's internal ones and are passed through. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export interface InternalOptions {
  baseUrl: string;
  timeoutMs: number;
  cacheTtlMs: number;
  /** Bearer token of a leetify.com session, for the login endpoints. */
  sessionToken?: string;
  /** Where the CS2 callout volumes come from (see callouts.ts); empty turns callouts off. */
  calloutsUrl?: string;
  /** Where Valve's radar data per map comes from (see callouts.ts); empty turns it off. */
  mapDataUrl?: string;
  /** Where the CS2 navigation meshes come from (see navmesh.ts); empty turns them off. */
  navMeshUrl?: string;
}
const DAY = 24 * 60 * 60 * 1000;

/** Economy filter of the login stats, as the Leetify app numbers the round types. */
export const ROUND_ECONOMY = { pistol: 1, eco: 2, semi_eco: 3, semi_buy: 4, full_buy: 5 } as const;
/** Side filter: the team number of the side (2 = T, 3 = CT). */
export const SIDE = { t: 2, ct: 3 } as const;

/** Periods of Leetify's rank history, each with the step Leetify charts it in. */
export const RANK_INTERVAL = { last3Months: "daily", last12Months: "weekly", allTime: "monthly" } as const;
export type RankRange = keyof typeof RANK_INTERVAL;

export class InternalClient {
  private readonly tokenHash: string;

  constructor(private readonly opts: InternalOptions) {
    this.tokenHash = createHash("sha256").update(opts.sessionToken ?? "").digest("hex").slice(0, 16);
  }

  get hasSession(): boolean {
    return !!this.opts.sessionToken;
  }

  /** Valve's radar data (origin, scale) of one map (not Leetify data; cached for a day). Null when turned off, unavailable or unknown. */
  async radarData(map: string): Promise<RadarData | null> {
    const url = this.opts.mapDataUrl;
    if (!url) return null;
    const all = await cached(`mapdata:${url}`, DAY, () => fetchMapData(url, Math.max(this.opts.timeoutMs, 15000))).catch(() => null);
    return all?.[map] ?? null;
  }

  /** The walkable floor of one map (not Leetify data; cached for a day). Null when turned off, unavailable or unknown. */
  navMesh(map: string): Promise<NavMesh | null> {
    const url = this.opts.navMeshUrl;
    if (!url || !/^[a-z0-9_]+$/.test(map)) return Promise.resolve(null);
    return cached(`navmesh:${url}:${map}`, DAY, () => fetchNavMesh(url, map, Math.max(this.opts.timeoutMs, 15000))).catch(() => null);
  }

  /** CS2 callout volumes of all maps (not Leetify data; cached for a day). Null when turned off or unavailable. */
  callouts(): Promise<CalloutData | null> {
    const url = this.opts.calloutsUrl;
    if (!url) return Promise.resolve(null);
    return cached(`callouts:${url}`, DAY, () => fetchCallouts(url, Math.max(this.opts.timeoutMs, 15000))).catch(() => null);
  }

  // ── No login ───────────────────────────────────────────────────────────────

  /** What the browser extension shows: ranks (current and all-time best), ratings, aim and utility skills with averages. */
  summary(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/browser-extension-summary`);
  }

  /** Mini profile: ranks per map, detailed ratings (utility quality/quantity…), FACEIT nickname, Leetify user ID. */
  miniProfile(steam64: string): Promise<Json> {
    return this.get(`/mini-profiles/${steam64}`);
  }

  /** Full match: win forecasts, premades, rank changes, ~100 stats per player, per-platform stats. */
  game(gameId: string): Promise<Json> {
    return this.get(`/games/${encodeURIComponent(gameId)}`);
  }

  clutches(gameId: string): Promise<Json[]> {
    return this.get(`/games/${encodeURIComponent(gameId)}/clutches`);
  }

  openingDuels(gameId: string): Promise<Json[]> {
    return this.get(`/games/${encodeURIComponent(gameId)}/opening-duels`);
  }

  highlights(steam64: string): Promise<{ highlights: Json[] }> {
    return this.get(`/profile/${steam64}/highlights`);
  }

  /** Every teammate of all time, with matches and win rate together. */
  teammates(steam64: string): Promise<{ teammates: Json[] }> {
    return this.get(`/profile/${steam64}/teammates`);
  }

  /** One player's line (rank and rank change, HLTV rating, aim/utility/positioning…) in many games, in one request. */
  gamesByIds(gameIds: string[], steam64: string): Promise<Json[]> {
    if (!gameIds.length) return Promise.resolve([]);
    return this.post("/games/list-by-ids", { gameIds, steam64Id: steam64 }, false);
  }

  /** Premier leaderboards: Valve's official one (by region) or Leetify's top 50. */
  premierLeaderboard(source: "valve" | "leetify", season: number, page: number, region: string): Promise<Json> {
    if (source === "leetify") return this.get("/premier/calculated-top-leetify-leaderboard", new URLSearchParams({ season: String(season) }));
    return this.get("/valve/calculated-premier-leaderboard", new URLSearchParams({ season: String(season), page: String(page), region, isCeleb: "false" }));
  }

  /** Which progress reports (quarterly) and recaps (annual) exist for a player. */
  availableReports(steam64: string): Promise<{ year: number; quarter: string }[]> {
    return this.get(`/available-progress-reports/${steam64}`);
  }

  /** A quarterly progress report ("q1".."q4") or the annual recap ("annual"). */
  progressReport(steam64: string, year: number, quarter: string): Promise<Json> {
    return this.get(`/progress-report/${year}/${encodeURIComponent(quarter)}/${steam64}`);
  }

  /** Profile header: name, Leetify user ID, Pro plan, badges. */
  profileMeta(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/meta`);
  }

  /** Per platform totals (FACEIT Elo and nickname, Steam account level…), latest and best rank per mode and map, recent party sizes. */
  platforms(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/sidebar-games`);
  }

  /** Progress in the current CS2 operation. */
  operations(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/operations`);
  }

  /** Current and earlier crosshair settings (by Leetify user ID, not Steam64 ID). */
  crosshair(leetifyUserId: string): Promise<Json> {
    return this.get(`/profile/id/${encodeURIComponent(leetifyUserId)}/crosshair`, new URLSearchParams({ current: "true" }));
  }

  /** Which kinds of matches recentForm has data for, with the match count of each. */
  recentSources(steam64: string): Promise<{ dataSources: Record<string, number> }> {
    return this.get(`/profile/${steam64}/recent-games/available-data-sources`);
  }

  /**
   * Averages over the last 30 matches of one kind: ratings, rating categories, aim and utility stats, best stats with percentiles.
   * "5v5" (all 5v5 platforms) works without login; Leetify only serves the other kinds (faceit, matchmaking…) to a logged-in session.
   */
  recentForm(steam64: string, source: string, login: boolean): Promise<Json> {
    return this.get(`/profile/${steam64}/recent-games/${encodeURIComponent(source)}`, undefined, login);
  }

  /** Win rate and Leetify Rating per map (CT and T) over the last 100 matches. */
  recentMapStats(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/map-stats/recent`);
  }

  /** Per Premier season: matches, win rate, K/D, lowest and highest rank per mode and map. */
  rankSummary(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/rank-summary`);
  }

  /** Highest rank and matches played per day, week or month of a period. */
  rankHistory(steam64: string, tz: string, range: RankRange = "last3Months"): Promise<Json> {
    return this.get(`/profile/${steam64}/rank-history/${range}/${RANK_INTERVAL[range]}`, new URLSearchParams({ tz }));
  }

  /** The player's record per stat (most kills, best ADR, best aim rating…), each with its match. */
  personalBests(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/personal-bests/cs2`);
  }

  /** Players of a match who were banned (VAC, game or FACEIT ban) after it. */
  matchBans(gameId: string): Promise<{ players: Json[] }> {
    return this.get(`/bans/games/${encodeURIComponent(gameId)}`);
  }

  /** Round list of a match's 2D replay (Leetify's 2D viewer): per round ticks, winner, reason and score. */
  viewerMeta(gameId: string): Promise<Json> {
    return this.get(`/2d-viewer/timeline/${encodeURIComponent(gameId)}-meta.json`);
  }

  /** One round of the 2D replay: every player's position, health and equipment per tick, kills, grenades, bomb. About 200 KB. */
  viewerRound(gameId: string, round: number): Promise<Json> {
    return this.get(`/2d-viewer/timeline/${encodeURIComponent(gameId)}-r-${round}.json`);
  }

  /** One player's Leetify Rating of a match per round, split into categories, with their consistency. */
  ratingBreakdown(gameId: string, steam64: string): Promise<Json> {
    return this.get(`/games/${encodeURIComponent(gameId)}/leetify-rating/breakdown/${steam64}`);
  }

  /** Every player's duels against each opponent in a match: kills, deaths, damage, accuracy, reaction time… */
  matchDuels(gameId: string): Promise<Json> {
    return this.get(`/head-to-head/games/${encodeURIComponent(gameId)}`);
  }

  /** Opening duel summary per player of one match. */
  openingDuelPlayers(gameId: string): Promise<Json[]> {
    return this.get(`/games/${encodeURIComponent(gameId)}/opening-duels/players`);
  }

  // ── Login (the session token's own account) ────────────────────────────────

  /** The account's play sessions (matches played in one sitting, with the people it played with). */
  sessions(): Promise<{ sessions: Json[] }> {
    return this.get("/sessions/individual", undefined, true);
  }

  /** Aim, utility and positioning rating of the account against the goal of its target rank. */
  dashboardPerformance(): Promise<Json> {
    return this.get("/dashboard/performance", undefined, true);
  }

  /** How steady the account's Leetify Rating is (spread per match), recent vs. all of the last 100 matches. */
  dashboardConsistency(): Promise<Json> {
    return this.get("/dashboard/consistency", undefined, true);
  }

  /** The account's clubs with its role and which one is its primary club. */
  clubsOverview(): Promise<Json> {
    return this.get("/clubs/overview", undefined, true);
  }

  myself(): Promise<Json> {
    return this.get("/myself", undefined, true);
  }

  /** Stats of the current and the previous period, with the app's filters. */
  generalData(params: URLSearchParams): Promise<Json> {
    return this.get("/general-data", params, true);
  }

  /** The account's match list, as in the app: the newest matches (about 120-170) of the period in filters, or of Leetify's default. */
  gamesHistory(filters?: Record<string, unknown>): Promise<{ games: Json[] }> {
    return this.get("/v2/games/history", filters ? new URLSearchParams({ filters: JSON.stringify(filters) }) : undefined, true);
  }

  /** The account's matches Leetify could not process (status "error"), for the period in filters. */
  gamesUnavailable(filters: Record<string, unknown>): Promise<Json[]> {
    return this.get("/v2/games/unavailable", new URLSearchParams({ filters: JSON.stringify(filters) }), true);
  }

  focusAreas(): Promise<Json> {
    return this.get("/focus-areas", undefined, true);
  }

  /** Clutches (1v1 … 1v5) of the current and previous period. */
  clutchStats(params: URLSearchParams): Promise<Json> {
    return this.get("/general-data/clutches", params, true);
  }

  /** Rounds played and won with a man advantage (5v4) or disadvantage (4v5). */
  situations(params: URLSearchParams): Promise<Json> {
    return this.get("/general-data/situations", params, true);
  }

  openingDuelSummary(params: URLSearchParams): Promise<Json> {
    return this.get("/general-data/opening-duels/summary", params, true);
  }

  openingRating(params: URLSearchParams): Promise<Json> {
    return this.get("/user/stats/opening-rating", params, true);
  }

  /** Win rates per map, overall and per side, current vs previous period. */
  mapsHistory(params: URLSearchParams): Promise<Json> {
    return this.get("/maps/history", params, true);
  }

  /** Filter options of the account, including the IDs of its clubs. */
  gameFilters(): Promise<Json> {
    return this.get("/user/game-filters", undefined, true);
  }

  /** All clubs of the account, with members, average Leetify Rating and win rate. */
  clubs(): Promise<Json> {
    return this.get("/clubs", undefined, true);
  }

  /** One aim stat per weapon, current vs previous period (plus the per-match data behind it). */
  statDetails(stat: string): Promise<Json> {
    return this.get(`/user/stat-details/${encodeURIComponent(stat)}`, undefined, true);
  }

  /** Every player's kill count after each round of a match (cumulative). */
  killTimeline(gameId: string): Promise<Json> {
    return this.get(`/games/${encodeURIComponent(gameId)}/timelines/kills`, undefined, true);
  }

  /** Post-match journal (Leetify Pro): the account's answered or open self-assessment prompts for a match. */
  journal(gameId: string, which: "completed" | "incomplete"): Promise<Json> {
    return this.get(`/pmj/prompts/match/${which}/${encodeURIComponent(gameId)}`, undefined, true);
  }

  clubInfo(clubId: string): Promise<Json> {
    return this.get(`/clubs/info/${encodeURIComponent(clubId)}`, undefined, true);
  }

  /** The club's leaderboard for the week that contains `at`. */
  clubWeek(clubId: string, at: string): Promise<Json> {
    return this.get(`/club/${encodeURIComponent(clubId)}/leaderboards/week/${encodeURIComponent(at)}`, undefined, true);
  }

  clubMapStats(clubId: string): Promise<Json> {
    return this.get(`/club/${encodeURIComponent(clubId)}/map-stats/all-maps`, undefined, true);
  }

  /** The club's records (best value per stat and map) with who holds them. */
  clubBests(clubId: string): Promise<Json> {
    return this.get(`/club/${encodeURIComponent(clubId)}/club-bests`, undefined, true);
  }

  /** Aim and utility stats per game for two periods, plus spray patterns (ideal vs. the player's). */
  aimByPeriods(filters: Record<string, unknown>): Promise<Json> {
    return this.get("/v2/aim/by-periods", new URLSearchParams({ filters: JSON.stringify(filters) }), true);
  }

  /** The account's last 100 games with per-weapon stats (what the focus areas are based on). Large. */
  focusAreaHistory(): Promise<Json> {
    return this.get("/focus-areas/stats/history", undefined, true);
  }

  /** One map: bombsite take/hold/retake/afterplant success, kill and death events. */
  mapDetails(map: string, params: URLSearchParams): Promise<Json> {
    const q = new URLSearchParams({ eventsGrouping: "user", bombPlantEvents: "all" });
    for (const [k, v] of params) q.append(k, v);
    return this.get(`/maps/${encodeURIComponent(map)}`, q, true);
  }

  /** The account's flashbangs on one map, and the flashes that blinded it. */
  flashes(map: string, params: URLSearchParams, blinded: boolean): Promise<Json> {
    const q = new URLSearchParams({ maps: map });
    for (const [k, v] of params) q.append(k, v);
    return this.get(blinded ? "/grenades/flashes/blinded" : "/grenades/flashes", q, true);
  }

  /** Flashbangs of professional players on one map: the most-used landing spots with their throws, and pro averages. */
  proFlashes(map: string): Promise<Json> {
    return this.get("/grenades/flashes/pro", new URLSearchParams({ mapName: map }), true);
  }

  /** Matches the account played with and against another player, and how many it won. */
  headToHead(steam64: string): Promise<Json> {
    return this.get(`/profile/${steam64}/quick-comparison`, undefined, true);
  }

  /** A player's in-game gear (inventory loadout) as Leetify shows it to logged-in users; 403 when the player keeps it private. */
  gear(leetifyUserId: string): Promise<Json> {
    return this.get(`/profile/id/${encodeURIComponent(leetifyUserId)}/gear`, undefined, true);
  }

  /** Download link of a match's demo (Valve's replay server), for matches the account can see. */
  replayUrl(gameId: string): Promise<{ replayUrl?: string }> {
    return this.get(`/games/${encodeURIComponent(gameId)}/replay-url`, undefined, true);
  }

  /** The account's own view of one of its matches: standout stats vs. its average, achievements, and its last 30 matches for comparison. */
  yourMatch(gameId: string): Promise<Json> {
    return this.get(`/games/${encodeURIComponent(gameId)}/your-match`, undefined, true);
  }

  /** The account's collected achievements (aces, clutches, ninja defuses, win streaks…): best value per type, how rare, how often received. */
  collectibles(steam64: string): Promise<Json> {
    return this.get(`/collectible-achievements/best-by-type/${steam64}`, undefined, true);
  }

  searchUsers(query: string): Promise<Json[]> {
    return this.post("/search/users", { query }, true);
  }

  // ── Plumbing ───────────────────────────────────────────────────────────────

  private get<T>(path: string, params?: URLSearchParams, login = false): Promise<T> {
    const url = this.url(path, params);
    const key = `internal ${login ? this.tokenHash : "-"} GET ${url}`;
    return cached(key, this.opts.cacheTtlMs, () => this.request<T>("GET", url, undefined, login));
  }

  private post<T>(path: string, body: unknown, login: boolean): Promise<T> {
    const url = this.url(path);
    const json = JSON.stringify(body);
    const key = `internal ${login ? this.tokenHash : "-"} POST ${url} ${json}`;
    return cached(key, this.opts.cacheTtlMs, () => this.request<T>("POST", url, json, login));
  }

  private url(path: string, params?: URLSearchParams): string {
    const q = params?.toString();
    return `${this.opts.baseUrl}/api${path}${q ? `?${q}` : ""}`;
  }

  private async request<T>(method: string, url: string, body: string | undefined, login: boolean): Promise<T> {
    const headers: Record<string, string> = { Accept: "application/json", "User-Agent": "cs-stats-mcp" };
    if (body) headers["Content-Type"] = "application/json";
    if (login) {
      if (!this.opts.sessionToken) throw new LeetifyError(LOGIN_OFF);
      headers.Authorization = `Bearer ${this.opts.sessionToken}`;
    }

    let res: Response;
    try {
      res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(this.opts.timeoutMs) });
    } catch (e) {
      const reason = e instanceof Error && e.name === "TimeoutError" ? `timed out after ${this.opts.timeoutMs} ms` : String(e);
      throw new LeetifyError(`Could not reach Leetify's internal API: ${reason}`);
    }
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 200);
      throw new LeetifyError(explainInternal(res.status, text, login, res.headers.get("retry-after")), res.status);
    }
    return (await res.json()) as T;
  }
}

function explainInternal(status: number, body: string, login: boolean, retryAfter: string | null): string {
  if (status === 401 && login) {
    return "Leetify rejected the session token (LEETIFY_SESSION_TOKEN): it has expired or is invalid. Log in on leetify.com again and copy a fresh token.";
  }
  if (status === 403) return `Leetify refused this request${body ? `: ${body}` : ""}.`;
  if (status === 401) return "Leetify wants a login for this request, so the internal endpoint seems to have changed.";
  if (status === 404) return "Not found on Leetify (no such player or match, or the undocumented endpoint has changed).";
  if (status === 429) return `Leetify is rate-limiting requests.${retryAfter ? ` Try again in ${retryAfter} seconds.` : " Try again later."}`;
  return `Leetify internal API error ${status}${body ? `: ${body}` : ""}`;
}

// ── Messages for when these features are off ─────────────────────────────────

const RISK =
  "These are undocumented internal Leetify endpoints, not the official public API: they can change or break at any time. Leetify's Terms of Service let Leetify decide what counts as abuse of its service and close accounts for it, so automated use is at the operator's own risk.";

export const UNOFFICIAL_OFF = `This tool is turned off on this server. It uses Leetify's internal web API, which the server operator can turn on by setting LEETIFY_UNOFFICIAL=true. ${RISK}`;

export const LOGIN_OFF = `This tool is turned off on this server. It reads the data of a logged-in Leetify account, so it is only available on a personal instance: the operator sets LEETIFY_STEAM64_ID, LEETIFY_UNOFFICIAL=true and LEETIFY_SESSION_TOKEN (the token of that player's logged-in leetify.com session). Shared instances without a fixed player never offer it. ${RISK}`;
