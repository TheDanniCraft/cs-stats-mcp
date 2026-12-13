/**
 * Round recaps from the round timelines of Leetify's 2D replay viewer: where every player was and
 * where they were looking (as CS2 callouts), their shooting, the kills, the grenades with their
 * thrower, and the bomb.
 */
import { type Hull, placeName } from "./callouts.js";
import type { Json } from "./internal.js";
import type { NavMesh } from "./navmesh.js";
import type { RadarData } from "./radar.js";
import { calibrate, lookingToward, toWorld as worldOf, volumeAt, volumes } from "./radar.js";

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
  /** The map's navigation mesh, when available: pins the radar origin down to a few units. */
  nav?: NavMesh | null;
  /** Valve's radar data of the map, when available: gives the radar origin exactly. */
  radar?: RadarData | null;
}

/** A readable recap of one round from its 2D viewer timeline. `roundMeta` is the round's entry in the meta file. */
export function recapRound(data: Json, roundMeta: Json | undefined, opts: RecapOptions = {}) {
  const m = data.meta ?? {};
  const map: string = m.mapName ?? roundMeta?.mapName;
  // The round file is sampled more coarsely than the demo: ticks per second from its length against the demo's.
  const rate = roundMeta && roundMeta.toTick > roundMeta.fromTick ? (m.tickRate * (m.toTick - m.fromTick)) / (roundMeta.toTick - roundMeta.fromTick) : m.tickRate / 2;
  const start = m.roundFreezeEndTick ?? 0;
  const at = (tick: number) => r1((tick - start) / rate);

  // Radar pixels to world coordinates, worked out from the positions and the callout volumes (see radar.ts).
  const cal = opts.hulls?.length ? calibrate(opts.hulls, data, opts.nav, opts.radar) : null;
  const hulls = cal ? opts.hulls! : null;
  const vols = hulls ? volumes(hulls) : [];
  const place = (p: Pos | undefined) => (p && hulls ? placeName(hulls, worldOf(cal!, p)) : null);
  /** A view ray that runs this far through the player's own place looks into it (e.g. both players in Connector). */
  const INTO_OWN = 48;
  /** A view ray that stays this far in the player's own place looks along it, not past it. */
  const ALONG_OWN = 300;
  /** The places a player at this frame is looking toward, nearer first: their own place when they look into it, then up to two more. */
  const toward = (p: Pos | undefined, yaw: number | undefined): string[] => {
    if (!p || !hulls || typeof yaw !== "number") return [];
    const w = worldOf(cal!, p);
    const own = volumeAt(vols, w.x, w.y, w.z) ?? place(p);
    const v = lookingToward(vols, w, yaw, own);
    return own && v.own >= INTO_OWN ? [own, ...v.places] : v.places;
  };
  /** What a player watches from a spot: the next place along the line of sight, or their own when they look along it. */
  const watched = (p: Pos | undefined, yaw: number | undefined): string | null => {
    if (!p || !hulls || typeof yaw !== "number") return null;
    const w = worldOf(cal!, p);
    const own = volumeAt(vols, w.x, w.y, w.z) ?? place(p);
    const v = lookingToward(vols, w, yaw, own);
    return v.places[0] ?? (own && v.own >= ALONG_OWN ? own : null);
  };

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
  const lastTick = (id: string) => {
    const ts = ticksOf.get(id);
    return ts?.length ? ts[ts.length - 1] : -Infinity;
  };
  const deathPos = (id: string): Pos | undefined => {
    const f = data.deadPlayerPositions?.[id]?.frames;
    return f ? (Object.values(f)[0] as Json)?.position : undefined;
  };
  const only = opts.player;
  const deaths = Object.values<Json>(data.playerDeathEvents ?? {});

  // Every shot belongs to the player standing where it was fired (the viewer sends shots without a shooter); knife swings and throws are left out.
  const shots: { tick: number; by: string; position: Pos; yaw: number }[] = [];
  for (const [tick, f] of Object.entries<Json>(data.shots?.frames ?? {})) {
    for (const shot of f.shots ?? []) {
      let by: string | null = null;
      let best = Infinity;
      for (const id of Object.keys(players)) {
        const pf = frameAt(id, num(tick));
        if (!pf || data.deadPlayerPositions?.[id] && num(tick) > lastTick(id)) continue;
        const d = Math.hypot(pf.position[0] - shot.position[0], pf.position[1] - shot.position[1]);
        if (d < best) [best, by] = [d, id];
      }
      if (by && isGun(frameAt(by, num(tick))?.weapon)) shots.push({ tick: num(tick), by, position: shot.position, yaw: shot.yaw });
    }
  }
  shots.sort((a, b) => a.tick - b.tick);

  // Players: equipment when the round went live, the path through the map, how it ended.
  const lineup = Object.entries(players)
    .filter(([id]) => !only || id === only)
    .map(([id, p]) => {
      const ts = ticksOf.get(id) ?? [];
      const live = frameAt(id, start) ?? {};
      const last = p.frames[ts[ts.length - 1]] ?? {};
      const path: { from_s: number; to_s: number; place: string; views: Record<string, number> }[] = [];
      if (hulls) {
        for (let t = Math.max(start, ts[0] ?? start); t <= (ts[ts.length - 1] ?? start); t += rate) {
          const f = frameAt(id, t);
          const where = place(f?.position) ?? "unknown";
          let seg = path[path.length - 1];
          if (seg?.place === where) seg.to_s = at(t);
          else path.push((seg = { from_s: at(t), to_s: at(t), place: where, views: {} }));
          const view = watched(f?.position, f?.yaw);
          if (view) seg.views[view] = (seg.views[view] ?? 0) + 1;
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
        shots: shots.filter((x) => x.by === id).length,
        ...(hulls ? { path: path.map(({ views, ...seg }) => ({ ...seg, ...watching(views) })) } : {}),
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

  // Shooting: a player's shots with less than a second between them form one burst.
  const bursts = new Map<string, (typeof shots)[]>();
  for (const x of shots) {
    if (only && x.by !== only) continue;
    const list = bursts.get(x.by) ?? [];
    const cur = list[list.length - 1];
    if (cur && x.tick - cur[cur.length - 1].tick <= rate) cur.push(x);
    else list.push([x]);
    bursts.set(x.by, list);
  }
  for (const [id, list] of bursts) {
    for (const b of list) {
      const first = b[0];
      const lastShot = b[b.length - 1];
      const f = frameAt(id, first.tick);
      const kills = deaths.filter((e) => e.attackerSteam64Id === id && e.startTick >= first.tick && e.startTick <= lastShot.tick + rate / 2).length;
      events.push({
        t: at(first.tick),
        tick: first.tick,
        event: "shooting",
        by: name(id),
        side: side(f?.teamNumber),
        weapon: f?.weapon ? short(f.weapon) : null,
        shots: b.length,
        ...(b.length > 1 ? { until_s: at(lastShot.tick) } : {}),
        place: place(first.position),
        ...(hulls ? { toward: toward(first.position, first.yaw) } : {}),
        ...(kills ? { kills } : {}),
      });
    }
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
    callouts: hulls
      ? `CS2 place names; ${cal!.method === "official radar data" ? "positions converted with Valve's radar data of the map" : `the radar position was worked out from the players' positions and the map's ${cal!.method === "navigation mesh" ? "navigation mesh (to a few units)" : "callout volumes only (to some tens of units: place names near a border can be off)"}`}; 'toward'/'watching' (where a player looked) ignore smaller walls and boxes, so they are approximate`
      : opts.hulls?.length
        ? "not available (the positions did not fit this map's callout data, e.g. a newer map version)"
        : "not available for this map (no callout data, e.g. a community map)",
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

/** Where a player looked during a path segment: the places they faced for 2 seconds or more, longest first. */
function watching(views: Record<string, number>): { watching?: { toward: string; s: number }[] } {
  const list = Object.entries(views)
    .filter(([, s]) => s >= 2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([toward, s]) => ({ toward, s }));
  return list.length ? { watching: list } : {};
}

/** The viewer's shots include knife swings and grenade throws; only gunfire counts as shooting. */
const isGun = (w: string | undefined) => !!w && !/knife|bayonet|grenade|flashbang|molotov|decoy|c4/.test(w);

/** "weapon_ak47" → "ak47". */
const short = (w: string) => w.replace(/^weapon_/, "");

interface Thrown {
  thrower: string | null;
  start: Pos;
  end: Pos;
  endTick: number;
  team: number;
  used?: boolean;
}

/** Every grenade flight of the round, with the teammate standing nearest to where it started (its thrower). */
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
    return [{ thrower, start, end: g.frames[ticks[ticks.length - 1]].position, endTick: ticks[ticks.length - 1], team: g.teamNumber }];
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
