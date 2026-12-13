import { test } from "node:test";
import assert from "node:assert/strict";
import type { Hull } from "../src/callouts.js";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { deflateRawSync } from "node:zlib";
import { fetchNavMesh, parseNav } from "../src/navmesh.js";
import { calibrate, lookingToward, toWorld, volumes } from "../src/radar.js";

/** An axis-aligned box as a callout volume (z: ±500). */
const box = (name: string, x0: number, x1: number, y0: number, y1: number): Hull => ({
  name,
  planes: [
    [1, 0, 0, x1],
    [-1, 0, 0, -x0],
    [0, 1, 0, y1],
    [0, -1, 0, -y0],
    [0, 0, 1, 500],
    [0, 0, -1, 500],
  ],
});
// A made-up map: T spawn, a long narrow corridor, CT spawn.
const map = [box("TSpawn", 0, 500, 0, 500), box("Mid", 500, 2500, 200, 300), box("CTSpawn", 2500, 3000, 0, 500)];

/** A round file whose positions come from world points through a radar origin the code doesn't know. */
function round(name: string, origin: [number, number], scale: number) {
  const radar = (x: number, y: number) => [(x - origin[0]) / scale, (origin[1] - y) / scale, 0];
  const frames = (points: [number, number][], team: number) => Object.fromEntries(points.map(([x, y], i) => [i * 8, { teamNumber: team, position: radar(x, y), yaw: 0 }]));
  const walk = (from: number, to: number, y: number): [number, number][] => Array.from({ length: 40 }, (_, i) => [from + ((to - from) * i) / 39, y]);
  return {
    meta: { mapName: name, mapScale: 1 / scale },
    playerPositions: {
      // the T players don't start in the middle of their spawn: the first guess is off and the search has to correct it
      t1: { frames: frames([[100, 420], ...walk(450, 2450, 250)], 2) },
      t2: { frames: frames([[120, 400], ...walk(400, 2400, 230)], 2) },
      ct: { frames: frames([[2900, 100], ...walk(2900, 600, 270)], 3) },
    },
  };
}

test("calibrate finds the radar origin from the positions and the callout volumes", () => {
  const cal = calibrate(map, round("de_test", [-1000, 2000], 5));
  assert.ok(cal);
  assert.equal(cal.scale, 5);
  assert.ok(Math.abs(cal.origin[0] + 1000) <= 60 && Math.abs(cal.origin[1] - 2000) <= 60, `origin ${cal.origin}`);
  const p = toWorld(cal, [210, 350, 0]); // world (50, 250) for the true origin
  assert.ok(Math.abs(p.x - 50) <= 60 && Math.abs(p.y - 250) <= 60);
});

test("calibrate gives up when the positions fit no placement of the map", () => {
  const vols = [box("TSpawn", 0, 100, 0, 100), box("CTSpawn", 5000, 5100, 5000, 5100)];
  const spread = (team: number) => Object.fromEntries(Array.from({ length: 60 }, (_, i) => [i * 8, { teamNumber: team, position: [(i * 37) % 800, (i * 53) % 800, 0] }]));
  assert.equal(calibrate(vols, { meta: { mapName: "de_other", mapScale: 0.2 }, playerPositions: { a: { frames: spread(2) }, b: { frames: spread(3) } } }), null);
});

test("lookingToward walks the view ray through the own place to the next places and stops at walls", () => {
  const vols = volumes(map);
  const at = { x: 250, y: 250, z: 0 };
  assert.deepEqual(lookingToward(vols, at, 0, "T Spawn"), { own: 240, places: ["Mid", "CT Spawn"] });
  assert.deepEqual(lookingToward(vols, at, 180, "T Spawn"), { own: 240, places: [] }); // the wall behind the spawn
  assert.deepEqual(lookingToward(vols, { x: 600, y: 250, z: 0 }, 180, "Mid"), { own: 96, places: ["T Spawn"] });
  assert.deepEqual(lookingToward(vols, { x: 1000, y: 250, z: 0 }, 0, "Mid"), { own: 1488, places: ["CT Spawn"] });
  assert.deepEqual(lookingToward(vols, { x: 1000, y: 250, z: 0 }, 90, "Mid"), { own: 48, places: [] });
});

/** A version-35 nav file with the given floor polygons (the parts the parser reads; no areas). */
function navFile(polys: [number, number, number][][]): Buffer {
  const out: number[] = [];
  const u32 = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeUInt32LE(v >>> 0);
    out.push(...b);
  };
  const f32 = (v: number) => {
    const b = Buffer.alloc(4);
    b.writeFloatLE(v);
    out.push(...b);
  };
  u32(0xfeedface);
  u32(35);
  u32(1);
  u32(1);
  const corners = polys.flat();
  u32(corners.length);
  for (const c of corners) c.forEach(f32);
  u32(polys.length);
  let i = 0;
  for (const p of polys) {
    out.push(p.length);
    for (const _ of p) u32(i++);
    u32(0);
  }
  u32(0); // no areas follow in this test file
  return Buffer.from(out);
}

