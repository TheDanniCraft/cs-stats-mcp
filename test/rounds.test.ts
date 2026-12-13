import { test } from "node:test";
import assert from "node:assert/strict";
import { recapRound } from "../src/rounds.js";

// Synthetic round, no callouts: radar pixels at scale 1 (one pixel = one game unit), 32 file ticks a second.
const P = (x: number, y = 0): [number, number, number] => [x, y, 0];
const f = (team: number, x: number, o: Record<string, unknown> = {}) => ({ teamNumber: team, position: P(x), health: 100, weapon: "weapon_knife", ...o });
/** A grenade flight one frame a tick, moving 5 units a tick between the given x positions (the last one is where it lands). */
const flight = (xs: number[]) => {
  const out: Record<number, { position: [number, number, number] }> = {};
  let tick = 60;
  for (let i = 0; i + 1 < xs.length - 1; i++) for (let x = xs[i]; x !== xs[i + 1]; x += Math.sign(xs[i + 1] - x) * 5) out[tick++] = { position: P(x) };
  out[tick] = { position: P(xs[xs.length - 1]) };
  return out;
};
const round = {
  meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 640, tickRate: 64, roundFreezeEndTick: 0 },
  playerPositions: {
    t1: { name: "T One", steam64Id: "t1", frames: { 0: f(2, 0, { hasC4: true }), 100: f(2, 0, { hasC4: true }), 150: f(2, 0, { hasC4: true, health: 40 }) } },
    ct1: { name: "CT One", steam64Id: "ct1", frames: { 0: f(3, 500), 60: f(3, 500, { yaw: 180 }), 200: f(3, 500) } },
  },
  deadPlayerPositions: { t1: { frames: { 150: { position: P(0), teamNumber: 2 } } } },
  playerDeathEvents: {},
  shots: { frames: {} },
  // the molotov flies west, hits a wall and comes back east before it lands
  grenadeProjectilePositions: {
    "1_weapon_molotov": { grenadeType: "weapon_molotov", teamNumber: 3, frames: flight([500, 450, 400, 380, 395, 410, 425, 440, 30]) },
  },
  detonatedInfernoPositions: { 5: { teamNumber: 3, frames: { 100: { fires: [{ position: P(30) }] }, 150: { fires: [{ position: P(30) }] } } } },
};

test("damage from a fire goes to the molotov's thrower; the bomb drops when its carrier dies", () => {
  const r: any = recapRound(round, undefined);
  const dmg = r.events.find((e: any) => e.event === "damage");
  assert.deepEqual([dmg.victim, dmg.by, dmg.weapon, dmg.damage, dmg.health_after], ["T One", "CT One", "fire", 60, 40]);
  const molly = r.events.find((e: any) => e.event === "molotov/incendiary");
  assert.equal(molly.thrower, "CT One");
  assert.equal(molly.bounced, true);
  const drop = r.events.find((e: any) => e.event === "bomb dropped");
  assert.deepEqual([drop.by, drop.on_death], ["T One", true]);
  const t1 = r.players.find((p: any) => p.steam64Id === "t1");
  const ct1 = r.players.find((p: any) => p.steam64Id === "ct1");
  assert.deepEqual([t1.damage_taken, ct1.damage_dealt], [60, 60]);
});
