/**
 * CS2 navigation meshes: the walkable floor of a map as polygons with their height. Players always stand on
 * this floor, so it pins down the radar origin of Leetify's 2D viewer far more tightly than the coarse callout
 * volumes (see radar.ts). Valve's map data, extracted per CS2 version by the open-source awpy project
 * (https://github.com/pnxenopoulos/awpy-data, the `.nav` files in navs.zip); the format follows awpy's MIT-licensed
 * parser. Not bundled: only the one map's file is read from the zip (HTTP range requests, about 250 KB).
 */
import { inflateRawSync } from "node:zlib";

/** Default source of the navigation meshes: the newest awpy-data release. */
export const NAVMESH_URL = "https://github.com/pnxenopoulos/awpy-data/releases/latest/download/navs.zip";

type Pos = [number, number, number];

/** A walkable polygon: corners, 2D bounding box and its floor plane z = a·x + b·y + c. */
interface Floor {
  corners: Pos[];
  box: [number, number, number, number];
  plane: [number, number, number];
}

/** The walkable floor of a map with a grid index for quick lookups. */
export class NavMesh {
  private readonly grid = new Map<string, number[]>();
  private static readonly CELL = 256;

  constructor(readonly floors: Floor[]) {
    floors.forEach((f, i) => {
      const [x0, x1, y0, y1] = f.box.map((v) => Math.floor(v / NavMesh.CELL));
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++) {
          const key = `${x},${y}`;
          const list = this.grid.get(key);
          if (list) list.push(i);
          else this.grid.set(key, [i]);
        }
    });
  }

  /** True when a world point stands on the floor: inside a polygon and at most `tolerance` units from its height. */
  onFloor(x: number, y: number, z: number, tolerance = 24): boolean {
    const list = this.grid.get(`${Math.floor(x / NavMesh.CELL)},${Math.floor(y / NavMesh.CELL)}`);
    if (!list) return false;
    for (const i of list) {
      const f = this.floors[i];
      const b = f.box;
      if (x < b[0] || x > b[1] || y < b[2] || y > b[3]) continue;
      if (Math.abs(f.plane[0] * x + f.plane[1] * y + f.plane[2] - z) > tolerance) continue;
      if (inside(f.corners, x, y)) return true;
    }
    return false;
  }
}

