// Dynamic point lights (muzzle flashes first; explosions, flashbangs, torches later):
// pure, no GL (gl.js uploads what this builds). Game-agnostic: a light is
// {pos, color, intensity, range (< MASK/2 cells), life (seconds, Infinity = until
// removed), curve (a CURVES name or a function (age, life) -> 0..1; default "flash")}.
// Optional: own (the local player's: ranks first), shadow, dir (a forward spread), and
// - key: a moving, lasting light (a rocket's flame, an orb, a beam): adding a key that
//   holds a slot updates it in place (pos, colour, strength, range...) and keeps its slot
//   and shadow; it stays lit only while it is added again every frame (one not added
//   since the last live() goes out in the next). Default curve steady.
// - seg: [dx, dy, dz], a line light from pos to pos + seg (a beam): each point is lit
//   from its closest point on the segment (a representative point light); no cube
//   shadow (its occlusion: the flood mask, the tracer's shadow rays, or open: true).
// - open: may be drawn with neither a mask nor a shadow (short range, in open air: a
//   beam's glow, a flight light past the shadow budget).
//
// - CURVES.flash: a fast attack from half to full, then an exponential decay windowed to
//   exactly zero at the end, with zero slope there (no hard cut).
// - createLightPool(): a fixed number of slots (the shader's uniform arrays); a new
//   light takes a free slot, else evicts the one that matters least right now.
// - createLightFlood() / lightMask(): which grid cells a light may reach, flooded from
//   its cell through open faces like a map light (engine/lights.js floodLight), so a
//   light in one room never lights the next one through the wall. The flood is cached
//   by start cell: a spraying player floods once per cell, not per shot.

import { floodLight, addWalls, wallScratch, cellOf, cellIndex } from "./lights.js";
import { MAX_DYN_LIGHTS, MASK } from "../gen/glsl/lights.js";

export { MAX_DYN_LIGHTS, MASK };
export const ATTACK = 0.008; // seconds from half to full brightness
const DECAY = 2.5; // e-folds over the decay part (before the end window)

// Brightness 0..1 at age t (seconds) of a flash lasting life seconds.
export function envelope(t, life) {
  if (!(t >= 0) || t >= life) return 0;
  const atk = Math.min(ATTACK, life * 0.25);
  if (t < atk) { const u = t / atk; return 0.5 + 0.5 * u * u * (3 - 2 * u); }
  const u = (t - atk) / (life - atk), w = 1 - u * u;
  return Math.exp(-DECAY * u) * w * w;
}

// Brightness curves over a light's life: (age, life) -> 0..1, 0 outside [0, life).
export const CURVES = {
  flash: envelope,
  steady: (t, life) => (t >= 0 && t < life ? 1 : 0),
};
export const curveOf = (l) => (typeof l.curve === "function" ? l.curve : CURVES[l.curve || (l.key != null ? "steady" : "flash")] || envelope);

// The point of light l (a point, or its segment's closest point) nearest p.
export function nearestPoint(l, p) {
  const s = l.seg;
  if (!s) return l.pos;
  const ss = s[0] * s[0] + s[1] * s[1] + s[2] * s[2];
  const t = ss > 0 ? Math.min(1, Math.max(0, ((p[0] - l.pos[0]) * s[0] + (p[1] - l.pos[1]) * s[1] + (p[2] - l.pos[2]) * s[2]) / ss)) : 0;
  return [l.pos[0] + s[0] * t, l.pos[1] + s[1] * t, l.pos[2] + s[2] * t];
}
const distTo = (l, p) => { const q = nearestPoint(l, p); return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]); };

// Seeded flicker 0..1 at time t (seconds, a clock every client shares: the server's),
// for a burning light: smooth value noise at two rates (fast crackle over a slow
// breath). Same seed and t, same value on every client.
export function flicker(seed, t, rate = 14) {
  const h = (i) => { let x = Math.imul((i | 0) ^ Math.imul(seed | 0, 0x9e3779b1), 0x85ebca6b); x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35); x ^= x >>> 16; return (x >>> 0) / 4294967296; };
  const vn = (u, o) => { const i = Math.floor(u), f = u - i, w = f * f * (3 - 2 * f); return h(i * 2 + o) * (1 - w) + h(i * 2 + 2 + o) * w; };
  return 0.65 * vn(t * rate, 0) + 0.35 * vn(t * rate * 0.27, 1);
}

