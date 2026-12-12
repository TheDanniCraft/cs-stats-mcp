/**
 * Tools on Leetify's internal web API (see internal.ts). UNOFFICIAL.
 *
 * They are always listed, so users can see what exists. When they are turned off,
 * each one is listed with a short description and returns a message telling how
 * to turn it on and what that means, instead of data.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type ZodRawShape } from "zod";
import { LOGIN_OFF, ROUND_ECONOMY, SIDE, UNOFFICIAL_OFF, type Json } from "./internal.js";
import { LeetifyError, type PlayerId } from "./leetify.js";
import { COMPUTED_NOTE } from "./stats.js";
import { fail, handle, type ToolContext } from "./tools.js";

export interface Helpers {
  player: z.ZodOptional<z.ZodString>;
  resolve(input?: string): Promise<PlayerId>;
  steam64Of(p: PlayerId): Promise<string>;
  matchCount(def: number): z.ZodOptional<z.ZodNumber>;
  sourceFilter: z.ZodOptional<z.ZodString>;
}

const INTERNAL_UNITS =
  "Values come from Leetify's internal API under its own (camelCase) names: shares such as hsp, kast, accuracy*, *Percentage and firstBulletAccuracy are 0-1 fractions (show ×100 as %), reactionTime and timeToKill are seconds, aimRating/aim/utility/positioning are 0-100 scores, leetifyRating values are raw (show ×100 with a sign), hltvRating is shown as is (1.09).";

const gameId = z.string().describe("Leetify game ID (UUID), e.g. a game_id from get_match_history.");

export function registerUnofficialTools(server: McpServer, ctx: ToolContext, h: Helpers) {
  const internal = ctx.internal;
  const login = !!internal?.hasSession;

  /** Registers a tool, or, when its feature is off, a stub that explains how to turn it on. */
  function tool<S extends ZodRawShape>(
    name: string,
    needs: "unofficial" | "login",
    meta: { title: string; summary: string; details: string; inputSchema: S },
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    run: (args: any) => Promise<unknown>,
  ) {
    const on = needs === "login" ? login : !!internal;
    const annotations = { readOnlyHint: true, openWorldHint: true };
    if (!on) {
      const how = needs === "login" ? "LEETIFY_UNOFFICIAL=true and LEETIFY_SESSION_TOKEN" : "LEETIFY_UNOFFICIAL=true";
      server.registerTool(
        name,
        { title: `${meta.title} (off)`, description: `Turned off on this server (needs ${how}). ${meta.summary} Calling it explains how to turn it on.`, annotations },
        async () => fail(needs === "login" ? LOGIN_OFF : UNOFFICIAL_OFF),
      );
      return;
    }
    const tag = needs === "login" ? "Unofficial, uses the server's Leetify login (always that account's own data)." : "Unofficial (Leetify's internal API).";
    server.registerTool(
      name,
      { title: meta.title, description: `${meta.summary} ${meta.details} ${tag}`, inputSchema: meta.inputSchema, annotations },
      // The schema is generic here, so the SDK can't infer the argument types.
      handle(run) as never,
    );
  }

  const steam64 = async (input?: string) => h.steam64Of(await h.resolve(input));

  // ── No login ─────────────────────────────────────────────────────────────────

  tool(
    "get_skill_breakdown",
    "unofficial",
    {
      title: "Get skill breakdown",
      summary: "What is behind a player's Aim and Utility ratings, compared with the average player: accuracy, headshot accuracy, counter-strafing, crosshair placement, spray, Time to Damage, flash and HE values, unused utility.",
      details:
        'From Leetify\'s browser-extension summary and mini profile. "value" and "avg" are formatted by Leetify for display (e.g. "12.34°" vs "9.15°"): show them as they are. zScore says how far the player is from the average (negative = worse, 0 = about average, positive = better). "rating_details" holds the 0-100 ratings including utility quality and quantity, and raw clutch/opening/CT/T ratings (show ×100 with a sign).',
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      const [s, mini] = await Promise.all([internal!.summary(id), internal!.miniProfile(id).catch(() => null)]);
      return {
        name: mini?.name ?? null,
        steam64_id: id,
        ratings: s.ratings,
        kd_ratio: s.kdRatio,
        win_rate: s.winRate,
        aim_skills: s.aimRatingSkills,
        aim_other: s.aimAuxSkills,
        utility_skills: s.utilityRatingSkills,
        rating_details: mini?.ratings ?? null,
        profile_urls: s.profileUrls,
        faceit_nickname: mini?.faceitNickname ?? null,
        is_banned_faceit: s.isBannedFaceit,
      };
    },
  );

  tool(
    "get_match_details",
    "unofficial",
    {
      title: "Get match details (extended)",
      summary: "Everything Leetify's match page knows about one match: the win chances before the match, team average ranks, premades (parties), each player's rank before and after, and per player HLTV rating, KAST, first bullet accuracy, time to kill, opening duels, trades and more.",
      details: `"forecasts": winProbability/loseProbability/tieProbability are 0-100 percentages, teamAvgRank is the team's average CS Rating, expectedRoundDiff the expected round difference. "parties" groups players who queued together. "ranks" per player: rank and oldRank (Premier CS Rating or skill group). "platform_stats" holds FACEIT/Esplay/GamersClub/Perfect World/Renown/Wingman data where the match has it. include_rounds adds Leetify's per-round data (often empty). full=true returns the raw object (large). ${INTERNAL_UNITS}`,
      inputSchema: {
        game_id: gameId,
        include_rounds: z.boolean().optional().describe("Add Leetify's per-round data (gamePlayerRoundSkeletonStats), if the match has it."),
        full: z.boolean().optional().describe("Return Leetify's raw match object (about 40 KB)."),
      },
    },
    async ({ game_id, include_rounds, full }) => {
      const g = await internal!.game(game_id.trim());
      if (full) return g;
      return {
        game_id: g.id,
        finished_at: g.finishedAt,
        data_source: g.dataSource,
        map_name: g.mapName,
        team_scores: g.teamScores,
        server: g.details
          ? { serverName: g.details.serverName, tickrate: g.details.tickrate, gameMode: g.details.gameMode, mpMaxrounds: g.details.mpMaxrounds, surrenderedByInitialTeamNumber: g.details.surrenderedByInitialTeamNumber }
          : null,
        has_banned_player: g.hasBannedPlayer,
        forecasts: g.winRateForecasts ?? [],
        parties: parties(g),
        players: matchPlayers(g),
        ...(include_rounds ? { has_round_data: g.hasSkeletonStats, rounds: g.gamePlayerRoundSkeletonStats ?? [] } : {}),
      };
    },
  );

  tool(
    "get_match_clutches",
    "unofficial",
    {
      title: "Get clutches of a match",
      summary: "Every clutch situation of one match (a player left alone against one or more enemies): round, 1vX, won or lost, kills.",
      details: '"handicap" is the player count difference when the clutch began: 0 = 1v1, -1 = 1v2, … -4 = 1v5. "clutchesWon" is 1 if the clutch (the round) was won, "totalKills" the kills in it. Pass player to see only theirs.',
      inputSchema: { game_id: gameId, player: h.player.describe("Only this player's clutches. Omit for everyone's.") },
    },
    async ({ game_id, player }) => {
      const id = game_id.trim();
      const [list, g] = await Promise.all([internal!.clutches(id), internal!.game(id).catch(() => null)]);
      const names = nameMap(g);
      const only = player ? await steam64(player) : undefined;
      return list
        .filter((c: Json) => !only || c.steam64Id === only)
        .map((c: Json) => ({ name: names.get(c.steam64Id) ?? null, ...c }))
        .sort((a: Json, b: Json) => a.roundNumber - b.roundNumber);
    },
  );

  tool(
    "get_match_opening_duels",
    "unofficial",
    {
      title: "Get opening duels of a match",
      summary: "Every opening duel (first kill of a round) of one match: who killed whom, with which weapon, when, whether it was traded and whether the attacker's team won the round.",
      details: "roundTime is seconds into the round. Pass player to see only duels they were in.",
      inputSchema: { game_id: gameId, player: h.player.describe("Only duels this player was in. Omit for all.") },
    },
    async ({ game_id, player }) => {
      const list = await internal!.openingDuels(game_id.trim());
      const only = player ? await steam64(player) : undefined;
      return list
        .filter((d: Json) => !only || d.attackerSteam64Id === only || d.victimSteam64Id === only)
        .sort((a: Json, b: Json) => a.round - b.round);
    },
  );

  tool(
    "get_rating_trend",
    "unofficial",
    {
      title: "Get rating trend",
      summary: "Per match for the last matches: HLTV rating, Leetify Rating, aim/utility/positioning scores, rank and rank change (CS Rating won or lost), result.",
      details: `One request for up to 100 matches. "computed" averages the HLTV rating over the listed matches (calculated by this server). ${INTERNAL_UNITS}`,
      inputSchema: { player: h.player, matches: h.matchCount(20), data_source: h.sourceFilter },
    },
    async ({ player, matches, data_source }) => {
      const p = await h.resolve(player);
      const id = await h.steam64Of(p);
      const profile = await ctx.client.getProfile(p);
      const ids = (profile.recent_matches ?? [])
        .filter((m) => !data_source || m.data_source === data_source.trim().toLowerCase())
        .slice(0, matches ?? 20)
        .map((m) => m.id);
      if (!ids.length) throw new LeetifyError("No recent matches for this player (with this filter).");
      const games = (await internal!.gamesByIds(ids, id)).sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)));
      const per_match = games.map((g) => {
        const s = g.playerStats?.[0] ?? {};
        return {
          game_id: g.id,
          finished_at: g.finishedAt,
          data_source: g.dataSource,
          map_name: g.mapName,
          score: g.score,
          matchResult: s.matchResult,
          hltvRating: s.hltvRating,
          leetifyRating: s.leetifyRating,
          aim: s.aim,
          utility: s.utility,
          positioning: s.positioning,
          rank: s.dataSourceRanks ?? null,
        };
      });
      const hltv = per_match.map((m) => m.hltvRating).filter((x): x is number => typeof x === "number");
      return {
        name: profile.name,
        steam64_id: id,
        matches_counted: per_match.length,
        computed: { note: COMPUTED_NOTE, avg_hltv_rating: hltv.length ? Math.round((hltv.reduce((a, b) => a + b, 0) / hltv.length) * 100) / 100 : null },
        per_match,
      };
    },
  );

  tool(
    "get_highlights",
    "unofficial",
    {
      title: "Get highlights",
      summary: "A player's highlight clips on Leetify (e.g. \"ACE on Mirage\"), with video link, preview image, match and round.",
      details: "url is an embeddable video page, thumbnailUrl a preview image.",
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      const { highlights } = await internal!.highlights(id);
      return {
        steam64_id: id,
        highlights: (highlights ?? []).map((c: Json) => ({
          description: c.description,
          created_at: c.createdAt,
          game_id: c.gameId,
          round: c.roundNumber,
          url: c.url,
          thumbnail_url: c.thumbnailUrl,
          status: c.status,
          is_pinned: c.isPinned,
        })),
      };
    },
  );

  tool(
    "get_all_time_teammates",
    "unofficial",
    {
      title: "Get all-time teammates",
      summary: "Everyone a player has played with on Leetify, of all time: matches together, win rate together, their rank, and both players' Leetify Rating in those matches.",
      details: "winRateTogether is a 0-1 fraction; profileUserLeetifyRating (the player) and teammateLeetifyRating are raw Leetify Ratings (show ×100 with a sign). Sorted by matches together. For the last 100 matches only, use get_recent_teammates.",
      inputSchema: { player: h.player, limit: z.number().int().min(1).max(200).optional().describe("How many teammates (default 20).") },
    },
    async ({ player, limit }) => {
      const id = await steam64(player);
      const { teammates } = await internal!.teammates(id);
      const list = [...(teammates ?? [])].sort((a, b) => b.matchesPlayedTogether - a.matchesPlayedTogether);
      return {
        steam64_id: id,
        teammates_total: list.length,
        teammates: list.slice(0, limit ?? 20).map((t: Json) => ({
          steamNickname: t.steamNickname,
          steam64Id: t.steam64Id,
          matchesPlayedTogether: t.matchesPlayedTogether,
          winRateTogether: t.winRateTogether,
          rank: t.rank,
          profileUserLeetifyRating: t.profileUserLeetifyRating,
          teammateLeetifyRating: t.teammateLeetifyRating,
          isBanned: t.isBanned,
        })),
      };
    },
  );

  tool(
    "get_premier_leaderboard",
    "unofficial",
    {
      title: "Get Premier leaderboard",
      summary: "Premier leaderboards as shown on Leetify: Valve's official leaderboard (worldwide or per region, 50 players per page) or Leetify's top 50 of its own users.",
      details: 'rating is the CS Rating. Valve\'s leaderboard is only available for seasons Leetify has processed: if it comes back empty, try the season before. Valve regions are numbers (as Valve numbers them); "ALL" is worldwide.',
      inputSchema: {
        source: z.enum(["valve", "leetify"]).optional().describe('"valve" (official, default) or "leetify" (top 50 Leetify users).'),
        season: z.number().int().min(1).optional().describe("Premier season (default: 3 for Valve, 4 for Leetify)."),
        page: z.number().int().min(1).optional().describe("Page of 50 (Valve only, default 1)."),
        region: z.string().optional().describe('Valve only: "ALL" (default) or a Valve region number.'),
      },
    },
    async ({ source, season, page, region }) => {
      const src = source ?? "valve";
      const data = await internal!.premierLeaderboard(src, season ?? (src === "valve" ? 3 : 4), page ?? 1, region?.trim() || "ALL");
      return { source: src, season: season ?? (src === "valve" ? 3 : 4), page: data.page ?? 1, total: data.totalCount ?? data.rows?.length ?? 0, rows: data.rows ?? [] };
    },
  );

  // ── Login (the session token's own account) ──────────────────────────────────

  const many = (what: string) => z.array(z.string()).optional().describe(what);

  /** The Leetify app's filters, shared by the login stats tools. */
  const filterSchema = {
    side: z.enum(["ct", "t"]).optional().describe("Only rounds on this side."),
    economy: z.enum(Object.keys(ROUND_ECONOMY) as [keyof typeof ROUND_ECONOMY]).optional().describe("Only rounds of this buy type."),
    data_sources: many('Only these platforms, e.g. ["matchmaking"] (Premier), ["faceit"], ["matchmaking_competitive"].'),
    maps: many('Only these maps, e.g. ["de_mirage"].'),
    played_with: many("Only matches played together with these players (Steam64 IDs or profile links; see available.friends of get_filtered_stats)."),
  };
  type Filters = { side?: "ct" | "t"; economy?: keyof typeof ROUND_ECONOMY; data_sources?: string[]; maps?: string[]; played_with?: string[] };
  async function filterParams(f: Filters): Promise<URLSearchParams> {
    const q = new URLSearchParams();
    if (f.side) q.set("side", String(SIDE[f.side]));
    if (f.economy) q.set("roundEconomyType", String(ROUND_ECONOMY[f.economy]));
    for (const d of f.data_sources ?? []) q.append("dataSources", d.trim().toLowerCase());
    for (const m of f.maps ?? []) q.append("maps", /^[a-z]{2}_/.test(m.trim()) ? m.trim().toLowerCase() : `de_${m.trim().toLowerCase()}`);
    for (const p of f.played_with ?? []) q.append("friends", await steam64(p));
    return q;
  }
  const filtersUsed = (f: Filters) => Object.fromEntries(Object.entries({ side: f.side, economy: f.economy, data_sources: f.data_sources, maps: f.maps, played_with: f.played_with }).filter(([, v]) => v !== undefined));

  tool(
    "get_filtered_stats",
    "login",
    {
      title: "Get filtered stats",
      summary: "The Leetify account's stats with the app's filters: side (CT/T), round economy (pistol, eco, semi-eco, semi-buy, full buy), platforms, maps, and matches played with certain friends. Compares the current period with the previous one.",
      details: `Each period covers 30 matches (Leetify's default) and holds games played/won/lost, winRate (already 0-100) and totals (kills, deaths, killDeathRatio, adr, hltvRating, leetifyRating, hsKillsPercentage, trades, multi-kills…). With side or economy, only those rounds count. "available" lists the friends, maps and platforms that can be filtered by. Only for the logged-in account itself (looking at others is a Leetify Pro feature). ${INTERNAL_UNITS}`,
      inputSchema: {
        ...filterSchema,
        include_games: z.boolean().optional().describe("Also list the stats of each match in the current period."),
      },
    },
    async ({ side, economy, data_sources, maps, played_with, include_games }) => {
      const q = await filterParams({ side, economy, data_sources, maps, played_with });
      const [data, me] = await Promise.all([internal!.generalData(q), internal!.myself().catch(() => null)]);
      const period = (p: Json, range: Json, games: boolean) =>
        p && {
          period: range,
          gamesPlayed: p.gamesPlayed,
          gamesWon: p.gamesWon,
          gamesLost: p.gamesLost,
          gamesTied: p.gamesTied,
          winRate: p.winRate,
          totals: p.gamesTotals,
          ...(games ? { games: p.games } : {}),
        };
      const f = data.filters ?? {};
      return {
        account: me ? { steam64_id: me.steam64Id, name: me.steamNickname } : null,
        filters: filtersUsed({ side, economy, data_sources, maps, played_with }),
        current: period(data.generalData?.current, f.currentPeriod, !!include_games),
        previous: period(data.generalData?.previous, f.previousPeriod, false),
        available: { friends: f.availableFriends, maps: f.availableMaps, data_sources: f.availableDataSources, earliest: f.earliestGameDate, latest: f.latestGameDate },
      };
    },
  );

  tool(
    "get_focus_areas",
    "login",
    {
      title: "Get focus areas",
      summary: "The Leetify account's focus areas: the skills Leetify suggests improving (e.g. counter-strafing, crosshair placement, CT side on Inferno), with current and goal score, and the goal rank.",
      details: "userScore and goalScore are 0-100; userImportance says how much the area matters for this player (higher = more). deficitSkillIds are Leetify's internal names of the weak skills.",
      inputSchema: {},
    },
    async () => {
      const f = await internal!.focusAreas();
      return {
        goal_rank: f.goalRank ?? null,
        focus_areas: [...(f.activeFocusAreas ?? [])]
          .sort((a: Json, b: Json) => b.userImportance - a.userImportance)
          .map((a: Json) => ({ focusAreaId: a.focusAreaId, userScore: a.userScore, goalScore: a.goalScore, userImportance: a.userImportance, deficitSkillIds: a.deficitSkillIds, updatedAt: a.updatedAt })),
      };
    },
  );

  tool(
    "get_round_situations",
    "login",
    {
      title: "Get clutch and round situation stats",
      summary: "The Leetify account's clutches (1v1 to 1v5: number, win %, kills %, saves, clutch rating), rounds with a man advantage or disadvantage (5v4 / 4v5 won), opening duels (attempt and success rate, traded rate, best weapon) and opening rating per side, with the app's filters.",
      details: `Clutches compare the current period with the previous one (30 matches each). clutchRating, openingRating, ctOpeningRating and tOpeningRating are raw (show ×100 with a sign); ctOpenings/tOpenings count opening duels. ${INTERNAL_UNITS}`,
      inputSchema: filterSchema,
    },
    async (f: Filters) => {
      const q = await filterParams(f);
      const [clutches, situations, opening, openingRating] = await Promise.all([
        internal!.clutchStats(q),
        internal!.situations(q),
        internal!.openingDuelSummary(q),
        internal!.openingRating(q),
      ]);
      return { filters: filtersUsed(f), clutches, man_advantage: situations, opening_duels: opening, opening_rating: openingRating };
    },
  );

  tool(
    "get_map_overview",
    "login",
    {
      title: "Get map overview",
      summary: "The Leetify account's maps: games, wins, losses, win % and CT / T round win % per map, with the change from the previous to the current period.",
      details: `Sorted by games played. ${INTERNAL_UNITS}`,
      inputSchema: filterSchema,
    },
    async (f: Filters) => {
      const data = await internal!.mapsHistory(await filterParams(f));
      return {
        filters: filtersUsed(f),
        period: { current: data.filters?.currentPeriod, previous: data.filters?.previousPeriod },
        maps: [...(data.allMapsWithPeriods ?? [])].sort((a: Json, b: Json) => b.totalGames - a.totalGames),
      };
    },
  );

  tool(
    "get_club",
    "login",
    {
      title: "Get club",
      summary: "A Leetify club the account is in: members with their ranks, this week's club leaderboard (Leetify Rating), and the club's map stats (5v4/4v5 rounds, CT/T rounds won, results).",
      details: "Without club_id the account's first club is used; \"clubs\" lists all club IDs. week takes any date inside the wanted week (default: this week). leetifyRating is raw (show ×100 with a sign); null means no matches that week.",
      inputSchema: {
        club_id: z.string().optional().describe("Club ID (UUID). Omit for the account's first club."),
        week: z.string().optional().describe('A date in the wanted week, e.g. "2026-11-30". Default: this week.'),
      },
    },
    async ({ club_id, week }) => {
      const clubs = Object.keys((await internal!.gameFilters()).availableClubMembers ?? {});
      const id = club_id?.trim() || clubs[0];
      if (!id) throw new LeetifyError("The Leetify account is not in any club.");
      const at = week ? new Date(week) : new Date();
      if (Number.isNaN(at.getTime())) throw new LeetifyError(`"${week}" is not a date.`);
      const [info, board, maps] = await Promise.all([
        internal!.clubInfo(id),
        internal!.clubWeek(id, at.toISOString()).catch(() => null),
        internal!.clubMapStats(id).catch(() => null),
      ]);
      const { filters: _f, availableMapNames: _m, ...mapStats } = maps ?? {};
      return {
        clubs,
        club: { id: info.id, name: info.name, tag: info.tag },
        members: (info.members ?? []).map((m: Json) => ({ steamNickname: m.steamNickname, steam64Id: m.steam64Id, role: m.role, ranks: ranked(m.ranks), faceitNickname: m.faceitNickname })),
        week: board && {
          from: board.from,
          to: board.to,
          players: [...(board.players ?? [])]
            .sort((a: Json, b: Json) => (b.leetifyRating ?? -9) - (a.leetifyRating ?? -9))
            .map((p: Json) => ({ steamNickname: p.steamNickname, steam64Id: p.steam64Id, leetifyRating: p.leetifyRating, ranks: ranked(p.ranks) })),
        },
        map_stats: maps ? mapStats : null,
      };
    },
  );

  tool(
    "search_players",
    "login",
    {
      title: "Search players",
      summary: "Finds Leetify players by name (as in the search bar of the Leetify app).",
      details: "Returns nickname, steam64Id and Leetify user ID per hit, usable as the player of every other tool.",
      inputSchema: { query: z.string().min(2).describe("Name, or part of it.") },
    },
    async ({ query }) => {
      const hits = await internal!.searchUsers(query.trim());
      return hits.map((u: Json) => ({ nickname: u.nickname, steam64Id: u.steam64Id, leetifyUserId: u.userId, verifiedPro: u.verifiedPro ?? false }));
    },
  );

  tool(
    "get_account_match_history",
    "login",
    {
      title: "Get account match history",
      summary: "The Leetify account's match list as the app shows it (about the last 120 matches): result, score, rank and rank change, HLTV and Leetify Rating, aim/utility scores, K/D, ADR per match.",
      details: INTERNAL_UNITS,
      inputSchema: { matches: z.number().int().min(1).max(200).optional().describe("How many of the newest matches (default 20).") },
    },
    async ({ matches }) => {
      const { games } = await internal!.gamesHistory();
      return (games ?? []).slice(0, matches ?? 20).map((g: Json) => {
        const { steam64Id, collectibleAchievements: _a, ...s } = g.playerStats?.[0] ?? {};
        return { game_id: g.id, finished_at: g.finishedAt, data_source: g.dataSource, map_name: g.mapName, score: g.score, steam64Id, ...s };
      });
    },
  );
}

