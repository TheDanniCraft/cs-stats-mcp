/**
 * A local stand-in for Leetify's internal web API (api.cs-prod.leetify.com/api).
 * Synthetic data in the shapes the real endpoints return.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ME, OTHER } from "./fixtures.js";

export const TOKEN = "test-session-token";
export const CLUB = "00000000-0000-4000-8000-00000000c1b0";
const GAME = "g1";

export interface FakeInternal {
  url: string;
  requests: { method: string; path: string; authorization?: string; body?: string }[];
  /** FACEIT Elo in the profile side panel (default 945). */
  faceitElo?: number;
  /** When set, the match list answers a period with its newest 130 of these matches, like Leetify. */
  history?: { id: string; finishedAt: string; mapName: string; dataSource: string; won: number; lost: number; rank?: number | null }[];
  close(): Promise<void>;
}

const rank = (label: string) => ({ imageUrl: "https://example.invalid/r.svg", label });

const summary = {
  isBannedFaceit: false,
  ranks: [
    { dataSource: "Premier", latestEloFormatted: null, latest: 13214, max: 18817 },
    { dataSource: "FACEIT", latestEloFormatted: "945", latest: rank("FACEIT Level 4"), max: rank("FACEIT Level 5") },
    { dataSource: "Competitive", latest: rank("Gold Nova 3"), max: rank("Master Guardian 1") },
    { dataSource: "Wingman", latestEloFormatted: null, latest: rank("Distinguished Master Guardian"), max: rank("Legendary Eagle") },
  ],
  ratings: [{ avg: "55", title: "Aim Rating", value: "34", zScore: -1 }],
  kdRatio: { value: "0.98", zScore: 0 },
  winRate: { value: "60%", zScore: 2 },
  profileUrls: { faceit: null },
  aimRatingSkills: [{ avg: "9.15°", title: "Crosshair Placement", value: "12.34°", zScore: -1 }],
  aimAuxSkills: [],
  utilityRatingSkills: [{ avg: "261$", title: "Unused Utility on Death", value: "346$", zScore: -1 }],
};

const mini = {
  name: "Test Player",
  steam64Id: ME,
  faceitNickname: "tester",
  ratings: { aim: 33.7, positioning: 58.7, utility: 33.5, utilityQuality: 23.3, utilityQuantity: 48.2, gamesPlayed: 30, clutch: 0.16 },
};

const line = (steam64: string, team: number, o: Record<string, unknown> = {}) => ({
  id: `ps-${steam64}`, gameId: GAME, steam64Id: steam64, name: steam64 === ME ? "Test Player" : "Other Player",
  initialTeamNumber: team, totalKills: 20, totalDeaths: 15, hltvRating: 1.2, kast: 0.7, leetifyRating: 0.03, firstBulletAccuracy: 0.25, ...o,
});

const game = {
  id: GAME, finishedAt: "2026-01-01T20:00:00.000Z", dataSource: "matchmaking", mapName: "de_mirage", teamScores: [13, 11],
  hasBannedPlayer: true, steamShareCode: "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee", hasSkeletonStats: true, gamePlayerRoundSkeletonStats: [{ roundNumber: 1, steam64Id: ME }],
  details: { serverName: "test server", tickrate: 64, gameMode: null, mpMaxrounds: 24, surrenderedByInitialTeamNumber: null },
  winRateForecasts: [{ initialTeamNumber: 2, winProbability: 40, loseProbability: 57, tieProbability: 3, teamAvgRank: 12000, expectedRoundDiff: -1 }],
  parties: [{ party: 0, steam64Id: ME }, { party: 0, steam64Id: "76561190000000003" }],
  playerStats: [
    line(OTHER, 3, { leetifyRating: 0.01, ctRoundsWon: 6, tRoundsWon: 5, ctRoundsLost: 7, tRoundsLost: 6 }),
    line(ME, 2, { ctRoundsWon: 7, tRoundsWon: 6, ctRoundsLost: 5, tRoundsLost: 6 }),
    line("76561190000000003", 2, { leetifyRating: 0.05, ctRoundsWon: 7, tRoundsWon: 6, ctRoundsLost: 5, tRoundsLost: 6 }),
  ],
  matchmakingGameStats: [{ id: "x", gameId: GAME, steam64Id: ME, rank: 13214, oldRank: 12860, rankType: 11, rankChanged: true }],
  openingDuelPlayerStats: [{ steam64Id: ME, openingDuelAttemptsPercentage: 0.2, openingDuelSuccessPercentage: 0.5 }],
  faceitGameStats: [], esplayGameStats: [{ id: "e", gameId: GAME, steam64Id: ME, gameFinishedAt: "x", game: null, esplayElo: 1500 }],
  gamersClubGameStats: [], perfectWorldGameStats: [], renownGameStats: [], wingmanStats: [],
};

const clutches = [
  { gameId: GAME, steam64Id: OTHER, roundNumber: 5, handicap: -1, clutchesWon: 0, totalKills: 1 },
  { gameId: GAME, steam64Id: ME, roundNumber: 3, handicap: 0, clutchesWon: 1, totalKills: 1 },
];

