/**
 * Tools on Leetify's internal web API (see internal.ts). UNOFFICIAL.
 *
 * They are always listed, so users can see what exists. When they are turned off,
 * each one is listed with a short description and returns a message telling how
 * to turn it on and what that means, instead of data.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type ZodRawShape } from "zod";
import { LOGIN_OFF, RANK_INTERVAL, ROUND_ECONOMY, SIDE, UNOFFICIAL_OFF, type Json, type RankRange } from "./internal.js";
import { placeName, pretty } from "./callouts.js";
import { outline } from "./radar.js";
import { recapRound, roundList, roundFrames, FRAME_LAYERS, side } from "./rounds.js";
import { ROUND_GUIDE } from "./guide.js";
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
  // The login tools show one account's private data: only on a personal instance, whose
  // configured player is that account.
  const login = !!internal?.hasSession && !!ctx.defaultPlayer;
  let account: Promise<void> | undefined;
  const checkAccount = () =>
    (account ??= (async () => {
      const [me, mine] = await Promise.all([internal!.myself(), h.resolve().then(h.steam64Of)]);
      if (me.steam64Id !== mine) {
        throw new LeetifyError("LEETIFY_SESSION_TOKEN belongs to a different Leetify account than LEETIFY_STEAM64_ID. The login tools only run when both are the same player.");
      }
    })().catch((e) => {
      account = undefined;
      throw e;
    }));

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
      const how = needs === "login" ? "a personal instance with LEETIFY_STEAM64_ID, LEETIFY_UNOFFICIAL=true and LEETIFY_SESSION_TOKEN" : "LEETIFY_UNOFFICIAL=true";
      server.registerTool(
        name,
        { title: `${meta.title} (off)`, description: `Turned off on this server (needs ${how}). ${meta.summary} Calling it explains how to turn it on.`, annotations },
        async () => fail(needs === "login" ? LOGIN_OFF : UNOFFICIAL_OFF),
      );
      return;
    }
    const tag = needs === "login" ? "Unofficial, uses the server's Leetify login: always the configured player's own data." : "Unofficial (Leetify's internal API).";
    const guarded = needs === "login" ? async (args: unknown) => (await checkAccount(), run(args)) : run;
    server.registerTool(
      name,
      { title: meta.title, description: `${meta.summary} ${meta.details} ${tag}`, inputSchema: meta.inputSchema, annotations },
      // The schema is generic here, so the SDK can't infer the argument types.
      handle(guarded) as never,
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
      details: `"score" gives the rounds won per team, by the team number the players started on (started_t = the team with initialTeamNumber 2, started_ct = 3, see "players"). "forecasts": winProbability/loseProbability/tieProbability are 0-100 percentages, teamAvgRank is the team's average CS Rating, expectedRoundDiff the expected round difference. "parties" groups players who queued together. "banned_players" lists players of the match who were banned later (with ban type and date as Leetify has them). steam_share_code is the match's CS2 share code (opens the match in the game's watch menu while Valve keeps the demo). "ranks" per player: rank and oldRank (Premier CS Rating or skill group). "platform_stats" holds FACEIT/Esplay/GamersClub/Perfect World/Renown/Wingman data where the match has it. include_rounds adds Leetify's per-round data (often empty). full=true returns the raw object (large). ${INTERNAL_UNITS}`,
      inputSchema: {
        game_id: gameId,
        include_rounds: z.boolean().optional().describe("Add Leetify's per-round data (gamePlayerRoundSkeletonStats), if the match has it."),
        full: z.boolean().optional().describe("Return Leetify's raw match object (about 40 KB)."),
      },
    },
    async ({ game_id, include_rounds, full }) => {
      const id = game_id.trim();
      const [g, bans] = await Promise.all([internal!.game(id), internal!.matchBans(id).catch(() => null)]);
      if (full) return g;
      return {
        game_id: g.id,
        finished_at: g.finishedAt,
        data_source: g.dataSource,
        map_name: g.mapName,
        score: teamScores(g),
        server: g.details
          ? { serverName: g.details.serverName, tickrate: g.details.tickrate, gameMode: g.details.gameMode, mpMaxrounds: g.details.mpMaxrounds, surrenderedByInitialTeamNumber: g.details.surrenderedByInitialTeamNumber }
          : null,
        has_banned_player: g.hasBannedPlayer,
        banned_players: bans ? (bans.players ?? []).map(noAvatar) : null,
        steam_share_code: g.steamShareCode ?? null,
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
      details: '"duels": roundTime is seconds into the round. "players" sums them up per player: attempts (share of rounds in which the player took the opening duel), success (share of those won), tradedRate (share of lost opening duels that a teammate traded), openingKillConversion/openingDeathConversion (share of rounds won after the player\'s opening kill / lost after their opening death), all 0-1 fractions. Pass player to see only duels and the line of that player.',
      inputSchema: { game_id: gameId, player: h.player.describe("Only duels this player was in. Omit for all.") },
    },
    async ({ game_id, player }) => {
      const id = game_id.trim();
      const [list, perPlayer] = await Promise.all([internal!.openingDuels(id), internal!.openingDuelPlayers(id).catch(() => [])]);
      const only = player ? await steam64(player) : undefined;
      return {
        duels: list
          .filter((d: Json) => !only || d.attackerSteam64Id === only || d.victimSteam64Id === only)
          .sort((a: Json, b: Json) => a.round - b.round),
        players: perPlayer
          .filter((p: Json) => !only || p.steam64Id === only)
          .map((p: Json) => ({
            name: p.name, steam64Id: p.steam64Id, attempts: p.attempts, success: p.success, tradedRate: p.tradedRate,
            openingKillConversion: p.openingKillConversion, openingDeathConversion: p.openingDeathConversion,
            bestWeapon: p.bestWeapon?.itemName ?? p.bestWeapon ?? null, mostKilled: p.killedPlayer === "N/A" ? null : p.killedPlayer, killedMostBy: p.killedBy?.itemName ?? null,
          })),
      };
    },
  );

  tool(
    "get_round_recap",
    "unofficial",
    {
      title: "Get round recap",
      summary: "What happened in one round of a match, from Leetify's 2D replay: every player's buy (money, weapons, armor, kit, bomb), their path through the map as CS2 callouts with times and where they were looking (e.g. Heaven from 0:05 to 0:25, watching Connector), their shooting (bursts with weapon, place, direction and kills), every kill with weapon, headshot, wallbang/through smoke and where attacker and victim stood, damage that didn't kill (who hit whom, with what, how much), trades and trade attempts, every smoke, flash, HE and molotov with thrower, where it was thrown from, where the thrower aimed, where it went off and whom a flash blinded, every buy, drop and pickup of weapons, grenades, armor and kits (whose weapon it was, what was thrown away for it), and the bomb: who spawned with it, dropped it, picked it up, tried to plant or planted it, every defuse attempt with the time left and whether a kit would have saved it, the explosion. Without round: the list of all rounds with winner, reason and score.",
      details:
        'Times "t", "from_s", "to_s" are seconds since the round went live (end of freeze time); negative = during freeze time. "path" lists the places one after another with the time span spent there (sampled once per second) and "watching": the places the player faced there for 2 s or more, longest first. "toward" (on shooting) lists the places along the line of sight, nearer first: the shooter\'s own place first when they aimed into it (both players in Connector), then up to two more. View directions follow a 2D line of sight that stops at the edge of the mapped area but not at smaller walls or boxes, so they are approximate. Places are CS2 callouts from the map files; positions are converted with Valve\'s radar data of the map, and for maps without it the radar position is worked out from the players\' positions (on the map\'s navigation mesh to a few units, else from the callout volumes alone), so any map with callout data works ("callouts" says when they are not available; then only events without places are given). Shots are matched to the player standing where they were fired; knife swings and grenade throws are not shooting. Grenade throwers are the teammate nearest to where the grenade\'s flight started (right for 99 % in a match demo). "damage" events (one per attacker, victim and second) come from the players\' health: the attacker is the fire the victim stood in, a grenade that hit them, the shot that passed closest just before, a nearby HE, the bomb or a fall; by is null when nothing fits (checked against a match demo: 97 % name the right attacker, 1 % a wrong one). damage_dealt and damage_taken per player add up the round, kills included. Trades, defuse timing and blinded players are worked out from the same data. "how_to_read" in the result explains the terms (trade, defuse times, grenade fields) and how to tell the round without guessing intentions: follow it. Use this to tell the story of a round (where the team went, who held what, how the kills and the plant happened). Pass player to see only that player\'s path and the events they were part of. score_after is per side. Leetify has the 2D replay for most matchmaking and FACEIT matches it analysed with a demo.',
      inputSchema: {
        game_id: gameId,
        round: z.number().int().min(1).max(60).optional().describe("Round number (1 = first). Omit for the list of all rounds."),
        player: h.player.describe("Only this player's path and events. Omit for everyone."),
      },
    },
    async ({ game_id, round, player }) => {
      const id = game_id.trim();
      const meta = await internal!.viewerMeta(id).catch((e) => {
        if (e instanceof LeetifyError && (e.status === 404 || e.status === 403)) throw new LeetifyError("Leetify has no 2D replay for this match (it needs the match demo).");
        throw e;
      });
      if (!round) return { game_id: id, map: meta.mapName, rounds: roundList(meta) };
      const list = roundList(meta);
      const entry = (meta.rounds ?? []).find((r: Json) => r.roundNumber === round);
      if (!entry) throw new LeetifyError(`This match has rounds 1 to ${meta.rounds?.length ?? 0}.`);
      const [data, callouts, radar] = await Promise.all([internal!.viewerRound(id, round), internal!.callouts(), internal!.radarData(meta.mapName)]);
      // The navigation mesh is only needed when Valve's radar data of the map is missing or for another map version (other scale).
      const scale = data.meta?.mapScale ? 1 / data.meta.mapScale : NaN;
      const nav = radar && Math.abs(radar.scale - scale) <= scale * 0.001 ? null : await internal!.navMesh(meta.mapName);
      const only = player ? await steam64(player) : undefined;
      if (only && !data.playerPositions?.[only]) throw new LeetifyError("That player did not play in this round.");
      const info = list.find((r) => r.round === round);
      return {
        game_id: id,
        round,
        winner: info?.winner,
        reason: info?.reason,
        score_after: info?.score_after,
        duration_s: info?.duration_s,
        ...recapRound(data, entry, { player: only, hulls: callouts?.[meta.mapName], nav, radar }),
        how_to_read: ROUND_GUIDE,
      };
    },
  );

  tool(
    "get_round_frames",
    "unofficial",
    {
      title: "Get a round frame by frame",
      summary: "The raw 2D replay of one round, frame by frame and uninterpreted, in CS2 world coordinates: every player's position, view direction, health, armor, money, weapon, inventory, bomb/kit, blindness and defusing; every kill with where the victim fell; every shot (position and direction, with the likely shooter as a hint); every grenade's flight (with the likely thrower); where smokes, flashes, HEs and decoys went off and how long they lasted; the burning area of each molotov over time; the dropped and planted bomb. Up to about 32 samples per second. Pair it with get_map_callouts to name places.",
      details:
        `Leetify's data as it is, only converted from the viewer's radar pixels to CS2 world coordinates ("conversion" says how; with Valve's radar data of the map this is exact). Times "t" (and "until") are seconds since the round went live (end of freeze time); negative = freeze time. x/y/z are world coordinates (as getpos shows them; about 2.5 cm per unit; a player runs about 250 units per second with a knife); yaw is the view direction in degrees (0 = +x, 90 = +y). Tables give their column names in "*_columns": players[].frames (one row per sample; ends where the player died), shots, grenades[].frames (the flight from throw to where it went off), bomb.dropped. fires[].frames are [t, [[x, y, z] of every burning patch]]. Hints computed by this server (not in Leetify's data, check them if it matters): shots carry no shooter, so "likely_shooter" is the player standing nearest to where the shot was fired, "shooter_distance" how far away (a few units = certain; knife swings also count as shots); "likely_thrower" on grenades is the teammate nearest to where the flight started (thrower_distance likewise), and on smokes, flashes, HEs, decoys and fires the thrower of the flight that ended there ("thrown_at" its time), right for about 99 % in a match demo. Smoke shapes (voxels) are left out. per_second (default 2; the replay has about 32) thins out everything that moves; a whole round with all layers at 2 per second is about 200 KB (at 32 per second several MB), so for more detail narrow it with from_s/to_s, player (only that player's frames) and include (only some layers). The places: get_map_callouts gives every callout of the map as an outline in the same coordinates. A ready-made story of the round (places, who threw what, trades, damage, plant and defuse timing) is get_round_recap.`,
      inputSchema: {
        game_id: gameId,
        round: z.number().int().min(1).max(60).describe("Round number (1 = first); get_round_recap without round lists them."),
        player: h.player.describe("Only this player's frames (other layers stay complete). Omit for everyone."),
        per_second: z.number().min(0.1).max(32).optional().describe("Samples per second for everything that moves (default 2, up to the replay's about 32)."),
        from_s: z.number().optional().describe("Only from this second of the round on (seconds since it went live; negative = freeze time)."),
        to_s: z.number().optional().describe("Only up to this second of the round."),
        include: z.array(z.enum(FRAME_LAYERS)).optional().describe(`Only these layers (default all): ${FRAME_LAYERS.join(", ")}.`),
      },
    },
    async ({ game_id, round, player, per_second, from_s, to_s, include }) => {
      const id = game_id.trim();
      const meta = await internal!.viewerMeta(id).catch((e) => {
        if (e instanceof LeetifyError && (e.status === 404 || e.status === 403)) throw new LeetifyError("Leetify has no 2D replay for this match (it needs the match demo).");
        throw e;
      });
      const entry = (meta.rounds ?? []).find((r: Json) => r.roundNumber === round);
      if (!entry) throw new LeetifyError(`This match has rounds 1 to ${meta.rounds?.length ?? 0}.`);
      const [data, callouts, radar] = await Promise.all([internal!.viewerRound(id, round), internal!.callouts(), internal!.radarData(meta.mapName)]);
      const scale = data.meta?.mapScale ? 1 / data.meta.mapScale : NaN;
      const nav = radar && Math.abs(radar.scale - scale) <= scale * 0.001 ? null : await internal!.navMesh(meta.mapName);
      const only = player ? await steam64(player) : undefined;
      if (only && !data.playerPositions?.[only]) throw new LeetifyError("That player did not play in this round.");
      return {
        game_id: id,
        round,
        map_name: meta.mapName,
        ...roundFrames(data, entry, { player: only, hulls: callouts?.[meta.mapName], nav, radar, perSecond: per_second, from: from_s, to: to_s, include }),
      };
    },
  );

  tool(
    "get_map_callouts",
    "unofficial",
    {
      title: "Get a map's callouts",
      summary: "Every callout (place name) of a CS2 map as an area in world coordinates: its outline seen from above and its height range, plus the radar's origin and scale. To name the places in get_round_frames yourself.",
      details:
        `From CS2's own place volumes in the map files (via the open-source awpy project, not from Leetify) and Valve's radar data of the map. Each callout is one or more convex 3D volumes; "polygon" is the outline of one seen from above as [x, y] corners, z_min/z_max its height range, in the same world coordinates as get_round_frames (as getpos shows them). A position is in a callout when it lies inside the polygon and between z_min and z_max; stacked places (a tunnel under a walkway) differ in height. Positions in no volume are between callouts (CS2 shows the nearest one). "radar": pos_x/pos_y = world position of the radar image's top left corner, scale = world units per radar pixel (pixel x = (x - pos_x) / scale, pixel y = (pos_y - y) / scale).`,
      inputSchema: {
        map: z.string().min(1).describe('Map name as Leetify gives it, e.g. "de_nuke" ("nuke" works too).'),
      },
    },
    async ({ map }) => {
      const all = await internal!.callouts();
      if (!all) throw new LeetifyError("The callout data could not be loaded (CS2_CALLOUTS_URL is off or unreachable).");
      const key = map.trim().toLowerCase();
      const name = all[key] ? key : all[`de_${key}`] ? `de_${key}` : all[`cs_${key}`] ? `cs_${key}` : null;
      if (!name) throw new LeetifyError(`No callouts for "${map}". Maps: ${Object.keys(all).sort().join(", ")}.`);
      const radar = await internal!.radarData(name);
      return {
        map: name,
        coordinates: "CS2 world units (as getpos shows them; about 2.5 cm each)",
        radar: radar ? { pos_x: radar.pos_x, pos_y: radar.pos_y, scale: radar.scale } : null,
        callouts: all[name].flatMap((h) => {
          const o = outline(h);
          return o ? [{ name: pretty(h.name), ...o }] : [];
        }),
      };
    },
  );

  tool(
    "get_match_rating_breakdown",
    "unofficial",
    {
      title: "Get Leetify Rating per round",
      summary: "One player's Leetify Rating in a match round by round: what they gained or lost in each round and why (opening duels, trades, mid-round K/D, clutches, afterplants, retakes, damage and flash assists, saving…), with the round result and their side, plus how consistent the match was against their usual spread.",
      details: "value per round and per category is the Leetify Rating gained (positive) or lost (negative) in that round, raw; the match's Leetify Rating is the average over all rounds (sum ÷ rounds), so show the values ×100 with a sign like the rating (0.4053 → +40.53 in that round). \"totals_by_category\" sums the categories over the match (computed by this server). consistency: value = this match's rating, avg/std = the player's usual average and spread over number_of_matches matches, total and per side.",
      inputSchema: { game_id: gameId, player: h.player },
    },
    async ({ game_id, player }) => {
      const id = await steam64(player);
      const b = await internal!.ratingBreakdown(game_id.trim(), id);
      const totals: Record<string, number> = {};
      const rounds = Object.entries<Json>(b.rounds ?? {})
        .sort(([a], [c]) => Number(a) - Number(c))
        .map(([n, r]) => {
          for (const c of r.categories ?? []) totals[c.label] = (totals[c.label] ?? 0) + c.value;
          return {
            round: Number(n), side: side(b.roundTeamNumbers?.[n]), result: b.roundResults?.[n] ?? null, value: r4(r.value),
            categories: Object.fromEntries((r.categories ?? []).map((c: Json) => [c.label, r4(c.value)])),
          };
        });
      return {
        steam64_id: id,
        game_id: game_id.trim(),
        number_of_matches: b.numberOfMatches,
        consistency: b.consistency,
        totals_by_category: Object.fromEntries(Object.entries(totals).sort((a, c) => c[1] - a[1]).map(([k, v]) => [k, r4(v)])),
        rounds,
      };
    },
  );

  tool(
    "get_match_duels",
    "unofficial",
    {
      title: "Get duels per opponent in a match",
      summary: "Head-to-head inside one match: for a player, every opponent with the kills and deaths between them, damage, shots and hits on that opponent, headshots, accuracy, reaction time, crosshair placement, and kills by weapon type.",
      details: "accuracyEnemySpotted, accuracyHead, counterStrafingShotsGoodRatio and sprayAccuracy are 0-1 fractions, reactionTime seconds, preaim degrees, damage HP. totalEngagements = fights between the two, roundsWithEngagements = rounds in which they fought. Default player: the configured one; sorted by fights.",
      inputSchema: { game_id: gameId, player: h.player },
    },
    async ({ game_id, player }) => {
      const id = await steam64(player);
      const gid = game_id.trim();
      const [d, g] = await Promise.all([internal!.matchDuels(gid), internal!.game(gid).catch(() => null)]);
      const names = nameMap(g);
      const mine = (d.headToHeads ?? []).find((x: Json) => x.steam64IdMain === id);
      if (!mine) throw new LeetifyError("Leetify has no duel data for this player in this match.");
      return {
        steam64_id: id,
        name: names.get(id) ?? null,
        opponents: (mine.targetsStats ?? [])
          .map((t: Json) => ({ name: names.get(t.steam64IdTarget) ?? null, steam64Id: t.steam64IdTarget, ...t.stats }))
          .sort((a: Json, b: Json) => (b.totalEngagements ?? 0) - (a.totalEngagements ?? 0)),
      };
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

  /** Report lists sorted newest first; "annual" after q4 of its year. */
  const order = (r: { year: number; quarter: string }) => r.year * 10 + (r.quarter === "annual" ? 5 : Number(r.quarter.replace(/\D/g, "")) || 0);
  async function reportsOf(id: string) {
    const list = await internal!.availableReports(id).catch((e: unknown) => {
      if (e instanceof LeetifyError && e.status === 404) return []; // Leetify has no reports for this player
      throw e;
    });
    return [...list].map((r) => ({ year: r.year, quarter: r.quarter })).sort((a, b) => order(b) - order(a));
  }
  const notShared = (e: unknown): never => {
    if (e instanceof LeetifyError && e.status === 404) {
      throw new LeetifyError("Leetify doesn't show this report: either it doesn't exist (see get_progress_reports), or the player hasn't made it public.");
    }
    throw e;
  };

  tool(
    "get_progress_reports",
    "unofficial",
    {
      title: "List progress reports and recaps",
      summary: "Which Leetify progress reports (one per quarter) and annual recaps (Leetify's year in review, like a \"Wrapped\") exist for a player.",
      details: 'quarter is "q1" … "q4", or "annual" for the recap. Open one with get_progress_report or get_annual_recap.',
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      return { steam64_id: id, reports: await reportsOf(id) };
    },
  );

  tool(
    "get_progress_report",
    "unofficial",
    {
      title: "Get quarterly progress report",
      summary: "A player's Leetify progress report for one quarter, compared with the quarter before: strongest skills (score and percentile), biggest stat changes, matches and results, rank progression per mode, per-map results, and how they did with each friend.",
      details: `"identity" lists skills with a 0-100 score and percentile (0.9 = better than 90% of players). "biggestStatChanges" compares the two quarters per skill (scoreDifference > 0 = improved). Rank progression and activity are summarized by this server from Leetify's per-match lists. Per map: leetifyRatingSum/leetifyRatingRounds is the Leetify Rating, premierRatingSum the CS Rating won or lost. Values keep Leetify's units: reactionTime in ms, *Percentage values 0-100, ratings raw.`,
      inputSchema: {
        year: z.number().int().min(2023).describe("Year, e.g. 2026."),
        quarter: z.enum(["q1", "q2", "q3", "q4"]).describe("Quarter."),
        player: h.player,
      },
    },
    async ({ year, quarter, player }) => {
      const id = await steam64(player);
      const r = await internal!.progressReport(id, year, quarter).catch(notShared);
      const results = (games: Json[] = []) => ({
        matches: games.length,
        win: games.filter((g) => g.matchResult === "win").length,
        loss: games.filter((g) => g.matchResult === "loss").length,
        tie: games.filter((g) => g.matchResult === "tie").length,
      });
      const { steamAvatarUrl: _a, ...meta } = r.meta ?? {};
      return {
        meta,
        activity: { current_quarter: results(r.activity?.currentQuarterGames), previous_quarter: results(r.activity?.previousQuarterGames) },
        identity: r.identity,
        biggestStatChanges: r.biggestStatChanges?.stats ?? [],
        rank_progression: summarizeRankProgression(r.rankProgression),
        maps: r.maps,
        friends: (r.friends?.friends ?? []).map(noAvatar),
        top_highlights: (r.topHighlights ?? []).map(noAvatar),
      };
    },
  );

  tool(
    "get_annual_recap",
    "unofficial",
    {
      title: "Get annual recap",
      summary: "The stats of a player's Leetify year in review (like a \"Wrapped\"): matches and results, activity, kills, clutches, opening duels, multi-kills, weapons, utility, time blinded, ranks, maps and, depending on the year, the comparison with the year before.",
      details: "Only the stats sections: Leetify changes the recap's layout every year (sections are named differently in each year), so read the section names as they come. Fun extras of the recap page (chat, favorite color, achievements, highlights, friends, awards) are left out; get_highlights and get_all_time_teammates cover highlights and friends. Percentile fields (0.95 = more than 95% of players) and *AvgUser fields compare the player with the average Leetify user. Per-match rank lists are summarized (first, last, lowest, highest). Ratings are raw (Leetify Rating ×100), aim/utility 0-100 scores, durations in seconds unless the field says hours.",
      inputSchema: {
        year: z.number().int().min(2023).optional().describe("Year (default: the newest recap there is)."),
        player: h.player,
      },
    },
    async ({ year, player }) => {
      const id = await steam64(player);
      const y = year ?? (await reportsOf(id)).find((r) => r.quarter === "annual")?.year;
      if (!y) throw new LeetifyError("Leetify has no annual recap for this player yet.");
      const r: Json = await internal!.progressReport(id, y, "annual").catch(notShared);
      const stats = Object.fromEntries(Object.entries(r).filter(([k]) => !NOT_STATS.test(k)).map(([k, v]) => [k, statsOnly(v)]));
      return { year: y, ...stats };
    },
  );

  tool(
    "get_player_overview",
    "unofficial",
    {
      title: "Get player overview",
      summary: "The side panel of a Leetify profile: matches played per platform (Valve matchmaking, FACEIT with nickname and Elo, Steam account level, bans), latest and best rank per mode and map, how often the player recently queued solo or with 2-5, Leetify Pro, and the current CS2 operation progress.",
      details: '"ranks": latest and max per data source (and map, for Competitive and Wingman), sorted by mode; Premier values are CS Rating, Competitive/Wingman 1-18 skill groups (0 = none), FACEIT levels 1-10. "party_sizes" counts the recent matches by party size. "operation": coin and xp of the current operation, position among friends and worldwide.',
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      const [meta, side, op] = await Promise.all([internal!.profileMeta(id), internal!.platforms(id), internal!.operations(id).catch(() => null)]);
      const fc = side.platforms?.faceit;
      const mm = side.platforms?.matchmaking;
      return {
        name: meta.name,
        steam64_id: id,
        leetify_user_id: meta.leetifyUserId,
        leetify_pro: meta.isProPlan ?? false,
        leetify_staff: meta.isLeetifyStaff ?? false,
        badges: meta.badges ?? [],
        matchmaking: mm ? { total_matches: mm.totalGames, steam_account_level: mm.accountLevel, last_match_at: mm.latestGameFinishedAt, banned_at: mm.bannedAt, is_private: mm.isPrivate } : null,
        faceit: fc ? { nickname: fc.nickname, elo: fc.latestElo, total_matches: fc.totalGames, badges: fc.badges, last_match_at: fc.latestGameFinishedAt, banned_at: fc.bannedAt } : null,
        ranks: (side.ranks ?? [])
          .filter((r: Json) => r.latest || r.max)
          .map((r: Json) => ({ data_source: r.dataSource, map_name: r.mapName, latest: r.latest, max: r.max, last_match_at: r.latestGameFinishedAt })),
        party_sizes: side.recentPartySizes ?? null,
        operation: op?.unearthed
          ? { name: "unearthed", coin: op.unearthed.coin, xp: op.unearthed.xp, position_friends: op.unearthed.posFriends, position_world: op.unearthed.posWorld }
          : op ?? null,
      };
    },
  );

  tool(
    "get_crosshair",
    "unofficial",
    {
      title: "Get crosshair",
      summary: "The player's current CS2 crosshair settings as Leetify saw them in their matches (style, size, gap, thickness, color, outline, center dot…), with the share code to import it, and earlier crosshairs.",
      details: 'share_code is Leetify\'s share code of the crosshair (paste it on leetify.com or in tools that read it; it is not necessarily the "CSGO-…" code of the game\'s own import). Colors are 0-255 RGB(A) values; length/gap/thickness are the cl_crosshair* values. last_used_at is when it was last seen in a match. "previous" lists earlier crosshairs with their share codes.',
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      const meta = await internal!.profileMeta(id);
      if (!meta.leetifyUserId) throw new LeetifyError("This player has no Leetify account, so Leetify has no crosshair for them.");
      const x = await internal!.crosshair(meta.leetifyUserId);
      const shape = ({ shareCode, lastUsedAt, ...rest }: Json) => ({ share_code: shareCode, last_used_at: lastUsedAt, ...rest });
      const current = Array.isArray(x.current) ? x.current[0] : x.current;
      return {
        name: x.username ?? meta.name,
        steam64_id: id,
        current: current ? shape(current) : null,
        previous: (x.previous ?? []).map((c: Json) => ({ share_code: c.shareCode, style: c.style, last_used_at: c.lastUsedAt })),
      };
    },
  );

  tool(
    "get_recent_form",
    "unofficial",
    {
      title: "Get recent form",
      summary: "How the player played over their last 30 matches (of one kind): Leetify Rating and what it is made of (opening duels, trades, clutches, retakes, mid-round K/D…), aim and utility ratings, K/D, win rate, accuracy, reaction time, crosshair placement, counter-strafing, utility usage, the stats they are best at (with percentiles) and how their matches spread over aim/utility rating brackets. Also win rate and rating per map over the last 100 matches.",
      details:
        'data_source picks the kind of matches: "5v5" (default, all 5v5 platforms) works for everyone; other kinds (faceit, matchmaking, matchmaking_competitive, matchmaking_wingman, renown, 2v2…, see available_data_sources) need the server\'s Leetify login (LEETIFY_SESSION_TOKEN). Units as named: *_pct are percentages (0-100), *_deg degrees, *_ms milliseconds; leetify_rating values are raw (show ×100 with a sign). "rating_categories" splits the Leetify Rating gained or lost by situation, in Leetify\'s units: compare signs and sizes. "best_stats": score and percentile (0.94 = better than 94% of players) vs. average. "*_rating_brackets": matches per 10-point bracket (0-10, 10-20, … 90-100). "benchmark" is the rank the averages are compared with. "maps" (last 100 matches): win_rate and Leetify Ratings per map.',
      inputSchema: {
        player: h.player,
        data_source: z.string().optional().describe('Kind of matches: "5v5" (default), or e.g. "faceit", "matchmaking", "matchmaking_competitive", "matchmaking_wingman", "renown", "2v2" (these need the server\'s Leetify login).'),
      },
    },
    async ({ player, data_source }) => {
      const id = await steam64(player);
      const source = data_source?.trim().toLowerCase() || "5v5";
      if (source !== "5v5" && !internal!.hasSession) {
        throw new LeetifyError(`Leetify only shows the form for "${source}" to logged-in users, and this server has no Leetify login (LEETIFY_SESSION_TOKEN). "5v5" works without login.`);
      }
      const [sources, f, maps] = await Promise.all([
        internal!.recentSources(id).then((x) => x.dataSources ?? null).catch(() => null),
        internal!.recentForm(id, source, source !== "5v5"),
        internal!.recentMapStats(id).catch(() => null),
      ]);
      const r2 = (v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 : v ?? null);
      const r1 = (v: unknown) => (typeof v === "number" ? Math.round(v * 10) / 10 : v ?? null);
      const pct = (v: unknown) => (typeof v === "number" ? Math.round(v * 1000) / 10 : null);
      return {
        steam64_id: id,
        data_source: source,
        available_data_sources: sources,
        matches: f.matchesPlayed,
        win_rate_pct: pct(f.winRate),
        kd_ratio: f.kdRatio,
        leetify_rating: f.leetifyRating,
        ct_leetify_rating: f.ctLeetifyRating,
        t_leetify_rating: f.tLeetifyRating,
        rating_categories: f.leetifyRatingCategories,
        aim_rating: r1(f.aimRating),
        utility_rating: r1(f.utilityRating),
        utility_quality_rating: r1(f.utilityQualityRating),
        utility_quantity_rating: r1(f.utilityQuantityRating),
        kast_pct: pct(f.kast),
        headshot_kill_pct: r1(f.headshotKillPercentage),
        accuracy_pct: r1(f.accuracy),
        accuracy_enemy_spotted_pct: r1(f.accuracyEnemySpotted),
        accuracy_head_pct: r1(f.accuracyHead),
        spray_accuracy_pct: r1(f.sprayAccuracy),
        counter_strafing_pct: r1(f.counterStrafingShotsGoodRatio),
        crosshair_placement_deg: r1(f.preaim),
        reaction_time_ms: typeof f.reactionTime === "number" ? Math.round(f.reactionTime) : null,
        utility: {
          flashbangs_thrown: f.flashbangThrown, enemies_flashed_per_flashbang: r2(f.flashbangHitFoePerFlashbang), teammates_flashed_per_flashbang: r2(f.flashbangHitFriendPerFlashbang),
          enemy_blind_seconds: r2(f.flashbangHitFoeAvgDuration), flashbangs_leading_to_kill: r2(f.flashbangLeadingToKill),
          he_thrown: f.heThrown, he_enemy_damage_avg: r1(f.heFoesDamageAvg), he_team_damage_avg: r1(f.heFriendsDamageAvg),
          molotovs_thrown: f.molotovThrown, smokes_thrown: f.smokeThrown, unused_utility_value_on_death: typeof f.utilityOnDeathAvg === "number" ? Math.round(f.utilityOnDeathAvg) : null,
        },
        best_stats: (f.topStats ?? []).map((t: Json) => ({ stat: t.skillId, value: t.value, average: t.average, score: t.score, percentile: t.percentile })),
        aim_rating_brackets: f.aimRatingBrackets,
        utility_rating_brackets: f.utilityRatingBrackets,
        benchmark: f.benchmark ?? null,
        maps: maps
          ? {
              counted_matches: maps.countedGames,
              maps: (maps.maps ?? []).map((m: Json) => ({ map_name: m.mapName, matches: m.matchesPlayed, win_rate_pct: pct(m.winRate), leetify_rating: m.leetifyRating, ct_leetify_rating: m.ctLeetifyRating, t_leetify_rating: m.tLeetifyRating })),
            }
          : null,
      };
    },
  );

  tool(
    "get_seasons",
    "unofficial",
    {
      title: "Get Premier seasons",
      summary: "The player's CS2 Premier seasons: matches, win rate, K/D and the lowest and highest rank per mode (and per map for Competitive) in each season, plus the highest rank per day, week or month of a chosen period (last three months, last twelve months or all time).",
      details: 'Ranks: Premier ("matchmaking") as CS Rating, Competitive/Wingman as skill groups 1-18 (0 = none, left out), FACEIT as levels. win_rate is a 0-1 fraction. "recent": the chosen period as Leetify charts it (last3Months by day, or by ISO week such as 2026-W40 for players with few matches; last12Months by ISO week; allTime by month such as 2024-02; "range" and "interval" say which), with the highest rank and the matches played per mode in each step. allTime starts when Leetify first saw the player\'s matches.',
      inputSchema: {
        player: h.player,
        range: z.enum(Object.keys(RANK_INTERVAL) as [RankRange]).optional().describe('Period of "recent": "last3Months" (default), "last12Months" or "allTime".'),
      },
    },
    async ({ player, range }) => {
      const id = await steam64(player);
      const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      const [sum, hist] = await Promise.all([internal!.rankSummary(id), internal!.rankHistory(id, tz, range).catch(() => null)]);
      const recent = hist
        ? (hist.chartLabels ?? []).map((period: string, i: number) => {
            const out: Json = { period };
            for (const r of hist.maxRank ?? []) if (r.values?.[i]) out[`max_rank_${r.dataSource}`] = r.values[i];
            for (const m of hist.matchesPlayed ?? []) if (m.values?.[i]) out[`matches_${m.dataSource}`] = m.values[i];
            return out;
          })
        : null;
      return {
        steam64_id: id,
        seasons: (sum.seasons ?? []).map((x: Json) => ({
          season: x.number, cs2: x.isCs2, matches: x.matchesPlayed, win_rate: x.winRate, kd_ratio: x.kdRatio,
          ranks: (x.ranks ?? []).filter((r: Json) => r.max || r.min).map((r: Json) => ({ data_source: r.dataSource, map_name: r.mapName, min: r.min, max: r.max })),
        })),
        range: hist?.range ?? range ?? "last3Months",
        interval: hist?.interval ?? null,
        recent,
      };
    },
  );

  tool(
    "get_personal_bests",
    "unofficial",
    {
      title: "Get personal bests",
      summary: "A player's Leetify records, about 50 of them (most kills, best ADR, best aim and utility rating, best crosshair placement, longest win streak, most multi-kill rounds, sniper/pistol/knife kills…), each with the match it happened in.",
      details: 'value is formatted by Leetify for display ("54%", "2.66°", "+44.82" for a Leetify Rating): show it as it is. score is the match score, own team first; result is the match result.',
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      const data = await internal!.personalBests(id);
      return {
        steam64_id: id,
        personal_bests: (data.personalBests ?? []).map((b: Json) => ({
          stat: b.skillId, value: b.value, map_name: b.mapName, result: b.matchResult, score: b.scores, game_id: b.gameId, finished_at: b.gameFinishedAt,
        })),
      };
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
    labels: many("Only matches with these labels the user gave them in the Leetify app (names or IDs; see available.labels of get_filtered_stats)."),
  };
  type Filters = { side?: "ct" | "t"; economy?: keyof typeof ROUND_ECONOMY; data_sources?: string[]; maps?: string[]; played_with?: string[]; labels?: string[] };
  async function filterParams(f: Filters): Promise<URLSearchParams> {
    const q = new URLSearchParams();
    if (f.side) q.set("side", String(SIDE[f.side]));
    if (f.economy) q.set("roundEconomyType", String(ROUND_ECONOMY[f.economy]));
    for (const d of f.data_sources ?? []) q.append("dataSources", d.trim().toLowerCase());
    for (const m of f.maps ?? []) q.append("maps", /^[a-z]{2}_/.test(m.trim()) ? m.trim().toLowerCase() : `de_${m.trim().toLowerCase()}`);
    for (const p of f.played_with ?? []) q.append("friends", await steam64(p));
    if (f.labels?.length) {
      const known: Json[] = (await internal!.gameFilters()).availableLabels ?? [];
      for (const l of f.labels) {
        const hit = known.find((k) => k.id === l.trim() || String(k.name).toLowerCase() === l.trim().toLowerCase());
        if (!hit) throw new LeetifyError(`No label "${l}". Labels of this account: ${known.map((k) => k.name).join(", ") || "none"}.`);
        q.append("labels", hit.id);
      }
    }
    return q;
  }
  const filtersUsed = (f: Filters) => Object.fromEntries(Object.entries({ side: f.side, economy: f.economy, data_sources: f.data_sources, maps: f.maps, played_with: f.played_with, labels: f.labels }).filter(([, v]) => v !== undefined));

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
    async ({ include_games, ...wanted }: Filters & { include_games?: boolean }) => {
      const q = await filterParams(wanted);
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
        filters: filtersUsed(wanted),
        current: period(data.generalData?.current, f.currentPeriod, !!include_games),
        previous: period(data.generalData?.previous, f.previousPeriod, false),
        available: { friends: f.availableFriends, maps: f.availableMaps, data_sources: f.availableDataSources, labels: (f.availableLabels ?? []).map((l: Json) => l.name), earliest: f.earliestGameDate, latest: f.latestGameDate },
      };
    },
  );

  tool(
    "get_focus_areas",
    "login",
    {
      title: "Get focus areas",
      summary: "The Leetify account's focus areas: the skills Leetify suggests improving (e.g. counter-strafing, crosshair placement, CT side on Inferno), with current and goal score, and the goal rank.",
      details: `userScore and goalScore are 0-100; userImportance says how much the area matters for this player (higher = more). deficitSkillIds are Leetify's internal names of the weak skills. "ratings_vs_goal": aim, utility and positioning rating (0-100) against what the goal rank typically has. "consistency": how steady the Leetify Rating is: std = spread per match (smaller = steadier), avg = average, value = recent value, for counts.current recent matches vs counts.all, total and per side (raw ratings). "trend" (computed by this server from Leetify's per-match values of the last 100 matches) shows per weak skill the average of the most recent matches against the matches before them, so you can tell whether the player is improving: "recent" vs "earlier" and "change" (recent minus earlier). Map areas (e.g. ctInferno, flashesMirage) only count matches on that map; with few of them, the newer half is compared with the older half. Units as Leetify sends them: round win rates, success and *Ratio/*Percentage values are percentages 0-100, preaim degrees, utilityOnDeathAvg money ($), sprayAccuracy<Weapon> a 0-1 share, flashbangScore Leetify's flash score, totalGrenadesThrownPerRound grenades per round; "higher_is_better" says which direction is an improvement. ${COMPUTED_NOTE}`,
      inputSchema: { recent: z.number().int().min(1).max(50).optional().describe("How many of the newest matches count as recent (default 20); the rest of the last 100 are the comparison.") },
    },
    async ({ recent }) => {
      const [f, hist, perf, cons] = await Promise.all([
        internal!.focusAreas(),
        internal!.focusAreaHistory().catch(() => null),
        internal!.dashboardPerformance().catch(() => null),
        internal!.dashboardConsistency().catch(() => null),
      ]);
      const games: Json[] = hist?.playerStats ?? [];
      return {
        goal_rank: f.goalRank ?? null,
        ratings_vs_goal: perf ? Object.fromEntries(Object.entries<Json>(perf).map(([k, v]) => [k, { yours: r4(v.user), goal: r4(v.goal) }])) : null,
        consistency: cons ?? null,
        matches_in_history: games.length,
        focus_areas: [...(f.activeFocusAreas ?? [])]
          .sort((a: Json, b: Json) => b.userImportance - a.userImportance)
          .map((a: Json) => ({
            focusAreaId: a.focusAreaId, userScore: a.userScore, goalScore: a.goalScore, userImportance: a.userImportance, deficitSkillIds: a.deficitSkillIds, updatedAt: a.updatedAt,
            trend: games.length ? Object.fromEntries((a.deficitSkillIds ?? []).map((sk: string) => [sk, skillTrend(games, a.focusAreaId, sk, recent ?? 20)])) : null,
          })),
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
      summary: "A Leetify club the account is in: members with their ranks, this week's club leaderboard (Leetify Rating, aim and utility rating, Premier rating, matches, kills, trade kills, enemies flashed) with the account's place in it, the club's records (best value per stat and map, and who holds it), and the club's map stats (5v4/4v5 rounds, CT/T rounds won, results).",
      details: "Without club_id the account's primary club is used (else its first); \"clubs\" lists all the account's clubs (ID, name, members, average Leetify Rating raw, win rate 0-1). week takes any date inside the wanted week (default: this week). In \"week\", leetifyRating is raw (show ×100 with a sign), aimRating/utilityRating 0-100, premierRating CS Rating; null means no matches that week. \"your_place\" is the account's place among the members who played that week (by Leetify Rating).",
      inputSchema: {
        club_id: z.string().optional().describe("Club ID (UUID). Omit for the account's first club."),
        week: z.string().optional().describe('A date in the wanted week, e.g. "2026-11-30". Default: this week.'),
      },
    },
    async ({ club_id, week }) => {
      const [filters, overview] = await Promise.all([internal!.gameFilters(), internal!.clubsOverview().catch(() => null)]);
      const clubs = Object.keys(filters.availableClubMembers ?? {});
      const primary = (overview?.clubs ?? []).find((c: Json) => c.isPrimaryClub)?.id;
      const id = club_id?.trim() || primary || clubs[0];
      if (!id) throw new LeetifyError("The Leetify account is not in any club.");
      const at = week ? new Date(week) : new Date();
      if (Number.isNaN(at.getTime())) throw new LeetifyError(`"${week}" is not a date.`);
      const [info, board, maps, bests, all] = await Promise.all([
        internal!.clubInfo(id),
        internal!.clubWeek(id, at.toISOString()).catch(() => null),
        internal!.clubMapStats(id).catch(() => null),
        internal!.clubBests(id).catch(() => null),
        internal!.clubs().catch(() => null),
      ]);
      const { filters: _f, availableMapNames: _m, ...mapStats } = maps ?? {};
      const me = await steam64(undefined);
      const weekPlayers = [...(board?.players ?? [])]
        .sort((a: Json, b: Json) => (b.leetifyRating ?? -9) - (a.leetifyRating ?? -9))
        .map((p: Json) => ({
          steamNickname: p.steamNickname, steam64Id: p.steam64Id, matches: p.totalMatches, leetifyRating: p.leetifyRating, aimRating: p.aimRating, utilityRating: p.utilityRating,
          premierRating: p.premierRating, kills: p.totalKills, tradeKills: p.tradeKills, enemiesFlashed: p.enemiesFlashed, ranks: ranked(p.ranks),
        }));
      return {
        clubs: all?.clubs
          ? all.clubs.map((c: Json) => ({ id: c.id, name: c.name, tag: c.tag, members: c.members?.length ?? 0, avgLeetifyRating: c.avgLeetifyRating ?? null, winRate: c.winRate ?? null }))
          : clubs,
        club: { id: info.id, name: info.name, tag: info.tag },
        members: (info.members ?? []).map((m: Json) => ({ steamNickname: m.steamNickname, steam64Id: m.steam64Id, role: m.role, ranks: ranked(m.ranks), faceitNickname: m.faceitNickname })),
        week: board && {
          from: board.from,
          to: board.to,
          players: weekPlayers,
          your_place: (() => {
            const played = weekPlayers.filter((p: Json) => p.leetifyRating != null);
            const i = played.findIndex((p: Json) => p.steam64Id === me);
            return i < 0 ? null : { place: i + 1, of: played.length };
          })(),
        },
        records: bests
          ? (bests.clubBests ?? []).map((b: Json) => ({ stat: b.skillId, value: b.value, map: b.mapName, steamNickname: b.steamNickname, steam64Id: b.steam64Id, matchResult: b.matchResult, gameId: b.gameId, gameFinishedAt: b.gameFinishedAt }))
          : null,
        map_stats: maps ? mapStats : null,
      };
    },
  );

  const dateArg = (what: string) => z.string().optional().describe(`${what}, e.g. "2026-06-01".`);
  const iso = (d: string, end: boolean) => {
    const t = new Date(/T/.test(d) ? d : `${d}T${end ? "23:59:59.999" : "00:00:00.000"}Z`);
    if (Number.isNaN(t.getTime())) throw new LeetifyError(`"${d}" is not a date.`);
    return t.toISOString();
  };
  /** The JSON filter of the v2 aim/utility endpoints: two periods (Leetify's default: the last 30 matches and the 30 before), platforms. */
  function periodFilter(a: { current_from?: string; current_to?: string; previous_from?: string; previous_to?: string; data_sources?: string[] }) {
    const f: Record<string, unknown> = { isPeriodSetManually: false };
    if (a.current_from || a.current_to || a.previous_from || a.previous_to) {
      const now = new Date().toISOString();
      f.isPeriodSetManually = true;
      f.currentPeriod = { start: iso(a.current_from ?? "2012-01-01", false), end: a.current_to ? iso(a.current_to, true) : now };
      if (a.previous_from || a.previous_to) f.previousPeriod = { start: iso(a.previous_from ?? "2012-01-01", false), end: iso(a.previous_to ?? a.current_from ?? now, true) };
    }
    if (a.data_sources?.length) f.dataSources = a.data_sources.map((d) => d.trim().toLowerCase());
    return f;
  }
  const r4 = (n: number) => (Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null);

  tool(
    "get_spray_control",
    "login",
    {
      title: "Get spray control",
      summary: "How well the player controls the recoil of every sprayable weapon Leetify charts (AK-47, AUG and AUG scoped, M4A4, M4A1-S with and without silencer, SG 553 and scoped, Galil AR, FAMAS, UMP-45, P90, MP9, MP7, MP5-SD, MAC-10, PP-Bizon, M249, Negev), for those the player sprayed enough in the period: Leetify's ideal spray path per bullet next to the player's actual one, and how far they are apart.",
      details:
        'Per bullet, "weapon" is the ideal path (perfect recoil compensation) and "player" the player\'s average path, in the units of Leetify\'s spray chart; "deviation" is the distance between them. The closer the deviation is to 0, the better the spray follows the ideal path. "computed" (by this server) has the average deviation per phase of the spray (bullets 1-10, 11-20, 21-30) and relative_deviation, the total deviation divided by the total distance of the ideal path from the first bullet: as a rough guide, below 0.10 (10%) the spray stays close to the ideal path, above that it noticeably drifts away. Use the phases to say where it goes wrong (e.g. fine for the first bullets, pulling too far down or sideways later: compare playerX/playerY with weaponX/weaponY). Leetify computes the spray paths over its own window of recent matches: in tests they stayed the same whatever from/to was set to, so read them as the player\'s current spray, not as a value for the chosen period ("matches_in_period" only counts the matches of the period).',
      inputSchema: {
        weapon: z.string().optional().describe('Only this weapon, e.g. "AK-47", "M4A1-S", "AUG (Scoped)", "M4A1-S (No silencer)", "MP9". "weapons_without_data" lists the charted weapons without data in the period.'),
        from: dateArg("Only matches from this date on"),
        to: dateArg("Only matches up to this date"),
        data_sources: many('Only these platforms, e.g. ["matchmaking"], ["faceit"].'),
      },
    },
    async ({ weapon, from, to, data_sources }) => {
      const data = await internal!.aimByPeriods(periodFilter({ current_from: from, current_to: to, data_sources }));
      const norm = (x: unknown) => String(x ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const want = weapon ? norm(weapon) : "";
      const all: Json[] = data.playerSprays ?? [];
      // An exact label first ("AUG" is not "AUG (Scoped)"), then the weapon name.
      const exact = all.filter((sp) => norm(sp.weaponLabel) === want);
      const sprays = !want ? all : exact.length ? exact : all.filter((sp) => norm(sp.weapon).includes(want));
      const withData = new Set(all.map((sp) => sp.weaponLabel));
      const noData = (data.weaponsForSprays ?? []).map((w: Json) => w.weaponLabel).filter((l: string) => !withData.has(l));
      if (!sprays.length) {
        throw new LeetifyError(
          `No spray data${weapon ? ` for ${weapon}` : ""} in this period. Spray data now: ${[...withData].join(", ") || "no weapon"}. Leetify charts sprays for: ${(data.weaponsForSprays ?? []).map((w: Json) => w.weaponLabel).join(", ")}; a weapon only gets data once the player sprayed it enough.`,
        );
      }
      return {
        matches_in_period: data.currentPeriodGames?.length ?? null,
        weapons_without_data: noData,
        weapons: sprays.map((sp: Json) => {
          const path = (sp.coords ?? []).map((c: Json, i: number) => ({
            bullet: i + 1,
            weaponX: r4(c.weaponX), weaponY: r4(c.weaponY), playerX: r4(c.playerX), playerY: r4(c.playerY),
            deviation: r4(Math.hypot(c.playerX - c.weaponX, c.playerY - c.weaponY)),
          }));
          const mean = (xs: Json[]) => (xs.length ? r4(xs.reduce((a, p) => a + p.deviation, 0) / xs.length) : null);
          // Deviation relative to how far the ideal path has moved from the first bullet.
          const total = path.reduce((a: number, p: Json) => a + p.deviation, 0);
          const ideal = path.reduce((a: number, p: Json) => a + Math.hypot(p.weaponX, p.weaponY), 0);
          const worst = path.reduce((w: Json, p: Json) => (!w || p.deviation > w.deviation ? p : w), null);
          return {
            weapon: sp.weaponLabel,
            bullets: path.length,
            computed: {
              note: COMPUTED_NOTE,
              avg_deviation: mean(path),
              by_phase: { "1-10": mean(path.slice(0, 10)), "11-20": mean(path.slice(10, 20)), "21-30": mean(path.slice(20, 30)) },
              relative_deviation: ideal ? r4(total / ideal) : null,
              worst_bullet: worst && { bullet: worst.bullet, deviation: worst.deviation },
            },
            path,
          };
        }),
      };
    },
  );

  const TREND_FIELDS = [
    "aimRating", "preaim", "reactionTime", "timeToKill", "firstBulletAccuracy", "accuracyEnemySpotted", "accuracyHead", "sprayAccuracy",
    "counterStrafingShotsGoodRatio", "wastedMagazineAmmoPct", "kast", "flashbangHitFoePerFlashbang", "flashbangHitFriendPerFlashbang",
    "flashbangHitFoeAvgDuration", "flashbangLeadingToKill", "heFoesDamageAvg", "heFriendsDamageAvg", "utilityOnDeathAvg",
    "totalGrenadesThrownPerRound", "smokeThrownCTGoodRatio",
  ];

  tool(
    "get_period_comparison",
    "login",
    {
      title: "Compare two periods (aim and utility)",
      summary: "The player's aim and utility values in two periods side by side, with the change: aim rating, crosshair placement, Time to Damage, time to kill, first bullet and spray accuracy, counter-strafing, wasted ammo, KAST, flashes, HE damage, unused utility.",
      details: `Default: Leetify's own current and previous period, as in the app. Give dates for any other periods (e.g. this month vs last month, or before vs after a settings change). The values are averages per match over each period, computed by this server from Leetify's per-match values; "change" is current minus previous. Units: this endpoint already sends display values: accuracies, firstBulletAccuracy, counterStrafingShotsGoodRatio, wastedMagazineAmmoPct, kast and flashbangLeadingToKill are percentages from 0 to 100; reactionTime ("Time to Damage") and timeToKill are milliseconds; preaim is degrees; aimRating is a 0-100 score; the flashbang*PerFlashbang values are per flashbang, flashbangHitFoeAvgDuration is seconds, he*DamageAvg is damage, utilityOnDeathAvg is money ($).`,
      inputSchema: {
        current_from: dateArg("Start of the current period"),
        current_to: dateArg("End of the current period (default: today)"),
        previous_from: dateArg("Start of the period to compare with"),
        previous_to: dateArg("End of the period to compare with (default: the start of the current period)"),
        data_sources: many('Only these platforms, e.g. ["matchmaking"], ["faceit"].'),
      },
    },
    async (a) => {
      const data = await internal!.aimByPeriods(periodFilter(a));
      const avg = (games: Json[]) => {
        const out: Record<string, number | null> = {};
        for (const f of TREND_FIELDS) {
          const xs = games.map((g) => g.playerStats?.[f]).filter((x): x is number => typeof x === "number");
          out[f] = xs.length ? r4(xs.reduce((s, x) => s + x, 0) / xs.length) : null;
        }
        return out;
      };
      const cur = data.currentPeriodGames ?? [];
      const prev = data.previousPeriodGames ?? [];
      const c = avg(cur);
      const p = avg(prev);
      const range = (g: Json[]) => (g.length ? { matches: g.length, from: g[g.length - 1].finishedAt, to: g[0].finishedAt } : { matches: 0 });
      return {
        note: COMPUTED_NOTE,
        current: { ...range(cur), averages: c },
        previous: { ...range(prev), averages: p },
        change: Object.fromEntries(TREND_FIELDS.map((f) => [f, c[f] != null && p[f] != null ? r4(c[f]! - p[f]!) : null])),
      };
    },
  );

  // The app's match list takes a period but sends only its newest matches (about 120-170, and a
  // short period may be filled up with older ones): page backwards by moving the end of the
  // period to the oldest match of each answer. Matches that are over don't change, so they are
  // kept for the life of the process and later calls only ask for what is new.
  const NO_PREVIOUS = { start: "2012-01-01T00:00:00.000Z", end: "2012-01-01T00:00:01.000Z" }; // keeps the unused second period empty
  const knownMatches = new Map<string, Json>();
  let knownUntil: string | undefined; // every match finished up to this time is in knownMatches
  async function historyPage(start: Date, end: string): Promise<Json[]> {
    const filters = { isPeriodSetManually: true, currentPeriod: { start: start.toISOString(), end }, previousPeriod: NO_PREVIOUS };
    return (await internal!.gamesHistory(filters)).games ?? [];
  }
  async function wholeHistory(start: Date, end: Date): Promise<{ games: Json[]; requests: number }> {
    const fresh = new Map<string, Json>();
    let cursor = end.toISOString();
    let requests = 0;
    for (;;) {
      if (requests >= 200) throw new LeetifyError("Leetify's match list did not end after 200 pages; stopped.");
      const games = (await historyPage(start, cursor)).filter((g) => g?.id && g.finishedAt <= cursor);
      requests++;
      const added = games.filter((g) => !fresh.has(g.id));
      for (const g of games) fresh.set(g.id, g);
      if (!added.length) break;
      const oldest = games.reduce((m, g) => (g.finishedAt < m ? g.finishedAt : m), cursor);
      if (oldest < start.toISOString()) break;
      // Everything older than this is known from an earlier call.
      if (knownUntil && oldest <= knownUntil) break;
      cursor = oldest;
    }
    for (const [id, g] of fresh) if (g.status !== "processing") knownMatches.set(id, g);
    const fromStart = start.toISOString() <= "2012-01-02";
    if (fromStart) knownUntil = new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString();
    const games = [...new Map([...knownMatches, ...fresh]).values()].filter((g) => g.finishedAt >= start.toISOString() && g.finishedAt <= end.toISOString());
    return { games, requests };
  }

  /** The matches of the account in a period, filtered, newest first, with the matches Leetify could not process. */
  async function collectMatches(a: { from?: string; to?: string; data_sources?: string[]; map?: string }) {
    const end = a.to ? new Date(iso(a.to, true)) : new Date();
    const start = a.from ? new Date(iso(a.from, false)) : new Date(NO_PREVIOUS.end);
    if (!(start < end)) throw new LeetifyError("from must be before to.");
    const period = { isPeriodSetManually: true, currentPeriod: { start: start.toISOString(), end: end.toISOString() }, previousPeriod: NO_PREVIOUS };
    const [{ games }, unavailable] = await Promise.all([wholeHistory(start, end), internal!.gamesUnavailable(period).catch(() => null)]);
    const sources = a.data_sources?.map((d) => d.trim().toLowerCase());
    const wantMap = a.map?.trim().toLowerCase();
    const mapName = wantMap && !/^[a-z]{2}_/.test(wantMap) ? `de_${wantMap}` : wantMap;
    const all = games
      .filter((g) => (!sources || sources.includes(g.dataSource)) && (!mapName || g.mapName === mapName))
      .sort((x, y) => String(y.finishedAt).localeCompare(String(x.finishedAt)));
    return { start, end, all, unavailable: Array.isArray(unavailable) ? unavailable : null, fromGiven: !!a.from };
  }

  /** Rows as { columns, rows }: the column names once, then one array of values per row. */
  function asTable(rows: Json[], fields: string[] | undefined, defaults: string[]) {
    const columns = fields?.length ? fields.map((f) => f.trim()) : defaults;
    const known = new Set(rows.flatMap((r) => Object.keys(r)));
    // Only columns asked for are checked: a default column Leetify left out stays empty (null).
    const unknown = fields?.length && rows.length ? columns.filter((c) => !known.has(c)) : [];
    if (unknown.length) throw new LeetifyError(`Unknown field${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Fields: ${[...known].join(", ")}.`);
    return { columns, rows: rows.map((r) => columns.map((c) => r[c] ?? null)) };
  }
  const formatArg = z.enum(["json", "table"]).optional().describe('"json" (default): one object per match. "table": the column names once, then one array of values per match; much smaller, for clients with a size limit per answer (language models: use "table").');

  const matchFilters = {
    from: dateArg("Only matches from this date on (default: the account's first match)"),
    to: dateArg("Only matches up to this date (default: now)"),
    data_sources: many('Only these platforms, e.g. ["matchmaking"] (Premier), ["faceit"], ["matchmaking_wingman"].'),
    map: z.string().optional().describe('Only this map, e.g. "de_mirage" or "mirage".'),
    offset: z.number().int().min(0).optional().describe("Skip this many of the newest matches (default 0)."),
    limit: z.number().int().min(1).optional().describe("How many matches to list (default: all)."),
  };
  const SIZE_NOTE = "Without arguments the answer holds every match and is large (about 800 characters per match as json, megabytes for a long history): fine for programs, but far too large for a language model's tool answer. Language models: use format \"table\" (fields picks the columns) and page with limit and offset (or from/to): about 250 matches of get_all_matches or 300 entries of get_rank_progression per call fit a typical client's limit.";

  tool(
    "get_all_matches",
    "login",
    {
      title: "Get all matches",
      summary: "Every match of the Leetify account, back to its first one (not only the last 100 or 120), in every mode (Premier, Competitive, Wingman, FACEIT, Rush, uploaded demos…), with the same per-match values as get_account_match_history: date, platform, map, score, kills, deaths, assists, damage, ADR, K/D, headshot share, multi-kills, HLTV and Leetify Rating (also per side), aim/positioning/utility, match result, rank and rank change.",
      details: `Works without any argument: then it lists every match of the account. ${SIZE_NOTE} Newest first; "total" counts the matches found, "matches" holds them all, or the page asked for (offset, limit); "by_data_source" counts them per platform. "unavailable" lists matches Leetify knows of but could not process (no stats). The fields are Leetify's match line for the player, as in get_account_match_history: team_score/enemy_score from the player's rounds per side, totalKills, totalDeaths, totalAssists, totalDamage, dpr = ADR, kdRatio, hsp, multi2k…multi5k, hltvRating, leetifyRating, ctLeetifyRating, tLeetifyRating, aim, positioning, utility, matchResult, dataSourceRanks (rankValue, rankType, rankValueChange; in "table" also as the columns rank and rank_change). The server pages through Leetify's match list (one request per about 120 matches), so the first call over the whole history takes a while; finished matches are kept for the life of the server process, so later calls only fetch what is new. ${INTERNAL_UNITS}`,
      inputSchema: {
        ...matchFilters,
        format: formatArg,
        fields: many('Only with format "table": the columns, e.g. ["finished_at", "data_source", "map_name", "matchResult", "totalKills", "totalDeaths", "dpr", "rank", "rank_change"]. Default: date, platform, map, score, result, kills, deaths, ADR, HLTV and Leetify Rating, rank and rank change.'),
      },
    },
    async (a: { from?: string; to?: string; data_sources?: string[]; map?: string; offset?: number; limit?: number; format?: "json" | "table"; fields?: string[] }) => {
      const { start, end, all, unavailable, fromGiven } = await collectMatches(a);
      const by_data_source: Record<string, number> = {};
      for (const g of all) by_data_source[g.dataSource] = (by_data_source[g.dataSource] ?? 0) + 1;
      const offset = a.offset ?? 0;
      const limit = a.limit ?? all.length;
      const matches = all.slice(offset, offset + limit).map((g) => {
        const { steam64Id: _s, collectibleAchievements: _a, highlightStatus: _h, ...s } = g.playerStats?.[0] ?? {};
        return { game_id: g.id, finished_at: g.finishedAt, data_source: g.dataSource, map_name: g.mapName, ...ownScore(g.score, s), ...s };
      });
      return {
        from: fromGiven ? start.toISOString() : (all.at(-1)?.finishedAt ?? null),
        to: end.toISOString(),
        total: all.length,
        by_data_source,
        unavailable: unavailable?.map((g: Json) => ({ game_id: g.id, finished_at: g.finishedAt, data_source: g.dataSource, status: g.status, faceit_match_id: g.faceitMatchId ?? undefined })) ?? null,
        offset,
        ...(a.format === "table"
          ? {
              matches: asTable(
                matches.map((m: Json) => ({ ...m, rank: m.dataSourceRanks?.rankValue ?? null, rank_change: m.dataSourceRanks?.rankValueChange ?? null })),
                a.fields,
                ["finished_at", "data_source", "map_name", "team_score", "enemy_score", "matchResult", "totalKills", "totalDeaths", "dpr", "hltvRating", "leetifyRating", "rank", "rank_change", "game_id"],
              ),
            }
          : { matches }),
      };
    },
  );

  tool(
    "get_rank_progression",
    "login",
    {
      title: "Get rank progression",
      summary: "The rank after every ranked match of the Leetify account, back to its first match: Premier CS Rating, Competitive skill group (per map), Wingman skill group and FACEIT level, each with the change the match brought.",
      details: `Works without any argument: then it lists every ranked match. Newest first, one entry per match that has a rank: finished_at, mode (premier, competitive, wingman, faceit), data_source, map_name, rank (Premier: CS Rating; Competitive/Wingman: skill group 1-18; FACEIT: level 1-10), rank_name (the skill group or FACEIT level as a name), rank_change (Premier: CS Rating won or lost; Competitive/Wingman: skill groups up or down; FACEIT: Leetify sends 0), matchResult, game_id. Matches without a rank (unranked, Rush, uploaded demos) are left out. Leetify has no FACEIT Elo per match: get_faceit_elo_history has the Elo the server stored. ${SIZE_NOTE}`,
      inputSchema: {
        ...matchFilters,
        modes: z.array(z.enum(["premier", "competitive", "wingman", "faceit"])).optional().describe("Only these modes (default: all)."),
        format: formatArg,
        fields: many('Only with format "table": the columns. Default: finished_at, mode, map_name, rank, rank_name, rank_change, matchResult, game_id (for get_match_details); data_source on request.'),
      },
    },
    async (a: { from?: string; to?: string; data_sources?: string[]; map?: string; offset?: number; limit?: number; modes?: string[]; format?: "json" | "table"; fields?: string[] }) => {
      const { all } = await collectMatches(a);
      const ranked = all
        .map((g) => {
          const st = g.playerStats?.[0] ?? {};
          const r = st.dataSourceRanks;
          const mode = g.dataSource === "faceit" ? "faceit" : RANK_MODES[String(r?.rankType)];
          if (!mode || !r || !(Number(r.rankValue) > 0)) return null;
          const value = Number(r.rankValue);
          return {
            finished_at: g.finishedAt,
            mode,
            data_source: g.dataSource,
            map_name: g.mapName,
            rank: value,
            rank_name: mode === "faceit" ? `FACEIT Level ${value}` : mode === "premier" ? null : (SKILL_GROUPS[value - 1] ?? null),
            rank_change: typeof r.rankValueChange === "number" ? r.rankValueChange : null,
            matchResult: st.matchResult ?? null,
            game_id: g.id,
          };
        })
        .filter((x): x is NonNullable<typeof x> => !!x && (!a.modes?.length || a.modes.includes(x.mode)));
      const by_mode: Record<string, number> = {};
      for (const r of ranked) by_mode[r.mode] = (by_mode[r.mode] ?? 0) + 1;
      const offset = a.offset ?? 0;
      const page = ranked.slice(offset, offset + (a.limit ?? ranked.length));
      return {
        total: ranked.length,
        by_mode,
        offset,
        matches: a.format === "table" ? asTable(page, a.fields, ["finished_at", "mode", "map_name", "rank", "rank_name", "rank_change", "matchResult", "game_id"]) : page,
      };
    },
  );

  /** One short line per match, for the season tools. */
  function seasonLine(g: Json, mode: string) {
    const st = g.playerStats?.[0] ?? {};
    const r = st.dataSourceRanks;
    const value = Number(r?.rankValue);
    return {
      finished_at: g.finishedAt as string,
      map_name: g.mapName,
      rank: value > 0 ? value : null,
      rank_change: mode !== "faceit" && value > 0 && typeof r?.rankValueChange === "number" ? r.rankValueChange : null,
      result: st.matchResult ?? null,
      kills: st.totalKills ?? null,
      deaths: st.totalDeaths ?? null,
      leetify_rating: st.leetifyRating ?? null,
      game_id: g.id,
    };
  }
  const SEASON_LINE = "One short line per match, newest first: finished_at, map_name, rank, rank_change, result (win, loss or tie), kills, deaths, leetify_rating (raw: show ×100 with a sign), game_id (for get_match_details).";
  const DAY = 24 * 60 * 60_000;

  tool(
    "get_premier_season_matches",
    "login",
    {
      title: "Get Premier season matches",
      summary: "The Premier matches of the current Premier season (or another one), one short line each: date, map, CS Rating, its change, result, kills, deaths, Leetify Rating, game_id. Small enough for widgets and other clients that can only fetch without arguments.",
      details: `Works without any argument: the current season. ${SEASON_LINE} rank is the CS Rating after the match, rank_change the CS Rating won or lost; both null while placement matches at the start of a season give no rating. The season starts with the account's first match in it, as Leetify's season list has it ("from"), and runs until the next season's first match or now ("to"). For more fields or the whole history: get_all_matches.`,
      inputSchema: {
        season: z.number().int().min(1).optional().describe("Premier season number (default: the current one, the newest in Leetify's season list)."),
      },
    },
    async (a: { season?: number }) => {
      const seasons: Json[] = ((await internal!.rankSummary(await steam64(undefined))).seasons ?? [])
        .filter((s: Json) => typeof s.number === "number" && s.earliestGameFinishedAt)
        .sort((x: Json, y: Json) => x.number - y.number);
      if (!seasons.length) throw new LeetifyError("Leetify lists no Premier season for this account.");
      const i = a.season === undefined ? seasons.length - 1 : seasons.findIndex((s) => s.number === a.season);
      if (i < 0) throw new LeetifyError(`No season ${a.season}. Seasons: ${seasons.map((s) => s.number).join(", ")}.`);
      const from = seasons[i].earliestGameFinishedAt as string;
      const next = seasons[i + 1]?.earliestGameFinishedAt as string | undefined;
      const to = next ? new Date(new Date(next).getTime() - 1).toISOString() : new Date().toISOString();
      const { all } = await collectMatches({ from, to, data_sources: ["matchmaking"] });
      const matches = all.map((g) => seasonLine(g, "premier"));
      return { season: seasons[i].number, from, to, total: matches.length, matches };
    },
  );

  tool(
    "get_faceit_season_matches",
    "login",
    {
      title: "Get FACEIT season matches",
      summary: "The FACEIT matches of the current FACEIT season, one short line each: date, map, FACEIT level, result, kills, deaths, Leetify Rating, game_id. Small enough for widgets and other clients that can only fetch without arguments.",
      details: `Works without any argument. ${SEASON_LINE} rank is the FACEIT level (1-10), null while placement matches at the start of a season give no level; rank_change is always null (Leetify has no Elo change per match). FACEIT's APIs give no season dates, so "from" is the newer of: the season start stored with import_faceit_elo (season_dates), and a level reset the server sees in the matches (the first match without a level, 0, after one with a level: the new season's first match). With neither, it is about the last season's length (the longest stored season, or 120 days) ("season_source": "stored", "detected_reset" or "approx"). "faceit_season" is the season number when known. "hint", when present, says the dates may be out of date and how to store them.`,
      inputSchema: {},
    },
    async () => {
      const now = new Date();
      const stored = (ctx.faceit?.seasonDates() ?? []).filter((x) => x.start <= now.toISOString());
      // A FACEIT season lasts about as long as the longest one stored, or about four months.
      const lengths = stored.slice(1).map((x, i) => new Date(x.start).getTime() - new Date(stored[i].start).getTime());
      const typical = lengths.length ? Math.max(...lengths) : 120 * DAY;
      const { all } = await collectMatches({ data_sources: ["faceit"] });
      const oldestFirst = [...all].reverse();
      const level = (g: Json) => g.playerStats?.[0]?.dataSourceRanks?.rankValue;
      // A reset: a match with level 0 right after one with a level (null is a missing value, not a reset).
      let reset: string | null = null;
      for (let k = 1; k < oldestFirst.length; k++) {
        if (level(oldestFirst[k]) === 0 && Number(level(oldestFirst[k - 1])) > 0) reset = oldestFirst[k].finishedAt;
      }
      const last = stored.at(-1);
      let from: string;
      let source: "stored" | "detected_reset" | "approx";
      let season: number | null = null;
      if (reset && (!last || reset > last.start)) {
        from = reset;
        source = "detected_reset";
        season = last && new Date(reset).getTime() - new Date(last.start).getTime() < 2 * typical ? last.number + 1 : null;
      } else if (last) {
        from = last.start;
        source = "stored";
        season = last.number;
      } else {
        from = new Date(now.getTime() - typical).toISOString();
        source = "approx";
      }
      const age = now.getTime() - new Date(from).getTime();
      const hint =
        source === "approx"
          ? "No FACEIT season start is known: these are the matches of about the last season's length. Store the start with import_faceit_elo (season_dates)."
          : age > typical
            ? `This season started ${Math.round(age / DAY)} days ago, longer than a FACEIT season usually lasts: a newer season may have begun. Store its start with import_faceit_elo (season_dates).`
            : undefined;
      const matches = all.filter((g) => g.finishedAt >= from).map((g) => seasonLine(g, "faceit"));
      return { faceit_season: season, from, to: now.toISOString(), season_source: source, ...(hint ? { hint } : {}), total: matches.length, matches };
    },
  );

  tool(
    "get_weapon_stats",
    "login",
    {
      title: "Get weapon stats",
      summary: "Aim per weapon (AK-47, M4A4, M4A1-S, Galil, FAMAS…) over the player's last 100 matches: shots, accuracy, headshot accuracy, spray accuracy, counter-strafing, crosshair placement and Time to Damage per weapon.",
      details: `Computed by this server from Leetify's per-match weapon stats (the data behind the focus areas): ratios from the totals, the other values weighted by shots at spotted enemies. ${INTERNAL_UNITS}`,
      inputSchema: {},
    },
    async () => {
      const games: Json[] = (await internal!.focusAreaHistory()).playerStats ?? [];
      const by = new Map<string, Json[]>();
      for (const g of games) for (const [w, st] of Object.entries(g.weaponStats ?? {})) by.set(w, [...(by.get(w) ?? []), st]);
      const sum = (xs: Json[], f: string) => xs.reduce((a, x) => a + (Number(x[f]) || 0), 0);
      const weighted = (xs: Json[], f: string) => {
        const w = sum(xs, "shotsFiredEnemySpotted");
        return w ? r4(xs.reduce((a, x) => a + (Number(x[f]) || 0) * (Number(x.shotsFiredEnemySpotted) || 0), 0) / w) : null;
      };
      return {
        note: COMPUTED_NOTE,
        matches: games.length,
        from: games.at(-1)?.gameFinishedAt ?? null,
        to: games[0]?.gameFinishedAt ?? null,
        weapons: [...by.entries()]
          .map(([weapon, xs]) => ({
            weapon,
            matches: xs.length,
            shotsFired: sum(xs, "shotsFired"),
            shotsHitFoe: sum(xs, "shotsHitFoe"),
            accuracy: r4(sum(xs, "shotsHitFoe") / (sum(xs, "shotsFired") || NaN)),
            accuracyEnemySpotted: r4(sum(xs, "shotsHitEnemySpotted") / (sum(xs, "shotsFiredEnemySpotted") || NaN)),
            accuracyHead: weighted(xs, "accuracyHead"),
            sprayAccuracy: weighted(xs, "sprayAccuracy"),
            counterStrafingShotsGoodRatio: r4(sum(xs, "counterStrafingShotsGood") / (sum(xs, "counterStrafingShotsAll") || NaN)),
            preaim: weighted(xs, "preaim"),
            reactionTime: weighted(xs, "reactionTime"),
          }))
          .sort((a, b) => b.shotsFired - a.shotsFired),
      };
    },
  );

  const mapArg = z.string().describe('The map, e.g. "de_mirage" or "mirage".');
  const mapName = (m: string) => (/^[a-z]{2}_/.test(m.trim().toLowerCase()) ? m.trim().toLowerCase() : `de_${m.trim().toLowerCase()}`);
  const { maps: _noMaps, ...filtersWithoutMaps } = filterSchema;
  /** Leetify's map endpoint ignores the side filter; its kills and deaths are split by side anyway. */
  const { side: _noSide, ...mapFilters } = filtersWithoutMaps;
  const MAP_PERIOD = "Covers Leetify's current period: the player's recent matches on the chosen platform (default Premier/matchmaking), of which only those on this map; period.count says how many matches that is, often only a few. data_sources (e.g. [\"faceit\"]) selects other matches. Takes the economy, data_sources, played_with and labels filters of get_filtered_stats.";

  tool(
    "get_map_details",
    "login",
    {
      title: "Get map details",
      summary: "One map in depth: per bombsite how often the player's team took, held, retook and played after plant, and how often that worked; kills and deaths per side with the average distance to the enemy; win rates per side.",
      details: `Bombsites are Leetify's site 0 and site 1 ("combined" is both); success is a 0-1 fraction. Distances are in game units (computed by this server from Leetify's kill and death positions). ${MAP_PERIOD} ${INTERNAL_UNITS}`,
      inputSchema: { map: mapArg, ...mapFilters },
    },
    async ({ map, ...f }: Filters & { map: string }) => {
      const name = mapName(map);
      const q = await filterParams(f);
      const [d, history] = await Promise.all([internal!.mapDetails(name, q), internal!.mapsHistory(q).catch(() => null)]);
      const events = (list: Json[] | undefined) => {
        const xs = list ?? [];
        const dist = xs.map((e) => (e.position && e.enemyPosition ? Math.hypot(e.position.x - e.enemyPosition.x, e.position.y - e.enemyPosition.y, e.position.z - e.enemyPosition.z) : NaN)).filter(Number.isFinite);
        const side = (t: number) => xs.filter((e) => e.teamNumber === t).length;
        return { total: xs.length, as_t: side(2), as_ct: side(3), avg_distance_to_enemy: dist.length ? Math.round(dist.reduce((a, b) => a + b, 0) / dist.length) : null };
      };
      return {
        map: name,
        filters: filtersUsed(f),
        overview: history?.allMapsWithPeriods?.find((m: Json) => m.mapName === name) ?? null,
        bombsites: d.bombsiteAttempts ?? null,
        computed: { note: COMPUTED_NOTE, kills: events(d.killEvents), deaths: events(d.deathEvents) },
        period: d.filters?.currentPeriod ?? null,
      };
    },
  );

  tool(
    "get_position_stats",
    "login",
    {
      title: "Get position stats (callouts)",
      summary: "Where on a map the player gets their kills and dies, by callout (the game's own place names such as Mid, Top of Mid, Bombsite A) and side: kills, deaths, K/D and average duel distance per spot, plus where the enemies stood.",
      details: `Computed by this server: Leetify gives the player's and the enemy's position for every kill and death on the map; the callout comes from CS2's own place volumes (via the open-source awpy project, not from Leetify). "spots" uses the player's own position; "enemies_killed_at" and "killed_from" use the enemy's. A spot with only a few kills or deaths says little: don't draw conclusions from fewer than about 5. Distances in game units (about 2.5 cm each; 500 is close range, 1500+ long range). ${MAP_PERIOD}`,
      inputSchema: { map: mapArg, ...mapFilters },
    },
    async ({ map, ...f }: Filters & { map: string }) => {
      const name = mapName(map);
      const q = await filterParams(f);
      const [d, callouts] = await Promise.all([internal!.mapDetails(name, q), internal!.callouts()]);
      const hulls = callouts?.[name];
      const at = (p: Json) => (hulls ? (placeName(hulls, p) ?? "unknown") : "unknown");
      const kills: Json[] = d.killEvents ?? [];
      const deaths: Json[] = d.deathEvents ?? [];
      const dist = (e: Json) => (e.position && e.enemyPosition ? Math.hypot(e.position.x - e.enemyPosition.x, e.position.y - e.enemyPosition.y, e.position.z - e.enemyPosition.z) : NaN);
      const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
      const tally = (xs: Json[], where: (e: Json) => string) => {
        const m = new Map<string, number>();
        for (const e of xs) m.set(where(e), (m.get(where(e)) ?? 0) + 1);
        return [...m].sort((a, b) => b[1] - a[1]).map(([callout, n]) => ({ callout, n }));
      };
      const side = (team: number) => {
        const k = kills.filter((e) => e.teamNumber === team);
        const de = deaths.filter((e) => e.teamNumber === team);
        const spots = new Map<string, { kills: Json[]; deaths: Json[] }>();
        const slot = (c: string) => spots.get(c) ?? spots.set(c, { kills: [], deaths: [] }).get(c)!;
        for (const e of k) slot(at(e.position)).kills.push(e);
        for (const e of de) slot(at(e.position)).deaths.push(e);
        return {
          kills: k.length,
          deaths: de.length,
          spots: [...spots]
            .map(([callout, v]) => ({
              callout,
              kills: v.kills.length,
              deaths: v.deaths.length,
              kd: v.deaths.length ? Math.round((v.kills.length / v.deaths.length) * 100) / 100 : null,
              avg_distance: avg([...v.kills, ...v.deaths].map(dist).filter(Number.isFinite)),
            }))
            .sort((a, b) => b.kills + b.deaths - (a.kills + a.deaths)),
          enemies_killed_at: tally(k, (e) => at(e.enemyPosition)).slice(0, 5),
          killed_from: tally(de, (e) => at(e.enemyPosition)).slice(0, 5),
        };
      };
      return {
        map: name,
        filters: filtersUsed(f),
        period: d.filters?.currentPeriod ?? null,
        callouts: hulls ? "CS2 place names" : "not available for this map (positions not named)",
        note: COMPUTED_NOTE,
        t: side(SIDE.t),
        ct: side(SIDE.ct),
      };
    },
  );

  tool(
    "get_pro_flashes",
    "login",
    {
      title: "Get pro flash lineups",
      summary: "How professional players flash on a map: their most-used flash landing spots per side with how well each works (enemies blinded, teammates blinded, blind time, assists), where they throw each from with the exact position and view angles (a lineup to practise), and pro averages to compare the player's own flashes with (get_flash_stats).",
      details: `From Leetify's collection of flashbangs in professional matches (about the last 3000 on the map). Landing spots are Leetify's clusters, best "score" (Leetify's flash score) first; positions are named with CS2 callouts. Rates are 0-1 fractions: hit_enemy_rate = share of flashes that blinded at least one enemy; enemies_per_flash / teammates_per_flash = average players blinded; blind_time in seconds. A lineup's position and angles come from a pro's actual throw that blinded enemies; position is where the grenade left the hand (about eye height), pitch/yaw the view angles (setang pitch yaw 0). Pros also jump- or run-throw, so a lineup is a starting point, not a guaranteed throw.`,
      inputSchema: {
        map: mapArg,
        side: z.enum(["t", "ct"]).optional().describe("Only this side (default both)."),
        spots: z.number().int().min(1).max(20).default(6).describe("Landing spots per side."),
      },
    },
    async ({ map, side, spots }: { map: string; side?: "t" | "ct"; spots: number }) => {
      const name = mapName(map);
      const [d, callouts] = await Promise.all([internal!.proFlashes(name), internal!.callouts()]);
      const hulls = callouts?.[name];
      const at = (p: Json) => (hulls ? (placeName(hulls, p) ?? "unknown") : null);
      const r = (x: number | undefined, n = 2) => (typeof x === "number" ? Math.round(x * 10 ** n) / 10 ** n : null);
      const avg = (s: Json) =>
        s && { flashes: s.thrown, hit_enemy_rate: r(s.hitFoeRate), enemies_per_flash: r(s.hitFoePerFlashbang), teammate_hit_rate: r(s.hitFriendRate), teammates_per_flash: r(s.hitFriendPerFlashbang), blind_time: r(s.blindDuration), assists_per_flash: r(s.assists) };
      const lineup = (g: Json) => ({
        from: at({ x: g.startPositionX, y: g.startPositionY, z: g.startPositionZ }),
        position: { x: r(g.startPositionX, 1), y: r(g.startPositionY, 1), z: r(g.startPositionZ, 1) },
        pitch: r(g.pitch), yaw: r(g.yaw),
        result: { enemies_blinded: g.hitFoe, teammates_blinded: g.hitFriend, blind_time: r(g.blindDuration) },
      });
      const cluster = (c: Json) => {
        const gs: Json[] = c.grenades ?? [];
        const from = new Map<string, Json[]>();
        for (const g of gs) {
          const k = at({ x: g.startPositionX, y: g.startPositionY, z: g.startPositionZ }) ?? "unknown";
          from.set(k, [...(from.get(k) ?? []), g]);
        }
        const best = (xs: Json[]) => [...xs].sort((a, b) => b.hitFoe - b.hitFriend - (a.hitFoe - a.hitFriend) || b.blindDuration - a.blindDuration)[0];
        return {
          lands: at(c),
          landing: { x: r(c.x, 1), y: r(c.y, 1), z: r(c.z, 1) },
          score: r(c.score),
          flashes: gs.length,
          pros: new Set(gs.map((g) => g.steam64Id)).size,
          hit_enemy_rate: r(c.hitFoeRate),
          enemies_per_flash: r(c.hitFoe),
          teammate_hit_rate: r(c.hitFriendRate),
          teammates_per_flash: r(c.hitFriend),
          blind_time: r(c.blindDuration),
          assists_per_flash: r(c.assists),
          thrown_from: [...from]
            .sort((a, b) => b[1].length - a[1].length)
            .slice(0, 3)
            .map(([place, xs]) => ({ place, flashes: xs.length, lineup: lineup(best(xs)) })),
        };
      };
      const part = (key: "T" | "CT") => ({
        pro_average: avg(d[`stats${key}`]),
        landing_spots: [...(d[`level1${key}`] ?? [])].sort((a: Json, b: Json) => b.score - a.score).slice(0, spots).map(cluster),
      });
      return {
        map: name,
        pro_average: avg(d.stats),
        ...(side !== "ct" && { t: part("T") }),
        ...(side !== "t" && { ct: part("CT") }),
      };
    },
  );

  /** The aim stats Leetify breaks down per weapon (the ones its app shows). */
  const STAT_DETAILS = { accuracy: "accuracy", accuracy_head: "accuracyHead", accuracy_enemy_spotted: "accuracyEnemySpotted", spray_accuracy: "sprayAccuracy", counter_strafing: "counterStrafingShotsGoodRatio" } as const;

  tool(
    "get_stat_details",
    "login",
    {
      title: "Get aim stat per weapon",
      summary: "One aim stat (accuracy, head accuracy, accuracy when the enemy is spotted, spray accuracy or counter-strafing) per weapon, as Leetify computes it: current period vs previous period, with the shots behind each value.",
      details: "Leetify's current and previous period (30 matches each by default; see period). Values are 0-1 fractions (show ×100 as %); change is current minus previous. shots = shots the value is based on; few shots (under about 100) say little. highlighted marks the weapons Leetify's app shows first.",
      inputSchema: { stat: z.enum(Object.keys(STAT_DETAILS) as [keyof typeof STAT_DETAILS]).describe("The stat to break down per weapon.") },
    },
    async ({ stat }: { stat: keyof typeof STAT_DETAILS }) => {
      const d = await internal!.statDetails(STAT_DETAILS[stat]);
      const r4 = (x: unknown) => (typeof x === "number" ? Math.round(x * 10000) / 10000 : null);
      return {
        stat,
        matches: d.numGames ?? null,
        period: { current: d.filters?.currentPeriod ?? null, previous: d.filters?.previousPeriod ?? null },
        weapons: [...(d.weapons ?? [])]
          .sort((a: Json, b: Json) => (b.totalShots ?? 0) - (a.totalShots ?? 0))
          .map((w: Json) => ({
            weapon: w.name ?? w.weapon,
            highlighted: !!w.highlighted,
            current: r4(w.currentPeriod?.average),
            previous: r4(w.previousPeriod?.average),
            change: typeof w.currentPeriod?.average === "number" && typeof w.previousPeriod?.average === "number" ? r4(w.currentPeriod.average - w.previousPeriod.average) : null,
            shots: { current: w.currentPeriod?.shots ?? 0, previous: w.previousPeriod?.shots ?? 0 },
          })),
      };
    },
  );

  tool(
    "get_match_kill_timeline",
    "login",
    {
      title: "Get kill timeline of a match",
      summary: "Round by round kills of every player in one match: kills per round, the running total, and the rounds with multi-kills.",
      details: "From Leetify's kill timeline (cumulative kills after each round). kills_per_round[i] is the kills in round i+1. multi_kill_rounds lists rounds with 2 or more kills. Pass player to see only one player.",
      inputSchema: { game_id: gameId, player: h.player.describe("Only this player. Omit for everyone.") },
    },
    async ({ game_id, player }) => {
      const d = await internal!.killTimeline(game_id.trim());
      const only = player ? await steam64(player) : undefined;
      return {
        game_id: game_id.trim(),
        players: (d.players ?? [])
          .filter((p: Json) => !only || p.steam64Id === only)
          .map((p: Json) => {
            const rounds = Object.entries(p.rounds ?? {}).map(([r, k]) => [Number(r), Number(k)] as const).sort((a, b) => a[0] - b[0]);
            const per = rounds.map(([, k], i) => k - (i ? rounds[i - 1][1] : 0));
            return {
              name: p.name,
              steam64Id: p.steam64Id,
              kills: rounds.length ? rounds[rounds.length - 1][1] : 0,
              kills_per_round: per,
              multi_kill_rounds: per.map((k, i) => ({ round: rounds[i][0], kills: k })).filter((x) => x.kills >= 2),
            };
          })
          .sort((a: Json, b: Json) => b.kills - a.kills),
      };
    },
  );

  tool(
    "get_match_journal",
    "login",
    {
      title: "Get post-match journal",
      summary: "The player's post-match journal for one match (a Leetify Pro feature): their own answers to Leetify's self-assessment prompts (e.g. \"I felt physically comfortable while playing\"), which prompts are still open, and their journaling streak.",
      details: "Read-only: answers are written in the Leetify app. entryValue is the player's answer as Leetify stores it. Use it with the match's stats (get_match_details) to relate how the player felt to how they played. Needs Leetify Pro on the account.",
      inputSchema: { game_id: gameId },
    },
    async ({ game_id }) => {
      const id = game_id.trim();
      const [done, open] = await Promise.all([internal!.journal(id, "completed"), internal!.journal(id, "incomplete")]);
      const prompt = (p: Json) => ({ prompt: p.promptText, answer: p.entryValue ?? null });
      return {
        game_id: id,
        answered: (done.prompts ?? []).filter((p: Json) => !p.isArchived).map(prompt),
        open: (open.prompts ?? []).filter((p: Json) => !p.isArchived).map((p: Json) => p.promptText),
        streak: { in_streak: !!(done.isInStreak || open.isInStreak), length: Math.max(done.streakLength ?? 0, open.streakLength ?? 0) },
      };
    },
  );

  tool(
    "get_flash_stats",
    "login",
    {
      title: "Get flash stats",
      summary: "The player's flashbangs on one map: how many, how many blinded enemies or teammates, blind time, flash assists, after-plant flashes; and how often the player got blinded, by enemies and by teammates.",
      details: `Computed by this server from Leetify's list of the player's flashes on that map. blind durations are seconds. Takes the same filters as get_filtered_stats.`,
      inputSchema: { map: mapArg, ...filtersWithoutMaps },
    },
    async ({ map, ...f }: Filters & { map: string }) => {
      const name = mapName(map);
      const q = await filterParams(f);
      const [thrown, blinded] = await Promise.all([internal!.flashes(name, q, false), internal!.flashes(name, q, true)]);
      const fl: Json[] = thrown.flashes ?? [];
      const bl: Json[] = blinded.blinded ?? [];
      const n = (xs: Json[], fn: (x: Json) => number) => xs.reduce((a, x) => a + (Number(fn(x)) || 0), 0);
      const hit = fl.filter((x) => x.hitFoe > 0);
      const byEnemy = bl.filter((b) => b.grenadeFlash && b.grenadeFlash.teamNumber !== b.teamNumber);
      return {
        map: name,
        filters: filtersUsed(f),
        note: COMPUTED_NOTE,
        matches: new Set(fl.map((x) => x.gameId)).size,
        thrown: {
          flashbangs: fl.length,
          blinded_enemies: n(fl, (x) => x.hitFoe),
          blinded_teammates: n(fl, (x) => x.hitFriend),
          flashes_that_hit_an_enemy: hit.length,
          flashes_that_hit_nobody: fl.filter((x) => !x.hitFoe && !x.hitFriend).length,
          avg_blind_duration_when_hit: hit.length ? r4(n(hit, (x) => x.blindDuration) / hit.length) : null,
          flash_assists: n(fl, (x) => x.assists),
          after_plant: fl.filter((x) => x.isBombPlanted).length,
        },
        got_blinded: { total: bl.length, by_enemies: byEnemy.length, by_teammates: bl.length - byEnemy.length },
      };
    },
  );

  tool(
    "get_achievements",
    "login",
    {
      title: "Get achievement collection",
      summary: "The account's collected Leetify achievements (about 60 types: aces, 1vX wins, ninja defuses, god flashes, win streaks, wallbangs, noscopes, best ratings…): the best one per type, its tier (how rare) and how often each tier was received.",
      details: 'value is in the unit of its type (ratings and accuracies as Leetify stores them: accuracies 0-1, leetify ratings raw, crosshair_placement degrees, ttd milliseconds, counts as numbers). tier is Leetify\'s tier (variant) of the best one; received_by_tier counts how many the account got per tier. Judging by those counts, tier 0 is the rarest and 4 the most common. isPersonalBestInSeason marks a best of the current season.',
      inputSchema: {},
    },
    async () => {
      const id = await steam64(undefined);
      const data = await internal!.collectibles(id);
      return {
        steam64_id: id,
        achievements: (data.achievements ?? []).map((a: Json) => ({
          type: a.type, value: a.value, secondaryValue: a.secondaryValue, tier: a.variant, received_by_tier: a.receivedByRarity, rounds: a.roundNumbers,
          map_name: a.mapName, data_source: a.dataSource, game_id: a.gameId, finished_at: a.gameFinishedAt, isPersonalBestInSeason: a.isPersonalBestInSeason,
        })),
      };
    },
  );

  tool(
    "get_duel_trends",
    "login",
    {
      title: "Get opening, trade and clutch trends",
      summary: "How the player's opening duels (overall, CT and T side), trades and clutches develop: the average of the most recent matches against the matches before them, out of the last 100.",
      details: `Computed by this server from Leetify's per-match values (only matches where the value exists count, so clutch values average over matches that had such a clutch). Units as Leetify sends them: *Percentage and *SuccessRate values are percentages 0-100; *Conversion values are 0-1 shares (kill conversion: rounds won after the player's opening kill; death conversion: rounds lost after their opening death); *OpeningRating is Leetify's opening rating ×100; *PerRound values are per round. "change" is recent minus earlier. ${COMPUTED_NOTE}`,
      inputSchema: { recent: z.number().int().min(1).max(50).optional().describe("How many of the newest matches count as recent (default 20).") },
    },
    async ({ recent }) => {
      const games: Json[] = (await internal!.focusAreaHistory()).playerStats ?? [];
      if (!games.length) throw new LeetifyError("Leetify has no match history for this account yet.");
      const n = recent ?? 20;
      const pick = (fields: string[]) => Object.fromEntries(fields.map((k) => [k, splitTrend(games, (g) => g[k], n)]));
      const opening = (p: string) => [`${p}OpeningDuelAttemptsPercentage`, `${p}OpeningDuelSuccessPercentage`, `${p}OpeningDuelTradePercentage`, `${p}OpeningKillConversion`, `${p}OpeningDeathConversion`, `${p}OpeningAggressionSuccessRate`].map((k) => (p ? k : k[0].toLowerCase() + k.slice(1)));
      return {
        matches: games.length,
        recent_matches: Math.min(n, games.length),
        opening_duels: {
          overall: pick(opening("")),
          ct: pick([...opening("ct"), "ctOpeningRating"]),
          t: pick([...opening("t"), "tOpeningRating"]),
        },
        trades: pick(["tradeKillsSuccessPercentage", "tradeKillAttemptsPercentage", "tradeKillOpportunitiesPerRound", "tradedDeathsSuccessPercentage", "tradedDeathAttemptsPercentage", "tradedDeathsOpportunitiesPerRound"]),
        clutches: pick(["playerClutch1v1WinPercentage", "playerClutch1v2WinPercentage", "playerClutch1v1KillsPercentage", "playerClutch1v2KillsPercentage", "playerClutch1v3KillsPercentage", "playerClutch1v4KillsPercentage", "playerClutch1v5KillsPercentage"]),
        rounds: {
          ct_round_win_rate: splitTrend(games, (g) => pct(g.ctRoundsWon, g.ctRoundsLost), n),
          t_round_win_rate: splitTrend(games, (g) => pct(g.tRoundsWon, g.tRoundsLost), n),
        },
      };
    },
  );

  tool(
    "get_gear",
    "login",
    {
      title: "Get gear",
      summary: "A player's in-game gear as Leetify's profile page shows it to logged-in users: the current loadout and earlier items.",
      details: "Passed on as Leetify returns it (current and history). Empty lists mean Leetify has no gear data for the player. Players who keep it private give an error.",
      inputSchema: { player: h.player },
    },
    async ({ player }) => {
      const id = await steam64(player);
      const meta = await internal!.profileMeta(id);
      if (!meta.leetifyUserId) throw new LeetifyError("This player has no Leetify account, so Leetify has no gear for them.");
      const g = await internal!.gear(meta.leetifyUserId).catch((e) => {
        if (e instanceof LeetifyError && e.status === 403) throw new LeetifyError("This player keeps their gear private on Leetify.");
        throw e;
      });
      return { name: g.username ?? meta.name, steam64_id: id, current: g.current ?? [], history: g.history ?? [] };
    },
  );

  tool(
    "get_match_replay",
    "login",
    {
      title: "Get match demo link",
      summary: "The download link of a match's demo (the .dem.bz2 file on Valve's replay server), for watching it in CS2 or analysing it with demo tools.",
      details: "Valve keeps matchmaking demos only for a few weeks; older links stop working. Leetify gives the link for matches the logged-in account can see (its own); others give an error.",
      inputSchema: { game_id: gameId },
    },
    async ({ game_id }) => {
      const id = game_id.trim();
      const r = await internal!.replayUrl(id);
      if (!r.replayUrl) throw new LeetifyError("Leetify has no demo link for this match.");
      return { game_id: id, replay_url: r.replayUrl };
    },
  );

  tool(
    "get_head_to_head",
    "login",
    {
      title: "Get head-to-head",
      summary: "How often the configured player played with and against another player, and how many of those matches they won.",
      details: "Counts all matches Leetify has of both. win rates are calculated by this server (0-1 fractions).",
      inputSchema: { player: z.string().min(1).describe("The other player: Steam64 ID, profile URL or vanity name.") },
    },
    async ({ player }) => {
      const other = await steam64(player);
      if (other === (await steam64(undefined))) throw new LeetifyError("That is the configured player: pick someone else to compare with.");
      const q = await internal!.headToHead(other);
      const rate = (won: number, n: number) => (n ? Math.round((won / n) * 1000) / 1000 : null);
      return {
        other_steam64_id: other,
        together: { matches: q.matchesPlayedTogether, won: q.matchesWonTogether, win_rate: rate(q.matchesWonTogether, q.matchesPlayedTogether) },
        against: { matches: q.matchesPlayedAgainst, won: q.matchesWonAgainst, win_rate: rate(q.matchesWonAgainst, q.matchesPlayedAgainst) },
      };
    },
  );

  tool(
    "get_match_vs_average",
    "login",
    {
      title: "Get match vs. your average",
      summary: "One of the configured player's matches next to their usual level: the stats that stood out (value vs. their average, best in the match or team), achievements earned, and the match's Leetify Rating, aim and utility ratings, ADR and kills compared with the average of their last 30 matches.",
      details: `"standouts": value vs. average of the player, isMatchBest/isTeamBest; Leetify Ratings here are already ×100 (3.17 = +3.17). "achievements": type, value, and receivedByRarity (how many such awards exist per rarity tier). "this_match" vs "average_last_30": leetify_rating raw (×100 with a sign), aim_rating/utility_rating 0-100, opening_duel_attempts a 0-1 share; averages are calculated by this server over the listed matches. Only works for the configured player's own matches.`,
      inputSchema: { game_id: gameId },
    },
    async ({ game_id }) => {
      const id = game_id.trim();
      const m = await internal!.yourMatch(id);
      const games: Json[] = m.youVsYou?.games ?? [];
      const keys = [...new Set(games.flatMap((g) => Object.keys(g.stats ?? {})))];
      const avg: Record<string, number> = {};
      for (const k of keys) {
        const vals = games.map((g) => g.stats?.[k]).filter((v): v is number => typeof v === "number");
        if (vals.length) avg[k] = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10000) / 10000;
      }
      const self = games.find((g) => g.gameId === id);
      return {
        game_id: id,
        standouts: (m.identityStats ?? []).map((s: Json) => ({ stat: s.skillId, value: s.value, average: s.average, isMatchBest: s.isMatchBest, isTeamBest: s.isTeamBest })),
        achievements: (m.collectibleAchievements ?? []).map((a: Json) => ({ type: a.type, value: a.value, secondaryValue: a.secondaryValue, rounds: a.roundNumbers, isPersonalBestInSeason: a.isPersonalBestInSeason, receivedByRarity: a.receivedByRarity })),
        this_match: self ? { map_name: self.mapName, result: self.matchResult, score: self.score, rounds: self.leetifyRatingRounds, ...self.stats } : null,
        average_last_30: { matches: games.length, aim_rating_leetify: m.youVsYou?.aimRatingAverage, utility_rating_leetify: m.youVsYou?.utilityRatingAverage, ...avg },
      };
    },
  );

  tool(
    "get_sessions",
    "login",
    {
      title: "Get play sessions",
      summary: "The player's recent play sessions (matches played in one sitting): when, how long, results, the matches with score and rating, and per teammate the Leetify Rating of the session vs. their average, rank and rank change, and awards.",
      details: `duration is seconds. totalLeetifyRating/ctLeetifyRating/tLeetifyRating have "value" (this session) and "avg" (the player's usual), raw (×100 with a sign). ${INTERNAL_UNITS}`,
      inputSchema: { sessions: z.number().int().min(1).max(50).optional().describe("How many of the newest sessions (default 5).") },
    },
    async ({ sessions }) => {
      const list = (await internal!.sessions()).sessions ?? [];
      return list.slice(0, sessions ?? 5).map((x: Json) => ({
        startedAt: x.startedAt,
        duration: x.duration,
        dataSource: x.dataSource,
        matchResults: x.matchResults,
        matches: (x.games ?? []).map((g: Json) => {
          const { collectibleAchievements: _c, ...st } = g.playerStats?.[0] ?? {};
          return { game_id: g.id, finished_at: g.finishedAt, map_name: g.mapName, ...ownScore(g.score, st), ...st };
        }),
        players: (x.players ?? []).map((p: Json) => ({
          name: p.name, steam64Id: p.steam64Id, matchResults: p.matchResults, totalLeetifyRating: p.totalLeetifyRating,
          ctLeetifyRating: p.ctLeetifyRating, tLeetifyRating: p.tLeetifyRating, rank: p.rank, rankChange: p.rankChange, awards: p.awards,
        })),
        highlights: (x.highlights ?? []).map(noAvatar),
      }));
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
        return { game_id: g.id, finished_at: g.finishedAt, data_source: g.dataSource, map_name: g.mapName, ...ownScore(g.score, s), steam64Id, ...s };
      });
    },
  );
}

