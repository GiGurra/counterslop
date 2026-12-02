// Cars on the client (internal/sim car.go, internal/game cars.go; the
// server's snapshot "cars"): each drawn on the remote players' clock (net.js
// createRemotes drawTick: between the snapshots around the tick drawn, a
// little in the past; past the newest run on by its velocity for at most
// EXTRAP_MS), so a car and the remote seated in it are drawn at one moment:
// seat() puts each seated remote at its car's seat as drawn (the car is its
// driver's frame of reference, docs/physics.md). The one we drive is drawn
// where we predict it. The types are web/assets/cars.json (the same objects
// the generated sim steps).
//   createCars({clock})  .ingest(list, now, tick) .clear() .list .drawnAt(now) .seat(players, now) .discs(skipId) .solids(time, now, own, aimOf)
// Each car's animation (wheel spin, track scroll, caster swivel, lean, fans,
// flames: models/car.js stepCarAnim) is advanced once a frame in solids().
import carsData from "../assets/cars.json" with { type: "json" };
import { shieldParts } from "./pickups.js";
import { padGlow, glowParts, padLight, padHitLight, sparkParts } from "./padfx.js";
import { chain, translate, scale, wrapPi } from "../engine/math.js";
import { carParts, newCarAnim, stepCarAnim, damageParts, damageLight, charred, unpackComp, FX_THROTTLE, FX_BOOST, FX_SLIP, FX_BRAKE, FX_PAD } from "../assets/models/car.js";
import { BTN } from "../engine/cmd.js";
import { nums, packNums } from "../engine/nums.js";
import { CarDiscs, CarSeatWorld, QRot } from "../engine/sim.gen.js";
import { CarQOf, CarSpeedOf } from "./shared.gen.js";

const NO_Q = [0, 0, 0, 0], NO_V = [0, 0, 0];
import { poseFrames, rayModel } from "../gen/boxmodel.js";
import { PLAYER } from "../assets/models/player.js";
import { EXTRAP_MS } from "../engine/net.js";

// The types with every all-number array (size, seat: [3]float64) a Float64Array,
// as the sim's own vectors (engine/nums.js packNums; docs/shared-logic.md).
export const CAR_TYPES = carsData.cars.map(packNums);
export const carSpec = (id) => CAR_TYPES.find((c) => c.id === id) || null;
// The car equipment (cars.json "equipment", internal/game carcombat.go) and the race shop ("shop", carshop.go).
export const CAR_ITEMS = carsData.equipment || [];
export const CAR_SHOP = carsData.shop || { upgrades: {} };
export const carItem = (id) => CAR_ITEMS.find((it) => it.id === id) || null;

// Our own car from a self-snapshot's "cb" (cars.go carExact) as sim.Car.
const ZERO3 = [0, 0, 0], ZERO4 = [0, 0, 0, 0];
export const simCar = (cb) => ({ pos: nums(cb.p), vel: nums(cb.v), yaw: cb.y, yawVel: cb.yv, pitch: cb.pt, roll: cb.rl, steer: cb.st, onGround: !!cb.g, contact: cb.wc | 0, comp: nums(cb.wz), hp: cb.hp | 0, wet: !!cb.wet,
  boost: cb.bo || 0, slip: cb.sl || 0, engine: cb.en | 0, tyres: cb.ty | 0,
  q: nums(cb.q || ZERO4), w: nums(cb.w || ZERO3), /* (every vector a Float64Array: engine/nums.js) */ hold: cb.ho || 0, flip: cb.fl || 0, pad: cb.pd || 0, padV: cb.pv || 0 });

// A car's parts with its damage on them: smoke, fire; a wreck charred and burning.
function withDamage(parts, d) {
  const smoke = damageParts(d);
  return d.hp <= 0 ? [...charred(parts), ...smoke] : smoke.length ? [...parts, ...smoke] : parts;
}

