/**
 * MCP tool definitions.
 *
 * Two layers:
 *  - one tool per Leetify endpoint, for complete data;
 *  - small focused tools (get_adr, get_kd, get_map_stats…) that answer the
 *    usual questions without dumping hundreds of fields into the context.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DATA_SOURCES, LeetifyClient, LeetifyError, parsePlayer, samePlayer, type PlayerId } from "./leetify.js";
import { resolveVanity } from "./steam.js";
import { PER_MATCH_UNITS, PROFILE_UNITS } from "./units.js";
import { aggregate, byMap, COMPUTED_NOTE, forPlayer, matchLine, scoreboard, type PlayerMatch } from "./stats.js";
import type { InternalClient } from "./internal.js";
import { registerUnofficialTools } from "./unofficial.js";
import { recordElo, registerFaceitTools, type CurrentElo, type EloStore, type FaceitContext } from "./faceit.js";

export interface ToolContext {
  client: LeetifyClient;
  /** Where the Leetify key comes from: the server config, or the connecting client. */
  keySource: "server" | "client";
  /** The configured player ("me"). Without one, set_context sets it per session. */
  defaultPlayer?: string;
  allowOtherPlayers: boolean;
  /** Client for Leetify's internal web API; only set when LEETIFY_UNOFFICIAL=true. */
  internal?: InternalClient;
  /** FACEIT Elo tracking of the configured player; only set when FACEIT_ELO_DB is configured. */
  faceit?: EloStore;
  /** Start of the current FACEIT season (FACEIT_SEASON_START), for get_season_matches. */
  faceitSeasonStart?: string;
}

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/**
 * Leetify's developer guidelines require crediting "Data Provided by Leetify"
 * and linking back with "View on Leetify" wherever their data is shown.
 */
export const ok = (data: unknown): ToolResult => {
  const links = leetifyLinks(data);
  const credit = [
    "Data Provided by Leetify (https://leetify.com/)",
    ...links.map((l) => `View on Leetify: ${l}`),
  ].join("\n");
  return { content: [{ type: "text", text: JSON.stringify(data) }, { type: "text", text: credit }] };
};