/** rankType of Leetify's match ranks. FACEIT matches carry the level without a rankType. */
const RANK_MODES: Record<string, "premier" | "competitive" | "wingman"> = { "11": "premier", "12": "competitive", "7": "wingman" };
/** CS2 skill groups 1-18 (Competitive and Wingman). */
const SKILL_GROUPS = ["Silver I", "Silver II", "Silver III", "Silver IV", "Silver Elite", "Silver Elite Master", "Gold Nova I", "Gold Nova II", "Gold Nova III", "Gold Nova Master", "Master Guardian I", "Master Guardian II", "Master Guardian Elite", "Distinguished Master Guardian", "Legendary Eagle", "Legendary Eagle Master", "Supreme Master First Class", "The Global Elite"];

// ── Shaping helpers ──────────────────────────────────────────────────────────

const pct = (won: unknown, lost: unknown) => (typeof won === "number" && typeof lost === "number" && won + lost > 0 ? (won / (won + lost)) * 100 : undefined);
const round3 = (v: number) => Math.round(v * 1000) / 1000;

/** Average of the newest `recent` matches against the rest (games come newest first); missing values are skipped. */
function splitTrend(games: Json[], value: (g: Json) => unknown, recent: number) {
  const avg = (gs: Json[]) => {
    const xs = gs.map(value).filter((x): x is number => typeof x === "number" && Number.isFinite(x));
    return xs.length ? { avg: round3(xs.reduce((a, b) => a + b, 0) / xs.length), matches: xs.length } : null;
  };
  const r = avg(games.slice(0, recent));
  const e = avg(games.slice(recent));
  return { recent: r?.avg ?? null, earlier: e?.avg ?? null, change: r && e ? round3(r.avg - e.avg) : null, matches_recent: r?.matches ?? 0, matches_earlier: e?.matches ?? 0 };
}

