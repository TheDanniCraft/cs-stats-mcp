/**
 * Resolves Steam custom profile URLs (steamcommunity.com/id/<name>) to
 * Steam64 IDs through Steam's public XML profile view. No API key needed.
 */
import { LeetifyError } from "./leetify.js";

const cache = new Map<string, { expires: number; steam64: string }>();
const TTL_MS = 60 * 60 * 1000;

export async function resolveVanity(name: string, timeoutMs: number): Promise<string> {
  const key = name.toLowerCase();
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.steam64;

  let xml: string;
  try {
    const res = await fetch(`https://steamcommunity.com/id/${encodeURIComponent(name)}/?xml=1`, {
      headers: { "User-Agent": "cs-stats-mcp" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 429) throw new Error("Steam is rate-limiting lookups right now, try again in a minute");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    xml = await res.text();
  } catch (e) {
    throw new LeetifyError(`Could not look up the Steam custom URL "${name}": ${e instanceof Error ? e.message : e}. Use the Steam64 ID instead.`);
  }

  const steam64 = xml.match(/<steamID64>(7656119\d{10})<\/steamID64>/)?.[1];
  if (!steam64) {
    throw new LeetifyError(
      `No Steam profile uses the custom URL "${name}" (steamcommunity.com/id/${name}). Note that this is the custom URL, not the display name. Use the Steam64 ID or profile link instead.`,
    );
  }
  if (cache.size > 1000) cache.clear();
  cache.set(key, { expires: Date.now() + TTL_MS, steam64 });
  return steam64;
}
