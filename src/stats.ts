/**
 * Turns raw Leetify match data into the small, LLM-friendly numbers the
 * convenience tools return (ADR, K/D, HS%, win rate, per-map breakdowns…).
 */
import type { Match, MatchPlayerStats } from "./leetify.js";

export type Outcome = "win" | "loss" | "tie";

/** A match seen from one player's perspective. */
export interface PlayerMatch {
  match: Match;
  me: MatchPlayerStats;
  outcome: Outcome;
  myScore: number;
  enemyScore: number;
}

export function forPlayer(matches: Match[], steam64: string): PlayerMatch[] {
  const out: PlayerMatch[] = [];
  for (const match of matches) {
    const me = match.stats.find((s) => s.steam64_id === steam64);
    if (!me) continue;
    const mine = match.team_scores.find((t) => t.team_number === me.initial_team_number)?.score ?? me.rounds_won;
    const theirs = match.team_scores.find((t) => t.team_number !== me.initial_team_number)?.score ?? me.rounds_lost;
    out.push({ match, me, myScore: mine, enemyScore: theirs, outcome: mine > theirs ? "win" : mine < theirs ? "loss" : "tie" });
  }
  // Newest first.
  return out.sort((a, b) => b.match.finished_at.localeCompare(a.match.finished_at));
}

const round = (n: number, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const sum = (xs: PlayerMatch[], f: (m: PlayerMatch) => number) => xs.reduce((a, m) => a + (Number(f(m)) || 0), 0);
const avg = (xs: PlayerMatch[], f: (m: PlayerMatch) => number) => (xs.length ? sum(xs, f) / xs.length : NaN);

/** Aggregated numbers over a set of matches. Ratios are weighted by rounds/kills, not averaged per match. */
export function summarize(ms: PlayerMatch[]) {
  const rounds = sum(ms, (m) => m.me.rounds_count);
  const kills = sum(ms, (m) => m.me.total_kills);
  const deaths = sum(ms, (m) => m.me.total_deaths);
  const wins = ms.filter((m) => m.outcome === "win").length;
  const losses = ms.filter((m) => m.outcome === "loss").length;
  return {
    matches: ms.length,
    wins,
    losses,
    ties: ms.length - wins - losses,
    win_rate_percent: round((wins / ms.length) * 100, 1),
    rounds,
    adr: round(sum(ms, (m) => m.me.total_damage) / rounds, 1),
    kills,
    deaths,
    assists: sum(ms, (m) => m.me.total_assists),
    kd_ratio: round(deaths ? kills / deaths : kills),
    kills_per_round: round(kills / rounds),
    headshot_kill_percent: round((sum(ms, (m) => m.me.total_hs_kills) / kills) * 100, 1),
    avg_leetify_rating: round(avg(ms, (m) => m.me.leetify_rating), 4),
    avg_ct_leetify_rating: round(avg(ms, (m) => m.me.ct_leetify_rating), 4),
    avg_t_leetify_rating: round(avg(ms, (m) => m.me.t_leetify_rating), 4),
    // Per-match accuracy values are fractions (0.43), unlike the profile's percentages.
    avg_accuracy_enemy_spotted_percent: round(avg(ms, (m) => Number(m.me.accuracy_enemy_spotted) * 100), 1),
    avg_head_accuracy_percent: round(avg(ms, (m) => Number(m.me.accuracy_head) * 100), 1),
    avg_reaction_time_ms: round(avg(ms, (m) => Number(m.me.reaction_time) * 1000), 0),
    avg_preaim_degrees: round(avg(ms, (m) => Number(m.me.preaim)), 1),
    multi_kills: {
      "3k": sum(ms, (m) => m.me.multi3k),
      "4k": sum(ms, (m) => m.me.multi4k),
      "5k": sum(ms, (m) => m.me.multi5k),
    },
    mvps: sum(ms, (m) => m.me.mvps),
  };
}

export function byMap(ms: PlayerMatch[]) {
  const groups = new Map<string, PlayerMatch[]>();
  for (const m of ms) groups.set(m.match.map_name, [...(groups.get(m.match.map_name) ?? []), m]);
  return [...groups.entries()]
    .map(([map, list]) => {
      const s = summarize(list);
      return {
        map,
        matches: s.matches,
        wins: s.wins,
        losses: s.losses,
        ties: s.ties,
        win_rate_percent: s.win_rate_percent,
        adr: s.adr,
        kd_ratio: s.kd_ratio,
        headshot_kill_percent: s.headshot_kill_percent,
        avg_leetify_rating: s.avg_leetify_rating,
      };
    })
    .sort((a, b) => b.matches - a.matches);
}

/** One-line view of a match for lists. */
export function matchLine(m: PlayerMatch) {
  return {
    game_id: m.match.id,
    finished_at: m.match.finished_at,
    data_source: m.match.data_source,
    map: m.match.map_name,
    outcome: m.outcome,
    score: `${m.myScore}:${m.enemyScore}`,
    kills: m.me.total_kills,
    deaths: m.me.total_deaths,
    assists: m.me.total_assists,
    adr: round(m.me.dpr, 1),
    headshot_kill_percent: round(m.me.total_kills ? (m.me.total_hs_kills / m.me.total_kills) * 100 : 0, 1),
    leetify_rating: round(m.me.leetify_rating, 4),
  };
}

/** Scoreboard of a whole match, grouped by team. */
export function scoreboard(match: Match) {
  const teams = [...new Set(match.stats.map((s) => s.initial_team_number))].sort();
  return {
    game_id: match.id,
    finished_at: match.finished_at,
    data_source: match.data_source,
    data_source_match_id: match.data_source_match_id,
    map: match.map_name,
    has_banned_player: match.has_banned_player,
    replay_url: match.replay_url,
    teams: teams.map((team) => ({
      team_number: team,
      score: match.team_scores.find((t) => t.team_number === team)?.score ?? null,
      players: match.stats
        .filter((s) => s.initial_team_number === team)
        .sort((a, b) => b.leetify_rating - a.leetify_rating)
        .map((s) => ({
          steam64_id: s.steam64_id,
          name: s.name,
          kills: s.total_kills,
          deaths: s.total_deaths,
          assists: s.total_assists,
          adr: round(s.dpr, 1),
          headshot_kill_percent: round(s.total_kills ? (s.total_hs_kills / s.total_kills) * 100 : 0, 1),
          leetify_rating: round(s.leetify_rating, 4),
          mvps: s.mvps,
        })),
    })),
  };
}
