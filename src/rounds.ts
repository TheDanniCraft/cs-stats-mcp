/**
 * Round recaps from the round timelines of Leetify's 2D replay viewer: where every player was and
 * where they were looking (as CS2 callouts), their shooting, the kills, the grenades with their
 * thrower, and the bomb.
 */
import { type Hull, placeName, pretty, spotName } from "./callouts.js";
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

/** Damage sources, in game units: standing this close to a flame, this close to an HE going off, a shot's line passing this close. */
const FIRE_REACH = 100;
const HE_REACH = 400;
const SHOT_REACH = 48;
/** A kill within this many seconds of the enemy killing a teammate trades that teammate (Leetify's window). */
const TRADE_S = 5;
/** Planting takes 3.1 s (measured in a match demo); standing still this long with the bomb in hand is a plant attempt. */
const PLANT_S = 3.1;
const MIN_PLANT_HOLD_S = 0.4;
/** How far past a bombsite callout (game units) a plant can still happen. */
const SITE_REACH = 250;
/** Defusing takes 10 s, 5 s with a kit; a kit costs $400. */
const DEFUSE_S = 10;
const DEFUSE_KIT_S = 5;
const KIT_PRICE = 400;
/** A grenade in flight this close to a player (game units) hit them. */
const IMPACT_REACH = 40;
/** A drop this deep (game units) in the second before a hit nobody else dealt is fall damage. */
const FALL = 200;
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
  const spot = (p: Pos | undefined) => (p && hulls ? spotName(hulls, worldOf(cal!, p)) : null);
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

  const bomb = data.plantedBombPosition;
  const bombTicks = Object.keys(bomb?.frames ?? {}).map(num).sort((a, b) => a - b);
  const planted = bombTicks.find((t) => bomb.frames[t].isPlanted);
  const boom = bombTicks.find((t) => bomb.frames[t].hasExploded);

  // Grenades with their flight (thrower, where it started), matched once: the fire damage below needs the molotov's thrower.
  const thrown = projectiles(data, frameAt, Object.keys(players));
  const nades = Object.entries(GRENADES).flatMap(([key, type]) =>
    Object.values<Json>(data[key] ?? {}).flatMap((raw) => {
      const g = raw.position ? raw : fireArea(raw);
      return g ? [{ type, g, raw, from: matchProjectile(thrown, g) }] : [];
    }),
  );

  // Damage: the viewer has no hits, but every frame has the player's health. A drop is a hit; who dealt it: the enemy fire the player
  // stands in, else the enemy whose shot just before went closest past the player, else an enemy HE that went off nearby.
  // Checked against a match demo's hits: 94 % go to the right player.
  const scale = m.mapScale ? 1 / m.mapScale : 1;
  /** The player fell this far (game units) in the second before, else 0. */
  const fell = (id: string, tick: number) => {
    let top = -Infinity;
    for (let t = tick - rate; t < tick; t += 2) top = Math.max(top, frameAt(id, t)?.position?.[2] ?? -Infinity);
    return Math.max(0, top - (frameAt(id, tick)?.position?.[2] ?? top));
  };
  const hits: { tick: number; victim: string; by: string | null; weapon: string | null; damage: number; health: number }[] = [];
  for (const [id, ts] of ticksOf) {
    for (let i = 1; i < ts.length; i++) {
      const before = players[id].frames[ts[i - 1]];
      const now = players[id].frames[ts[i]];
      if (!(now.health < before.health)) continue;
      const tick = ts[i];
      hits.push({ tick, victim: id, ...dealtBy(tick, now.position, now.teamNumber, id), damage: before.health - now.health, health: now.health });
    }
  }
  function dealtBy(tick: number, v: Pos, team: number, id: string): { by: string | null; weapon: string | null } {
    // the replay marks the bomb exploded about 1.5 s before its damage lands
    if (boom !== undefined && tick >= boom - 2 && tick <= boom + 3 * rate) return { by: null, weapon: "bomb" };
    // enemy grenades first, then the team's own (team damage)
    const byTeam = [...nades.filter((n) => n.g.teamNumber !== team), ...nades.filter((n) => n.g.teamNumber === team)];
    for (const n of byTeam) {
      if (n.type !== "molotov/incendiary") continue;
      const fires = n.raw.frames?.[tick]?.fires ?? n.raw.frames?.[tick - 1]?.fires ?? n.raw.frames?.[tick - 2]?.fires;
      if (fires?.some((f: Json) => Math.hypot(f.position[0] - v[0], f.position[1] - v[1]) * scale < FIRE_REACH)) return { by: n.from?.thrower ?? null, weapon: "fire" };
    }
    // a grenade flying into the player (a flash or smoke to the head does a little damage)
    for (const x of thrown) {
      const p = x.frames[tick] ?? x.frames[tick - 1];
      if (p && x.thrower !== id && Math.hypot(p[0] - v[0], p[1] - v[1]) * scale < IMPACT_REACH && Math.abs(p[2] - v[2]) < 96)
        return { by: x.thrower, weapon: `${GRENADE_NAMES[x.kind] ?? "grenade"} impact` };
    }
    let best: { by: string; weapon: string | null; miss: number } | null = null;
    for (const x of shots) {
      if (x.tick > tick || x.tick < tick - rate / 2 || frameAt(x.by, x.tick)?.teamNumber === team) continue;
      const dx = v[0] - x.position[0];
      const dy = v[1] - x.position[1];
      const off = Math.abs(((x.yaw - (Math.atan2(-dy, dx) * 180) / Math.PI + 540) % 360) - 180);
      // how far the shot's line passed the player, in game units
      const miss = Math.sin((off * Math.PI) / 180) * Math.hypot(dx, dy) * scale;
      if (off < 90 && miss < SHOT_REACH && (!best || miss < best.miss)) best = { by: x.by, weapon: frameAt(x.by, x.tick)?.weapon ?? null, miss };
    }
    if (best) return { by: best.by, weapon: best.weapon ? short(best.weapon) : null };
    for (const n of byTeam) {
      if (n.type === "HE grenade" && tick >= n.g.startTick - 2 && tick <= n.g.startTick + rate / 2 && Math.hypot(n.g.position[0] - v[0], n.g.position[1] - v[1]) * scale < HE_REACH)
        return { by: n.from?.thrower ?? null, weapon: "HE grenade" };
    }
    if (fell(id, tick) >= FALL) return { by: null, weapon: "fall" };
    return { by: null, weapon: null };
  }
  /** Damage dealt by the killing blow: the victim's health just before. */
  const lethal = (e: Json) => (e.victimSteam64Id ? (players[e.victimSteam64Id]?.frames?.[lastTick(e.victimSteam64Id)]?.health ?? 0) : 0);
  const enemy = (e: { victim: string; by: string | null }) => !!e.by && frameAt(e.by, 0)?.teamNumber !== frameAt(e.victim, 0)?.teamNumber;

  // Trades: killing the enemy who killed a teammate within TRADE_S seconds.
  const enemyKills = deaths.filter((e) => e.attackerSteam64Id && e.attackerSteam64Id !== e.victimSteam64Id && e.attackerTeamNumber !== e.victimTeamNumber);
  /** The teammate's death a kill avenged, and whether this death was avenged in turn. */
  function tradeOf(e: Json): Json {
    const avenged = enemyKills.filter((d) => d.attackerSteam64Id === e.victimSteam64Id && d.victimTeamNumber === e.attackerTeamNumber && d.startTick <= e.startTick && e.startTick - d.startTick <= TRADE_S * rate).pop();
    const by = enemyKills.find((d) => d.victimSteam64Id === e.attackerSteam64Id && d.attackerTeamNumber === e.victimTeamNumber && d.startTick >= e.startTick && d.startTick - e.startTick <= TRADE_S * rate);
    return {
      ...(avenged ? { trade_for: avenged.victimName ?? name(avenged.victimSteam64Id), trade_after_s: r1((e.startTick - avenged.startTick) / rate) } : {}),
      ...(by ? { traded_by: by.attackerName ?? name(by.attackerSteam64Id), traded_after_s: r1((by.startTick - e.startTick) / rate) } : {}),
    };
  }
  /** A hit on the enemy who killed one of the attacker's teammates in the last TRADE_S seconds: trying to trade. */
  const tradeAttempt = (x: { tick: number; victim: string; by: string | null }) =>
    !!x.by && enemyKills.some((d) => d.attackerSteam64Id === x.victim && d.victimSteam64Id !== x.by && d.victimTeamNumber === frameAt(x.by!, x.tick)?.teamNumber && d.startTick <= x.tick && x.tick - d.startTick <= TRADE_S * rate);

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
        damage_dealt:
          hits.filter((x) => x.by === id && enemy(x)).reduce((a, x) => a + x.damage, 0) +
          deaths.filter((e) => e.attackerSteam64Id === id && e.attackerTeamNumber !== e.victimTeamNumber).reduce((a, e) => a + lethal(e), 0),
        damage_taken: hits.filter((x) => x.victim === id).reduce((a, x) => a + x.damage, 0) + (died ? deaths.filter((e) => e.victimSteam64Id === id).reduce((a, e) => a + lethal(e), 0) : 0),
        ...(hulls ? { path: path.map(({ views, ...seg }) => ({ ...seg, ...watching(views) })) } : {}),
      };
    });

  // Events in order: kills, grenades (with thrower), bomb plant, defuse, explosion.
  const events: Json[] = [];
  for (const e of deaths) {
    if (only && e.attackerSteam64Id !== only && e.victimSteam64Id !== only && e.assisterSteam64Id !== only) continue;
    // no other player killed them: the bomb, a fall, or the world (map damage, suicide, disconnect)
    if (!e.attackerSteam64Id || e.attackerSteam64Id === e.victimSteam64Id) {
      const w = e.weapon ? short(e.weapon) : "";
      const v = e.victimSteam64Id;
      const cause =
        w === "planted_c4" || (boom !== undefined && e.startTick >= boom - 2 && e.startTick <= boom + 3 * rate)
          ? "bomb"
          : v && fell(v, e.startTick) >= FALL
            ? "fall"
            : w === "hegrenade" || w === "inferno" || w === "molotov"
              ? `own ${w === "hegrenade" ? "HE grenade" : "fire"}`
              : "world (map damage, suicide or disconnect)";
      events.push({ t: at(e.startTick), tick: e.startTick, event: "died", victim: e.victimName ?? name(v), victim_side: side(e.victimTeamNumber), victim_place: place(deathPos(v) ?? frameAt(v, e.startTick)?.position), cause });
      continue;
    }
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
      ...(e.attackerTeamNumber === e.victimTeamNumber ? { team_kill: true } : {}),
      ...tradeOf(e),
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

  // Who each flash blinded: frames carry the start and end of the player's current blindness, starting on the flash's tick.
  const blinds: { id: string; start: number; end: number }[] = [];
  for (const [id, ts] of ticksOf) {
    let last: number | undefined;
    for (const t of ts) {
      const f = players[id].frames[t];
      if (f.blindStartTick > 0 && f.blindStartTick !== last && f.blindEndTick > f.blindStartTick) blinds.push({ id, start: f.blindStartTick, end: f.blindEndTick });
      last = f.blindStartTick;
    }
  }
  for (const { type, g, from } of nades) {
    const blinded =
      type === "flashbang"
        ? blinds
            .filter((b) => Math.abs(b.start - g.startTick) <= 1)
            .sort((a, b) => b.end - b.start - (a.end - a.start))
            .map((b) => ({ player: name(b.id), side: side(frameAt(b.id, b.start)?.teamNumber), s: r1((b.end - b.start) / rate) }))
        : null;
    if (only && from?.thrower !== only && !blinded?.some((b) => b.player === name(only))) continue;
    const aim = from?.thrower ? frameAt(from.thrower, from.startTick) : undefined;
    events.push({
      t: at(g.startTick),
      tick: g.startTick,
      event: type,
      side: side(g.teamNumber),
      thrower: from ? name(from.thrower) : null,
      // where the thrower stood (the flight's first frame is already in the air)
      thrown_from: from ? spot(aim?.position ?? from.start) : null,
      ...(aim && hulls ? { aimed_toward: toward(aim.position, aim.yaw) } : {}),
      ...(from?.bounced ? { bounced: true } : {}),
      // flashes and HEs go off where the fuse ends, often in the air; smokes, molotovs and decoys land first
      [type === "flashbang" || type === "HE grenade" ? "went_off_at" : "landed_at"]: spot(g.position),
      ...(blinded ? { blinded } : {}),
      ...(g.endTick > g.startTick && type !== "flashbang" && type !== "HE grenade" ? { lasted_s: r1((g.endTick - g.startTick) / rate) } : {}),
    });
  }

  // Damage that didn't kill (the killing blow is the kill event): one event per attacker and victim and second.
  const groups: (typeof hits)[] = [];
  for (const x of hits) {
    if (only && x.victim !== only && x.by !== only) continue;
    const g = groups.find((g) => g[0].victim === x.victim && g[0].by === x.by && x.tick - g[g.length - 1].tick <= rate);
    if (g) g.push(x);
    else groups.push([x]);
  }
  for (const g of groups) {
    const first = g[0];
    const last = g[g.length - 1];
    events.push({
      t: at(first.tick),
      tick: first.tick,
      event: "damage",
      victim: name(first.victim),
      victim_side: side(frameAt(first.victim, first.tick)?.teamNumber),
      victim_place: place(frameAt(first.victim, first.tick)?.position),
      by: name(first.by),
      ...(first.by ? { by_place: place(frameAt(first.by, first.tick)?.position) } : {}),
      weapon: first.weapon,
      damage: g.reduce((a, x) => a + x.damage, 0),
      health_after: last.health,
      ...(first.by && !enemy(first) ? { team_damage: true } : {}),
      ...(g.some(tradeAttempt) ? { trade_attempt: true } : {}),
    });
  }

  // The bomb, every time it changed hands. The replay's list of where the dropped bomb lay is exact (checked against a match
  // demo); a player's hasC4 can stay set after they dropped it until someone picks it up, so it only says who had it before.
  const ts0 = Math.min(...[...ticksOf.values()].map((ts) => ts[0] ?? Infinity));
  const lastFrame = Math.max(...[...ticksOf.values()].map((ts) => ts[ts.length - 1] ?? -Infinity));
  const dropped = data.droppedBombPositions?.frames ?? {};
  const lying: { from: number; to: number }[] = [];
  for (const t of Object.keys(dropped).map(num).sort((x, y) => x - y)) {
    const cur = lying[lying.length - 1];
    if (cur && t - cur.to <= 2) cur.to = t;
    else lying.push({ from: t, to: t });
  }
  const dist = (a: Pos | undefined, b: Pos | undefined) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) * scale : Infinity);
  const alive = (id: string, tick: number) => tick <= lastTick(id) + 1 && tick >= (ticksOf.get(id)?.[0] ?? Infinity);
  /** The T alive at a tick nearest to a spot (the one dropping, picking up or planting the bomb there). */
  const nearestT = (tick: number, at: Pos, among = Object.keys(players)) =>
    among.filter((id) => alive(id, tick) && frameAt(id, tick)?.teamNumber === 2).sort((x, y) => dist(frameAt(x, tick)?.position, at) - dist(frameAt(y, tick)?.position, at))[0] ?? null;
  const bombEvents: Json[] = [];
  const firstCarrier = Object.keys(players).find((id) => players[id].frames[ticksOf.get(id)![0]]?.hasC4);
  if (firstCarrier) bombEvents.push({ t: at(ts0), tick: ts0 - 0.5, event: "spawned with the bomb", by: name(firstCarrier), place: place(frameAt(firstCarrier, ts0)?.position) });
  for (const { from, to } of lying) {
    const spotAt = dropped[from].position;
    const carriers = Object.keys(players).filter((id) => frameAt(id, from - 1)?.hasC4 || (data.deadPlayerPositions?.[id] && Math.abs(lastTick(id) - from) <= 3 && frameAt(id, lastTick(id))?.hasC4));
    const by = nearestT(from - 1, spotAt, carriers.length ? carriers : undefined) ?? carriers[0] ?? null;
    const onDeath = !!by && !!data.deadPlayerPositions?.[by] && Math.abs(lastTick(by) - from) <= 3;
    const rest = dropped[to].position;
    bombEvents.push({ t: at(from), tick: from, event: "bomb dropped", by: name(by), ...(onDeath ? { on_death: true } : {}), place: place(onDeath ? deathPos(by!) : frameAt(by ?? "", from)?.position) ?? place(spotAt), came_to_rest_at: place(rest) });
    // picked up when it stops lying there before the replay ends (and wasn't planted)
    if (to < lastFrame - 2 && !(planted !== undefined && Math.abs(planted - to) <= 2)) {
      // the player whose hasC4 turns on then (exact), else the T nearest to it
      const took = Object.keys(players).find((id) => id !== by && !frameAt(id, to - 2)?.hasC4 && [to, to + 1, to + 2, to + 3, to + 4].some((t) => frameAt(id, t)?.hasC4));
      const who = took ?? nearestT(to + 1, rest);
      bombEvents.push({ t: at(to + 1), tick: to + 1, event: "bomb picked up", by: name(who), place: place(rest) });
    }
  }
  // a carrier who died with the bomb when the replay has no dropped position for it
  for (const id of Object.keys(players)) {
    const end = lastTick(id);
    if (data.deadPlayerPositions?.[id] && frameAt(id, end)?.hasC4 && !lying.some((l) => Math.abs(l.from - end) <= 3) && !(planted !== undefined && planted <= end))
      bombEvents.push({ t: at(end), tick: end + 0.5, event: "bomb dropped", by: name(id), on_death: true, place: place(deathPos(id)) });
  }
  // Bombsites from the callouts: a plant attempt needs to be at one (the plant zone reaches a bit past the callout).
  const sites = vols.filter((v) => /bombsite/i.test(v.name));
  const atSite = (p: Pos | undefined) => {
    if (!p || !sites.length) return !hulls;
    const w = worldOf(cal!, p);
    return sites.some(({ box: [x0, x1, y0, y1] }) => Math.hypot(Math.max(x0 - w.x, 0, w.x - x1), Math.max(y0 - w.y, 0, w.y - y1)) <= SITE_REACH);
  };
  // A plant attempt: the carrier stands still with the bomb in hand. The plant itself follows about 3 s later; else it was stopped.
  for (const [id, ts] of ticksOf) {
    let still: number | null = null;
    for (let i = 1; i <= ts.length; i++) {
      const f = players[id].frames[ts[i]];
      const prev = players[id].frames[ts[i - 1]];
      // (not in freeze time, when nobody can move)
      const isStill = !!f && ts[i] > start && f.weapon === "weapon_c4" && dist(f.position, prev.position) < 1 && atSite(f.position);
      if (isStill && still === null) still = ts[i - 1];
      if (isStill) continue;
      if (still !== null) {
        const end = ts[i - 1];
        const held = (end - still) / rate;
        const plantedHere = planted !== undefined && planted >= still && planted <= end + rate;
        const died = !!data.deadPlayerPositions?.[id] && lastTick(id) <= end + 2;
        const roundOver = end >= lastFrame - 2;
        // standing still with the bomb longer than a plant takes, without dying or the round ending, is just holding it
        // and stopping, then planting a few seconds later, was finding the spot
        const plantsSoon = planted !== undefined && planted > end && planted - end <= 10 * rate && nearestT(planted - 1, bomb.position) === id;
        if (held >= MIN_PLANT_HOLD_S && !plantedHere && (held < PLANT_S + 0.2 || died || roundOver) && !(plantsSoon && !died)) {
          bombEvents.push({ t: at(still), tick: still, event: "plant started", by: name(id), place: place(frameAt(id, still)?.position), held_s: r1(held), outcome: died ? "killed while planting" : roundOver ? "round ended" : "stopped" });
        }
      }
      still = null;
    }
  }
  for (const e of bombEvents) if (!only || e.by === name(only)) events.push(e);

  // Weapons and grenades changing hands, from each player's inventory frame by frame: bought (money went down), sold back
  // (money went up), thrown (a grenade flight of theirs starts then), dropped, and picked up (from the drop or the dead player
  // nearest to where it was taken). The bomb and knives are left out; the bomb has its own events.
  const counts = (ws: string[] | undefined) => {
    const c = new Map<string, number>();
    for (const w of ws ?? []) if (w !== "weapon_c4" && !/knife|bayonet/.test(w)) c.set(w, (c.get(w) ?? 0) + 1);
    return c;
  };
  const diff = (a: Map<string, number>, b: Map<string, number>) => [...b].flatMap(([w, n]) => Array<string>(Math.max(0, n - (a.get(w) ?? 0))).fill(w));
  const sameGrenade = (w: string, kind: string) => w === kind || (w === "weapon_incgrenade" && kind === "weapon_molotov") || (w === "weapon_molotov" && kind === "weapon_incgrenade");
  /** Weapons lying on the ground, to tell where a picked-up weapon came from. */
  const loose: { w: string; from: string; tick: number; at: Pos | undefined; died: boolean; taken?: string }[] = [];
  for (const id of Object.keys(players)) {
    if (!data.deadPlayerPositions?.[id]) continue;
    const end = lastTick(id);
    for (const w of counts(frameAt(id, end)?.weapons).keys()) loose.push({ w, from: id, tick: end, at: deathPos(id), died: true });
    if (frameAt(id, end)?.hasDefuser) loose.push({ w: "defuse kit", from: id, tick: end, at: deathPos(id), died: true });
  }
  type Change = { tick: number; id: string; kind: "bought" | "sold back" | "dropped" | "picked up"; items: string[]; money?: number; out?: string[] };
  const changes: Change[] = [];
  for (const [id, ts] of ticksOf) {
    for (let i = 1; i < ts.length; i++) {
      const before = players[id].frames[ts[i - 1]];
      const now = players[id].frames[ts[i]];
      const gained = diff(counts(before.weapons), counts(now.weapons));
      // armor and the defuse kit are flags, not inventory items
      if (!before.hasDefuser && now.hasDefuser) gained.push("defuse kit");
      if (!before.hasHelmet && now.hasHelmet) gained.push("helmet");
      if ((before.armor ?? 0) < (now.armor ?? 0) && (now.currentMoney ?? 0) < (before.currentMoney ?? 0)) gained.push("kevlar");
      const lost = diff(counts(now.weapons), counts(before.weapons));
      if (!gained.length && !lost.length) continue;
      const spent = (before.currentMoney ?? 0) - (now.currentMoney ?? 0);
      const tick = ts[i];
      // thrown grenades are grenade events already
      const notThrown = lost.filter((w) => !thrown.some((x) => x.thrower === id && sameGrenade(w, x.kind) && Math.abs(x.startTick - tick) <= rate));
      if (gained.length && spent > 0) changes.push({ tick, id, kind: "bought", items: gained, money: now.currentMoney });
      else if (gained.length) changes.push({ tick, id, kind: "picked up", items: gained, out: notThrown });
      if (notThrown.length && spent < 0) changes.push({ tick, id, kind: "sold back", items: notThrown, money: now.currentMoney });
      else if (notThrown.length) {
        if (!gained.length || spent > 0) changes.push({ tick, id, kind: "dropped", items: notThrown });
        for (const w of notThrown) loose.push({ w, from: id, tick, at: now.position, died: false });
      }
    }
  }
  changes.sort((a, b) => a.tick - b.tick);
  // buying and dropping come in bursts: one event per player and kind within a second
  const merged: Change[] = [];
  for (const c of changes) {
    // only with the player's previous change (buy, drop, buy again stays three events)
    let prev: Change | undefined;
    for (const m of merged) if (m.id === c.id) prev = m;
    if (prev && !(prev.kind === c.kind && c.kind !== "picked up" && c.tick - prev.tick <= rate)) prev = undefined;
    if (prev) {
      prev.items.push(...c.items);
      prev.money = c.money;
    } else merged.push({ ...c, items: [...c.items] });
  }
  for (const c of merged) {
    if (only && c.id !== only && !(c.kind === "picked up" && loose.some((l) => l.from === only && c.items.includes(l.w)))) continue;
    const at0 = frameAt(c.id, c.tick)?.position;
    const base = { t: at(c.tick), tick: c.tick, event: c.kind === "bought" ? "bought" : c.kind === "sold back" ? "sold back" : `weapon ${c.kind}`, by: name(c.id) };
    if (c.kind === "picked up") {
      for (const w of c.items) {
        const src = loose
          .filter((l) => !l.taken && l.w === w && l.tick <= c.tick && !(l.from === c.id && l.tick === c.tick))
          .sort((a, b) => dist(a.at, at0) - dist(b.at, at0))[0];
        // what a player has a moment after spawning was kept from the last round, not picked up
        if (!src && c.tick - (ticksOf.get(c.id)?.[0] ?? 0) <= 2 * rate) continue;
        if (src) src.taken = c.id;
        events.push({ ...base, weapon: short(w), ...(src ? { from: name(src.from), ...(src.died ? { from_dead_player: true } : {}) } : {}), ...(c.out?.length ? { swapped_for: c.out.map(short) } : {}), place: place(at0) });
      }
    } else events.push({ ...base, items: c.items.map(short), ...(c.money !== undefined ? { money_after: c.money } : {}), place: place(at0) });
  }
  // a drop someone picked up (a weapon dropped for a teammate, or one the enemy took): who got it
  for (const l of loose) {
    if (l.died || !l.taken) continue;
    const drop = events.find((e) => e.event === "weapon dropped" && e.by === name(l.from) && e.tick <= l.tick && l.tick - e.tick <= rate && e.items.includes(short(l.w)));
    if (drop) (drop.picked_up_by ??= []).push({ weapon: short(l.w), by: name(l.taken) });
  }

  if (planted !== undefined) {
    const carrier = nearestT(planted - 1, bomb.position);
    // the bomb's own countdown (40 s in competitive), as the replay gives it
    const timer = bomb.frames[planted].secondsToDetonationLeft;
    events.push({ t: at(planted), tick: planted, event: "bomb planted", by: name(carrier), place: place(bomb.position), started_planting_s: at(planted - PLANT_S * rate), ...(typeof timer === "number" ? { explodes_in_s: r1(timer + 1) } : {}) });
    /** Seconds left on the bomb at a tick. */
    const bombLeft = (tick: number) => {
      const f = bomb.frames[bombTicks.filter((t) => t <= tick).pop() ?? planted];
      // the replay's countdown runs about 1 s short of the real explosion (see "bomb exploded")
      const left = typeof f?.secondsToDetonationLeft === "number" ? f.secondsToDetonationLeft : typeof timer === "number" ? timer - (tick - planted) / rate : null;
      return left === null ? null : left + 1;
    };
    // Every defuse attempt: from the defuser's frames, one per stretch of holding E on the bomb.
    const defused = roundMeta?.winReason === 7;
    const attempts: Json[] = [];
    for (const [id, ts] of ticksOf) {
      let seg: { s: number; e: number } | null = null;
      const segs: { s: number; e: number }[] = [];
      for (const t of ts) {
        if (!players[id].frames[t].isDefusing) continue;
        if (seg && t - seg.e <= 2) seg.e = t;
        else segs.push((seg = { s: t, e: t }));
      }
      for (const { s: from, e: to } of segs) {
        const f = players[id].frames[from];
        const kit = !!f.hasDefuser;
        const needs = kit ? DEFUSE_KIT_S : DEFUSE_S;
        const left = bombLeft(from);
        const held = (to - from + 1) / rate;
        const diedAt = data.deadPlayerPositions?.[id] ? lastTick(id) : undefined;
        const outcome =
          defused && held >= needs - 0.3
            ? "defused"
            : boom !== undefined && boom <= to + 2
              ? "bomb exploded"
              : diedAt !== undefined && diedAt <= to + 4
                ? "killed while defusing"
                : "let go";
        const money = frameAt(id, start)?.currentMoney;
        attempts.push({
          t: at(from),
          tick: from,
          event: "defuse",
          by: name(id),
          with_kit: kit,
          needs_s: needs,
          ...(left !== null ? { bomb_left_s: r1(left), in_time: left >= needs } : {}),
          held_s: r1(held),
          outcome,
          // the classic: no kit, not enough time without one, enough with one
          ...(!kit && left !== null && left < DEFUSE_S && left >= DEFUSE_KIT_S
            ? { kit_would_have_made_it: true, short_by_s: r1(DEFUSE_S - left), ...(typeof money === "number" ? { could_have_bought_kit: money >= KIT_PRICE } : {}) }
            : {}),
        });
      }
    }
    for (const a of attempts) if (!only || a.by === name(only)) events.push(a);
    if (defused) {
      const end = bombTicks.filter((t) => bomb.frames[t].isBeingDefused).pop();
      if (end !== undefined) events.push({ t: at(end), tick: end + 0.5, event: "bomb defused", bomb_left_s: bombLeft(end) === null ? null : r1(bombLeft(end)!) });
    }
    // the replay flags the bomb exploded about 1 s before the game's explosion event (measured against a match demo)
    if (boom !== undefined) events.push({ t: at(boom + rate), tick: boom + rate, event: "bomb exploded" });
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
  startTick: number;
  /** The flight turned back on itself (off a wall or ceiling). */
  bounced: boolean;
  end: Pos;
  endTick: number;
  team: number;
  /** grenadeType, e.g. weapon_flashbang */
  kind: string;
  /** position per tick */
  frames: Record<number, Pos>;
  used?: boolean;
}