// An area fire's lights: its burning points (a pool's flames) as up to n point lights,
// so a wide fire lights its whole extent: the points cut into n sectors round their
// centroid (by angle: the same split on every client), each lit at its sector's centroid
// lifted by up, range its sector's spread + base. -> [{pos, range, w: the share of points}].
export function areaLights(points, n = 3, { up = 0.6, base = 3.5, maxRange = 9.5 } = {}) {
  if (!points?.length) return [];
  const c = [0, 0, 0];
  for (const q of points) for (let a = 0; a < 3; a++) c[a] += q[a] / points.length;
  let spread = 0;
  for (const q of points) spread = Math.max(spread, Math.hypot(q[0] - c[0], q[2] - c[2]));
  const k = spread < 1.5 || points.length < 3 ? 1 : Math.min(n, points.length);
  const groups = Array.from({ length: k }, () => []);
  for (const q of points) {
    const a = Math.atan2(q[2] - c[2], q[0] - c[0]) + Math.PI; // 0..2pi
    groups[Math.min(k - 1, Math.floor(a / (2 * Math.PI) * k))].push(q);
  }
  const out = [];
  for (const g of groups) {
    if (!g.length) continue;
    const m = [0, 0, 0];
    for (const q of g) for (let a = 0; a < 3; a++) m[a] += q[a] / g.length;
    let r = 0;
    for (const q of g) r = Math.max(r, Math.hypot(q[0] - m[0], q[2] - m[2]));
    out.push({ pos: [m[0], m[1] + up, m[2]], range: Math.min(maxRange, base + r), w: g.length / points.length });
  }
  return out;
}

// A pool of n light slots. add() returns the slot taken (-1: dropped); live(now) the
// slots still lit with their strength (intensity x curve) this instant. What matters
// least goes first: strength x apparent size from the eye (x4 for own lights).
export function createLightPool(n = MAX_DYN_LIGHTS) {
  const slots = Array.from({ length: n }, () => null);
  let seq = 0, gen = 0; // gen: the frame live() lights next (a moving light added since the last live() is seen in it)
  // How much slot s matters at now: its strength, times its apparent size from eye.
  const weight = (f, now, eye) => {
    const k = f.intensity * (f.t0 === now ? 1 : f.curveFn(now - f.t0, f.life)) * (f.own ? 4 : 1); // a new light at its peak
    if (!eye) return k;
    return k * Math.min(4, f.range / Math.max(distTo(f, eye), 0.5));
  };
  function add(f, now, eye) {
    if (f.key != null) { // a moving light already lit: update it in place
      const i = slots.findIndex((s) => s && s.key === f.key);
      if (i >= 0) { Object.assign(slots[i], f, { seen: gen }); return i; }
    }
    const e = { life: f.key != null ? Infinity : undefined, ...f, t0: now, seen: gen, seq: seq++, curveFn: curveOf(f) };
    let pick = slots.findIndex((s) => !s || now - s.t0 >= s.life);
    if (pick < 0) {
      let best = Infinity;
      slots.forEach((s, i) => {
        const w = weight(s, now, eye);
        if (w < best || (w === best && pick >= 0 && s.seq < slots[pick].seq)) { best = w; pick = i; }
      });
      if (weight(e, now, eye) < best) return -1; // weaker than everything lit: drop it
    }
    slots[pick] = e;
    return pick;
  }
  function live(now) {
    const out = [];
    slots.forEach((s, i) => {
      if (!s) return;
      if (s.key != null && s.seen !== gen) { slots[i] = null; return; } // not added again since the last frame: gone
      const k = s.curveFn(now - s.t0, s.life);
      if (k <= 0) { if (now - s.t0 >= s.life) slots[i] = null; return; }
      out.push({ slot: i, light: s, strength: s.intensity * k });
    });
    gen++;
    return out;
  }
  // The slot a moving light (key) holds, -1 none.
  const slotOf = (key) => slots.findIndex((s) => s && s.key === key);
  return { add, live, slotOf, slots, clear: () => slots.fill(null) };
}

// The cells a light at pos with range reaches (open cells + the walls around them),
// as grid cell indices; cached per start cell and range. g is engine/lights.js buildGrid.
export function createLightFlood(g, cacheSize = 64) {
  const scratch = new Int32Array(g.n).fill(-1), walls = wallScratch(g.n, scratch);
  const cache = new Map();
  let stamp = 0, floods = 0, hits = 0, ms = 0;
  function cells(pos, range) {
    const c = cellOf(g, pos);
    const key = cellIndex(g, c[0], c[1], c[2]) * 64 + Math.round(range * 2);
    let v = cache.get(key);
    if (v) { cache.delete(key); cache.set(key, v); hits++; return v; }
    const t0 = performance.now();
    const centre = c.map((k, a) => g.origin[a] + (k + 0.5) * g.cell);
    // Flood from the cell centre (the cached result serves every shot from this cell),
    // with half a cell diagonal more range to cover the cell.
    const s = stamp++;
    v = Int32Array.from(addWalls(g, floodLight(g, { kind: "point", pos: centre, range: range + g.cell * 0.87 }, scratch, s), walls, s));
    ms += performance.now() - t0; floods++;
    cache.set(key, v);
    if (cache.size > cacheSize) cache.delete(cache.keys().next().value);
    return v;
  }
  return { cells, stats: () => ({ floods, hits, ms }) };
}

