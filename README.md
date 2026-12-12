# cs-stats-mcp

An [MCP](https://modelcontextprotocol.io) server for the [Leetify](https://leetify.com) public CS2 API. Ask your AI assistant things like *"What was my ADR over the last 10 games?"*, *"What's my best map?"* or *"Compare me with my duo partner"*.

- **20 tools**: one per Leetify endpoint for complete data, plus small focused tools (`get_adr`, `get_kd`, `get_map_stats`, …) that answer the usual questions in a few hundred tokens.
- **Solo mode**: for you alone. Your key and your Steam64 ID live in the local config, and every tool defaults to you; you can still look up anyone else (or restrict it to yourself).
- **Hosted mode**: an endpoint you run for others. The server stores no key and no player: each client brings its own Leetify key, and tells the server who "me" is once per session with `set_my_player`.
- **stdio and HTTP**: run it locally via `npx`, or self-host it as a Streamable HTTP endpoint (Docker, Coolify, MetaMCP…).

**Data Provided by [Leetify](https://leetify.com/).** This is an unofficial community project, not affiliated with, sponsored or endorsed by Leetify. Use of the Leetify API is subject to Leetify's Developer Guidelines (linked from the [API documentation](https://api-public-docs.cs-prod.leetify.com/)).

## Requirements

- Node.js 18+ (or Docker)
- A Leetify API key. Register an application at <https://leetify.com/app/developer>.
- Your Steam64 ID (17 digits, starts with `7656119`) or your Steam custom URL name (the `name` in `steamcommunity.com/id/name`).

## Quick start (stdio)

### Claude Code

```bash
claude mcp add cs-stats \
  -e LEETIFY_API_KEY=your-key \
  -e LEETIFY_STEAM64_ID=7656119XXXXXXXXXX \
  -- npx -y github:TheDanniCraft/cs-stats-mcp
```

### Claude Desktop / Cursor / any MCP client

```json
{
  "mcpServers": {
    "cs-stats": {
      "command": "npx",
      "args": ["-y", "github:TheDanniCraft/cs-stats-mcp"],
      "env": {
        "LEETIFY_API_KEY": "your-key",
        "LEETIFY_STEAM64_ID": "7656119XXXXXXXXXX"
      }
    }
  }
}
```

Once the package is published to npm, `github:TheDanniCraft/cs-stats-mcp` can be replaced with `cs-stats-mcp`.

## Self-hosting (HTTP)

The server exposes the MCP Streamable HTTP transport at `/mcp` and a health check at `GET /health`. Connections are sessions (`Mcp-Session-Id`): each client gets its own server instance, so what it sets with `set_my_player` stays in memory for that session only. Idle sessions are dropped after 30 minutes.

```bash
cp .env.example .env   # fill in LEETIFY_API_KEY, LEETIFY_STEAM64_ID, MCP_AUTH_TOKEN
docker compose up -d --build
```

Without Docker:

```bash
npm ci && npm run build
MCP_TRANSPORT=http PORT=3000 MCP_AUTH_TOKEN=... LEETIFY_API_KEY=... node dist/index.js
```

Clients connect to `https://your-host/mcp` with the header `Authorization: Bearer <MCP_AUTH_TOKEN>` (if set) and, in hosted mode, `X-Leetify-Api-Key: <their key>`.

**Coolify**: create an application from this repository with the *Dockerfile* build pack, set port `3000`, and add the environment variables. **MetaMCP**: add a server of type *Streamable HTTP* with the URL above and the bearer token.

## Modes

| | `solo` (default) | `hosted` |
|---|---|---|
| Meant for | You alone: `npx`, or your own private instance | An endpoint you provide for other people |
| Transport | stdio or HTTP | HTTP only |
| Leetify API key | `LEETIFY_API_KEY`, read from the local config. Client headers are ignored. | None on the server (setting `LEETIFY_API_KEY` is a startup error). Every client sends its own in `X-Leetify-Api-Key` when the session starts, otherwise `401`. |
| Who "me" is | `LEETIFY_STEAM64_ID`. If left empty, `set_my_player` is offered instead. | Unknown at first (setting `LEETIFY_STEAM64_ID` is a startup error). The assistant asks the user and calls `set_my_player` once; it is kept in memory for that session. |
| Other players | Allowed; `LEETIFY_ALLOW_OTHER_PLAYERS=false` restricts lookups to "me" | Always allowed |
| `MCP_AUTH_TOKEN` | Strongly recommended for HTTP (protects your key) | Optional (leave empty for a public endpoint) |

The tools are the same in both modes. `set_my_player` takes the user's Steam custom URL name (the `name` in `steamcommunity.com/id/name`) or, if they have none, their Steam64 ID. Until it is called, a tool without `player` returns an error that tells the assistant to ask. The Leetify API itself has no "me" endpoint: keys belong to an application, not to a player.

Leetify limits each API key to **60 requests per minute and 10,000 per day**. Some tools make several requests (e.g. `compare_players`, `get_recent_teammates`), which is why hosted mode has every client use its own key. Responses are cached in memory (`LEETIFY_CACHE_TTL_SECONDS`).

## Configuration

| Variable | Default | Description |
|---|---|---|
| `LEETIFY_MODE` | `solo` | `solo` or `hosted`, see [Modes](#modes). |
| `LEETIFY_API_KEY` | – | Solo mode: your Leetify API key (required). Not allowed in hosted mode. |
| `LEETIFY_STEAM64_ID` | – | Solo mode: your Steam64 ID or Steam custom URL name, used whenever a tool is called without `player`. Optional; without it the assistant uses `set_my_player`. Not allowed in hosted mode. |
| `LEETIFY_ALLOW_OTHER_PLAYERS` | `true` | Solo mode: `false` restricts lookups to `LEETIFY_STEAM64_ID`. |
| `LEETIFY_CACHE_TTL_SECONDS` | `60` | In-memory cache for Leetify responses, max `28800` (8 h, per Leetify's guidelines). `0` disables it. Nothing is ever written to disk. |
| `LEETIFY_TIMEOUT_MS` | `15000` | Timeout per Leetify request. |
| `LEETIFY_API_BASE_URL` | `https://api-public.cs-prod.leetify.com` | API base URL. |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (also `--http` / `--transport=http`). |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | HTTP bind address. |
| `PORT` | `3000` | HTTP port. |
| `MCP_AUTH_TOKEN` | – | Bearer token required on `/mcp`. Strongly recommended in solo mode. |

## Tools

Every `player` argument accepts a Steam64 ID, a Leetify user ID, a Steam or Leetify profile URL, or a Steam custom URL name (`steamcommunity.com/id/name` or just `name`; this is the custom URL, not the display name). Custom URLs are resolved through Steam's public profile page, so no Steam API key is needed. It is always optional: left out, the tool uses "me" (`LEETIFY_STEAM64_ID`, or whoever was set with `set_my_player`). Tools over recent matches take `matches` (1-100), and most take `map` (e.g. `mirage`) and `data_source` (e.g. `matchmaking`, `faceit`) filters.

### Endpoints

| Tool | Leetify endpoint | Returns |
|---|---|---|
| `get_profile` | `GET /v3/profile` | Name, privacy, win rate, bans, ranks, skill ratings, lifetime averages, recent teammates (recent matches on request). |
| `get_match_history` | `GET /v3/profile/matches` | Last matches as compact lines, or all ~60 stats per match with `full: true`. |
| `get_match` | `GET /v2/matches/{gameId}` | Scoreboard of both teams, or the raw match with `full: true`. |
| `get_match_by_source` | `GET /v2/matches/{source}/{id}` | Same, looked up by e.g. a FACEIT match ID. |
| `validate_api_key` | `GET /api-key/validate` | Whether the key works, plus the active configuration. |

### Focused tools

| Tool | Answers |
|---|---|
| `set_my_player` | Remembers who "me" is for this session (Steam custom URL name, or Steam64 ID). Only offered when no `LEETIFY_STEAM64_ID` is configured. |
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
```

Behind a corporate HTTP proxy, run Node 22.21+ with `NODE_USE_ENV_PROXY=1` so `fetch` honours `HTTPS_PROXY`.

## License

MIT