const GRENADE_NAMES: Record<string, string> = {
  weapon_flashbang: "flashbang",
  weapon_smokegrenade: "smoke",
  weapon_hegrenade: "HE grenade",
  weapon_molotov: "molotov",
  weapon_incgrenade: "incendiary",
  weapon_decoy: "decoy",
};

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
    // Bounced: once it has flown a bit, some later stretch of the flight heads back against the first direction.
    const path: Pos[] = ticks.map((t) => g.frames[t].position);
    const k = path.findIndex((p) => Math.hypot(p[0] - start[0], p[1] - start[1]) >= 8);
    let bounced = false;
    if (k > 0) {
      const d: [number, number] = [path[k][0] - start[0], path[k][1] - start[1]];
      for (let i = k + 4; i < path.length && !bounced; i += 4) {
        const sx = path[i][0] - path[i - 4][0];
        const sy = path[i][1] - path[i - 4][1];
        if (Math.hypot(sx, sy) > 2 && sx * d[0] + sy * d[1] < 0) bounced = true;
      }
    }
    return [{ thrower, start, startTick: ticks[0], bounced, end: g.frames[ticks[ticks.length - 1]].position, endTick: ticks[ticks.length - 1], team: g.teamNumber, kind: g.grenadeType ?? "", frames: Object.fromEntries(ticks.map((t) => [t, g.frames[t].position])) }];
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

