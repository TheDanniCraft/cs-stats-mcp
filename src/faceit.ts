/**
 * FACEIT Elo tracking (opt-in: FACEIT_ELO_DB, FACEIT_API_KEY, LEETIFY_STEAM64_ID).
 *
 * FACEIT's official Data API only has the current Elo. The Elo per season (highest,
 * start, end) and per match is only on faceit.com for a logged-in browser, so the
 * user opens that page and hands its JSON to import_faceit_elo. From then on, every
 * call of these tools (and of get_ranks for "me") stores the current Elo from the
 * official API when it changed. Everything is kept in one SQLite file.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

type Json = Record<string, any>;

export const FACEIT_API_BASE_URL = "https://open.faceit.com/data/v4";

export class FaceitError extends Error {}

/** The parts of FACEIT's official Data API used here. */
export class FaceitClient {
  constructor(private opts: { apiKey: string; baseUrl?: string; timeoutMs: number; fetch?: typeof fetch }) {}

  /** The FACEIT account linked to a Steam account, with its current CS2 Elo and level. */
  async playerBySteam(steam64: string): Promise<{ player_id: string; nickname: string; elo: number | null; level: number | null }> {
    const url = `${this.opts.baseUrl ?? FACEIT_API_BASE_URL}/players?${new URLSearchParams({ game: "cs2", game_player_id: steam64 })}`;
    const res = await (this.opts.fetch ?? fetch)(url, {
      headers: { Authorization: `Bearer ${this.opts.apiKey}`, Accept: "application/json" },
      signal: AbortSignal.timeout(this.opts.timeoutMs),
    });
    if (res.status === 404) throw new FaceitError("FACEIT knows no CS2 account linked to this Steam account.");
    if (res.status === 401 || res.status === 403) throw new FaceitError(`FACEIT refused the API key (HTTP ${res.status}). Check FACEIT_API_KEY.`);
    if (!res.ok) throw new FaceitError(`FACEIT API error: HTTP ${res.status}.`);
    const p = (await res.json()) as Json;
    const cs2 = p.games?.cs2 ?? {};
    return { player_id: p.player_id, nickname: p.nickname, elo: num(cs2.faceit_elo), level: num(cs2.skill_level) };
  }
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v.replace(/[,.](?=\d{3}\b)/g, "")) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

// ── Storage ────────────────────────────────────────────────────────────────

interface Db {
  exec(sql: string): void;
  prepare(sql: string): { run(...a: unknown[]): unknown; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[] };
  close(): void;
}

export interface Season { season_id: string; data: Json; imported_at: string }
export interface MatchElo { match_id: string; elo: number; elo_delta: number | null; played_at: string | null; imported_at: string }
export interface Snapshot { at: string; elo: number; level: number | null }