// ── Shaping helpers ──────────────────────────────────────────────────────────

/** Only the ranks a player actually has (Leetify lists every map, mostly with 0). */
function ranked(ranks: Json[] | undefined) {
  return (ranks ?? []).filter((r: Json) => r.skillLevel > 0);
}

function nameMap(g: Json): Map<string, string> {
  return new Map((g?.playerStats ?? []).map((p: Json) => [p.steam64Id, p.name]));
}

function parties(g: Json) {
  const names = nameMap(g);
  const groups = new Map<number, { steam64Id: string; name: string | null }[]>();
  for (const p of g.parties ?? []) {
    groups.set(p.party, [...(groups.get(p.party) ?? []), { steam64Id: p.steam64Id, name: names.get(p.steam64Id) ?? null }]);
  }
  return [...groups.values()];
}

/** Fields of each player's line that answer the usual questions; the rest is in full=true. */
const PLAYER_FIELDS = [
  "name", "steam64Id", "initialTeamNumber", "totalKills", "totalDeaths", "totalAssists", "kdRatio", "dpr", "hsp", "kast",
  "hltvRating", "leetifyRating", "ctLeetifyRating", "tLeetifyRating", "personalPerformanceRating", "aimRating",
  "accuracyEnemySpotted", "accuracyHead", "firstBulletAccuracy", "sprayAccuracy", "timeToKill", "reactionTime", "preaim",
  "roundsSurvivedPercentage", "tradeKillsSucceeded", "tradedDeathsSucceeded", "multi3k", "multi4k", "multi5k", "mvps",
  "flashbangHitFoe", "heFoesDamageAvg", "utilityOnDeathAvg", "wastedMagazineAmmoPct", "isLeaver",
];