/** Point in polygon (2D, even-odd rule). */
function inside(c: Pos[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = c.length - 1; i < c.length; j = i++) {
    const [xi, yi] = c[i];
    const [xj, yj] = c[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Least-squares plane z = a·x + b·y + c through the corners (flat when they are degenerate). */
function plane(c: Pos[]): [number, number, number] {
  const n = c.length;
  let sx = 0, sy = 0, sz = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0;
  for (const [x, y, z] of c) {
    sx += x; sy += y; sz += z; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z;
  }
  // Centred normal equations for a and b.
  const cxx = sxx - (sx * sx) / n, cyy = syy - (sy * sy) / n, cxy = sxy - (sx * sy) / n;
  const cxz = sxz - (sx * sz) / n, cyz = syz - (sy * sz) / n;
  const det = cxx * cyy - cxy * cxy;
  if (Math.abs(det) < 1e-6) return [0, 0, sz / n];
  const a = (cxz * cyy - cyz * cxy) / det;
  const b = (cyz * cxx - cxz * cxy) / det;
  return [a, b, (sz - a * sx - b * sy) / n];
}

/** Reads the walkable polygons from a CS2 `.nav` file (format versions 31 and later: the shared polygon table). */
export function parseNav(buf: Buffer): NavMesh {
  let pos = 0;
  const need = (n: number) => {
    if (pos + n > buf.length) throw new Error("nav: unexpected end of data");
  };
  const u32 = () => (need(4), (pos += 4), buf.readUInt32LE(pos - 4));
  const i32 = () => (need(4), (pos += 4), buf.readInt32LE(pos - 4));
  const f32 = () => (need(4), (pos += 4), buf.readFloatLE(pos - 4));
  const u8 = () => (need(1), buf[pos++]);
  const skip = (n: number) => (need(n), (pos += n));

  if (u32() !== 0xfeedface) throw new Error("nav: not a navigation mesh");
  const version = u32();
  if (version < 31) throw new Error(`nav: format version ${version} is not supported`);
  skip(8); // sub-version, flags
  if (version >= 36) skipKv3();

  const corners: Pos[] = [];
  for (let i = u32(); i > 0; i--) corners.push([f32(), f32(), f32()]);
  const floors: Floor[] = [];
  for (let i = u32(); i > 0; i--) {
    const c: Pos[] = [];
    for (let k = u8(); k > 0; k--) {
      const p = corners[u32()];
      if (!p) throw new Error("nav: corner index out of range");
      c.push(p);
    }
    if (version >= 35) skip(4);
    if (c.length < 3) continue;
    const xs = c.map((p) => p[0]);
    const ys = c.map((p) => p[1]);
    floors.push({ corners: c, box: [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)], plane: plane(c) });
  }
  return new NavMesh(floors);

  /** Skips an embedded (empty, uncompressed) KV3 document, as awpy's parser does. */
  function skipKv3() {
    skip((8 - (pos % 8)) % 8);
    const magic = u32();
    const v = magic & 0xff;
    if ((magic & 0xffffff00) >>> 0 !== 0x4b563300 || v < 2 || v > 5) throw new Error("nav: unsupported KV3 block");
    skip(16);
    const method = u32();
    skip(4 + 16 + 4);
    const unc = i32();
    const cmp = i32();
    const blocks = i32();
    const blobs = i32();
    let blockBytes = 0;
    if (v >= 4) {
      skip(4);
      blockBytes = i32();
    }
    let body: number;
    if (v >= 5) {
      const [u1, c1, u2, c2] = [i32(), i32(), i32(), i32()];
      skip(32);
      body = (method === 0 ? u1 + u2 : c1 + c2) + blockBytes;
    } else body = (method === 0 ? unc : cmp) + blockBytes;
    if (blocks || blobs || method > 2 || body < 0) throw new Error("nav: unsupported KV3 block");
    skip(body);
  }
}

/** Downloads one map's navigation mesh from the zip, reading only the parts it needs. Null when the map has none. */
export async function fetchNavMesh(url: string, map: string, timeoutMs: number): Promise<NavMesh | null> {
  const get = async (range?: string) => {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: range ? { Range: range } : {} });
    if (!res.ok) throw new Error(`Navigation mesh not available (HTTP ${res.status}).`);
    return { partial: res.status === 206, total: Number(res.headers.get("content-range")?.split("/")[1]), data: Buffer.from(await res.arrayBuffer()) };
  };
  // The zip's directory sits at its end: learn the size, then read the last 64 KB (GitHub doesn't take suffix ranges).
  // A server without range support sends the whole file right away.
  const probe = await get("bytes=0-0");
  const tail = probe.partial && probe.total > 0 ? await get(`bytes=${Math.max(0, probe.total - 65536)}-${probe.total - 1}`) : probe;
  const whole = tail.partial ? null : tail.data;
  const base = whole ? 0 : tail.total - tail.data.length;
  const end = tail.data;
  const eocd = end.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error("Navigation meshes: not a zip file.");
  const dirSize = end.readUInt32LE(eocd + 12);
  const dirStart = end.readUInt32LE(eocd + 16) - base;
  if (dirStart < 0) throw new Error("Navigation meshes: zip directory too large.");
  const name = `${map}.nav`;
  for (let p = dirStart; p < dirStart + dirSize && end.readUInt32LE(p) === 0x02014b50; ) {
    const method = end.readUInt16LE(p + 10);
    const size = end.readUInt32LE(p + 20);
    const nameLen = end.readUInt16LE(p + 28);
    const extraLen = end.readUInt16LE(p + 30);
    const commentLen = end.readUInt16LE(p + 32);
    const offset = end.readUInt32LE(p + 42);
    if (end.toString("utf8", p + 46, p + 46 + nameLen) === name) {
      // Local header (30 bytes + name + extra field), then the data; its extra field may differ from the directory's, so allow some slack.
      const chunk = whole ? whole.subarray(offset, offset + 30 + nameLen + 1024 + size) : (await get(`bytes=${offset}-${offset + 30 + nameLen + 1024 + size}`)).data;
      const start = 30 + chunk.readUInt16LE(26) + chunk.readUInt16LE(28);
      const raw = chunk.subarray(start, start + size);
      return parseNav(method === 8 ? inflateRawSync(raw) : method === 0 ? raw : unsupported(method));
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return null;
}

function unsupported(method: number): never {
  throw new Error(`Navigation meshes: zip compression ${method} is not supported.`);
}
