/** FACEIT Elo tracking: import from faceit.com, snapshots from the official API, one SQLite file. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LeetifyClient } from "../src/leetify.js";
import { registerTools } from "../src/tools.js";
import { EloStore, FaceitClient, parseMatches, parseSeasons } from "../src/faceit.js";
import { startFakeApi, type FakeApi } from "./fake-api.js";
import { ME } from "./fixtures.js";

const FACEIT_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_FACEIT_ID = "00000000-0000-4000-8000-000000000002";

const hasSqlite = await import("node:sqlite").then(() => true, () => false);

/** FACEIT's official API, as far as these tools use it. */
function fakeFaceit(state: { elo: number; level: number; calls: string[] }): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    state.calls.push(url.pathname + url.search);
    const auth = new Headers(init?.headers).get("authorization");
    if (auth !== "Bearer faceit-key") return new Response("{}", { status: 401 });
    if (url.pathname.endsWith("/players") && url.searchParams.get("game_player_id") === ME) {
      return Response.json({ player_id: FACEIT_ID, nickname: "Me", games: { cs2: { faceit_elo: state.elo, skill_level: state.level } } });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
}

const SEASONS = {
  payload: {
    id: FACEIT_ID,
    game: "cs2",
    cs2: {
      seasons: [
        { season_id: "s-1", matches: 2, wins: 0, elo_start: 949, elo_end: 902, elo_highest: 949, is_calibrating: false },
        { season_id: "s-2", matches: 24, wins: 12, elo_start: 965, elo_end: 938, elo_highest: 1058, is_calibrating: false },
        { season_id: "s-3", matches: 1, wins: 1, is_calibrating: true },
      ],
    },
  },
};

