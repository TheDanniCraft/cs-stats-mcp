/**
 * From Leetify's 2D viewer to CS2 world coordinates, worked out from the data itself.
 *
 * The viewer sends positions in radar pixels: world x = px × scale + origin x, world y = origin y − py × scale.
 * The scale comes with the data, the origin does not. It is found by laying the players' positions over the
 * map's callout volumes: first the round-start positions over the spawn volumes, then a search around that
 * guess for the origin that puts the most positions inside (or closest to) a callout volume. This works for
 * every map that has callout data, community maps included, without a table of map origins.
 */
import type { Hull, Point } from "./callouts.js";
import { pretty } from "./callouts.js";
import type { Json } from "./internal.js";

type Plane = [number, number, number, number];
type Pos = [number, number, number];

/** A callout volume with its 2D bounding box and centre (from its corners). */
export interface Volume {
  name: string;
  planes: Plane[];
  box: [number, number, number, number];
  centre: [number, number];
}

/** Corners of a convex volume: the points where three face planes meet and that lie inside all others. */
function corners(planes: Plane[]): Pos[] {
  const out: Pos[] = [];
  const n = planes.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++)
      for (let k = j + 1; k < n; k++) {
        const [a, b, c, d] = planes[i];
        const [e, f, g, h] = planes[j];
        const [p, q, r, s] = planes[k];
        const det = a * (f * r - g * q) - b * (e * r - g * p) + c * (e * q - f * p);
        if (Math.abs(det) < 1e-9) continue;
        const x = (d * (f * r - g * q) - b * (h * r - g * s) + c * (h * q - f * s)) / det;
        const y = (a * (h * r - g * s) - d * (e * r - g * p) + c * (e * s - h * p)) / det;
        const z = (a * (f * s - h * q) - b * (e * s - h * p) + d * (e * q - f * p)) / det;
        if (planes.every(([nx, ny, nz, dd]) => nx * x + ny * y + nz * z - dd <= 1e-3)) out.push([x, y, z]);
      }
  return out;
}

const volumeCache = new WeakMap<Hull[], Volume[]>();

/** The callout volumes of a map with their bounding boxes (computed once per map). */
export function volumes(hulls: Hull[]): Volume[] {
  let v = volumeCache.get(hulls);
  if (!v) {
    v = hulls.flatMap((h) => {
      const c = corners(h.planes);
      if (!c.length) return [];
      const xs = c.map((p) => p[0]);
      const ys = c.map((p) => p[1]);
      return [
        {
          name: h.name,
          planes: h.planes,
          box: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)] as Volume["box"],
          centre: [xs.reduce((a, b) => a + b, 0) / xs.length, ys.reduce((a, b) => a + b, 0) / ys.length] as [number, number],
        },
      ];
    });
    volumeCache.set(hulls, v);
  }
  return v;
}

/** How far outside the nearest volume a point is, capped (0 = inside one). */
function distance(vols: Volume[], x: number, y: number, z: number, cap: number): number {
  let best = cap;
  for (const v of vols) {
    const b = v.box;
    if (x < b[0] - cap || x > b[1] + cap || y < b[2] - cap || y > b[3] + cap) continue;
    let worst = -Infinity;
    for (const [nx, ny, nz, d] of v.planes) {
      const o = nx * x + ny * y + nz * z - d;
      if (o > worst) worst = o;
      if (worst >= best) break;
    }
    if (worst <= 0) return 0;
    if (worst < best) best = worst;
  }
  return best;
}

/** The callout volume containing a world point (no nearest-volume fallback), as a readable name. */
export function volumeAt(vols: Volume[], x: number, y: number, z: number): string | null {
  for (const v of vols) {
    const b = v.box;
    if (x < b[0] || x > b[1] || y < b[2] || y > b[3]) continue;
    if (v.planes.every(([nx, ny, nz, d]) => nx * x + ny * y + nz * z <= d)) return pretty(v.name);
  }
  return null;
}

export interface Calibration {
  origin: [number, number];
  scale: number;
  /** Mean distance (game units) of the sampled positions from the nearest callout volume. */
  fit: number;
}

const CAP = 150;
/** Above this mean distance the positions don't fit the callout data (other map version, wrong map). */
const MAX_FIT = 40;
const calibrations = new Map<string, Calibration>();

/**
 * The radar origin of the map in this round file, cached per map and scale once found. Null when the
 * positions don't fit the callout volumes anywhere (the callouts are then left out instead of naming wrong places).
 */
