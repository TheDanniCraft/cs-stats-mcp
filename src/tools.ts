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
import { byMap, forPlayer, matchLine, scoreboard, summarize, type PlayerMatch } from "./stats.js";

export interface ToolContext {
  client: LeetifyClient;
  mode: "single" | "multi";
  defaultPlayer?: string;
  allowOtherPlayers: boolean;
}

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/**
 * Leetify's developer guidelines require crediting "Data Provided by Leetify"
 * and linking back with "View on Leetify" wherever their data is shown.
 */
const ok = (data: unknown): ToolResult => {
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
    if (!steam64 && typeof o.steam64_id === "string") steam64 = o.steam64_id;
    if (!gameId && typeof o.game_id === "string") gameId = o.game_id;
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  walk(data, 0);
  const out: string[] = [];
  if (steam64) out.push(`https://leetify.com/app/profile/${steam64}`);
  if (gameId) out.push(`https://leetify.com/app/match-details/${gameId}`);
  return out;
}
const fail = (message: string): ToolResult => ({ content: [{ type: "text", text: message }], isError: true });

function handle<A>(fn: (args: A) => Promise<unknown>) {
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

  const PLAYER_ID = "Steam64 ID (17 digits, starts with 7656119), Leetify user ID, or Steam/Leetify profile URL.";
  // Without a main player (multi mode, or none configured) the player is required, so the model
  // can't silently assume an identity it doesn't know.
  const player = ctx.defaultPlayer
    ? z.string().optional().describe(`${PLAYER_ID} Omit to use the configured main player.`)
    : z.string().describe(PLAYER_ID);

  // ── Player resolution ──────────────────────────────────────────────────────

  const mainPlayer = ctx.defaultPlayer ? parsePlayer(ctx.defaultPlayer) : undefined;

  async function resolve(input?: string): Promise<PlayerId> {
    if (!input?.trim()) {
      if (!mainPlayer) {
        throw new LeetifyError(
          ctx.mode === "multi"
            ? "No player given. This is a shared instance without a main player: pass the Steam64 ID or profile link of the player you mean."
            : "No player given and no main player configured. Pass a Steam64 ID, or set LEETIFY_STEAM64_ID.",
        );
      }
      return mainPlayer;
    }
    const p = parsePlayer(input);
    if (!ctx.allowOtherPlayers) {
      if (!mainPlayer) throw new LeetifyError("Solo mode is on (LEETIFY_ALLOW_OTHER_PLAYERS=false) but LEETIFY_STEAM64_ID is not set.");
      const same = samePlayer(p, mainPlayer) || (await steam64Of(p)) === (await steam64Of(mainPlayer));
      if (!same) throw new LeetifyError("This server is in solo mode: only the configured main player can be looked up.");
    }
    return p;
  }

  async function steam64Of(p: PlayerId): Promise<string> {
    return "steam64" in p ? p.steam64 : (await client.getProfile(p)).steam64_id;
  }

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
        "Full Leetify profile of a CS2 player (GET /v3/profile): name, privacy, win rate, total matches, bans, ranks (Premier, FACEIT, Wingman, Renown, per-map Competitive), skill ratings (aim, positioning, utility, clutch, opening), lifetime averages and recent teammates. The 100 recent matches are left out unless include_recent_matches is true.",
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
        "A player's recent matches (GET /v3/profile/matches, up to 100), newest first. By default one compact line per match (map, result, score, K/D/A, ADR, HS%, Leetify rating, game_id). Set full=true for all ~60 stats of this player per match (large). For the other nine players of a match use get_match with its game_id.",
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
        "One match by its Leetify game ID (GET /v2/matches/{gameId}), e.g. a game_id from get_match_history. By default a scoreboard per team (K/D/A, ADR, HS%, rating). Set full=true for every stat Leetify has per player (aim, utility, flashes, trades, multi-kills…).",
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
        "One match looked up by its ID on the platform it was played on (GET /v2/matches/{dataSource}/{dataSourceId}), e.g. a FACEIT match ID. Returns a scoreboard, or the raw data with full=true.",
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
      description: "Checks whether the configured Leetify API key is accepted (GET /api-key/validate).",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async () => {
      const valid = await client.validateKey();
      return { valid, mode: ctx.mode, main_player: ctx.defaultPlayer ?? null, other_players_allowed: ctx.allowOtherPlayers };
    }),
  );

  // ── Profile slices ─────────────────────────────────────────────────────────

  server.registerTool(
    "get_ratings",
    {
      title: "Get skill ratings",
      description:
        "Leetify skill ratings of a player: aim, positioning, utility (0-100 scores) and clutch, opening, CT and T Leetify rating (raw Leetify values).",
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      return { name: p.name, steam64_id: p.steam64_id, ...p.rating };
    }),
  );

  server.registerTool(
    "get_ranks",
    {
      title: "Get ranks",
      description:
        "A player's current ranks: Premier rating, FACEIT level and Elo, Wingman, Renown, Leetify rating, and Competitive rank per map (only maps with a rank).",
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      const { competitive, ...rest } = p.ranks;
      return {
        name: p.name,
        steam64_id: p.steam64_id,
        ...rest,
        leetify: rest.leetify == null ? null : Math.round(rest.leetify * 100) / 100,
        competitive: (competitive ?? []).filter((c) => c.rank > 0),
      };
    }),
  );

  server.registerTool(
    "get_lifetime_stats",
    {
      title: "Get lifetime averages",
      description:
        "Leetify's long-term averages for a player: win rate, total matches, reaction time, preaim, accuracy, spray accuracy, counter-strafing, opening duels, trades, flashes and HE damage.",
      inputSchema: { player },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player }) => {
      const p = await client.getProfile(await resolve(player));
      return {
        name: p.name,
        steam64_id: p.steam64_id,
        win_rate_percent: Math.round(p.winrate * 1000) / 10,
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
    pick: (s: ReturnType<typeof summarize>) => Record<string, unknown>,
    perMatch: (l: ReturnType<typeof matchLine>) => unknown,
  ) =>
    server.registerTool(
      name,
      {
        title,
        description: `${description} Over the player's most recent matches (default 20), optionally filtered by map or source. Includes the value per match.`,
        inputSchema: { player, matches: matchCount(20), map: mapFilter, data_source: sourceFilter },
        annotations: { readOnlyHint: true, openWorldHint: true },
      },
      handle(async ({ player, matches, map, data_source }) => {
        const { steam64, ms } = await playerMatches(player, { matches, map, source: data_source }, 20);
        return {
          steam64_id: steam64,
          ...pick(summarize(ms)),
          ...period(ms),
          per_match: ms.map((m) => {
            const l = matchLine(m);
            return { map: l.map, finished_at: l.finished_at, value: perMatch(l) };
          }),
        };
      }),
    );

  single("get_adr", "Get ADR", "Average damage per round (ADR), weighted by rounds played.", (s) => ({ adr: s.adr, rounds: s.rounds }), (l) => l.adr);
  single(
    "get_kd",
    "Get K/D",
    "Kill/death ratio, kills, deaths, assists and kills per round.",
    (s) => ({ kd_ratio: s.kd_ratio, kills: s.kills, deaths: s.deaths, assists: s.assists, kills_per_round: s.kills_per_round }),
    (l) => `${l.kills}/${l.deaths}/${l.assists}`,
  );
  single(
    "get_headshot_rate",
    "Get headshot rate",
    "Share of kills that were headshots (HS%), plus head accuracy.",
    (s) => ({ headshot_kill_percent: s.headshot_kill_percent, avg_head_accuracy_percent: s.avg_head_accuracy_percent }),
    (l) => l.headshot_kill_percent,
  );
  single(
    "get_win_rate",
    "Get win rate",
    "Wins, losses, ties and win rate.",
    (s) => ({ win_rate_percent: s.win_rate_percent, wins: s.wins, losses: s.losses, ties: s.ties }),
    (l) => `${l.outcome} ${l.score}`,
  );
  single(
    "get_leetify_rating",
    "Get Leetify rating",
    "Average Leetify rating per match (raw API value; positive means above average impact), also split into CT and T side.",
    (s) => ({ avg_leetify_rating: s.avg_leetify_rating, avg_ct_leetify_rating: s.avg_ct_leetify_rating, avg_t_leetify_rating: s.avg_t_leetify_rating }),
    (l) => l.leetify_rating,
  );

  // ── Aggregates ─────────────────────────────────────────────────────────────

  server.registerTool(
    "get_stats_summary",
    {
      title: "Get recent form",
      description:
        "Summary of a player's recent form: win rate, ADR, K/D, HS%, Leetify rating, accuracy, reaction time, preaim, multi-kills and MVPs over the last N matches, plus a per-map breakdown.",
      inputSchema: { player, matches: matchCount(20), map: mapFilter, data_source: sourceFilter },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, matches, map, data_source }) => {
      const { steam64, ms } = await playerMatches(player, { matches, map, source: data_source }, 20);
      return { steam64_id: steam64, name: ms[0].me.name, ...period(ms), ...summarize(ms), maps: byMap(ms) };
    }),
  );

  server.registerTool(
    "get_map_stats",
    {
      title: "Get stats per map",
      description:
        "Per-map breakdown (matches, win rate, ADR, K/D, HS%, Leetify rating) over the player's recent matches (default: all available, up to 100). Use it for best/worst map questions.",
      inputSchema: { player, matches: matchCount(100), data_source: sourceFilter },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ player, matches, data_source }) => {
      const { steam64, ms } = await playerMatches(player, { matches, source: data_source }, 100);
      return { steam64_id: steam64, ...period(ms), maps: byMap(ms) };
    }),
  );

  server.registerTool(
    "get_last_match",
    {
      title: "Get last match",
      description: "The player's most recent match: their own line (result, score, K/D/A, ADR, HS%, rating) and the full scoreboard of both teams.",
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
        `Side-by-side comparison of 2-5 players: ranks, skill ratings and recent form (win rate, ADR, K/D, HS%, Leetify rating).${ctx.defaultPlayer ? " If only one player is given, they are compared with the main player." : ""}`,
      inputSchema: {
        players: z.array(z.string()).min(ctx.defaultPlayer ? 1 : 2).max(5).describe("Steam64 IDs, Leetify user IDs or profile URLs."),
        matches: matchCount(20),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    handle(async ({ players, matches }) => {
      const list = players.length === 1 && ctx.defaultPlayer ? [ctx.defaultPlayer, ...players] : players;
      if (list.length < 2) throw new LeetifyError("Give at least two players to compare.");
      return Promise.all(
        list.map(async (input) => {
          const p = await resolve(input);
          const profile = await client.getProfile(p);
          let form: unknown = null;
          try {
            const { ms } = await playerMatches(input, { matches }, 20);
            const s = summarize(ms);
            form = {
              matches: s.matches,
              win_rate_percent: s.win_rate_percent,
              adr: s.adr,
              kd_ratio: s.kd_ratio,
              headshot_kill_percent: s.headshot_kill_percent,
              avg_leetify_rating: s.avg_leetify_rating,
            };
          } catch (e) {
            form = { error: e instanceof Error ? e.message : String(e) };
          }
          const { competitive: _competitive, ...ranks } = profile.ranks;
          return { name: profile.name, steam64_id: profile.steam64_id, ranks, rating: profile.rating, recent_form: form };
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
}

function normalizeMap(m: string): string {
  return m.trim().toLowerCase().replace(/^(de|cs|ar)_/, "");
}