// The looks bits of our own car under our command (= server cars.go carFx).
export function carFxOf(car, f, b) {
  let fx = 0;
  if (f > 0) fx |= FX_THROTTLE;
  if (b & BTN.BOOST && car.boost > 0) fx |= FX_BOOST | FX_THROTTLE;
  if (car.slip > 0) fx |= FX_SLIP;
  if (f < 0 || b & BTN.JUMP) fx |= FX_BRAKE;
  if (car.pad > 0) fx |= FX_PAD;
  return fx;
}

// deps (sounds; all optional): engine(sp, kind) -> {update(sp), stop()} | null,
// spatial(pos) -> {pan, gain}, sfx {carBoostOn(sp), carPadOn(sp), carPit(sp)};
// clock(now) -> the server tick drawn at now (net.js remotes.drawTick: the
// remotes' interpolation clock; null: the newest snapshot's cars as they are).
export const ENGINE_RANGE = 45; // m: engines further away aren't heard (nor started)
// reduceFlash() -> cl_reduce_flash: a boost pad's flashes toned down (padfx.js).
export function createCars({ engine = null, spatial = null, sfx = {}, clock = null, tickHz = 100, reduceFlash = () => false } = {}) {
  let live = [], animAt = null, pitAt = -Infinity, drawnCars = [], fires = [], cache = { now: NaN, out: [] };
  const hist = new Map(); // car id -> [{tick, c}] oldest first (carAt)
  const engines = new Map(); // car id -> its engine's sound handle
  const boosting = new Map(); // car id -> boosting last frame (the boost's whump on the edge)
  const padding = new Map(); // car id -> a boost pad's push on last frame (its zap on the edge: carPadOn)
  const anims = new Map(); // car id -> its animation phases
  const padHits = new Map(); // car id -> {at: s (solids' clock), pos, yaw, on}: its last boost pad hit (padfx.js: flash, sparks)
  const animOf = (id) => { let a = anims.get(id); if (!a) anims.set(id, (a = newCarAnim())); return a; };
  const cars = {
    get list() { return live; },
    // The burning cars' and boosted cars' lights as last drawn (solids(): models/car.js damageLight, padfx.js; keyed: add each every frame).
    get fireLights() { return fires; },
    // The cars as solids() last drew them: [{id, k, d, pos, yaw, pitch, roll, speed}] (tests: seats).
    get drawn() { return drawnCars; },
    anim: (id) => anims.get(id) || null,
    padHit: (id) => padHits.get(id) || null, // its last boost pad hit (tests)
    get engines() { return engines.size; },
    // Every frame: start, rev and stop the engines (listener: where we hear from;
    // null: nowhere); own: as in solids (our car's speed and looks bits);
    // pit: our car is being repaired in a pit lane (the impact wrench, now and then).
    sound(listener, now, own = null, pit = false) {
      const seen = new Set();
      for (const c of cars.drawnAt(now)) {
        const spec = carSpec(c.k);
        if (!spec || !listener) continue;
        const mine = own && own.id === c.id, p = mine ? own.car.pos : c.p;
        const d = Math.hypot(p[0] - listener[0], p[1] - listener[1], p[2] - listener[2]);
        const fx = mine ? own.fx | 0 : c.fx | 0, fwd = mine ? own.fwd : c.f;
        const boost = (fx & FX_BOOST) !== 0, pad = (fx & FX_PAD) !== 0;
        if (boost && !boosting.get(c.id) && d < ENGINE_RANGE) sfx.carBoostOn?.(spatial ? spatial(p) : undefined);
        if (pad && !padding.get(c.id) && d < ENGINE_RANGE) sfx.carPadOn?.(mine ? undefined : spatial ? spatial(p) : undefined); // a boost pad's push starting
        boosting.set(c.id, boost); padding.set(c.id, pad);
        if (!engine || c.hp <= 0 || d > ENGINE_RANGE || (!c.d && !mine)) continue; // a wreck or an empty car: quiet
        seen.add(c.id);
        const sp = spatial ? spatial(p) : { pan: 0, gain: 1 }, rev = Math.min(1, Math.abs(fwd) / (spec.topSpeed || 20));
        const out = { pan: mine ? 0 : sp.pan, gain: (mine ? 0.5 : sp.gain) * (0.3 + 0.3 * rev + (boost ? 0.15 : 0)) * Math.min(1, (ENGINE_RANGE - d) / 8), rev, boost: boost ? 1 : 0, pad: pad ? 1 : 0 };
        const h = engines.get(c.id);
        if (h) h.update(out);
        else { const n = engine(out, spec.id); if (n) engines.set(c.id, n); }
      }
      for (const [id, h] of engines) if (!seen.has(id)) { h.stop(); engines.delete(id); }
      for (const id of boosting.keys()) if (!live.some((c) => c.id === id)) boosting.delete(id);
      for (const id of padding.keys()) if (!live.some((c) => c.id === id)) padding.delete(id);
      if (pit && now - pitAt > 700) { pitAt = now; sfx.carPit?.(); }
    },
    // A full snapshot's cars, at its server tick (undefined: no timeline, drawn
    // as they are). One older than the newest (reordered) only fills in history.
    ingest(list, now, tick) {
      cache.now = NaN;
      const newest = newestTick(hist);
      if (tick !== undefined && tick < newest - 10 * tickHz) hist.clear(); // a new server (= net.js restarted)
      else if (tick !== undefined && tick < newest) { for (const c of list || []) if (hist.has(c.id)) addSample(hist.get(c.id), c, tick); return; }
      live = list || [];
      const ids = new Set(live.map((c) => c.id));
      for (const id of hist.keys()) if (!ids.has(id)) hist.delete(id);
      for (const c of live) {
        if (tick === undefined) { hist.set(c.id, [{ tick: 0, c }]); continue; }
        if (!hist.has(c.id)) hist.set(c.id, []);
        addSample(hist.get(c.id), c, tick);
      }
    },
    // A fresh timeline (a replay's seek, its end, a lost connection: as net.js remotes.clear).
    clear() { hist.clear(); live = []; cache.now = NaN; },
    // Every car of the newest snapshot as drawn at now (ms) on the clock
    // (carAt; the same objects for the same now: one pose a frame).
    drawnAt(now) {
      if (cache.now === now) return cache.out;
      const t = clock ? clock(now) : null;
      const out = t === null || t === undefined ? live : live.map((c) => carAt(hist.get(c.id) || [{ tick: t, c }], t, tickHz));
      cache = { now, out };
      return out;
    },
    // Where car c (of the list) is drawn at now (ms).
    drawnPos(c, now) { return cars.drawnAt(now).find((x) => x.id === c.id)?.p ?? c.p; },
    // Seated remotes (players as drawn: {id, p, dead}; p replaced) at the seats
    // of their cars as drawn at now: a driver rides in its car's frame, not on
    // its own interpolation (the server puts it at CarSeatWorld every tick, so
    // the two agree at the snapshots; between and past them only this is exact).
    seat(players, now) {
      for (const c of cars.drawnAt(now)) {
        const spec = carSpec(c.k), r = c.d && !c.boarding && players.find((x) => x.id === c.d);
        if (spec && r && !r.dead) {
          r.p = CarSeatWorld(spec, { pos: c.p, yaw: c.y, pitch: c.pt || 0, roll: c.rl || 0, q: c.q || [0, 0, 0, 0] });
          r.seatIn = { spec, p: c.p, y: c.y, q: c.q || null, air: !(c.wc | 0) }; // the car as drawn (the spectators' chase camera follows it: observer.js)
          if (c.q && (c.q[0] || c.q[1] || c.q[2] || c.q[3])) r.q = c.q; // a stunt car: the body turns with it (the hit pose's PoseState.Q)
        }
      }
      return players;
    },
    // The other cars' discs (all but skipId) as the newest snapshot has them:
    // what our predicted car bumps into (= server carDiscs; null: none).
    discs(skipId = 0) {
      let out = null;
      for (const c of live) { const sp = carSpec(c.k); if (sp && c.id !== skipId) out = CarDiscs(sp, { pos: c.p, yaw: c.y, vel: c.v || NO_V }, out); }
      return out;
    },
    // The other cars' discs (all but skipId) as drawn at server tick vt
    // (carAt): what one of our commands bumps into, the cars where we see
    // them (= server cars.go carDiscsAt, History.CarsAt at the command's vt;
    // the newest snapshot's would be a lag old, and every contact
    // mispredicted). null: none.
    discsAt(vt, skipId = 0) {
      let out = null;
      for (const c of live) {
        const sp = carSpec(c.k);
        if (!sp || c.id === skipId) continue;
        const d = carAt(hist.get(c.id) || [{ tick: vt, c }], vt, tickHz);
        out = CarDiscs(sp, { pos: d.p, yaw: d.y, vel: d.v || NO_V }, out); // its velocity lerped as the server's History.CarsAt (contact on relative velocity)
      }
      return out;
    },
    // own: {id, car: sim.Car, fwd, fx} the car we drive, drawn there instead (predicted);
    // aimOf(driverId): that driver's view yaw (a tank's turret follows it) or null.
    solids(time, now, own = null, aimOf = () => null) {
      const dt = animAt == null ? 0 : (now - animAt) / 1000;
      animAt = now;
      for (const id of anims.keys()) if (!live.some((c) => c.id === id)) anims.delete(id);
      drawnCars = []; fires = [];
      const tk = clock ? clock(now) : null, st = tk == null ? now / 1000 : tk / tickHz; // the flames' flicker: the server's clock
      const fire = (d) => { const l = damageLight(d, st); if (l) fires.push(l); };
      const reduce = !!reduceFlash(), wall = now / 1000;
      // A boost pad's push (padfx.js): the car glows and carries a light; on the push's
      // first frame (fx FX_PAD on) a flash over the pad and a burst of sparks.
      const padded = (id, fx, pos, yaw, parts, q = null) => { // q: the car's orientation (its frame: the light and the sparks off its up)
        const a = anims.get(id), on = (fx & FX_PAD) !== 0, h = padHits.get(id);
        if (on && !h?.on) padHits.set(id, { at: wall, pos: [...pos], yaw, q, on: true });
        else if (h) h.on = on;
        const hit = padHits.get(id), age = hit ? wall - hit.at : Infinity;
        const level = on && a ? a.pad : 0; // the glow and its light: while the push is on (the fx bit), eased in
        const lit = padLight({ id, pos, pad: level, t: st, reduce, q });
        if (lit) fires.push(lit);
        if (hit) { const hl = padHitLight({ id, pos: hit.pos, age, reduce, q: hit.q }); if (hl) fires.push(hl); }
        const glowed = glowParts(parts, padGlow(level, st));
        return hit && age < 1 ? [...glowed, ...sparkParts({ id, pos: hit.pos, yaw: hit.yaw, age, q: hit.q }, chain, translate, scale)] : glowed;
      };
      for (const id of padHits.keys()) if (!live.some((c) => c.id === id)) padHits.delete(id);
      return cars.drawnAt(now).flatMap((c) => {
        const spec = carSpec(c.k);
        if (!spec) return [];
        const a = animOf(c.id), aim = c.d ? aimOf(c.d) : null;
        if (own && own.id === c.id) {
          const o = own.car, q = CarQOf(o.q || NO_Q, o.yaw || 0, o.pitch || 0, o.roll || 0); // its frame (tk_3102fae6)
          fire({ spec, pos: o.pos, yaw: o.yaw, hp: o.hp, maxHP: c.mhp, id: c.id, q });
          drawnCars.push({ id: c.id, k: c.k, d: c.d, pos: o.pos, yaw: o.yaw, pitch: o.pitch, roll: o.roll, q: o.q || NO_Q, speed: Math.hypot(o.vel[0], o.vel[2]) });
          stepCarAnim(a, { spec, fwd: own.fwd, yawVel: o.yawVel, steer: o.steer, vel: o.vel, yaw: o.yaw, fx: own.fx | 0 }, dt);
          return withShield(c, o.pos, spec, time, padded(c.id, own.fx | 0, o.pos, o.yaw, withDamage(carParts({ spec, pos: o.pos, yaw: o.yaw, pitch: o.pitch, roll: o.roll, steer: o.steer, fwd: own.fwd, comp: o.comp, contact: o.contact, time, id: c.id, anim: a, aim }),
            { spec, pos: o.pos, yaw: o.yaw, vel: o.vel, hp: o.hp, maxHP: c.mhp, time, id: c.id }), q), q);
        }
        const q = CarQOf(c.q || NO_Q, c.y || 0, c.pt || 0, c.rl || 0); // its frame as drawn (tk_3102fae6)
        fire({ spec, pos: c.p, yaw: c.y, hp: c.hp, maxHP: c.mhp, id: c.id, q });
        drawnCars.push({ id: c.id, k: c.k, d: c.boarding ? 0 : c.d, pos: c.p, yaw: c.y, pitch: c.pt || 0, roll: c.rl || 0, q: c.q || NO_Q, speed: Math.hypot(c.v[0], c.v[2]) });
        stepCarAnim(a, { spec, fwd: c.f, yawVel: c.yv || 0, steer: c.st, vel: c.v, yaw: c.y, fx: c.fx | 0 }, dt);
        return withShield(c, c.p, spec, time, padded(c.id, c.fx | 0, c.p, c.y, withDamage(carParts({ spec, pos: c.p, yaw: c.y, pitch: c.pt, roll: c.rl, steer: c.st, fwd: c.f, comp: c.wz, contact: c.wc, time, id: c.id, anim: a, aim }),
          { spec, pos: c.p, yaw: c.y, vel: c.v, hp: c.hp, maxHP: c.mhp, time, id: c.id }), q), q);
      });
    },
  };
  return cars;
}