function matchPlayers(g: Json) {
  const by = (list: Json[] | undefined) => new Map((list ?? []).map((x: Json) => [x.steam64Id, x]));
  const mm = by(g.matchmakingGameStats);
  const od = by(g.openingDuelPlayerStats);
  const party = new Map((g.parties ?? []).map((p: Json) => [p.steam64Id, p.party]));
  const platforms: Record<string, Map<unknown, Json>> = {
    faceit: by(g.faceitGameStats),
    esplay: by(g.esplayGameStats),
    gamersClub: by(g.gamersClubGameStats),
    perfectWorld: by(g.perfectWorldGameStats),
    renown: by(g.renownGameStats),
    wingman: by(g.wingmanStats),
  };
  const strip = (o: Json) => {
    if (!o) return o;
    const { id: _id, gameId: _g, steam64Id: _s, gameFinishedAt: _f, game: _x, ...rest } = o;
    return rest;
  };
  return [...(g.playerStats ?? [])]
    .sort((a: Json, b: Json) => a.initialTeamNumber - b.initialTeamNumber || b.leetifyRating - a.leetifyRating)
    .map((p: Json) => {
      const m = mm.get(p.steam64Id);
      const o = od.get(p.steam64Id);
      const platform_stats = Object.fromEntries(Object.entries(platforms).map(([k, v]) => [k, strip(v.get(p.steam64Id))]).filter(([, v]) => v));
      return {
        ...Object.fromEntries(PLAYER_FIELDS.map((f) => [f, p[f] ?? null])),
        party: party.get(p.steam64Id) ?? null,
        rank: m ? { rank: m.rank, oldRank: m.oldRank, rankType: m.rankType, rankChanged: m.rankChanged } : null,
        opening_duels: o
          ? { openingDuelAttemptsPercentage: o.openingDuelAttemptsPercentage, openingDuelSuccessPercentage: o.openingDuelSuccessPercentage, ctOpeningDuelSuccessPercentage: o.ctOpeningDuelSuccessPercentage, tOpeningDuelSuccessPercentage: o.tOpeningDuelSuccessPercentage, openingDuelTradePercentage: o.openingDuelTradePercentage }
          : null,
        ...(Object.keys(platform_stats).length ? { platform_stats } : {}),
      };
    });
}