/** "View on Leetify" links for the first player and match found in a result. */
function leetifyLinks(data: unknown): string[] {
  let steam64: string | undefined;
  let gameId: string | undefined;
  const walk = (v: unknown, depth: number) => {
    if (depth > 2 || v === null || typeof v !== "object") return;
    if (Array.isArray(v)) return v.slice(0, 1).forEach((x) => walk(x, depth + 1));
    const o = v as Record<string, unknown>;
    const s = o.steam64_id ?? o.steam64Id;
    const g = o.game_id ?? o.gameId;
    if (!steam64 && typeof s === "string") steam64 = s;
    if (!gameId && typeof g === "string") gameId = g;
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(data, 0);
  const out: string[] = [];
  if (steam64) out.push(`https://leetify.com/app/profile/${steam64}`);
  if (gameId) out.push(`https://leetify.com/app/match-details/${gameId}`);
  return out;
}
export const fail = (message: string): ToolResult => ({ content: [{ type: "text", text: message }], isError: true });

export function handle<A>(fn: (args: A) => Promise<unknown>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return ok(await fn(args));
    } catch (e) {
      if (e instanceof LeetifyError) return fail(e.message);
      return fail(`Unexpected error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

// ── Shared parameter schemas ─────────────────────────────────────────────────

const matchCount = (def: number) =>
  z.number().int().min(1).max(100).optional().describe(`How many of the most recent matches to include (1-100, default ${def}).`);
const mapFilter = z.string().optional().describe('Only count matches on this map, e.g. "de_mirage" or "mirage".');
const sourceFilter = z
  .string()
  .optional()
  .describe(`Only count matches from this source, e.g. ${DATA_SOURCES.map((s) => `"${s}"`).join(", ")}. Premier games are "matchmaking".`);

export function registerTools(server: McpServer, ctx: ToolContext) {
  const { client } = ctx;

  const PLAYER_ID =
    "Steam64 ID (17 digits, starts with 7656119), Leetify user ID, Steam or Leetify profile URL, or Steam custom URL name (the <name> in steamcommunity.com/id/<name>, not the display name).";
  const player = z
    .string()
    .optional()
    .describe(
      ctx.defaultPlayer
        ? `${PLAYER_ID} Omit to use the configured player ("me").`
        : `${PLAYER_ID} Omit to use the player set with set_context ("me").`,
    );

  // ── Player resolution ──────────────────────────────────────────────────────

  /** Parses a player argument and resolves Steam custom URL names to Steam64 IDs. */
  async function toPlayerId(input: string): Promise<PlayerId> {
    const parsed = parsePlayer(input);
    return "vanity" in parsed ? { steam64: await resolveVanity(parsed.vanity, 10_000) } : parsed;
  }

  // "me": fixed by LEETIFY_STEAM64_ID, otherwise set per session (this server instance
  // lives as long as the MCP session) with set_context. Kept in memory only.
  let configuredPlayer: Promise<PlayerId> | undefined;
  let sessionPlayer: PlayerId | undefined;
  const getMainPlayer = async (): Promise<PlayerId | undefined> =>
    ctx.defaultPlayer ? (configuredPlayer ??= toPlayerId(ctx.defaultPlayer)) : sessionPlayer;

  async function resolve(input?: string): Promise<PlayerId> {
    const mainPlayer = await getMainPlayer();
    if (!input?.trim()) {
      if (!mainPlayer) {
        throw new LeetifyError(
          "No player given and it is not known who \"me\" is yet. Ask the user for their Steam custom URL name (from steamcommunity.com/id/<name>) or Steam64 ID and call set_context, or pass the player directly.",
        );
      }
      return mainPlayer;
    }
    const p = await toPlayerId(input);
    if (!ctx.allowOtherPlayers) {
      if (!mainPlayer) throw new LeetifyError("LEETIFY_ALLOW_OTHER_PLAYERS=false needs LEETIFY_STEAM64_ID to be set.");
      const same = samePlayer(p, mainPlayer) || (await steam64Of(p)) === (await steam64Of(mainPlayer));
      if (!same) throw new LeetifyError("This server only looks up its configured player (LEETIFY_ALLOW_OTHER_PLAYERS=false).");
    }
    return p;
  }

  async function steam64Of(p: PlayerId): Promise<string> {
    return "steam64" in p ? p.steam64 : (await client.getProfile(p)).steam64_id;
  }

  // FACEIT Elo tracking follows "me": the configured player, or the one set with set_context.
  const faceit: FaceitContext | undefined = ctx.faceit && {
    store: ctx.faceit,
    steam64: async () => steam64Of(await resolve()),
    current: (steam64: string) => currentElo(ctx, steam64),
  };


  /** The player's recent matches from their point of view, with optional filters. */
  async function playerMatches(input: string | undefined, opts: { matches?: number; map?: string; source?: string }, def: number) {
    const p = await resolve(input);
    const [steam64, all] = await Promise.all([steam64Of(p), client.getProfileMatches(p)]);
    let ms = forPlayer(all, steam64);
    if (opts.map) {
      const want = normalizeMap(opts.map);
      ms = ms.filter((m) => normalizeMap(m.match.map_name) === want);
    }
    if (opts.source) ms = ms.filter((m) => m.match.data_source === opts.source!.trim().toLowerCase());
    ms = ms.slice(0, opts.matches ?? def);
    if (!ms.length) {
      throw new LeetifyError(
        all.length
          ? "No matches match these filters."
          : "Leetify returned no matches for this player. The profile may be private or have no recent games.",
      );
    }
    return { steam64, ms };
  }

  const period = (ms: PlayerMatch[]) => ({
    matches_counted: ms.length,
    from: ms[ms.length - 1].match.finished_at,
    to: ms[0].match.finished_at,
  });

  // ── 1:1 endpoint tools ─────────────────────────────────────────────────────

  server.registerTool(
    "get_profile",
    {
      title: "Get Leetify profile",
      description:
        "Full Leetify profile of a CS2 player (GET /v3/profile): name, privacy, win rate, total matches, bans, ranks (Premier, FACEIT, Wingman, Renown, per-map Competitive), skill ratings (aim, positioning, utility, clutch, opening), lifetime averages and recent teammates. The 100 recent matches are left out unless include_recent_matches is true." + " " + PROFILE_UNITS,
      inputSchema: { player, include_recent_matches: z.boolean().optional().describe("Include the list of up to 100 recent matches (large).") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, include_recent_matches }) => {
      const profile = await client.getProfile(await resolve(player));
      if (include_recent_matches) return profile;
      const { recent_matches, ...rest } = profile;
      return { ...rest, recent_matches_count: recent_matches?.length ?? 0 };
    }),
  );

  server.registerTool(
    "get_match_history",
    {
      title: "Get match history",
      description:
        "A player's recent matches (GET /v3/profile/matches, up to 100), newest first. By default one compact line per match with Leetify's values unchanged (map, outcome read from the team scores, kills/deaths/assists, kd_ratio, dpr, headshot kills, accuracy_head, Leetify Rating, game_id). Set full=true for all ~60 stats of this player per match (large). For the other nine players of a match use get_match with its game_id. For matches older than these 100, use get_all_matches (needs the Leetify login on a personal instance)." + " " + PER_MATCH_UNITS,
      inputSchema: {
        player,
        matches: matchCount(20),
        map: mapFilter,
        data_source: sourceFilter,
        full: z.boolean().optional().describe("Return Leetify's raw match objects instead of compact lines."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, matches, map, data_source, full }) => {
      const { ms } = await playerMatches(player, { matches, map, source: data_source }, 20);
      return full ? ms.map((m) => m.match) : ms.map(matchLine);
    }),
  );

  server.registerTool(
    "get_match",
    {
      title: "Get match details",
      description:
        "One match by its Leetify game ID (GET /v2/matches/{gameId}), e.g. a game_id from get_match_history. By default a scoreboard per team (kills/deaths/assists, kd_ratio, dpr, headshot kills, Leetify Rating). Set full=true for every stat Leetify has per player (aim, utility, flashes, trades, multi-kills…)." + " " + PER_MATCH_UNITS,
      inputSchema: {
        game_id: z.string().describe("Leetify game ID (UUID)."),
        full: z.boolean().optional().describe("Return Leetify's raw match object."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ game_id, full }) => {
      const match = await client.getMatch(game_id.trim());
      return full ? match : scoreboard(match);
    }),
  );

  server.registerTool(
    "get_match_by_source",
    {
      title: "Get match by source ID",
      description:
        "One match looked up by its ID on the platform it was played on (GET /v2/matches/{dataSource}/{dataSourceId}), e.g. a FACEIT match ID. Returns a scoreboard, or the raw data with full=true." + " " + PER_MATCH_UNITS,
      inputSchema: {
        data_source: z.string().describe(`Platform, e.g. ${DATA_SOURCES.map((s) => `"${s}"`).join(", ")}.`),
        data_source_id: z.string().describe("The match ID on that platform."),
        full: z.boolean().optional().describe("Return Leetify's raw match object."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ data_source, data_source_id, full }) => {
      const match = await client.getMatchBySource(data_source.trim().toLowerCase(), data_source_id.trim());
      return full ? match : scoreboard(match);
    }),
  );

  server.registerTool(
    "validate_api_key",
    {
      title: "Check Leetify API key",
      description: "Checks whether the configured Leetify API key is accepted (GET /api-key/validate), and shows the server's setup: who \"me\" is, and whether the unofficial and login tools are turned on.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async () => {
      const valid = await client.validateKey();
      const me = await getMainPlayer().catch(() => undefined);
      return {
        valid,
        api_key_source: ctx.keySource,
        my_player: me ? ("steam64" in me ? me.steam64 : me.leetifyId) : null,
        my_player_source: ctx.defaultPlayer ? "config" : me ? "set_context" : null,
        other_players_allowed: ctx.allowOtherPlayers,
        unofficial_tools: ctx.internal ? "on (LEETIFY_UNOFFICIAL=true)" : "off: the operator can turn them on with LEETIFY_UNOFFICIAL=true (undocumented internal Leetify endpoints, outside the official API)",
        login_tools:
          ctx.internal?.hasSession && ctx.defaultPlayer
            ? "on (LEETIFY_SESSION_TOKEN set, for the configured player)"
            : "off: only on a personal instance with LEETIFY_STEAM64_ID, LEETIFY_UNOFFICIAL=true and LEETIFY_SESSION_TOKEN",
      };
    }),
  );

  // ── "me" for this session ──────────────────────────────────────────────────

  if (!ctx.defaultPlayer) {
    server.registerTool(
      "set_context",
      {
        title: "Set the user context",
        description:
          'Sets who "me" is for the rest of this session, so later tools can be called without a player ("my ADR", "my last match"). Call it once when the user says who they are. Needs the slug of their Steam custom URL (the <name> in steamcommunity.com/id/<name>, not the display name); if they have no custom URL, their Steam64 ID (17 digits, starts with 7656119). A Steam or Leetify profile link works too. Kept in memory for this session only; call again to change it.',
        inputSchema: { player: z.string().describe(PLAYER_ID) },
        annotations: { readOnlyHint: false, idempotentHint: true, openWorldHint: true },
      },
      handle(async ({ player }) => {
        const p = await toPlayerId(player);
        const profile = await client.getProfile(p); // fails clearly if Leetify doesn't know the player
        sessionPlayer = { steam64: profile.steam64_id };
        return { my_player: { name: profile.name, steam64_id: profile.steam64_id }, note: 'Tools now default to this player for "me" in this session.' };
      }),
    );
  }

  // ── Profile slices ─────────────────────────────────────────────────────────

  server.registerTool(
    "get_ratings",
    {
      title: "Get skill ratings",
      description:
        "Leetify skill ratings of a player: aim, positioning, utility (0-100 scores) and clutch, opening, CT and T Leetify Rating (raw values; the app shows them ×100 with a sign, e.g. clutch 0.0967 → '+9.67'). With the unofficial tools on, also utility quality and quantity (0-100 scores)." + " " + PROFILE_UNITS,
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      const out: Record<string, unknown> = { name: p.name, steam64_id: p.steam64_id, ...p.rating };
      if (ctx.internal) {
        // Leetify's mini profile splits the utility rating into quality and quantity.
        const r = (await ctx.internal.miniProfile(p.steam64_id).catch(() => null))?.ratings;
        if (r) out.utility_details = { utilityQuality: r.utilityQuality, utilityQuantity: r.utilityQuantity, gamesPlayed: r.gamesPlayed, source: "Leetify internal API (unofficial)" };
      }
      return out;
    }),
  );

  server.registerTool(
    "get_ranks",
    {
      title: "Get ranks",
      description:
        `A player's current ranks: Premier CS Rating, FACEIT level (1-10) and Elo, Wingman and per-map Competitive rank as CS2 skill groups (1 = Silver I … 18 = The Global Elite; show the rank name; only maps with a rank), Renown, and the Leetify Rating of the last 30 matches (already on display scale: 0.78 → "+0.78"). "rank" holds the player's rank per mode: Leetify's current value, or, if Leetify reports none (expired or not played this season), the rank from the player's most recent match of that mode within their last 100 matches. A rank only changes when its mode is played, so present it as the player's rank. null means no rank is known. The raw API fields follow unchanged under "api". With the unofficial tools on, ranks missing from the API are filled from Leetify's internal data (as a name, e.g. "Gold Nova 3" or "FACEIT Level 4"), "competitive_latest" is the most recent Competitive rank of any map, and "best_all_time" holds the best rank ever per mode.`,
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      const { competitive, ...rest } = p.ranks;
      const last = lastSeenRanks(p.recent_matches ?? []);
      // A rank only changes when its mode is played, so the last rank seen still is the rank.
      const pick = (current: number | null | undefined, mode: string) => current || last[mode]?.rank || null;
      const rank: Record<string, unknown> = {
        premier: pick(rest.premier, "premier"),
        wingman: pick(rest.wingman, "wingman"),
        faceit_level: rest.faceit || null,
        faceit_elo: rest.faceit_elo || null,
        renown: rest.renown || null,
        competitive: (competitive ?? []).filter((c) => c.rank > 0),
        leetify_rating: rest.leetify,
      };
      const out: Record<string, unknown> = { name: p.name, steam64_id: p.steam64_id, rank };
      if (ctx.internal) {
        // The extension summary knows the latest rank of every mode (also outside the last
        // 100 matches) and the best one of all time.
        const summary = await ctx.internal.summary(p.steam64_id).catch(() => null);
        const modes: Record<string, { latest: unknown; max: unknown; elo: unknown }> = {};
        for (const r of summary?.ranks ?? []) {
          modes[String(r.dataSource).toLowerCase()] = { latest: rankValue(r.latest), max: rankValue(r.max), elo: r.latestEloFormatted ?? null };
        }
        rank.premier ??= modes.premier?.latest ?? null;
        rank.wingman ??= modes.wingman?.latest ?? null;
        // FACEIT level and Elo come together from the summary: it is fresher than the public API's faceit_elo.
        if (modes.faceit?.latest) {
          rank.faceit_level = modes.faceit.latest;
          rank.faceit_elo = modes.faceit.elo ? Number(modes.faceit.elo) : rank.faceit_elo;
        }
        if (modes.competitive?.latest) rank.competitive_latest = modes.competitive.latest;
        if (summary) {
          out.best_all_time = Object.fromEntries(Object.entries(modes).map(([m, v]) => [m, v.max]).filter(([, v]) => v != null));
        }
      }
      // Every look at "me" also feeds the FACEIT Elo tracking (when it is on); a failure there is not this tool's.
      if (faceit && (await faceit.steam64().catch(() => null)) === p.steam64_id) {
        try {
          recordElo(faceit, p.steam64_id, { elo: faceitNumber(rank.faceit_elo), level: faceitNumber(rank.faceit_level), nickname: null });
        } catch {}
      }
      out.api = { ...rest };
      return out;
    }),
  );

  server.registerTool(
    "get_rank_history",
    {
      title: "Get rank history",
      description:
        "The rank a player had in each of their last 100 matches (from the profile's recent matches), newest first, for Premier (CS Rating), Competitive (skill group of that map) and Wingman (skill group). Use it for rank progression or the last known rank when the current one has expired. Matches without a rank (0) are left out. Ranks older than these 100 matches are not available in the API. With the unofficial tools on, each match also has rank_change (Premier: CS Rating points won or lost; Competitive/Wingman: skill groups up or down).",
      inputSchema: { player, mode: z.enum(["premier", "competitive", "wingman"]).optional().describe("Only this mode.") },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, mode }) => {
      const p = await client.getProfile(await resolve(player));
      const history = (p.recent_matches ?? [])
        .map((m) => ({ mode: RANK_TYPES[String(m.rank_type)], game_id: m.id, finished_at: m.finished_at, map_name: m.map_name, rank: m.rank, outcome: m.outcome }))
        .filter((m) => m.mode && m.rank > 0 && (!mode || m.mode === mode))
        .sort((a, b) => b.finished_at.localeCompare(a.finished_at));
      if (ctx.internal) {
        // One request for all matches: the internal API knows by how much each one changed the rank.
        const ids = (p.recent_matches ?? []).map((m) => m.id);
        const lines = await ctx.internal.gamesByIds(ids, p.steam64_id).catch(() => []);
        const change = new Map(lines.map((g) => [g.id as string, g.playerStats?.[0]?.dataSourceRanks?.rankValueChange ?? null]));
        for (const h of history as Record<string, unknown>[]) h.rank_change = change.get(h.game_id as string) ?? null;
      }
      return { name: p.name, steam64_id: p.steam64_id, matches_with_rank: history.length, history };
    }),
  );

  server.registerTool(
    "get_lifetime_stats",
    {
      title: "Get lifetime averages",
      description:
        "Leetify's long-term averages for a player, exactly as Leetify returns them: winrate (fraction), total matches, reaction time, preaim, accuracy, spray accuracy, counter-strafing, opening duels, trades, flashes and HE damage." + " " + PROFILE_UNITS,
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      return {
        name: p.name,
        steam64_id: p.steam64_id,
        winrate: p.winrate,
        total_matches: p.total_matches,
        first_match_date: p.first_match_date,
        ...p.stats,
      };
    }),
  );

  // ── Single-number tools ────────────────────────────────────────────────────

  const single = (
    name: string,
    title: string,
    description: string,
    pick: (a: ReturnType<typeof aggregate>) => Record<string, unknown>,
    perMatch: (l: ReturnType<typeof matchLine>) => Record<string, unknown>,
  ) =>
    server.registerTool(
      name,
      {
        title,
        description: `${description} Covers the player's most recent matches (default 20), optionally filtered by map or source. "per_match" holds Leetify's values unchanged; "computed" holds totals/averages this server derived from them. ${PER_MATCH_UNITS}`,
        inputSchema: { player, matches: matchCount(20), map: mapFilter, data_source: sourceFilter },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      handle(async ({ player, matches, map, data_source }) => {
        const { steam64, ms } = await playerMatches(player, { matches, map, source: data_source }, 20);
        return {
          steam64_id: steam64,
          ...period(ms),
          computed: { note: COMPUTED_NOTE, ...pick(aggregate(ms)) },
          per_match: ms.map((m) => {
            const l = matchLine(m);
            return { game_id: l.game_id, finished_at: l.finished_at, map_name: l.map_name, ...perMatch(l) };
          }),
        };
      }),
    );

  single(
    "get_adr",
    "Get ADR (damage per round)",
    "Damage per round, Leetify's dpr field (commonly called ADR). The computed dpr over all listed matches is total_damage / rounds_count.",
    (a) => ({ dpr: a.dpr, total_damage: a.total_damage, rounds_count: a.rounds_count }),
    (l) => ({ dpr: l.dpr }),
  );
  single(
    "get_kd",
    "Get K/D",
    "Kills, deaths, assists and Leetify's kd_ratio per match. The computed kd_ratio is total_kills / total_deaths.",
    (a) => ({ kd_ratio: a.kd_ratio, total_kills: a.total_kills, total_deaths: a.total_deaths, total_assists: a.total_assists }),
    (l) => ({ total_kills: l.total_kills, total_deaths: l.total_deaths, total_assists: l.total_assists, kd_ratio: l.kd_ratio }),
  );
  single(
    "get_headshot_rate",
    "Get headshots",
    "Headshot kills and Leetify's head accuracy (accuracy_head, a fraction) per match. The computed hs_kill_share is total_hs_kills / total_kills.",
    (a) => ({ hs_kill_share: a.hs_kill_share, total_hs_kills: a.total_hs_kills, total_kills: a.total_kills, avg_accuracy_head: a.avg_accuracy_head }),
    (l) => ({ total_hs_kills: l.total_hs_kills, total_kills: l.total_kills, accuracy_head: l.accuracy_head }),
  );
  single(
    "get_win_rate",
    "Get win rate",
    "Results of recent matches (outcome read from the team scores). The computed win_share is wins / matches. For Leetify's own lifetime winrate use get_lifetime_stats.",
    (a) => ({ win_share: a.win_share, wins: a.wins, losses: a.losses, ties: a.ties }),
    (l) => ({ outcome: l.outcome, team_score: l.team_score, enemy_score: l.enemy_score }),
  );
  single(
    "get_leetify_rating",
    "Get Leetify Rating",
    "Leetify Rating per match (leetify_rating, plus CT and T side), as Leetify returns it. The computed leetify_rating is weighted by rounds, the way Leetify averages it (over the last 30 matches it equals the profile's rating). For Leetify's own CT/T side ratings use get_ratings.",
    (a) => ({ leetify_rating: a.leetify_rating }),
    (l) => ({ leetify_rating: l.leetify_rating, ct_leetify_rating: l.ct_leetify_rating, t_leetify_rating: l.t_leetify_rating }),
  );

  // ── Breakdowns (official per-match fields, grouped by topic) ───────────────

  const ratio = (a: number, b: number, d = 4) => (b ? Math.round((a / b) * 10 ** d) / 10 ** d : null);

  const breakdown = (
    name: string,
    title: string,
    description: string,
    fields: { counts: string[]; values: string[]; lifetime: RegExp },
    derive: (t: Record<string, number>) => Record<string, unknown>,
  ) =>
    server.registerTool(
      name,
      {
        title,
        description: `${description} Covers the player's most recent matches (default 20), optionally filtered by map or source. "per_match" holds Leetify's values unchanged; "computed" holds totals and ratios this server derived from them; "lifetime" holds Leetify's own long-term averages from the profile (already 0-100 percentages, unlike the per-match fractions). ${PER_MATCH_UNITS}`,
        inputSchema: { player, matches: matchCount(20), map: mapFilter, data_source: sourceFilter },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      handle(async ({ player, matches, map, data_source }) => {
        const { steam64, ms } = await playerMatches(player, { matches, map, source: data_source }, 20);
        const totals: Record<string, number> = {};
        for (const f of fields.counts) totals[f] = ms.reduce((a, m) => a + (Number(m.me[f]) || 0), 0);
        const stats = (await client.getProfile({ steam64 }).catch(() => null))?.stats ?? {};
        return {
          steam64_id: steam64,
          ...period(ms),
          computed: { note: COMPUTED_NOTE, ...Object.fromEntries(Object.entries(totals).map(([k, v]) => [`total_${k}`, v])), ...derive(totals) },
          lifetime: Object.fromEntries(Object.entries(stats).filter(([k]) => fields.lifetime.test(k))),
          per_match: ms.map((m) => ({
            game_id: m.match.id,
            finished_at: m.match.finished_at,
            map_name: m.match.map_name,
            ...Object.fromEntries([...fields.counts, ...fields.values].map((f) => [f, m.me[f] ?? null])),
          })),
        };
      }),
    );

  breakdown(
    "get_utility_stats",
    "Get utility stats",
    "Grenade usage: flashbangs (thrown, enemies and teammates flashed, average blind duration, flashes leading to kills, flash assists), HE damage to enemies and teammates, molotovs, smokes, and the value of unused utility on death.",
    {
      counts: ["flashbang_thrown", "flashbang_hit_foe", "flashbang_hit_friend", "flashbang_leading_to_kill", "flash_assist", "he_thrown", "molotov_thrown", "smoke_thrown"],
      values: ["flashbang_hit_foe_avg_duration", "he_foes_damage_avg", "he_friends_damage_avg", "utility_on_death_avg"],
      lifetime: /flash|^he_|utility/,
    },
    (t) => ({
      flashbang_hit_foe_per_flashbang: ratio(t.flashbang_hit_foe, t.flashbang_thrown),
      flashbang_hit_friend_per_flashbang: ratio(t.flashbang_hit_friend, t.flashbang_thrown),
    }),
  );

  breakdown(
    "get_aim_stats",
    "Get aim stats",
    "Aim details: shots fired and hit (body and head), accuracy (all shots, when the enemy is spotted, head), spray accuracy, counter-strafing (good and bad shots), crosshair placement (preaim, degrees) and reaction time (Time to Damage).",
    {
      counts: ["shots_fired", "shots_fired_enemy_spotted", "shots_hit_enemy_spotted", "shots_hit_foe", "counter_strafing_shots_all", "counter_strafing_shots_good", "counter_strafing_shots_bad"],
      values: ["accuracy", "accuracy_enemy_spotted", "accuracy_head", "spray_accuracy", "counter_strafing_shots_good_ratio", "preaim", "reaction_time"],
      lifetime: /accuracy|counter_strafing|preaim|reaction_time/,
    },
    (t) => ({
      accuracy_enemy_spotted: ratio(t.shots_hit_enemy_spotted, t.shots_fired_enemy_spotted),
      counter_strafing_shots_good_ratio: ratio(t.counter_strafing_shots_good, t.counter_strafing_shots_all),
    }),
  );

  breakdown(
    "get_trade_stats",
    "Get trade stats",
    "Trading: trade kills (chances to avenge a teammate, attempts, successes) and traded deaths (chances for teammates to avenge you, attempts, successes), with Leetify's per-match percentages.",
    {
      counts: ["trade_kill_opportunities", "trade_kill_attempts", "trade_kills_succeed", "traded_death_opportunities", "traded_death_attempts", "traded_deaths_succeed"],
      values: ["trade_kill_attempts_percentage", "trade_kills_success_percentage", "traded_death_attempts_percentage", "traded_deaths_success_percentage"],
      lifetime: /trade/,
    },
    (t) => ({
      trade_kill_attempts_percentage: ratio(t.trade_kill_attempts, t.trade_kill_opportunities),
      trade_kills_success_percentage: ratio(t.trade_kills_succeed, t.trade_kill_opportunities),
      traded_death_attempts_percentage: ratio(t.traded_death_attempts, t.traded_death_opportunities),
      traded_deaths_success_percentage: ratio(t.traded_deaths_succeed, t.traded_death_opportunities),
    }),
  );

  server.registerTool(
    "get_opening_duel_stats",
    {
      title: "Get opening duel stats",
      description:
        "Opening duels (the first kill of a round): Leetify's long-term success rate and aggression success per side (CT and T, 0-100 percentages) and the opening rating (raw, shown ×100 with a sign). For every single opening duel of one match use get_match_opening_duels.",
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      return {
        name: p.name,
        steam64_id: p.steam64_id,
        opening_rating: p.rating.opening,
        ...Object.fromEntries(Object.entries(p.stats).filter(([k]) => /opening/.test(k))),
      };
    }),
  );

  // ── Aggregates ─────────────────────────────────────────────────────────────

  server.registerTool(
    "get_stats_summary",
    {
      title: "Get recent form",
      description:
        "A player's recent form over the last N matches, computed by this server from Leetify's per-match values: wins/losses, damage per round (dpr), K/D, headshot kills, round-weighted Leetify Rating, accuracy, reaction time (seconds), preaim, multi-kills and MVPs, plus a per-map breakdown. Units follow the API (shares are fractions)." + " " + PER_MATCH_UNITS,
      inputSchema: { player, matches: matchCount(20), map: mapFilter, data_source: sourceFilter },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, matches, map, data_source }) => {
      const { steam64, ms } = await playerMatches(player, { matches, map, source: data_source }, 20);
      return { steam64_id: steam64, name: ms[0].me.name, ...period(ms), computed: { ...aggregate(ms), by_map: byMap(ms) } };
    }),
  );

  server.registerTool(
    "get_map_stats",
    {
      title: "Get stats per map",
      description:
        "Per-map breakdown (matches, wins, win_share, dpr, kd_ratio, hs_kill_share, round-weighted Leetify Rating) computed by this server from the player's recent matches (default: all available, up to 100). Use it for best/worst map questions." + " " + PER_MATCH_UNITS,
      inputSchema: { player, matches: matchCount(100), data_source: sourceFilter },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, matches, data_source }) => {
      const { steam64, ms } = await playerMatches(player, { matches, source: data_source }, 100);
      return { steam64_id: steam64, ...period(ms), computed: { note: COMPUTED_NOTE, by_map: byMap(ms) } };
    }),
  );

  server.registerTool(
    "get_last_match",
    {
      title: "Get last match",
      description: "The player's most recent match: their own line (result, score, kills/deaths/assists, dpr, headshot kills, Leetify Rating) and the full scoreboard of both teams, values as Leetify returns them." + " " + PER_MATCH_UNITS,
      inputSchema: { player, data_source: sourceFilter },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, data_source }) => {
      const { ms } = await playerMatches(player, { matches: 1, source: data_source }, 1);
      // The history only holds this player's line; the scoreboard needs the match endpoint.
      const match = await client.getMatch(ms[0].match.id);
      return { you: matchLine(ms[0]), scoreboard: scoreboard(match) };
    }),
  );

  server.registerTool(
    "compare_players",
    {
      title: "Compare players",
      description:
        `Side-by-side comparison of 2-5 players: Leetify ranks and ratings as returned, plus recent form computed by this server (win_share, dpr, kd_ratio, hs_kill_share, round-weighted Leetify Rating). If only one player is given, they are compared with "me" (the configured player or the one set with set_context).` + " " + PER_MATCH_UNITS,
      inputSchema: {
        players: z.array(z.string()).min(1).max(5).describe("Steam64 IDs, Leetify user IDs, profile URLs or Steam custom URL names."),
        matches: matchCount(20),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ players, matches }) => {
      // "" resolves to "me", so a single player is compared with the current user.
      const list = players.length === 1 ? ["", ...players] : players;
      if (list.length < 2) throw new LeetifyError("Give at least two players to compare.");
      return Promise.all(
        list.map(async (input) => {
          const p = await resolve(input);
          const profile = await client.getProfile(p);
          let form: unknown = null;
          try {
            const { ms } = await playerMatches(input, { matches }, 20);
            const a = aggregate(ms);
            form = {
              note: COMPUTED_NOTE,
              matches: a.matches,
              win_share: a.win_share,
              dpr: a.dpr,
              kd_ratio: a.kd_ratio,
              hs_kill_share: a.hs_kill_share,
              leetify_rating: a.leetify_rating,
            };
          } catch (e) {
            form = { error: e instanceof Error ? e.message : String(e) };
          }
          const { competitive: _competitive, ...ranks } = profile.ranks;
          return { name: profile.name, steam64_id: profile.steam64_id, ranks, rating: profile.rating, winrate: profile.winrate, computed_recent_form: form };
        }),
      );
    }),
  );

  server.registerTool(
    "get_recent_teammates",
    {
      title: "Get recent teammates",
      description:
        "Players the given player has played with most often recently, with their names, number of shared matches, Premier rating and Leetify profile privacy.",
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const profile = await client.getProfile(await resolve(player));
      return Promise.all(
        (profile.recent_teammates ?? []).map(async (t) => {
          const mate = await client.getProfile({ steam64: t.steam64_id }).catch(() => null);
          return {
            steam64_id: t.steam64_id,
            name: mate?.name ?? null,
            recent_matches_together: t.recent_matches_count,
            premier: mate?.ranks.premier ?? null,
            privacy_mode: mate?.privacy_mode ?? "unknown",
          };
        }),
      );
    }),
  );

  registerUnofficialTools(server, ctx, { player, resolve, steam64Of, matchCount, sourceFilter });
  registerFaceitTools(server, faceit);
}