// A car's history: as far back as the remotes' (net.js HIST_TICKS); a
// reordered snapshot slots in by its tick.
const HIST_TICKS = 150;
const newestTick = (hist) => { let n = -Infinity; for (const s of hist.values()) if (s.length) n = Math.max(n, s[s.length - 1].tick); return n; };
function addSample(s, c, tick) {
  let at = s.length;
  while (at > 0 && s[at - 1].tick > tick) at--;
  if (at > 0 && s[at - 1].tick === tick) s[at - 1] = { tick, c };
  else s.splice(at, 0, { tick, c });
  while (s.length > 1 && s[s.length - 1].tick - s[0].tick > HIST_TICKS) s.shift();
}

// Two snapshots of a car farther apart than this many metres per tick (100
// m/s: no car gets near, boost and pads included) are a teleport (put home,
// car_set, a respawn): the later pose, no sliding across the map.
export const CAR_TELEPORT_SPEED = 1;
const lerpA = (a = 0, b = 0, k) => a + wrapPi(b - a) * k;
const lerpN = (a = 0, b = 0, k) => a + (b - a) * k;

// A car's samples s ([{tick, c}] oldest first, c a snapshot car) at server
// tick t (fractional): the newer snapshot's fields with the pose (p, v, y,
// pt, rl, st, f, yv, wz) between the two around t, clamped to the oldest;
// past the newest, run on by its velocity for at most EXTRAP_MS (as net.js
// does a late remote), then held. boarding: its driver changed between the
// two (getting in or out: not in the seat all the way between). Pure.
export function carAt(s, t, tickHz = 100) {
  const last = s[s.length - 1];
  if (t >= last.tick) {
    const c = last.c, dt = Math.min(t - last.tick, EXTRAP_MS * tickHz / 1000) / tickHz;
    return dt > 0 && c.v ? { ...c, p: [c.p[0] + c.v[0] * dt, c.p[1] + c.v[1] * dt, c.p[2] + c.v[2] * dt] } : c;
  }
  let i = 0;
  while (i < s.length - 2 && s[i + 1].tick <= t) i++;
  const a = s[i], b = s[i + 1];
  if (!b || t <= a.tick) return a.c;
  const n = b.tick - a.tick, k = (t - a.tick) / n, ca = a.c, cb = b.c;
  const d = [cb.p[0] - ca.p[0], cb.p[1] - ca.p[1], cb.p[2] - ca.p[2]], g = CAR_TELEPORT_SPEED * n;
  if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] > g * g) return cb;
  const ka = unpackComp(ca.wz), kb = unpackComp(cb.wz);
  return { ...cb,
    p: ca.p.map((v, j) => v + d[j] * k), v: (cb.v || [0, 0, 0]).map((v, j) => lerpN(ca.v?.[j], v, k)),
    y: lerpA(ca.y, cb.y, k), pt: lerpA(ca.pt, cb.pt, k), rl: lerpA(ca.rl, cb.rl, k),
    st: lerpN(ca.st, cb.st, k), f: lerpN(ca.f, cb.f, k), yv: lerpN(ca.yv, cb.yv, k), wz: kb.map((v, j) => lerpN(ka[j], v, k)),
    ...((ca.d || 0) !== (cb.d || 0) ? { boarding: true } : {}) };
}