/** One SQLite file; rows are per FACEIT player, so a file can be moved to another instance. */
export class EloStore {
  private constructor(private db: Db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS seasons (player_id TEXT NOT NULL, season_id TEXT NOT NULL, data TEXT NOT NULL, imported_at TEXT NOT NULL, PRIMARY KEY (player_id, season_id));
      CREATE TABLE IF NOT EXISTS matches (player_id TEXT NOT NULL, match_id TEXT NOT NULL, elo INTEGER NOT NULL, elo_delta INTEGER, played_at TEXT, data TEXT NOT NULL, imported_at TEXT NOT NULL, PRIMARY KEY (player_id, match_id));
      CREATE TABLE IF NOT EXISTS snapshots (player_id TEXT NOT NULL, at TEXT NOT NULL, elo INTEGER NOT NULL, level INTEGER);
      CREATE INDEX IF NOT EXISTS snapshots_player ON snapshots (player_id, at);
    `);
  }

  /** Opens (or creates) the file. node:sqlite needs Node 22.13 or newer. */
  static async open(path: string): Promise<EloStore> {
    let sqlite: { DatabaseSync: new (path: string) => Db };
    try {
      sqlite = (await import("node:sqlite")) as never;
    } catch {
      throw new Error(`FACEIT_ELO_DB needs Node.js 22.13 or newer (node:sqlite); this is ${process.version}.`);
    }
    return new EloStore(new sqlite.DatabaseSync(path));
  }

  close() {
    this.db.close();
  }

  putSeasons(player: string, seasons: Json[], now: string) {
    const st = this.db.prepare("INSERT INTO seasons (player_id, season_id, data, imported_at) VALUES (?, ?, ?, ?) ON CONFLICT (player_id, season_id) DO UPDATE SET data = excluded.data, imported_at = excluded.imported_at");
    for (const s of seasons) st.run(player, String(s.season_id), JSON.stringify(s), now);
  }

  putMatches(player: string, matches: { match_id: string; elo: number; elo_delta: number | null; played_at: string | null; data: Json }[], now: string) {
    const st = this.db.prepare("INSERT INTO matches (player_id, match_id, elo, elo_delta, played_at, data, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (player_id, match_id) DO UPDATE SET elo = excluded.elo, elo_delta = excluded.elo_delta, played_at = excluded.played_at, data = excluded.data, imported_at = excluded.imported_at");
    for (const m of matches) st.run(player, m.match_id, m.elo, m.elo_delta, m.played_at, JSON.stringify(m.data), now);
  }

  /** Stores the Elo unless it is the same as the last one stored. Returns whether it stored. */
  snapshot(player: string, elo: number, level: number | null, now: string): boolean {
    const last = this.db.prepare("SELECT elo, level FROM snapshots WHERE player_id = ? ORDER BY at DESC, rowid DESC LIMIT 1").get(player) as { elo: number; level: number | null } | undefined;
    if (last && last.elo === elo && last.level === level) return false;
    this.db.prepare("INSERT INTO snapshots (player_id, at, elo, level) VALUES (?, ?, ?, ?)").run(player, now, elo, level);
    return true;
  }

  seasons(player: string): Season[] {
    return (this.db.prepare("SELECT season_id, data, imported_at FROM seasons WHERE player_id = ? ORDER BY rowid").all(player) as { season_id: string; data: string; imported_at: string }[])
      .map((r) => ({ season_id: r.season_id, data: JSON.parse(r.data), imported_at: r.imported_at }));
  }

  matches(player: string): MatchElo[] {
    return this.db.prepare("SELECT match_id, elo, elo_delta, played_at, imported_at FROM matches WHERE player_id = ? ORDER BY played_at DESC, rowid DESC").all(player) as MatchElo[];
  }

  snapshots(player: string): Snapshot[] {
    return this.db.prepare("SELECT at, elo, level FROM snapshots WHERE player_id = ? ORDER BY at DESC, rowid DESC").all(player) as Snapshot[];
  }
}

// ── Reading what the user pastes ───────────────────────────────────────────

/** Season list from faceit.com: { payload: { id, cs2: { seasons: [...] } } } (or a part of it). */
export function parseSeasons(data: unknown): { player_id: string | null; seasons: Json[] } | null {
  const o = data as Json;
  const payload = o?.payload ?? o;
  const seasons = payload?.cs2?.seasons ?? payload?.seasons;
  if (!Array.isArray(seasons) || !seasons.length || !seasons.every((s) => s && typeof s === "object" && s.season_id)) return null;
  return { player_id: typeof payload?.id === "string" ? payload.id : null, seasons };
}

/** Match list with the Elo after each match: an array (or { items | payload: [...] }) of rows with an Elo and a match ID. */
export function parseMatches(data: unknown): { player_ids: string[]; matches: { match_id: string; elo: number; elo_delta: number | null; played_at: string | null; data: Json }[] } | null {
  const o = data as Json;
  const rows = Array.isArray(o) ? o : Array.isArray(o?.items) ? o.items : Array.isArray(o?.payload) ? o.payload : Array.isArray(o?.payload?.items) ? o.payload.items : null;
  if (!rows?.length) return null;
  const players = new Set<string>();
  const matches = [];
  for (const r of rows as Json[]) {
    const id = r?.matchId ?? r?.match_id ?? r?._id?.matchId;
    const elo = num(r?.elo);
    if (typeof id !== "string" || elo === null) continue;
    const pid = r.playerId ?? r.player_id ?? r._id?.playerId;
    if (typeof pid === "string") players.add(pid);
    const when = r.date ?? r.created_at ?? r.finished_at ?? r.updated_at;
    const t = typeof when === "number" ? new Date(when) : typeof when === "string" ? new Date(/^\d+$/.test(when) ? Number(when) : when) : null;
    matches.push({ match_id: id, elo, elo_delta: num(r.elo_delta ?? r.eloDelta), played_at: t && !isNaN(t.getTime()) ? t.toISOString() : null, data: r });
  }
  return matches.length ? { player_ids: [...players], matches } : null;
}

// ── Tools ──────────────────────────────────────────────────────────────────

export interface FaceitContext {
  client: FaceitClient;
  store: EloStore;
  /** Steam64 ID of the configured player: the only player these tools track. */
  steam64: () => Promise<string>;
  now?: () => Date;
}

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (data: unknown): Result => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data) }] });
const error = (m: string): Result => ({ content: [{ type: "text", text: m }], isError: true });

const OFF =
  "FACEIT Elo tracking is turned off on this server. It needs a personal instance: the server operator sets FACEIT_ELO_DB (path of the SQLite file to keep the Elo in), FACEIT_API_KEY (from developers.faceit.com) and LEETIFY_STEAM64_ID.";

export const seasonsUrl = (faceitId: string) => `https://www.faceit.com/api/statistics/v1/cs2/players/${faceitId}/seasons`;
export const matchesUrl = (faceitId: string) => `https://www.faceit.com/api/stats/v1/stats/time/users/${faceitId}/games/cs2?page=0&size=100`;

/** Records the current Elo of "me" (best effort): used by get_ranks too. */
export async function recordCurrentElo(f: FaceitContext) {
  const me = await f.client.playerBySteam(await f.steam64());
  const stored = me.elo !== null && f.store.snapshot(me.player_id, me.elo, me.level, (f.now?.() ?? new Date()).toISOString());
  return { ...me, stored };
}

export function registerFaceitTools(server: McpServer, f: FaceitContext | undefined) {
  const run = (fn: (f: FaceitContext, args: any) => Promise<Result>) => async (args: any): Promise<Result> => {
    if (!f) return error(OFF);
    try {
      return await fn(f, args);
    } catch (e) {
      return error(e instanceof FaceitError ? e.message : `Unexpected error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  server.registerTool(
    "import_faceit_elo",
    {
      title: "Import FACEIT Elo",
      description:
        "Stores the configured player's FACEIT Elo per season (highest, start, end) or per match, which FACEIT only shows on faceit.com to a logged-in browser. Call it without data first: it answers with the link the user opens on faceit.com while logged in. Then call it again with the page's whole JSON output as data, exactly as the user pasted it. Importing again updates what is stored. Read it back with get_faceit_elo_history.",
      inputSchema: {
        data: z
          .union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())])
          .optional()
          .describe("The JSON the user copied from the faceit.com link, unchanged. Omit to get the link and the steps."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    run(async (f, { data }) => {
      const now = await recordCurrentElo(f);
      if (data === undefined || (typeof data === "string" && !data.trim())) {
        return text({
          faceit_player_id: now.player_id,
          nickname: now.nickname,
          steps: [
            "Log in on faceit.com in the browser.",
            `Open ${seasonsUrl(now.player_id)} in the same browser: it shows the Elo per season (elo_highest, elo_start, elo_end).`,
            "Select all of the page's text, copy it and paste it into the chat.",
            "Then call import_faceit_elo again with that text as data.",
          ],
          optional_match_list: `Elo after each match, if faceit.com shows it to the browser (it may answer "blocked"): ${matchesUrl(now.player_id)}`,
        });
      }
      let parsed: unknown = data;
      if (typeof data === "string") {
        try {
          parsed = JSON.parse(data);
        } catch {
          return error("data is not valid JSON. Ask the user to copy the whole page text from the faceit.com link and pass it unchanged.");
        }
      }
      const stamp = (f.now?.() ?? new Date()).toISOString();
      const seasons = parseSeasons(parsed);
      if (seasons) {
        if (seasons.player_id && seasons.player_id !== now.player_id) {
          return error(`This JSON is for FACEIT player ${seasons.player_id}, but this server tracks ${now.nickname} (${now.player_id}). Nothing was stored.`);
        }
        f.store.putSeasons(now.player_id, seasons.seasons, stamp);
        return text({ stored: "seasons", seasons: seasons.seasons.length, faceit_player_id: now.player_id, nickname: now.nickname });
      }
      const matches = parseMatches(parsed);
      if (matches) {
        const other = matches.player_ids.find((p) => p !== now.player_id);
        if (other) return error(`This JSON is for FACEIT player ${other}, but this server tracks ${now.nickname} (${now.player_id}). Nothing was stored.`);
        f.store.putMatches(now.player_id, matches.matches, stamp);
        return text({ stored: "matches", matches: matches.matches.length, faceit_player_id: now.player_id, nickname: now.nickname });
      }
      return error(`The JSON has neither seasons (payload.cs2.seasons) nor matches with an Elo. Call import_faceit_elo without data for the link to copy it from.`);
    }),
  );

  server.registerTool(
    "get_faceit_elo_history",
    {
      title: "Get FACEIT Elo history",
      description:
        'The configured player\'s FACEIT Elo as stored by this server: "current" from FACEIT\'s official API (stored now if it changed), "seasons" as imported from faceit.com (FACEIT\'s own figures per season: elo_highest, elo_start, elo_end, matches, wins; FACEIT lists them by ID only, without names or dates, and calibration seasons have no Elo), "matches" (Elo after each imported match, newest first) and "snapshots" (each Elo this server saw, newest first). "highest_stored" is the highest Elo among all of these, with where it comes from. When seasons and matches are empty, nothing was imported yet: import_faceit_elo explains how.',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    run(async (f) => {
      const now = await recordCurrentElo(f);
      const seasons = f.store.seasons(now.player_id);
      const matches = f.store.matches(now.player_id);
      const snapshots = f.store.snapshots(now.player_id);
      const candidates: { elo: number; source: Json }[] = [
        ...seasons.flatMap((s) => (num(s.data.elo_highest) !== null ? [{ elo: num(s.data.elo_highest)!, source: { season_id: s.season_id } }] : [])),
        ...matches.map((m) => ({ elo: m.elo, source: { match_id: m.match_id, played_at: m.played_at } })),
        ...snapshots.map((s) => ({ elo: s.elo, source: { snapshot_at: s.at } })),
      ];
      const best = candidates.reduce<(typeof candidates)[number] | null>((a, c) => (!a || c.elo > a.elo ? c : a), null);
      return text({
        faceit_player_id: now.player_id,
        nickname: now.nickname,
        current: { elo: now.elo, level: now.level },
        highest_stored: best ? { elo: best.elo, ...best.source } : null,
        seasons: seasons.map((s) => ({ ...s.data, imported_at: s.imported_at })),
        matches,
        snapshots,
      });
    }),
  );
}
