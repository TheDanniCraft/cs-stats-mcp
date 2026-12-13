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

// CT ct1 kills T t1 at 2 s, T t2 trades him 3 s later; ct2 (no kit, $3000 left) starts defusing with 8 s on the bomb and it explodes.
const fr = (team: number, x: number, o: Record<string, unknown> = {}) => ({ teamNumber: team, position: P(x), health: 100, weapon: "weapon_ak47", ...o });
const timeline = (from: number, to: number, f: (t: number) => Record<string, unknown>) => Object.fromEntries(Array.from({ length: to - from + 1 }, (_, i) => [from + i, f(from + i)]));
const retake = {
  meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 2000, tickRate: 64, roundFreezeEndTick: 0 },
  playerPositions: {
    t1: { name: "T One", frames: { 0: fr(2, 0), 64: fr(2, 0) } },
    t2: { name: "T Two", frames: { 0: fr(2, 10), 200: fr(2, 10) } },
    ct1: { name: "CT One", frames: { 0: fr(3, 300), 160: fr(3, 300) } },
    ct2: {
      name: "CT Two",
      frames: {
        0: fr(3, 600, { currentMoney: 3000 }),
        ...timeline(1000, 1340, (t) => fr(3, 600, { currentMoney: 3000, isDefusing: t >= 1100, blindStartTick: 1010, blindEndTick: 1074 })),
      },
    },
  },
  deadPlayerPositions: { t1: { frames: { 64: { position: P(0) } } }, ct1: { frames: { 160: { position: P(300) } } } },
  playerDeathEvents: {
    a: { attackerSteam64Id: "ct1", attackerName: "CT One", attackerTeamNumber: 3, victimSteam64Id: "t1", victimName: "T One", victimTeamNumber: 2, startTick: 64, weapon: "weapon_ak47" },
    b: { attackerSteam64Id: "t2", attackerName: "T Two", attackerTeamNumber: 2, victimSteam64Id: "ct1", victimName: "CT One", victimTeamNumber: 3, startTick: 160, weapon: "weapon_ak47" },
  },
  shots: { frames: {} },
  detonatedFlashbangsPositions: { 1: { startTick: 1010, position: P(600), teamNumber: 2 } },
  plantedBombPosition: {
    position: P(600),
    frames: { 60: { isPlanted: true, secondsToDetonationLeft: 40 }, 1100: { isPlanted: true, secondsToDetonationLeft: 6.5, isBeingDefused: true }, 1340: { isPlanted: true, hasExploded: true, secondsToDetonationLeft: 0 } },
  },
};

test("trades, a defuse a kit would have won, who a flash blinded", () => {
  const r: any = recapRound(retake, { fromTick: 0, toTick: 4000, winReason: 1 });
  const kills = r.events.filter((e: any) => e.event === "kill");
  assert.deepEqual([kills[0].traded_by, kills[0].traded_after_s], ["T Two", 3]);
  assert.deepEqual([kills[1].trade_for, kills[1].trade_after_s], ["T One", 3]);
  const d = r.events.find((e: any) => e.event === "defuse");
  assert.deepEqual(
    [d.by, d.with_kit, d.needs_s, d.bomb_left_s, d.in_time, d.outcome, d.kit_would_have_made_it, d.short_by_s, d.could_have_bought_kit],
    ["CT Two", false, 10, 7.5, false, "bomb exploded", true, 2.5, true],
  );
  const flash = r.events.find((e: any) => e.event === "flashbang");
  assert.deepEqual(flash.blinded, [{ player: "CT Two", side: "CT", s: 2 }]);
});

test("a plant cut short by a kill, and the bomb dropped where the carrier died", () => {
  const still = timeline(100, 150, () => fr(2, 50, { weapon: "weapon_c4", hasC4: true }));
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 640, tickRate: 64, roundFreezeEndTick: 0 },
      playerPositions: { t1: { name: "T One", frames: { 0: fr(2, 0, { hasC4: true }), ...still } }, ct1: { name: "CT One", frames: { 0: fr(3, 300), 300: fr(3, 300) } } },
      deadPlayerPositions: { t1: { frames: { 150: { position: P(50) } } } },
      playerDeathEvents: { a: { attackerSteam64Id: "ct1", attackerName: "CT One", attackerTeamNumber: 3, victimSteam64Id: "t1", victimName: "T One", victimTeamNumber: 2, startTick: 150, weapon: "weapon_ak47" } },
      droppedBombPositions: { frames: timeline(151, 300, () => ({ position: P(50) })) },
      shots: { frames: {} },
    },
    undefined,
  );
  const bomb = r.events.filter((e: any) => /bomb|plant/.test(e.event)).map((e: any) => [e.t, e.event, e.by, e.outcome ?? e.on_death ?? null]);
  assert.deepEqual(bomb, [
    [0, "spawned with the bomb", "T One", null],
    [3.1, "plant started", "T One", "killed while planting"],
    [4.7, "bomb dropped", "T One", true],
  ]);
});

