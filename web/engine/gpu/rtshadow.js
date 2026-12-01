// The ray tracer's shadow variants (r_pt_shadows, docs/raytrace.md "Soft shadows"): the
// lighting chunks (gen/glsl shadow.js, lights.js) call rtShadowL(origin, dir, max, kind)
// for the sun (kind 0), a lamp (1) or a muzzle light (2); this module writes that
// function's WGSL per variant, plus the contact-hardening variant's filter pass, and the
// pure JS twins the unit tests pin it with (rtshadow.test.mjs).
//
//   hard     one ray to the sun's direction / the light's centre (phase 1's)
//   rays     the reference: r_pt_shadow_rays stratified rays over the light's disc (a Vogel
//            spiral, rotated per pixel), averaged; no history, so noisy at low N
//   contact  one hard ray per light; the sun's keeps its blocker distance, and a filter pass
//            blurs the sun's shadow term over the penumbra width it implies (PCSS on ray data)
//   cone     one cone per light through the BVH: min over the boxes near the ray of
//            signed distance / cone radius (the distance-field soft shadow, analytic on boxes)
//   hybrid   the sun from the raster's own shadow map + PCF (r_shadow_quality); lamps and
//            muzzle lights keep their hard rays
//   denoise  a few jittered rays per light (r_pt_denoise_rays, 2..8), then an edge-aware
//            filter of the shadow terms only (the sun's, the local lights'): a-trous passes on
//            depth + normal, sized per pixel by the penumbra the blockers' distance implies
//
// Every variant sees the same light sizes (below), so they compare.
import { STAT_VEC4, DYN_VEC4, FLAG_LID, FLAG_NO_SHADOW } from "../bvh.js";

