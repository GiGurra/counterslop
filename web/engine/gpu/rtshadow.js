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
//
// Every variant sees the same light sizes (below), so they compare.
import { BOX_VEC4, DYN_VEC4, FLAG_LID, FLAG_NO_SHADOW } from "../bvh.js";

export const PT_SHADOWS = ["hard", "rays", "contact", "cone", "hybrid"];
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
// A wedge: its box intersected with the slope's half space (bvh.js slopePlane: inside
// where n.p <= c). max() of the two is exact inside and a lower bound outside (a slightly
// darker penumbra off the slope's edges); it stays convex.
export function sdWedge(p, b, plane) {
  const s = sdBox(p, b.min, b.max);
  if (!plane) return s;
  return Math.max(s, plane.n[0] * p[0] + plane.n[1] * p[1] + plane.n[2] * p[2] - plane.c);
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
  const f = (t) => sd([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]) / (t * k);
  const g = 0.618034;
  let a = t0, b = t1, c = b - g * (b - a), e = a + g * (b - a), fc = f(c), fe = f(e);
  for (let i = 0; i < CONE_ITERS; i++) {
    if (fc < fe) { b = e; e = c; fe = fc; c = b - g * (b - a); fc = f(c); } else { a = c; c = e; fc = fe; e = a + g * (b - a); fe = f(e); }
  }
  return Math.min(fc, fe, f(t0), f(t1));
}
// Where the ray goes through a box the SDF can't say how deep in its shadow it is (inside,
// it is bounded by half the box's thickness: a thin wall would leak light). There the
// measure is the ray's distance to the box's silhouette seen along d: the projection of a
// convex polytope is a convex polygon whose sides are ⊥ cross(d, e) for its edge
// directions e, so the distance from inside to its boundary is the least over those of
// (support - m.o). The box's own corners (a wedge: those inside its slope plane) give the
// support; its edges: the axes, and a wedge's slope.
export function silhouetteDepth(o, d, b) {
  const edges = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const pl = b.plane;
  if (pl) edges.push(cross(pl.n, b.ramp <= 2 ? [0, 0, 1] : [1, 0, 0]));
  const verts = [];
  for (let c = 0; c < 8; c++) {
    const v = [c & 1 ? b.max[0] : b.min[0], c & 2 ? b.max[1] : b.min[1], c & 4 ? b.max[2] : b.min[2]];
    if (!pl || pl.n[0] * v[0] + pl.n[1] * v[1] + pl.n[2] * v[2] <= pl.c + 1e-4) verts.push(v);
  }
  let best = Infinity;
  for (const e of edges) {
    const m0 = cross(d, e), l = Math.hypot(m0[0], m0[1], m0[2]);
    if (l < 1e-6) continue;
    const m = m0.map((x) => x / l), p = m[0] * o[0] + m[1] * o[1] + m[2] * o[2];
    let hi = -Infinity, lo = Infinity;
    for (const v of verts) { const q = m[0] * v[0] + m[1] * v[1] + m[2] * v[2]; hi = Math.max(hi, q); lo = Math.min(lo, q); }
    best = Math.min(best, hi - p, p - lo);
  }
  return best;
}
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
// grown by the cone's radius). Per box: missed by the ray, the least sd / (t k) along
// it; hit (at t), -silhouetteDepth / (t k). A box the ray starts inside is skipped (as a
// hard ray).
export const CONE_TMIN = 1e-3;
export function coneShadow(o, d, tmax, k, boxes) {
  const tc = Math.min(tmax, CONE_FAR), R = k * tc;
  let h = 1;
  for (const b of boxes) {
    const sd = (p) => sdWedge(p, b, b.plane);
    if (sd(o) < 0) continue;
    const hit = hardHit(o, d, b, tmax);
    if (hit !== null) {
      h = Math.min(h, -silhouetteDepth(o, d, b) / (Math.max(hit, CONE_TMIN) * k));
      if (h <= -1) break;
      continue;
    }
    const r = slab(o, d, b.min.map((v) => v - R), b.max.map((v) => v + R), CONE_TMIN, tmax);
    if (!r) continue;
    h = Math.min(h, minRatio(sd, o, d, r[0], r[1], k));
    if (h <= -1) break;
  }
  return coneVisibility(h);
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

const RAYS = `fn rtShadowL(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  if (tmax <= 0.0) { return 1.0; }
  let k = rtLightTan(kind, tmax);
  let n = clamp(rt.shadowRays, 1u, ${MAX_SHADOW_RAYS}u);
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
fn rtShadowL(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  if (kind != ${LIGHT_SUN}) { return rtShadow(o, d, tmax); }
  rtSunD = d;
  let inv = 1.0 / safeDir(d);
  var t = traceStat(o, d, inv, 0.0, tmax, false).x;
  if (rt.nDyn > 0u) { let h = traceDyn(o, d, inv, 0.0, min(t, tmax), true); if (h.y >= 0.0) { t = min(t, h.x); } }
  if (t < tmax) { rtSunT = t; return 0.0; }
  return 1.0;
}`;

// cone: a walk of each BVH keeping min(sd / (t k)) over the primitives whose box, grown by
// the cone's radius, the ray passes; the nodes grown the same.
function coneWalk(suffix, N, P, sdOf) {
  return `fn cone${suffix}(o: vec3f, d: vec3f, inv: vec3f, tmax: f32, k: f32, R: f32, h0: f32) -> f32 {
  var h = h0;
  if (arrayLength(&${N}) < 2u || (${N}[1].w == 0.0 && ${N}[0].w == 0.0)) { return h; }
  var stack: array<u32, 48>;
  var sp = 0u;
  var ni = 0u;
  loop {
    let a = ${N}[ni * 2u]; let b = ${N}[ni * 2u + 1u];
    if (coneSlab(a.xyz - R, b.xyz + R, o, inv, tmax).x <= tmax) {
      let cnt = u32(b.w);
      if (cnt > 0u) {
        let first = u32(a.w);
        for (var j = first; j < first + cnt; j++) {
          h = min(h, ${sdOf}(j, o, d, inv, tmax, k, R));
          if (h <= -1.0) { return h; }
        }
      } else if (sp < 47u) {
        let l = u32(a.w);
        stack[sp] = l + 1u; sp++;
        ni = l;
        continue;
      }
    }
    if (sp == 0u) { break; }
    sp--;
    ni = stack[sp];
  }
  return h;
}`;
}
const CONE = `const CONE_FAR = ${f(CONE_FAR)};
// t range of the ray inside [lo, hi] within [CONE_TMIN, tmax] (x > tmax: none)
fn coneSlab(lo: vec3f, hi: vec3f, o: vec3f, inv: vec3f, tmax: f32) -> vec2f {
  let t0 = (lo - o) * inv; let t1 = (hi - o) * inv;
  let tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), max(min(t0.z, t1.z), ${f(CONE_TMIN)}));
  let tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), min(max(t0.z, t1.z), tmax));
  return select(vec2f(INF, 0.0), vec2f(tn, tf), tn <= tf);
}
fn sdAabb(p: vec3f, lo: vec3f, hi: vec3f) -> f32 {
  let q = abs(p - (lo + hi) * 0.5) - (hi - lo) * 0.5;
  return length(max(q, vec3f(0.0))) + min(max(max(q.x, q.y), q.z), 0.0);
}
fn sdMapBox(p: vec3f, a: vec4f, b: vec4f, pl: vec4f) -> f32 {
  let s = sdAabb(p, a.xyz, b.xyz);
  return select(s, max(s, dot(pl.xyz, p) - pl.w), b.w > 0.0);
}
// a solid: its unit cube through the rows (world -> cube), each axis back in metres
fn sdSolid(p: vec3f, r0: vec4f, r1: vec4f, r2: vec4f, sc: vec3f) -> f32 {
  let l = vec3f(dot(r0.xyz, p) + r0.w, dot(r1.xyz, p) + r1.w, dot(r2.xyz, p) + r2.w);
  let q = (abs(l) - 0.5) * sc;
  return length(max(q, vec3f(0.0))) + min(max(max(q.x, q.y), q.z), 0.0);
}
// the golden-section search of minRatio (rtshadow.js) over [t0, t1]
${["Map", "Solid"].map((s) => `fn coneMin${s}(o: vec3f, d: vec3f, t0: f32, t1: f32, k: f32, ${s === "Map" ? "a: vec4f, b: vec4f, pl: vec4f" : "r0: vec4f, r1: vec4f, r2: vec4f, sc: vec3f"}) -> f32 {
  let g = 0.618034;
  var lo = t0; var hi = t1;
  var c = hi - g * (hi - lo); var e = lo + g * (hi - lo);
  var fc = sd${s === "Map" ? "MapBox(o + d * c, a, b, pl)" : "Solid(o + d * c, r0, r1, r2, sc)"} / (c * k);
  var fe = sd${s === "Map" ? "MapBox(o + d * e, a, b, pl)" : "Solid(o + d * e, r0, r1, r2, sc)"} / (e * k);
  for (var i = 0; i < ${CONE_ITERS}; i++) {
    if (fc < fe) { hi = e; e = c; fe = fc; c = hi - g * (hi - lo); fc = sd${s === "Map" ? "MapBox(o + d * c, a, b, pl)" : "Solid(o + d * c, r0, r1, r2, sc)"} / (c * k); }
    else { lo = c; c = e; fc = fe; e = lo + g * (hi - lo); fe = sd${s === "Map" ? "MapBox(o + d * e, a, b, pl)" : "Solid(o + d * e, r0, r1, r2, sc)"} / (e * k); }
  }
  let f0 = sd${s === "Map" ? "MapBox(o + d * t0, a, b, pl)" : "Solid(o + d * t0, r0, r1, r2, sc)"} / (t0 * k);
  let f1 = sd${s === "Map" ? "MapBox(o + d * t1, a, b, pl)" : "Solid(o + d * t1, r0, r1, r2, sc)"} / (t1 * k);
  return min(min(fc, fe), min(f0, f1));
}`).join("\n")}
// silhouetteDepth (rtshadow.js): a map box or wedge, a solid (centre and half axes from its rows)
fn coneDepthMap(o: vec3f, d: vec3f, a: vec4f, b: vec4f, pl: vec4f) -> f32 {
  var e = array<vec3f, 4>(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), vec3f(0.0));
  let wedge = b.w > 0.0;
  if (wedge) { e[3] = cross(pl.xyz, select(vec3f(1.0, 0.0, 0.0), vec3f(0.0, 0.0, 1.0), b.w < 2.5)); }
  var best = INF;
  for (var i = 0; i < select(3, 4, wedge); i++) {
    let m0 = cross(d, e[i]);
    let l = length(m0);
    if (l < 1.0e-6) { continue; }
    let m = m0 / l;
    var hi = -INF; var lo = INF;
    for (var c = 0u; c < 8u; c++) {
      let v = select(a.xyz, b.xyz, vec3<bool>((c & 1u) != 0u, (c & 2u) != 0u, (c & 4u) != 0u));
      if (wedge && dot(pl.xyz, v) > pl.w + 1.0e-4) { continue; }
      let q = dot(m, v);
      hi = max(hi, q); lo = min(lo, q);
    }
    let p = dot(m, o);
    best = min(best, min(hi - p, p - lo));
  }
  return best;
}
fn coneDepthSolid(o: vec3f, d: vec3f, r0: vec4f, r1: vec4f, r2: vec4f) -> f32 {
  let det = dot(r0.xyz, cross(r1.xyz, r2.xyz));
  let A = mat3x3f(cross(r1.xyz, r2.xyz) / det, cross(r2.xyz, r0.xyz) / det, cross(r0.xyz, r1.xyz) / det);
  let c = -(A * vec3f(r0.w, r1.w, r2.w));
  var best = INF;
  for (var i = 0; i < 3; i++) {
    let m0 = cross(d, A[i]);
    let l = length(m0);
    if (l < 1.0e-9) { continue; }
    let m = m0 / l;
    let sup = 0.5 * (abs(dot(m, A[0])) + abs(dot(m, A[1])) + abs(dot(m, A[2])));
    best = min(best, sup - abs(dot(m, o - c)));
  }
  return best;
}
fn coneStatPrim(j: u32, o: vec3f, d: vec3f, inv: vec3f, tmax: f32, k: f32, R: f32) -> f32 {
  let base = j * ${BOX_VEC4}u;
  if (rt.cut != 0u && (u32(sPrims[base + 3u].w) & ${FLAG_LID}u) != 0u) { return 1.0; }
  let a = sPrims[base]; let b = sPrims[base + 1u]; let pl = sPrims[base + 2u];
  if (sdMapBox(o, a, b, pl) < 0.0) { return 1.0; }
  let th = boxHit(a, b, pl, o, d, inv, ${f(CONE_TMIN)}, tmax).t;
  if (th < INF) { return -coneDepthMap(o, d, a, b, pl) / (th * k); }
  let r = coneSlab(a.xyz - R, b.xyz + R, o, inv, tmax);
  if (r.x > tmax) { return 1.0; }
  return coneMinMap(o, d, r.x, r.y, k, a, b, pl);
}
fn coneDynPrim(j: u32, o: vec3f, d: vec3f, inv: vec3f, tmax: f32, k: f32, R: f32) -> f32 {
  let base = j * ${DYN_VEC4}u;
  let fl = dPrims[base + 4u];
  if ((u32(fl.x) & ${FLAG_NO_SHADOW}u) != 0u) { return 1.0; }
  let r0 = dPrims[base]; let r1 = dPrims[base + 1u]; let r2 = dPrims[base + 2u];
  if (fl.y == 0.0) {
    if (sdMapBox(o, r0, r1, r2) < 0.0) { return 1.0; }
    let th = boxHit(r0, r1, r2, o, d, inv, ${f(CONE_TMIN)}, tmax).t;
    if (th < INF) { return -coneDepthMap(o, d, r0, r1, r2) / (th * k); }
    let r = coneSlab(r0.xyz - R, r1.xyz + R, o, inv, tmax);
    if (r.x > tmax) { return 1.0; }
    return coneMinMap(o, d, r.x, r.y, k, r0, r1, r2);
  }
  let l2 = vec3f(dot(r0.xyz, r0.xyz), dot(r1.xyz, r1.xyz), dot(r2.xyz, r2.xyz));
  if (min(min(l2.x, l2.y), l2.z) < 1.0e-12) { return 1.0; }
  let sc = 1.0 / sqrt(l2);
  if (sdSolid(o, r0, r1, r2, sc) < 0.0) { return 1.0; }
  let th = solidHit(base, o, d, ${f(CONE_TMIN)}, tmax).t;
  if (th < INF) { return -coneDepthSolid(o, d, r0, r1, r2) / (th * k); }
  // the t range where the ray is within R of the solid: of its local cube grown by R per axis
  let lo = vec3f(dot(r0.xyz, o) + r0.w, dot(r1.xyz, o) + r1.w, dot(r2.xyz, o) + r2.w);
  let ld = vec3f(dot(r0.xyz, d), dot(r1.xyz, d), dot(r2.xyz, d));
  let g = vec3f(0.5) + R / sc;
  let r = coneSlab(-g, g, lo, 1.0 / safeDir(ld), tmax);
  if (r.x > tmax) { return 1.0; }
  return coneMinSolid(o, d, r.x, r.y, k, r0, r1, r2, sc);
}
${coneWalk("Stat", "sNodes", "sPrims", "coneStatPrim")}
${coneWalk("Dyn", "dNodes", "dPrims", "coneDynPrim")}
fn coneVis(h: f32) -> f32 {
  let x = clamp(h, -1.0, 1.0);
  return 1.0 - (acos(x) - x * sqrt(1.0 - x * x)) / 3.14159265;
}
fn rtShadowL(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 {
  if (tmax <= 0.0) { return 1.0; }
  let k = rtLightTan(kind, tmax);
  let R = k * min(tmax, CONE_FAR);
  let inv = 1.0 / safeDir(d);
  var h = coneStat(o, d, inv, tmax, k, R, 1.0);
  if (h > -1.0 && rt.nDyn > 0u) { h = coneDyn(o, d, inv, tmax, k, R, h); }
  return coneVis(h);
}`;

// The variant's shadow function (and what it needs), after the tracer's RT_WGSL (rtShadow,
// traversal, safeDir, INF are defined there).
export function shadowWgsl(mode) {
  const body = mode === "rays" ? RAYS : mode === "contact" ? CONTACT : mode === "cone" ? CONE
    : `fn rtShadowL(o: vec3f, d: vec3f, tmax: f32, kind: i32) -> f32 { return rtShadow(o, d, tmax); }`;
  return `//@ engine/gpu/rtshadow.js (r_pt_shadows ${mode})\n${COMMON}\n${body}\n`;
}
// The GLSL defines a variant compiles the shading library with: hybrid keeps the sun's
// shadow map (RT_SUN_MAP), contact records the sun's term (RT_CONTACT).
export function shadowDefines(mode) {
  return mode === "hybrid" ? ["RT_SUN_MAP"] : mode === "contact" ? ["RT_CONTACT"] : [];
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
