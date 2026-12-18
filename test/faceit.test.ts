/** FACEIT Elo tracking: import from faceit.com, current Elo from Leetify, one SQLite file. No FACEIT API. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LeetifyClient } from "../src/leetify.js";
import { InternalClient } from "../src/internal.js";
import { configuredFaceit, registerTools } from "../src/tools.js";
import { EloStore, parseAccount, parseMatches, parseSeasons, pollElo } from "../src/faceit.js";
import { startFakeApi, type FakeApi } from "./fake-api.js";
import { startFakeInternal, type FakeInternal } from "./fake-internal.js";
import { ME } from "./fixtures.js";

const FACEIT_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_FACEIT_ID = "00000000-0000-4000-8000-000000000002";

const hasSqlite = await import("node:sqlite").then(() => true, () => false);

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
/** FACEIT's answer for the nickname Leetify has ("tester" in the fake). */
const ACCOUNT = { result: "ok", payload: { id: FACEIT_ID, nickname: "tester", games: {} } };

describe("FACEIT Elo tracking", { skip: !hasSqlite && "node:sqlite needs Node.js 22.13 or newer" }, () => {
  let api: FakeApi;
  let internal: FakeInternal;
  let dir: string;
  const stores: EloStore[] = [];
  before(async () => {
    api = await startFakeApi();
    internal = await startFakeInternal();
    dir = mkdtempSync(join(tmpdir(), "faceit-elo-"));
  });
  after(async () => {
    for (const s of stores) s.close();
    await api.close();
    await internal.close();
    rmSync(dir, { recursive: true, force: true });
  });

  let n = 0;
  async function setup(opts: { file?: string; off?: boolean; unofficial?: boolean; shared?: boolean } = {}) {
    internal.faceitElo = 945;
    const file = opts.file ?? join(dir, `elo-${++n}.sqlite`);
    const store = await EloStore.open(file);
    stores.push(store);
    const server = new McpServer({ name: "test", version: "0" });
    registerTools(server, {
      client: new LeetifyClient({ apiKey: "test-key", baseUrl: api.url, timeoutMs: 5000, cacheTtlMs: 0 }),
      keySource: "server",
      defaultPlayer: opts.shared ? undefined : ME,
      allowOtherPlayers: true,
      internal: opts.unofficial === false ? undefined : new InternalClient({ baseUrl: internal.url, timeoutMs: 5000, cacheTtlMs: 0 }),
      faceit: opts.off ? undefined : store,
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const call = async (name: string, args: Record<string, unknown> = {}) => {
      const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
      return { error: r.isError ? r.content[0].text : null, data: r.isError ? null : JSON.parse(r.content[0].text) };
    };
    return { call, file };
  }

  test("turned off: the tools are listed and say how to turn them on, without a FACEIT key", async () => {
    const { call } = await setup({ off: true });
    const r = await call("import_faceit_elo");
    assert.match(r.error ?? "", /FACEIT_ELO_DB/);
    assert.doesNotMatch(r.error ?? "", /FACEIT_API_KEY/);
  });

  test("first the FACEIT account by the nickname Leetify has, then the seasons link", async () => {
    const { call } = await setup();
    const first = (await call("import_faceit_elo")).data;
    assert.ok(first.steps[0].includes("https://api.faceit.com/users/v1/nicknames/tester"));
    const acc = (await call("import_faceit_elo", { data: JSON.stringify(ACCOUNT) })).data;
    assert.equal(acc.stored, "account");
    assert.ok(acc.steps.some((s: string) => s.includes(`https://www.faceit.com/api/statistics/v1/cs2/players/${FACEIT_ID}/seasons`)));
    // Called again without data, it goes straight to the seasons link.
    assert.equal((await call("import_faceit_elo")).data.faceit_id, FACEIT_ID);
  });

  test("an account with another nickname than Leetify's is refused", async () => {
    const { call } = await setup();
    const r = await call("import_faceit_elo", { data: { payload: { id: OTHER_FACEIT_ID, nickname: "someone" } } });
    assert.match(r.error ?? "", /someone.*tester/);
  });

  test("seasons pasted as text are stored and read back with the highest Elo", async () => {
    const { call } = await setup();
    assert.deepEqual((await call("import_faceit_elo", { data: JSON.stringify(SEASONS) })).data, { stored: "seasons", seasons: 3 });
    const h = (await call("get_faceit_elo_history")).data;
    assert.equal(h.faceit_id, FACEIT_ID);
    assert.equal(h.nickname, "tester");
    assert.deepEqual(h.current, { elo: 945, level: 4 });
    assert.deepEqual(h.highest_stored, { elo: 1058, season_id: "s-2" });
    assert.equal(h.seasons.length, 3);
    assert.equal(h.seasons[2].is_calibrating, true);
  });

  test("once the account is known, another account's JSON is refused and nothing is stored", async () => {
    const { call } = await setup();
    await call("import_faceit_elo", { data: ACCOUNT });
    const r = await call("import_faceit_elo", { data: { payload: { ...SEASONS.payload, id: OTHER_FACEIT_ID } } });
    assert.match(r.error ?? "", /Nothing was stored/);
    assert.deepEqual((await call("get_faceit_elo_history")).data.seasons, []);
  });

  test("a match list with the Elo after each match is stored newest first", async () => {
    const { call } = await setup();
    const rows = [
      { matchId: "m-1", playerId: FACEIT_ID, elo: "1024", date: Date.UTC(2025, 9, 21, 18) },
      { matchId: "m-2", playerId: FACEIT_ID, elo: "1058", elo_delta: "28", date: Date.UTC(2025, 9, 21, 21) },
    ];
    assert.equal((await call("import_faceit_elo", { data: { items: rows } })).data.stored, "matches");
    const h = (await call("get_faceit_elo_history")).data;
    assert.deepEqual(h.matches.map((m: { match_id: string; elo: number; elo_delta: number | null }) => [m.match_id, m.elo, m.elo_delta]), [["m-2", 1058, 28], ["m-1", 1024, null]]);
    assert.equal(h.highest_stored.match_id, "m-2");
  });

  test("not JSON, or JSON of another kind: an error that says what to paste", async () => {
    const { call } = await setup();
    assert.match((await call("import_faceit_elo", { data: "<!DOCTYPE html>" })).error ?? "", /not valid JSON/);
    assert.match((await call("import_faceit_elo", { data: { hello: 1 } })).error ?? "", /no FACEIT account, seasons/);
  });

  test("the current Elo from Leetify is stored when it changes, once per value; get_ranks of me records it too", async () => {
    const { call } = await setup();
    await call("get_faceit_elo_history");
    await call("get_faceit_elo_history");
    internal.faceitElo = 970;
    await call("get_faceit_elo_history");
    await call("get_ranks"); // the extension summary in the fake says 945
    const h = (await call("get_faceit_elo_history")).data;
    assert.deepEqual(h.snapshots.map((s: { elo: number }) => s.elo), [970, 945, 970, 945]);
    assert.equal(h.highest_stored.elo, 970);
  });

  test("without the unofficial tools, the Elo is the public API's (none in the fake) and the nickname is asked for", async () => {
    const { call } = await setup({ unofficial: false });
    const h = await call("get_faceit_elo_history");
    assert.equal(h.error, null);
    assert.deepEqual(h.data.snapshots, []);
    assert.equal((await call("import_faceit_elo")).data.needs, "nickname");
    const withName = (await call("import_faceit_elo", { nickname: "tester" })).data;
    assert.ok(withName.steps[0].includes("https://api.faceit.com/users/v1/nicknames/tester"));
    // The nickname is remembered.
    assert.equal((await call("import_faceit_elo")).data.nickname, "tester");
  });

  test("a nickname given by the user replaces Leetify's and the account found for it", async () => {
    const { call } = await setup();
    await call("import_faceit_elo", { data: ACCOUNT });
    const r = (await call("import_faceit_elo", { nickname: "newname" })).data;
    assert.ok(r.steps[0].includes("/nicknames/newname"));
    assert.match((await call("import_faceit_elo", { data: ACCOUNT })).error ?? "", /tester.*newname/);
    const renamed = { payload: { id: OTHER_FACEIT_ID, nickname: "NewName" } };
    assert.equal((await call("import_faceit_elo", { data: renamed })).data.faceit_id, OTHER_FACEIT_ID);
  });

  test("shared instance: \"me\" comes from set_context, and without it the tools say so", async () => {
    const { call } = await setup({ shared: true });
    assert.match((await call("get_faceit_elo_history")).error ?? "", /set_context/);
    await call("set_context", { player: ME });
    await call("import_faceit_elo", { data: SEASONS });
    assert.equal((await call("get_faceit_elo_history")).data.highest_stored.elo, 1058);
  });

  test("the file keeps everything for the next start", async () => {
    const first = await setup();
    await first.call("import_faceit_elo", { data: SEASONS });
    const again = await setup({ file: first.file });
    assert.equal((await again.call("get_faceit_elo_history")).data.highest_stored.elo, 1058);
  });

  test("the scheduled check: at most once per interval, also across processes on one file", async () => {
    const file = join(dir, `elo-${++n}.sqlite`);
    const a = await EloStore.open(file);
    const b = await EloStore.open(file); // a second server process
    stores.push(a, b);
    const hour = 60 * 60_000;
    const t0 = new Date("2026-12-18T10:00:00Z");
    assert.equal(a.claimPoll(ME, t0, hour), true);
    assert.equal(b.claimPoll(ME, new Date(t0.getTime() + 10 * 60_000), hour), false);
    assert.equal(a.claimPoll("76561190000000002", t0, hour), true, "per player");
    assert.equal(b.claimPoll(ME, new Date(t0.getTime() + hour), hour), true);
  });

  test("the scheduled check stores the configured player's Elo when it changed", async () => {
    internal.faceitElo = 945;
    const store = await EloStore.open(join(dir, `elo-${++n}.sqlite`));
    stores.push(store);
    let now = new Date("2026-12-18T10:00:00Z");
    const deps = {
      faceit: store,
      defaultPlayer: ME,
      client: new LeetifyClient({ apiKey: "test-key", baseUrl: api.url, timeoutMs: 5000, cacheTtlMs: 0 }),
      internal: new InternalClient({ baseUrl: internal.url, timeoutMs: 5000, cacheTtlMs: 0 }),
    };
    const f = { ...configuredFaceit(deps)!, now: () => now };
    const hour = 60 * 60_000;
    assert.equal(await pollElo(f, hour), true);
    assert.deepEqual(store.snapshots(ME).map((s) => [s.elo, s.level]), [[945, 4]]);
    internal.faceitElo = 990;
    now = new Date(now.getTime() + 30 * 60_000);
    assert.equal(await pollElo(f, hour), false, "not again within the hour");
    now = new Date(now.getTime() + 30 * 60_000);
    assert.equal(await pollElo(f, hour), true);
    assert.deepEqual(store.snapshots(ME).map((s) => s.elo), [990, 945]);
    assert.equal(store.account(ME).nickname, "tester", "Leetify's nickname is kept as a default");

    // Nothing to check without a configured player (a shared instance) or without tracking.
    assert.equal(configuredFaceit({ ...deps, defaultPlayer: undefined }), undefined);
    assert.equal(configuredFaceit({ ...deps, faceit: undefined }), undefined);
  });
});

describe("reading what is pasted", () => {
  test("seasons: the whole answer, or only its payload", () => {
    assert.equal(parseSeasons(SEASONS)?.faceit_id, FACEIT_ID);
    assert.equal(parseSeasons(SEASONS.payload)?.seasons.length, 3);
    assert.equal(parseSeasons({ payload: { cs2: { seasons: [] } } }), null);
  });

  test("matches: rows without an Elo or match ID are skipped, times as ISO", () => {
    const m = parseMatches([{ matchId: "a", elo: "1.016", date: "1761500000000" }, { matchId: "b" }, { elo: 900 }]);
    assert.equal(m?.matches.length, 1);
    assert.equal(m?.matches[0].elo, 1016);
    assert.equal(m?.matches[0].played_at, new Date(1761500000000).toISOString());
  });

  test("account: id and nickname", () => {
    assert.deepEqual(parseAccount(ACCOUNT), { faceit_id: FACEIT_ID, nickname: "tester" });
    assert.equal(parseAccount(SEASONS), null);
  });
});
