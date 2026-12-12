/**
 * How to read and present Leetify's numbers.
 *
 * The server passes Leetify's values through unchanged (developer guidelines,
 * section 5), and the units differ between endpoints. These notes tell the
 * assistant how to display them the way the Leetify app does, e.g. a win rate
 * of 0.39 as "39%".
 */

/** Full guide, sent once as part of the server instructions. */
export const UNITS_GUIDE = `How to read and present the numbers (values are passed through unchanged from Leetify; units differ between endpoints):
- Per-match data (get_match_history, get_match, get_last_match, per_match lists) and the "computed" blocks: shares are fractions from 0 to 1. This covers win_share, hs_kill_share and every field named accuracy*, spray_accuracy, *_percentage or *_ratio (except kd_ratio, which is a plain ratio). Multiply by 100 and show as a percentage (accuracy_head 0.056 → 5.6%). reaction_time / avg_reaction_time are seconds (0.67 → 670 ms). preaim is in degrees. dpr is damage per round (ADR). kd_ratio is a plain ratio (1.07).
- Profile data (get_profile, get_lifetime_stats, recent_matches in a profile): winrate is a fraction (0.3929 → 39.3%). The lifetime stats are already percentages from 0 to 100 (accuracy_head 11.94 → 11.94%), except reaction_time_ms (milliseconds), preaim (degrees), *_per_flashbang, *_per_round, flashbang_thrown, flashbang_leading_to_kill, *_avg_duration (seconds) and he_*_damage_avg (damage), which are plain numbers.
- Ratings (get_ratings): aim, positioning and utility are scores from 0 to 100. Show them as plain numbers ("Aim: 72"), never with "%". clutch, opening, ct_leetify, t_leetify and every leetify_rating are Leetify's rating values; show them as returned, without "%".
- Ranks (get_ranks): premier is the CS Rating (e.g. 10538), faceit is the FACEIT level (1-10), faceit_elo the FACEIT Elo, wingman and competitive ranks are CS2 skill groups (1 = Silver I … 18 = Global Elite), renown is Renown's rank value. A rank of null or 0 means unranked.
- Keep Leetify's metric names. Say that totals and averages from a "computed" block were calculated from the listed matches, not provided by Leetify.`;

/** Short reminder for the descriptions of tools that return per-match or computed values. */
export const PER_MATCH_UNITS =
  "Units: win_share, hs_kill_share and fields named accuracy*, *_percentage or *_ratio (not kd_ratio) are 0-1 fractions; show ×100 as %. reaction_time is in seconds.";

/** Short reminder for the descriptions of tools that return profile values. */
export const PROFILE_UNITS =
  "Units: winrate is a 0-1 fraction (show ×100 as %); lifetime stats are already 0-100 percentages; reaction_time_ms is milliseconds; aim/positioning/utility are 0-100 scores, shown without %.";
