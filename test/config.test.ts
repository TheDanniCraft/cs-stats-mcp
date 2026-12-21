import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.js";

const VARS = ["LEETIFY_API_KEY", "LEETIFY_STEAM64_ID", "LEETIFY_DEFAULT_PLAYER", "LEETIFY_ALLOW_OTHER_PLAYERS", "LEETIFY_CACHE_TTL_SECONDS", "MCP_TRANSPORT", "LEETIFY_UNOFFICIAL", "LEETIFY_SESSION_TOKEN", "CS2_CALLOUTS_URL", "CS2_MAP_DATA_URL", "CS2_NAVMESH_URL", "FACEIT_ELO_DB", "FACEIT_ELO_POLL_MINUTES", "FACEIT_SEASON_START"];
const saved = Object.fromEntries(VARS.map((v) => [v, process.env[v]]));
afterEach(() => {
  for (const v of VARS) saved[v] === undefined ? delete process.env[v] : (process.env[v] = saved[v]);
});
const env = (vars: Record<string, string>) => {
  for (const v of VARS) delete process.env[v];
  Object.assign(process.env, vars);
};

test("stdio needs a key", () => {
  env({});
  assert.throws(() => loadConfig([]), /LEETIFY_API_KEY is required/);
  env({ LEETIFY_API_KEY: "k" });
  assert.equal(loadConfig([]).transport, "stdio");
});

test("HTTP runs without a key (clients bring their own)", () => {
  env({});
  const c = loadConfig(["--http"]);
  assert.equal(c.transport, "http");
  assert.equal(c.apiKey, undefined);
});

test("cache is capped at 8 hours", () => {
  env({ LEETIFY_API_KEY: "k", LEETIFY_CACHE_TTL_SECONDS: "28801" });
  assert.throws(() => loadConfig([]), /at most 28800/);
  env({ LEETIFY_API_KEY: "k", LEETIFY_CACHE_TTL_SECONDS: "28800" });
  assert.equal(loadConfig([]).cacheTtlMs, 28_800_000);
});

test("restricting to one player needs that player", () => {
  env({ LEETIFY_API_KEY: "k", LEETIFY_ALLOW_OTHER_PLAYERS: "false" });
  assert.throws(() => loadConfig([]), /needs LEETIFY_STEAM64_ID/);
});

test("unofficial tools are off by default; a session token needs them on", () => {
  env({ LEETIFY_API_KEY: "k" });
  assert.equal(loadConfig([]).unofficial, false);
  env({ LEETIFY_API_KEY: "k", LEETIFY_SESSION_TOKEN: "t" });
  assert.throws(() => loadConfig([]), /LEETIFY_UNOFFICIAL=true/);
  env({ LEETIFY_API_KEY: "k", LEETIFY_UNOFFICIAL: "true", LEETIFY_SESSION_TOKEN: "t" });
  assert.throws(() => loadConfig([]), /needs LEETIFY_STEAM64_ID/); // never on a shared instance
  env({ LEETIFY_API_KEY: "k", LEETIFY_STEAM64_ID: "76561190000000001", LEETIFY_UNOFFICIAL: "true", LEETIFY_SESSION_TOKEN: "Bearer t" });
  const c = loadConfig([]);
  assert.equal(c.unofficial, true);
  assert.equal(c.sessionToken, "t");
});

test("callouts come from awpy-data unless set elsewhere or off", () => {
  env({ LEETIFY_API_KEY: "k" });
  assert.match(loadConfig([]).calloutsUrl, /awpy-data\/releases\/latest\/download\/callouts\.json$/);
  env({ LEETIFY_API_KEY: "k", CS2_CALLOUTS_URL: "off" });
  assert.equal(loadConfig([]).calloutsUrl, "");
  env({ LEETIFY_API_KEY: "k", CS2_CALLOUTS_URL: "https://example.invalid/c.json" });
  assert.equal(loadConfig([]).calloutsUrl, "https://example.invalid/c.json");
});

test("radar data comes from awpy-data unless set elsewhere or off", () => {
  env({ LEETIFY_API_KEY: "k" });
  assert.match(loadConfig([]).mapDataUrl, /awpy-data\/releases\/latest\/download\/map_data\.json$/);
  env({ LEETIFY_API_KEY: "k", CS2_MAP_DATA_URL: "off" });
  assert.equal(loadConfig([]).mapDataUrl, "");
});

test("navigation meshes come from awpy-data unless set elsewhere or off", () => {
  env({ LEETIFY_API_KEY: "k" });
  assert.match(loadConfig([]).navMeshUrl, /awpy-data\/releases\/latest\/download\/navs\.zip$/);
  env({ LEETIFY_API_KEY: "k", CS2_NAVMESH_URL: "off" });
  assert.equal(loadConfig([]).navMeshUrl, "");
  env({ LEETIFY_API_KEY: "k", CS2_NAVMESH_URL: "https://example.invalid/n.zip" });
  assert.equal(loadConfig([]).navMeshUrl, "https://example.invalid/n.zip");
});

test("FACEIT Elo tracking needs only the file, also on a shared instance", () => {
  env({ LEETIFY_API_KEY: "k", FACEIT_ELO_DB: "/data/elo.sqlite" });
  assert.equal(loadConfig([]).faceitEloDb, "/data/elo.sqlite");
  env({ LEETIFY_API_KEY: "k", LEETIFY_STEAM64_ID: "76561190000000001", FACEIT_ELO_DB: "/data/elo.sqlite" });
  assert.equal(loadConfig([]).faceitEloDb, "/data/elo.sqlite");
});

test("FACEIT Elo check: hourly by default, 0 turns it off, at least 5 minutes", () => {
  env({ LEETIFY_API_KEY: "k" });
  assert.equal(loadConfig([]).faceitPollMinutes, 60);
  env({ LEETIFY_API_KEY: "k", FACEIT_ELO_POLL_MINUTES: "0" });
  assert.equal(loadConfig([]).faceitPollMinutes, 0);
  env({ LEETIFY_API_KEY: "k", FACEIT_ELO_POLL_MINUTES: "15" });
  assert.equal(loadConfig([]).faceitPollMinutes, 15);
  env({ LEETIFY_API_KEY: "k", FACEIT_ELO_POLL_MINUTES: "2" });
  assert.throws(() => loadConfig([]), /at least 5/);
});

test("FACEIT season start: a date, unset by default", () => {
  env({ LEETIFY_API_KEY: "k" });
  assert.equal(loadConfig([]).faceitSeasonStart, undefined);
  env({ LEETIFY_API_KEY: "k", FACEIT_SEASON_START: "2026-10-01" });
  assert.equal(loadConfig([]).faceitSeasonStart, "2026-10-01T00:00:00.000Z");
  env({ LEETIFY_API_KEY: "k", FACEIT_SEASON_START: "soon" });
  assert.throws(() => loadConfig([]), /FACEIT_SEASON_START must be a date/);
});