// withShield: a car's parts, and its Code Freeze's rings when it has one (pickups.js).
function withShield(c, pos, spec, time, parts, q = null) {
  return c.sh ? parts.concat(shieldParts(pos, spec.wheelbase || 2, time, q)) : parts;
}

// What the HUD shows about cars (ui/hud.js CarHud): driving: the type, the
// speed (km/h) and the car's HP; on foot near a free car: the E hint. Pure.
// me: our body (car, carState, carType, dead); cars: the snapshot's list;
// leaveRefused: an E (+use, the touch OUT) press in command bits b after prevB that the
// server refuses (seated, a race on: me.cl, race.go carLocked): main.js says so instead
// of nothing happening. The press as CarLeaves takes it.
export const leaveRefused = (me, b, prevB) => !!(me && me.car && !me.dead && me.cl && (b & ~prevB & BTN.USE));

// pitLanes: the map's (a car in one is repaired: pit).
export function carHud(me, cars, reach, pitLanes = []) {
  if (!me || me.dead) return null;
  if (me.car && me.carState) {
    const sp = carSpec(me.carType), c = me.carState, g = me.carGear || {};
    const item = (id, n) => (id ? { id, name: carItem(id)?.name || id, n: n | 0, kind: carItem(id)?.kind || "" } : null);
    return { role: "driver", name: sp?.name || me.carType, kmh: Math.round(CarSpeedOf(c) * 3.6), hp: c.hp, maxHP: g.mhp || sp?.hp || c.hp,
      front: item(g.fi, g.fn), rear: item(g.ri, g.rn), boost: Math.round(c.boost * 10) / 10, slip: c.slip > 0, ...(c.pad > 0 ? { pad: true } : {}), // a boost pad's push on (sim Car.Pad): the speedo flashes
      ...((pitLanes || []).some((z) => c.pos.every((v, i) => v >= z.min[i] && v <= z.max[i])) ? { pit: true } : {}),
      ...((cars || []).some((x) => x.id === me.car && x.sh) ? { shield: true } : {}), // a Code Freeze (pickups.go)
      ...(me.cl ? { locked: true } : {}) }; // a race is on: getting out is refused (race.go carLocked; OUT greys)
  }
  for (const c of cars || []) {
    if (!c.d && Math.hypot(c.p[0] - me.pos[0], c.p[2] - me.pos[2]) < reach && Math.abs(c.p[1] - me.pos[1]) < 2.5) return { role: "near", name: carSpec(c.k)?.name || c.k };
  }
  return null;
}