const duels = [
  { gameId: GAME, round: 2, attackerSteam64Id: OTHER, attackerName: "Other Player", victimSteam64Id: "76561190000000003", traded: true },
  { gameId: GAME, round: 1, attackerSteam64Id: ME, attackerName: "Test Player", victimSteam64Id: OTHER, traded: false },
];

const filters = {
  availableFriends: [{ steam64Id: OTHER, name: "Other Player" }],
  availableMaps: ["de_mirage"],
  availableDataSources: ["matchmaking"],
  earliestGameDate: "2024-01-01",
  latestGameDate: "2026-01-03",
  currentPeriod: { start: "2026-01-01", end: "2026-01-03", count: 30 },
  previousPeriod: { start: "2025-12-01", end: "2026-01-01", count: 30 },
};

/** Round 1 of GAME in Leetify's 2D viewer: radar pixels on Nuke (scale 7), sampled at 32 ticks a second. */
const pos = (x: number) => [x, 300, 0];
const frame = (team: number, x: number, o: Record<string, unknown> = {}) => ({ teamNumber: team, position: pos(x), weapons: ["weapon_knife", "weapon_glock"], currentMoney: 800, armor: 100, hasHelmet: false, hasDefuser: false, hasC4: false, health: 100, kills: 99, ...o });
const viewerRound = {
  meta: { mapName: "de_nuke", mapScale: 1 / 7, fromTick: 0, toTick: 640, tickRate: 64, roundFreezeEndTick: 64, roundNumber: 1 },
  playerPositions: {
    [ME]: { name: "Test Player", steam64Id: ME, frames: { 0: frame(2, 10, { hasC4: true, yaw: 0 }), 64: frame(2, 10, { hasC4: true, currentMoney: 50, yaw: 0 }), 96: frame(2, 10, { currentMoney: 50, yaw: 0, weapon: "weapon_glock" }), 160: frame(2, 150, { hasC4: true, yaw: 180, weapon: "weapon_ak47" }), 320: frame(2, 150) } },
    [OTHER]: { name: "Other Player", steam64Id: OTHER, frames: { 0: frame(3, 150), 64: frame(3, 150, { hasDefuser: true }), 100: frame(3, 152, { hasDefuser: true, weapon: "weapon_knife" }), 140: frame(3, 152, { hasDefuser: true, health: 73 }), 200: frame(3, 152, { health: 73 }) } },
  },
  deadPlayerPositions: { [OTHER]: { name: "Other Player", steam64Id: OTHER, frames: { 200: { position: pos(150), teamNumber: 3 } } } },
  playerDeathEvents: { e1: { attackerSteam64Id: ME, attackerName: "Test Player", attackerTeamNumber: 2, victimSteam64Id: OTHER, victimName: "Other Player", victimTeamNumber: 3, startTick: 200, weapon: "weapon_ak47", headshot: true, thruSmoke: true, penetrated: 0 } },
  grenadeProjectilePositions: { "1_weapon_smokegrenade": { grenadeType: "weapon_smokegrenade", teamNumber: 2, frames: { 100: { position: pos(10) }, 120: { position: pos(150) } } } },
  detonatedSmokesPositions: { 9: { grenadeId: 9, startTick: 125, endTick: 701, position: pos(150), teamNumber: 2 } },
  detonatedFlashbangsPositions: {},
  detonatedHePositions: {},
  detonatedInfernoPositions: {},
  // a shot by ME from spawn that hits OTHER (100 → 73), two rifle shots by ME (yaw 180 = west, toward T Spawn) and a knife swing by OTHER, which is not shooting
  shots: { frames: { 130: { shots: [{ yaw: 0, position: pos(10) }] }, 100: { shots: [{ yaw: 90, position: pos(152) }] }, 190: { shots: [{ yaw: 180, position: pos(150) }] }, 200: { shots: [{ yaw: 180, position: pos(150) }] } } },
  // ME drops the bomb at spawn and picks it up again on the way
  droppedBombPositions: { frames: Object.fromEntries(Array.from({ length: 64 }, (_, i) => [96 + i, { position: pos(12) }])) },
  plantedBombPosition: { position: pos(150), frames: { 300: { isPlanted: true, hasExploded: false, isBeingDefused: false }, 600: { isPlanted: true, hasExploded: true, isBeingDefused: false } } },
};

