// The segfault: a body that fell out of the map (a pit: the void, molten
// merge conflicts) goes up in a blast where it fell, and the car it drove
// with it. Presentation only; what died is the server's (Player.Burst "db":
// no corpse from that tick on, so a lost event can't leave a body hanging in
// the void). The blast plays once per death, seen in state (fromState: a
// late joiner sees no old blasts), or from a "segfault" event where nothing
// died (a parkour fall: back on the gate at once; a body or a car out of the
// world, sent home).
//
//   segfaultParts(p, t, debris, reduce)   render parts of a blast at p, age t (s)
//   createSegfault({sfx, spatial, light, reduceFlash, bodyParts})
//     .noteCars(list)   the snapshot's cars: who drove what, for the car's blast
//     .fromState(dead, now)  dead bodies [{id, p, dk, db, age}] of this frame
//     .event(m)  .update(dt)  .solids()  .count
import { chain, translate, scale, rotX, rotY } from "../engine/math.js";
import { PALETTE as P } from "../assets/palette.js";
import { wreckParts } from "./cargear.js";
import { hashRef } from "../gen/glsl/noise.js";

export const SEG_TIME = 1.8; // seconds a blast shows
export const FRESH_S = 1.0; // a death older than this when first seen: no blast (a late joiner)
const CAR_GONE_MS = 600; // the car its driver drove this long before the death went up with them
export const SEG_LIGHT = { color: [1, 0.6, 0.3], intensity: 70, range: 12, life: 0.9 };

const hash = (i) => hashRef(i, 17) / 16777216; // 0..1 per index (the shaders' PCG hash: gen/glsl/noise.js)

// The parts of a blast at p (the feet), age t: a white-hot core, a shockwave
// ring, glitch pixels, and debris: the body's own parts (render parts at rest,
// upright at p) flung out from the middle, tumbling, falling, shrinking away;
// a column of light shooting up from it (a fall into the void is seen from above).
// reduce (cl_reduce_flash): a smaller, dimmer core and ring.
export function segfaultParts(p, t, debris = [], reduce = false) {
  const out = [];
  if (t < 0 || t > SEG_TIME) return out;
  const c = [p[0], p[1] + 0.9, p[2]], hot = reduce ? 0.45 : 1;
  if (t < 0.35) { // the core: swells, white then orange
    const s = (1 + 7 * Math.sqrt(t / 0.35)) * (reduce ? 0.6 : 1);
    out.push({ m: chain(translate(...c), rotY(t * 4), scale(s, s * 0.85, s)), color: t < 0.15 ? P.sunCore : P.sunGlow, emit: hot, kind: "core" });
  }
  if (t < 0.6) { // a column of light shooting up: seen from the decks above a fall into the void
    const k = 1 - t / 0.6, h = 6 + 60 * Math.sqrt(t / 0.6), w = (0.5 + 0.9 * k) * (reduce ? 0.6 : 1);
    out.push({ m: chain(translate(c[0], c[1] + h / 2, c[2]), rotY(t * 3), scale(w, h, w)), color: P.neonCyan, emit: 0.9 * hot * k + 0.1, kind: "column" });
  }
  if (t < 0.55) { // the shockwave: a flat ring of slabs running out
    const R = 1 + 40 * t, th = 0.5 * (1 - t / 0.55);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      out.push({ m: chain(translate(c[0] + Math.sin(a) * R, c[1], c[2] + Math.cos(a) * R), rotY(a), scale(R * 0.55, th, 0.5)), color: P.sunGlow, emit: 0.7 * hot, kind: "ring" });
    }
  }
  if (t < 0.7) { // glitch pixels: cyan and magenta cubes blinking round the blast
    for (let i = 0; i < 10; i++) {
      if (Math.floor(t * 30 + i) % 3 === 0) continue;
      const a = hash(i) * Math.PI * 2, r = 1.5 + 5 * hash(i + 9) + t * 9, s = 0.35 + 0.4 * hash(i + 3);
      out.push({ m: chain(translate(c[0] + Math.sin(a) * r, c[1] + (hash(i + 5) - 0.3) * 5, c[2] + Math.cos(a) * r), scale(s, s, s)), color: i % 2 ? P.neonCyan : P.neonMagenta, emit: 0.9 * hot, kind: "glitch" });
    }
  }
  const k = Math.max(0, 1 - Math.max(0, t - SEG_TIME * 0.55) / (SEG_TIME * 0.45)); // the debris shrinks away at the end
  debris.forEach((pt, i) => {
    const m = pt.m, at = [m[12], m[13], m[14]];
    let d = [at[0] - c[0], at[1] - c[1] + 0.6, at[2] - c[2]];
    const len = Math.hypot(...d) || 1, sp = 5 + 4 * hash(i + 1);
    d = d.map((v, j) => (v / len + (hash(i * 3 + j) - 0.5) * 0.6) * sp);
    const off = [at[0] + d[0] * t, at[1] + d[1] * t - 4.9 * t * t, at[2] + d[2] * t];
    out.push({ ...pt, m: chain(translate(...off), rotY(t * (4 + 6 * hash(i + 7))), rotX(t * (3 + 8 * hash(i + 11))), scale(k, k, k), translate(-at[0], -at[1], -at[2]), m),
      emit: Math.max(pt.emit || 0, 0.8 * hot * Math.max(0, 1 - t / 0.5)), kind: "debris" });
  });
  return out;
}