// The car we drive in sim/cases terms (= server cars.go carCaseState; {} on foot).
export function carFields(me) {
  const r4 = (v) => Math.round(v * 1e4) / 1e4;
  const c = me.car && me.carState;
  if (!c) return {};
  return { car: me.car, carPos: Array.from(c.pos, r4), carVel: Array.from(c.vel, r4), carYaw: r4(c.yaw), carGround: c.onGround, carWet: c.wet, carHP: c.hp, carBoost: r4(c.boost || 0), ...(c.pad > 0 ? { carPad: r4(c.pad) } : {}) };
}

// How far each seated driver among players (as drawn: {id, p}) is from its
// car's seat as drawn (cars.drawn): [{id, car, gap (m), speed (m/s)}]. 0 when
// the two are drawn on one clock in one frame (the car is its driver's frame).
export function seatGaps(drawn, players) {
  const out = [];
  for (const c of drawn || []) {
    const spec = carSpec(c.k), r = c.d && players.find((x) => x.id === c.d);
    if (!spec || !r) continue;
    const s = CarSeatWorld(spec, { q: [0, 0, 0, 0], ...c });
    out.push({ id: r.id, car: c.id, gap: Math.hypot(r.p[0] - s[0], r.p[1] - s[1], r.p[2] - s[2]), speed: c.speed });
  }
  return out;
}