/** The current FACEIT Elo from Leetify: its internal data is fresher than the public API's faceit_elo. */
async function currentElo(ctx: Pick<ToolContext, "client" | "internal">, steam64: string): Promise<CurrentElo> {
  if (ctx.internal) {
    const side = await ctx.internal.platforms(steam64);
    const fc = side.platforms?.faceit;
    const rank = (side.ranks ?? []).find((r: { dataSource?: string }) => r.dataSource === "faceit");
    return { elo: faceitNumber(fc?.latestElo), level: faceitNumber(rank?.latest), nickname: fc?.nickname ?? null };
  }
  const ranks = (await ctx.client.getProfile({ steam64 })).ranks;
  return { elo: faceitNumber(ranks.faceit_elo), level: faceitNumber(ranks.faceit), nickname: null };
}

/**
 * FACEIT Elo tracking of the configured player (LEETIFY_STEAM64_ID) outside any session,
 * for the scheduled check. Undefined without tracking or without a configured player.
 */
export function configuredFaceit(ctx: Pick<ToolContext, "client" | "internal" | "faceit" | "defaultPlayer">): FaceitContext | undefined {
  const { faceit: store, defaultPlayer } = ctx;
  if (!store || !defaultPlayer) return undefined;
  let me: Promise<string> | undefined;
  const lookUp = async () => {
    const p = parsePlayer(defaultPlayer);
    if ("vanity" in p) return resolveVanity(p.vanity, 10_000);
    return "steam64" in p ? p.steam64 : (await ctx.client.getProfile(p)).steam64_id;
  };
  return {
    store,
    // Looked up once; a failed lookup is tried again at the next check.
    steam64: () => (me ??= lookUp().catch((e) => ((me = undefined), Promise.reject(e)))),
    current: (steam64) => currentElo(ctx, steam64),
  };
}

