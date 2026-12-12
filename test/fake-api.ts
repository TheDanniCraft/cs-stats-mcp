/** A local stand-in for the Leetify API that serves the fixtures and records requests. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { MATCHES, profile } from "./fixtures.js";

export interface FakeApi {
  url: string;
  requests: { path: string; authorization?: string }[];
  /** Respond to the next requests with this status instead (e.g. 429). */
  failWith?: { status: number; retryAfter?: string };
  close(): Promise<void>;
}

export async function startFakeApi(): Promise<FakeApi> {
  const api = { requests: [] } as unknown as FakeApi;
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    api.requests.push({ path: url.pathname + url.search, authorization: req.headers.authorization });
    const send = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));

    if (api.failWith) return send(api.failWith.status, { error: "fail" }, api.failWith.retryAfter ? { "Retry-After": api.failWith.retryAfter } : {});
    if (!req.headers.authorization?.startsWith("Bearer ")) return send(401, { error: "missing key" });

    const steam64 = url.searchParams.get("steam64_id");
    switch (url.pathname) {
      case "/api-key/validate":
        return res.writeHead(200).end("OK");
      case "/v3/profile":
        return steam64?.startsWith("7656119000") ? send(200, profile(steam64)) : send(404, { error: "not found" });
      case "/v3/profile/matches":
        // The real endpoint returns only the queried player's line per match.
        return send(200, MATCHES.map((m) => ({ ...m, stats: m.stats.filter((s) => s.steam64_id === steam64) })));
    }
    const m = url.pathname.match(/^\/v2\/matches\/(.+)$/);
    if (m) {
      const [a, b] = m[1].split("/");
      const found = MATCHES.find((x) => (b ? x.data_source === a && x.data_source_match_id === b : x.id === a));
      return found ? send(200, found) : send(404, { error: "not found" });
    }
    send(404, { error: "unknown path" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api.close = () => new Promise((r) => server.close(() => r()));
  return api;
}
