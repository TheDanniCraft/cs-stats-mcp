# leetify-mcp

An [MCP](https://modelcontextprotocol.io) server for the [Leetify](https://leetify.com) public CS2 API. Ask your AI assistant things like *"What was my ADR over the last 10 games?"*, *"What's my best map?"* or *"Compare me with my duo partner"*.

- **18 tools**: one per Leetify endpoint for complete data, plus small focused tools (`get_adr`, `get_kd`, `get_map_stats`, …) that answer the usual questions in a few hundred tokens.
- **Main player**: set your Steam64 ID once and every tool defaults to you.
- **Solo mode**: optionally restrict lookups to your own profile.
- **stdio and HTTP**: run it locally via `npx`, or self-host it as a Streamable HTTP endpoint (Docker, Coolify, MetaMCP…).

> Unofficial project, not affiliated with or endorsed by Leetify.

## Requirements

- Node.js 18+ (or Docker)
- A Leetify API key. Register an application at <https://leetify.com/app/developer>.
- Your Steam64 ID (17 digits, starts with `7656119`). It's in your Steam profile URL, or look it up on [steamid.io](https://steamid.io).

## Quick start (stdio)

### Claude Code

```bash
claude mcp add leetify \
  -e LEETIFY_API_KEY=your-key \
  -e LEETIFY_STEAM64_ID=7656119XXXXXXXXXX \
  -- npx -y github:TheDanniCraft/leetify-mcp
```

### Claude Desktop / Cursor / any MCP client

```json
{
  "mcpServers": {
    "leetify": {
      "command": "npx",
      "args": ["-y", "github:TheDanniCraft/leetify-mcp"],
      "env": {
        "LEETIFY_API_KEY": "your-key",
        "LEETIFY_STEAM64_ID": "7656119XXXXXXXXXX"
      }
    }
  }
}
```

Once the package is published to npm, `github:TheDanniCraft/leetify-mcp` can be replaced with `leetify-mcp`.

## Self-hosting (HTTP)

The server exposes the MCP Streamable HTTP transport at `POST /mcp` (stateless) and a health check at `GET /health`.

```bash
cp .env.example .env   # fill in LEETIFY_API_KEY, LEETIFY_STEAM64_ID, MCP_AUTH_TOKEN
docker compose up -d --build
```

Without Docker:

```bash
npm ci && npm run build
MCP_TRANSPORT=http PORT=3000 MCP_AUTH_TOKEN=... LEETIFY_API_KEY=... node dist/index.js
```

Clients connect to `https://your-host/mcp` with the header `Authorization: Bearer <MCP_AUTH_TOKEN>`.

**Coolify**: create an application from this repository with the *Dockerfile* build pack, set port `3000`, and add the environment variables. **MetaMCP**: add a server of type *Streamable HTTP* with the URL above and the bearer token.

### Shared hosting

To run one instance for several people, leave `LEETIFY_API_KEY` / `LEETIFY_STEAM64_ID` empty and set `MCP_ALLOW_CLIENT_HEADERS=true`. Each client then sends its own key and player:

```
X-Leetify-Api-Key: <their key>
X-Leetify-Player: <their Steam64 ID>
```

Server-side values, when set, always win over headers. Check Leetify's developer terms before offering a public instance.

## Configuration

| Variable | Default | Description |
|---|---|---|
| `LEETIFY_API_KEY` | – | Leetify API key (required, either here or per request in shared mode). |
| `LEETIFY_STEAM64_ID` | – | Main player. Used whenever a tool is called without `player`. |
| `LEETIFY_ALLOW_OTHER_PLAYERS` | `true` | `false` = solo mode: only the main player can be looked up. |
| `LEETIFY_CACHE_TTL_SECONDS` | `60` | In-memory cache for Leetify responses. `0` disables it. |
| `LEETIFY_TIMEOUT_MS` | `15000` | Timeout per Leetify request. |
| `LEETIFY_API_BASE_URL` | `https://api-public.cs-prod.leetify.com` | API base URL. |
| `MCP_TRANSPORT` | `stdio` | `stdio` or `http` (also `--http` / `--transport=http`). |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | HTTP bind address. |
| `PORT` | `3000` | HTTP port. |
| `MCP_AUTH_TOKEN` | – | Bearer token required on `/mcp`. Strongly recommended for anything reachable from the internet. |
| `MCP_ALLOW_CLIENT_HEADERS` | `false` | Accept `X-Leetify-Api-Key` / `X-Leetify-Player` from clients. |

## Tools

Every `player` argument accepts a Steam64 ID, a Leetify user ID or a Steam/Leetify profile URL, and is optional when a main player is configured. Tools over recent matches take `matches` (1-100), and most take `map` (e.g. `mirage`) and `data_source` (e.g. `matchmaking`, `faceit`) filters.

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
| `get_adr` | Average damage per round (weighted by rounds), with the value per match. |
| `get_kd` | K/D ratio, kills, deaths, assists, kills per round. |
| `get_headshot_rate` | Headshot kill % and head accuracy. |
| `get_win_rate` | Wins, losses, ties, win rate. |
| `get_leetify_rating` | Average Leetify rating, CT and T side. |
| `get_ratings` | Aim, positioning, utility, clutch, opening ratings. |
| `get_ranks` | Premier, FACEIT, Wingman, Renown, Competitive per map. |
| `get_lifetime_stats` | Leetify's long-term averages (reaction time, preaim, spray, counter-strafing, utility, trades…). |
| `get_stats_summary` | Recent form in one call: all of the above plus a per-map breakdown. |
| `get_map_stats` | Win rate, ADR, K/D, HS% and rating per map. |
| `get_last_match` | Your line of the latest match plus the full scoreboard. |
| `compare_players` | Ranks, ratings and recent form of 2-5 players side by side. |
| `get_recent_teammates` | Who you've played with most, with names and Premier rating. |

## Notes on the data

- Per-match data covers a player's **last 100 matches**. Lifetime numbers come from the profile.
- ADR, K/D and HS% over several matches are computed from totals (damage / rounds, kills / deaths), not by averaging per-match values.
- Leetify ratings are passed through as returned by the API.
- Other players can only be looked up if their Leetify profile is accessible to the API.

## Development

```bash
npm install
npm run dev          # stdio, runs src/ directly via tsx
npm run build        # compile to dist/
```

Behind a corporate HTTP proxy, run Node 22.21+ with `NODE_USE_ENV_PROXY=1` so `fetch` honours `HTTPS_PROXY`.

## License

MIT