export function calibrate(hulls: Hull[], data: Json): Calibration | null {
  const meta = data.meta ?? {};
  if (!meta.mapScale) return null;
  const scale = 1 / meta.mapScale;
  const key = `${meta.mapName}@${scale}`;
  if (calibrations.has(key)) return calibrations.get(key)!;
  const vols = volumes(hulls);
  const starts: Record<number, Pos[]> = { 2: [], 3: [] };
  const all: Pos[] = [];
  for (const p of Object.values<Json>(data.playerPositions ?? {})) {
    const ticks = Object.keys(p.frames ?? {}).sort((a, b) => Number(a) - Number(b));
    if (!ticks.length) continue;
    const first = p.frames[ticks[0]];
    starts[first.teamNumber]?.push(first.position);
    for (let i = 0; i < ticks.length; i += ticks.length > 80 ? 8 : 1) all.push(p.frames[ticks[i]].position);
  }
  const pts = all.filter((_, i) => i % Math.max(1, Math.floor(all.length / 400)) === 0);
  if (pts.length < 3 || !vols.length) return null;

  const mean = (ps: Pos[], i: 0 | 1) => ps.reduce((s, p) => s + p[i], 0) / ps.length;
  // First guesses: each spawn volume over the round-start positions of its side; without spawn volumes, the map's middle over the positions' middle.
  const guesses: [number, number][] = [];
  for (const [team, name] of [
    [2, "TSpawn"],
    [3, "CTSpawn"],
  ] as const) {
    if (!starts[team].length) continue;
    for (const v of vols.filter((v) => v.name === name)) guesses.push([v.centre[0] - mean(starts[team], 0) * scale, v.centre[1] + mean(starts[team], 1) * scale]);
  }
  if (!guesses.length) {
    const mid = (i: 0 | 2) => (Math.min(...vols.map((v) => v.box[i])) + Math.max(...vols.map((v) => v.box[i + 1]))) / 2;
    guesses.push([mid(0) - mean(pts, 0) * scale, mid(2) + mean(pts, 1) * scale]);
  }

  const cost = (ox: number, oy: number) => {
    let s = 0;
    for (const [x, y, z] of pts) s += distance(vols, x * scale + ox, oy - y * scale, z, CAP);
    return s;
  };
  let best: { o: [number, number]; c: number } | null = null;
  for (const g of guesses) {
    let o = g;
    let c = cost(o[0], o[1]);
    for (const [range, step] of [
      [600, 50],
      [60, 5],
      [6, 1],
    ]) {
      const centre = o;
      for (let i = -range; i <= range; i += step)
        for (let j = -range; j <= range; j += step) {
          const q: [number, number] = [centre[0] + i, centre[1] + j];
          const qc = cost(q[0], q[1]);
          if (qc < c) [o, c] = [q, qc];
        }
    }
    if (!best || c < best.c) best = { o, c };
  }
  const fit = best!.c / pts.length;
  if (fit > MAX_FIT) return null;
  const result: Calibration = { origin: [Math.round(best!.o[0]), Math.round(best!.o[1])], scale, fit: Math.round(fit * 10) / 10 };
  calibrations.set(key, result);
  return result;
}

/** Radar pixels to world coordinates. */
export function toWorld(cal: Calibration, p: Pos): Point {
  return { x: p[0] * cal.scale + cal.origin[0], y: cal.origin[1] - p[1] * cal.scale, z: p[2] };
}

/** How far a view ray goes, and how much space outside every callout volume counts as a wall. */
const RAY = 3000;
const STEP = 24;
const WALL = 160;

/** A view ray that stays in the player's own place this far looks along it (down a long corridor, across a site). */
const ALONG = 300;

/**
 * Where a player is looking: walking from the player along the view direction (yaw, world angle in degrees),
 * the first two places that are not their own (the nearer one first), or their own place when they look along it.
 * The ray stops where it leaves the mapped area for a while (a wall or the void), but it is 2D: it does not know
 * smaller walls, boxes or doors, so it is an approximation.
 */
export function lookingToward(vols: Volume[], from: Point, yaw: number, own: string | null): string[] {
  const dx = Math.cos((yaw * Math.PI) / 180);
  const dy = Math.sin((yaw * Math.PI) / 180);
  const seen: string[] = [];
  let gap = 0;
  let along = 0;
  for (let d = STEP; d <= RAY && seen.length < 2; d += STEP) {
    const x = from.x + dx * d;
    const y = from.y + dy * d;
    // Floors slope: look a little above and below the player's height too.
    const at = volumeAt(vols, x, y, from.z) ?? volumeAt(vols, x, y, from.z + 64) ?? volumeAt(vols, x, y, from.z - 64);
    if (!at) {
      gap += STEP;
      if (gap >= WALL) break;
      continue;
    }
    gap = 0;
    if (at === own) {
      if (!seen.length) along = d;
    } else if (!seen.includes(at)) seen.push(at);
  }
  if (seen.length) return seen;
  return own && along >= ALONG ? [own] : [];
}
