import { test } from "node:test";
import assert from "node:assert/strict";
import type { Hull } from "../src/callouts.js";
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

test("lookingToward walks the view ray to the next places and stops at walls", () => {
  const vols = volumes(map);
  const at = { x: 250, y: 250, z: 0 };
  assert.deepEqual(lookingToward(vols, at, 0, "T Spawn"), ["Mid", "CT Spawn"]);
  assert.deepEqual(lookingToward(vols, at, 180, "T Spawn"), []); // the wall behind, only 250 units of own spawn
  assert.deepEqual(lookingToward(vols, { x: 600, y: 250, z: 0 }, 180, "Mid"), ["T Spawn"]);
  assert.deepEqual(lookingToward(vols, { x: 1000, y: 250, z: 0 }, 0, "Mid"), ["CT Spawn"]);
  assert.deepEqual(lookingToward(vols, { x: 1000, y: 250, z: 0 }, 90, "Mid"), []);
});