test("parseNav reads the floor polygons; onFloor checks position and height", () => {
  const nav = parseNav(navFile([
    [[0, 0, 100], [200, 0, 100], [200, 200, 100], [0, 200, 100]],
    [[200, 0, 100], [400, 0, 200], [400, 200, 200], [200, 200, 100]], // a ramp up to 200
  ]));
  assert.equal(nav.floors.length, 2);
  assert.ok(nav.onFloor(100, 100, 100));
  assert.ok(nav.onFloor(300, 100, 150)); // halfway up the ramp
  assert.ok(!nav.onFloor(300, 100, 100));
  assert.ok(!nav.onFloor(100, 100, 300)); // above the floor (another storey)
  assert.ok(!nav.onFloor(500, 100, 200));
  assert.throws(() => parseNav(Buffer.from("not a nav file")), /not a navigation mesh/);
});

test("calibrate refines the origin on the navigation mesh to a few units", () => {
  // the same made-up map as above, with its floor: z 0 everywhere the players walk
  const nav = parseNav(navFile([
    [[0, 0, 0], [500, 0, 0], [500, 500, 0], [0, 500, 0]],
    [[500, 200, 0], [2500, 200, 0], [2500, 300, 0], [500, 300, 0]],
    [[2500, 0, 0], [3000, 0, 0], [3000, 500, 0], [2500, 500, 0]],
  ]));
  const cal = calibrate(map, round("de_navtest", [-1000, 2000], 5), nav);
  assert.ok(cal);
  assert.equal(cal.method, "navigation mesh");
  assert.equal(cal.on_floor, 1);
  assert.ok(Math.abs(cal.origin[0] + 1000) <= 60 && Math.abs(cal.origin[1] - 2000) <= 10, `origin ${cal.origin}`);
});

/** A zip of deflated files, as awpy-data's navs.zip. */
function zip(files: Record<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  const dir: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const packed = deflateRawSync(data);
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, n, packed);
    dir.push(central, n);
    offset += 30 + n.length + packed.length;
  }
  const cd = Buffer.concat(dir);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}

test("fetchNavMesh reads one map from the zip, with or without range requests", async () => {
  const square = navFile([[[0, 0, 0], [100, 0, 0], [100, 100, 0], [0, 100, 0]]]);
  // filler before the wanted file, so it does not sit in the zip's last 64 KB
  const body = zip({ "de_other.nav": Buffer.alloc(200_000, 7), "de_test.nav": square, "de_last.nav": Buffer.from(Array.from({ length: 120_000 }, (_, i) => (i * 7919) % 251)) });
  const ranges: string[] = [];
  let rangeSupport = true;
  const server = createServer((req, res) => {
    const m = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
    if (!rangeSupport || !m) return res.writeHead(200).end(body);
    ranges.push(req.headers.range!);
    const [a, b] = [Number(m[1]), Math.min(Number(m[2]), body.length - 1)];
    res.writeHead(206, { "Content-Range": `bytes ${a}-${b}/${body.length}` }).end(body.subarray(a, b + 1));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/navs.zip`;
  try {
    const nav = await fetchNavMesh(url, "de_test", 5000);
    assert.equal(nav?.floors.length, 1);
    assert.ok(nav!.onFloor(50, 50, 0));
    assert.equal(ranges.length, 3); // size, directory, the one file
    assert.equal(await fetchNavMesh(url, "de_missing", 5000), null);
    rangeSupport = false;
    assert.equal((await fetchNavMesh(url, "de_test", 5000))?.floors.length, 1);
  } finally {
    server.close();
  }
});

test("calibrate takes Valve's radar data when its scale matches and it fits the callouts", () => {
  const data = round("de_official", [-1000, 2000], 5);
  const exact = calibrate(map, data, null, { pos_x: -1000, pos_y: 2000, scale: 5 });
  assert.deepEqual([exact?.method, exact?.origin], ["official radar data", [-1000, 2000]]);
  // another map version (other scale): estimated instead
  assert.equal(calibrate(map, round("de_official2", [-1000, 2000], 5), null, { pos_x: -1000, pos_y: 2000, scale: 6 })?.method, "callout volumes");
  // an origin that doesn't fit the callouts at all: estimated instead
  assert.equal(calibrate(map, round("de_official3", [-1000, 2000], 5), null, { pos_x: 3000, pos_y: -4000, scale: 5 })?.method, "callout volumes");
});