/** Weapon names in Leetify's focus-area skill IDs (sprayAccuracyAk47…) → weapon keys of the per-match weapon stats. */
const SKILL_WEAPONS: Record<string, string> = { ak47: "weapon_ak47", m4a4: "weapon_m4a1", m4a1s: "weapon_m4a1_silencer" };
const LOWER_IS_BETTER = new Set(["preaim", "utilityOnDeathAvg", "reactionTime", "timeToKill"]);

/** Trend of one weak skill of a focus area, on the area's map if it has one (ctInferno, flashesMirage…). */
function skillTrend(games: Json[], areaId: string, skill: string, recent: number) {
  const areaMap = /^(?:ct|t|flashes)([A-Z][a-z0-9]+)$/.exec(areaId)?.[1];
  const side = /^(ct|t)RoundWinRate([A-Z][a-z0-9]+)$/.exec(skill);
  const spray = /^sprayAccuracy(\w+)$/.exec(skill);
  const map = side?.[2] ?? areaMap;
  const pool = map ? games.filter((g) => g.mapName === `de_${map.toLowerCase()}`) : games;
  const value = side
    ? (g: Json) => (side[1] === "ct" ? pct(g.ctRoundsWon, g.ctRoundsLost) : pct(g.tRoundsWon, g.tRoundsLost))
    : spray
      ? (g: Json) => g.weaponStats?.[SKILL_WEAPONS[spray[1].toLowerCase()] ?? ""]?.sprayAccuracy
      : (g: Json) => g[skill];
  // Few matches on one map: compare the newer half with the older half instead.
  const n = map ? Math.max(1, Math.min(recent, Math.floor(pool.length / 2))) : recent;
  return { ...(map ? { map: `de_${map.toLowerCase()}` } : {}), higher_is_better: !LOWER_IS_BETTER.has(skill), ...splitTrend(pool, value, n) };
}

