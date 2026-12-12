/** The HTTP server (built dist/) against the fake API: keys, token, sessions. */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startFakeApi, type FakeApi } from "./fake-api.js";
import { ME, OTHER } from "./fixtures.js";

let api: FakeApi;
before(async () => (api = await startFakeApi()));
after(() => api.close());

let nextPort = 39_100 + Math.floor(Math.random() * 500);
async function startServer(env: Record<string, string>) {
  const port = nextPort++;
  const child: ChildProcess = spawn(process.execPath, ["dist/index.js"], {
    env: { PATH: process.env.PATH, MCP_TRANSPORT: "http", PORT: String(port), LEETIFY_API_BASE_URL: api.url, LEETIFY_CACHE_TTL_SECONDS: "0", ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let log = "";
    child.stderr!.on("data", (d) => {
      log += d;
      if (log.includes("listening")) resolve();
    });
    child.on("exit", () => reject(new Error(`server exited: ${log}`)));
  });
  return { url: `http://127.0.0.1:${port}`, stop: () => child.kill() };
}

async function connect(base: string, query = "", headers: Record<string, string> = {}) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp${query}`), { requestInit: { headers } }));
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  if (r.isError) throw new Error(r.content[0].text);
  return JSON.parse(r.content[0].text);
}

/** The Authorization header the fake API saw on the last request. */
const lastKey = () => api.requests.at(-1)?.authorization;

describe("without a server key", () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  before(async () => (s = await startServer({})));
  after(() => s.stop());

  test("a client without a key is refused", async () => {
    await assert.rejects(connect(s.url), /X-Leetify-Api-Key/);
  });

  test("the key from the header is used", async () => {
    const c = await connect(s.url, "", { "X-Leetify-Api-Key": "header-key" });
    await call(c, "get_profile", { player: ME });
    assert.equal(lastKey(), "Bearer header-key");
  });

  test("the key from the URL is used", async () => {
    const c = await connect(s.url, "?leetify_key=url-key");
    await call(c, "get_profile", { player: ME });
    assert.equal(lastKey(), "Bearer url-key");
  });

  test("each session keeps its own player", async () => {
    const a = await connect(s.url, "?leetify_key=a");
    const b = await connect(s.url, "?leetify_key=b");
    await call(a, "set_context", { player: ME });
    await call(b, "set_context", { player: OTHER });
    assert.equal((await call(a, "get_kd")).steam64_id, ME);
    assert.equal(lastKey(), "Bearer a");
    assert.equal((await call(b, "get_kd")).steam64_id, OTHER);
    assert.equal(lastKey(), "Bearer b");
  });

  test("health check", async () => {
    const r = await fetch(`${s.url}/health`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).status, "ok");
  });
});

describe("with a server key, player and token", () => {
  let s: Awaited<ReturnType<typeof startServer>>;
  before(async () => (s = await startServer({ LEETIFY_API_KEY: "server-key", LEETIFY_STEAM64_ID: ME, MCP_AUTH_TOKEN: "t0ken" })));
  after(() => s.stop());

  test("the token is required (header or URL)", async () => {
    await assert.rejects(connect(s.url), /token/);
    await assert.rejects(connect(s.url, "?token=wrong"), /token/);
    await connect(s.url, "?token=t0ken");
    await connect(s.url, "", { Authorization: "Bearer t0ken" });
  });

  test("the server key is used when the client sends none", async () => {
    const c = await connect(s.url, "?token=t0ken");
    assert.equal((await call(c, "get_adr")).steam64_id, ME);
    assert.equal(lastKey(), "Bearer server-key");
  });

  test("a client's own key takes precedence", async () => {
    const c = await connect(s.url, "?token=t0ken&leetify_key=own-key");
    await call(c, "get_adr");
    assert.equal(lastKey(), "Bearer own-key");
    assert.equal((await call(c, "validate_api_key")).api_key_source, "client");
  });
});