describe("FACEIT Elo tracking", { skip: !hasSqlite && "node:sqlite needs Node.js 22.13 or newer" }, () => {
  let api: FakeApi;
  let dir: string;
  const stores: EloStore[] = [];
  before(async () => {
    api = await startFakeApi();
    dir = mkdtempSync(join(tmpdir(), "faceit-elo-"));
  });
  after(async () => {
    for (const s of stores) s.close();
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let n = 0;
  async function setup(opts: { file?: string; off?: boolean } = {}) {
    const state = { elo: 945, level: 4, calls: [] as string[] };
    const file = opts.file ?? join(dir, `elo-${++n}.sqlite`);
    const store = await EloStore.open(file);
    stores.push(store);
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, {
      client: new LeetifyClient({ apiKey: "test-key", baseUrl: api.url, timeoutMs: 5000, cacheTtlMs: 0 }),
      keySource: "server",
      defaultPlayer: ME,
      allowOtherPlayers: true,
      faceit: opts.off ? undefined : { client: new FaceitClient({ apiKey: "faceit-key", baseUrl: "https://faceit.test/data/v4", timeoutMs: 5000, fetch: fakeFaceit(state) }), store },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { error: r.isError ? r.content[0].text : null, data: r.isError ? null : JSON.parse(r.content[0].text) };
    };
    return { call, state, file };
  }

  test("turned off: the tools are listed and say how to turn them on", async () => {
    const { call } = await setup({ off: true });
    const r = await call("import_faceit_elo");
    assert.match(r.error ?? "", /FACEIT_ELO_DB/);
    assert.match(r.error ?? "", /FACEIT_API_KEY/);
  });

  test("without data: the link to open on faceit.com, for the configured player's FACEIT account", async () => {
    const { call } = await setup();
    const r = await call("import_faceit_elo");
    assert.equal(r.error, null);
    assert.equal(r.data.faceit_player_id, FACEIT_ID);
    assert.ok(r.data.steps.some((s: string) => s.includes(`https://www.faceit.com/api/statistics/v1/cs2/players/${FACEIT_ID}/seasons`)));
  });

  test("seasons pasted as text are stored and read back with the highest Elo", async () => {
    const { call } = await setup();
    const imp = await call("import_faceit_elo", { data: JSON.stringify(SEASONS) });
    assert.deepEqual(imp.data, { stored: "seasons", seasons: 3, faceit_player_id: FACEIT_ID, nickname: "Me" });
    const h = (await call("get_faceit_elo_history")).data;
    assert.deepEqual(h.current, { elo: 945, level: 4 });
    assert.deepEqual(h.highest_stored, { elo: 1058, season_id: "s-2" });
    assert.equal(h.seasons.length, 3);
    assert.equal(h.seasons[1].elo_highest, 1058);
    assert.equal(h.seasons[2].is_calibrating, true);
  });

  test("another player's JSON is refused and nothing is stored", async () => {
    const { call } = await setup();
    const other = { payload: { ...SEASONS.payload, id: OTHER_FACEIT_ID } };
    const r = await call("import_faceit_elo", { data: other });
    assert.match(r.error ?? "", /another|tracks Me/);
    assert.deepEqual((await call("get_faceit_elo_history")).data.seasons, []);
  });

  test("a match list with the Elo after each match is stored newest first", async () => {
    const { call } = await setup();
    const rows = [
      { matchId: "m-1", playerId: FACEIT_ID, elo: "1024", date: Date.UTC(2025, 9, 21, 18) },
      { matchId: "m-2", playerId: FACEIT_ID, elo: "1058", elo_delta: "28", date: Date.UTC(2025, 9, 21, 21) },
    ];
    const r = await call("import_faceit_elo", { data: { items: rows } });
    assert.equal(r.data.stored, "matches");
    const h = (await call("get_faceit_elo_history")).data;
    assert.deepEqual(h.matches.map((m: { match_id: string; elo: number; elo_delta: number | null }) => [m.match_id, m.elo, m.elo_delta]), [["m-2", 1058, 28], ["m-1", 1024, null]]);
    assert.equal(h.highest_stored.match_id, "m-2");
  });

  test("not JSON, or JSON of another kind: an error that says what to paste", async () => {
    const { call } = await setup();
    assert.match((await call("import_faceit_elo", { data: "<!DOCTYPE html>" })).error ?? "", /not valid JSON/);
    assert.match((await call("import_faceit_elo", { data: { hello: 1 } })).error ?? "", /neither seasons/);
  });

  test("the current Elo is stored when it changes, once per value; get_ranks of me records it too", async () => {
    const { call, state } = await setup();
    await call("get_faceit_elo_history");
    await call("get_faceit_elo_history");
    state.elo = 970;
    await call("get_ranks");
    state.elo = 951;
    const h = (await call("get_faceit_elo_history")).data;
    assert.deepEqual(h.snapshots.map((s: { elo: number }) => s.elo), [951, 970, 945]);
    assert.deepEqual(h.highest_stored.elo, 970);
  });

  test("the file keeps everything for the next start", async () => {
    const first = await setup();
    await first.call("import_faceit_elo", { data: SEASONS });
    const again = await setup({ file: first.file });
    assert.equal((await again.call("get_faceit_elo_history")).data.highest_stored.elo, 1058);
  });
});

describe("reading what is pasted", () => {
  test("seasons: the whole answer, or only its payload", () => {
    assert.equal(parseSeasons(SEASONS)?.player_id, FACEIT_ID);
    assert.equal(parseSeasons(SEASONS.payload)?.seasons.length, 3);
    assert.equal(parseSeasons({ payload: { cs2: { seasons: [] } } }), null);
  });

  test("matches: rows without an Elo or match ID are skipped, times as ISO", () => {
    const m = parseMatches([{ matchId: "a", elo: "1.016", date: "1761500000000" }, { matchId: "b" }, { elo: 900 }]);
    assert.equal(m?.matches.length, 1);
    assert.equal(m?.matches[0].elo, 1016);
    assert.equal(m?.matches[0].played_at, new Date(1761500000000).toISOString());
  });
});