export async function startFakeInternal(): Promise<FakeInternal> {
  const api = { requests: [] } as unknown as FakeInternal;
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    let body = "";
    for await (const c of req) body += c;
    api.requests.push({ method: req.method ?? "GET", path: url.pathname + url.search, authorization: req.headers.authorization, body: body || undefined });
    const send = (status: number, data: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(data));
    const p = url.pathname.replace(/^\/api/, "");
    const loggedIn = req.headers.authorization === `Bearer ${TOKEN}`;
    const needsLogin = /^\/(myself|general-data|v2\/|focus-areas|search\/users|maps\/|user\/|clubs?\/|grenades\/|collectible-achievements\/|sessions\/|dashboard\/|pmj\/|games\/[^/]+\/(timelines\/|replay-url|your-match)|profile\/id\/[^/]+\/gear|profile\/[^/]+\/(quick-comparison|recent-games\/(?!5v5$|available-data-sources$)))/.test(p);
    if (needsLogin && !loggedIn) return send(401, "Unauthorized");

    if (p === `/profile/${ME}/browser-extension-summary`) return send(200, summary);
    if (p === `/mini-profiles/${ME}`) return send(200, mini);
    if (p === `/games/${GAME}`) return send(200, game);
    if (p === `/games/${GAME}/clutches`) return send(200, clutches);
    if (p === `/games/${GAME}/opening-duels`) return send(200, duels);
    if (p === `/profile/${ME}/highlights`) return send(200, { highlights: [{ description: "ACE on Mirage", gameId: GAME, roundNumber: 10, url: "https://example.invalid/clip", thumbnailUrl: "https://example.invalid/t.jpg", status: "completed", isPinned: false, createdAt: "2026-01-01T21:00:00.000Z" }] });
    if (p === `/profile/${ME}/teammates`) {
      return send(200, { teammates: [5, 50, 20].map((n, i) => ({ steam64Id: `7656119000000001${i}`, steamNickname: `Mate ${n}`, matchesPlayedTogether: n, winRateTogether: 0.5, rank: null, isBanned: false })) });
    }
    if (p === "/games/list-by-ids" && req.method === "POST") {
      const { gameIds } = JSON.parse(body);
      return send(200, gameIds.map((id: string, i: number) => ({ id, finishedAt: `2026-01-0${i + 1}T20:00:00.000Z`, dataSource: "matchmaking", mapName: "de_mirage", score: [13, 5], playerStats: [{ hltvRating: 1 + i / 10, leetifyRating: 0.01, aim: 50, matchResult: "win", dataSourceRanks: { rankValue: 13000, rankType: 11, rankValueChange: id === "g3" ? 120 : -80 } }] })));
    }
    if (p === `/bans/games/${GAME}`) return send(200, { players: [{ steam64Id: OTHER, steamNickname: "Other Player", steamAvatarUrl: "x", banType: "vac" }] });
    if (p === `/2d-viewer/timeline/${GAME}-meta.json`) {
      const r = (n: number, winnerTeam: number, winReason: number, score: number[]) => ({ roundNumber: n, mapName: "de_nuke", fromTick: (n - 1) * 1280, toTick: n * 1280, roundFreezeEndTick: (n - 1) * 1280 + 128, tickRate: 64, winnerTeam, winReason, score });
      return send(200, { mapName: "de_nuke", rounds: [r(1, 2, 1, [1, 0]), r(2, 3, 8, [1, 1])] });
    }
    if (p === `/2d-viewer/timeline/${GAME}-r-1.json`) return send(200, viewerRound);
    if (p === `/games/${GAME}/leetify-rating/breakdown/${ME}`) {
      return send(200, {
        numberOfMatches: 60, consistency: { total: { avg: 0.01, std: 0.05, value: 0.03 } }, roundResults: { 1: "win", 2: "loss" }, roundTeamNumbers: { 1: 2, 2: 2 },
        rounds: { 2: { value: -0.1, categories: [{ label: "Opening Duels", value: -0.1 }] }, 1: { value: 0.3, categories: [{ label: "Mid-round K/D", value: 0.25 }, { label: "Opening Duels", value: 0.05 }] } },
      });
    }
    if (p === `/head-to-head/games/${GAME}`) {
      return send(200, { headToHeads: [{ steam64IdMain: ME, targetsStats: [{ steam64IdTarget: OTHER, stats: { kills: 2, deaths: 1, totalEngagements: 3 } }, { steam64IdTarget: "76561190000000003", stats: { kills: 0, deaths: 2, totalEngagements: 5 } }] }] });
    }
    if (p === `/games/${GAME}/opening-duels/players`) return send(200, [{ gameId: GAME, steam64Id: ME, name: "Test Player", attempts: 0.2, success: 0.5, tradedRate: 0.3, openingKillConversion: 1, openingDeathConversion: 0.5, bestWeapon: null, killedBy: { itemName: "M4A1-S" }, killedPlayer: "N/A" }, { gameId: GAME, steam64Id: OTHER, name: "Other Player", attempts: 0.1, success: 1, killedBy: null, killedPlayer: "Test Player" }]);
    if (p === `/profile/${ME}/meta`) return send(200, { name: "Test Player", steam64Id: ME, leetifyUserId: "lu-1", isProPlan: true, isLeetifyStaff: false, badges: [] });
    if (p === `/profile/${ME}/sidebar-games`) {
      return send(200, {
        platforms: { faceit: { nickname: "tester", latestElo: api.faceitElo ?? 945, totalGames: 500, badges: [], bannedAt: null, latestGameFinishedAt: "2026-01-01" }, matchmaking: { totalGames: 3000, accountLevel: 50, bannedAt: null, isPrivate: false, latestGameFinishedAt: "2026-01-02" } },
        ranks: [{ dataSource: "matchmaking", mapName: null, latest: 13214, max: 18817 }, { dataSource: "faceit", mapName: null, latest: 4, max: 5 }, { dataSource: "matchmaking_competitive", mapName: "de_nuke", latest: 0, max: 0 }, { dataSource: "matchmaking_competitive", mapName: "de_mirage", latest: 12, max: 14 }],
        recentPartySizes: { one: 3, two: 10, five: 7 },
      });
    }
    if (p === `/profile/${OTHER}/meta`) return send(200, { name: "Other Player", steam64Id: OTHER, leetifyUserId: "lu-2" });
    if (p === `/profile/${ME}/operations`) return send(200, { unearthed: { coin: "bronze", xp: 1500, posFriends: 7, posWorld: 217 } });
    if (p === "/profile/id/lu-1/crosshair" && url.searchParams.get("current") === "true") {
      return send(200, { steam64Id: ME, username: "Test Player", current: { shareCode: "CSGO-aaaaa-bbbbb-ccccc-ddddd-eeeee", style: "Static Cross", gap: 1, red: 0, green: 255, blue: 195, lastUsedAt: "2026-01-01T20:00:00.000Z" }, previous: [{ shareCode: "CSGO-zzzzz", style: "Classic", lastUsedAt: "2025-06-01T20:00:00.000Z", gap: -2 }] });
    }
    if (p === `/profile/${ME}/recent-games/available-data-sources`) return send(200, { dataSources: { "5v5": 30, faceit: 12 } });
    if (p === `/profile/${ME}/recent-games/5v5` || p === `/profile/${ME}/recent-games/faceit`) {
      return send(200, {
        matchesPlayed: p.endsWith("faceit") ? 12 : 30, winRate: 0.4666, kdRatio: 0.84, leetifyRating: -0.015, ctLeetifyRating: -0.01, tLeetifyRating: -0.02,
        leetifyRatingCategories: { Traded: 2.44, "Mid-round K/D": -13.42 }, aimRating: 43.2505, utilityRating: 51.2, utilityQualityRating: 41, utilityQuantityRating: 63.9,
        kast: 0.68822, headshotKillPercentage: 36.95, accuracy: 16.63, accuracyEnemySpotted: 31.03, accuracyHead: 12.62, sprayAccuracy: 33.05, counterStrafingShotsGoodRatio: 67.27, preaim: 9.586, reactionTime: 603.94,
        flashbangThrown: 222, flashbangHitFoePerFlashbang: 0.6075, heThrown: 239, utilityOnDeathAvg: 350.79,
        topStats: [{ skillId: "molotovFoesDamage", value: 31.3, average: 15.35, score: 95, percentile: 0.94 }],
        aimRatingBrackets: [0, 0, 3, 9, 7, 5, 5, 1, 0, 0], utilityRatingBrackets: [3, 0, 2, 2, 6, 6, 5, 6, 0, 0], benchmark: { dataSource: "matchmaking", rankType: 11, skillLevel: 9999 },
      });
    }
    if (p === `/profile/${ME}/map-stats/recent`) return send(200, { countedGames: 100, maps: [{ mapName: "de_nuke", matchesPlayed: 15, winRate: 0.5333, leetifyRating: -0.0056, ctLeetifyRating: 0.014, tLeetifyRating: -0.026 }] });
    if (p === `/profile/${ME}/rank-summary`) {
      return send(200, { seasons: [{ number: 5, isCs2: true, earliestGameFinishedAt: "2025-07-15T00:00:00.000Z", matchesPlayed: 150, winRate: 0.43, kdRatio: 0.92, ranks: [{ dataSource: "matchmaking", mapName: null, min: 4316, max: 14999 }, { dataSource: "matchmaking_competitive", mapName: "de_cbble", min: 0, max: 0 }] }, { number: 4, isCs2: true, earliestGameFinishedAt: "2025-01-01T00:00:00.000Z", matchesPlayed: 261, winRate: 0.5, kdRatio: 1, ranks: [] }] });
    }
    if (p === `/profile/${ME}/rank-history/last3Months/daily` && url.searchParams.get("tz")) {
      return send(200, { chartLabels: ["2026-W01", "2026-W02"], interval: "weekly", matchesPlayed: [{ dataSource: "matchmaking", values: [3] }], maxRank: [{ dataSource: "matchmaking", values: [11380, 0] }] });
    }
    if (p === `/profile/${ME}/rank-history/allTime/monthly` && url.searchParams.get("tz")) {
      return send(200, { chartLabels: ["2024-02", "2024-03"], interval: "monthly", range: "allTime", matchesPlayed: [{ dataSource: "faceit", values: [0, 4] }], maxRank: [{ dataSource: "faceit", values: [null, 5] }] });
    }
    if (p === `/profile/${ME}/personal-bests/cs2`) {
      return send(200, { personalBests: [{ skillId: "adr", value: "150.2", mapName: "de_nuke", matchResult: "win", scores: [13, 7], gameId: GAME, gameFinishedAt: "2026-01-01T20:00:00.000Z" }] });
    }
    if (p === "/valve/calculated-premier-leaderboard") return send(200, { page: 1, totalCount: 1, rows: [{ rank: 1, name: "Top", rating: 30000 }] });
    if (p === "/premier/calculated-top-leetify-leaderboard") return send(200, { rows: [{ rank: 1, name: "Top Leetify", rating: 29000 }] });

    // Login
    if (p === `/profile/${OTHER}/quick-comparison`) return send(200, { matchesPlayedAgainst: 4, matchesPlayedTogether: 10, matchesWonAgainst: 1, matchesWonTogether: 6, gameIds: [GAME] });
    if (p === `/games/${GAME}/your-match`) {
      const g = (id: string, rating: number, aim: number) => ({ gameId: id, mapName: "de_mirage", matchResult: "win", score: [13, 6], leetifyRatingRounds: 19, stats: { leetify_rating: rating, aim_rating: aim, kills: 20 } });
      return send(200, {
        steam64Id: ME, recentMatchCount: 30, achievements: [],
        identityStats: [{ skillId: "tradedDeathsSuccess", value: 4, average: 2.17, isMatchBest: true, isTeamBest: true }],
        collectibleAchievements: [{ type: "utility_rating", value: 74, variant: 0, secondaryValue: null, roundNumbers: null, isPersonalBestInSeason: false, receivedByRarity: { 0: 1, 4: 74 }, steam64Id: ME }],
        youVsYou: { aimRatingAverage: 40, utilityRatingAverage: 35, games: [g(GAME, 0.03, 60), g("g0", 0.01, 40)] },
      });
    }
    if (p === "/profile/id/lu-1/gear") return send(200, { steam64Id: ME, username: "Test Player", current: [{ item: "AK-47 | Redline" }], history: [] });
    if (p === "/profile/id/lu-2/gear") return send(403, "Forbidden");
    if (p === `/games/${GAME}/replay-url`) return send(200, { replayUrl: "http://replay.example.invalid/730/1.dem.bz2" });
    if (p === "/dashboard/performance") return send(200, { aim: { user: 34.45, goal: 69.5 }, positioning: { user: 56, goal: 52.8 } });
    if (p === "/dashboard/consistency") return send(200, { counts: { all: 100, current: 15 }, consistency: { total: { avg: -0.0026, std: 0.0465, value: 0.0139 } } });
    if (p === "/clubs/overview") return send(200, { clubs: [{ id: CLUB, isPrimaryClub: true, name: "Test Club", role: "owner", tag: "TC" }] });
    if (p === "/myself") return send(200, { steam64Id: ME, steamNickname: "Test Player", email: "secret@example.invalid" });
    if (p === "/general-data") {
      const period = { gamesPlayed: 30, gamesWon: 18, gamesLost: 12, gamesTied: 0, winRate: 60, gamesTotals: { adr: 84.1 }, games: [{ gameId: GAME }] };
      return send(200, { generalData: { current: period, previous: period }, filters });
    }
    if (p === "/general-data/clutches") return send(200, { currentPeriod: { overall: { numberOfClutches: 51 } }, previousPeriod: {} });
    if (p === "/general-data/situations") return send(200, { _5v4: { roundsPlayed: 10, roundsWon: 7 }, _4v5: { roundsPlayed: 10, roundsWon: 3 } });
    if (p === "/general-data/opening-duels/summary") return send(200, { attempts: 0.21, success: 0.49 });
    if (p === "/user/stats/opening-rating") return send(200, { openingRating: -0.0144 });
    if (p === "/maps/history") return send(200, { allMapsWithPeriods: [{ mapName: "de_nuke", totalGames: 2 }, { mapName: "de_mirage", totalGames: 9 }], filters });
    if (p === "/user/game-filters") return send(200, { availableClubMembers: { [CLUB]: [] }, availableLabels: [{ id: "label-1", name: "Stack" }], availableDataSources: ["matchmaking", "faceit", "matchmaking_wingman"] });
    if (p === `/clubs/info/${CLUB}`) return send(200, { id: CLUB, name: "Test Club", tag: "TC", members: [{ steamNickname: "Test Player", steam64Id: ME, role: "owner", ranks: [{ type: "premier", skillLevel: 13214 }, { type: "de_nuke", skillLevel: 0 }] }] });
    if (p.startsWith(`/club/${CLUB}/leaderboards/week/`)) return send(200, { from: "2026-01-05T07:00:00.000Z", to: "2026-01-12T06:59:59.999Z", players: [{ steam64Id: ME, leetifyRating: 0.02, aimRating: 55, totalMatches: 4, tradeKills: 3, ranks: [] }, { steam64Id: OTHER, leetifyRating: 0.05, ranks: [] }, { steam64Id: "76561190000000009", leetifyRating: null, totalMatches: 0, ranks: [] }] });
    if (p === `/club/${CLUB}/club-bests`) return send(200, { clubBests: [{ mapName: "de_nuke", skillId: "kills", value: 35, steamNickname: "Test Player", steam64Id: ME, steamAvatarUrl: "x", gameId: GAME, matchResult: "win", scores: [13, 7], gameFinishedAt: "2026-01-01T20:00:00.000Z" }] });
    if (p === `/club/${CLUB}/map-stats/all-maps`) return send(200, { fiveVsFourRoundsPlayed: 10, filters, availableMapNames: [] });
    if (p === `/available-progress-reports/${ME}`) return send(200, [{ year: 2025, quarter: "q4" }, { year: 2026, quarter: "q1" }, { year: 2025, quarter: "annual" }]);
    if (p === `/progress-report/2026/q1/${ME}`) {
      return send(200, {
        meta: { currentYear: 2026, currentQuarter: "q1", steamAvatarUrl: "https://example.invalid/a.jpg" },
        activity: { currentQuarterGames: [{ matchResult: "win" }, { matchResult: "win" }, { matchResult: "loss" }], previousQuarterGames: [{ matchResult: "tie" }] },
        identity: { currentQuarterStats: [{ skillId: "reactionTime", score: 87, percentile: 0.9 }] },
        biggestStatChanges: { stats: [{ skillId: "reactionTime", scoreDifference: 52 }] },
        rankProgression: { matchmaking: { "11": { null: { currentQuarterGames: [{ skillLevel: 12000, finishedAt: "2026-02-01" }, { skillLevel: 11000, finishedAt: "2026-01-01" }, { skillLevel: 0, finishedAt: "2026-01-15" }], currentQuarterMaxSkillLevel: 12000, previousQuarterMaxSkillLevel: 10000 } } } },
        maps: {},
        friends: { friends: [{ steamNickname: "Mate", matchesPlayed: 4, steamAvatarUrl: "https://example.invalid/b.jpg" }] },
        topHighlights: [],
      });
    }
    if (p === `/progress-report/2025/annual/${ME}`) {
      return send(200, {
        meta: { name: "Test Player", steam64Id: ME, matchesPlayed: 500 },
        activityFavoriteColor: { byColor: { blue: 3 } },
        bestsAchievements: { rarestAchievement: "x" },
        players: { uniquePlayers: 500, leetifyUsersGameIds: [GAME] },
        activityImpact: { adr: 80.5, totalKills: 9000 },
        activityChat: { isPublic: false, totalCount: 3, words: [{ word: "nice", count: 3 }] },
        activityEncounteredPlayers: { uniquePlayers: 500, steam64IdSubset: [OTHER] },
        bestsBestRanks: { ranks: [{ dataSource: "matchmaking", maxRank: 16000, values: [0, 9000, 16000, 0, 12000] }] },
        bestsHighlights: { highlights: [] },
        friends: { friends: [{ steamNickname: "Mate", matchesPlayed: 10 }] },
      });
    }
    if (p === "/sessions/individual") {
      return send(200, { sessions: [{ startedAt: "2026-01-01T19:00:00.000Z", duration: 3600, dataSource: "matchmaking", matchResults: { win: 1, loss: 0, tie: 0 }, games: [{ id: GAME, mapName: "de_mirage", score: [6, 13], playerStats: [{ hltvRating: 1.2, collectibleAchievements: {}, ctRoundsWon: 5, tRoundsWon: 8, ctRoundsLost: 2, tRoundsLost: 4 }] }], players: [{ name: "Test Player", steam64Id: ME, rank: 13000, rankChange: 120, totalLeetifyRating: { value: 0.04, avg: 0.01 }, steamAvatarUrl: "x" }], highlights: [] }, { startedAt: "2025-12-30T19:00:00.000Z", games: [], players: [] }] });
    }
    if (p === "/v2/aim/by-periods") {
      const g = (aim: number, reactionTime: number) => ({ id: GAME, finishedAt: "2026-01-01T20:00:00.000Z", playerStats: { aimRating: aim, reactionTime } });
      return send(200, {
        currentPeriodGames: [g(60, 500), g(50, 600)],
        previousPeriodGames: [g(40, 700)],
        weaponsForSprays: [
          { weapon: "weapon_ak47", weaponLabel: "AK-47", isScoping: false, isSilencerOn: false },
          { weapon: "weapon_m4a1", weaponLabel: "M4A4", isScoping: false, isSilencerOn: false },
          { weapon: "weapon_aug", weaponLabel: "AUG", isScoping: false, isSilencerOn: false },
          { weapon: "weapon_aug", weaponLabel: "AUG (Scoped)", isScoping: true, isSilencerOn: false },
        ],
        playerSprays: [
          { weapon: "weapon_ak47", weaponLabel: "AK-47", coords: [{ weaponX: 0, weaponY: 0, playerX: 0, playerY: 0 }, { weaponX: 0, weaponY: -3, playerX: 0, playerY: -2 }, { weaponX: 4, weaponY: 0, playerX: 4, playerY: -1 }] },
          { weapon: "weapon_m4a1", weaponLabel: "M4A4", coords: [] },
          { weapon: "weapon_aug", weaponLabel: "AUG (Scoped)", isScoping: true, coords: [] },
        ],
      });
    }
    if (p === "/focus-areas/stats/history") {
      const w = (shots: number, hits: number, head: number) => ({ shotsFired: shots, shotsHitFoe: hits, shotsFiredEnemySpotted: shots, shotsHitEnemySpotted: hits, accuracyHead: head, counterStrafingShotsAll: 10, counterStrafingShotsGood: 5 });
      return send(200, {
        playerStats: [
          { gameFinishedAt: "2026-01-03T20:00:00.000Z", mapName: "de_inferno", ctRoundsWon: 9, ctRoundsLost: 3, tRoundsWon: 1, tRoundsLost: 0, preaim: 8, ctOpeningDuelSuccessPercentage: 60, ctOpeningRating: -2, tradeKillsSuccessPercentage: 50, playerClutch1v1WinPercentage: 100, weaponStats: { weapon_ak47: { ...w(50, 10, 0.1), sprayAccuracy: 40 } } },
          { gameFinishedAt: "2026-01-02T20:00:00.000Z", mapName: "de_mirage", ctRoundsWon: 2, ctRoundsLost: 10, preaim: 10, ctOpeningDuelSuccessPercentage: 20, tradeKillsSuccessPercentage: 30, playerClutch1v1WinPercentage: null, weaponStats: { weapon_ak47: w(100, 20, 0.1) } },
          { gameFinishedAt: "2026-01-01T20:00:00.000Z", mapName: "de_inferno", ctRoundsWon: 3, ctRoundsLost: 9, preaim: 12, ctOpeningDuelSuccessPercentage: 40, ctOpeningRating: -6, tradeKillsSuccessPercentage: 10, playerClutch1v1WinPercentage: 0, weaponStats: { weapon_ak47: { ...w(300, 60, 0.2), sprayAccuracy: 20 }, weapon_famas: w(10, 1, 0) } },
        ],
      });
    }
    if (p === "/maps/de_nuke") {
      const ev = (team: number, d: number) => ({ teamNumber: team, position: { x: 0, y: 0, z: 0 }, enemyPosition: { x: d, y: 0, z: 0 } });
      return send(200, { bombsiteAttempts: { combined: { take: 0.7 } }, killEvents: [ev(2, 100), ev(3, 300)], deathEvents: [ev(3, 500)], filters });
    }
    if (url.pathname === "/callouts.json") {
      // boxes along x (y and z: ±1000): BombsiteA around 0, Lobby around 100, Outside 250-350
      const box = (name: string, lo: number, hi: number) => ({ name, planes: [[1, 0, 0, hi], [-1, 0, 0, -lo], [0, 1, 0, 1000], [0, -1, 0, 1000], [0, 0, 1, 1000], [0, 0, -1, 1000]] });
      // TSpawn and Ramp for the 2D replay round above (its radar origin is worked out from the T start in TSpawn)
      return send(200, { de_nuke: [box("BombsiteA", -10, 10), box("Lobby", 90, 110), box("Outside", 250, 290), box("TSpawn", -3453, -2753), box("Ramp", -2753, -2053)] });
    }
    if (p === "/clubs") return send(200, { clubs: [{ id: CLUB, name: "Test Club", tag: "TC", inviteLinkHash: "secret", avgLeetifyRating: 0.012, winRate: 0.6, members: [{ steam64Id: ME }, { steam64Id: OTHER }] }] });
    if (p === "/user/stat-details/sprayAccuracy") {
      return send(200, {
        numGames: 60,
        weapons: [
          { weapon: "weapon_m4a1", name: "M4A4", highlighted: true, totalShots: 400, currentPeriod: { average: 0.3, shots: 150 }, previousPeriod: { average: 0.35, shots: 250 } },
          { weapon: "weapon_ak47", name: "AK-47", highlighted: true, totalShots: 900, currentPeriod: { average: 0.41234, shots: 500 }, previousPeriod: { average: 0.4, shots: 400 } },
        ],
        gamePeriods: { currentPeriodGames: [{ valveMatch: { decryptionKey: "secret" } }], previousPeriodGames: [] },
        filters: { ...filters },
      });
    }
    if (p === `/games/${GAME}/timelines/kills`) {
      return send(200, { type: "kills", players: [{ name: "Other Player", steam64Id: OTHER, rounds: { 1: 0, 2: 1, 3: 1 } }, { name: "Test Player", steam64Id: ME, rounds: { 3: 5, 1: 1, 2: 3 } }] });
    }
    if (p === `/pmj/prompts/match/completed/${GAME}`) return send(200, { matchId: GAME, prompts: [{ id: "a", promptText: "I warmed up before the match", isArchived: false, entryValue: true }, { id: "b", promptText: "old prompt", isArchived: true, entryValue: false }], isInStreak: true, streakLength: 3 });
    if (p === `/pmj/prompts/match/incomplete/${GAME}`) return send(200, { matchId: GAME, prompts: [{ id: "c", promptText: "I queued solo", isArchived: false, entryValue: null }], isInStreak: false, streakLength: 0 });
    if (p === "/grenades/flashes/pro") {
      const g = (x: number, hitFoe: number, hitFriend: number, blind: number) => ({ steam64Id: `p${x}`, teamNumber: 2, startPositionX: x, startPositionY: 0, startPositionZ: 0, pitch: -10.123, yaw: 45.678, hitFoe, hitFriend, blindDuration: blind });
      const stats = { thrown: 100, hitFoeRate: 0.5, hitFoePerFlashbang: 0.7, hitFriendRate: 0.2, hitFriendPerFlashbang: 0.3, blindDuration: 3.333, assists: 0.05 };
      return send(200, {
        stats, statsT: stats, statsCT: { ...stats, thrown: 40 },
        level1T: [
          { x: 0, y: 0, z: 0, score: 2, hitFoeRate: 0.4, hitFoe: 0.5, hitFriendRate: 0.1, hitFriend: 0.1, blindDuration: 3, assists: 0, grenades: [g(100, 0, 0, 0)] },
          { x: 300, y: 0, z: 0, score: 5, hitFoeRate: 0.9, hitFoe: 1.2, hitFriendRate: 0, hitFriend: 0, blindDuration: 4, assists: 0.2, grenades: [g(0, 1, 1, 2), g(5, 2, 0, 4), g(100, 3, 0, 5)] },
        ],
        level1CT: [],
      });
    }
    if (p === "/grenades/flashes") {
      return send(200, { flashes: [{ gameId: GAME, hitFoe: 2, hitFriend: 0, blindDuration: 3, assists: 1, isBombPlanted: true }, { gameId: GAME, hitFoe: 0, hitFriend: 1, blindDuration: 1, assists: 0, isBombPlanted: false }, { gameId: "g2", hitFoe: 1, hitFriend: 0, blindDuration: 2, assists: 0, isBombPlanted: false }] });
    }
    if (p === "/grenades/flashes/blinded") return send(200, { blinded: [{ teamNumber: 2, grenadeFlash: { teamNumber: 3 } }, { teamNumber: 2, grenadeFlash: { teamNumber: 2 } }] });
    if (p === "/v2/games/history" && api.history && url.searchParams.get("filters")) {
      const { currentPeriod: r } = JSON.parse(url.searchParams.get("filters")!);
      const games = api.history
        .filter((m) => m.finishedAt >= r.start && m.finishedAt <= r.end)
        .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
        .slice(0, 130)
        .map((m) => ({ id: m.id, finishedAt: m.finishedAt, dataSource: m.dataSource, mapName: m.mapName, status: "ready", score: [m.won, m.lost], playerStats: [{ steam64Id: ME, collectibleAchievements: {}, ctRoundsWon: m.won, ctRoundsLost: m.lost, tRoundsWon: 0, tRoundsLost: 0, totalKills: 20, totalDeaths: 15, dpr: 80, hltvRating: 1.1, matchResult: m.won > m.lost ? "win" : m.won < m.lost ? "loss" : "tie", dataSourceRanks: m.dataSource === "faceit" ? { rankValue: m.rank === undefined ? 4 : m.rank, externalPlayerId: "f-1", rankValueChange: 0 } : m.dataSource === "matchmaking_wingman" ? { rankValue: 13, rankType: 7, rankValueChange: 1 } : { rankValue: 13000, rankType: 11, rankValueChange: 50 } }] }));
      return send(200, { games });
    }
    if (p === "/v2/games/unavailable") return send(200, [{ id: "u1", finishedAt: "2025-08-19T21:42:50.000Z", dataSource: "faceit", status: "error", faceitMatchId: "1-abc", mapName: null, score: null, playerStats: [] }]);
    if (p === "/v2/games/history") return send(200, { games: [{ id: GAME, finishedAt: "2026-01-01T20:00:00.000Z", dataSource: "matchmaking", mapName: "de_mirage", score: [6, 13], playerStats: [{ steam64Id: ME, hltvRating: 1.2, collectibleAchievements: { 1: 1 }, ctRoundsWon: 5, tRoundsWon: 8, ctRoundsLost: 2, tRoundsLost: 4 }] }] });
    if (p === "/focus-areas") return send(200, { goalRank: { skillLevel: 15000 }, activeFocusAreas: [{ focusAreaId: "a", userImportance: 10, deficitSkillIds: ["preaim"] }, { focusAreaId: "b", userImportance: 50, deficitSkillIds: [] }, { focusAreaId: "ctInferno", userImportance: 5, deficitSkillIds: ["ctRoundWinRateInferno"] }, { focusAreaId: "sprayControl", userImportance: 1, deficitSkillIds: ["sprayAccuracyAk47"] }] });
    if (p === `/collectible-achievements/best-by-type/${ME}`) return send(200, { username: "Test Player", achievements: [{ type: "aces", value: 1, variant: 4, receivedByRarity: { 4: 2 }, mapName: "de_nuke", gameId: GAME, gameFinishedAt: "2026-01-01T20:00:00.000Z", steam64Id: ME, id: "x" }], personalBests: [] });
    if (p === "/search/users" && req.method === "POST") return send(200, [{ nickname: "found", steam64Id: OTHER, userId: "u1", verifiedPro: false }]);
    send(404, "Could not find whatever was looked for");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api.close = () => new Promise((r) => server.close(() => r()));
  return api;
}