test("buying, a drop for a teammate, picking up a dead player's rifle", () => {
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 640, tickRate: 64, roundFreezeEndTick: 64 },
      playerPositions: {
        a: { name: "A", frames: { 0: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 5000 }), 10: fr(2, 0, { weapons: ["weapon_glock", "weapon_ak47"], currentMoney: 2300 }), 20: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 2300 }), 30: fr(2, 0, { weapons: ["weapon_glock", "weapon_ak47"], currentMoney: 0 }) } },
        b: { name: "B", frames: { 0: fr(2, 5, { weapons: ["weapon_glock"], currentMoney: 800 }), 22: fr(2, 5, { weapons: ["weapon_glock", "weapon_ak47"], currentMoney: 800 }), 200: fr(2, 400, { weapons: ["weapon_glock", "weapon_m4a1"], currentMoney: 800 }) } },
        c: { name: "C", frames: { 0: fr(3, 400, { weapons: ["weapon_hkp2000", "weapon_m4a1"] }), 150: fr(3, 400, { weapons: ["weapon_hkp2000", "weapon_m4a1"] }) } },
      },
      deadPlayerPositions: { c: { frames: { 150: { position: P(400) } } } },
      playerDeathEvents: {},
      shots: { frames: {} },
    },
    undefined,
  );
  const ev = r.events.filter((e: any) => /bought|weapon/.test(e.event)).map((e: any) => [e.event, e.by, e.items ?? e.weapon, e.from ?? e.picked_up_by ?? null, e.swapped_for ?? null]);
  assert.deepEqual(ev, [
    ["bought", "A", ["ak47"], null, null],
    ["weapon dropped", "A", ["ak47"], [{ weapon: "ak47", by: "B" }], null],
    ["weapon picked up", "B", "ak47", "A", null],
    ["bought", "A", ["ak47"], null, null],
    ["weapon picked up", "B", "m4a1", "C", ["ak47"]],
  ]);
});

test("armor sold back, a rifle bought straight for a teammate, a swap when the round's money comes in", () => {
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 3000, tickRate: 64, roundFreezeEndTick: 64 },
      playerPositions: {
        // buys armor, sells it back, buys an AK that goes straight to B (it never shows in A's inventory)
        a: { name: "A", frames: { 0: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 5000, armor: 0 }), 10: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 4000, armor: 100, hasHelmet: true }), 20: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 5000, armor: 0 }), 30: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 2300, armor: 0 }) } },
        b: { name: "B", frames: { 0: fr(2, 5, { weapons: ["weapon_glock"], currentMoney: 800 }), 34: fr(2, 5, { weapons: ["weapon_glock", "weapon_ak47"], currentMoney: 800 }),
          // after buy time: drops the glock for a deagle in the frame the round's money comes in
          2000: fr(2, 5, { weapons: ["weapon_glock", "weapon_ak47"], currentMoney: 800 }), 2002: fr(2, 5, { weapons: ["weapon_deagle", "weapon_ak47"], currentMoney: 4050 }) } },
        c: { name: "C", frames: { 0: fr(3, 5, { weapons: ["weapon_deagle"] }), 1000: fr(3, 5, { weapons: ["weapon_deagle"] }) } },
      },
      deadPlayerPositions: { c: { frames: { 1000: { position: P(5) } } } },
      playerDeathEvents: {},
      shots: { frames: {} },
    },
    undefined,
  );
  const ev = r.events.filter((e: any) => /bought|sold|weapon/.test(e.event)).map((e: any) => [e.event, e.by, e.items ?? e.weapon, e.from ?? e.dropped_for ?? null]);
  assert.deepEqual(ev, [
    ["bought", "A", ["helmet", "kevlar"], null],
    ["sold back", "A", ["helmet", "kevlar"], null],
    ["bought", "A", ["ak47"], "B"],
    ["weapon picked up", "B", "ak47", "A"],
    ["weapon picked up", "B", "deagle", "C"],
  ]);
});

test("bomb picked up: the player holding it after, even when their hasC4 came on early", () => {
  const c4 = (on: boolean) => ({ hasC4: on });
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 400, tickRate: 64, roundFreezeEndTick: 0 },
      playerPositions: {
        // the dropper stands on the bomb, and their flag stays on a little after the pickup
        t1: { name: "T One", frames: timeline(0, 100, (t) => fr(2, 0, c4(t < 10 || (t >= 17 && t <= 22)))) },
        t2: { name: "T Two", frames: timeline(0, 100, (t) => fr(2, 50, c4(t >= 17))) },
      },
      droppedBombPositions: { frames: timeline(10, 20, () => ({ position: P(0) })) },
      playerDeathEvents: {},
      shots: { frames: {} },
    },
    undefined,
  );
  const bomb = r.events.filter((e: any) => /bomb/.test(e.event)).map((e: any) => [e.event, e.by]);
  assert.deepEqual(bomb, [
    ["spawned with the bomb", "T One"],
    ["bomb dropped", "T One"],
    ["bomb picked up", "T Two"],
  ]);
});

