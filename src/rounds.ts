/**
 * Round recaps from the round timelines of Leetify's 2D replay viewer: where every
 * player was (as CS2 callouts), the kills, the grenades with their thrower, and the bomb.
 */
import { type Hull, placeName } from "./callouts.js";
import type { Json } from "./internal.js";

/**
 * Valve's radar overview origins (resource/overviews/<map>.txt: pos_x, pos_y). Leetify's 2D viewer
 * sends positions in radar pixels (world = pixel × scale + origin, y inverted); the scale comes
 * with the data. Each map is checked against its spawns at run time (see spawnsMatch), so a wrong
 * or outdated origin turns the callouts off instead of naming wrong places.
 */
export const RADAR_ORIGINS: Record<string, [number, number]> = {
  de_ancient: [-2953, 2164],
  de_anubis: [-2796, 3328],
  de_cache: [-2000, 3250],
  de_dust2: [-2476, 3239],
  de_inferno: [-2087, 3870],
  de_mirage: [-3230, 1713],
  de_nuke: [-3453, 2887],
  de_overpass: [-4831, 1781],
  de_train: [-2308, 2078],
  de_vertigo: [-3168, 1762],
};

/** CS2 round end reasons as the 2D viewer numbers them. */
const WIN_REASONS: Record<number, string> = {
  1: "bomb exploded",
  7: "bomb defused",
  8: "Ts eliminated",
  9: "CTs eliminated",
  10: "draw",
  12: "time ran out",
  16: "Ts surrendered",
  17: "CTs surrendered",
};
export const side = (team: number | null | undefined) => (team === 2 ? "T" : team === 3 ? "CT" : null);
export const winReason = (n: number) => WIN_REASONS[n] ?? `reason ${n}`;

const GRENADES: Record<string, string> = {
  detonatedSmokesPositions: "smoke",
  detonatedFlashbangsPositions: "flashbang",
  detonatedHePositions: "HE grenade",
  detonatedInfernoPositions: "molotov/incendiary",
};

type Pos = [number, number, number];
const num = (t: string | number) => Number(t);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Score after a round per side, from Leetify's score pair before and after it (the pair is swapped at halftime). */
export function scoreBySide(prev: number[] | undefined, cur: number[], winnerTeam: number): { T: number; CT: number } | number[] {
  const p = prev ?? [0, 0];
  for (const before of [p, [p[1], p[0]]]) {
    const up = [cur[0] - before[0], cur[1] - before[1]];
    const i = up[0] === 1 && up[1] === 0 ? 0 : up[0] === 0 && up[1] === 1 ? 1 : -1;
    if (i >= 0) return winnerTeam === 2 ? { T: cur[i], CT: cur[1 - i] } : { CT: cur[i], T: cur[1 - i] };
  }
  return cur;
}

/** The overview of all rounds of a match, from the timeline's meta file. */
export function roundList(meta: Json) {
  const rounds: Json[] = meta.rounds ?? [];
  return rounds.map((r, i) => ({
    round: r.roundNumber,
    winner: side(r.winnerTeam),
    reason: winReason(r.winReason),
    score_after: scoreBySide(rounds[i - 1]?.score, r.score, r.winnerTeam),
    duration_s: r.tickRate ? Math.round((r.toTick - r.roundFreezeEndTick) / r.tickRate) : null,
  }));
}

export interface RecapOptions {
  /** Only this player's path and the events they were part of. */
  player?: string;
  /** The callout volumes of the map, when available. */
  hulls?: Hull[] | null;
}