// The MASK^3 mask around pos's cell: 255 where the light may reach, laid out as MASK
// layers (y) of MASK x MASK (x, z), the 2D-array texture's layout. Returns the cell
// offset of the mask's corner (grid cells) and fills out.
export function lightMask(g, pos, cells, out = new Uint8Array(MASK ** 3)) {
  const c = cellOf(g, pos), h = MASK >> 1;
  const off = [c[0] - h, c[1] - h, c[2] - h];
  out.fill(0);
  const { nx, nz } = g, layer = nx * nz;
  for (let k = 0; k < cells.length; k++) {
    const i = cells[k];
    const x = (i % nx) - off[0], z = (((i / nx) | 0) % nz) - off[2], y = ((i / layer) | 0) - off[1];
    if (x < 0 || y < 0 || z < 0 || x >= MASK || y >= MASK || z >= MASK) continue;
    out[x + MASK * (z + MASK * y)] = 255;
  }
  return { off, data: out };
}

// Masks (lightMask) cached per start cell and range, with a per-frame budget of new
// floods: get() returns {key, off, data}, or null on a miss once frame() has handed
// out floodsPerFrame floods (force: the local player's own shots always flood). So a
// frame's cost is bounded however many shooters there are: at most floodsPerFrame
// floods + mask builds, the rest are cache hits (a shot from a cell some shot came
// from lately) or skipped. A miss never borrows a neighbour cell's mask: the
// neighbour may be on the other side of a wall.
export const FLOODS_PER_FRAME = 1;
export function createMaskCache(g, { size = 24, floodsPerFrame = FLOODS_PER_FRAME } = {}) {
  const flood = createLightFlood(g, 4), cache = new Map();
  let left = floodsPerFrame, hits = 0, built = 0, skipped = 0, frameMs = 0, frameMsMax = 0;
  const keyOf = (pos, range) => { const c = cellOf(g, pos); return cellIndex(g, c[0], c[1], c[2]) * 64 + Math.round(range * 2); };
  function get(pos, range, force = false) {
    const key = keyOf(pos, range);
    let m = cache.get(key);
    if (m) { cache.delete(key); cache.set(key, m); hits++; return m; }
    if (left <= 0 && !force) { skipped++; return null; }
    left--;
    const t0 = performance.now();
    const { off, data } = lightMask(g, pos, flood.cells(pos, range));
    m = { key, off, data };
    cache.set(key, m);
    if (cache.size > size) cache.delete(cache.keys().next().value);
    built++;
    frameMs += performance.now() - t0;
    return m;
  }
  // A new frame: the flood budget refills; frameMsMax is the worst frame's flood + mask time.
  function frame() { left = floodsPerFrame; frameMsMax = Math.max(frameMsMax, frameMs); frameMs = 0; }
  return { get, frame, stats: () => ({ floods: flood.stats().floods, hits, built, skipped, frameMsMax: Math.max(frameMsMax, frameMs) }) };
}

// ---- shadows for the most important dynamic lights ----

// Lights living longer than this re-render their shadow every frame (players move);
// shorter ones (muzzle flashes) render it once, when they start.
export const LIVE_SHADOW_S = 0.2;

// How much a light matters on screen now: intensity x apparent size (range over
// distance, capped near the eye) x 0.25 when off screen. (The local player's own
// lights, own: true, outrank every other in planShadows.)
export function dynImportance(l, eye, onScreen = () => true) {
  const d = distTo(l, eye);
  return l.intensity * Math.min(4, l.range / Math.max(d, 0.5)) * (onScreen(l) ? 1 : 0.25);
}

// Shadow slots for the lit lights of a pool (createLightPool live()): each light with
// shadow: true is decided once, when first seen: it takes a free slot (0..budget-1) if
// it ranks among the most important new ones (own lights first), else it never gets one (sh = -1) and
// keeps only its cell mask. A slot frees when its light ends. Returns the entries
// whose shadow must render this frame (the new ones, and long-lived ones every frame).
export function planShadows(live, budget, eye, onScreen) {
  const used = new Set();
  for (const { light } of live) if (light.sh >= 0) used.add(light.sh);
  for (const s of [...used]) if (s >= budget) used.delete(s); // budget lowered: keep only what fits
  const fresh = live.filter((e) => e.light.sh === undefined);
  for (const e of fresh) if (!e.light.shadow) e.light.sh = -1;
  const want = fresh.filter((e) => e.light.shadow)
    .map((e) => [e, dynImportance(e.light, eye, onScreen)])
    .sort((a, b) => !!b[0].light.own - !!a[0].light.own || b[1] - a[1] || a[0].light.seq - b[0].light.seq);
  const out = [];
  for (const [e] of want) {
    let s = -1;
    for (let k = 0; k < budget; k++) if (!used.has(k)) { s = k; break; }
    e.light.sh = s;
    if (s >= 0) { used.add(s); out.push(e); }
  }
  for (const e of live) {
    if (e.light.sh >= budget) e.light.sh = -1;
    else if (e.light.sh >= 0 && e.light.life > LIVE_SHADOW_S && !out.includes(e)) out.push(e);
  }
  return out;
}