/** A FACEIT Elo or level as Leetify gives it: 945, "945", "1,058" or "FACEIT Level 4". */
function faceitNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : null;
  const m = typeof v === "string" ? v.replace(/[,.](?=\d{3}\b)/g, "").match(/\d+/) : null;
  return m ? Number(m[0]) : null;
}

/** rank_type values seen in Leetify's recent matches. */
const RANK_TYPES: Record<string, "premier" | "competitive" | "wingman"> = { "11": "premier", "12": "competitive", "7": "wingman" };

/** A rank from Leetify's internal summary: a number (CS Rating) or { label: "Gold Nova 3" }. */
function rankValue(r: unknown): number | string | null {
  if (r && typeof r === "object") return ((r as { label?: string }).label ?? null);
  return typeof r === "number" && r > 0 ? r : null;
}

/** Newest non-zero rank per mode in the profile's recent matches. */
function lastSeenRanks(recent: { rank_type: number | string; rank: number; finished_at: string; map_name: string }[]) {
  const out: Record<string, { rank: number; finished_at: string; map_name: string }> = {};
  for (const m of [...recent].sort((a, b) => b.finished_at.localeCompare(a.finished_at))) {
    const mode = RANK_TYPES[String(m.rank_type)];
    if (mode && m.rank > 0 && !out[mode]) out[mode] = { rank: m.rank, finished_at: m.finished_at, map_name: m.map_name };
  }
  return out;
}

function normalizeMap(m: string): string {
  return m.trim().toLowerCase().replace(/^(de|cs|ar)_/, "");
}