test("freeze-time echoes in an enemy's inventory are no pickups, no armor sold back when hit", () => {
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 1000, tickRate: 64, roundFreezeEndTick: 640 },
      playerPositions: {
        // T drops an MP7 for T2; the replay mirrors both moments into a CT's inventory
        t: { name: "T", frames: { 0: fr(2, 0, { weapons: ["weapon_glock", "weapon_mp7"], currentMoney: 1000 }), 100: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 1000 }), 900: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 1000 }) } },
        t2: { name: "T2", frames: { 0: fr(2, 5, { weapons: ["weapon_glock"], currentMoney: 1000 }), 200: fr(2, 5, { weapons: ["weapon_glock", "weapon_mp7"], currentMoney: 1000 }), 900: fr(2, 5, { weapons: ["weapon_glock", "weapon_mp7"], currentMoney: 1000 }) } },
        ct: { name: "CT", frames: { 0: fr(3, 900, { weapons: ["weapon_hkp2000"], currentMoney: 1000, armor: 100 }), 100: fr(3, 900, { weapons: ["weapon_hkp2000", "weapon_mp7"], currentMoney: 1000, armor: 100 }), 200: fr(3, 900, { weapons: ["weapon_hkp2000"], currentMoney: 1000, armor: 100 }),
          // hit and paid for a kill in the same frame, in buy time: armor down, money up, but nothing sold
          700: fr(3, 900, { weapons: ["weapon_hkp2000"], currentMoney: 1000, armor: 100 }), 702: fr(3, 900, { weapons: ["weapon_hkp2000"], currentMoney: 1600, armor: 80, health: 60 }), 900: fr(3, 900, { weapons: ["weapon_hkp2000"], currentMoney: 1600, armor: 80, health: 60 }) } },
      },
      playerDeathEvents: {},
      shots: { frames: {} },
    },
    undefined,
  );
  const ev = r.events.filter((e: any) => /sold|weapon/.test(e.event)).map((e: any) => [e.event, e.by, e.items ?? e.weapon, e.from ?? e.picked_up_by ?? null]);
  assert.deepEqual(ev, [
    ["weapon dropped", "T", ["mp7"], [{ weapon: "mp7", by: "T2" }]],
    ["weapon picked up", "T2", "mp7", "T"],
  ]);
});

test("the lineup shows what a player bought after freeze time", () => {
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 2000, tickRate: 64, roundFreezeEndTick: 64 },
      playerPositions: {
        a: { name: "A", frames: { 0: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 5000, armor: 0 }), 64: fr(2, 0, { weapons: ["weapon_glock"], currentMoney: 5000, armor: 0 }), 160: fr(2, 0, { weapons: ["weapon_glock", "weapon_ak47"], currentMoney: 1300, armor: 100 }), 1200: fr(2, 0, { weapons: ["weapon_glock", "weapon_ak47", "weapon_flashbang"], currentMoney: 1100, armor: 100 }) } },
      },
      playerDeathEvents: {},
      shots: { frames: {} },
    },
    undefined,
  );
  // the flash at 35 s is after buy time: not part of the buy
  assert.deepEqual([r.players[0].money_after_buy, r.players[0].weapons, r.players[0].armor], [1300, ["glock", "ak47"], 100]);
});

test("money at the start; the bayonet is a knife", () => {
  const frames = (side: number, weapon: string, money: number, after: number) => ({
    // the first frame can still hold the last round's rifle
    0: fr(side, 0, { weapons: ["weapon_bayonet", weapon, "weapon_ak47"], currentMoney: money, armor: 0 }),
    64: fr(side, 0, { weapons: ["weapon_bayonet", weapon], currentMoney: after, armor: after < money ? 100 : 0 }),
  });
  const r: any = recapRound(
    {
      meta: { mapName: "de_test", mapScale: 1, fromTick: 0, toTick: 2000, tickRate: 64, roundFreezeEndTick: 64 },
      playerPositions: {
        a: { name: "A", frames: frames(2, "weapon_glock", 800, 150) },
        b: { name: "B", frames: frames(3, "weapon_usp_silencer", 800, 800) },
      },
      playerDeathEvents: {},
      shots: { frames: {} },
    },
    undefined,
  );
  assert.deepEqual([r.players[0].money_at_start, r.players[0].money_after_buy, r.players[0].weapons], [800, 150, ["glock"]]);
});