// Tests (testapi seatGapStart): acc {n, max, sum, maxSpeed} over the seated
// drivers drawn this frame in cars going at least minSpeed (m/s; our own
// car's driver is us: not in players).
export function seatGapProbe(acc, drawn, players, minSpeed = 5) {
  for (const g of seatGaps(drawn, players)) {
    if (g.speed < minSpeed) continue;
    acc.n++; acc.sum += g.gap; acc.max = Math.max(acc.max, g.gap); acc.maxSpeed = Math.max(acc.maxSpeed, g.speed);
  }
}

// Tests (main.js seatPoseProbe): how a seated body sits in its stunt car (st: the
// pose as drawn, q: the car's orientation): off, the degrees between the drawn
// body's up and the car's up; hit, the region a ray straight down the car's up
// onto the seat meets first in the hit pose (Go RayModel: the head, as drawn);
// face, the degrees between the drawn face (the pose's forward) and the car's
// forward; aim, the world aim's off the car's forward; faceAim, the face's off
// the aim's heading in the car's floor. Pure.
export function seatPose(st, q) {
  const up = QRot(q, [0, 1, 0]), b = poseFrames(PLAYER, st).base, bu = [b[4], b[5], b[6]];
  const c = (bu[0] * up[0] + bu[1] * up[1] + bu[2] * up[2]) / Math.hypot(...bu);
  const h = rayModel(PLAYER, st, st.p.map((v, i) => v + up[i] * 4), up.map((v) => -v));
  const deg = (a, b) => Math.round(Math.acos(Math.max(-1, Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b)))) * 1800 / Math.PI) / 10;
  const fw = QRot(q, [0, 0, -1]), face = [-b[8], -b[9], -b[10]]; // the car's forward, the drawn face's (the pose's -z)
  const aim = [-Math.sin(st.yaw) * Math.cos(st.pitch), Math.sin(st.pitch), -Math.cos(st.yaw) * Math.cos(st.pitch)]; // the world aim
  return { off: Math.round(Math.acos(Math.max(-1, Math.min(1, c))) * 180 / Math.PI * 10) / 10, hit: h?.region ?? null, carUp: up.map((v) => Math.round(v * 1e3) / 1e3), face: deg(face, fw), aim: deg(aim, fw), faceAim: deg(face, [aim[0] - up[0] * (aim[0] * up[0] + aim[1] * up[1] + aim[2] * up[2]), aim[1] - up[1] * (aim[0] * up[0] + aim[1] * up[1] + aim[2] * up[2]), aim[2] - up[2] * (aim[0] * up[0] + aim[1] * up[1] + aim[2] * up[2])]) };
}
