/** The MCP tools against the fake API: passthrough, computed values, "me", errors. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LeetifyClient } from "../src/leetify.js";
import { registerTools, type ToolContext } from "../src/tools.js";
import { startFakeApi, type FakeApi } from "./fake-api.js";
import { MATCHES, ME, OTHER, profile } from "./fixtures.js";

let api: FakeApi;
before(async () => (api = await startFakeApi()));
after(() => api.close());

async function connect(opts: Partial<ToolContext> = {}) {
  const server = new McpServer({ name: "test", version: "0" });
  registerTools(server, {
    client: new LeetifyClient({ apiKey: "test-key", baseUrl: api.url, timeoutMs: 5000, cacheTtlMs: 0 }),
    keySource: "server",
    defaultPlayer: ME,
    allowOtherPlayers: true,
    ...opts,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}

type Result = { content: { type: string; text: string }[]; isError?: boolean };
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as Result;
  if (r.isError) throw new Error(r.content[0].text);
  return { data: JSON.parse(r.content[0].text), credit: r.content[1]?.text ?? "" };
}
async function callError(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as Result;
  assert.equal(r.isError, true, `${name} should fail`);
  return r.content[0].text;
}

describe("endpoint tools pass Leetify's data through unchanged", () => {
  test("get_profile", async () => {
    const c = await connect();
    const { data } = await call(c, "get_profile", { include_recent_matches: true });
    assert.deepEqual(data, profile(ME));
  });

  test("get_profile leaves the recent matches out by default", async () => {
    const { data } = await call(await connect(), "get_profile");
    const { recent_matches, ...rest } = profile(ME);
    assert.deepEqual(data, { ...rest, recent_matches_count: recent_matches.length });
  });

  test("get_match with full=true", async () => {
    const { data } = await call(await connect(), "get_match", { game_id: "g2", full: true });
    assert.deepEqual(data, JSON.parse(JSON.stringify(MATCHES[1])));
  });

  test("get_match_by_source", async () => {
    const { data } = await call(await connect(), "get_match_by_source", { data_source: "faceit", data_source_id: "src-g3" });
    assert.equal(data.game_id, "g3");
    assert.equal(data.teams.length, 2);
  });

  test("get_match_history keeps the API's per-match values", async () => {
    const { data } = await call(await connect(), "get_match_history");
    assert.deepEqual(data.map((l: { game_id: string }) => l.game_id), ["g3", "g2", "g1"]); // newest first
    const g1 = data.find((l: { game_id: string }) => l.game_id === "g1");
    assert.equal(g1.dpr, 100);
    assert.equal(g1.kd_ratio, 1.5);
    assert.equal(g1.leetify_rating, 0.05);
    assert.equal(g1.outcome, "win");
  });

  test("every result credits Leetify and links to the profile", async () => {
    const { credit } = await call(await connect(), "get_adr");
    assert.match(credit, /Data Provided by Leetify/);
    assert.match(credit, new RegExp(`View on Leetify: https://leetify.com/app/profile/${ME}`));
  });
});

describe("computed values", () => {
  test("get_adr: total damage / rounds", async () => {
    const { data } = await call(await connect(), "get_adr");
    assert.deepEqual(data.computed.dpr, 93.33);
    assert.equal(data.computed.total_damage, 5600);
    assert.equal(data.computed.rounds_count, 60);
    assert.deepEqual(data.per_match.map((m: { dpr: number }) => m.dpr), [100, 80, 100]);
  });

  test("get_kd: total kills / total deaths", async () => {
    const { data } = await call(await connect(), "get_kd");
    assert.equal(data.computed.kd_ratio, 1.3);
  });

  test("get_headshot_rate: hs kills / kills", async () => {
    const { data } = await call(await connect(), "get_headshot_rate");
    assert.equal(data.computed.hs_kill_share, 0.5);
  });

  test("get_win_rate: outcome from team scores", async () => {
    const { data } = await call(await connect(), "get_win_rate");
    assert.deepEqual([data.computed.wins, data.computed.losses, data.computed.ties], [2, 1, 0]);
    assert.equal(data.computed.win_share, 0.6667);
  });

  test("get_leetify_rating: weighted by rounds", async () => {
    const { data } = await call(await connect(), "get_leetify_rating");
    assert.equal(data.computed.leetify_rating, 0.026);
  });

  test("filters by map and data source", async () => {
    const c = await connect();
    assert.equal((await call(c, "get_adr", { map: "mirage" })).data.computed.dpr, 100);
    assert.equal((await call(c, "get_adr", { data_source: "faceit" })).data.per_match.length, 1);
    assert.equal((await call(c, "get_adr", { matches: 1 })).data.per_match[0].game_id, "g3");
  });

  test("get_map_stats groups by map", async () => {
    const { data } = await call(await connect(), "get_map_stats");
    const mirage = data.computed.by_map.find((m: { map_name: string }) => m.map_name === "de_mirage");
    assert.equal(mirage.matches, 2);
    assert.equal(mirage.wins, 2);
  });
});

describe("ranks", () => {
  test("expired ranks fall back to the last match of that mode", async () => {
    const { data } = await call(await connect(), "get_ranks");
    assert.equal(data.rank.premier, 13214);
    assert.equal(data.rank.wingman, 14); // newest Wingman match, not the older 12
    assert.equal(data.rank.faceit_level, null);
    assert.deepEqual(data.rank.competitive, [{ map_name: "de_mirage", rank: 9 }]);
    assert.equal(data.api.wingman, null); // raw value kept as Leetify sent it
  });
});

describe('"me"', () => {
  test("a configured player is used and set_context is not offered", async () => {
    const c = await connect();
    const names = (await c.listTools()).tools.map((t) => t.name);
    assert.ok(!names.includes("set_context"));
    assert.equal((await call(c, "get_adr")).data.steam64_id, ME);
  });

  test("without one, tools ask for set_context, which lasts for the session", async () => {
    const c = await connect({ defaultPlayer: undefined });
    assert.ok((await c.listTools()).tools.some((t) => t.name === "set_context"));
    assert.match(await callError(c, "get_adr"), /set_context/);
    const { data } = await call(c, "set_context", { player: `https://steamcommunity.com/profiles/${ME}` });
    assert.equal(data.my_player.steam64_id, ME);
    assert.equal((await call(c, "get_adr")).data.steam64_id, ME);
    assert.equal((await call(c, "validate_api_key")).data.my_player_source, "set_context");
  });

  test("sessions don't share their context", async () => {
    const a = await connect({ defaultPlayer: undefined });
    const b = await connect({ defaultPlayer: undefined });
    await call(a, "set_context", { player: ME });
    await call(b, "set_context", { player: OTHER });
    assert.equal((await call(a, "get_adr")).data.steam64_id, ME);
    assert.equal((await call(b, "get_adr")).data.steam64_id, OTHER);
  });

  test("compare_players with one player compares with me", async () => {
    const { data } = await call(await connect(), "compare_players", { players: [OTHER] });
    const ids = JSON.stringify(data);
    assert.ok(ids.includes(ME) && ids.includes(OTHER));
  });

  test("LEETIFY_ALLOW_OTHER_PLAYERS=false only allows the configured player", async () => {
    const c = await connect({ allowOtherPlayers: false });
    assert.match(await callError(c, "get_adr", { player: OTHER }), /only looks up its configured player/);
    assert.equal((await call(c, "get_adr", { player: ME })).data.steam64_id, ME);
  });
});

describe("errors", () => {
  test("unknown player", async () => {
    assert.match(await callError(await connect(), "get_profile", { player: "76561199999999999" }), /Player not found/);
  });

  test("rate limit", async () => {
    api.failWith = { status: 429, retryAfter: "17" };
    try {
      assert.match(await callError(await connect(), "get_profile"), /rate limit.*17 seconds/);
    } finally {
      api.failWith = undefined;
    }
  });

  test("invalid key", async () => {
    api.failWith = { status: 401 };
    try {
      const c = await connect();
      assert.match(await callError(c, "get_profile"), /rejected the API key/);
      assert.equal((await call(c, "validate_api_key")).data.valid, false);
    } finally {
      api.failWith = undefined;
    }
  });
});
