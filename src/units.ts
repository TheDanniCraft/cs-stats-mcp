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
- Per-match data (get_match_history, get_match, get_last_match, per_match lists) and the "computed" blocks: shares are fractions from 0 to 1. This covers win_share, hs_kill_share and every field named accuracy*, spray_accuracy, *_percentage or *_ratio (except kd_ratio, which is a plain ratio). Multiply by 100 and show as a percentage (accuracy_head 0.056 → 5.6%). reaction_time / avg_reaction_time are seconds; Leetify calls this "Time to Damage" and shows it in ms (0.67 → 670ms). preaim is in degrees. dpr is what the Leetify app calls "ADR" (shown like "84.14 HP"). hs_kill_share corresponds to the app's "HS Kill %". kd_ratio is a plain ratio (1.07).
- Profile data (get_profile, get_lifetime_stats, recent_matches in a profile): winrate is a fraction (0.3929 → 39.3%). The lifetime stats are already percentages from 0 to 100 (accuracy_head 11.94 → 11.94%), except reaction_time_ms ("Time to Damage", milliseconds, shown like "554ms"), preaim (degrees), *_per_flashbang, *_per_round, flashbang_thrown, flashbang_leading_to_kill, *_avg_duration (seconds) and he_*_damage_avg (damage), which are plain numbers.
- Leetify Rating: per-match leetify_rating, ct_leetify_rating, t_leetify_rating, the computed (round-weighted) leetify_rating, and clutch, opening, ct_leetify and t_leetify from get_ratings are raw values. The Leetify app shows them multiplied by 100 with a sign and two decimals (0.166 → "+16.60", -0.014 → "-1.40"; clutch 0.0967 → "Clutching +9.67", opening -0.014 → "Opening rating -1.40"). The profile's ranks.leetify is already on that display scale (0.78 → "+0.78"), do not multiply it.
- Ratings (get_ratings): aim, positioning and utility are scores from 0 to 100. Show them as plain numbers ("Aim: 72"), never with "%".
- Ranks (get_ranks): premier is the CS Rating, shown with a thousands separator ("13,214"). faceit is the FACEIT level, faceit_elo the Elo ("FACEIT Level 4, 945 Elo"). wingman and competitive (per map) are CS2 skill groups; show the name: 1 Silver I, 2 Silver II, 3 Silver III, 4 Silver IV, 5 Silver Elite, 6 Silver Elite Master, 7 Gold Nova I, 8 Gold Nova II, 9 Gold Nova III, 10 Gold Nova Master, 11 Master Guardian I, 12 Master Guardian II, 13 Master Guardian Elite, 14 Distinguished Master Guardian, 15 Legendary Eagle, 16 Legendary Eagle Master, 17 Supreme Master First Class, 18 The Global Elite. renown is Renown's rank value. null or 0 means no rank in the current season (not played yet, or expired), not "never ranked": get_ranks then fills "rank" from the player's most recent match of that mode. Present the values in "rank" as the player's ranks, without dates or caveats: a rank only changes when its mode is played. A value in "rank" may also be a rank name from Leetify (e.g. "Distinguished Master Guardian", "FACEIT Level 4"): show it as it is. "best_all_time" (unofficial tools only) is the best rank ever per mode; present it as the player's best/peak rank. Only if a value in "rank" is null is no rank known; then point to "Rank History" in the Leetify app. faceit_elo can be present while faceit (the level) is null.
- Keep Leetify's metric names. Say that totals and averages from a "computed" block were calculated from the listed matches, not provided by Leetify.`;

/** Short reminder for the descriptions of tools that return per-match or computed values. */
export const PER_MATCH_UNITS =
  `Units: win_share, hs_kill_share and fields named accuracy*, *_percentage or *_ratio (not kd_ratio) are 0-1 fractions; show ×100 as %. reaction_time ("Time to Damage") is in seconds, show in ms. leetify_rating values are raw: show ×100 with sign ("+16.60").`;

/** Short reminder for the descriptions of tools that return profile values. */
export const PROFILE_UNITS =
  `Units: winrate is a 0-1 fraction (show ×100 as %); lifetime stats are already 0-100 percentages; reaction_time_ms is "Time to Damage" in ms; aim/positioning/utility are 0-100 scores, shown without %; clutch/opening/ct_leetify/t_leetify are raw (show ×100 with sign), ranks.leetify is already display scale.`;
