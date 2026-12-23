/** Tools on Leetify's internal API (unofficial) and the breakdown tools, against local fakes. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LeetifyClient } from "../src/leetify.js";
import { InternalClient } from "../src/internal.js";
import { registerTools, type ToolContext } from "../src/tools.js";
import { startFakeApi, type FakeApi } from "./fake-api.js";
import { CLUB, startFakeInternal, TOKEN, type FakeInternal } from "./fake-internal.js";
import { ME, OTHER } from "./fixtures.js";
import { EloStore } from "../src/faceit.js";

const hasSqlite = await import("node:sqlite").then(() => true, () => false);

let api: FakeApi;
let internal: FakeInternal;
before(async () => {
  api = await startFakeApi();
  internal = await startFakeInternal();
});
after(async () => {
  await api.close();
  await internal.close();
});

async function connect(mode: "off" | "on" | "login", opts: Partial<ToolContext> = {}) {
  const server = new McpServer({ name: "test", version: "0" });
  registerTools(server, {
    client: new LeetifyClient({ apiKey: "test-key", baseUrl: api.url, timeoutMs: 5000, cacheTtlMs: 0 }),
    keySource: "server",
    defaultPlayer: ME,
    allowOtherPlayers: true,
    internal:
      mode === "off"
        ? undefined
        : new InternalClient({ baseUrl: internal.url, timeoutMs: 5000, cacheTtlMs: 0, sessionToken: mode === "login" ? TOKEN : undefined, calloutsUrl: `${internal.url}/callouts.json` }),
    ...opts,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

type Result = { content: { type: string; text: string }[]; isError?: boolean };
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as Result;
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
}
async function callError(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as Result;
  assert.equal(r.isError, true, `${name} should fail`);
  return r.content[0].text;
}

const NO_LOGIN = ["get_progress_reports", "get_progress_report", "get_annual_recap", "get_skill_breakdown", "get_match_details", "get_match_clutches", "get_match_opening_duels", "get_rating_trend", "get_highlights", "get_all_time_teammates", "get_premier_leaderboard", "get_player_overview", "get_crosshair", "get_recent_form", "get_seasons", "get_personal_bests", "get_round_recap", "get_round_frames", "get_map_callouts", "get_match_rating_breakdown", "get_match_duels"];
const LOGIN = [
  "get_filtered_stats", "get_round_situations", "get_map_overview", "get_club", "get_focus_areas", "search_players", "get_account_match_history",
  "get_spray_control", "get_period_comparison", "get_all_matches", "get_rank_progression", "get_premier_season_matches", "get_faceit_season_matches", "get_weapon_stats", "get_map_details", "get_position_stats", "get_pro_flashes", "get_flash_stats", "get_stat_details", "get_match_kill_timeline", "get_match_journal",
  "get_head_to_head", "get_match_vs_average", "get_achievements", "get_duel_trends", "get_gear", "get_match_replay", "get_sessions",
];

describe("turned off", () => {
  test("the tools are listed, marked as off, and explain how to turn them on", async () => {
    const c = await connect("off");
    const tools = (await c.listTools()).tools;
    for (const name of [...NO_LOGIN, ...LOGIN]) {
      const t = tools.find((x) => x.name === name);
      assert.ok(t, `${name} is listed`);
      assert.match(t.description ?? "", /Turned off on this server/);
    }
    assert.match(await callError(c, "get_skill_breakdown"), /LEETIFY_UNOFFICIAL=true.*Terms of Service/s);
    assert.match(await callError(c, "get_focus_areas"), /LEETIFY_SESSION_TOKEN/);
    assert.equal(internal.requests.length, 0);
  });

  test("validate_api_key reports both as off", async () => {
    const data = await call(await connect("off"), "validate_api_key");
    assert.match(data.unofficial_tools, /^off/);
    assert.match(data.login_tools, /^off/);
  });

  test("get_ranks stays on the public API", async () => {
    const data = await call(await connect("off"), "get_ranks");
    assert.equal(data.rank.wingman, 14);
    assert.equal(data.best_all_time, undefined);
  });
});

describe("unofficial, no login", () => {
  test("login tools stay off and no token is sent", async () => {
    const c = await connect("on");
    assert.match(await callError(c, "get_filtered_stats"), /LEETIFY_SESSION_TOKEN/);
    await call(c, "get_skill_breakdown");
    assert.ok(internal.requests.every((r) => !r.authorization));
  });

  test("get_skill_breakdown passes the summary through", async () => {
    const data = await call(await connect("on"), "get_skill_breakdown");
    assert.deepEqual(data.aim_skills, [{ avg: "9.15°", title: "Crosshair Placement", value: "12.34°", zScore: -1 }]);
    assert.equal(data.rating_details.utilityQuality, 23.3);
    assert.equal(data.faceit_nickname, "tester");
  });

  test("get_ranks adds the best ranks and takes FACEIT level and Elo together from the summary", async () => {
    const data = await call(await connect("on"), "get_ranks");
    assert.equal(data.rank.wingman, 14); // the number from the last match wins over a label
    assert.equal(data.rank.faceit_level, "FACEIT Level 4");
    assert.equal(data.rank.faceit_elo, 945);
    assert.equal(data.rank.competitive_latest, "Gold Nova 3");
    assert.deepEqual(data.best_all_time, { premier: 18817, faceit: "FACEIT Level 5", competitive: "Master Guardian 1", wingman: "Legendary Eagle" });
  });

  test("get_ratings adds utility quality and quantity", async () => {
    const data = await call(await connect("on"), "get_ratings");
    assert.equal(data.utility_details.utilityQuantity, 48.2);
  });

  test("get_rank_history adds the rank change from one batch request", async () => {
    const before = internal.requests.length;
    const data = await call(await connect("on"), "get_rank_history", { mode: "premier" });
    assert.equal(data.history[0].rank_change, 120);
    const batch = internal.requests.slice(before).filter((r) => r.path === "/api/games/list-by-ids");
    assert.equal(batch.length, 1);
    assert.deepEqual(JSON.parse(batch[0].body!), { gameIds: ["g3", "w2", "w1"], steam64Id: ME });
  });

  test("get_match_details: forecasts, parties, ranks, platforms", async () => {
    const data = await call(await connect("on"), "get_match_details", { game_id: "g1", include_rounds: true });
    assert.deepEqual(data.banned_players, [{ steam64Id: OTHER, steamNickname: "Other Player", banType: "vac" }]);
    assert.equal(data.steam_share_code, "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee");
    assert.equal(data.forecasts[0].winProbability, 40);
    assert.deepEqual(data.score, { started_t: 13, started_ct: 11 }); // not Leetify's teamScores order
    assert.equal(data.team_scores, undefined);
    assert.deepEqual(data.parties, [[{ steam64Id: ME, name: "Test Player" }, { steam64Id: "76561190000000003", name: "Other Player" }]]);
    const me = data.players.find((p: { steam64Id: string }) => p.steam64Id === ME);
    assert.deepEqual(me.rank, { rank: 13214, oldRank: 12860, rankType: 11, rankChanged: true });
    assert.equal(me.kast, 0.7);
    assert.equal(me.party, 0);
    assert.deepEqual(me.platform_stats, { esplay: { esplayElo: 1500 } });
    assert.deepEqual(data.players.map((p: { initialTeamNumber: number }) => p.initialTeamNumber), [2, 2, 3]);
    assert.equal(data.rounds.length, 1);
  });

  test("get_match_details with full=true is the raw object", async () => {
    const data = await call(await connect("on"), "get_match_details", { game_id: "g1", full: true });
    assert.equal(data.playerStats.length, 3);
  });

  test("get_match_clutches: names, sorted by round, filtered by player", async () => {
    const c = await connect("on");
    const all = await call(c, "get_match_clutches", { game_id: "g1" });
    assert.deepEqual(all.map((x: { roundNumber: number }) => x.roundNumber), [3, 5]);
    assert.equal(all[0].name, "Test Player");
    const mine = await call(c, "get_match_clutches", { game_id: "g1", player: ME });
    assert.equal(mine.length, 1);
  });

  test("get_match_opening_duels: sorted by round, filtered by player", async () => {
    const c = await connect("on");
    const all = await call(c, "get_match_opening_duels", { game_id: "g1" });
    assert.deepEqual(all.duels.map((d: { round: number }) => d.round), [1, 2]);
    assert.equal(all.players.length, 2);
    assert.equal(all.players[0].killedMostBy, "M4A1-S");
    assert.equal(all.players[0].mostKilled, null);
    const one = await call(c, "get_match_opening_duels", { game_id: "g1", player: "76561190000000003" });
    assert.equal(one.duels.length, 1);
    assert.equal(one.players.length, 0);
  });

  test("get_round_recap: round list, paths as callouts, kills, damage, grenades with thrower, bomb", async () => {
    const c = await connect("on");
    const list = await call(c, "get_round_recap", { game_id: "g1" });
    assert.deepEqual(list.rounds, [
      { round: 1, winner: "T", reason: "bomb exploded", score_after: { T: 1, CT: 0 }, duration_s: 18 },
      { round: 2, winner: "CT", reason: "Ts eliminated", score_after: { CT: 1, T: 1 }, duration_s: 18 },
    ]);
    const r = await call(c, "get_round_recap", { game_id: "g1", round: 1 });
    assert.match(r.callouts, /^CS2 place names; the radar position was worked out/);
    const me = r.players.find((p: { steam64Id: string }) => p.steam64Id === ME);
    assert.deepEqual(me.path, [
      { from_s: 0, to_s: 2, place: "T Spawn", watching: [{ toward: "Ramp", s: 3 }] },
      { from_s: 3, to_s: 8, place: "Ramp", watching: [{ toward: "T Spawn", s: 5 }] },
    ]);
    assert.deepEqual([me.side, me.money_after_buy, me.weapons, me.bomb, me.kills, me.survived, me.shots], ["T", 50, ["glock"], true, 1, true, 3]);
    assert.deepEqual([me.damage_dealt, me.damage_taken], [100, 0]);
    const other = r.players.find((p: { steam64Id: string }) => p.steam64Id === OTHER);
    assert.deepEqual([other.side, other.defuse_kit, other.kills, other.survived, other.shots, other.damage_taken], ["CT", true, 0, false, 0, 100]);
    assert.deepEqual(r.events, [
      { t: -2, event: "spawned with the bomb", by: "Test Player", place: "T Spawn" },
      { t: 1, event: "bomb dropped", by: "Test Player", place: "T Spawn", came_to_rest_at: "T Spawn" },
      { t: 1.9, event: "smoke", side: "T", thrower: "Test Player", thrown_from: "T Spawn", aimed_toward: ["T Spawn", "Ramp"], landed_at: "Ramp", lasted_s: 18 },
      { t: 2.1, event: "shooting", by: "Test Player", side: "T", weapon: "glock", shots: 1, place: "T Spawn", toward: ["T Spawn", "Ramp"] },
      { t: 2.4, event: "damage", victim: "Other Player", victim_side: "CT", victim_place: "Ramp", by: "Test Player", by_place: "T Spawn", weapon: "glock", damage: 27, health_after: 73 },
      { t: 3, event: "bomb picked up", by: "Test Player", place: "T Spawn" },
      { t: 3.9, event: "shooting", by: "Test Player", side: "T", weapon: "ak47", shots: 2, until_s: 4.3, place: "Ramp", toward: ["Ramp", "T Spawn"], kills: 1 },
      { t: 4.3, event: "kill", attacker: "Test Player", attacker_side: "T", attacker_place: "Ramp", victim: "Other Player", victim_side: "CT", victim_place: "Ramp", weapon: "ak47", headshot: true, through_smoke: true },
      { t: 7.4, event: "bomb planted", by: "Test Player", place: "Ramp", started_planting_s: 4.3 },
      { t: 17.8, event: "bomb exploded" },
    ]);
    assert.match(r.how_to_read, /Trade: killing the enemy who killed a teammate within 5 s/);
    const mine = await call(c, "get_round_recap", { game_id: "g1", round: 1, player: OTHER });
    assert.equal(mine.players.length, 1);
    assert.deepEqual(mine.events.map((e: { event: string }) => e.event), ["damage", "kill", "bomb planted", "bomb exploded"]);
    assert.match(await callError(c, "get_round_recap", { game_id: "g1", round: 5 }), /rounds 1 to 2/);
    assert.match(await callError(c, "get_round_recap", { game_id: "nope" }), /no 2D replay/);
  });

  test("get_round_frames: raw layers in world coordinates, sampled, filtered", async () => {
    const c = await connect("on");
    const all = await call(c, "get_round_frames", { game_id: "g1", round: 1, per_second: 32 });
    assert.match(all.coordinates, /^CS2 world units/);
    assert.equal(all.player_columns[0], "t");
    const me = all.players.find((p: { steam64_id: string }) => p.steam64_id === ME);
    assert.equal(me.side, "T");
    const row = Object.fromEntries(all.player_columns.map((k: string, i: number) => [k, me.frames[0][i]]));
    assert.equal(typeof row.x, "number");
    assert.equal(row.place, undefined);
    assert.ok(all.deaths.length >= 1 && all.deaths[0].weapon === "ak47" && typeof all.deaths[0].x === "number");
    assert.ok(all.shots.length >= 3);
    assert.ok(all.smokes.length === 1 && all.smokes[0].until > all.smokes[0].t);
    // Hints: the shots are Test Player's (as in the recap), the smoke is theirs too.
    const by = all.shot_columns.indexOf("likely_shooter");
    assert.ok(all.shots.filter((x: unknown[]) => x[by] === "Test Player").length >= 3);
    assert.equal(all.smokes[0].likely_thrower, "Test Player");
    assert.equal(all.grenades[0].likely_thrower, "Test Player");
    assert.equal(all.map, undefined);
    // A smoke's world position lies in the callout get_map_callouts names for it (Ramp, as the recap says).
    const map = await call(c, "get_map_callouts", { map: "nuke" });
    assert.equal(map.map, "de_nuke");
    const inside = (a: { polygon: [number, number][]; z_min: number; z_max: number }, x: number, y: number) => {
      let n = 0;
      for (let i = 0, j = a.polygon.length - 1; i < a.polygon.length; j = i++) {
        const [xi, yi] = a.polygon[i];
        const [xj, yj] = a.polygon[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) n++;
      }
      return n % 2 === 1;
    };
    assert.ok(map.callouts.some((a: { name: string; polygon: [number, number][]; z_min: number; z_max: number }) => a.name === "Ramp" && inside(a, all.smokes[0].x, all.smokes[0].y)));
    await assert.rejects(call(c, "get_map_callouts", { map: "de_nowhere" }), /No callouts for "de_nowhere"/);
    const slow = await call(c, "get_round_frames", { game_id: "g1", round: 1, per_second: 0.1 });
    const slowMe = slow.players.find((p: { steam64_id: string }) => p.steam64_id === ME);
    assert.ok(slowMe.frames.length < me.frames.length);
    const some = await call(c, "get_round_frames", { game_id: "g1", round: 1, include: ["deaths"], from_s: 100 });
    assert.deepEqual(some.deaths, []);
    assert.equal(some.players, undefined);
    await assert.rejects(call(c, "get_round_frames", { game_id: "g1", round: 9 }), /rounds 1 to 2/);
  });

  test("get_round_recap without callout data still lists events", async () => {
    const c = await connect("on", { internal: new InternalClient({ baseUrl: internal.url, timeoutMs: 5000, cacheTtlMs: 0, calloutsUrl: "" }) });
    const r = await call(c, "get_round_recap", { game_id: "g1", round: 1 });
    assert.match(r.callouts, /not available/);
    assert.equal(r.players[0].path, undefined);
    const kill = r.events.find((e: { event: string }) => e.event === "kill");
    assert.equal(kill.attacker_place, null);
    assert.equal(r.events.find((e: { event: string }) => e.event === "shooting").toward, undefined);
  });

  test("get_match_rating_breakdown and get_match_duels", async () => {
    const c = await connect("on");
    const b = await call(c, "get_match_rating_breakdown", { game_id: "g1" });
    assert.deepEqual(b.totals_by_category, { "Mid-round K/D": 0.25, "Opening Duels": -0.05 });
    assert.deepEqual(b.rounds[0], { round: 1, side: "T", result: "win", value: 0.3, categories: { "Mid-round K/D": 0.25, "Opening Duels": 0.05 } });
    const d = await call(c, "get_match_duels", { game_id: "g1" });
    assert.deepEqual(d.opponents.map((o: { steam64Id: string }) => o.steam64Id), ["76561190000000003", OTHER]);
    assert.equal(d.opponents[1].name, "Other Player");
  });

  test("get_player_overview: platforms, ranks without empty ones, party sizes, operation", async () => {
    const o = await call(await connect("on"), "get_player_overview");
    assert.equal(o.name, "Test Player");
    assert.equal(o.leetify_pro, true);
    assert.deepEqual(o.faceit.elo, 945);
    assert.equal(o.matchmaking.steam_account_level, 50);
    assert.deepEqual(o.ranks.map((r: { data_source: string; map_name: string | null }) => `${r.data_source} ${r.map_name}`).sort(), ["faceit null", "matchmaking null", "matchmaking_competitive de_mirage"]);
    assert.deepEqual(o.party_sizes, { one: 3, two: 10, five: 7 });
    assert.deepEqual(o.operation, { name: "unearthed", coin: "bronze", xp: 1500, position_friends: 7, position_world: 217 });
  });

  test("get_crosshair: by Leetify user ID, with share codes", async () => {
    const x = await call(await connect("on"), "get_crosshair");
    assert.equal(x.current.share_code, "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee");
    assert.equal(x.current.green, 255);
    assert.equal(x.current.shareCode, undefined);
    assert.deepEqual(x.previous, [{ share_code: "CSGO-zzzzz", style: "Classic", last_used_at: "2025-06-01T20:00:00.000Z" }]);
  });

  test("get_recent_form: named units, data sources, maps", async () => {
    const c = await connect("on");
    const f = await call(c, "get_recent_form");
    assert.equal(f.matches, 30);
    assert.equal(f.win_rate_pct, 46.7);
    assert.equal(f.kast_pct, 68.8);
    assert.equal(f.aim_rating, 43.3);
    assert.equal(f.reaction_time_ms, 604);
    assert.equal(f.crosshair_placement_deg, 9.6);
    assert.equal(f.best_stats[0].percentile, 0.94);
    assert.equal(f.maps.maps[0].win_rate_pct, 53.3);
    assert.deepEqual(f.available_data_sources, { "5v5": 30, faceit: 12 });
    assert.match(await callError(c, "get_recent_form", { data_source: "faceit" }), /logged-in users/);
    assert.equal((await call(await connect("login"), "get_recent_form", { data_source: "FACEIT" })).matches, 12);
  });

  test("get_seasons: seasons without empty ranks, recent ranks", async () => {
    const s = await call(await connect("on"), "get_seasons");
    assert.equal(s.seasons[0].season, 5);
    assert.deepEqual(s.seasons[0].ranks, [{ data_source: "matchmaking", map_name: null, min: 4316, max: 14999 }]);
    assert.equal(s.interval, "weekly");
    assert.deepEqual(s.recent, [{ period: "2026-W01", max_rank_matchmaking: 11380, matches_matchmaking: 3 }, { period: "2026-W02" }]);
  });

  test("get_seasons: range allTime asks Leetify for the whole history by month", async () => {
    const s = await call(await connect("on"), "get_seasons", { range: "allTime" });
    assert.equal(s.range, "allTime");
    assert.equal(s.interval, "monthly");
    assert.deepEqual(s.recent, [{ period: "2024-02" }, { period: "2024-03", max_rank_faceit: 5, matches_faceit: 4 }]);
  });

  test("get_personal_bests: any player, no login", async () => {
    const b = await call(await connect("on"), "get_personal_bests");
    assert.deepEqual(b.personal_bests[0], { stat: "adr", value: "150.2", map_name: "de_nuke", result: "win", score: [13, 7], game_id: "g1", finished_at: "2026-01-01T20:00:00.000Z" });
  });

  test("get_rating_trend", async () => {
    const data = await call(await connect("on"), "get_rating_trend", { matches: 2 });
    assert.equal(data.per_match.length, 2);
    assert.equal(data.computed.avg_hltv_rating, 1.05);
    assert.match(data.computed.note, /Computed by this server/);
  });

  test("get_highlights and get_all_time_teammates", async () => {
    const c = await connect("on");
    assert.equal((await call(c, "get_highlights")).highlights[0].description, "ACE on Mirage");
    const t = await call(c, "get_all_time_teammates", { limit: 2 });
    assert.equal(t.teammates_total, 3);
    assert.deepEqual(t.teammates.map((x: { matchesPlayedTogether: number }) => x.matchesPlayedTogether), [50, 20]);
  });

  test("get_premier_leaderboard", async () => {
    const c = await connect("on");
    const before = internal.requests.length;
    assert.equal((await call(c, "get_premier_leaderboard", { region: "3", page: 2 })).rows[0].name, "Top");
    assert.equal(internal.requests[before].path, "/api/valve/calculated-premier-leaderboard?season=3&page=2&region=3&isCeleb=false");
    assert.equal((await call(c, "get_premier_leaderboard", { source: "leetify" })).rows[0].name, "Top Leetify");
  });

  test("progress reports: list newest first, quarterly report summarized", async () => {
    const c = await connect("on");
    const list = await call(c, "get_progress_reports");
    assert.deepEqual(list.reports, [{ year: 2026, quarter: "q1" }, { year: 2025, quarter: "annual" }, { year: 2025, quarter: "q4" }]);
    const r = await call(c, "get_progress_report", { year: 2026, quarter: "q1" });
    assert.deepEqual(r.activity.current_quarter, { matches: 3, win: 2, loss: 1, tie: 0 });
    assert.deepEqual(r.rank_progression[0].current_quarter, { ranked_matches: 2, first: 11000, last: 12000, lowest: 11000, highest: 12000, max: 12000 });
    assert.equal(r.meta.steamAvatarUrl, undefined);
    assert.equal(r.friends[0].steamAvatarUrl, undefined);
    assert.match(await callError(c, "get_progress_report", { year: 2024, quarter: "q1" }), /hasn't made it public/);
  });

  test("annual recap: newest by default, only the stats sections", async () => {
    const r = await call(await connect("on"), "get_annual_recap");
    assert.equal(r.year, 2025);
    assert.deepEqual(r.bestsBestRanks.ranks[0], { dataSource: "matchmaking", maxRank: 16000, ranked_matches: 3, first: 9000, last: 12000, lowest: 9000, highest: 16000 });
    assert.deepEqual(r.activityImpact, { adr: 80.5, totalKills: 9000 });
    assert.deepEqual(r.activityEncounteredPlayers, { uniquePlayers: 500 });
    assert.deepEqual(r.players, { uniquePlayers: 500 });
    assert.deepEqual(r.meta, { name: "Test Player", matchesPlayed: 500 });
    for (const gone of ["activityChat", "activityFavoriteColor", "bestsAchievements", "bestsHighlights", "friends"]) assert.equal(r[gone], undefined, gone);
  });

  test("a Leetify error comes back as a tool error", async () => {
    assert.match(await callError(await connect("on"), "get_match_details", { game_id: "nope" }), /Not found on Leetify/);
  });
});

describe("unofficial, with login", () => {
  test("never on a shared instance without a fixed player", async () => {
    const before = internal.requests.length;
    const c = await connect("login", { defaultPlayer: undefined });
    const t = (await c.listTools()).tools.find((x) => x.name === "get_focus_areas")!;
    assert.match(t.description ?? "", /Turned off.*personal instance/);
    assert.match(await callError(c, "get_focus_areas"), /only available on a personal instance/);
    assert.equal(internal.requests.length, before);
  });

  test("only when the token belongs to the configured player", async () => {
    const c = await connect("login", { defaultPlayer: OTHER });
    assert.match(await callError(c, "get_focus_areas"), /different Leetify account/);
  });

  test("get_spray_control: ideal vs actual path, deviation per bullet and phase", async () => {
    const data = await call(await connect("login"), "get_spray_control", { weapon: "ak47" });
    assert.equal(data.weapons.length, 1);
    const ak = data.weapons[0];
    assert.equal(ak.weapon, "AK-47");
    assert.deepEqual(ak.path.map((b: { deviation: number }) => b.deviation), [0, 1, 1]);
    assert.equal(ak.computed.avg_deviation, 0.6667);
    assert.equal(ak.computed.relative_deviation, 0.2857);
    assert.deepEqual(ak.computed.worst_bullet, { bullet: 2, deviation: 1 });
    assert.deepEqual(data.weapons_without_data, ["AUG"]);
    assert.match(await callError(await connect("login"), "get_spray_control", { weapon: "awp" }), /Spray data now: AK-47, M4A4, AUG \(Scoped\)\. Leetify charts sprays for: AK-47, M4A4, AUG, AUG \(Scoped\)/);
    const scoped = await call(await connect("login"), "get_spray_control", { weapon: "AUG Scoped" });
    assert.deepEqual(scoped.weapons.map((w: { weapon: string }) => w.weapon), ["AUG (Scoped)"]);
  });

  test("get_period_comparison: averages per period, change, custom dates", async () => {
    const c = await connect("login");
    const before = internal.requests.length;
    const data = await call(c, "get_period_comparison", { current_from: "2026-01-01", data_sources: ["faceit"] });
    assert.equal(data.current.averages.aimRating, 55);
    assert.equal(data.change.aimRating, 15);
    assert.equal(data.change.reactionTime, -150);
    const sent = JSON.parse(new URL(internal.requests[internal.requests.length - 1].path, "http://x").searchParams.get("filters")!);
    assert.equal(sent.isPeriodSetManually, true);
    assert.equal(sent.currentPeriod.start, "2026-01-01T00:00:00.000Z");
    assert.deepEqual(sent.dataSources, ["faceit"]);
    assert.ok(internal.requests.length > before);
  });

  test("get_all_matches: the whole history, every mode, newest first, paged and filtered", async () => {
    // 400 matches, one every 4 hours from 2025-06-01: Leetify's match list sends 130 per answer.
    const t0 = Date.parse("2025-06-01T12:00:00.000Z");
    internal.history = Array.from({ length: 400 }, (_, i) => ({
      id: `h${i}`,
      finishedAt: new Date(t0 + i * 4 * 60 * 60_000).toISOString(),
      mapName: i % 2 ? "de_mirage" : "de_nuke",
      dataSource: i % 4 === 0 ? "faceit" : i % 10 === 1 ? "matchmaking_wingman" : "matchmaking",
      won: 13,
      lost: i % 3 === 0 ? 13 : 7,
    }));
    try {
      const c = await connect("login");
      const pages = () => internal.requests.filter((r) => r.path.startsWith("/api/v2/games/history?")).length;
      const before = pages();
      const all = await call(c, "get_all_matches"); // no arguments: everything
      assert.equal(pages() - before, 5, "pages backwards until nothing new comes");
      assert.equal(all.total, 400);
      assert.equal(all.matches.length, 400);
      assert.equal(all.matches[0].game_id, "h399");
      assert.equal(all.matches[399].game_id, "h0");
      assert.equal(all.from, "2025-06-01T12:00:00.000Z");
      assert.deepEqual(all.by_data_source, { faceit: 100, matchmaking: 260, matchmaking_wingman: 40 });
      assert.equal(all.matches[399].team_score, 13);
      assert.equal(all.matches[399].matchResult, "tie");
      assert.equal(all.matches[0].totalKills, 20);
      assert.equal(all.matches[0].dataSourceRanks.rankValueChange, 50);
      assert.equal(all.matches[0].steam64Id, undefined);
      assert.equal(all.matches[0].collectibleAchievements, undefined);
      assert.deepEqual(all.unavailable, [{ game_id: "u1", finished_at: "2025-08-19T21:42:50.000Z", data_source: "faceit", status: "error", faceit_match_id: "1-abc" }]);

      // Finished matches are kept: a second call asks Leetify for one page only.
      const again = pages();
      assert.equal((await call(c, "get_all_matches")).total, 400);
      assert.equal(pages() - again, 1);

      const page = await call(c, "get_all_matches", { offset: 10, limit: 5 });
      assert.deepEqual(page.matches.map((m: { game_id: string }) => m.game_id), ["h389", "h388", "h387", "h386", "h385"]);

      const faceit = await call(c, "get_all_matches", { data_sources: ["faceit"], map: "nuke" });
      assert.equal(faceit.total, 100);
      assert.ok(faceit.matches.every((m: { data_source: string; map_name: string }) => m.data_source === "faceit" && m.map_name === "de_nuke"));

      const june = await call(c, "get_all_matches", { from: "2025-06-01", to: "2025-06-10" });
      assert.equal(june.total, 6 * 9 + 3); // 1 June 12:00 to 10 June 23:59, every 4 hours

      // Table: column names once, values per match; the json default stays as it was.
      const table = await call(c, "get_all_matches", { format: "table", limit: 2 });
      assert.deepEqual(table.matches.columns.slice(0, 3), ["finished_at", "data_source", "map_name"]);
      assert.equal(table.matches.rows.length, 2);
      assert.equal(table.matches.rows[0][table.matches.columns.indexOf("rank_change")], 50);
      const picked = await call(c, "get_all_matches", { format: "table", fields: ["game_id", "totalKills"], limit: 1 });
      assert.deepEqual(picked.matches, { columns: ["game_id", "totalKills"], rows: [["h399", 20]] });
      assert.match(await callError(c, "get_all_matches", { format: "table", fields: ["kills"] }), /Unknown field: kills\. Fields: .*totalKills/);

      // Rank after every ranked match, per mode, with names.
      const ranks = await call(c, "get_rank_progression");
      assert.equal(ranks.total, 400);
      assert.deepEqual(ranks.by_mode, { premier: 260, wingman: 40, faceit: 100 });
      assert.deepEqual(ranks.matches[0], { finished_at: all.matches[0].finished_at, mode: "premier", data_source: "matchmaking", map_name: "de_mirage", rank: 13000, rank_name: null, rank_change: 50, matchResult: "tie", game_id: "h399" }); // 399 % 3 === 0: a tie
      const wingman = ranks.matches.find((m: { mode: string }) => m.mode === "wingman");
      assert.equal(wingman.rank_name, "Master Guardian Elite");
      assert.equal(ranks.matches.find((m: { mode: string }) => m.mode === "faceit").rank_name, "FACEIT Level 4");
      const faceitOnly = await call(c, "get_rank_progression", { modes: ["faceit"], format: "table", limit: 3 });
      assert.equal(faceitOnly.total, 100);
      assert.deepEqual(faceitOnly.matches.columns, ["finished_at", "mode", "map_name", "rank", "rank_name", "rank_change", "matchResult", "game_id"]);
      const withId = await call(c, "get_rank_progression", { format: "table", fields: ["game_id", "rank"], limit: 1 });
      assert.deepEqual(withId.matches, { columns: ["game_id", "rank"], rows: [["h399", 13000]] });
      assert.equal(faceitOnly.matches.rows.length, 3);

      // The current Premier season, one short line per match: small, without arguments.
      const season = await call(c, "get_premier_season_matches");
      assert.deepEqual([season.season, season.from, season.total], [5, "2025-07-15T00:00:00.000Z", 91]);
      assert.deepEqual(season.matches[0], { finished_at: all.matches[0].finished_at, map_name: "de_mirage", rank: 13000, rank_change: 50, result: "tie", kills: 20, deaths: 15, leetify_rating: null, game_id: "h399" });
      const s4 = await call(c, "get_premier_season_matches", { season: 4 });
      assert.deepEqual([s4.to, s4.total], ["2025-07-14T23:59:59.999Z", 169]);
      assert.match(await callError(c, "get_premier_season_matches", { season: 9 }), /No season 9\. Seasons: 4, 5\./);
    } finally {
      internal.history = undefined;
    }
  });

  test("get_faceit_season_matches: stored season starts, level resets, or about a season", { skip: !hasSqlite && "node:sqlite needs Node.js 22.13 or newer" }, async () => {
    // FACEIT matches every 2 days, newest about now: level 4, one missing value (null), then a reset (0) 10 days ago and a new level.
    const now = Date.now();
    const day = 24 * 60 * 60_000;
    const at = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
    const ranks: (number | null)[] = [4, 4, 4, null, 4, 4, 0, 0, 0, 5, 5]; // 20 days ago … now
    internal.history = ranks.map((rank, i) => ({ id: `f${i}`, finishedAt: at(20 - 2 * i), mapName: "de_dust2", dataSource: "faceit", won: 13, lost: 9, rank }));
    const store = await EloStore.open(":memory:");
    try {
      // Nothing stored: the reset 8 days ago (f6, the first 0 after a level) starts the season; the lone null is no reset.
      const c = await connect("login", { faceit: store });
      const detected = await call(c, "get_faceit_season_matches");
      assert.deepEqual([detected.season_source, detected.from, detected.faceit_season, detected.hint], ["detected_reset", at(8), null, undefined]);
      assert.deepEqual(detected.matches.map((m: { game_id: string }) => m.game_id), ["f10", "f9", "f8", "f7", "f6"]);
      assert.deepEqual(detected.matches[0], { finished_at: at(0), map_name: "de_dust2", rank: 5, rank_change: null, result: "win", kills: 20, deaths: 15, leetify_rating: null, game_id: "f10" });
      assert.equal(detected.matches.at(-1).rank, null);

      // Stored starts: an older stored season loses to the newer reset, which is then the next season.
      const stored = await call(c, "import_faceit_elo", { season_dates: [{ season: 9, start: at(130).slice(0, 10) }, { season: 8, start: at(250).slice(0, 10) }] });
      assert.deepEqual(stored.season_dates.map((d: { number: number }) => d.number), [8, 9]);
      assert.match(await callError(c, "import_faceit_elo", { season_dates: [{ season: 11, start: "soon" }] }), /"soon" is not a date/);
      const next = await call(c, "get_faceit_season_matches");
      assert.deepEqual([next.season_source, next.from, next.faceit_season], ["detected_reset", at(8), 10]);

      // A stored start newer than the reset wins.
      await call(c, "import_faceit_elo", { season_dates: [{ season: 10, start: at(3) }] });
      const fresh = await call(c, "get_faceit_season_matches");
      assert.deepEqual([fresh.season_source, fresh.from, fresh.faceit_season, fresh.hint, fresh.total], ["stored", at(3), 10, undefined, 2]);
    } finally {
      store.close();
    }

    // Neither a stored start nor a reset: about a season (120 days), with a hint; a stored season long over gets a hint too.
    internal.history = [{ id: "g0", finishedAt: at(200), mapName: "de_dust2", dataSource: "faceit", won: 13, lost: 9 }, { id: "g1", finishedAt: at(30), mapName: "de_dust2", dataSource: "faceit", won: 13, lost: 9 }];
    const empty = await EloStore.open(":memory:");
    try {
      const c = await connect("login", { faceit: empty });
      const approx = await call(c, "get_faceit_season_matches");
      assert.deepEqual([approx.season_source, approx.from.slice(0, 13), approx.total], ["approx", at(120).slice(0, 13), 1]);
      assert.match(approx.hint, /No FACEIT season start is known/);
      await call(c, "import_faceit_elo", { season_dates: [{ season: 1, start: at(400) }, { season: 2, start: at(300) }] });
      const old = await call(c, "get_faceit_season_matches");
      assert.deepEqual([old.season_source, old.faceit_season, old.total], ["stored", 2, 2]);
      assert.match(old.hint, /started 300 days ago, longer than a FACEIT season usually lasts/);
    } finally {
      empty.close();
      internal.history = undefined;
    }
  });

  test("get_weapon_stats: per weapon, ratios from totals", async () => {
    const data = await call(await connect("login"), "get_weapon_stats");
    const ak = data.weapons[0];
    assert.equal(ak.weapon, "weapon_ak47");
    assert.deepEqual([ak.matches, ak.shotsFired, ak.accuracy, ak.accuracyHead, ak.counterStrafingShotsGoodRatio], [3, 450, 0.2, 0.1667, 0.5]);
    assert.equal(data.weapons[1].weapon, "weapon_famas");
  });

  test("get_map_details and get_flash_stats", async () => {
    const c = await connect("login");
    const m = await call(c, "get_map_details", { map: "nuke" });
    assert.equal(m.bombsites.combined.take, 0.7);
    assert.deepEqual(m.computed.kills, { total: 2, as_t: 1, as_ct: 1, avg_distance_to_enemy: 200 });
    assert.equal(m.overview.mapName, "de_nuke");
    const f = await call(c, "get_flash_stats", { map: "de_nuke" });
    assert.deepEqual(f.thrown, { flashbangs: 3, blinded_enemies: 3, blinded_teammates: 1, flashes_that_hit_an_enemy: 2, flashes_that_hit_nobody: 0, avg_blind_duration_when_hit: 2.5, flash_assists: 1, after_plant: 1 });
    assert.deepEqual(f.got_blinded, { total: 2, by_enemies: 1, by_teammates: 1 });
    assert.equal(f.matches, 2);
  });

  test("get_position_stats: kills and deaths per callout and side", async () => {
    const p = await call(await connect("login"), "get_position_stats", { map: "nuke", economy: "full_buy" });
    assert.equal(p.callouts, "CS2 place names");
    assert.deepEqual(p.filters, { economy: "full_buy" });
    assert.deepEqual(p.t, { kills: 1, deaths: 0, spots: [{ callout: "Bombsite A", kills: 1, deaths: 0, kd: null, avg_distance: 100 }], enemies_killed_at: [{ callout: "Lobby", n: 1 }], killed_from: [] });
    // a position just outside every volume gets the nearest one; far away is "unknown"
    assert.deepEqual(p.ct.spots, [{ callout: "Bombsite A", kills: 1, deaths: 1, kd: 1, avg_distance: 400 }]);
    assert.deepEqual(p.ct.enemies_killed_at, [{ callout: "Outside", n: 1 }]);
    assert.deepEqual(p.ct.killed_from, [{ callout: "unknown", n: 1 }]);
    const off = await call(await connect("login", { internal: new InternalClient({ baseUrl: internal.url, timeoutMs: 5000, cacheTtlMs: 0, sessionToken: TOKEN }) }), "get_position_stats", { map: "nuke" });
    assert.match(off.callouts, /not available/);
    assert.equal(off.t.spots[0].callout, "unknown");
  });

  test("get_pro_flashes: best landing spots first, named, with the best throw as lineup", async () => {
    const p = await call(await connect("login"), "get_pro_flashes", { map: "nuke", side: "t" });
    assert.equal(p.ct, undefined);
    assert.equal(p.t.pro_average.blind_time, 3.33);
    const [top, second] = p.t.landing_spots;
    assert.equal(top.score, 5);
    assert.equal(top.lands, "Outside");
    assert.equal(second.lands, "Bombsite A");
    assert.deepEqual(top.thrown_from[0], { place: "Bombsite A", flashes: 2, lineup: { from: "Bombsite A", position: { x: 5, y: 0, z: 0 }, pitch: -10.12, yaw: 45.68, result: { enemies_blinded: 2, teammates_blinded: 0, blind_time: 4 } } });
    assert.equal(top.thrown_from[1].place, "Lobby");
    assert.equal(top.pros, 3);
  });

  test("get_stat_details: per weapon, most shots first, without the per-match data", async () => {
    const d = await call(await connect("login"), "get_stat_details", { stat: "spray_accuracy" });
    assert.equal(d.matches, 60);
    assert.deepEqual(d.weapons[0], { weapon: "AK-47", highlighted: true, current: 0.4123, previous: 0.4, change: 0.0123, shots: { current: 500, previous: 400 } });
    assert.equal(d.weapons[1].change, -0.05);
    assert.equal(JSON.stringify(d).includes("secret"), false);
  });

  test("get_match_kill_timeline: kills per round from the running totals", async () => {
    const d = await call(await connect("login"), "get_match_kill_timeline", { game_id: "g1" });
    assert.deepEqual(d.players[0], { name: "Test Player", steam64Id: ME, kills: 5, kills_per_round: [1, 2, 2], multi_kill_rounds: [{ round: 2, kills: 2 }, { round: 3, kills: 2 }] });
    const only = await call(await connect("login"), "get_match_kill_timeline", { game_id: "g1", player: OTHER });
    assert.deepEqual(only.players.map((p: { name: string }) => p.name), ["Other Player"]);
  });

  test("get_match_journal: answers, open prompts, streak; archived prompts left out", async () => {
    const d = await call(await connect("login"), "get_match_journal", { game_id: "g1" });
    assert.deepEqual(d, { game_id: "g1", answered: [{ prompt: "I warmed up before the match", answer: true }], open: ["I queued solo"], streak: { in_streak: true, length: 3 } });
  });

  test("get_sessions", async () => {
    const c = await connect("login");
    const ss = await call(c, "get_sessions", { sessions: 1 });
    assert.equal(ss.length, 1);
    assert.equal(ss[0].matches[0].hltvRating, 1.2);
    assert.deepEqual([ss[0].matches[0].team_score, ss[0].matches[0].enemy_score], [13, 6]);
    assert.equal(ss[0].matches[0].collectibleAchievements, undefined);
    assert.deepEqual(ss[0].players[0].totalLeetifyRating, { value: 0.04, avg: 0.01 });
    assert.equal(ss[0].players[0].steamAvatarUrl, undefined);
  });

  test("get_head_to_head and get_match_vs_average", async () => {
    const c = await connect("login");
    const h2h = await call(c, "get_head_to_head", { player: OTHER });
    assert.deepEqual(h2h.together, { matches: 10, won: 6, win_rate: 0.6 });
    assert.deepEqual(h2h.against, { matches: 4, won: 1, win_rate: 0.25 });
    assert.equal(h2h.gameIds, undefined);
    assert.match(await callError(c, "get_head_to_head", { player: ME }), /configured player/);
    assert.deepEqual((await call(c, "get_gear")).current, [{ item: "AK-47 | Redline" }]);
    assert.match(await callError(c, "get_gear", { player: OTHER }), /private/);
    assert.equal((await call(c, "get_match_replay", { game_id: "g1" })).replay_url, "http://replay.example.invalid/730/1.dem.bz2");
    const m = await call(c, "get_match_vs_average", { game_id: "g1" });
    assert.equal(m.standouts[0].stat, "tradedDeathsSuccess");
    assert.equal(m.achievements[0].type, "utility_rating");
    assert.equal(m.this_match.aim_rating, 60);
    assert.equal(m.average_last_30.matches, 2);
    assert.equal(m.average_last_30.aim_rating, 50);
    assert.equal(m.average_last_30.leetify_rating, 0.02);
  });

  test("label filters", async () => {
    const c = await connect("login");
    await call(c, "get_filtered_stats", { labels: ["stack"] });
    assert.ok(internal.requests.some((r) => r.path.startsWith("/api/general-data?") && r.path.includes("labels=label-1")));
    assert.match(await callError(c, "get_filtered_stats", { labels: ["nope"] }), /Labels of this account: Stack/);
  });

  test("validate_api_key reports both as on", async () => {
    const data = await call(await connect("login"), "validate_api_key");
    assert.match(data.unofficial_tools, /^on/);
    assert.match(data.login_tools, /^on/);
  });

  test("get_filtered_stats sends the app's filters and the token, never the account's email", async () => {
    const c = await connect("login");
    const before = internal.requests.length;
    const data = await call(c, "get_filtered_stats", { side: "ct", economy: "full_buy", data_sources: ["faceit"], maps: ["mirage"], played_with: [OTHER] });
    const req = internal.requests.slice(before).find((r) => r.path.startsWith("/api/general-data"))!;
    assert.equal(req.path, `/api/general-data?side=3&roundEconomyType=5&dataSources=faceit&maps=de_mirage&friends=${OTHER}`);
    assert.equal(req.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual(data.account, { steam64_id: ME, name: "Test Player" });
    assert.equal(data.current.winRate, 60);
    assert.equal(data.current.games, undefined);
    assert.ok(!JSON.stringify(data).includes("secret@"));
  });

  test("get_round_situations and get_map_overview", async () => {
    const c = await connect("login");
    const s = await call(c, "get_round_situations", { side: "t" });
    assert.equal(s.clutches.currentPeriod.overall.numberOfClutches, 51);
    assert.equal(s.man_advantage._5v4.roundsWon, 7);
    assert.equal(s.opening_rating.openingRating, -0.0144);
    const m = await call(c, "get_map_overview");
    assert.deepEqual(m.maps.map((x: { mapName: string }) => x.mapName), ["de_mirage", "de_nuke"]);
  });

  test("get_club uses the first club and keeps only real ranks", async () => {
    const data = await call(await connect("login"), "get_club");
    assert.equal(data.club.name, "Test Club");
    assert.deepEqual(data.members[0].ranks, [{ type: "premier", skillLevel: 13214 }]);
    assert.deepEqual(data.week.players.map((p: { steam64Id: string }) => p.steam64Id), [OTHER, ME, "76561190000000009"]);
    assert.equal(data.week.players[1].aimRating, 55);
    assert.equal(data.week.players[1].tradeKills, 3);
    assert.deepEqual(data.week.your_place, { place: 2, of: 2 });
    assert.equal(data.map_stats.filters, undefined);
    assert.deepEqual(data.clubs, [{ id: CLUB, name: "Test Club", tag: "TC", members: 2, avgLeetifyRating: 0.012, winRate: 0.6 }]);
    assert.deepEqual(data.records[0], { stat: "kills", value: 35, map: "de_nuke", steamNickname: "Test Player", steam64Id: ME, matchResult: "win", gameId: "g1", gameFinishedAt: "2026-01-01T20:00:00.000Z" });
  });

  test("get_focus_areas, search_players, get_account_match_history", async () => {
    const c = await connect("login");
    const fa = await call(c, "get_focus_areas", { recent: 1 });
    assert.deepEqual(fa.ratings_vs_goal.aim, { yours: 34.45, goal: 69.5 });
    assert.equal(fa.consistency.counts.current, 15);
    assert.deepEqual(fa.focus_areas.map((a: { focusAreaId: string }) => a.focusAreaId), ["b", "a", "ctInferno", "sprayControl"]);
    assert.deepEqual(fa.focus_areas[1].trend.preaim, { higher_is_better: false, recent: 8, earlier: 11, change: -3, matches_recent: 1, matches_earlier: 2 });
    assert.deepEqual(fa.focus_areas[2].trend.ctRoundWinRateInferno, { map: "de_inferno", higher_is_better: true, recent: 75, earlier: 25, change: 50, matches_recent: 1, matches_earlier: 1 });
    assert.equal(fa.focus_areas[3].trend.sprayAccuracyAk47.recent, 40);
    assert.equal(fa.focus_areas[3].trend.sprayAccuracyAk47.earlier, 20);
    const d = await call(c, "get_duel_trends", { recent: 1 });
    assert.equal(d.matches, 3);
    assert.deepEqual(d.opening_duels.ct.ctOpeningDuelSuccessPercentage, { recent: 60, earlier: 30, change: 30, matches_recent: 1, matches_earlier: 2 });
    assert.deepEqual(d.opening_duels.ct.ctOpeningRating, { recent: -2, earlier: -6, change: 4, matches_recent: 1, matches_earlier: 1 });
    assert.equal(d.clutches.playerClutch1v1WinPercentage.matches_earlier, 1);
    assert.equal(d.rounds.ct_round_win_rate.recent, 75);
    const ach = await call(c, "get_achievements");
    assert.deepEqual(ach.achievements[0], { type: "aces", value: 1, tier: 4, received_by_tier: { 4: 2 }, map_name: "de_nuke", game_id: "g1", finished_at: "2026-01-01T20:00:00.000Z" });
    const before = internal.requests.length;
    assert.equal((await call(c, "search_players", { query: "found" }))[0].steam64Id, OTHER);
    assert.deepEqual(JSON.parse(internal.requests[before].body!), { query: "found" });
    const h = await call(c, "get_account_match_history");
    assert.equal(h[0].hltvRating, 1.2);
    assert.equal(h[0].collectibleAchievements, undefined);
    // Leetify's score pair [6, 13] isn't ordered by team: the score comes from the player's rounds
    assert.deepEqual([h[0].team_score, h[0].enemy_score, h[0].score], [13, 6, undefined]);
  });

  test("an expired token gets a clear message", async () => {
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, {
      client: new LeetifyClient({ apiKey: "test-key", baseUrl: api.url, timeoutMs: 5000, cacheTtlMs: 0 }),
      keySource: "server",
      defaultPlayer: ME,
      allowOtherPlayers: true,
      internal: new InternalClient({ baseUrl: internal.url, timeoutMs: 5000, cacheTtlMs: 0, sessionToken: "expired" }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const c = new Client({ name: "test", version: "0" });
    await c.connect(b);
    assert.match(await callError(c, "get_focus_areas"), /session token.*expired or is invalid/);
  });
});

describe("breakdown tools (official API)", () => {
  test("get_trade_stats: totals, ratios from totals, Leetify's per-match values", async () => {
    const data = await call(await connect("off"), "get_trade_stats");
    assert.equal(data.computed.total_trade_kill_opportunities, 8);
    assert.equal(data.computed.total_trade_kills_succeed, 3);
    assert.equal(data.computed.trade_kills_success_percentage, 0.375);
    assert.deepEqual(data.per_match.map((m: { trade_kills_succeed: number | null }) => m.trade_kills_succeed), [null, 1, 2]);
  });

  test("get_aim_stats and get_utility_stats include the lifetime values", async () => {
    const c = await connect("off");
    assert.deepEqual((await call(c, "get_aim_stats")).lifetime, { accuracy_head: 11.94, reaction_time_ms: 554, preaim: 9.1 });
    assert.equal((await call(c, "get_utility_stats")).per_match.length, 3);
  });

  test("get_opening_duel_stats", async () => {
    const data = await call(await connect("off"), "get_opening_duel_stats");
    assert.equal(data.opening_rating, -0.014);
  });
});
