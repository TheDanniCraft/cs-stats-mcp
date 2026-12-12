/**
 * Made-up Leetify API responses for the tests. Synthetic on purpose: Leetify's
 * developer guidelines don't allow storing their data, and no real player's
 * data belongs in this repository. Shapes follow the real API.
 */
import type { Match, MatchPlayerStats, Profile, RecentMatch } from "../src/leetify.js";

export const ME = "76561190000000001";
export const OTHER = "76561190000000002";

export function playerLine(steam64: string, o: Partial<MatchPlayerStats>): MatchPlayerStats {
  return {
    steam64_id: steam64,
    name: steam64 === ME ? "Test Player" : `Player ${steam64.slice(-2)}`,
    initial_team_number: 2,
    total_kills: 0,
    total_deaths: 0,
    total_assists: 0,
    total_damage: 0,
    total_hs_kills: 0,
    rounds_count: 0,
    rounds_won: 0,
    rounds_lost: 0,
    dpr: 0,
    kd_ratio: 0,
    leetify_rating: 0,
    ct_leetify_rating: 0,
    t_leetify_rating: 0,
    mvps: 0,
    score: 0,
    multi3k: 0,
    multi4k: 0,
    multi5k: 0,
    accuracy_head: 0.2,
    accuracy_enemy_spotted: 0.3,
    reaction_time: 0.5,
    preaim: 10,
    ...o,
  };
}

function match(id: string, finished_at: string, map_name: string, scores: [number, number], me: Partial<MatchPlayerStats>, data_source = "matchmaking"): Match {
  return {
    id,
    finished_at,
    data_source,
    data_source_match_id: `src-${id}`,
    map_name,
    has_banned_player: false,
    replay_url: undefined,
    team_scores: [
      { team_number: 2, score: scores[0] },
      { team_number: 3, score: scores[1] },
    ],
    stats: [
      playerLine(ME, { rounds_count: scores[0] + scores[1], rounds_won: scores[0], rounds_lost: scores[1], ...me }),
      playerLine(OTHER, { initial_team_number: 3, total_kills: 15, leetify_rating: 0.01, rounds_count: scores[0] + scores[1] }),
    ],
  };
}

/**
 * Three matches with round numbers that make the expected results easy to check:
 *   rounds 24 + 20 + 16 = 60, damage 2400 + 1600 + 1600 = 5600 → dpr 93.33
 *   kills 24 + 12 + 16 = 52, deaths 16 + 16 + 8 = 40 → kd 1.3
 *   hs 12 + 6 + 8 = 26 → hs share 0.5
 *   rating (0.05·24 − 0.03·20 + 0.06·16) / 60 = 0.026 (round-weighted)
 *   results: win 13-11, loss 7-13, win 13-3 → 2 wins, 1 loss
 */
export const MATCHES: Match[] = [
  match("g1", "2026-01-01T20:00:00.000Z", "de_mirage", [13, 11], { total_kills: 24, total_deaths: 16, total_damage: 2400, total_hs_kills: 12, dpr: 100, kd_ratio: 1.5, leetify_rating: 0.05, multi3k: 2, trade_kill_opportunities: 4, trade_kills_succeed: 2 }),
  match("g2", "2026-01-02T20:00:00.000Z", "de_inferno", [7, 13], { total_kills: 12, total_deaths: 16, total_damage: 1600, total_hs_kills: 6, dpr: 80, kd_ratio: 0.75, leetify_rating: -0.03, trade_kill_opportunities: 4, trade_kills_succeed: 1 }),
  match("g3", "2026-01-03T20:00:00.000Z", "de_mirage", [13, 3], { total_kills: 16, total_deaths: 8, total_damage: 1600, total_hs_kills: 8, dpr: 100, kd_ratio: 2, leetify_rating: 0.06, multi4k: 1 }, "faceit"),
];

const recent = (id: string, finished_at: string, rank: number, rank_type: number): RecentMatch => ({
  id,
  finished_at,
  data_source: "matchmaking",
  outcome: "win",
  rank,
  rank_type,
  map_name: "de_mirage",
  leetify_rating: 0.01,
  score: [13, 5],
  preaim: 9,
  reaction_time_ms: 550,
  accuracy_enemy_spotted: 30,
  accuracy_head: 20,
  spray_accuracy: 40,
});

export function profile(steam64: string): Profile {
  return {
    privacy_mode: "public",
    winrate: 0.55,
    total_matches: 321,
    first_match_date: "2024-01-01T00:00:00.000Z",
    name: steam64 === ME ? "Test Player" : `Player ${steam64.slice(-2)}`,
    bans: [],
    steam64_id: steam64,
    id: `00000000-0000-4000-8000-0000000000${steam64.slice(-2)}`,
    // Wingman has expired (null): get_ranks must fall back to the newest Wingman match below (14).
    ranks: { leetify: 2.6, premier: 13214, faceit: null, faceit_elo: null, wingman: null, renown: 7000, competitive: [{ map_name: "de_mirage", rank: 9 }, { map_name: "de_nuke", rank: 0 }] },
    rating: { aim: 72.5, positioning: 55.1, utility: 48.2, clutch: 0.1618, opening: -0.014, ct_leetify: 0.01, t_leetify: -0.005 },
    stats: { accuracy_head: 11.94, reaction_time_ms: 554, preaim: 9.1 },
    recent_matches: [recent("g3", "2026-01-03T20:00:00.000Z", 13214, 11), recent("w2", "2025-12-01T20:00:00.000Z", 14, 7), recent("w1", "2025-11-01T20:00:00.000Z", 12, 7)],
    recent_teammates: [{ steam64_id: OTHER, recent_matches_count: 5 }],
  };
}