/** Rounds won per team (keyed by the team the players started on), from the players' rounds won. */
function teamScores(g: Json): Record<string, number> | number[] | undefined {
  const out: Record<string, number> = {};
  for (const p of g.playerStats ?? []) {
    const team = p.initialTeamNumber;
    const won = (p.ctRoundsWon ?? NaN) + (p.tRoundsWon ?? NaN);
    if ((team === 2 || team === 3) && Number.isFinite(won) && out[`team_${team}`] === undefined) out[`team_${team}`] = won;
  }
  return out.team_2 !== undefined && out.team_3 !== undefined ? { started_t: out.team_2, started_ct: out.team_3 } as Record<string, number> : g.teamScores;
}

/**
 * The final score from the player's side. Leetify's "score" pair is not ordered
 * by the player's team, so it comes from the player's rounds won and lost.
 */
function ownScore(score: number[] | undefined, st: Json): { team_score: number; enemy_score: number } | { score: number[] | undefined } {
  const n = (k: string) => (typeof st?.[k] === "number" ? st[k] : NaN);
  const won = n("ctRoundsWon") + n("tRoundsWon");
  const lost = n("ctRoundsLost") + n("tRoundsLost");
  return Number.isFinite(won) && Number.isFinite(lost) ? { team_score: won, enemy_score: lost } : { score };
}

