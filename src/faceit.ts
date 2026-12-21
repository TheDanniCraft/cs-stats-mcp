/**
 * FACEIT Elo tracking (opt-in: FACEIT_ELO_DB), for "me": the configured player, or on a
 * shared instance the player each session set with set_context (stored per Steam64 ID).
 *
 * The Elo per season (highest, start, end) and per match is only on faceit.com for a
 * logged-in browser, so the user opens that page and hands its JSON to
 * import_faceit_elo. From then on, every call of these tools (and of get_ranks for
 * "me") stores the current Elo, as Leetify has it, when it changed, and so does a
 * check every hour (FACEIT_ELO_POLL_MINUTES) for the configured player. FACEIT's own
 * API is not used. Everything is kept in one SQLite file.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

type Json = Record<string, any>;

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

export interface Account { faceit_id: string | null; nickname: string | null }
export interface Season { season_id: string; data: Json; imported_at: string }
export interface MatchElo { match_id: string; elo: number; elo_delta: number | null; played_at: string | null; imported_at: string }
export interface Snapshot { at: string; elo: number; level: number | null }
/** When a FACEIT season started (FACEIT-wide, not per player); it runs until the next one starts. */
export interface SeasonDate { number: number; start: string }

/** One SQLite file; rows are per player (Steam64 ID). */
export class EloStore {
  private constructor(private db: Db) {
    // Several server processes may share the file (an MCP gateway often runs a few).
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(`
      CREATE TABLE IF NOT EXISTS faceit_account (steam64 TEXT PRIMARY KEY, faceit_id TEXT, nickname TEXT, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS faceit_seasons (steam64 TEXT NOT NULL, season_id TEXT NOT NULL, data TEXT NOT NULL, imported_at TEXT NOT NULL, PRIMARY KEY (steam64, season_id));
      CREATE TABLE IF NOT EXISTS faceit_matches (steam64 TEXT NOT NULL, match_id TEXT NOT NULL, elo INTEGER NOT NULL, elo_delta INTEGER, played_at TEXT, data TEXT NOT NULL, imported_at TEXT NOT NULL, PRIMARY KEY (steam64, match_id));
      CREATE TABLE IF NOT EXISTS elo_snapshots (steam64 TEXT NOT NULL, at TEXT NOT NULL, elo INTEGER NOT NULL, level INTEGER);
      CREATE INDEX IF NOT EXISTS elo_snapshots_player ON elo_snapshots (steam64, at);
      CREATE TABLE IF NOT EXISTS faceit_poll (steam64 TEXT PRIMARY KEY, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS faceit_season_dates (number INTEGER PRIMARY KEY, start TEXT NOT NULL, imported_at TEXT NOT NULL);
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

  account(steam64: string): Account {
    const r = this.db.prepare("SELECT faceit_id, nickname FROM faceit_account WHERE steam64 = ?").get(steam64) as Account | undefined;
    return r ?? { faceit_id: null, nickname: null };
  }

  /** A new FACEIT nickname: the stored account ID belonged to the old one. */
  renameAccount(steam64: string, nickname: string, now: string) {
    this.db
      .prepare("INSERT INTO faceit_account (steam64, faceit_id, nickname, updated_at) VALUES (?, NULL, ?, ?) ON CONFLICT (steam64) DO UPDATE SET faceit_id = NULL, nickname = excluded.nickname, updated_at = excluded.updated_at")
      .run(steam64, nickname, now);
  }

  /** Remembers the FACEIT account; a value given as null keeps the stored one. */
  setAccount(steam64: string, a: Account, now: string) {
    this.db
      .prepare("INSERT INTO faceit_account (steam64, faceit_id, nickname, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (steam64) DO UPDATE SET faceit_id = COALESCE(excluded.faceit_id, faceit_id), nickname = COALESCE(excluded.nickname, nickname), updated_at = excluded.updated_at")
      .run(steam64, a.faceit_id, a.nickname, now);
  }

  putSeasons(steam64: string, seasons: Json[], now: string) {
    const st = this.db.prepare("INSERT INTO faceit_seasons (steam64, season_id, data, imported_at) VALUES (?, ?, ?, ?) ON CONFLICT (steam64, season_id) DO UPDATE SET data = excluded.data, imported_at = excluded.imported_at");
    for (const s of seasons) st.run(steam64, String(s.season_id), JSON.stringify(s), now);
  }

  putMatches(steam64: string, matches: { match_id: string; elo: number; elo_delta: number | null; played_at: string | null; data: Json }[], now: string) {
    const st = this.db.prepare("INSERT INTO faceit_matches (steam64, match_id, elo, elo_delta, played_at, data, imported_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (steam64, match_id) DO UPDATE SET elo = excluded.elo, elo_delta = excluded.elo_delta, played_at = excluded.played_at, data = excluded.data, imported_at = excluded.imported_at");
    for (const m of matches) st.run(steam64, m.match_id, m.elo, m.elo_delta, m.played_at, JSON.stringify(m.data), now);
  }

  /** Stores the Elo unless it is the same as the last one stored. Returns whether it stored. */
  snapshot(steam64: string, elo: number, level: number | null, now: string): boolean {
    const last = this.db.prepare("SELECT elo, level FROM elo_snapshots WHERE steam64 = ? ORDER BY at DESC, rowid DESC LIMIT 1").get(steam64) as { elo: number; level: number | null } | undefined;
    if (last && last.elo === elo && last.level === level) return false;
    this.db.prepare("INSERT INTO elo_snapshots (steam64, at, elo, level) VALUES (?, ?, ?, ?)").run(steam64, now, elo, level);
    return true;
  }

  /**
   * Takes the turn for the scheduled check of a player: true when no check (by any
   * process sharing this file) started within the last everyMs.
   */
  claimPoll(steam64: string, now: Date, everyMs: number): boolean {
    const r = this.db
      .prepare("INSERT INTO faceit_poll (steam64, at) VALUES (?, ?) ON CONFLICT (steam64) DO UPDATE SET at = excluded.at WHERE faceit_poll.at <= ?")
      .run(steam64, now.toISOString(), new Date(now.getTime() - everyMs).toISOString()) as { changes?: number | bigint };
    return Number(r.changes ?? 0) > 0;
  }

  putSeasonDates(dates: SeasonDate[], now: string) {
    const st = this.db.prepare("INSERT INTO faceit_season_dates (number, start, imported_at) VALUES (?, ?, ?) ON CONFLICT (number) DO UPDATE SET start = excluded.start, imported_at = excluded.imported_at");
    for (const d of dates) st.run(d.number, d.start, now);
  }

  /** The stored FACEIT season starts, oldest first. */
  seasonDates(): SeasonDate[] {
    return this.db.prepare("SELECT number, start FROM faceit_season_dates ORDER BY start").all() as unknown as SeasonDate[];
  }

  seasons(steam64: string): Season[] {
    return (this.db.prepare("SELECT season_id, data, imported_at FROM faceit_seasons WHERE steam64 = ? ORDER BY rowid").all(steam64) as { season_id: string; data: string; imported_at: string }[])
      .map((r) => ({ season_id: r.season_id, data: JSON.parse(r.data), imported_at: r.imported_at }));
  }

  matches(steam64: string): MatchElo[] {
    return this.db.prepare("SELECT match_id, elo, elo_delta, played_at, imported_at FROM faceit_matches WHERE steam64 = ? ORDER BY played_at DESC, rowid DESC").all(steam64) as MatchElo[];
  }

  snapshots(steam64: string): Snapshot[] {
    return this.db.prepare("SELECT at, elo, level FROM elo_snapshots WHERE steam64 = ? ORDER BY at DESC, rowid DESC").all(steam64) as Snapshot[];
  }
}

// ── Reading what the user pastes ───────────────────────────────────────────

/** Season list from faceit.com: { payload: { id, cs2: { seasons: [...] } } } (or a part of it). */
export function parseSeasons(data: unknown): { faceit_id: string | null; seasons: Json[] } | null {
  const o = data as Json;
  const payload = o?.payload ?? o;
  const seasons = payload?.cs2?.seasons ?? payload?.seasons;
  if (!Array.isArray(seasons) || !seasons.length || !seasons.every((s) => s && typeof s === "object" && s.season_id)) return null;
  return { faceit_id: typeof payload?.id === "string" ? payload.id : null, seasons };
}

/** Match list with the Elo after each match: an array (or { items | payload: [...] }) of rows with an Elo and a match ID. */
export function parseMatches(data: unknown): { faceit_ids: string[]; matches: { match_id: string; elo: number; elo_delta: number | null; played_at: string | null; data: Json }[] } | null {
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
  return matches.length ? { faceit_ids: [...players], matches } : null;
}

/** FACEIT's answer for a nickname: { payload: { id, nickname, ... } }. */
export function parseAccount(data: unknown): { faceit_id: string; nickname: string } | null {
  const p = (data as Json)?.payload ?? data;
  return typeof p?.id === "string" && typeof p?.nickname === "string" ? { faceit_id: p.id, nickname: p.nickname } : null;
}

// ── Tools ──────────────────────────────────────────────────────────────────

/** The current FACEIT Elo, level and nickname of a player as Leetify has them. */
export interface CurrentElo { elo: number | null; level: number | null; nickname: string | null }

export interface FaceitContext {
  store: EloStore;
  /** Steam64 ID of "me" (configured, or set with set_context): the only player these tools track. */
  steam64: () => Promise<string>;
  current: (steam64: string) => Promise<CurrentElo>;
  now?: () => Date;
}

type Result = { content: { type: "text"; text: string }[]; isError?: boolean };
const text = (data: unknown): Result => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const error = (m: string): Result => ({ content: [{ type: "text", text: m }], isError: true });

const OFF =
  "FACEIT Elo tracking is turned off on this server. The server operator turns it on with FACEIT_ELO_DB (path of the SQLite file to keep the Elo in).";

export const seasonsUrl = (faceitId: string) => `https://www.faceit.com/api/statistics/v1/cs2/players/${faceitId}/seasons`;
export const matchesUrl = (faceitId: string) => `https://www.faceit.com/api/stats/v1/stats/time/users/${faceitId}/games/cs2?page=0&size=100`;
export const accountUrl = (nickname: string) => `https://api.faceit.com/users/v1/nicknames/${encodeURIComponent(nickname)}`;

/** Stores the current Elo of "me" when it changed. */
export function recordElo(f: FaceitContext, steam64: string, now: CurrentElo) {
  const stamp = (f.now?.() ?? new Date()).toISOString();
  // Leetify's nickname is only a default: one the user gave stays.
  if (now.nickname && !f.store.account(steam64).nickname) f.store.setAccount(steam64, { faceit_id: null, nickname: now.nickname }, stamp);
  return now.elo !== null && f.store.snapshot(steam64, now.elo, now.level, stamp);
}

/**
 * One scheduled check: stores the current Elo of the configured player, unless another
 * check (also from another process on the same file) ran within everyMs.
 * Returns whether it checked.
 */
export async function pollElo(f: FaceitContext, everyMs: number): Promise<boolean> {
  const steam64 = await f.steam64();
  if (!f.store.claimPoll(steam64, f.now?.() ?? new Date(), everyMs)) return false;
  recordElo(f, steam64, await f.current(steam64));
  return true;
}

/**
 * Checks the Elo every everyMs in the background, the first time shortly after start.
 * The timers don't keep the process alive. Returns a function that stops them.
 */
export function startEloPolling(f: FaceitContext, everyMs: number, log: (msg: string) => void): () => void {
  let lastError = "";
  const tick = () =>
    pollElo(f, everyMs).then(
      () => (lastError = ""),
      (e) => {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg !== lastError) log(`FACEIT Elo check failed: ${msg}`); // once per kind of failure, not every hour
        lastError = msg;
      },
    );
  // Look often, check rarely: the claim in the file decides, so a restart or a second
  // process neither skips nor doubles a check.
  const first = setTimeout(tick, 15_000);
  const every = setInterval(tick, Math.min(everyMs, 5 * 60_000));
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

export function registerFaceitTools(server: McpServer, f: FaceitContext | undefined) {
  const run = (fn: (f: FaceitContext, args: any) => Promise<Result>) => async (args: any): Promise<Result> => {
    if (!f) return error(OFF);
    try {
      return await fn(f, args);
    } catch (e) {
      return error(`Unexpected error: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /** "me", with the current Elo stored. */
  async function me(f: FaceitContext) {
    const steam64 = await f.steam64();
    const now = await f.current(steam64).catch((): CurrentElo => ({ elo: null, level: null, nickname: null }));
    recordElo(f, steam64, now);
    return { steam64, now, account: f.store.account(steam64) };
  }

  server.registerTool(
    "import_faceit_elo",
    {
      title: "Import FACEIT Elo",
      description:
        "Stores the user's own FACEIT Elo per season (highest, start, end) or per match, which FACEIT only shows on faceit.com to a logged-in browser. Works for \"me\" only (the configured player, or the one set with set_context). Call it without data first: it answers with the next link the user opens in their browser (first, if their FACEIT account ID is not known yet, a page that gives it; then the page with their Elo per season). If it asks for the FACEIT nickname, ask the user for it (the name shown on their faceit.com profile, not their Steam name: the two often differ (FACEIT nicknames are at most 12 characters, for example)) and call it again with nickname. Then call it again with the page's whole JSON output as data, exactly as the user pasted it, and follow its answer. Importing again updates what is stored. Read it back with get_faceit_elo_history. With season_dates it stores when FACEIT seasons started (FACEIT's APIs have no season dates), which get_season_matches uses.",
      inputSchema: {
        data: z
          .union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())])
          .optional()
          .describe("The JSON the user copied from the faceit.com link, unchanged. Omit to get the link and the steps."),
        season_dates: z
          .array(z.object({ season: z.number().int().min(1), start: z.string().describe('When the season started, e.g. "2026-12-09" or "2026-12-09T12:00:00Z".') }))
          .optional()
          .describe("When FACEIT seasons started, as the user tells you (FACEIT's APIs have no season dates). Stored for all players; get_season_matches uses them for FACEIT. A season runs until the next one starts."),
        nickname: z.string().optional().describe("The user's FACEIT nickname, when the tool asks for it (Leetify does not know it) or to correct it: the name shown on their faceit.com profile, not their Steam name: the two often differ (FACEIT nicknames are at most 12 characters, for example)."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    run(async (f, { data, nickname, season_dates }) => {
      if (season_dates?.length) {
        const dates: SeasonDate[] = [];
        for (const d of season_dates) {
          const t = new Date(/T/.test(d.start) ? d.start : `${d.start}T00:00:00.000Z`);
          if (Number.isNaN(t.getTime())) return error(`"${d.start}" is not a date (season ${d.season}). Nothing was stored.`);
          dates.push({ number: d.season, start: t.toISOString() });
        }
        f.store.putSeasonDates(dates, (f.now?.() ?? new Date()).toISOString());
        if (data === undefined && !nickname) return text({ stored: "season_dates", season_dates: f.store.seasonDates() });
      }
      const { steam64, now, account } = await me(f);
      const stamp = (f.now?.() ?? new Date()).toISOString();
      const given = typeof nickname === "string" && nickname.trim() ? nickname.trim() : null;
      if (given && given.toLowerCase() !== account.nickname?.toLowerCase()) {
        f.store.renameAccount(steam64, given, stamp);
        account.faceit_id = null;
        account.nickname = given;
      }
      const knownNickname = account.nickname ?? now.nickname;
      const next = (faceitId: string) => ({
        faceit_id: faceitId,
        steps: [
          "Log in on faceit.com in the browser.",
          `Open ${seasonsUrl(faceitId)} in the same browser: it shows the Elo per season (elo_highest, elo_start, elo_end).`,
          "Select all of the page's text, copy it and paste it into the chat.",
          "Then call import_faceit_elo again with that text as data.",
        ],
        optional_match_list: `Elo after each match, if faceit.com shows it to the browser (it may answer "blocked"): ${matchesUrl(faceitId)}`,
      });
      const first = (nick: string) => ({
        nickname: nick,
        steps: [
          `Open ${accountUrl(nick)} in the browser: it shows the FACEIT account with the nickname ${nick}. If that is not the user's FACEIT nickname (the name shown on their faceit.com profile, not their Steam name: the two often differ (FACEIT nicknames are at most 12 characters, for example)), call import_faceit_elo again with the right one as nickname.`,
          "Select all of the page's text, copy it and paste it into the chat.",
          "Then call import_faceit_elo again with that text as data: the answer gives the link to the Elo per season.",
        ],
      });

      if (data === undefined || (typeof data === "string" && !data.trim())) {
        if (account.faceit_id) return text(next(account.faceit_id));
        if (!knownNickname) {
          return text({ needs: "nickname", steps: ["Leetify does not know this player's FACEIT nickname. Ask the user for it (the name shown on their faceit.com profile, not their Steam name: the two often differ (FACEIT nicknames are at most 12 characters, for example)), then call import_faceit_elo again with nickname."] });
        }
        return text(first(knownNickname));
      }
      let parsed: unknown = data;
      if (typeof data === "string") {
        try {
          parsed = JSON.parse(data);
        } catch {
          return error("data is not valid JSON. Ask the user to copy the whole page text from the faceit.com link and pass it unchanged.");
        }
      }
      const other = (id: string) =>
        error(`This JSON is for FACEIT account ${id}, but this player's FACEIT account is ${account.nickname ?? "another one"} (${account.faceit_id}). Nothing was stored.`);

      const seasons = parseSeasons(parsed);
      if (seasons) {
        if (seasons.faceit_id && account.faceit_id && seasons.faceit_id !== account.faceit_id) return other(seasons.faceit_id);
        if (seasons.faceit_id) f.store.setAccount(steam64, { faceit_id: seasons.faceit_id, nickname: null }, stamp);
        f.store.putSeasons(steam64, seasons.seasons, stamp);
        return text({ stored: "seasons", seasons: seasons.seasons.length });
      }
      const matches = parseMatches(parsed);
      if (matches) {
        const foreign = matches.faceit_ids.find((id) => account.faceit_id && id !== account.faceit_id);
        if (foreign) return other(foreign);
        f.store.putMatches(steam64, matches.matches, stamp);
        return text({ stored: "matches", matches: matches.matches.length });
      }
      const acc = parseAccount(parsed);
      if (acc) {
        if (knownNickname && acc.nickname.toLowerCase() !== knownNickname.toLowerCase()) {
          return error(`This is the FACEIT account ${acc.nickname}, but this player's FACEIT nickname is ${knownNickname}${given ? "" : " (as Leetify has it; pass nickname if it changed)"}. Nothing was stored.`);
        }
        f.store.setAccount(steam64, { faceit_id: acc.faceit_id, nickname: acc.nickname }, stamp);
        return text({ stored: "account", nickname: acc.nickname, ...next(acc.faceit_id) });
      }
      return error("The JSON has no FACEIT account, seasons (payload.cs2.seasons) or matches with an Elo. Call import_faceit_elo without data for the link to copy it from.");
    }),
  );