/** A readable recap of one round from its 2D viewer timeline. `roundMeta` is the round's entry in the meta file. */
export function recapRound(data: Json, roundMeta: Json | undefined, opts: RecapOptions = {}) {
  const m = data.meta ?? {};
  const map: string = m.mapName ?? roundMeta?.mapName;
  // The round file is sampled more coarsely than the demo: ticks per second from its length against the demo's.
  const rate = roundMeta && roundMeta.toTick > roundMeta.fromTick ? (m.tickRate * (m.toTick - m.fromTick)) / (roundMeta.toTick - roundMeta.fromTick) : m.tickRate / 2;
  const start = m.roundFreezeEndTick ?? 0;
  const at = (tick: number) => r1((tick - start) / rate);

  const origin = RADAR_ORIGINS[map];
  const scale = m.mapScale ? 1 / m.mapScale : null;
  const toWorld = (p: Pos) => ({ x: p[0] * scale! + origin[0], y: origin[1] - p[1] * scale!, z: p[2] });
  let hulls = origin && scale && opts.hulls?.length ? opts.hulls : null;
  if (hulls && !spawnsMatch(data, (p) => placeName(hulls!, toWorld(p)))) hulls = null;
  const place = (p: Pos | undefined) => (p && hulls ? placeName(hulls, toWorld(p)) : null);

  const players: Record<string, Json> = data.playerPositions ?? {};
  const name = (id: string | null | undefined) => (id ? (players[id]?.name ?? null) : null);
  const ticksOf = new Map(Object.entries(players).map(([id, p]) => [id, Object.keys(p.frames ?? {}).map(num).sort((a, b) => a - b)]));
  /** The player's frame at a tick, or the last one before it. */
  const frameAt = (id: string, tick: number): Json | undefined => {
    const ts = ticksOf.get(id);
    if (!ts?.length) return undefined;
    let lo = 0;
    let hi = ts.length - 1;
    if (tick < ts[0]) return players[id].frames[ts[0]];
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ts[mid] <= tick) lo = mid;
      else hi = mid - 1;
    }
    return players[id].frames[ts[lo]];
  };
  const deathPos = (id: string): Pos | undefined => {
    const f = data.deadPlayerPositions?.[id]?.frames;
    return f ? (Object.values(f)[0] as Json)?.position : undefined;
  };
  const only = opts.player;
  const deaths = Object.values<Json>(data.playerDeathEvents ?? {});

  // Players: equipment when the round went live, the path through the map, how it ended.
  const lineup = Object.entries(players)
    .filter(([id]) => !only || id === only)
    .map(([id, p]) => {
      const ts = ticksOf.get(id) ?? [];
      const live = frameAt(id, start) ?? {};
      const last = p.frames[ts[ts.length - 1]] ?? {};
      const path: { from_s: number; to_s: number; place: string }[] = [];
      if (hulls) {
        for (let t = Math.max(start, ts[0] ?? start); t <= (ts[ts.length - 1] ?? start); t += rate) {
          const where = place(frameAt(id, t)?.position) ?? "unknown";
          const seg = path[path.length - 1];
          if (seg?.place === where) seg.to_s = at(t);
          else path.push({ from_s: at(t), to_s: at(t), place: where });
        }
      }
      const died = data.deadPlayerPositions?.[id];
      return {
        name: p.name,
        steam64Id: id,
        side: side(live.teamNumber ?? last.teamNumber),
        money_after_buy: live.currentMoney,
        weapons: (live.weapons ?? []).filter((w: string) => w !== "weapon_knife" && !w.startsWith("weapon_knife")).map(short),
        armor: live.armor ?? null,
        helmet: live.hasHelmet ?? null,
        defuse_kit: live.hasDefuser ?? null,
        bomb: live.hasC4 ?? null,
        kills: deaths.filter((e) => e.attackerSteam64Id === id && e.attackerTeamNumber !== e.victimTeamNumber).length,
        survived: !died,
        health_at_end: died ? 0 : (last.health ?? null),
        ...(hulls ? { path } : {}),
      };
    });

  // Events in order: kills, grenades (with thrower), bomb plant, defuse, explosion.
  const events: Json[] = [];
  for (const e of deaths) {
    if (only && e.attackerSteam64Id !== only && e.victimSteam64Id !== only && e.assisterSteam64Id !== only) continue;
    events.push({
      t: at(e.startTick),
      tick: e.startTick,
      event: "kill",
      attacker: e.attackerName ?? name(e.attackerSteam64Id),
      attacker_side: side(e.attackerTeamNumber),
      attacker_place: e.attackerSteam64Id ? place(frameAt(e.attackerSteam64Id, e.startTick)?.position) : null,
      victim: e.victimName ?? name(e.victimSteam64Id),
      victim_side: side(e.victimTeamNumber),
      victim_place: place(deathPos(e.victimSteam64Id) ?? frameAt(e.victimSteam64Id, e.startTick)?.position),
      weapon: e.weapon ? short(e.weapon) : null,
      headshot: !!e.headshot,
      ...(e.thruSmoke ? { through_smoke: true } : {}),
      ...(e.penetrated ? { wallbang: true } : {}),
      ...(e.noScope ? { no_scope: true } : {}),
      ...(e.attackerBlind ? { attacker_blind: true } : {}),
      ...(e.assisterSteam64Id ? { assist: e.assisterName ?? name(e.assisterSteam64Id), flash_assist: !!e.assistedFlash } : {}),
    });
  }

  const thrown = projectiles(data, frameAt, Object.keys(players));
  for (const [key, type] of Object.entries(GRENADES)) {
    for (const raw of Object.values<Json>(data[key] ?? {})) {
      const g = raw.position ? raw : fireArea(raw);
      if (!g) continue;
      const from = matchProjectile(thrown, g);
      if (only && from?.thrower !== only) continue;
      events.push({
        t: at(g.startTick),
        tick: g.startTick,
        event: type,
        side: side(g.teamNumber),
        thrower: from ? name(from.thrower) : null,
        thrown_from: from ? place(from.start) : null,
        landed_at: place(g.position),
        ...(g.endTick > g.startTick && type !== "flashbang" && type !== "HE grenade" ? { lasted_s: r1((g.endTick - g.startTick) / rate) } : {}),
      });
    }
  }

  const bomb = data.plantedBombPosition;
  const bombTicks = Object.keys(bomb?.frames ?? {}).map(num).sort((a, b) => a - b);
  const planted = bombTicks.find((t) => bomb.frames[t].isPlanted);
  if (planted !== undefined) {
    const carrier = Object.keys(players).find((id) => frameAt(id, planted - 1)?.hasC4);
    events.push({ t: at(planted), tick: planted, event: "bomb planted", by: name(carrier), place: place(bomb.position) });
    const defuse = bombTicks.find((t) => bomb.frames[t].isBeingDefused);
    if (defuse !== undefined) {
      const by = Object.keys(players).find((id) => frameAt(id, defuse)?.isDefusing);
      events.push({ t: at(defuse), tick: defuse, event: "defuse started", by: name(by), with_kit: by ? !!frameAt(by, defuse)?.hasDefuser : null });
    }
    const boom = bombTicks.find((t) => bomb.frames[t].hasExploded);
    if (boom !== undefined) events.push({ t: at(boom), tick: boom, event: "bomb exploded" });
  }

  events.sort((a, b) => a.tick - b.tick);
  for (const e of events) delete e.tick;

  return {
    map,
    callouts: hulls ? "CS2 place names" : origin ? "not available (callout data missing or did not match this map version)" : "not available for this map",
    players: lineup,
    events,
  };
}