/** Drops avatar and image URLs, which only cost tokens. */
/** Recap sections that aren't stats (and change from year to year): left out of get_annual_recap. */
const NOT_STATS = /chat|color|friend|achievement|highlight|getleetify|award|squad/i;
/** Fields of a recap that are lists of IDs, per-match timestamps or pictures. */
const NOT_STATS_FIELD = /gameids$|^gameid$|steam64idsubset|^steam64id$|avatar|^timestamps$/i;

/** A recap section without ID lists and pictures, with per-match rank lists ("values") summarized. */
function statsOnly(v: Json): Json {
  if (Array.isArray(v)) return v.map(statsOnly);
  if (!v || typeof v !== "object") return v;
  const out: Json = {};
  for (const [k, x] of Object.entries(v)) {
    if (NOT_STATS_FIELD.test(k)) continue;
    if (k === "values" && Array.isArray(x) && x.every((n) => typeof n === "number")) Object.assign(out, rankSeries(x as number[]));
    else out[k] = statsOnly(x as Json);
  }
  return out;
}

function noAvatar(o: Json) {
  if (!o || typeof o !== "object") return o;
  const { steamAvatarUrl: _a, avatarUrl: _b, ...rest } = o;
  return rest;
}

/** A per-match rank list in a recap, summarized: first, last, lowest and highest non-zero value. */
function rankSeries(values: number[] | undefined) {
  const xs = (values ?? []).filter((v) => v > 0);
  if (!xs.length) return { ranked_matches: 0 };
  return { ranked_matches: xs.length, first: xs[0], last: xs[xs.length - 1], lowest: Math.min(...xs), highest: Math.max(...xs) };
}

/** Quarterly rank progression ({source: {rankType: {map: {...Games}}}}), with the per-match lists summarized. */
function summarizeRankProgression(rp: Json) {
  const out: Json[] = [];
  for (const [dataSource, types] of Object.entries(rp ?? {}))
    for (const [rankType, maps] of Object.entries(types as Json))
      for (const [map, v] of Object.entries(maps as Json)) {
        const leaf = v as Json;
        const series = (games: Json[] = []) => rankSeries([...games].sort((a, b) => String(a.finishedAt).localeCompare(String(b.finishedAt))).map((g) => g.skillLevel));
        out.push({
          dataSource,
          rankType: rankType === "null" ? null : Number(rankType),
          map: map === "null" ? null : map,
          current_quarter: { ...series(leaf.currentQuarterGames), max: leaf.currentQuarterMaxSkillLevel, maxPercentile: leaf.currentQuarterMaxSkillLevelPercentile },
          previous_quarter: { max: leaf.previousQuarterMaxSkillLevel, maxPercentile: leaf.previousQuarterMaxSkillLevelPercentile },
        });
      }
  return out;
}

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