export function createSegfault({ sfx = {}, spatial = () => undefined, light = () => {}, reduceFlash = () => false, bodyParts = () => [] } = {}) {
  const fx = []; // {p, t, debris, car: [x, y, z] | null}
  const seen = new Map(); // player id -> the death tick its blast played for
  const drove = new Map(); // driver id -> {p, at}: their car as last sent
  const spawn = (p, debris, car) => {
    fx.push({ p: [...p], t: 0, debris, car: car ? [...car] : null });
    const sp = spatial(p);
    sfx.segfault?.(sp);
    const reduce = !!reduceFlash();
    light({ ...SEG_LIGHT, intensity: SEG_LIGHT.intensity * (reduce ? 0.35 : 1), pos: [p[0], p[1] + 1.2, p[2]], shadow: true });
  };
  return {
    get count() { return fx.length; },
    get list() { return fx.map((f) => ({ p: f.p, t: f.t, car: !!f.car })); },
    noteCars(list, now) { for (const c of list || []) if (c.d) drove.set(c.d, { p: c.p, at: now }); },
    // This frame's dead bodies ({id, p, dk, db, age (s since death)}): a blast for each
    // new burst death, once.
    fromState(dead, now) {
      for (const r of dead) {
        if (!r.db || !r.dk || seen.get(r.id) === r.dk) continue;
        seen.set(r.id, r.dk);
        if (!(r.age <= FRESH_S)) continue;
        const c = drove.get(r.id), car = c && now - c.at < CAR_GONE_MS ? c.p : null;
        spawn(r.p, bodyParts(r), car);
      }
    },
    // A "segfault" event (nothing died: a parkour fall, out of the world): {p, id?, car?}.
    event(m) {
      if (!m?.p) return;
      spawn(m.p, m.id ? bodyParts({ id: m.id, p: m.p }) : [], m.car ? m.p : null);
    },
    update(dt) {
      for (let i = fx.length - 1; i >= 0; i--) if ((fx[i].t += dt) > SEG_TIME) fx.splice(i, 1);
    },
    solids() {
      const out = [], reduce = !!reduceFlash();
      for (const f of fx) {
        out.push(...segfaultParts(f.p, f.t, f.debris, reduce));
        if (f.car && f.t < 1.6) out.push(...wreckParts(f.car, f.t));
      }
      return out;
    },
    clear() { fx.length = 0; seen.clear(); drove.clear(); },
  };
}