/** A molotov's fire as start, end and first flame position (the viewer sends its flames per tick). */
function fireArea(g: Json): Json | null {
  const ticks = Object.keys(g.frames ?? {}).map(num).sort((a, b) => a - b);
  const first = g.frames?.[ticks[0]]?.fires?.[0]?.position;
  return first ? { startTick: ticks[0], endTick: ticks[ticks.length - 1], position: first, teamNumber: g.teamNumber } : null;
}

/** "weapon_ak47" → "ak47". */
const short = (w: string) => w.replace(/^weapon_/, "");

/** True when most T players start the round in a place named T Spawn: the check that the radar origin is right. */
function spawnsMatch(data: Json, placeOf: (p: Pos) => string | null): boolean {
  const starts = Object.values<Json>(data.playerPositions ?? {})
    .map((p) => {
      const first = Object.keys(p.frames ?? {}).map(num).sort((a, b) => a - b)[0];
      return p.frames?.[first];
    })
    .filter((f) => f?.teamNumber === 2);
  if (!starts.length) return true;
  const ok = starts.filter((f) => /^T Spawn/.test(placeOf(f.position) ?? "")).length;
  return ok * 2 >= starts.length;
}

interface Thrown {
  thrower: string | null;
  start: Pos;
  end: Pos;
  endTick: number;
  team: number;
  used?: boolean;
}

/** Every grenade flight of the round, with the teammate standing where it started (its thrower). */
function projectiles(data: Json, frameAt: (id: string, tick: number) => Json | undefined, ids: string[]): Thrown[] {
  return Object.values<Json>(data.grenadeProjectilePositions ?? {}).flatMap((g) => {
    const ticks = Object.keys(g.frames ?? {}).map(num).sort((a, b) => a - b);
    if (!ticks.length) return [];
    const start: Pos = g.frames[ticks[0]].position;
    let thrower: string | null = null;
    let best = Infinity;
    for (const id of ids) {
      const f = frameAt(id, ticks[0]);
      if (!f || f.teamNumber !== g.teamNumber) continue;
      const d = Math.hypot(f.position[0] - start[0], f.position[1] - start[1]);
      if (d < best) [best, thrower] = [d, id];
    }
    return [{ thrower: best < 15 ? thrower : null, start, end: g.frames[ticks[ticks.length - 1]].position, endTick: ticks[ticks.length - 1], team: g.teamNumber }];
  });
}

/** The flight that ended where and when a grenade went off. */
function matchProjectile(thrown: Thrown[], g: Json): Thrown | undefined {
  let best: Thrown | undefined;
  let bestD = Infinity;
  for (const p of thrown) {
    if (p.used || p.team !== g.teamNumber || Math.abs(p.endTick - g.startTick) > 64) continue;
    const d = Math.hypot(p.end[0] - g.position[0], p.end[1] - g.position[1]);
    if (d < bestD) [bestD, best] = [d, p];
  }
  if (best && bestD < 20) {
    best.used = true;
    return best;
  }
  return undefined;
}