/** Everything get_round_frames can return; all by default. */
export const FRAME_LAYERS = ["players", "deaths", "shots", "grenades", "smokes", "flashes", "hes", "fires", "decoys", "bomb"] as const;
export type FrameLayer = (typeof FRAME_LAYERS)[number];

export interface FrameOptions extends RecapOptions {
  /** Samples per second for everything that moves (the round file has about 32). */
  perSecond?: number;
  /** Only from / to these seconds since the round went live. */
  from?: number;
  to?: number;
  /** Only these layers. */
  include?: FrameLayer[];
}

/**
 * The raw 2D replay of one round, layer by layer, in CS2 world coordinates (as getpos shows them):
 * players frame by frame, kills, shots, every grenade's flight, smokes, flashes, HEs, fires, decoys,
 * and the bomb. Only converted from radar pixels to world coordinates; nothing is interpreted (recapRound does that).
 */
export function roundFrames(data: Json, roundMeta: Json | undefined, opts: FrameOptions = {}) {
  const m = data.meta ?? {};
  const rate = roundMeta && roundMeta.toTick > roundMeta.fromTick ? (m.tickRate * (m.toTick - m.fromTick)) / (roundMeta.toTick - roundMeta.fromTick) : m.tickRate / 2;
  const start = m.roundFreezeEndTick ?? 0;
  const at = (tick: number) => r1((tick - start) / rate);
  const cal = opts.hulls?.length ? calibrate(opts.hulls, data, opts.nav, opts.radar) : null;
  const step = Math.max(1, Math.round(rate / Math.min(Math.max(opts.perSecond ?? 2, 0.1), rate)));
  const want = (l: FrameLayer) => !opts.include?.length || opts.include.includes(l);
  const inWindow = (t: number) => !((opts.from !== undefined && t < opts.from) || (opts.to !== undefined && t > opts.to));
  const r = (v: number) => Math.round(v);
  const world = (p: Pos) => (cal ? worldOf(cal, p) : { x: p[0], y: p[1], z: p[2] });
  const xyz = (p: Pos | undefined) => {
    if (!p) return [null, null, null];
    const w = world(p);
    return [r(w.x), r(w.y), r(w.z)];
  };
  const players: Record<string, Json> = data.playerPositions ?? {};
  const name = (id: string | null | undefined) => (id ? (players[id]?.name ?? data.deadPlayerPositions?.[id]?.name ?? null) : null);
  const ticksOf = new Map(Object.entries(players).map(([id, p]) => [id, Object.keys(p.frames ?? {}).map(num).sort((a, b) => a - b)]));
  /** The player's frame at a tick, or the last one before it; undefined once they are dead. */
  const frameAt = (id: string, tick: number): Json | undefined => {
    const ts = ticksOf.get(id);
    if (!ts?.length || tick > ts[ts.length - 1] + 2) return undefined;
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
  const units = cal ? cal.scale : 1;
  /** Hint: the player standing nearest to a position at a tick (of one side if given), with the distance in world units. */
  const nearest = (p: Pos, tick: number, team?: number): [string | null, number | null] => {
    let by: string | null = null;
    let best = Infinity;
    for (const id of Object.keys(players)) {
      const f = frameAt(id, tick);
      if (!f?.position || (team !== undefined && f.teamNumber !== team)) continue;
      const d = Math.hypot(f.position[0] - p[0], f.position[1] - p[1]);
      if (d < best) [best, by] = [d, id];
    }
    return [name(by), by ? r(best * units) : null];
  };
  const thrown = projectiles(data, frameAt, Object.keys(players));
  const throwerOf = (g: Json) => {
    const p = matchProjectile(thrown, g);
    return p?.thrower ? { likely_thrower: name(p.thrower), thrown_at: at(p.startTick) } : { likely_thrower: null };
  };
  /** The frames of a timeline that fall in the window, every step-th and always the first and last. */
  const sample = (frames: Json | undefined): [number, Json][] => {
    const ticks = Object.keys(frames ?? {}).map(num).sort((a, b) => a - b);
    return ticks
      .filter((tick, i) => inWindow(at(tick)) && ((tick - ticks[0]) % step === 0 || i === 0 || i === ticks.length - 1))
      .map((tick) => [tick, frames[tick]]);
  };
  const events = <T>(xs: T[], t: (x: T) => number) => xs.filter((x) => inWindow(t(x))).sort((a, b) => t(a) - t(b));
  const out: Json = {
    coordinates: cal ? "CS2 world units (as getpos shows them; about 2.5 cm each)" : "radar pixels of Leetify's viewer (no callout data for this map, so no world coordinates)",
    samples_per_second: r1(rate / step),
    replay_frames_per_second: r1(rate),
    conversion: cal ? { from: "radar pixels", radar_origin_x: r1(cal.origin[0]), radar_origin_y: r1(cal.origin[1]), units_per_pixel: Math.round(cal.scale * 1000) / 1000, method: cal.method } : null,
  };

  if (want("players")) {
    out.player_columns = ["t", "x", "y", "z", "yaw", "health", "armor", "helmet", "money", "weapon", "inventory", "has_bomb", "has_kit", "blind_s", "defusing"];
    out.players = Object.entries(players)
      .filter(([id]) => !opts.player || id === opts.player)
      .map(([id, p]) => {
        const first: Json = Object.values(p.frames ?? {})[0] ?? {};
        return {
          steam64_id: id,
          name: p.name ?? null,
          side: side(first.teamNumber),
          died: !!data.deadPlayerPositions?.[id],
          frames: sample(p.frames).map(([tick, f]) => [
            at(tick), ...xyz(f.position), typeof f.yaw === "number" ? r(f.yaw) : null, f.health ?? null, f.armor ?? null, f.hasHelmet ?? null, f.currentMoney ?? null,
            f.weapon?.replace(/^weapon_/, "") ?? null, (f.weapons ?? []).map((w: string) => w.replace(/^weapon_/, "")).join(" "), f.hasC4 ?? null, f.hasDefuser ?? null,
            f.secondsBlindLeft ? r1(f.secondsBlindLeft) : 0, f.isDefusing ?? null,
          ]),
        };
      });
  }
  if (want("deaths")) {
    out.deaths = events(Object.values<Json>(data.playerDeathEvents ?? {}), (e) => at(e.startTick)).map((e) => {
      const pos: Pos | undefined = (Object.values(data.deadPlayerPositions?.[e.victimSteam64Id]?.frames ?? {})[0] as Json)?.position;
      return {
        t: at(e.startTick), victim: e.victimName ?? name(e.victimSteam64Id), victim_steam64_id: e.victimSteam64Id, victim_side: side(e.victimTeamNumber),
        attacker: e.attackerName ?? null, attacker_steam64_id: e.attackerSteam64Id ?? null, attacker_side: side(e.attackerTeamNumber),
        assister: e.assisterName ?? null, flash_assist: !!e.assistedFlash, weapon: e.weapon?.replace(/^weapon_/, "") ?? null,
        headshot: !!e.headshot, wallbang: (e.penetrated ?? 0) > 0, through_smoke: !!e.thruSmoke, no_scope: !!e.noScope, attacker_blind: !!e.attackerBlind,
        x: xyz(pos)[0], y: xyz(pos)[1], z: xyz(pos)[2],
      };
    });
  }
  if (want("shots")) {
    out.shot_columns = ["t", "x", "y", "z", "yaw", "likely_shooter", "shooter_distance"];
    out.shots = Object.entries<Json>(data.shots?.frames ?? {})
      .filter(([tick]) => inWindow(at(num(tick))))
      .sort(([a], [b]) => num(a) - num(b))
      .flatMap(([tick, f]) => (f.shots ?? []).map((s: Json) => [at(num(tick)), ...xyz(s.position), r(s.yaw), ...nearest(s.position, num(tick))]));
  }
  if (want("grenades")) {
    out.grenade_columns = ["t", "x", "y", "z"];
    out.grenades = events(
      Object.values<Json>(data.grenadeProjectilePositions ?? {}).map((g) => ({ g, ticks: Object.keys(g.frames ?? {}).map(num).sort((a, b) => a - b) })),
      ({ ticks }) => at(ticks[0] ?? 0),
    ).map(({ g, ticks }) => {
      const first: Pos | undefined = g.frames?.[ticks[0]]?.position;
      const [by, dist] = first ? nearest(first, ticks[0], g.teamNumber) : [null, null];
      return { type: String(g.grenadeType ?? "").replace(/^weapon_/, ""), side: side(g.teamNumber), likely_thrower: by, thrower_distance: dist, frames: sample(g.frames).map(([tick, f]) => [at(tick), ...xyz(f.position)]) };
    });
  }
  const burst = (key: string, layer: FrameLayer) => {
    if (!want(layer)) return;
    out[layer] = events(Object.values<Json>(data[key] ?? {}), (g) => at(g.startTick)).map((g) => ({
      t: at(g.startTick), until: g.endTick !== undefined ? at(g.endTick) : null, side: side(g.teamNumber), x: xyz(g.position)[0], y: xyz(g.position)[1], z: xyz(g.position)[2],
      ...throwerOf(g),
    }));
  };
  burst("detonatedSmokesPositions", "smokes");
  burst("detonatedFlashbangsPositions", "flashes");
  burst("detonatedHePositions", "hes");
  if (want("decoys")) {
    burst("detonatedDecoyPositions", "decoys");
    out.decoys_started = events(Object.values<Json>(data.startedDecoyPositions ?? {}), (g) => at(g.startTick ?? 0)).map((g) => ({ t: at(g.startTick ?? 0), side: side(g.teamNumber), x: xyz(g.position)[0], y: xyz(g.position)[1], z: xyz(g.position)[2] }));
  }
  if (want("fires")) {
    out.fires = Object.values<Json>(data.detonatedInfernoPositions ?? {})
      .map((g) => ({ g, s: sample(g.frames) }))
      .filter(({ s }) => s.length)
      .map(({ g, s }) => {
        const fs = s.map(([tick, f]) => [at(tick), (f.fires ?? []).map((x: Json) => xyz(x.position))]);
        const t0 = Math.min(...Object.keys(g.frames).map(num));
        return { side: side(g.teamNumber), ...throwerOf({ teamNumber: g.teamNumber, startTick: t0, position: g.frames[t0].fires?.[0]?.position ?? [0, 0, 0] }), frames: fs };
      });
    if (out.fires.length) out.fire_frames = "[t, [[x, y, z] of every burning patch]]";
  }
  if (want("bomb")) {
    out.bomb = {
      dropped_columns: ["t", "x", "y", "z"],
      dropped: sample(data.droppedBombPositions?.frames).map(([tick, f]) => [at(tick), ...xyz(f.position)]),
      planted: sample(data.plantedBombPosition?.frames).map(([tick, f]) => ({
        t: at(tick), ...(f.position ? { x: xyz(f.position)[0], y: xyz(f.position)[1], z: xyz(f.position)[2] } : {}),
        seconds_to_explosion: f.secondsToDetonationLeft ?? null, being_defused: f.isBeingDefused ?? null, exploded: f.hasExploded ?? null,
      })),
    };
  }
  return out;
}
