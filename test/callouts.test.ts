import { test } from "node:test";
import assert from "node:assert/strict";
import { placeName, pretty } from "../src/callouts.js";

test("callout names read like the game's", () => {
  assert.equal(pretty("TopofMid"), "Top of Mid");
  assert.equal(pretty("CTSpawn"), "CT Spawn");
  assert.equal(pretty("TRamp"), "T Ramp");
  assert.equal(pretty("BombsiteA"), "Bombsite A");
  assert.equal(pretty("SnipersNest"), "Snipers Nest");
  assert.equal(pretty("Middle"), "Middle");
});

test("placeName: inside a volume, near one, or none", () => {
  const cube = { name: "Ramp", planes: [[1, 0, 0, 10], [-1, 0, 0, 10], [0, 1, 0, 10], [0, -1, 0, 10], [0, 0, 1, 10], [0, 0, -1, 10]] as [number, number, number, number][] };
  assert.equal(placeName([cube], { x: 0, y: 0, z: 0 }), "Ramp");
  assert.equal(placeName([cube], { x: 100, y: 0, z: 0 }), "Ramp");
  assert.equal(placeName([cube], { x: 1000, y: 0, z: 0 }), null);
  assert.equal(placeName([cube], undefined), null);
});
