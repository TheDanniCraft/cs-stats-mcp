/**
 * Helpers that shape Leetify match data for the tools.
 *
 * Leetify's developer guidelines forbid renaming, rescaling or recalculating
 * their metrics. So:
 *  - values Leetify returns are passed through unchanged, under the API's own
 *    field names and units (fractions stay fractions, seconds stay seconds);
 *  - numbers this server derives itself (totals and averages over several
 *    matches, win/loss from team scores) live in a separate `computed` block
 *    that says so.
 */
import type { Match, MatchPlayerStats } from "./leetify.js";

export type Outcome = "win" | "loss" | "tie";

export const COMPUTED_NOTE =
  "Computed by this server from Leetify's per-match values over the matches listed; not a metric provided by Leetify.";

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

const round = (n: number, d = 4) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const num = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const sum = (xs: PlayerMatch[], f: (m: PlayerMatch) => unknown) => xs.reduce((a, m) => a + num(f(m)), 0);
const avg = (xs: PlayerMatch[], f: (m: PlayerMatch) => unknown) => (xs.length ? sum(xs, f) / xs.length : NaN);

/**
 * Totals and averages over a set of matches. Ratios are formed from totals
 * (e.g. total_damage / rounds_count), the same way Leetify forms them per match.
 * Units follow the API: shares are fractions (0.43), reaction time is seconds.
 */
export function aggregate(ms: PlayerMatch[]) {
  const rounds = sum(ms, (m) => m.me.rounds_count);
  const kills = sum(ms, (m) => m.me.total_kills);
  const deaths = sum(ms, (m) => m.me.total_deaths);
  const hs = sum(ms, (m) => m.me.total_hs_kills);
  const wins = ms.filter((m) => m.outcome === "win").length;
  const losses = ms.filter((m) => m.outcome === "loss").length;
  return {
    note: COMPUTED_NOTE,
    matches: ms.length,
    wins,
    losses,
    ties: ms.length - wins - losses,
    win_share: round(wins / ms.length),
    rounds_count: rounds,
    total_damage: sum(ms, (m) => m.me.total_damage),
    dpr: round(sum(ms, (m) => m.me.total_damage) / rounds, 2),
    total_kills: kills,
    total_deaths: deaths,
    total_assists: sum(ms, (m) => m.me.total_assists),
    kd_ratio: round(deaths ? kills / deaths : kills, 2),
    total_hs_kills: hs,
    hs_kill_share: round(kills ? hs / kills : 0),
    // Weighted by rounds, like Leetify: over a player's last 30 matches this reproduces the
    // profile's ranks.leetify exactly. CT/T averages are left out: the API has no per-side
    // round counts to weight them with (Leetify's own CT/T values are in get_ratings).
    leetify_rating: round(sum(ms, (m) => m.me.leetify_rating * m.me.rounds_count) / rounds),
    avg_accuracy_enemy_spotted: round(avg(ms, (m) => m.me.accuracy_enemy_spotted)),
    avg_accuracy_head: round(avg(ms, (m) => m.me.accuracy_head)),
    avg_reaction_time: round(avg(ms, (m) => m.me.reaction_time)),
    avg_preaim: round(avg(ms, (m) => m.me.preaim), 2),
    multi3k: sum(ms, (m) => m.me.multi3k),
    multi4k: sum(ms, (m) => m.me.multi4k),
    multi5k: sum(ms, (m) => m.me.multi5k),
    mvps: sum(ms, (m) => m.me.mvps),
  };
}

/** Per-map aggregates (computed), most played first. */
export function byMap(ms: PlayerMatch[]) {
  const groups = new Map<string, PlayerMatch[]>();
  for (const m of ms) groups.set(m.match.map_name, [...(groups.get(m.match.map_name) ?? []), m]);
  return [...groups.entries()]
    .map(([map_name, list]) => {
      const a = aggregate(list);
      return {
        map_name,
        matches: a.matches,
        wins: a.wins,
        losses: a.losses,
        ties: a.ties,
        win_share: a.win_share,
        dpr: a.dpr,
        kd_ratio: a.kd_ratio,
        hs_kill_share: a.hs_kill_share,
        leetify_rating: a.leetify_rating,
      };
    })
    .sort((a, b) => b.matches - a.matches);
}

/** One match from the player's view: Leetify's values unchanged, plus the result read from team_scores. */
export function matchLine(m: PlayerMatch) {
  const s = m.me;
  return {
    game_id: m.match.id,
    finished_at: m.match.finished_at,
    data_source: m.match.data_source,
    map_name: m.match.map_name,
    outcome: m.outcome,
    team_score: m.myScore,
    enemy_score: m.enemyScore,
    total_kills: s.total_kills,
    total_deaths: s.total_deaths,
    total_assists: s.total_assists,
    kd_ratio: s.kd_ratio,
    dpr: s.dpr,
    total_hs_kills: s.total_hs_kills,
    accuracy_head: s.accuracy_head,
    leetify_rating: s.leetify_rating,
    ct_leetify_rating: s.ct_leetify_rating,
    t_leetify_rating: s.t_leetify_rating,
  };
}

/** Scoreboard of a whole match, grouped by team. Values unchanged from Leetify. */
export function scoreboard(match: Match) {
  const teams = [...new Set(match.stats.map((s) => s.initial_team_number))].sort();
  return {
    game_id: match.id,
    finished_at: match.finished_at,
    data_source: match.data_source,
    data_source_match_id: match.data_source_match_id,
    map_name: match.map_name,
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
          total_kills: s.total_kills,
          total_deaths: s.total_deaths,
          total_assists: s.total_assists,
          kd_ratio: s.kd_ratio,
          dpr: s.dpr,
          total_hs_kills: s.total_hs_kills,
          leetify_rating: s.leetify_rating,
          mvps: s.mvps,
        })),
    })),
  };
}
