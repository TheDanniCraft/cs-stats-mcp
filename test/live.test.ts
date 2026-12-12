/**
 * Live check against the real Leetify API: fetches the raw responses directly
 * and compares them with what the MCP tools return, in the same run. Nothing
 * is stored. Skipped unless LEETIFY_API_KEY and LEETIFY_TEST_PLAYER (a Steam64
 * ID) are set; in CI they come from repository secrets.
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { LeetifyClient, type Match } from "../src/leetify.js";
import { registerTools } from "../src/tools.js";
import { InternalClient } from "../src/internal.js";

const KEY = process.env.LEETIFY_API_KEY;
const PLAYER = process.env.LEETIFY_TEST_PLAYER;
const BASE = "https://api-public.cs-prod.leetify.com";
const INTERNAL = "https://api.cs-prod.leetify.com";

async function raw<T>(path: string): Promise<T> {
  const res = await fetch(BASE + path, { headers: { Authorization: `Bearer ${KEY}` } });
  assert.equal(res.status, 200, `${path} returned ${res.status}`);
  return (await res.json()) as T;
}

async function mcp(unofficial = false) {
  const server = new McpServer({ name: "live", version: "0" });
  registerTools(server, {
    client: new LeetifyClient({ apiKey: KEY, baseUrl: BASE, timeoutMs: 20_000, cacheTtlMs: 0 }),
    keySource: "server",
    defaultPlayer: PLAYER,
    allowOtherPlayers: true,
    internal: unofficial ? new InternalClient({ baseUrl: INTERNAL, timeoutMs: 20_000, cacheTtlMs: 0 }) : undefined,
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "live", version: "0" });
  await client.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    assert.ok(!r.isError, r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
}

const sum = (xs: Match[], f: (m: Match["stats"][number]) => number) =>
  xs.reduce((a, m) => a + f(m.stats.find((s) => s.steam64_id === PLAYER)!), 0);

describe("live Leetify API", { skip: !KEY || !PLAYER ? "set LEETIFY_API_KEY and LEETIFY_TEST_PLAYER" : false }, () => {
  test("the key is valid", async () => {
    const call = await mcp();
    assert.equal((await call("validate_api_key")).valid, true);
  });

  test("get_profile returns the API's profile unchanged", async () => {
    const call = await mcp();
    const [api, tool] = await Promise.all([raw(`/v3/profile?steam64_id=${PLAYER}`), call("get_profile", { include_recent_matches: true })]);
    assert.deepEqual(tool, api);
  });

  test("get_match returns the API's match unchanged", async () => {
    const call = await mcp();
    const matches = await raw<Match[]>(`/v3/profile/matches?steam64_id=${PLAYER}`);
    const id = matches[0].id;
    const [api, tool] = await Promise.all([raw(`/v2/matches/${id}`), call("get_match", { game_id: id, full: true })]);
    assert.deepEqual(tool, api);
  });

  test("get_adr: per-match values unchanged, total computed correctly", async () => {
    const call = await mcp();
    const [all, tool] = await Promise.all([raw<Match[]>(`/v3/profile/matches?steam64_id=${PLAYER}`), call("get_adr", { matches: 10 })]);
    const last10 = [...all].sort((a, b) => b.finished_at.localeCompare(a.finished_at)).slice(0, 10);
    assert.deepEqual(
      tool.per_match.map((m: { dpr: number }) => m.dpr),
      last10.map((m) => m.stats.find((s) => s.steam64_id === PLAYER)!.dpr),
    );
    const expected = Math.round((sum(last10, (s) => s.total_damage) / sum(last10, (s) => s.rounds_count)) * 100) / 100;
    assert.equal(tool.computed.dpr, expected);
  });

  test("get_ranks keeps the API's raw rank fields", async () => {
    const call = await mcp();
    const [api, tool] = await Promise.all([raw<{ ranks: Record<string, unknown> }>(`/v3/profile?steam64_id=${PLAYER}`), call("get_ranks")]);
    const { competitive, ...rest } = api.ranks;
    assert.deepEqual(tool.api, rest);
  });

  // Leetify's internal API, without login: checks that the undocumented endpoints still answer
  // in the shape the unofficial tools expect.
  test("unofficial: get_skill_breakdown matches the internal summary", async () => {
    const call = await mcp(true);
    const res = await fetch(`${INTERNAL}/api/profile/${PLAYER}/browser-extension-summary`);
    assert.equal(res.status, 200);
    const api = (await res.json()) as { aimRatingSkills: unknown };
    assert.deepEqual((await call("get_skill_breakdown")).aim_skills, api.aimRatingSkills);
  });

  test("unofficial: match details and rating trend answer", async () => {
    const call = await mcp(true);
    const id = (await raw<Match[]>(`/v3/profile/matches?steam64_id=${PLAYER}`))[0].id;
    const details = await call("get_match_details", { game_id: id });
    assert.ok(details.players.some((p: { steam64Id: string }) => p.steam64Id === PLAYER));
    const trend = await call("get_rating_trend", { matches: 3 });
    assert.equal(trend.per_match.length, 3);
    assert.equal(typeof trend.per_match[0].hltvRating, "number");
  });
});
