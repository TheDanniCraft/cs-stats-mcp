# cs-stats-mcp

An [MCP](https://modelcontextprotocol.io) server for the [Leetify](https://leetify.com) public CS2 API. Ask your AI assistant things like *"What was my ADR over the last 10 games?"*, *"What's my best map?"* or *"Compare me with my duo partner"*.

- **24 tools on the official API**: one per Leetify endpoint for complete data, plus small focused tools (`get_adr`, `get_kd`, `get_map_stats`, `get_aim_stats`, …) that answer the usual questions in a few hundred tokens.
- **49 more, opt-in, on Leetify's internal API** (unofficial, see [below](#unofficial-tools-opt-in)): best ranks of all time, platform overview (FACEIT Elo, Steam level, party sizes), crosshair settings with share code, 30-match form with the Leetify Rating split by situation, Premier seasons, personal records, crosshair placement vs. average, win chances and premades per match, round-by-round recaps from the 2D replay (who went where as callouts, kills, damage, grenades with thrower, the bomb), the raw replay frame by frame in world coordinates with every map's callout areas, the Leetify Rating per round, duels per opponent, clutches, opening duels, HLTV rating, highlights, leaderboards, quarterly progress reports and annual recaps and, with a Leetify login on your personal instance, the app's filters (CT/T, economy, played with, labels…), spray control against the ideal path, period comparisons, per-weapon aim, bombsite and flash stats, kills and deaths per callout (Mid, A Site…), pro flash lineups, per-weapon accuracy and spray trends, round-by-round kill timelines, the post-match journal (Pro), clubs, focus areas with your trend in each, opening/trade/clutch trends per side, your achievement collection, head-to-head with another player, a match vs. your own average, and play sessions, every match you ever played, your rank after each of them, and small per-season match lists (Premier, FACEIT) for widgets.
- **No modes to pick**: set your key and Steam64 ID and it's yours; set only a key for a team or friend group sharing one instance; set neither for an open endpoint where everyone brings their own key. Without a configured player, each user says who they are once per session with `set_context`.
- **stdio and HTTP**: run it locally via `npx`, or self-host it as a Streamable HTTP endpoint (Docker, Coolify, MetaMCP…).

**Data Provided by [Leetify](https://leetify.com/).** This is an unofficial community project, not affiliated with, sponsored or endorsed by Leetify. Use of the Leetify API is subject to Leetify's Developer Guidelines (linked from the [API documentation](https://api-public-docs.cs-prod.leetify.com/)).

## Requirements

- Node.js 20+ (or Docker)
- A Leetify API key. Register an application at <https://leetify.com/app/developer>.
- Your Steam64 ID (17 digits, starts with `7656119`) or your Steam custom URL name (the `name` in `steamcommunity.com/id/name`).

## Quick start (stdio)

### Claude Code

```bash
claude mcp add cs-stats \
  -e LEETIFY_API_KEY=your-key \
  -e LEETIFY_STEAM64_ID=7656119XXXXXXXXXX \
  -- npx -y cs-stats-mcp
```

### Claude Desktop / Cursor / any MCP client

```json
{
  "mcpServers": {
    "cs-stats": {
      "command": "npx",
      "args": ["-y", "cs-stats-mcp"],
      "env": {
        "LEETIFY_API_KEY": "your-key",
        "LEETIFY_STEAM64_ID": "7656119XXXXXXXXXX"
      }
    }
  }
}
```

The latest code from GitHub (unreleased) works too: `npx -y github:TheDanniCraft/cs-stats-mcp`.

## Self-hosting (HTTP)

The server exposes the MCP Streamable HTTP transport at `/mcp` and a health check at `GET /health`. Connections are sessions (`Mcp-Session-Id`): each client gets its own server instance, so what it sets with `set_context` stays in memory for that session only. Idle sessions are dropped after 30 minutes.

```bash
cp .env.example .env   # fill in LEETIFY_API_KEY, LEETIFY_STEAM64_ID, MCP_AUTH_TOKEN
docker compose up -d --build
```

Without Docker:

```bash
MCP_TRANSPORT=http PORT=3000 MCP_AUTH_TOKEN=... LEETIFY_API_KEY=... npx -y cs-stats-mcp
```

Put a reverse proxy with HTTPS in front of it (Coolify, Caddy, Traefik…). Clients connect to `https://your-host/mcp`. Credentials can go in headers or, for clients that can't set headers (e.g. custom connectors in ChatGPT or Claude.ai), in the URL:

| | Header | or URL parameter |
|---|---|---|
| `MCP_AUTH_TOKEN`, if set | `Authorization: Bearer <token>` | `?token=<token>` |
| Leetify key (required if the server has none, optional otherwise) | `X-Leetify-Api-Key: <key>` | `?leetify_key=<key>` |

Example: `https://your-host/mcp?leetify_key=abc123`. Both ways are encrypted over HTTPS. Headers are preferable where possible: URLs tend to end up in proxy access logs and in the client's settings in plain text. This server itself never logs URLs or keys.

**Coolify**: create an application from this repository with the *Dockerfile* build pack, set port `3000`, and add the environment variables. **MetaMCP**: add a server of type *Streamable HTTP* with the URL above and the bearer token.

## Setups

There is no mode switch: the server adapts to which of `LEETIFY_API_KEY` and `LEETIFY_STEAM64_ID` you set.

| `LEETIFY_API_KEY` | `LEETIFY_STEAM64_ID` | Typical use | Behaviour |
|---|---|---|---|
| set | set | Just you (`npx`, or your private instance) | Your key, and you are "me". `set_context` isn't offered. |
| set | – | A team or friend group sharing one instance | One shared key; each person says who they are once per session with `set_context`. Protect it with `MCP_AUTH_TOKEN`. |
| – | – | An open endpoint (HTTP only) | Every client brings its own key (header or URL, see above) and uses `set_context`. |

A key sent by a client always takes precedence over the server's. Every Leetify key reads the same public data, so this changes nothing about what can be seen; it only moves that client's requests onto its own rate limit. `set_context` takes the slug of the user's Steam custom URL (the `name` in `steamcommunity.com/id/name`) or, if they have none, their Steam64 ID; it lives in memory for that session only. Until it is called, a tool without `player` returns an error that tells the assistant to ask the user. The Leetify API itself has no "me" endpoint: keys belong to an application, not to a player.

`LEETIFY_ALLOW_OTHER_PLAYERS=false` (with `LEETIFY_STEAM64_ID`) restricts lookups to that one player.

Leetify limits each API key to **60 requests per minute and 10,000 per day**. Some tools make several requests (e.g. `compare_players`, `get_recent_teammates`), so a shared key suits a small group; members who hit the limit can send their own key. Responses are cached in memory (`LEETIFY_CACHE_TTL_SECONDS`).

## Configuration

| Variable | Default | Description |
|---|---|---|
| `LEETIFY_API_KEY` | – | Leetify API key, used for clients that don't send their own. Required for stdio; without it (HTTP only) clients must send theirs. See [Setups](#setups). |
| `LEETIFY_STEAM64_ID` | – | The player who is "me" (Steam64 ID or Steam custom URL name). Without it, `set_context` is offered. |
| `LEETIFY_ALLOW_OTHER_PLAYERS` | `true` | `false` restricts lookups to `LEETIFY_STEAM64_ID`. |
| `LEETIFY_CACHE_TTL_SECONDS` | `60` | In-memory cache for Leetify responses, max `28800` (8 h, per Leetify's guidelines). `0` disables it. Nothing is ever written to disk. |
| `LEETIFY_TIMEOUT_MS` | `15000` | Timeout per Leetify request. |
| `LEETIFY_API_BASE_URL` | `https://api-public.cs-prod.leetify.com` | API base URL. |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (also `--http` / `--transport=http`). |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | HTTP bind address. |
| `PORT` | `3000` | HTTP port. |
| `MCP_AUTH_TOKEN` | – | Token required on `/mcp` (Bearer header or `?token=`). Strongly recommended whenever `LEETIFY_API_KEY` is set. |
| `LEETIFY_UNOFFICIAL` | `false` | `true` turns on the [unofficial tools](#unofficial-tools-opt-in) on Leetify's internal API. |
| `LEETIFY_SESSION_TOKEN` | – | Token of a logged-in leetify.com session, for the login tools. Needs `LEETIFY_UNOFFICIAL=true` and `LEETIFY_STEAM64_ID` (the same player). |
| `CS2_CALLOUTS_URL` | awpy-data, latest release | Where `get_position_stats`, `get_pro_flashes` and `get_round_recap` get the CS2 callout volumes from; `off` turns the names off. |
| `CS2_MAP_DATA_URL` | awpy-data, latest release | Where `get_round_recap` gets Valve's radar data per map (`map_data.json`) from; `off` leaves it out, and the radar position is then worked out from the data. |
| `CS2_NAVMESH_URL` | awpy-data, latest release | Where `get_round_recap` gets the CS2 navigation meshes from (a zip of `<map>.nav` files); only used for maps without radar data; `off` leaves them out, and place names on such maps are then only accurate to some tens of units. |
| `LEETIFY_INTERNAL_BASE_URL` | `https://api.cs-prod.leetify.com` | Base URL of Leetify's internal API. |
| `FACEIT_ELO_DB` | – | Path of a SQLite file; set, it turns on the [FACEIT Elo tracking](#faceit-elo-tracking-opt-in). Needs Node.js 22.13+. |
| `FACEIT_ELO_POLL_MINUTES` | `60` | How often the server checks the configured player's FACEIT Elo in the background (with `FACEIT_ELO_DB`); `0` turns the check off, otherwise at least `5`. |

## Tools

Every `player` argument accepts a Steam64 ID, a Leetify user ID, a Steam or Leetify profile URL, or a Steam custom URL name (`steamcommunity.com/id/name` or just `name`; this is the custom URL, not the display name). Custom URLs are resolved through Steam's public profile page, so no Steam API key is needed. It is always optional: left out, the tool uses "me" (`LEETIFY_STEAM64_ID`, or whoever was set with `set_context`). Tools over recent matches take `matches` (1-100), and most take `map` (e.g. `mirage`) and `data_source` (e.g. `matchmaking`, `faceit`) filters.

### Endpoints

| Tool | Leetify endpoint | Returns |
|---|---|---|
| `get_profile` | `GET /v3/profile` | Name, privacy, win rate, bans, ranks, skill ratings, lifetime averages, recent teammates (recent matches on request). |
| `get_match_history` | `GET /v3/profile/matches` | Last matches as compact lines, or all ~60 stats per match with `full: true`. |
| `get_match` | `GET /v2/matches/{gameId}` | Scoreboard of both teams, or the raw match with `full: true`. |
| `get_match_by_source` | `GET /v2/matches/{source}/{id}` | Same, looked up by e.g. a FACEIT match ID. |
| `validate_api_key` | `GET /api-key/validate` | Whether the key works, where it comes from (server or client), and who "me" is. |

### Focused tools

| Tool | Answers |
|---|---|
| `set_context` | Sets who "me" is for this session (Steam custom URL slug, or Steam64 ID). Only offered when no `LEETIFY_STEAM64_ID` is configured. |
| `get_adr` | Damage per round (`dpr`, i.e. ADR) per match, plus the computed value over all listed matches. |
| `get_kd` | K/D ratio, kills, deaths, assists, kills per round. |
| `get_headshot_rate` | Headshot kills and head accuracy per match, plus the computed headshot kill share. |
| `get_win_rate` | Result of each match, plus computed wins, losses and win share. |
| `get_leetify_rating` | Leetify Rating per match (CT and T side too), plus the round-weighted rating over all listed matches. |
| `get_ratings` | Aim, positioning, utility, clutch, opening ratings. |
| `get_ranks` | Premier, FACEIT, Wingman, Renown, Competitive per map, with the rank from the last match of a mode as fallback when the current one has expired. |
| `get_rank_history` | Rank in each of the last 100 matches (Premier CS Rating, Competitive and Wingman skill groups). |
| `get_lifetime_stats` | Leetify's long-term averages (reaction time, preaim, spray, counter-strafing, utility, trades…). |
| `get_stats_summary` | Computed recent form in one call: all of the above plus a per-map breakdown. |
| `get_map_stats` | Computed per-map breakdown: matches, win share, dpr, K/D, headshot share, Leetify Rating. |
| `get_last_match` | Your line of the latest match plus the full scoreboard. |
| `compare_players` | Ranks, ratings and recent form of up to 5 players side by side (a single player is compared with you). |
| `get_recent_teammates` | Who you've played with most, with names and Premier rating. |
| `get_utility_stats` | Flashes (enemies/teammates flashed, blind duration, flash kills and assists), HE damage, molotovs, smokes, unused utility on death: per match, totals, and Leetify's lifetime averages. |
| `get_aim_stats` | Shots and hits, accuracy (spotted, head), spray accuracy, counter-strafing, crosshair placement (preaim), Time to Damage: per match, totals, lifetime. |
| `get_trade_stats` | Trade kills and traded deaths (chances, attempts, successes): per match, totals, lifetime. |
| `get_opening_duel_stats` | Opening duel success and aggression per side (CT/T) and the opening rating. |

### Unofficial tools (opt-in)

> **Read this first.** These tools use the internal API of the leetify.com web app and browser extension (`api.cs-prod.leetify.com`), not Leetify's public API. It is undocumented, not meant for third parties, and can change or disappear at any time; the tools then stop working until this package is updated. Leetify's [Terms of Service](https://leetify.com/terms-of-service) don't mention API use explicitly, but they let Leetify decide what counts as abuse of its service and close accounts for it. Turning these tools on is your decision and your risk, especially with a session token, which acts as your Leetify account.

They are **off by default**. Turned off, they are still listed (marked "turned off"), so you can see what exists; calling one returns a short explanation of how to turn it on instead of data. `validate_api_key` shows what is on.

**`LEETIFY_UNOFFICIAL=true`**, no login needed:

| Tool | Answers |
|---|---|
| `get_skill_breakdown` | What's behind the Aim and Utility ratings, against the average player: accuracy, headshot accuracy, counter-strafing, crosshair placement (e.g. 12.34° vs 9.15°), spray, Time to Damage, flash and HE values, unused utility. Plus all ratings including utility quality and quantity. |
| `get_match_details` | A match as Leetify's match page shows it: win chances before the match, team average ranks, premades (parties), each player's rank before and after, and per player HLTV rating, KAST, first bullet accuracy, time to kill, opening duels, trades; FACEIT/Esplay/GamersClub/Perfect World/Renown data where present; per-round data on request.; players banned after the match and the match share code |
| `get_match_clutches` | Every clutch of a match: round, 1vX, won or lost, kills. |
| `get_match_opening_duels` | Every opening duel of a match: who killed whom, weapon, time, traded, round won; plus per player attempts, success, traded rate and how often the round was won after it. |
| `get_round_recap` | One round from Leetify's 2D replay: every player's buy, their path as callouts with times and where they looked ("Heaven 0:05-0:25, watching Connector"), their shooting (bursts with weapon, direction and kills), every kill with weapon and where both stood, damage that didn't kill (who, what, how much), trades and trade attempts, every smoke/flash/HE/molotov with thrower, from where, where it was aimed, where it went off and whom it blinded, every buy, drop and pickup of equipment (whose weapon, what was swapped for it), the bomb (spawned with, dropped, picked up, plant attempts, planted, each defuse attempt with time left and whether a kit would have made it, exploded). Each recap comes with a short guide for the AI (`how_to_read`: trades, defuse times, how to tell a round without guessing intentions). Without a round: all rounds with winner, reason and score. |
| `get_round_frames` | One round from Leetify's 2D replay, raw and frame by frame (up to about 32 per second) in CS2 world coordinates: every player's position, view direction, health, armor, money, weapon, inventory, bomb/kit, blindness and defusing; kills with where the victim fell; shots; every grenade's flight; smokes, flashes, HEs, decoys; the burning area of molotovs over time; the dropped and planted bomb. Uninterpreted (only radar pixels converted to world coordinates); thin it out with `per_second`, `from_s`/`to_s`, `player` and `include`. |
| `get_map_callouts` | Every callout of a CS2 map as an area in world coordinates (outline from above and height range) plus the radar's origin and scale, so the AI can name the places in `get_round_frames` itself. |
| `get_match_rating_breakdown` | A player's Leetify Rating round by round, split into opening duels, trades, mid-round K/D, clutches, afterplants…, with side and result, and how consistent the match was. |
| `get_match_duels` | Head-to-head inside a match: per opponent kills, deaths, damage, shots and hits, accuracy, reaction time, kills by weapon type. |
| `get_rating_trend` | Per match: HLTV rating, Leetify Rating, aim/utility/positioning, rank and rank change (one request for up to 100 matches). |
| `get_highlights` | The player's highlight clips (e.g. "ACE on Mirage") with video and preview links. |
| `get_all_time_teammates` | Everyone the player has played with, of all time, with matches and win rate together. |
| `get_premier_leaderboard` | Valve's official Premier leaderboard (worldwide or per region), or Leetify's top 50. |
| `get_progress_reports` | Which quarterly progress reports and annual recaps Leetify has for the player. |
| `get_progress_report` | A quarterly report: matches and win/loss vs the previous quarter, rank progression per mode, skill identity, biggest stat changes, maps, friends, top highlights. |
| `get_player_overview` | The profile side panel: matches per platform (Valve, FACEIT with nickname and Elo), Steam account level, bans, latest and best rank per mode and map, how often recently solo or in a 2-5 stack, Leetify Pro, operation progress. |
| `get_crosshair` | Current crosshair settings (style, size, gap, color, outline…) with Leetify's share code, and earlier crosshairs. |
| `get_recent_form` | The last 30 5v5 matches (with the login also only FACEIT, Premier, Competitive, Wingman…): Leetify Rating and what it is made of (opening duels, trades, clutches, retakes, mid-round K/D…), aim and utility ratings, accuracy, reaction time, crosshair placement, utility use, best stats with percentiles; win rate and rating per map over 100 matches. |
| `get_seasons` | Every Premier season: matches, win rate, K/D, lowest and highest rank per mode and map; highest rank per day, week or month of the last three months, the last twelve months or all time (`range`). |
| `get_personal_bests` | About 50 Leetify records (most kills, best ADR, best aim rating, win streak, sniper kills…) with the match each happened in. |
| `get_annual_recap` | The stats part of Leetify's yearly recap (newest by default): matches, kills, clutches, opening duels, weapons, utility, ranks, maps. Leetify changes the layout every year, so the sections are passed on as they come; chat, achievements, awards and the like are left out. |

They also extend existing tools: `get_ranks` fills ranks the public API leaves empty (also beyond the last 100 matches), takes FACEIT level and Elo from Leetify's fresher data, and adds `best_all_time` (peak rank per mode); `get_ratings` adds utility quality and quantity; `get_rank_history` adds the rank change of every match.

**Plus `LEETIFY_SESSION_TOKEN`**, the login tools. They read the private data of the account the token belongs to, so they **only run on a personal instance**: `LEETIFY_STEAM64_ID` must be set and be the token's account (the server checks this). Shared instances without a fixed player never offer them; they are listed as off there.

All stats tools below take the app's filters: `side` (CT/T), `economy` (pistol, eco, semi-eco, semi-buy, full buy), `data_sources`, `maps`, `played_with` (friends) and `labels` (your match labels).

| Tool | Answers |
|---|---|
| `get_filtered_stats` | The app's stats with its filters: side (CT/T), round economy (pistol, eco, semi-eco, semi-buy, full buy), platforms, maps, matches played with certain friends. Current vs previous period (30 matches each): win rate, K/D, ADR, HLTV rating, Leetify Rating, multi-kills, trades. |
| `get_round_situations` | Clutches 1v1 to 1v5 (win %, kills, saves, clutch rating), 5v4/4v5 rounds won, opening duels (attempts, success, traded, best weapon) and opening rating per side. Same filters. |
| `get_map_overview` | Per map: games, win %, CT and T round win %, change from the previous period. Same filters. |
| `get_map_details` | One map in depth: bombsite take/hold/retake/after-plant attempts and success per site, kills and deaths per side with the average distance to the enemy, CT/T win rates. |
| `get_position_stats` | Where on a map you get your kills and die, per callout and side (e.g. "most kills as CT from Catwalk, most deaths on A Site"): kills, deaths, K/D and duel distance per spot, and where the enemies stood. Callouts are CS2's own place names, see below. |
| `get_pro_flashes` | How professional players flash on a map: their most-used landing spots per side, how well each works, where they throw from with position and view angles (a lineup to practise), and pro averages to compare your flashes with. |
| `get_stat_details` | One aim stat (accuracy, head accuracy, accuracy when spotted, spray accuracy, counter-strafing) per weapon, current vs previous period, as Leetify computes it. |
| `get_match_kill_timeline` | Kills of every player round by round in one match, with the multi-kill rounds. |
| `get_match_journal` | Your post-match journal for a match (needs Leetify Pro): your answers to Leetify's self-assessment prompts, open prompts and your streak. |
| `get_flash_stats` | Your flashbangs on a map: enemies and teammates blinded, blind time, flashes that hit nobody, assists, after-plant flashes; how often you got blinded and by whom. |
| `get_spray_control` | AK-47, M4A4, M4A1-S and every other weapon Leetify has spray data for (Galil, FAMAS, SMGs, Negev): Leetify's ideal spray path per bullet next to yours, the deviation per bullet and per phase (1-10, 11-20, 21-30) and relative to the recoil, so the assistant can say where the spray drifts. |
| `get_period_comparison` | Aim and utility (aim rating, crosshair placement, Time to Damage, time to kill, first bullet and spray accuracy, counter-strafing, wasted ammo, KAST, flashes, HE, unused utility) in two periods side by side, by default Leetify's, or any dates (e.g. before/after a sensitivity change). |
| `get_weapon_stats` | Aim per weapon over the last 100 matches: accuracy, headshot and spray accuracy, counter-strafing, crosshair placement, Time to Damage. |
| `get_gear` | A player's in-game gear as Leetify's profile shows it (current and earlier items); private gear gives an error. |
| `get_match_replay` | Download link of a match's demo on Valve's replay server (Valve deletes them after a few weeks). |
| `get_head_to_head` | How often you played with and against another player, and how many of those you won. |
| `get_match_vs_average` | One of your matches next to your usual level: the stats that stood out (vs. your average, best in match or team), achievements, and rating, aim, utility, ADR and kills against your last 30 matches. |
| `get_club` | Your Leetify clubs (with average rating and win rate) and one club in detail: members and ranks, the week's leaderboard (Leetify Rating, aim, utility, Premier rating, matches, kills, trade kills, enemies flashed) with your place, the club's records per stat and map, and the club's map stats. |
| `get_focus_areas` | The skills Leetify suggests improving, with your score, goal score and importance, your goal rank, aim/utility/positioning against your goal, how consistent your rating is, and per weak skill whether you got better: your last 20 matches against the 80 before (on the area's map for map areas). |
| `get_duel_trends` | Opening duels (overall, CT, T), trades, clutches and round win rates per side: your last 20 matches against the 80 before. |
| `get_achievements` | Your Leetify achievement collection (~60 types: aces, 1vX wins, ninja defuses, god flashes, win streaks…), best one per type with its tier and how often you got each tier. |
| `search_players` | Find players by name, as in the app's search bar. |
| `get_account_match_history` | The app's match list (about 120 matches) with rank changes and HLTV rating. |
| `get_all_matches` | Every match of your account, back to the first one and in every mode (Premier, Competitive, Wingman, FACEIT, Rush, uploaded demos…), with the same values per match as `get_account_match_history` (score, kills, deaths, damage, ADR, HLTV and Leetify Rating, rank and rank change…), plus the matches Leetify could not process. Works without arguments (then: all matches as JSON, about 2 MB for 2,700 matches: fine for programs, too large for a language model). For language models: `format: "table"` (column names once, then one row of values per match; `fields` picks the columns) and `limit`/`offset` to page (about 250 matches per call). Filters: date, platform, map. The server pages backwards through Leetify's match list (about 12 s for 2,700 matches the first time) and keeps finished matches in memory, so later calls take under a second. |
| `get_rank_progression` | Your rank after every ranked match since your first one: Premier CS Rating, Competitive skill group per map, Wingman skill group, FACEIT level, each with its name, the change the match brought and the `game_id`. Works without arguments; `modes`, dates, `format: "table"` and paging as for `get_all_matches` (about 300 entries per call for language models). Leetify has no FACEIT Elo per match: see `get_faceit_elo_history`. |
| `get_premier_season_matches` | The Premier matches of the current Premier season, one short line each: date, map, CS Rating (`null` during placement matches), its change, result, kills, deaths, Leetify Rating, `game_id`. Made for widgets and clients that can only fetch without arguments (about 50 KB for a season). The season comes from Leetify; `season` picks an older one. |
| `get_faceit_season_matches` | The FACEIT matches of the current FACEIT season, the same short lines with the FACEIT level. FACEIT's APIs give no season dates, so the season starts at the newer of: a start stored with `import_faceit_elo` (`season_dates`), and a level reset the server sees in the matches (the first match without a level after one with a level). With neither, about the last season's length; a `hint` says when the dates may be out of date. |
| `get_sessions` | Your play sessions (matches played back to back): duration, wins/losses, the matches, and the rank change and rating of everyone in the session. |

Looking at other players' filtered stats is a Leetify Pro feature ("spectating") and isn't supported.

**Callouts.** Leetify only gives positions (coordinates). `get_position_stats` names them with CS2's own place names, the ones the game shows next to a player's name. They come from Valve's map files, extracted per CS2 version by the open-source [awpy](https://github.com/pnxenopoulos/awpy-data) project. The server downloads that file (about 150 KB, all maps) from awpy-data's latest GitHub release on first use and keeps it for a day; it is not part of this package. Without it, the positions are listed as unknown. `get_round_recap` gets positions in radar pixels from Leetify's 2D replay. They are converted to world positions with Valve's radar data of the map (origin and scale of the in-game radar, from the game files, published by awpy-data as `map_data.json`, a few KB): Leetify converts with the same values, so this is exact. For maps that file doesn't have (or another map version), the radar's position is worked out from the data: the round-start positions are laid over the spawn volumes, a search nearby picks the position that puts the most player positions inside a callout volume, and the map's navigation mesh (its walkable floor with heights; only the one map's file, about 250 KB, is read from awpy-data's zip) pins it down to about 15 game units. Callouts are 3D volumes, so stacked places (a tunnel under a walkway) are told apart by height; checked against the place names CS2 itself records in a match demo, they agree for 97 % of positions. Maps without callout data get no place names. Where a round's positions fit nowhere (e.g. a newer map version), the recap leaves place names out rather than naming wrong ones. Where players look (`watching`, `toward`) follows their view direction along a 2D line of sight, so it ignores smaller walls and boxes; at kills it points at the victim's place about nine times in ten.

**Getting the session token.** Log in on leetify.com, open the browser's developer tools (F12), go to *Network*, reload, click any request to `api.cs-prod.leetify.com` (e.g. `myself`) and copy the value of its `Authorization` request header without the word `Bearer`. On a phone without developer tools, an app or bookmarklet that records network traffic (a HAR file) works too. Treat the token like a password: it gives full access to your Leetify account. It has no expiry date (a JWT without `exp`; a token issued 11 days earlier still worked after a new login), and there is no refresh flow to follow. If Leetify ever rejects it, the tools say so and you copy a new one. The server only sends it to `api.cs-prod.leetify.com` and never logs it.

Not built (yet): sessions, progress reports and recaps (no endpoints known yet). Raw coordinates (kill positions, flash lineups, pro lineups) are summarized instead of passed through.

### FACEIT Elo tracking (opt-in)

Leetify only has your current FACEIT Elo, and FACEIT's official API too. Your highest Elo (per season) and the Elo after each match are only on faceit.com, for a logged-in browser: FACEIT answers every other client with a Cloudflare block. This server doesn't get around that. Instead you copy the data from your browser once, and from then on the server keeps your Elo itself. No FACEIT API key is needed.

| Tool | Answers |
|---|---|
| `import_faceit_elo` | Called without data, it gives the next link to open in your browser: first your FACEIT account (by the nickname Leetify has for you; if Leetify has none, it asks for your FACEIT nickname via `nickname`: the name on your faceit.com profile, which can differ from your Steam name), then your Elo per season (highest, start, end). Called with a page's JSON as you pasted it, it stores it. Also takes a match list with the Elo after each match. Only your own FACEIT account is accepted. |
| `get_faceit_elo_history` | Your current Elo and level as Leetify has them, the imported seasons and matches, every Elo the server has seen since, and the highest of all of these. |

Every call of these tools, and of `get_ranks` for you, stores the current Elo when it changed. On a personal instance (`LEETIFY_STEAM64_ID` set) the server also checks it on its own every hour (`FACEIT_ELO_POLL_MINUTES`), so a peak between two questions is kept too. Several server processes on the same file (an MCP gateway often runs a few) share that check: it runs once per hour, not once per process. Leetify itself only updates the Elo when it has processed a match, so a peak shows up only as far as Leetify saw it. The current Elo comes from Leetify's internal data with `LEETIFY_UNOFFICIAL=true` (fresher), otherwise from the public API. Turn it on with `FACEIT_ELO_DB=/data/faceit-elo.sqlite`. The tools work for "me" only: the configured player (`LEETIFY_STEAM64_ID`) or, on a shared instance, the player each user set with `set_context`; the Elo is kept per Steam account. On a shared instance anyone can say who they are, so treat what is stored there as the users' own word. Everything is in that one file; nothing else is written to disk. In Docker, mount a volume at `/data` so the file survives updates (see `docker-compose.yml`).

## Notes on the data

Leetify's guidelines forbid renaming, rescaling or recalculating their metrics, so:

- **Leetify's values are passed through unchanged**, under the API's field names and units: `dpr` is damage per round (ADR), units stay as the API sends them. Careful, they differ between endpoints: per-match shares are fractions (`accuracy_head: 0.056`) and `reaction_time` is in seconds, while profile averages are percentages (`accuracy_head: 11.94`) and `reaction_time_ms` is in milliseconds; the profile `winrate` is a fraction. Ratings keep their own scale.
- **Anything this server derives itself sits in a `computed` block** with a note saying so: totals and averages over several matches (e.g. `dpr` = total damage / rounds, `leetify_rating` weighted by rounds). Checked against the Leetify app for a real profile: over the same 30 matches, ADR, K/D, kills and deaths per round, HS Kill %, multi-kills, rounds survived, win/loss and the Leetify Rating come out identical, `win_share`, `hs_kill_share`, per-map breakdowns. The match `outcome` is read from Leetify's team scores.
- The server instructions and tool descriptions tell the assistant how to read and display each unit (e.g. `winrate: 0.39` → "39%", per-match `leetify_rating: 0.166` → "+16.60", `reaction_time_ms` → "Time to Damage", skill group 9 → "Gold Nova III"), so answers look like the Leetify app while the data stays untouched.
- Every tool result ends with "Data Provided by Leetify" and a "View on Leetify" link to the profile or match. The server instructions ask the assistant to keep that credit and Leetify's metric names and scales.
- Per-match data covers a player's **last 100 matches**. Lifetime numbers come from the profile.
- The public API only returns **current-season ranks**; expired or not-yet-played ranks come back empty. The server then falls back to the newest rank in the last 100 matches and shows that as the rank, since a rank only changes when its mode is played. The API has no filter by mode, so a mode not played within the last 100 matches stays empty. Older ranks (previous seasons, long-expired Wingman, FACEIT before a reset) are only in Leetify's own rank history, which the public API does not expose.
- Other players can only be looked up if their Leetify privacy settings allow it.

## Development

```bash
npm install
npm run dev          # stdio, runs src/ directly via tsx
npm run build        # compile to dist/
npm test             # build, then run the tests
```

The tests run against a local fake of the Leetify API with made-up data, so they need no key. With `LEETIFY_API_KEY` and `LEETIFY_TEST_PLAYER` (a Steam64 ID) set, `test/live.test.ts` also compares the tools' output with the real API's responses; in CI these come from repository secrets of the same names.

Behind a corporate HTTP proxy, run Node 22.21+ with `NODE_USE_ENV_PROXY=1` so `fetch` honours `HTTPS_PROXY`.

### Releasing

Releases are published to npm by GitHub Actions with [trusted publishing](https://docs.npmjs.com/trusted-publishers) and [staged publishing](https://docs.npmjs.com/staged-publishing) (no npm token; provenance is attached automatically):

1. Bump the version: `npm version patch` (or `minor` / `major`), then `git push --follow-tags`.
2. Either create a GitHub release for that tag (`vX.Y.Z`), or start *Actions → Publish to npm → Run workflow* on `master` (optionally with release notes; otherwise they are generated from the commits). Started by hand, the workflow creates the tag and the GitHub release itself before it uploads anything, so every npm version has a GitHub release. It checks the version, runs the tests and stages the version on npm.
3. Approve it on npmjs.com under *Account → Staged Packages* (needs 2FA). Only then does it go live.

## License

MIT