export const PT_SHADOWS = ["hard", "rays", "contact", "cone", "hybrid", "denoise"];
export const LIGHT_SUN = 0, LIGHT_LAMP = 1, LIGHT_MUZZLE = 2;
// The sun's angular radius: 1° (the real one is 0.27°; this makes a 1.7 cm penumbra per
// metre from the blocker, visible at gameplay distances). Lamps: a 10 cm sphere (a bulb in
// its shade); muzzle flashes: 4 cm.
export const SUN_RADIUS = (1.0 * Math.PI) / 180;
export const SUN_TAN = Math.tan(SUN_RADIUS);
export const LAMP_RADIUS = 0.1;
export const MUZZLE_RADIUS = 0.04;
// cone: the cone is followed to this distance along the ray (its radius stops growing
// there): a blocker further away still shadows, with the penumbra it has at CONE_FAR.
export const CONE_FAR = 48;
// contact: the widest blur (target pixels), the blocker search's and the blur's taps.
export const CONTACT_MAX_PX = 24, CONTACT_SEARCH = 12, CONTACT_TAPS = 16;
export const MAX_SHADOW_RAYS = 64;
// r_pt_shadow_lights: at most this many lights per pixel trace the variant's shadow (0: all).
export const MAX_SHADOW_LIGHTS = 8;
// The budget's twin (the WGSL's BUDGET): weights in the order the lighting meets the lights
// (the sun, the lamps, the muzzle lights), n the budget; per light its soft share f (the
// variant's shadow x f + the rest's x (1 - f)): smoothstep of (w - the (n+1)-th largest) over
// BUDGET_BAND x the n-th largest. The top n are soft where they lead the next one clearly; where
// two lights trade places at the cut both fade to the rest's shadow, so the switch is a
// cross-fade, not a seam. Every light 1 at n 0, or with at most n lights.
export const BUDGET_BAND = 0.5;
// A light whose weight at a point is below this (its unshadowed contribution's luminance, an
// albedo-1 surface: ~1/4 of an 8-bit step) gets a hard ray, never the variant's soft shadow:
// its penumbra can't show. Any pipeline.
export const SHADOW_CULL = 1 / 1024;
export function budgetShare(w, top, n) {
  if (w < SHADOW_CULL) return 0;
  const x = (w - top[n]) / Math.max(BUDGET_BAND * top[n - 1], 1e-20), t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
export function shadowBudget(weights, n) {
  n = Math.min(n, MAX_SHADOW_LIGHTS);
  if (n <= 0) return weights.map((w) => (w < SHADOW_CULL ? 0 : 1));
  const top = Array(MAX_SHADOW_LIGHTS + 1).fill(0);
  for (const w0 of weights) { let w = w0; for (let i = 0; i <= n; i++) if (w > top[i]) [top[i], w] = [w, top[i]]; }
  return weights.map((w) => budgetShare(w, top, n));
}

// The light's cone: tan of its half angle seen from the receiver (dist: to the light).
export function lightTan(kind, dist) {
  if (kind === LIGHT_SUN) return SUN_TAN;
  return (kind === LIGHT_LAMP ? LAMP_RADIUS : MUZZLE_RADIUS) / Math.max(dist, 0.05);
}

// Sample i of n on the unit disc: a Vogel (golden-angle) spiral, area-uniform and well
// stratified at any n, rotated by rot (per pixel: interleaved gradient noise, below).
export const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
export function discSample(i, n, rot) {
  const r = Math.sqrt((i + 0.5) / n), a = i * GOLDEN_ANGLE + rot;
  return [r * Math.cos(a), r * Math.sin(a)];
}
// Interleaved gradient noise (Jimenez 2014) as a rotation 0..2π: neighbouring pixels far
// apart, so the rays' noise reads as fine grain, not blobs.
export function pixelRotation(x, y) {
  const f = (v) => v - Math.floor(v);
  return 2 * Math.PI * f(52.9829189 * f(0.06711056 * x + 0.00583715 * y));
}

// contact: the penumbra's width on the receiver (metres): the light's diameter seen through
// the blocker's edge, (receiver - blocker) / blocker for a light at dist (the sun: the
// angle), stretched where the light grazes the surface (ndl: n . L).
export function penumbraWidth(tBlocker, kind, dist, ndl) {
  const k = kind === LIGHT_SUN ? 2 * SUN_TAN * tBlocker
    : 2 * (kind === LIGHT_LAMP ? LAMP_RADIUS : MUZZLE_RADIUS) * tBlocker / Math.max(dist - tBlocker, 0.05);
  return k / Math.max(ndl, 0.1);
}
// That width in target pixels at a hit dist away (spread: the pixel's angle, bvh.js
// pixelSpread), capped at twice CONTACT_MAX_PX (the blur's radius is half of it). Not
// foreshortened by the view angle: across the edge on screen is often sideways, where the
// floor isn't foreshortened, and blurring along an edge changes nothing.
export function penumbraPixels(width, dist, spread) {
  return Math.min(2 * CONTACT_MAX_PX, width / Math.max(dist * spread, 1e-6));
}

// ---- cone: the box SDF ----

// Signed distance to an axis-aligned box (negative inside).
export function sdBox(p, min, max) {
  let out = 0, inMax = -Infinity;
  for (let a = 0; a < 3; a++) {
    const c = (min[a] + max[a]) / 2, h = (max[a] - min[a]) / 2;
    const q = Math.abs(p[a] - c) - h;
    out += Math.max(q, 0) ** 2;
    inMax = Math.max(inMax, q);
  }
  return Math.sqrt(out) + Math.min(inMax, 0);
}
// A wedge (bvh.js slopePlane; b.ramp: 1 rises towards +x, 2 -x, 3 +z, 4 -z): a right
// triangle across its rise (u along the rise, v up; the slope from the low edge to the high
// one) extruded along the other horizontal axis, w. Exact: the triangle's own 2D signed
// distance (the nearest of its three sides), then the extrusion's (inside both: the larger;
// outside: the length of the parts outside). max(box, slope plane) would only bound it from
// below off the slope's edges: a long ramp's lit penumbra came out too dark (a hard step where
// it meets the blocked side's). plane: unused, kept for the callers (b without ramp: a box).
export function sdWedge(p, b, plane) {
  if (!(b.ramp > 0)) return sdBox(p, b.min, b.max);
  const ax = b.ramp <= 2 ? 0 : 2, wx = 2 - ax, up = b.ramp % 2 === 1;
  // u from the low end (0) to the high one (L), v from the floor (0) to the top (H)
  const L = b.max[ax] - b.min[ax], H = b.max[1] - b.min[1];
  const u = up ? p[ax] - b.min[ax] : b.max[ax] - p[ax], v = p[1] - b.min[1];
  const a = sdRightTri(u, v, L, H);
  const c = (b.min[wx] + b.max[wx]) / 2, h = (b.max[wx] - b.min[wx]) / 2, e = Math.abs(p[wx] - c) - h;
  return Math.hypot(Math.max(a, 0), Math.max(e, 0)) + Math.min(Math.max(a, e), 0);
}
// The signed distance to the triangle (0, 0), (L, 0), (L, H) in 2D: inside, -(the nearest
// side); outside, the distance to the nearest point of its sides.
export function sdRightTri(u, v, L, H) {
  const seg = (ax, ay, bx, by) => {
    const dx = bx - ax, dy = by - ay, t = Math.min(1, Math.max(0, ((u - ax) * dx + (v - ay) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(u - ax - dx * t, v - ay - dy * t);
  };
  const d = Math.min(seg(0, 0, L, 0), seg(L, 0, L, H), seg(0, 0, L, H));
  const inside = v > 0 && u < L && v * L < u * H;
  return inside ? -d : d;
}
// The distance to a triangle a, b, c (a road's face: no inside, so never negative; Quilez's
// udTriangle): to its plane where p projects inside it, else to the nearest of its sides.
export function sdTriangle(p, a, b, c) {
  const sub = (x, y) => [x[0] - y[0], x[1] - y[1], x[2] - y[2]], dt = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  const cr = (x, y) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  const ba = sub(b, a), pa = sub(p, a), cb = sub(c, b), pb = sub(p, b), ac = sub(a, c), pc = sub(p, c), nor = cr(ba, ac);
  if (Math.sign(dt(cr(ba, nor), pa)) + Math.sign(dt(cr(cb, nor), pb)) + Math.sign(dt(cr(ac, nor), pc)) < 2) {
    const seg = (e, q) => { const t = Math.min(1, Math.max(0, dt(e, q) / dt(e, e))); return Math.hypot(e[0] * t - q[0], e[1] * t - q[1], e[2] * t - q[2]); };
    return Math.min(seg(ba, pa), seg(cb, pb), seg(ac, pc));
  }
  return Math.abs(dt(nor, pa)) / Math.sqrt(dt(nor, nor));
}
// The share of a disc light seen past a straight edge whose signed distance from the
// disc's centre is h radii (h > 0: the centre is lit): 1 - the circular segment beyond it.
export function coneVisibility(h) {
  if (h >= 1) return 1;
  if (h <= -1) return 0;
  return 1 - (Math.acos(h) - h * Math.sqrt(1 - h * h)) / Math.PI;
}
// The smallest sd(o + d t) / (t k) for t in [t0, t1]: sd convex (a box, a wedge), so the
// ratio is quasiconvex in t > 0 and a golden-section search finds its minimum.
export const CONE_ITERS = 10;
export function minRatio(sd, o, d, t0, t1, k) {
  let best = Infinity;
  const f = (t) => { const v = sd([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]) / (t * k); best = Math.min(best, v); return v; };
  const g = 0.618034;
  let a = t0, b = t1, c = b - g * (b - a), e = a + g * (b - a), fc = f(c), fe = f(e);
  for (let i = 0; i < CONE_ITERS; i++) {
    if (fc < fe) { b = e; e = c; fe = fc; c = b - g * (b - a); fc = f(c); } else { a = c; c = e; fc = fe; e = a + g * (b - a); fe = f(e); }
  }
  f(t0); f(t1);
  return best; // the least of every point it tried (the WGSL's coneMin: the same points)
}
// Where the ray goes through a box the SDF can't say how deep in its shadow it is (inside,
// it is bounded by half the box's thickness: a thin wall would leak light). There the
// measure is the ray's distance to the box's silhouette seen along d: the projection of a
// convex polytope is a convex polygon whose sides are ⊥ cross(d, e) for its edge
// directions e, so the distance from inside to its boundary is the least over those of
// (support - m.o). The box's own corners (a wedge: those inside its slope plane) give the
// support; its edges: the axes, and a wedge's slope.
export function silhouetteDepth(o, d, b) { return silhouetteExit(o, d, b).depth; }
// ... and the way out: m (unit, ⊥ d), the side of the outline nearest the ray.
export function silhouetteExit(o, d, b) {
  const edges = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const pl = b.plane;
  if (pl) edges.push(cross(pl.n, b.ramp <= 2 ? [0, 0, 1] : [1, 0, 0]));
  const verts = [];
  for (let c = 0; c < 8; c++) {
    const v = [c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]];
    if (!pl || pl.n[0] * v[0] + pl.n[1] * v[1] + pl.n[2] * v[2] <= pl.c + 1e-4) verts.push(v);
  }
  let best = Infinity, out = null;
  for (const e of edges) {
    const m0 = cross(d, e), l = Math.hypot(m0[0], m0[1], m0[2]);
    if (l < 1e-6) continue;
    const m = m0.map((x) => x / l), p = m[0] * o[0] + m[1] * o[1] + m[2] * o[2];
    let hi = -Infinity, lo = Infinity;
    for (const v of verts) { const q = m[0] * v[0] + m[1] * v[1] + m[2] * v[2]; hi = Math.max(hi, q); lo = Math.min(lo, q); }
    if (hi - p < best) { best = hi - p; out = m; }
    if (p - lo < best) { best = p - lo; out = m.map((x) => -x); }
  }
  return { depth: best, m: out };
}
// The polar integration's directions, the passes merging a direction's blocked run over the
// boxes touching it (a wall of several), the WGSL's list of the primitives near a cone
// (more: that light's shadow is hard there) and its walks' stack.
export const CONE_DIRS = 16, CONE_MERGE = 4;
export const CONE_LIST = 48, CONE_STACK = 48;
// A solid (an oriented box: rows r0..r2 of its world -> unit cube matrix, as bvh.js
// packSolid): its half axes are the inverse's columns, its centre where the rows give 0.
export function solidDepth(o, d, rows) {
  const [r0, r1, r2] = rows.map((r) => r.slice(0, 3)), w = rows.map((r) => r[3]);
  const det = r0[0] * (r1[1] * r2[2] - r1[2] * r2[1]) - r0[1] * (r1[0] * r2[2] - r1[2] * r2[0]) + r0[2] * (r1[0] * r2[1] - r1[1] * r2[0]);
  const A = [cross(r1, r2), cross(r2, r0), cross(r0, r1)].map((v) => v.map((x) => x / det));
  const c = [0, 1, 2].map((a) => -(A[0][a] * w[0] + A[1][a] * w[1] + A[2][a] * w[2]));
  let best = Infinity;
  for (const e of A) {
    const m0 = cross(d, e), l = Math.hypot(m0[0], m0[1], m0[2]);
    if (l < 1e-9) continue;
    const m = m0.map((x) => x / l), md = (v) => m[0] * v[0] + m[1] * v[1] + m[2] * v[2];
    const sup = 0.5 * (Math.abs(md(A[0])) + Math.abs(md(A[1])) + Math.abs(md(A[2])));
    best = Math.min(best, sup - Math.abs(md([o[0] - c[0], o[1] - c[1], o[2] - c[2]])));
  }
  return best;
}

// The cone shadow of o towards d (unit) up to tmax, cone tan k, over boxes ({min, max,
// ramp?, plane?}): the brute-force twin of the WGSL (which walks the BVH with each node
// grown by the cone's radius and lists the boxes near the cone). A box the ray starts inside
// is skipped (as a hard ray). Lit centre: the SDF's least sd / (t k) over the boxes gates it
// (>= 1: lit); else, and for a blocked centre, polarVisibility (below).
export const CONE_TMIN = 1e-3;
// The cone's debug view (r_pt_shadow_debug, pipeline mode "cone-debug"): the branch that set
// each light's term, as bits, and the tint each gets (the pixel shows their sum, its
// brightness the shaded colour's): lit = a lit centre's penumbra (green), blocked = a
// blocked centre's (red), umbra = the box hit alone is deeper than the disc (teal), over = the
// list overflowed: hard (blue). Lit and unblocked: grey.
export const CONE_DEBUG = "cone-debug";
// r_pt_shadow_debug's values (0 off, 1 every light, 2 lamps and muzzle lights, 3 the sun) as
// the light kinds (a bit per LIGHT_*) the view shows: the others' branches aren't recorded.
export const CONE_DBG_KINDS = [0, 7, 6, 1];
export const CONE_DBG = { lit: 1, blocked: 2, umbra: 4, over: 8 };
export const CONE_DBG_TINT = [[1, [0.1, 0.9, 0.1]], [2, [0.9, 0.1, 0.1]], [4, [0.0, 0.45, 0.45]], [8, [0.1, 0.2, 1]]];
export function coneShadow(o, d, tmax, k, boxes, rot = 0) {
  const tc = Math.min(tmax, CONE_FAR), R = k * tc;
  const live = boxes.filter((b) => sdWedge(o, b, b.plane) >= 0);
  const near = live.filter((b) => slab(o, d, b.min.map((v) => v - R), b.max.map((v) => v + R), CONE_TMIN, tmax) && coneHull(o, d, b.min, b.max, k, tmax));
  const hits = live.filter((b) => hardHit(o, d, b, tmax) !== null);
  // any box the ray goes through alone deeper than the disc (its outline at its far end): umbra
  if (hits.some((b) => silhouetteDepth(o, d, b) / Math.max(hardExit(o, d, b), CONE_TMIN) >= k)) return 0;
  if (hits.length) return polarVisibility(o, d, tmax, k, near, true, rot);
  // per box its least ratio; the polar march takes only the boxes inside the cone (< 1)
  const inside = near.filter((b) => {
    const r = slab(o, d, b.min.map((v) => v - R), b.max.map((v) => v + R), CONE_TMIN, tmax);
    return minRatio((p) => sdWedge(p, b, b.plane), o, d, r[0], r[1], k) < 1;
  });
  return inside.length === 0 ? 1 : polarVisibility(o, d, tmax, k, inside, false, rot);
}
// The penumbra (the centre blocked, or lit with something inside the cone: the SDF's least
// ratio h < 1): the free share of the light's disc, polar: over CONE_DIRS directions m across
// d (rotated by rot, per pixel), the blocked run [λ0, λ1] along each that matters, from the
// boxes' spans (spanAlong: where each cuts the fan of rays d + λ m, exactly), merged through
// the boxes touching it (a wall of several boxes, a lintel on its jamb: no light through the
// seams). Lit centre: the first run, free share 1 - (min(λ1, k)² - λ0²) / k²; blocked: the
// run from 0, free share 1 - min(λ1, k)² / k² (area = ½∫(1 - λ²)dθ). Exact for a straight
// edge, at a corner (an opening's, a box's), past a thin blocker the disc sees beyond; it
// takes the disc as free past the run (a second blocker beyond a gap is missed).
// (The lit side was the SDF alone once: the disc's segment past the union's nearest point,
// too dark by up to 0.2 at a convex corner of the outline (a long ramp's top corner under a
// low sun), while the blocked side was right: a hard step where they met, the operator's
// "lines in the penumbra".)
// 16 directions alone leave a grain (±0.05 by the rotation); so they only correct an exact
// edge (a control variate): a straight edge seen across d is a line λ(θ) = λe / cos(θ - φ),
// i.e. 1/λ = A cos θ + B sin θ, which the nearest direction and its nearer neighbour give
// exactly (edgeFit); the result is that edge's exact share (coneVisibility(±λe / k)) plus
// (the directions' share - theirs of that edge). A straight edge: exact, no grain, both sides
// meeting at 0.5; a corner, a union: the directions' correction.
export function polarVisibility(o, d, tmax, k, prims, blocked, rot = 0) {
  const [u, v] = across(d);
  const lams = [], ths = [];
  let free = 0;
  for (let i = 0; i < CONE_DIRS; i++) {
    const a = rot + (2 * Math.PI * i) / CONE_DIRS, m = [0, 1, 2].map((j) => Math.cos(a) * u[j] + Math.sin(a) * v[j]);
    const spans = prims.map((b) => spanAlong(o, d, m, b, tmax)).filter((r) => r[0] < k);
    let lo = blocked ? 0 : k, hi = blocked ? 0 : k;
    for (const r of spans) if (r[0] < lo) [lo, hi] = r;
    for (let pass = 0; pass < CONE_MERGE; pass++) for (const r of spans) if (r[0] <= hi + 1e-6 * k && r[1] > hi) hi = r[1];
    free += 1 - (Math.min(hi, k) ** 2 - lo ** 2) / (k * k);
    lams.push(blocked ? Math.min(hi, k) : lo); ths.push(a);
  }
  return edgeCorrected(free, lams, ths, k, blocked ? -1 : 1);
}
// The control variate for either side (sign 1: lit, the directions' λ the first blocked
// angle; -1: blocked, the first free one): the straight edge edgeFit finds, its exact share,
// plus the directions' share less theirs of that edge.
export function edgeCorrected(free, lams, ths, k, sign) {
  const e = edgeFit(lams, ths, k);
  if (!e) return free / CONE_DIRS;
  let ideal = 0;
  for (const a of ths) {
    const c = Math.cos(a - e.phi), r = c * k > e.lam ? (e.lam / (c * k)) ** 2 : 1;
    ideal += sign > 0 ? r : 1 - r;
  }
  return Math.min(1, Math.max(0, coneVisibility((sign * e.lam) / k) + (free - ideal) / CONE_DIRS));
}
// The straight edge through the nearest direction (λ < k) and its nearer neighbour (λ < k):
// {lam: its distance λe, phi: its way}, null if they don't make one.
export function edgeFit(lams, ths, k) {
  const n = lams.length;
  let i = 0;
  for (let j = 1; j < n; j++) if (lams[j] < lams[i]) i = j;
  const a = (i + n - 1) % n, b = (i + 1) % n, j = lams[a] < lams[b] ? a : b;
  if (!(lams[j] < k)) return null;
  // 1/λ = A cos θ + B sin θ at i and j
  const c1 = Math.cos(ths[i]), s1 = Math.sin(ths[i]), c2 = Math.cos(ths[j]), s2 = Math.sin(ths[j]);
  const r1 = 1 / Math.max(lams[i], 1e-9), r2 = 1 / Math.max(lams[j], 1e-9), det = c1 * s2 - s1 * c2;
  if (Math.abs(det) < 1e-9) return null;
  const A = (r1 * s2 - r2 * s1) / det, B = (c1 * r2 - c2 * r1) / det, l = Math.hypot(A, B);
  return { lam: 1 / l, phi: Math.atan2(B, A) };
}
// The box's (or wedge's) 8 corners, corner c at bit 1: max x, 2: max y, 4: max z; a wedge
// is its box with the top corners at the slope's low end dropped onto the bottom ones (its
// 12 edges then are the prism's 9 and three of no length).
export function primCorners(b) {
  const out = [];
  const ax = b.ramp <= 2 ? 0 : 2, low = b.ramp % 2 === 1 ? 0 : 1;
  for (let c = 0; c < 8; c++) {
    const p = [c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]];
    if (b.ramp > 0 && c & 2 && ((c >> ax) & 1) === low) p[1] = b.min[1];
    out.push(p);
  }
  return out;
}
// The least λ >= 0 at which the ray o + t (d + λ m) (m unit, ⊥ d; t in [CONE_TMIN, tmax])
// meets the box b, Infinity if none: the fan of those rays is the plane through o spanned by
// d and m; it cuts the convex box in a convex polygon over which λ = s / t (t along d, s
// along m) takes its extremes at the polygon's corners: where the box's edges cross the
// plane, and where the polygon crosses t = CONE_TMIN and t = tmax (the box along a line).
export function entryAlong(o, d, m, b, tmax) { return spanAlong(o, d, m, b, tmax)[0]; }
// ... and the whole span [λ0, λ1] of λ >= 0 where it does ([Infinity, Infinity]: none)
export function spanAlong(o, d, m, b, tmax) {
  const n = cross(d, m), V = primCorners(b), sub = (a, c) => [a[0] - c[0], a[1] - c[1], a[2] - c[2]];
  const dt = (a, c) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
  let lo = Infinity, hi = -Infinity;
  const add = (x) => {
    const r = sub(x, o), t = dt(d, r);
    if (t < CONE_TMIN || t > tmax) return;
    const l = dt(m, r) / t;
    lo = Math.min(lo, l); hi = Math.max(hi, l);
  };
  for (let c = 0; c < 8; c++) for (const bit of [1, 2, 4]) {
    if (c & bit) continue;
    const a = V[c], e = V[c | bit], fa = dt(n, sub(a, o)), fe = dt(n, sub(e, o));
    if ((fa > 0 && fe > 0) || (fa < 0 && fe < 0)) continue;
    if (fa === fe) { add(a); add(e); continue; }
    const s = fa / (fa - fe);
    add([0, 1, 2].map((j) => a[j] + (e[j] - a[j]) * s));
  }
  for (const tc of [CONE_TMIN, tmax]) {
    const p = o.map((x, j) => x + d[j] * tc), r = lineRange(b, p, m);
    if (r) { lo = Math.min(lo, r[0] / tc); hi = Math.max(hi, r[1] / tc); }
  }
  if (!(hi >= 0)) return [Infinity, Infinity];
  return [Math.max(lo, 0), hi];
}
// the s range where p + s m is in the box or wedge (null: never)
function lineRange(b, p, m) {
  const r = slab(p, m, b.min, b.max, -Infinity, Infinity);
  if (!r || !b.plane) return r;
  const pn = b.plane.n, nm = pn[0] * m[0] + pn[1] * m[1] + pn[2] * m[2], np = pn[0] * p[0] + pn[1] * p[1] + pn[2] * p[2];
  if (Math.abs(nm) < 1e-12) return np > b.plane.c ? null : r;
  if (nm > 0) r[1] = Math.min(r[1], (b.plane.c - np) / nm); else r[0] = Math.max(r[0], (b.plane.c - np) / nm);
  return r[0] <= r[1] ? r : null;
}
// the entry t of the ray in the box or wedge in (CONE_TMIN, tmax), or null (bvh.js boxHit's)
function hardHit(o, d, b, tmax) {
  let tn = CONE_TMIN, tf = tmax;
  const r = slab(o, d, b.min, b.max, -Infinity, Infinity);
  if (!r) return null;
  [tn, tf] = [r[0], Math.min(r[1], tmax)];
  if (b.plane) {
    const n = b.plane.n, dn = n[0] * d[0] + n[1] * d[1] + n[2] * d[2], on = n[0] * o[0] + n[1] * o[1] + n[2] * o[2];
    if (Math.abs(dn) < 1e-12) { if (on > b.plane.c) return null; } else {
      const tp = (b.plane.c - on) / dn;
      if (dn < 0) tn = Math.max(tn, tp); else tf = Math.min(tf, tp);
    }
  }
  return tn <= tf && tn > CONE_TMIN && tn < tmax ? tn : null;
}
// ... and where it leaves (the box's far end along the ray)
function hardExit(o, d, b) {
  const r = slab(o, d, b.min, b.max, -Infinity, Infinity);
  let tf = r[1];
  if (b.plane) {
    const n = b.plane.n, dn = n[0] * d[0] + n[1] * d[1] + n[2] * d[2], on = n[0] * o[0] + n[1] * o[1] + n[2] * o[2];
    if (dn > 1e-12) tf = Math.min(tf, (b.plane.c - on) / dn);
  }
  return tf;
}
function slab(o, d, min, max, tmin, tmax) {
  let tn = tmin, tf = tmax;
  for (let a = 0; a < 3; a++) {
    const inv = 1 / (Math.abs(d[a]) < 1e-20 ? (d[a] < 0 ? -1e-20 : 1e-20) : d[a]);
    let t0 = (min[a] - o[a]) * inv, t1 = (max[a] - o[a]) * inv;
    if (t0 > t1) [t0, t1] = [t1, t0];
    tn = Math.max(tn, t0); tf = Math.min(tf, t1);
  }
  return tn <= tf ? [tn, tf] : null;
}
// Whether the cone of rays from o along d whose radius at t is k t (t in [CONE_TMIN, tmax])
// can reach the box [min, max]: the box grown by k t per axis (a cube around the cone's disc
// at t, so a superset) holds o + t d, per axis two linear bounds on t,
// t (d + k) >= min - o and t (k - d) >= o - max. The walks' test besides the box grown by the
// constant radius at CONE_FAR (slab): near the receiver the cone is thin, so the receiver's own
// box and its neighbours drop out. A little slack (CONE_HULL_EPS) keeps it conservative in f32.
export const CONE_HULL_EPS = 1e-4;
export function coneHull(o, d, min, max, k, tmax) {
  const kk = k * (1 + CONE_HULL_EPS) + 1e-6;
  let tn = CONE_TMIN, tf = tmax;
  for (let a = 0; a < 3; a++) {
    for (const [s, b] of [[d[a] + kk, min[a] - CONE_HULL_EPS - o[a]], [kk - d[a], o[a] - max[a] - CONE_HULL_EPS]]) {
      if (s > 0) tn = Math.max(tn, b / s);
      else if (s < 0) tf = Math.min(tf, b / s);
      else if (b > 0) return false;
    }
  }
  return tn <= tf;
}

// A unit basis (u, v) across d.
export function across(d) {
  const a = Math.abs(d[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  const u = norm(cross(a, d));
  return [u, cross(d, u)];
}
// rays: the directions of n rays over a cone of tan k around d (unit), rotation rot.
export function coneRays(d, k, n, rot) {
  const [u, v] = across(d);
  return Array.from({ length: n }, (_, i) => {
    const [x, y] = discSample(i, n, rot);
    return norm([0, 1, 2].map((a) => d[a] + k * (x * u[a] + y * v[a])));
  });
}
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };

// Octahedral normal encoding (contact: the filter's normal test), [-1, 1]^2.
export function octEncode(n) {
  const s = Math.abs(n[0]) + Math.abs(n[1]) + Math.abs(n[2]);
  let x = n[0] / s, y = n[2] / s;
  if (n[1] < 0) { const ox = x; x = (1 - Math.abs(y)) * Math.sign(ox || 1); y = (1 - Math.abs(ox)) * Math.sign(y || 1); }
  return [x, y];
}
export function octDecode([x, y]) {
  let n = [x, 1 - Math.abs(x) - Math.abs(y), y];
  const t = Math.max(-n[1], 0);
  n[0] += n[0] >= 0 ? -t : t; n[2] += n[2] >= 0 ? -t : t;
  return norm(n);
}

// ---- the WGSL ----

const f = (v) => { const s = String(v); return /[.e]/.test(s) ? s : `${s}.0`; };

// Shared by every variant: the light's cone, the pixel's rotation (set by the entry).
const COMMON = `const SUN_TAN = ${f(SUN_TAN)};
var<private> rtRot: f32;
fn rtLightTan(kind: i32, dist: f32) -> f32 {
  if (kind == ${LIGHT_SUN}) { return SUN_TAN; }
  return select(${f(MUZZLE_RADIUS)}, ${f(LAMP_RADIUS)}, kind == ${LIGHT_LAMP}) / max(dist, 0.05);
}
fn rtPixelRot(x: f32, y: f32) -> f32 { return 6.2831853 * fract(52.9829189 * fract(0.06711056 * x + 0.00583715 * y)); }
fn rtAcross(d: vec3f) -> mat2x3f {
  let a = select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), abs(d.y) < 0.99);
  let u = normalize(cross(a, d));
  return mat2x3f(u, cross(d, u));
}`;

// The budget (r_pt_shadow_lights, shadowBudget above): the lighting (gen/glsl lighting.js)
// hands every shadowed light's weight to rtShadowWeight first, which keeps the N largest;
// rtShadowL then traces the variant's shadow (rtShadowV) for a light among them, up to N,
// and for the rest none (r_pt_shadow_rest off) or a hard ray (hard): rtShadowV with kind -1,
// which every variant answers with its own hard ray (one copy of the traversal per call site
// of rtShadowL, as before: SwiftShader's compile grows with every inlined one).
const BUDGET = `var<private> rtTop: array<f32, ${MAX_SHADOW_LIGHTS + 1}>; // the N + 1 largest weights here, descending
fn rtShadowBegin() -> bool {
  for (var i = 0; i < ${MAX_SHADOW_LIGHTS + 1}; i++) { rtTop[i] = 0.0; }
  return rt.shadowLights > 0u;
}
fn rtShadowWeight(w: f32) {
  var v = w;
  for (var i = 0u; i <= min(rt.shadowLights, ${MAX_SHADOW_LIGHTS}u); i++) { if (v > rtTop[i]) { let t = rtTop[i]; rtTop[i] = v; v = t; } }
}
fn rtShadowL(o: vec3f, d: vec3f, tmax: f32, kind: i32, w: f32) -> f32 {
  let n = min(rt.shadowLights, ${MAX_SHADOW_LIGHTS}u);
  var f = 1.0; // the soft share (budgetShare)
  if (n > 0u) { f = smoothstep(0.0, 1.0, (w - rtTop[n]) / max(${f(BUDGET_BAND)} * rtTop[n - 1u], 1.0e-20)); }
  if (w < ${f(SHADOW_CULL)}) { f = 0.0; } // too faint for its penumbra to show: the rest's
  // pass 0 the variant's shadow (f > 0), pass 1 the hard ray (kind -1, the variant's own path:
  // f < 1 and r_pt_shadow_rest hard); runtime bounds, so the one call site stays one (not unrolled)
  let j0 = select(1, 0, f > 0.0);
  let j1 = select(1, 2, f < 1.0 && rt.shadowRest != 0u);
  var soft = 1.0; var hard = 1.0;
  for (var j = j0; j < j1; j++) {
    let v = rtShadowV(o, d, tmax, select(kind, -1, j == 1));
    if (j == 0) { soft = v; } else { hard = v; }
  }
  return mix(hard, soft, f);
}`;

// Without a budget (r_pt_shadow_lights 0: the pipelines without RT_BUDGET): every light the variant's.
const NO_BUDGET = `fn rtShadowL(o: vec3f, d: vec3f, tmax: f32, kind: i32, w: f32) -> f32 { return rtShadowV(o, d, tmax, select(kind, -1, w < ${f(SHADOW_CULL)})); }`;

const RAYS = `fn rtShadowV(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  if (tmax <= 0.0) { return 1.0; }
  let k = select(rtLightTan(kind, tmax), 0.0, kind < 0); // kind -1 (rtShadowL: a hard ray): one ray
  let n = select(clamp(rt.shadowRays, 1u, ${MAX_SHADOW_RAYS}u), 1u, kind < 0);
  let b = rtAcross(d);
  var lit = 0.0;
  for (var i = 0u; i < n; i++) {
    let r = sqrt((f32(i) + 0.5) / f32(n));
    let a = f32(i) * ${f(GOLDEN_ANGLE)} + rtRot;
    lit += rtShadow(o, normalize(d + k * r * (cos(a) * b[0] + sin(a) * b[1])), tmax);
  }
  return lit / f32(n);
}`;

// contact: the sun's ray finds its nearest blocker (static: the nearest; dynamic: any);
// rtSunT keeps its distance for the entry's aux targets. The others: hard.
const CONTACT = `var<private> rtSunT: f32;
var<private> rtSunD: vec3f;
fn rtShadowV(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  // one traversal of each BVH for every kind (each call is a copy of them: SwiftShader's
  // compile): the sun's the nearest static hit, the others' any hit (rtShadow's)
  if (tmax <= 0.0) { return 1.0; }
  let sun = kind == ${LIGHT_SUN};
  if (sun) { rtSunD = d; }
  let inv = 1.0 / safeDir(d);
  var t = traceStat(o, d, inv, 0.0, tmax, !sun).x;
  if (t < tmax && !sun) { return 0.0; }
  if (rt.nDyn > 0u) { let h = traceDyn(o, d, inv, 0.0, min(t, tmax), true); if (h.y >= 0.0) { t = min(t, h.x); } }
  if (t < tmax) { if (sun) { rtSunT = t; } return 0.0; }
  return 1.0;
}`;

// cone: one walk of each BVH per light collects the primitives whose box, grown by the
// cone's radius, the ray passes (into a private list shared by every light: one copy, not
// one per call site); the centre test, the lit half (the SDF) and the blocked half (the polar
// march) then run on that list, analytically: no traversal per marching step.
function coneWalk(suffix, N, kind) {
  return `fn coneCollect${suffix}(o: vec3f, d: vec3f, inv: vec3f, tmax: f32, R: f32, k: f32) {
  if (arrayLength(&${N}) < 2u || (${N}[1].w == 0.0 && ${N}[0].w == 0.0)) { return; }
  var sp = 0u;
  var ni = 0u;
  loop {
    let a = ${N}[ni * 2u]; let b = ${N}[ni * 2u + 1u];
    if (coneHull(a.xyz, b.xyz, o, d, k, tmax) && (tmax <= CONE_FAR || coneSlab(a.xyz - R, b.xyz + R, o, inv, tmax).x <= tmax)) {
      let cnt = u32(b.w);
      if (cnt > 0u) {
        let first = u32(a.w);
        for (var j = first; j < first + cnt; j++) { coneAdd(${kind}u, j, o, d, tmax, R, k); }
      } else if (sp < ${CONE_STACK - 1}u) {
        let l = u32(a.w);
        coneStack[sp] = l + 1u; sp++;
        ni = l;
        continue;
      }
    }
    if (sp == 0u) { break; }
    sp--;
    ni = coneStack[sp];
  }
}`;
}
// debug (r_pt_shadow_debug): each branch that set a light's term ORs its bit into coneDbg,
// the entry tints the pixel by them (raytrace.js outWgsl; CONE_DBG above).
// tris: the static records hold triangles (raytrace.js rtWgsl's tris): their branches, else none.
const coneWgsl = (debug, tris = false) => { const D = (bit) => (debug ? `coneDbg |= ${bit}u; ` : ""); const T = (on, off = "") => (tris ? on : off); return `const CONE_FAR = ${f(CONE_FAR)};
var<private> coneStack: array<u32, ${CONE_STACK}>;
var<private> coneList: array<u32, ${CONE_LIST}>; // record | kind << 31 (1: dynamic)
var<private> coneN: u32;
var<private> coneOver: bool; // more than CONE_LIST near the cone
var<private> coneHard: bool; // the centre ray hits one of them (listed or not)
var<private> coneLam: array<f32, ${CONE_DIRS}>; // per direction its λ (coneCorrect's edge fit)
var<private> coneSpans: array<vec2f, ${CONE_LIST}>; // a direction's spans (conePolar)
${debug ? "var<private> coneDbg: u32;\n" : ""}// t range of the ray inside [lo, hi] within [CONE_TMIN, tmax] (x > tmax: none)
fn coneSlab(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, tmax: f32) -> vec2f {
  let t0 = (lo - o) * inv; let t1 = (hi - o) * inv;
  let tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), max(min(t0.z, t1.z), ${f(CONE_TMIN)}));
  let tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), min(max(t0.z, t1.z), tmax));
  return select(vec2f(INF, 0.0), vec2f(tn, tf), tn <= tf);
}
// coneHull (rtshadow.js): the cone (radius k t) can reach [lo, hi]
fn coneHull(lo: vec3f, hi: vec3f, o: vec3f, d: vec3f, k: f32, tmax: f32) -> bool {
  let kk = k * ${f(1 + CONE_HULL_EPS)} + 1.0e-6;
  let a1 = d + kk; let a2 = vec3f(kk) - d;
  let b1 = lo - ${f(CONE_HULL_EPS)} - o; let b2 = o - hi - ${f(CONE_HULL_EPS)};
  let q1 = b1 / select(a1, vec3f(1.0), a1 == vec3f(0.0)); let q2 = b2 / select(a2, vec3f(1.0), a2 == vec3f(0.0));
  let n1 = select(vec3f(-INF), q1, a1 > vec3f(0.0)); let n2 = select(vec3f(-INF), q2, a2 > vec3f(0.0));
  let f1 = select(vec3f(INF), q1, a1 < vec3f(0.0)); let f2 = select(vec3f(INF), q2, a2 < vec3f(0.0));
  let tn = max(max(max(n1.x, n1.y), max(n1.z, n2.x)), max(max(n2.y, n2.z), ${f(CONE_TMIN)}));
  let tf = min(min(min(f1.x, f1.y), min(f1.z, f2.x)), min(min(f2.y, f2.z), tmax));
  let bad = any((a1 == vec3f(0.0)) & (b1 > vec3f(0.0))) || any((a2 == vec3f(0.0)) & (b2 > vec3f(0.0)));
  return !bad && tn <= tf;
}
fn sdAabb(p: vec3f, lo: vec3f, hi: vec3f) -> f32 {
  let q = abs(p - (lo + hi) * 0.5) - (hi - lo) * 0.5;
  return length(max(q, vec3f(0.0))) + min(max(max(q.x, q.y), q.z), 0.0);
}
// A candidate's record: a map box or wedge (static, or a mover's part), a solid${T(", or a static\n// triangle (a road's face: a, b, c its corners)")}.
struct Cand { a: vec4f, b: vec4f, c: vec4f, solid: bool${T(", tri: bool")} }
fn coneCand(c: u32) -> Cand {
  let j = c & 0x7fffffffu;
  if ((c >> 31u) == 0u) { let base = j * ${STAT_VEC4}u; ${T("let b = sPrims[base + 1u]; return Cand(sPrims[base], b, sPrims[base + 2u], false, b.w < 0.0);", "return Cand(sPrims[base], sPrims[base + 1u], sPrims[base + 2u], false);")} }
  let base = j * ${DYN_VEC4}u;
  return Cand(dPrims[base], dPrims[base + 1u], dPrims[base + 2u], dPrims[base + 4u].y != 0.0${T(", false")});
}
${T(`// a box's or a triangle's bounds (not a solid's)
fn candLo(q: Cand) -> vec3f { return select(q.a.xyz, min(min(q.a.xyz, q.b.xyz), q.c.xyz), q.tri); }
fn candHi(q: Cand) -> vec3f { return select(q.b.xyz, max(max(q.a.xyz, q.b.xyz), q.c.xyz), q.tri); }
// udTriangle (rtshadow.js sdTriangle): the unsigned distance to a triangle
fn coneDot2(v: vec3f) -> f32 { return dot(v, v); }
fn coneSdTri(p: vec3f, a: vec3f, b: vec3f, c: vec3f) -> f32 {
  let ba = b - a; let pa = p - a; let cb = c - b; let pb = p - b; let ac = a - c; let pc = p - c;
  let nor = cross(ba, ac);
  if (sign(dot(cross(ba, nor), pa)) + sign(dot(cross(cb, nor), pb)) + sign(dot(cross(ac, nor), pc)) < 2.0) {
    return sqrt(min(min(coneDot2(ba * clamp(dot(ba, pa) / coneDot2(ba), 0.0, 1.0) - pa),
                        coneDot2(cb * clamp(dot(cb, pb) / coneDot2(cb), 0.0, 1.0) - pb)),
                    coneDot2(ac * clamp(dot(ac, pc) / coneDot2(ac), 0.0, 1.0) - pc)));
  }
  return sqrt(dot(nor, pa) * dot(nor, pa) / coneDot2(nor));
}
`, `// a box's bounds (not a solid's)
fn candLo(q: Cand) -> vec3f { return q.a.xyz; }
fn candHi(q: Cand) -> vec3f { return q.b.xyz; }
`)}// sdWedge, sdRightTri (rtshadow.js): exact, the triangle across the rise extruded
fn coneSdWedge(p: vec3f, lo: vec3f, hi: vec3f, ramp: i32) -> f32 {
  let xr = ramp <= 2;
  let pu = select(p.z, p.x, xr); let pw = select(p.x, p.z, xr);
  let lu = select(lo.z, lo.x, xr); let hu = select(hi.z, hi.x, xr);
  let lw = select(lo.x, lo.z, xr); let hw = select(hi.x, hi.z, xr);
  let L = hu - lu; let H = hi.y - lo.y;
  let u = select(hu - pu, pu - lu, (ramp & 1) == 1); let v = p.y - lo.y;
  let e0 = vec2f(u - clamp(u, 0.0, L), v);                        // the floor side
  let e1 = vec2f(u - L, v - clamp(v, 0.0, H));                     // the high end
  let t = clamp((u * L + v * H) / (L * L + H * H), 0.0, 1.0);
  let e2 = vec2f(u - L * t, v - H * t);                            // the slope
  let dt = sqrt(min(min(dot(e0, e0), dot(e1, e1)), dot(e2, e2)));
  let a = select(dt, -dt, v > 0.0 && u < L && v * L < u * H);
  let e = abs(pw - (lw + hw) * 0.5) - (hw - lw) * 0.5;
  return length(max(vec2f(a, e), vec2f(0.0))) + min(max(a, e), 0.0);
}
// its signed distance (a wedge: exact; a solid: its cube, each axis in metres)
fn coneSd(q: Cand, p: vec3f) -> f32 {
${T(`  if (q.tri) { return coneSdTri(p, q.a.xyz, q.b.xyz, q.c.xyz); }
`)}  if (!q.solid) {
    if (q.b.w <= 0.0) { return sdAabb(p, q.a.xyz, q.b.xyz); }
    return coneSdWedge(p, q.a.xyz, q.b.xyz, i32(q.b.w + 0.5));
  }
  let sc = 1.0 / sqrt(vec3f(dot(q.a.xyz, q.a.xyz), dot(q.b.xyz, q.b.xyz), dot(q.c.xyz, q.c.xyz)));
  let l = vec3f(dot(q.a.xyz, p) + q.a.w, dot(q.b.xyz, p) + q.b.w, dot(q.c.xyz, p) + q.c.w);
  let r = (abs(l) - 0.5) * sc;
  return length(max(r, vec3f(0.0))) + min(max(max(r.x, r.y), r.z), 0.0);
}
// the t range where the ray is within R of it (its box grown by R; a solid's cube per axis)
fn coneNear(q: Cand, o: vec3f, d: vec3f, tmax: f32, R: f32) -> vec2f {
  if (!q.solid) { return coneSlab(candLo(q) - R, candHi(q) + R, o, 1.0 / safeDir(d), tmax); }
  let sc = 1.0 / sqrt(vec3f(dot(q.a.xyz, q.a.xyz), dot(q.b.xyz, q.b.xyz), dot(q.c.xyz, q.c.xyz)));
  let lo = vec3f(dot(q.a.xyz, o) + q.a.w, dot(q.b.xyz, o) + q.b.w, dot(q.c.xyz, o) + q.c.w);
  let ld = vec3f(dot(q.a.xyz, d), dot(q.b.xyz, d), dot(q.c.xyz, d));
  let g = vec3f(0.5) + R / sc;
  return coneSlab(-g, g, lo, 1.0 / safeDir(ld), tmax);
}
// where the ray o + t d enters and leaves it ((INF, 0): it misses, or starts inside)
fn coneHitOf(q: Cand, o: vec3f, d: vec3f, tmax: f32) -> vec2f {
${T(`  if (q.tri) { // no thickness: enters and leaves at once
    let t = triHit(q.a.xyz, q.b.xyz, q.c.xyz, o, d, ${f(CONE_TMIN)}, tmax).x;
    return select(vec2f(t, t), vec2f(INF, 0.0), t >= INF);
  }
`)}  if (!q.solid) {
    let inv = 1.0 / safeDir(d);
    let tn = boxHit(q.a, q.b, q.c, o, d, inv, ${f(CONE_TMIN)}, tmax).t;
    if (tn >= INF) { return vec2f(INF, 0.0); }
    let t0 = (q.a.xyz - o) * inv; let t1 = (q.b.xyz - o) * inv;
    var tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
    let dn = dot(q.c.xyz, d);
    if (q.b.w > 0.0 && dn > 1.0e-12) { tf = min(tf, (q.c.w - dot(q.c.xyz, o)) / dn); }
    return vec2f(tn, tf);
  }
  let lo = vec3f(dot(q.a.xyz, o) + q.a.w, dot(q.b.xyz, o) + q.b.w, dot(q.c.xyz, o) + q.c.w);
  let ld = vec3f(dot(q.a.xyz, d), dot(q.b.xyz, d), dot(q.c.xyz, d));
  let li = 1.0 / safeDir(ld);
  let h = boxHit(vec4f(-0.5, -0.5, -0.5, 0.0), vec4f(0.5, 0.5, 0.5, 0.0), vec4f(0.0), lo, ld, li, ${f(CONE_TMIN)}, tmax).t;
  if (h >= INF) { return vec2f(INF, 0.0); }
  let t0 = (vec3f(-0.5) - lo) * li; let t1 = (vec3f(0.5) - lo) * li;
  return vec2f(h, min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z)));
}
// The walks' leaves: a primitive that casts shadows, the ray not starting inside it, near the cone.
fn coneAdd(kind: u32, j: u32, o: vec3f, d: vec3f, tmax: f32, R: f32, k: f32) {
  if (kind == 0u) {
    if (rt.cut != 0u && (u32(sPrims[j * ${STAT_VEC4}u + 3u].w) & ${FLAG_LID}u) != 0u) { return; }
  } else {
    let fl = dPrims[j * ${DYN_VEC4}u + 4u];
    if ((u32(fl.x) & ${FLAG_NO_SHADOW}u) != 0u) { return; }
    if (fl.y != 0.0) {
      let r0 = dPrims[j * ${DYN_VEC4}u];
      let r1 = dPrims[j * ${DYN_VEC4}u + 1u];
      let r2 = dPrims[j * ${DYN_VEC4}u + 2u];
      if (min(min(dot(r0.xyz, r0.xyz), dot(r1.xyz, r1.xyz)), dot(r2.xyz, r2.xyz)) < 1.0e-12) { return; } // degenerate
    }
  }
  let c = j | (kind << 31u);
  let q = coneCand(c);
  // a box, wedge or triangle (its box) out of the cone's reach (coneHull; a solid: its node's test only)
  if (!q.solid && !(coneHull(candLo(q), candHi(q), o, d, k, tmax) && (tmax <= CONE_FAR || coneSlab(candLo(q) - R, candHi(q) + R, o, 1.0 / safeDir(d), tmax).x <= tmax))) { return; }
  if (coneSd(q, o) < 0.0) { return; }
  if (coneN >= ${CONE_LIST}u) { coneOver = true; coneHard = coneHard || coneHitOf(q, o, d, tmax).x < INF; return; }
  coneList[coneN] = c; coneN++;
}
${coneWalk("Stat", "sNodes", 0)}
${coneWalk("Dyn", "dNodes", 1)}
// minRatio (rtshadow.js): the golden-section search of sd / (t k) over [t0, t1]
fn coneMin(q: Cand, o: vec3f, d: vec3f, t0: f32, t1: f32, k: f32) -> f32 {
  // one evaluation per pass (one copy of coneSd: the shader's size): c, e, the search's new
  // points, then the ends
  let g = 0.618034;
  var lo = t0; var hi = t1;
  var c = hi - g * (hi - lo); var e = lo + g * (hi - lo);
  var fc = 0.0; var fe = 0.0; var best = INF; var atC = true;
  for (var i = 0; i < ${CONE_ITERS + 4}; i++) {
    var t = select(e, c, atC);
    if (i == 0) { t = c; } else if (i == 1) { t = e; } else if (i >= ${CONE_ITERS + 2}) { t = select(t1, t0, i == ${CONE_ITERS + 2}); }
    let v = coneSd(q, o + d * t) / (t * k);
    best = min(best, v);
    if (i == 0 || (i >= 2 && i < ${CONE_ITERS + 2} && atC)) { fc = v; } else if (i < ${CONE_ITERS + 2}) { fe = v; }
    if (i >= 1 && i <= ${CONE_ITERS}) {
      if (fc < fe) { hi = e; e = c; fe = fc; c = hi - g * (hi - lo); atC = true; }
      else { lo = c; c = e; fc = fe; e = lo + g * (hi - lo); atC = false; }
    }
  }
  return best;
}
// A candidate's frame: a solid's half axes (its world -> cube matrix's inverse's columns) and
// centre; a box's: the axes (its corners, coneCorner, need none).
struct ConeFrame { ax: mat3x3f, ctr: vec3f }
fn coneFrame(q: Cand) -> ConeFrame {
  if (!q.solid) { return ConeFrame(mat3x3f(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0)), vec3f(0.0)); }
  let det = dot(q.a.xyz, cross(q.b.xyz, q.c.xyz));
  let ax = mat3x3f(cross(q.b.xyz, q.c.xyz) / det, cross(q.c.xyz, q.a.xyz) / det, cross(q.a.xyz, q.b.xyz) / det);
  return ConeFrame(ax, -(ax * vec3f(q.a.w, q.b.w, q.c.w)));
}
// its corner c (bit 1: max x, 2: max y, 4: max z): a wedge's low top corners dropped onto the
// bottom ones (its box's 12 edges are then the prism's 9 and three of no length); a solid's
// from its frame; a triangle's by c's low two bits a, b, c, b (the 12 edges then hold its 3:
// 0-1, 0-2, 2-3, the rest of no length or repeats)
fn coneCorner(q: Cand, c: u32, fr: ConeFrame) -> vec3f {
${T(`  if (q.tri) { let i = c & 3u; return select(select(q.a.xyz, q.b.xyz, (i & 1u) != 0u), q.c.xyz, i == 2u); }
`)}  let bits = vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u);
  if (q.solid) { return fr.ctr + fr.ax * select(vec3f(-0.5), vec3f(0.5), bits); }
  var p = select(q.a.xyz, q.b.xyz, bits);
  let ramp = u32(max(q.b.w, 0.0) + 0.5);
  let low = select(1u, 0u, (ramp & 1u) == 1u);
  if (ramp > 0u && bits.y && ((c >> select(2u, 0u, ramp <= 2u)) & 1u) == low) { p.y = q.a.y; }
  return p;
}
// silhouetteDepth (rtshadow.js): the ray's distance to its outline seen along d (inside: > 0):
// the outline's sides are ⊥ cross(d, e) for its edge directions e (the frame's axes; a
// wedge's slope too; a triangle's edges: the least of the distances to an edge's line and to
// the parallel through the opposite corner, never more than the true depth), at the corners'
// extremes
fn coneDepth(q: Cand, o: vec3f, d: vec3f) -> f32 {
  let fr = coneFrame(q);
  let slope = cross(q.c.xyz, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), q.b.w < 2.5));
  var depth = INF;
  for (var i = 0; i < 4; i++) {
    if (i == 3 && (q.solid || q.b.w <= 0.0)) { break; }
    var e = select(slope, fr.ax[min(i, 2)], i < 3);
${T(`    if (q.tri) { e = select(select(q.a.xyz - q.c.xyz, q.c.xyz - q.b.xyz, i == 1), q.b.xyz - q.a.xyz, i == 0); }
`)}    let n0 = cross(d, e);
    let l = length(n0);
    if (l < 1.0e-9) { continue; }
    let n = n0 / l;
    var hi = -INF; var lo = INF;
    for (var c = 0u; c < 8u; c++) { let s = dot(n, coneCorner(q, c, fr)); hi = max(hi, s); lo = min(lo, s); }
    let p = dot(n, o);
    depth = min(depth, min(hi - p, p - lo));
  }
  return depth;
}
// any candidate the ray hits: x its list index (-1: none), y where the ray leaves it
fn coneAny(o: vec3f, d: vec3f, tmax: f32) -> vec2f {
  for (var i = 0u; i < coneN; i++) {
    let h = coneHitOf(coneCand(coneList[i]), o, d, tmax);
    if (h.x < INF) { return vec2f(f32(i), h.y); }
  }
  return vec2f(-1.0, 0.0);
}
// umbra: any listed candidate the ray goes through whose outline, seen along d, is deeper than
// the disc at its far end (it alone covers the light): coneShadow's twin
fn coneUmbra(o: vec3f, d: vec3f, tmax: f32, k: f32) -> bool {
  for (var i = 0u; i < coneN; i++) {
    let q = coneCand(coneList[i]);
    let h = coneHitOf(q, o, d, tmax);
    if (h.x < INF && coneDepth(q, o, d) / max(h.y, ${f(CONE_TMIN)}) >= k) { return true; }
  }
  return false;
}
// spanAlong (rtshadow.js): the λ >= 0 span over which the rays o + t (d + λ m), t in
// [CONE_TMIN, tmax], meet the candidate ((INF, INF): never): the least and greatest s / t
// over the corners of the polygon the fan's plane cuts from it (its box's 12 edges; a wedge:
// its low top corners dropped; a solid: its oriented corners) and its ends at t = CONE_TMIN, tmax.
fn coneLine(q: Cand, p: vec3f, m: vec3f) -> vec2f {
${T(`  if (q.tri) { // the point where the line crosses it
    let s = triHit(q.a.xyz, q.b.xyz, q.c.xyz, p, m, -INF, INF).x;
    return select(vec2f(s, s), vec2f(INF, -INF), s >= INF);
  }
`)}  var lo = q.a.xyz; var hi = q.b.xyz; var pp = p; var mm = m;
  if (q.solid) {
    pp = vec3f(dot(q.a.xyz, p) + q.a.w, dot(q.b.xyz, p) + q.b.w, dot(q.c.xyz, p) + q.c.w);
    mm = vec3f(dot(q.a.xyz, m), dot(q.b.xyz, m), dot(q.c.xyz, m));
    lo = vec3f(-0.5); hi = vec3f(0.5);
  }
  let inv = 1.0 / safeDir(mm);
  let t0 = (lo - pp) * inv; let t1 = (hi - pp) * inv;
  var s0 = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), min(t0.z, t1.z));
  var s1 = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  if (!q.solid && q.b.w > 0.0) {
    let nm = dot(q.c.xyz, m); let np = dot(q.c.xyz, p);
    if (abs(nm) < 1.0e-12) { if (np > q.c.w) { s1 = -INF; } }
    else if (nm > 0.0) { s1 = min(s1, (q.c.w - np) / nm); } else { s0 = max(s0, (q.c.w - np) / nm); }
  }
  return select(vec2f(INF, -INF), vec2f(s0, s1), s0 <= s1);
}
fn coneSpan(q: Cand, o: vec3f, d: vec3f, m: vec3f, tmax: f32) -> vec2f {
  let fr = coneFrame(q);
  let n = cross(d, m);
  var lo = INF; var hi = -INF;
  for (var e = 0u; e < 12u; e++) { // edge e: from corner c along bit
    let bit = 1u << (e >> 2u);
    let lowBits = e & 3u; // the other two bits of c
    // its other two bits from lowBits: along x: y z; along y: x z; along z: x y
    let c = select(select(lowBits, (lowBits & 1u) | ((lowBits & 2u) << 1u), bit == 2u), ((lowBits & 1u) << 1u) | ((lowBits & 2u) << 1u), bit == 1u);
    let a = coneCorner(q, c, fr); let b = coneCorner(q, c | bit, fr);
    let fa = dot(n, a - o); let fe = dot(n, b - o);
    if ((fa > 0.0 && fe > 0.0) || (fa < 0.0 && fe < 0.0)) { continue; }
    let x = select(mix(a, b, fa / (fa - fe)), a, fa == fe);
    let r = x - o; let t = dot(d, r);
    if (t >= ${f(CONE_TMIN)} && t <= tmax) { let l = dot(m, r) / t; lo = min(lo, l); hi = max(hi, l); }
  }
  for (var j = 0; j < 2; j++) {
    let tc = select(tmax, ${f(CONE_TMIN)}, j == 0);
    let r = coneLine(q, o + d * tc, m);
    if (r.x <= r.y) { lo = min(lo, r.x / tc); hi = max(hi, r.y / tc); }
  }
  if (!(hi >= 0.0)) { return vec2f(INF); }
  return vec2f(max(lo, 0.0), hi);
}
// polarVisibility (rtshadow.js) on the list: per direction (rotated per pixel) the blocked
// run that matters (lit centre: the first; blocked: the one from 0) from the candidates'
// spans, merged through the ones touching it; the sum of the free shares (coneCorrect makes
// it the share), each direction's λ in coneLam.
fn conePolar(o: vec3f, d: vec3f, tmax: f32, k: f32, blocked: bool) -> f32 {
  let b = rtAcross(d);
  var free = 0.0;
  for (var i = 0; i < ${CONE_DIRS}; i++) {
    let an = rtRot + 6.2831853 * f32(i) / ${f(CONE_DIRS)};
    let m = cos(an) * b[0] + sin(an) * b[1];
    var ns = 0u; var lo = select(k, 0.0, blocked); var hi = lo;
    for (var j = 0u; j < coneN; j++) {
      let r = coneSpan(coneCand(coneList[j]), o, d, m, tmax);
      if (r.x < k) { coneSpans[ns] = r; ns++; if (r.x < lo) { lo = r.x; hi = r.y; } }
    }
    for (var it = 0; it < ${CONE_MERGE}; it++) {
      for (var j = 0u; j < ns; j++) { let r = coneSpans[j]; if (r.x <= hi + 1.0e-6 * k && r.y > hi) { hi = r.y; } }
    }
    let e = min(hi, k);
    free += 1.0 - (e * e - lo * lo) / (k * k);
    coneLam[i] = select(lo, e, blocked);
  }
  return free;
}
// edgeCorrected, edgeFit (rtshadow.js): the straight edge through the nearest direction and
// its nearer neighbour (1/λ = A cos θ + B sin θ), its exact share plus the directions' share
// less theirs of it (sgn 1: the lit side's λ, the first blocked angle; -1: the first free one).
fn coneCorrect(free: f32, k: f32, sgn: f32) -> f32 {
  let N = ${CONE_DIRS};
  var i0 = 0;
  for (var j = 1; j < N; j++) { if (coneLam[j] < coneLam[i0]) { i0 = j; } }
  let ia = (i0 + N - 1) % N; let ib = (i0 + 1) % N;
  let j = select(ib, ia, coneLam[ia] < coneLam[ib]);
  if (!(coneLam[j] < k)) { return free / f32(N); }
  let t1 = rtRot + 6.2831853 * f32(i0) / f32(N); let t2 = rtRot + 6.2831853 * f32(j) / f32(N);
  let r1 = 1.0 / max(coneLam[i0], 1.0e-9); let r2 = 1.0 / max(coneLam[j], 1.0e-9);
  let det = cos(t1) * sin(t2) - sin(t1) * cos(t2);
  let A = (r1 * sin(t2) - r2 * sin(t1)) / det; let B = (cos(t1) * r2 - cos(t2) * r1) / det;
  let le = 1.0 / length(vec2f(A, B)); let phi = atan2(B, A);
  var ideal = 0.0;
  for (var i = 0; i < N; i++) {
    let c = cos(rtRot + 6.2831853 * f32(i) / f32(N) - phi);
    let r = select(1.0, (le / (c * k)) * (le / (c * k)), c * k > le);
    ideal += select(1.0 - r, r, sgn > 0.0);
  }
  return clamp(coneVis(sgn * le / k) + (free - ideal) / f32(N), 0.0, 1.0);
}
fn coneVis(h: f32) -> f32 {
  let x = clamp(h, -1.0, 1.0);
  return 1.0 - (acos(x) - x * sqrt(1.0 - x * x)) / 3.14159265;
}
${debug ? `// the debug view: a light kind it doesn't show (rt.dbgKinds) leaves no bits
fn rtShadowV(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  let keep = coneDbg;
  let v = coneShadowL(o, d, tmax, kind);
  if (kind < 0 || (rt.dbgKinds & (1u << u32(kind))) == 0u) { coneDbg = keep; }
  return v;
}
` : ""}fn ${debug ? "coneShadowL" : "rtShadowV"}(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  if (tmax <= 0.0) { return 1.0; }
  let hardOnly = kind < 0; // kind -1 (rtShadowL): a hard ray, from a list of what the ray itself passes
  let k = select(rtLightTan(kind, tmax), 0.0, hardOnly);
  let R = k * min(tmax, CONE_FAR);
  let inv = 1.0 / safeDir(d);
  coneN = 0u; coneOver = false; coneHard = false;
  coneCollectStat(o, d, inv, tmax, R, k);
  if (rt.nDyn > 0u) { coneCollectDyn(o, d, inv, tmax, R, k); }
  let h0 = coneAny(o, d, tmax);
  if (hardOnly) { return select(1.0, 0.0, h0.x >= 0.0 || coneHard); }
  if (coneOver) { ${D(CONE_DBG.over)}return select(1.0, 0.0, h0.x >= 0.0 || coneHard); } // too crowded: hard (no extra traversal: shader size)
  // either half: the polar sum over the directions (their λ in coneLam), corrected; one call
  // of each (every call site of rtShadowV is a copy of all this: the shader's size)
  let blocked = h0.x >= 0.0;
  if (blocked) {
    // any listed box the ray goes through that alone covers the disc (its outline, seen along d,
    // deeper than the disc at its far end): umbra (not only the first one coneAny met)
    if (coneUmbra(o, d, tmax, k)) { ${D(CONE_DBG.umbra)}return 0.0; }
    ${D(CONE_DBG.blocked)}
  } else {
    // the SDF's least ratio per candidate; one whose own is >= 1 stays clear of the cone (its
    // spans start at λ >= k), so the polar march drops it: the list keeps the ones inside
    var h = 1.0;
    var kept = 0u;
    for (var i = 0u; i < coneN; i++) {
      let q = coneCand(coneList[i]);
      let r = coneNear(q, o, d, tmax, R);
      var hi = 1.0;
      if (r.x <= tmax) { hi = coneMin(q, o, d, r.x, r.y, k); }
      if (hi < 1.0) { coneList[kept] = coneList[i]; kept++; h = min(h, hi); }
    }
    coneN = kept;
    if (h >= 1.0) { return 1.0; }
    ${D(CONE_DBG.lit)}
  }
  return coneCorrect(conePolar(o, d, tmax, k, blocked), k, select(1.0, -1.0, blocked));
}`; };

// The variant's shadow function (and what it needs), after the tracer's RT_WGSL (rtShadow,
// traversal, safeDir, INF are defined there).
export function shadowWgsl(mode, budget = false, tris = false) {
  const body = mode === "rays" ? RAYS : mode === "contact" ? CONTACT : mode === "cone" || mode === CONE_DEBUG ? coneWgsl(mode === CONE_DEBUG, tris)
    : mode === DENOISE ? DENOISE_TRACE
    : `fn rtShadowV(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 { return rtShadow(o, d, tmax); }`;
  let wrap = budget ? BUDGET : NO_BUDGET;
  // denoise: the light's weight for its penumbra record (the local lights' width is their weighted mean)
  if (mode === DENOISE) wrap = wrap.replace(/(fn rtShadowL\([^{]*\{)/, "$1 dnW = w;");
  return `//@ engine/gpu/rtshadow.js (r_pt_shadows ${mode})\n${COMMON}\n${body}\n${wrap}\n`;
}
// The GLSL defines a variant compiles the shading library with: hybrid keeps the sun's
// shadow map (RT_SUN_MAP), contact records the sun's term (RT_CONTACT), denoise the sun's and
// the local lights' terms and visibilities (RT_DENOISE); the budget
// (r_pt_shadow_lights > 0: its own pipelines) RT_BUDGET.
export function shadowDefines(mode, budget = false) {
  return [...(mode === "hybrid" ? ["RT_SUN_MAP"] : mode === "contact" ? ["RT_CONTACT"] : mode === DENOISE ? ["RT_DENOISE"] : []), ...(budget ? ["RT_BUDGET"] : [])];
}

// ---- contact: the filter pass ----
// The trace wrote the colour (with the sun's hard shadow) into colIn, aux0 = (the sun's
// unshadowed term after fog: rgb, its hard visibility), aux1 = (octahedral normal, distance
// (0: sky / viewmodel: kept), penumbra width in pixels (0: lit)). Per pixel: the widest
// penumbra among the blocked pixels around it whose penumbra reaches it (and its own), then
// an edge-aware (normal, distance) blur of the visibility over that radius; the colour gets
// the sun's term times (blurred - hard).
export const CONTACT_WG = 8;
export const CONTACT_WGSL = `//@ engine/gpu/rtshadow.js (contact-hardening filter)
@group(0) @binding(0) var colIn: texture_2d<f32>;
@group(0) @binding(1) var aux0: texture_2d<f32>;
@group(0) @binding(2) var aux1: texture_2d<f32>;
@group(0) @binding(3) var outCol: texture_storage_2d<rgba8unorm, write>;
fn octDecode(e: vec2f) -> vec3f {
  var n = vec3f(e.x, 1.0 - abs(e.x) - abs(e.y), e.y);
  let t = max(-n.y, 0.0);
  n.x += select(t, -t, n.x >= 0.0); n.z += select(t, -t, n.z >= 0.0);
  return normalize(n);
}
@compute @workgroup_size(${CONTACT_WG}, ${CONTACT_WG})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2i(textureDimensions(colIn));
  let px = vec2i(gid.xy);
  if (px.x >= dims.x || px.y >= dims.y) { return; }
  let c = textureLoad(colIn, px, 0);
  let a0 = textureLoad(aux0, px, 0);
  let a1 = textureLoad(aux1, px, 0);
  if (a1.z <= 0.0 || dot(a0.rgb, a0.rgb) == 0.0) { textureStore(outCol, px, c); return; }
  let rot = 6.2831853 * fract(52.9829189 * fract(0.06711056 * f32(px.x) + 0.00583715 * f32(px.y)));
  var r = select(0.0, a1.w, a0.w < 0.5);
  for (var i = 0; i < ${CONTACT_SEARCH}; i++) {
    let s = sqrt((f32(i) + 0.5) / ${f(CONTACT_SEARCH)}); let an = f32(i) * ${f(GOLDEN_ANGLE)} + rot;
    let off = vec2f(cos(an), sin(an)) * s * ${f(CONTACT_MAX_PX)};
    let q = clamp(px + vec2i(round(off)), vec2i(0), dims - 1);
    let b0 = textureLoad(aux0, q, 0); let b1 = textureLoad(aux1, q, 0);
    if (b0.w < 0.5 && b1.w * 0.5 >= length(off)) { r = max(r, b1.w); }
  }
  r = min(r * 0.5, ${f(CONTACT_MAX_PX)}); // the radius: half the width, either side of the hard edge
  if (r < 0.75) { textureStore(outCol, px, c); return; }
  let n = octDecode(a1.xy);
  var sum = a0.w; var wsum = 1.0;
  for (var i = 0; i < ${CONTACT_TAPS}; i++) {
    let s = sqrt((f32(i) + 0.5) / ${f(CONTACT_TAPS)}); let an = f32(i) * ${f(GOLDEN_ANGLE)} + rot;
    let q = clamp(px + vec2i(round(vec2f(cos(an), sin(an)) * s * r)), vec2i(0), dims - 1);
    let b0 = textureLoad(aux0, q, 0); let b1 = textureLoad(aux1, q, 0);
    if (b1.z <= 0.0) { continue; }
    let w = pow(max(dot(n, octDecode(b1.xy)), 0.0), 8.0) * exp(-abs(b1.z - a1.z) / (0.02 * a1.z + 0.05));
    sum += w * b0.w; wsum += w;
  }
  textureStore(outCol, px, vec4f(c.rgb + a0.rgb * (sum / wsum - a0.w), c.a));
}
`;

// ---- denoise: a few rays per light, then an edge-aware filter of the shadow terms ----
// The trace casts r_pt_denoise_rays (2..8) rays per light over its disc (the Vogel spiral,
// each pixel's turned by Roberts' R2 mask and its radii shifted by interleaved gradient noise:
// a fixed seed, no clock, no history), and keeps the rays' mean blocker distance: the penumbra's
// width there (penumbraWidth, as PCSS sizes its kernel). It writes, besides the colour, per
// light group (the sun; the local lights: lamps + muzzle lights together) the unshadowed term
// as it reaches the pixel (rgb, after the emissive mix and fog) and its noisy visibility
// (single channel: the local group's is its shadowed sum's luminance over its unshadowed's),
// and per pixel the normal, the distance and each group's penumbra width in pixels.
// The filter then (DN_PASSES compute passes): per pixel and group the kernel's radius, the
// widest of its own and its neighbours' whose kernel reaches it (DN_KERNEL x the width, at
// most DN_MAX_PX); then a-trous passes of the 5x5 B3 spline at steps radius x 2^i / 14 (a
// pass whose step is under half a pixel leaves the pixel), each tap weighted by the normals'
// agreement and the depth's along the plane (the depth's own gradient: a floor at a grazing
// angle still blurs), never across a depth step; the last pass adds each group's
// term x (filtered - noisy visibility) to the colour. Not temporal (tk_54b5e9ea).
export const DENOISE = "denoise";
export const DENOISE_RAYS_MIN = 2, DENOISE_RAYS_MAX = 8, DENOISE_RAYS_DEF = 4;
export const DN_MAX_PX = 24, DN_KERNEL = 0.3, DN_MIN_PX = 2, DN_SEARCH = 12, DN_PASSES = 3, DN_WG = 8;
// the search's near ring (besides its spiral out to DN_MAX_PX): the 8 neighbours and 4 at 2 px,
// so a pixel all of whose rays happened to pass, beside one in a thin penumbra, is filtered too
export const DN_NEAR = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]];
// a pixel's kernel radius from its penumbra width (pixels; 0: no ray blocked there): at least
// DN_MIN_PX (a sub-pixel penumbra far away is still noisy on its edge pixels)
export const dnRadius = (px) => (px > 0 ? Math.max(px * DN_KERNEL, DN_MIN_PX) : 0);
export const DN_SEED = 0.5; // the R2 mask's offset (the pattern is fixed: no clock)
export const DN_NORMAL_POW = 32, DN_DEPTH_REL = 0.01;
const R2A = 0.7548776662466927, R2B = 0.5698402909980532;
const B3 = [1 / 16, 1 / 4, 3 / 8, 1 / 4, 1 / 16];
// A pixel's samples: [rotation 0..2π (R2), radial shift 0..1 (interleaved gradient noise)].
export function denoiseJitter(x, y) {
  const fr = (v) => v - Math.floor(v);
  return [2 * Math.PI * fr(DN_SEED + R2A * x + R2B * y), fr(52.9829189 * fr(0.06711056 * x + 0.00583715 * y))];
}
// Sample i of n: the Vogel spiral with every radius shifted by jit (0..1) within its ring.
export function jitteredDiscSample(i, n, rot, jit) {
  const r = Math.sqrt((i + jit) / n), a = i * GOLDEN_ANGLE + rot;
  return [r * Math.cos(a), r * Math.sin(a)];
}
export const denoiseRays = (n) => Math.max(DENOISE_RAYS_MIN, Math.min(DENOISE_RAYS_MAX, n | 0 || DENOISE_RAYS_DEF));
// a pass's step (pixels; 0: the pass leaves the pixel) for a kernel radius rr
export function dnStep(rr, pass) {
  const s = rr * (1 << pass) / 14;
  return s < 0.5 ? 0 : Math.max(1, Math.round(s));
}

// The filter's twin (the WGSL below, pass for pass). img: {W, H, dist (0: no hit: kept),
// n (3 per pixel, unit), groups: [{vis, px, u}]: per group the noisy visibility, the penumbra
// width in pixels, the unshadowed term's strength (0: the group doesn't light the pixel)}.
// Returns per group the filtered visibility (and the radii, for the tests).
export function denoiseFilter(img) {
  const { W, H, dist, n } = img, N = W * H;
  const valid = (x, y) => x >= 0 && y >= 0 && x < W && y < H && dist[y * W + x] > 0;
  const grad = (x, y) => { // the depth's slope per pixel along x and y: the smaller one-sided
    const d = dist[y * W + x], g = [0, 0];
    for (const [ax, dx, dy] of [[0, 1, 0], [1, 0, 1]]) {
      let best = Infinity;
      for (const s of [1, -1]) if (valid(x + dx * s, y + dy * s)) best = Math.min(best, Math.abs(dist[(y + dy * s) * W + x + dx * s] - d));
      g[ax] = best === Infinity ? 0 : best;
    }
    return g;
  };
  return img.groups.map((g) => {
    const rr = new Float32Array(N);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (!(dist[i] > 0) || !(g.u[i] > 0)) continue;
      const rot = pixelRotation(x, y);
      let r = dnRadius(g.px[i]);
      for (let k = 0; k < DN_SEARCH + DN_NEAR.length; k++) {
        let ox, oy;
        if (k < DN_SEARCH) {
          const s = Math.sqrt((k + 0.5) / DN_SEARCH), a = k * GOLDEN_ANGLE + rot;
          ox = Math.cos(a) * s * DN_MAX_PX; oy = Math.sin(a) * s * DN_MAX_PX;
        } else [ox, oy] = DN_NEAR[k - DN_SEARCH];
        const qx = Math.min(W - 1, Math.max(0, x + Math.round(ox))), qy = Math.min(H - 1, Math.max(0, y + Math.round(oy)));
        const rq = dnRadius(g.px[qy * W + qx]);
        if (rq >= Math.hypot(ox, oy)) r = Math.max(r, rq);
      }
      rr[i] = Math.min(r, DN_MAX_PX);
    }
    let v = Float32Array.from(g.vis);
    for (let pass = 0; pass < DN_PASSES; pass++) {
      const out = Float32Array.from(v);
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const i = y * W + x, st = dnStep(rr[i], pass);
        if (!st || !(dist[i] > 0)) continue;
        const d = dist[i], gr = grad(x, y), ni = [n[3 * i], n[3 * i + 1], n[3 * i + 2]];
        let sum = 0, ws = 0;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
          const qx = x + dx * st, qy = y + dy * st;
          if (!valid(qx, qy)) continue;
          const q = qy * W + qx;
          const nd = Math.max(0, ni[0] * n[3 * q] + ni[1] * n[3 * q + 1] + ni[2] * n[3 * q + 2]);
          const wz = Math.exp(-Math.abs(dist[q] - d) / (gr[0] * Math.abs(dx * st) + gr[1] * Math.abs(dy * st) + DN_DEPTH_REL * d));
          const w = B3[dx + 2] * B3[dy + 2] * nd ** DN_NORMAL_POW * wz;
          sum += w * v[q]; ws += w;
        }
        out[i] = ws > 0 ? sum / ws : v[i];
      }
      v = out;
    }
    return { vis: v, rr };
  });
}

// The trace's half (after the tracer's RT_WGSL: rtShadow, traceStat/traceDyn, safeDir, INF):
// rtShadowV casts the rays, records the penumbra width per group.
const DENOISE_TRACE = `var<private> dnJit: f32; // the pixel's radial shift (rtPixelBegin)
var<private> dnN: vec3f; // the shaded normal (rtDnBegin: light())
var<private> dnW: f32; // the light's weight (rtShadowL)
var<private> dnSunWidth: f32; // the sun's penumbra width (m); 0: no ray blocked
var<private> dnLocA: f32; var<private> dnLocB: f32; // the local lights': sum of weight x width, of weight
fn rtDnBegin(n: vec3f) { dnN = n; dnSunWidth = 0.0; dnLocA = 0.0; dnLocB = 0.0; }
fn rtShadowV(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  if (tmax <= 0.0) { return 1.0; }
  let hardOnly = kind < 0; // kind -1 (rtShadowL): one hard ray, any hit
  let k = select(rtLightTan(kind, tmax), 0.0, hardOnly);
  let n = select(clamp(rt.shadowRays, ${DENOISE_RAYS_MIN}u, ${DENOISE_RAYS_MAX}u), 1u, hardOnly);
  let b = rtAcross(d);
  var lit = 0.0; var tb = 0.0; var nb = 0.0;
  for (var i = 0u; i < n; i++) {
    let r = sqrt((f32(i) + dnJit) / f32(n));
    let a = f32(i) * ${f(GOLDEN_ANGLE)} + rtRot;
    let dir = normalize(d + k * r * (cos(a) * b[0] + sin(a) * b[1]));
    let inv = 1.0 / safeDir(dir);
    // any blocker (its distance sizes the penumbra): the traversal goes near child first, so the
    // first hit is mostly the nearest; nearest-hit cost 5% more on de_rackmount for the same image
    var t = traceStat(o, dir, inv, 0.0, tmax, true).x;
    if (rt.nDyn > 0u && t >= tmax) { let h = traceDyn(o, dir, inv, 0.0, tmax, true); if (h.y >= 0.0) { t = h.x; } }
    if (t < tmax) { tb += t; nb += 1.0; } else { lit += 1.0; }
  }
  if (!hardOnly && nb > 0.0) { // penumbraWidth at the rays' mean blocker distance
    let t = tb / nb;
    let ndl = max(dot(dnN, d), 0.1);
    if (kind == ${LIGHT_SUN}) { dnSunWidth = 2.0 * SUN_TAN * t / ndl; }
    else {
      let w = 2.0 * select(${f(MUZZLE_RADIUS)}, ${f(LAMP_RADIUS)}, kind == ${LIGHT_LAMP}) * t / max(tmax - t, 0.05) / ndl;
      dnLocA += dnW * w; dnLocB += dnW;
    }
  }
  return lit / f32(n);
}`;

// The entry's half (raytrace.js outWgsl): the pixel's samples and records reset, and its
// writes: colour, depth, aux0 (rgba32uint: the sun's term rgb + visibility, the local lights'
// term rgb + visibility, as f16 pairs), aux1 (rgba32uint: octahedral normal snorm16 x2, the
// distance (f32 bits; 0: no hit, or the viewmodel: kept), the penumbra widths in pixels (f16 x2)).
export const DENOISE_OUT = `fn rtPixelBegin(p: vec2u) {
  let x = f32(p.x); let y = f32(p.y);
  rtRot = 6.2831853 * fract(${f(DN_SEED)} + ${f(R2A)} * x + ${f(R2B)} * y);
  dnJit = fract(52.9829189 * fract(0.06711056 * x + 0.00583715 * y));
  gDnSun = vec3f(0.0); gDnSunV = 1.0; gDnLocU = vec3f(0.0); gDnLocV = 1.0;
  dnSunWidth = 0.0; dnLocA = 0.0; dnLocB = 0.0;
}
fn rtOctEncode(n: vec3f) -> vec2f {
  let s = abs(n.x) + abs(n.y) + abs(n.z);
  var e = vec2f(n.x, n.z) / s;
  if (n.y < 0.0) { e = (1.0 - abs(e.yx)) * select(vec2f(-1.0), vec2f(1.0), e >= vec2f(0.0)); }
  return e;
}
fn rtOut(px: vec2i, col: vec3f, depth: f32, n: vec3f, dist: f32) {
  textureStore(outCol, px, vec4f(col, 1.0));
  rtDepthOut(px, depth);
  let fp = max(dist * rt.spread, 1.0e-6);
  let ws = min(${f(4 * DN_MAX_PX)}, dnSunWidth / fp);
  let wl = min(${f(4 * DN_MAX_PX)}, select(0.0, dnLocA / max(dnLocB, 1.0e-20), dnLocB > 0.0) / fp);
  textureStore(outAux0, px, vec4u(pack2x16float(gDnSun.rg), pack2x16float(vec2f(gDnSun.b, gDnSunV)), pack2x16float(gDnLocU.rg), pack2x16float(vec2f(gDnLocU.b, gDnLocV))));
  textureStore(outAux1, px, vec4u(pack2x16snorm(rtOctEncode(n)), bitcast<u32>(select(0.0, dist, dist > 0.0 && dot(n, n) > 0.0)), pack2x16float(vec2f(ws, wl)), 0u));
}`;

// The filter's passes (denoiseFilter's twin). Pass 0: the radii (search) and the first a-trous
// step from the noisy visibilities (aux0) into work (rgba16float: sun vis, local vis, sun radius,
// local radius); pass 1: work -> work; the last: work -> the colour, plus each group's
// term x (filtered - noisy).
export function denoiseFilterWgsl(pass) {
  const last = pass === DN_PASSES - 1, first = pass === 0;
  const binds = [["aux0", "texture_2d<u32>"], ["aux1", "texture_2d<u32>"], ...(first ? [] : [["workIn", "texture_2d<f32>"]]), ...(last ? [["colIn", "texture_2d<f32>"], ["outCol", "texture_storage_2d<rgba8unorm, write>"]] : [["workOut", "texture_storage_2d<rgba16float, write>"]])];
  return `//@ engine/gpu/rtshadow.js (denoise filter, pass ${pass})
${binds.map(([n, t], i) => `@group(0) @binding(${i}) var ${n}: ${t};`).join("\n")}
const B3 = array<f32, 5>(${B3.map(f).join(", ")});
const DN_NEAR = array<vec2f, ${DN_NEAR.length}>(${DN_NEAR.map(([x, y]) => `vec2f(${f(x)}, ${f(y)})`).join(", ")});
fn dnRadius(px: vec2f) -> vec2f { return select(vec2f(0.0), max(px * ${f(DN_KERNEL)}, vec2f(${f(DN_MIN_PX)})), px > vec2f(0.0)); }
fn octDecode(e: vec2f) -> vec3f {
  var n = vec3f(e.x, 1.0 - abs(e.x) - abs(e.y), e.y);
  let t = max(-n.y, 0.0);
  n.x += select(t, -t, n.x >= 0.0); n.z += select(t, -t, n.z >= 0.0);
  return normalize(n);
}
fn distAt(q: vec2i) -> f32 { return bitcast<f32>(textureLoad(aux1, q, 0).y); }
// the depth's slope per pixel along x and y: the smaller one-sided difference to a hit
fn gradAt(p: vec2i, d: f32, dims: vec2i) -> vec2f {
  var g = vec2f(0.0);
  for (var ax = 0; ax < 2; ax++) {
    var best = ${f(1e30)};
    for (var s = -1; s <= 1; s += 2) {
      let q = p + select(vec2i(0, s), vec2i(s, 0), ax == 0);
      if (all(q >= vec2i(0)) && all(q < dims)) { let dq = distAt(q); if (dq > 0.0) { best = min(best, abs(dq - d)); } }
    }
    g[ax] = select(best, 0.0, best >= ${f(1e29)});
  }
  return g;
}
${first ? `fn visAt(q: vec2i, grp: i32) -> f32 { let a = textureLoad(aux0, q, 0); return unpack2x16float(select(a.w, a.y, grp == 0)).y; }`
    : `fn visAt(q: vec2i, grp: i32) -> f32 { let w = textureLoad(workIn, q, 0); return select(w.y, w.x, grp == 0); }`}
// one a-trous step (5x5 B3 at st pixels) of group grp's visibility around p
fn atrous(p: vec2i, grp: i32, st: i32, n: vec3f, d: f32, g: vec2f, dims: vec2i) -> f32 {
  var sum = 0.0; var ws = 0.0;
  for (var dy = -2; dy <= 2; dy++) {
    for (var dx = -2; dx <= 2; dx++) {
      let q = p + vec2i(dx, dy) * st;
      if (any(q < vec2i(0)) || any(q >= dims)) { continue; }
      let a1 = textureLoad(aux1, q, 0);
      let dq = bitcast<f32>(a1.y);
      if (dq <= 0.0) { continue; }
      let nd = max(dot(n, octDecode(unpack2x16snorm(a1.x))), 0.0);
      let wz = exp(-abs(dq - d) / (g.x * f32(abs(dx * st)) + g.y * f32(abs(dy * st)) + ${f(DN_DEPTH_REL)} * d));
      let w = B3[dx + 2] * B3[dy + 2] * pow(nd, ${f(DN_NORMAL_POW)}) * wz;
      sum += w * visAt(q, grp); ws += w;
    }
  }
  return select(visAt(p, grp), sum / ws, ws > 0.0);
}
fn dnStep(rr: f32) -> i32 {
  let s = rr * ${f(1 << pass)} / 14.0;
  return select(max(1, i32(round(s))), 0, s < 0.5);
}
@compute @workgroup_size(${DN_WG}, ${DN_WG})
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let dims = vec2i(textureDimensions(aux1));
  let p = vec2i(gid.xy);
  if (p.x >= dims.x || p.y >= dims.y) { return; }
  let a0 = textureLoad(aux0, p, 0);
  let a1 = textureLoad(aux1, p, 0);
  let d = bitcast<f32>(a1.y);
${first ? `  var rr = vec2f(0.0);
  if (d > 0.0) { // the radii: the widest kernel (own, or a neighbour's reaching here) of a group lighting the pixel
    let rot = 6.2831853 * fract(52.9829189 * fract(0.06711056 * f32(p.x) + 0.00583715 * f32(p.y)));
    let lit = vec2<bool>(dot(unpack2x16float(a0.x), vec2f(1.0)) + unpack2x16float(a0.y).x > 0.0, dot(unpack2x16float(a0.z), vec2f(1.0)) + unpack2x16float(a0.w).x > 0.0);
    rr = dnRadius(unpack2x16float(a1.z));
    for (var i = 0; i < ${DN_SEARCH + DN_NEAR.length}; i++) {
      var off: vec2f;
      if (i < ${DN_SEARCH}) {
        let s = sqrt((f32(i) + 0.5) / ${f(DN_SEARCH)}); let an = f32(i) * ${f(GOLDEN_ANGLE)} + rot;
        off = vec2f(cos(an), sin(an)) * s * ${f(DN_MAX_PX)};
      } else { off = DN_NEAR[i - ${DN_SEARCH}]; }
      let q = clamp(p + vec2i(round(off)), vec2i(0), dims - 1);
      let rq = dnRadius(unpack2x16float(textureLoad(aux1, q, 0).z));
      let l = length(off);
      rr = select(rr, max(rr, rq), rq >= vec2f(l));
    }
    rr = select(vec2f(0.0), min(rr, vec2f(${f(DN_MAX_PX)})), lit);
  }` : `  let w0 = textureLoad(workIn, p, 0);
  let rr = w0.zw;`}
  var v = vec2f(visAt(p, 0), visAt(p, 1));
  if (d > 0.0 && max(rr.x, rr.y) * ${f(1 << pass)} / 14.0 >= 0.5) {
    let n = octDecode(unpack2x16snorm(a1.x));
    let g = gradAt(p, d, dims);
    for (var grp = 0; grp < 2; grp++) {
      let st = dnStep(rr[grp]);
      if (st > 0) { v[grp] = atrous(p, grp, st, n, d, g, dims); }
    }
  }
${last ? `  let c = textureLoad(colIn, p, 0);
  let s0 = unpack2x16float(a0.x); let s1 = unpack2x16float(a0.y);
  let l0 = unpack2x16float(a0.z); let l1 = unpack2x16float(a0.w);
  let fix = vec3f(s0, s1.x) * (v.x - s1.y) + vec3f(l0, l1.x) * (v.y - l1.y);
  textureStore(outCol, p, vec4f(c.rgb + select(vec3f(0.0), fix, d > 0.0), c.a));`
    : `  textureStore(workOut, p, vec4f(v, rr));`}
}
`;
}
