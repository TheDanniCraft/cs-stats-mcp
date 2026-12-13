/**
 * Round recaps from the round timelines of Leetify's 2D replay viewer: where every player was and
 * where they were looking (as CS2 callouts), their shooting, the kills, the grenades with their
 * thrower, and the bomb.
 */
import { type Hull, placeName, spotName } from "./callouts.js";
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
/** How far from a dropped weapon or a dead player (game units) a pickup can be. */
const PICKUP_REACH = 400;
/** Buying is open this long after freeze time ends (CS2's mp_buytime). */
const BUY_TIME_S = 20;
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
  // a dead player's last frame stays where they fell: they throw nothing after
  const thrown = projectiles(data, frameAt, Object.keys(players), (id, t) => !data.deadPlayerPositions?.[id] || t <= lastTick(id) + 1);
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
      hits.push({ tick, victim: id, ...dealtBy(tick, now.position, now.teamNumber, id, before.health - now.health), damage: before.health - now.health, health: now.health });
    }
  }
  function heAt(tick: number, v: Pos, byTeam: typeof nades, within: number): { by: string | null; weapon: string } | null {
    for (const n of byTeam) {
      if (n.type === "HE grenade" && tick >= n.g.startTick - within && tick <= n.g.startTick + within && Math.hypot(n.g.position[0] - v[0], n.g.position[1] - v[1]) * scale < HE_REACH)
        return { by: n.from?.thrower ?? null, weapon: "HE grenade" };
    }
    return null;
  }
  function dealtBy(tick: number, v: Pos, team: number, id: string, damage: number): { by: string | null; weapon: string | null } {
    // the replay marks the bomb exploded about 1.5 s before its damage lands
    if (boom !== undefined && tick >= boom - 2 && tick <= boom + 3 * rate) return { by: null, weapon: "bomb" };
    // enemy grenades first, then the team's own (team damage)
    const byTeam = [...nades.filter((n) => n.g.teamNumber !== team), ...nades.filter((n) => n.g.teamNumber === team)];
    // an HE going off next to the player at that very moment beats a fire they stand in or a shot
    const heNow = damage > 10 ? heAt(tick, v, byTeam, rate / 8) : null;
    if (heNow) return heNow;
    for (const n of byTeam) {
      if (n.type !== "molotov/incendiary") continue;
      const fires = n.raw.frames?.[tick]?.fires ?? n.raw.frames?.[tick - 1]?.fires ?? n.raw.frames?.[tick - 2]?.fires;
      if (fires?.some((f: Json) => Math.hypot(f.position[0] - v[0], f.position[1] - v[1]) * scale < FIRE_REACH)) return { by: n.from?.thrower ?? null, weapon: "fire" };
    }
    // a grenade flying into the player (a flash or smoke to the head does a little damage)
    for (const x of thrown) {
      const p = x.frames[tick] ?? x.frames[tick - 1];
      // an HE at the end of its flight is the explosion, not a hit by the grenade itself
      if (x.kind === "weapon_hegrenade" && tick >= x.endTick - rate / 2) continue;
      if (!p || x.thrower === id || Math.hypot(p[0] - v[0], p[1] - v[1]) * scale >= IMPACT_REACH || Math.abs(p[2] - v[2]) >= 96) continue;
      // a molotov bursting at the player's feet: the damage is its fire, which the replay lists a moment later
      if (/molotov|incgrenade/.test(x.kind) && tick >= x.endTick - rate / 2) return { by: x.thrower, weapon: "fire" };
      // a grenade hitting a player directly does only a few HP
      if (damage <= 10)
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
    const he = heAt(tick, v, byTeam, rate / 2);
    if (he) return he;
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
      // equipment after the buy: the frame after the player's last purchase in buy time (the 20 s after freeze time count too)
      let bought = start;
      for (const t of ts) {
        if (t <= start || t > start + BUY_TIME_S * rate) continue;
        const prev = frameAt(id, t - 1);
        if (prev && (p.frames[t].currentMoney ?? 0) < (prev.currentMoney ?? 0)) bought = t;
      }
      const live = frameAt(id, bought) ?? {};
      const first = p.frames[ts[0]] ?? {};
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
        money_at_start: first.currentMoney ?? null,
        money_after_buy: live.currentMoney,
        weapons: (live.weapons ?? []).filter((w: string) => !/knife|bayonet/.test(w)).map(short),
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
      // when and where it left the hand; the thrower stands on the ground, so their place is named like in "path"
      ...(from ? { thrown_s: at(from.startTick) } : {}),
      thrown_from: from ? place(aim?.position ?? from.start) : null,
      ...(aim && hulls ? { aimed_toward: toward(aim.position, aim.yaw) } : {}),
      ...(from?.bounced ? { bounced: true } : {}),
      // flashes and HEs go off where the fuse ends, often in the air; smokes, molotovs and decoys land first
      [type === "flashbang" || type === "HE grenade" ? "went_off_at" : "landed_at"]: spot(g.position),
      ...(blinded ? { blinded } : {}),
      ...(g.endTick > g.startTick && type !== "flashbang" && type !== "HE grenade" ? { lasted_s: r1((g.endTick - g.startTick) / rate) } : {}),
    });
  }

  // Damage that didn't kill (the killing blow is the kill event): one event per attacker and victim and second.
  // A group ends when someone else (or another weapon) hits the victim or a kill happens in between, so health_after and trade_attempt stay in order.
  const groups: (typeof hits)[] = [];
  const lastOf = new Map<string, (typeof hits)>();
  for (const x of hits) {
    if (only && x.victim !== only && x.by !== only) continue;
    const g = lastOf.get(x.victim);
    const killBetween = g && deaths.some((d) => d.startTick > g[g.length - 1].tick && d.startTick <= x.tick);
    if (g && g[0].by === x.by && g[0].weapon === x.weapon && x.tick - g[g.length - 1].tick <= rate && !killBetween) g.push(x);
    else {
      groups.push([x]);
      lastOf.set(x.victim, groups[groups.length - 1]);
    }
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
      // (hasC4 can turn on a few frames early, while the bomb still lies, so look at who holds it just after)
      const holding = Object.keys(players).filter((id) => [to + 1, to + 2, to + 3, to + 4].every((t) => !alive(id, t) || frameAt(id, t)?.hasC4) && frameAt(id, to + 1)?.hasC4);
      const took = holding.find((id) => id !== by) ?? holding[0];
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
  const spends: { tick: number; id: string; money: number | undefined; team: number; used?: boolean }[] = [];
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
      const spent = (before.currentMoney ?? 0) - (now.currentMoney ?? 0);
      const tick = ts[i];
      const buying = tick <= start + BUY_TIME_S * rate;
      // armor sold back
      if (buying && spent < 0 && now.health === before.health && before.hasHelmet && !now.hasHelmet) lost.push("helmet");
      if (buying && spent < 0 && now.health === before.health && (now.armor ?? 0) < (before.armor ?? 0) && !(before.hasHelmet && !now.hasHelmet && now.armor)) lost.push("kevlar");
      // money spent on nothing that stayed: a weapon bought and dropped at once (for a teammate)
      if (buying && spent > 0 && !gained.length && !lost.length) spends.push({ tick, id, money: now.currentMoney, team: now.teamNumber });
      if (!gained.length && !lost.length) continue;
      // the first moments after spawning: the inventory is still settling (last half's weapons going away)
      if (tick - ts[0] <= 4 && !gained.length && spent === 0) continue;
      // thrown grenades are grenade events already
      const notThrown = lost.filter((w) => !thrown.some((x) => x.thrower === id && sameGrenade(w, x.kind) && Math.abs(x.startTick - tick) <= rate));
      if (gained.length && spent > 0) changes.push({ tick, id, kind: "bought", items: gained, money: now.currentMoney });
      else if (gained.length) changes.push({ tick, id, kind: "picked up", items: gained, out: notThrown });
      if (notThrown.length && spent < 0 && buying) changes.push({ tick, id, kind: "sold back", items: notThrown, money: now.currentMoney });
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
          .filter((l) => !l.taken && l.w === w && l.tick <= c.tick && !(l.from === c.id && l.tick === c.tick) && (l.died || frameAt(l.from, l.tick)?.teamNumber === frameAt(c.id, c.tick)?.teamNumber))
          .sort((a, b) => dist(a.at, at0) - dist(b.at, at0))
          // a weapon is picked up where it lies (a thrown drop rolls a little), not across the map
          .filter((l) => dist(l.at, at0) <= PICKUP_REACH)[0];
        // a weapon a teammate bought and dropped for them in the same moment
        const giver = src ? undefined : spends.find((x) => !x.used && x.id !== c.id && x.team === frameAt(c.id, c.tick)?.teamNumber && x.tick <= c.tick && c.tick - x.tick <= 2 * rate);
        if (giver) {
          giver.used = true;
          events.push({ t: at(giver.tick), tick: giver.tick, event: "bought", by: name(giver.id), items: [short(w)], ...(giver.money !== undefined ? { money_after: giver.money } : {}), dropped_for: name(c.id), place: place(frameAt(giver.id, giver.tick)?.position) });
        }
        // what a player has a moment after spawning was kept from the last round, not picked up
        if (!src && !giver && c.tick - (ticksOf.get(c.id)?.[0] ?? 0) <= 2 * rate) continue;
        if (src) src.taken = c.id;
        events.push({ ...base, weapon: short(w), ...(src ? { from: name(src.from), ...(src.died ? { from_dead_player: true } : {}) } : giver ? { from: name(giver.id) } : {}), ...(c.out?.length ? { swapped_for: c.out.map(short) } : {}), place: place(at0) });
      }
    } else events.push({ ...base, items: c.items.map(short), ...(c.money !== undefined ? { money_after: c.money } : {}), place: place(at0) });
  }
  // a drop someone picked up (a weapon dropped for a teammate, or one the enemy took): who got it
  for (const l of loose) {
    if (l.died || !l.taken) continue;
    const drop = events.find((e) => e.event === "weapon dropped" && e.by === name(l.from) && e.tick <= l.tick && l.tick - e.tick <= rate && e.items.includes(short(l.w)));
    if (drop) (drop.picked_up_by ??= []).push({ weapon: short(l.w), by: name(l.taken) });
  }
  // In freeze time the replay sometimes mirrors a player's drop or pickup into an enemy's inventory for a moment: a pickup
  // from nobody, or a drop nobody takes, at the very tick an enemy drops or takes the same weapon, is that echo.
  const teamOf = new Map(Object.keys(players).map((id) => [name(id), frameAt(id, ts0)?.teamNumber]));
  const echo = (e: Json) => {
    if (e.tick >= start) return false;
    const enemy = (o: Json) => o !== e && o.tick === e.tick && teamOf.get(o.by) !== teamOf.get(e.by);
    if (e.event === "weapon picked up" && !e.from) return events.some((o) => enemy(o) && o.event === "weapon dropped" && o.items.includes(e.weapon));
    if (e.event === "weapon dropped" && !e.picked_up_by) return events.some((o) => enemy(o) && o.event === "weapon picked up" && e.items.includes(o.weapon));
    return false;
  };
  const echoes = events.filter(echo);
  for (const e of echoes) events.splice(events.indexOf(e), 1);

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
function projectiles(data: Json, frameAt: (id: string, tick: number) => Json | undefined, ids: string[], alive: (id: string, tick: number) => boolean): Thrown[] {
  return Object.values<Json>(data.grenadeProjectilePositions ?? {}).flatMap((g) => {
    const ticks = Object.keys(g.frames ?? {}).map(num).sort((a, b) => a - b);
    if (!ticks.length) return [];
    const start: Pos = g.frames[ticks[0]].position;
    let thrower: string | null = null;
    let best = Infinity;
    for (const id of ids) {
      const f = frameAt(id, ticks[0]);
      if (!f || f.teamNumber !== g.teamNumber || !alive(id, ticks[0])) continue;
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
