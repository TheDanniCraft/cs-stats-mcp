/**
 * CS2 callouts: the in-game place names ("Mid", "BombsiteA", "TopofMid"…) that the
 * game itself shows next to a player's name. They are volumes in Valve's map files;
 * the awpy project (https://github.com/pnxenopoulos/awpy-data) extracts them per CS2
 * version as convex hulls. They are Valve's map data, so this server doesn't bundle
 * them: it downloads the file on first use and keeps it for a day.
 */

import type { RadarData } from "./radar.js";

/** Default source of the callout volumes: the newest awpy-data release. */
export const CALLOUTS_URL = "https://github.com/pnxenopoulos/awpy-data/releases/latest/download/callouts.json";

/** Default source of Valve's radar data per map (origin and scale of the radar overview): the newest awpy-data release. */
export const MAP_DATA_URL = "https://github.com/pnxenopoulos/awpy-data/releases/latest/download/map_data.json";

/** A callout volume: a point is inside when n·p <= d holds for every face plane [nx, ny, nz, d]. */
export interface Hull {
  name: string;
  planes: [number, number, number, number][];
}
export type CalloutData = Record<string, Hull[]>;
export interface Point {
  x: number;
  y: number;
  z: number;
}

/** Positions up to this far outside every volume (game units) still get the nearest callout. */
const NEAR = 128;

/** How far a point lies outside a hull (0 or less = inside). */
function outside(h: Hull, p: Point): number {
  let worst = -Infinity;
  for (const [nx, ny, nz, d] of h.planes) worst = Math.max(worst, nx * p.x + ny * p.y + nz * p.z - d);
  return worst;
}

/** The callout at a world position: the first volume containing it, else the nearest one close by, else null. */
export function placeName(hulls: Hull[], p: Point | undefined): string | null {
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return null;
  let best: { name: string; off: number } | null = null;
  for (const h of hulls) {
    const off = outside(h, p);
    if (off <= 1e-4) return pretty(h.name);
    if (off <= NEAR && (!best || off < best.off)) best = { name: h.name, off };
  }
  return best ? pretty(best.name) : null;
}

/**
 * Where a grenade went off, named by the ground under it: grenades pop in the air, above the volume's height, so the volumes below
 * it count too. Off every volume (a gap between two callouts), the two nearest: "between Ruins and T Spawn".
 */
export function spotName(hulls: Hull[], p: Point | undefined): string | null {
  if (!p || ![p.x, p.y, p.z].every(Number.isFinite)) return null;
  const near = new Map<string, number>();
  for (let dz = 0; dz <= 400; dz += 16) {
    const q = { x: p.x, y: p.y, z: p.z - dz };
    for (const h of hulls) {
      const off = outside(h, q);
      if (off <= 1e-4) return pretty(h.name);
      if (off <= NEAR) near.set(h.name, Math.min(near.get(h.name) ?? Infinity, off));
    }
  }
  const [a, b] = [...near].sort((x, y) => x[1] - y[1]);
  if (!a) return null;
  return b && b[1] <= Math.max(2 * a[1], 32) ? `between ${pretty(a[0])} and ${pretty(b[0])}` : pretty(a[0]);
}

/** "TopofMid" → "Top of Mid", "CTSpawn" → "CT Spawn", "BombsiteA" → "Bombsite A". */
export function pretty(name: string): string {
  return name
    .replace(/of(?=[A-Z])/g, " of ")
    .replace(/([a-z])([A-Z0-9])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Downloads the callout file (all maps, about 150 KB). */
export async function fetchCallouts(url: string, timeoutMs: number): Promise<CalloutData> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Callout data not available (HTTP ${res.status}).`);
  const data = (await res.json()) as CalloutData;
  if (!data || typeof data !== "object") throw new Error("Callout data has an unexpected format.");
  return data;
}

/** Downloads Valve's radar data of all maps ({ de_ancient: { pos_x, pos_y, scale, … } }, a few KB). */
export async function fetchMapData(url: string, timeoutMs: number): Promise<Record<string, RadarData>> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Map data not available (HTTP ${res.status}).`);
  const data = (await res.json()) as Record<string, RadarData>;
  if (!data || typeof data !== "object") throw new Error("Map data has an unexpected format.");
  return data;
}