  server.registerTool(
    "get_faceit_elo_history",
    {
      title: "Get FACEIT Elo history",
      description:
        'The user\'s own FACEIT Elo ("me": the configured player, or the one set with set_context) as stored by this server: "current" as Leetify has it now (stored if it changed), "seasons" as imported from faceit.com (FACEIT\'s own figures per season: elo_highest, elo_start, elo_end, matches, wins; FACEIT lists them by ID only, without names or dates, and calibration seasons have no Elo), "matches" (Elo after each imported match, newest first) and "snapshots" (each Elo this server saw, newest first). "highest_stored" is the highest Elo among all of these, with where it comes from. When seasons and matches are empty, nothing was imported yet: import_faceit_elo explains how.',
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    run(async (f) => {
      const { steam64, now, account } = await me(f);
      const seasons = f.store.seasons(steam64);
      const matches = f.store.matches(steam64);
      const snapshots = f.store.snapshots(steam64);
      const candidates: { elo: number; source: Json }[] = [
        ...seasons.flatMap((s) => (num(s.data.elo_highest) !== null ? [{ elo: num(s.data.elo_highest)!, source: { season_id: s.season_id } }] : [])),
        ...matches.map((m) => ({ elo: m.elo, source: { match_id: m.match_id, played_at: m.played_at } })),
        ...snapshots.map((s) => ({ elo: s.elo, source: { snapshot_at: s.at } })),
      ];
      const best = candidates.reduce<(typeof candidates)[number] | null>((a, c) => (!a || c.elo > a.elo ? c : a), null);
      return text({
        steam64_id: steam64,
        faceit_id: account.faceit_id,
        nickname: account.nickname ?? now.nickname,
        current: { elo: now.elo, level: now.level },
        highest_stored: best ? { elo: best.elo, ...best.source } : null,
        seasons: seasons.map((s) => ({ ...s.data, imported_at: s.imported_at })),
        matches,
        snapshots,
      });
    }),
  );
}
