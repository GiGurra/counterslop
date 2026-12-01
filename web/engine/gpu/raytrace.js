// The ray tracer (r_renderer pathtrace, docs/raytrace.md), phase 1: a compute pass on the
// WebGPU backend (engine/gpu/renderer.js runs it in place of its raster scene pass) that
// casts one primary ray per pixel through a BVH of the map's boxes, wedges and road
// triangles (built once per map) and one of the frame's dynamic boxes (players' parts, movers, cars: rebuilt every
// frame), shades the hit with the same materials and lighting as the raster (engine/shaders.js
// rtLibrary, translated by wgsl.js's compute option) with shadow rays for the sun, the map's
// lamps and the dynamic (muzzle) lights; ambient and sky visibility stay the light grid's.
// It writes the colour and a depth the raster passes after it test against (decals, casings,
// see-through solids are drawn over it by the raster programs), then the post pass.
//
// Derivatives: compute has no pixel quads, so fwidth comes from ray differentials. The
// primary ray of pixel p is D = fwd + x*right + y*up (unnormalised); its neighbours differ
// by dDx = right*2/W, dDy = up*2/H, and where D hits a plane at t the hit moves by
// t*(dD - dot(dD, n)/dot(D, n) * D) (bvh.js hitDifferential). Materials that reach fwidth
// (wgsl.js fwidthCounts) run at those two neighbouring points first, recording each fwidth
// argument, then for real with GL's definitions (r_pt_aa 1); r_pt_aa 0, or a pixel whose
// runs took different paths, uses the ray cone's width t*spread/|cos| (bvh.js coneWidth).
// The cone (width, spread) is per-ray state for later bounce phases to grow.
//
// Casings (r_casing_shadows) are in the dynamic BVH as oriented boxes only shadow rays hit
// (FLAG_SHADOW_ONLY): they shadow the traced scene; their prisms are still the raster's.
// Not in phase 1 (docs/raytrace.md): bounces / GI, temporal accumulation, traced
// decals / casings / see-through solids, the lamps' and muzzle lights' shadows on them.
import { gridBuild, GRID_BUILDS } from "../grid.js";
import { bvhBuild, BVH_BUILDS, packStatBox, packTri, packDynBox, packSolid, solidBounds, STAT_VEC4, DYN_VEC4, FLAG_LID, FLAG_NO_SHADOW, FLAG_SHADOW_ONLY, TRI_SLACK } from "../bvh.js";
import { roadHulls, roadMesh } from "../roadmesh.js";
import { bitMatrix } from "../instanced.js";
import { rtLibrary, RT_ROOTS } from "../shaders.js";
import { fwidthCounts, DERIV_SLOTS } from "./wgsl.js";
import { drawnMoverParts, replacedByMover } from "../movers.js";
import { splitCut } from "../boxmesh.js";
import { shadowWgsl, shadowDefines, SUN_TAN, CONTACT_MAX_PX, CONE_DEBUG, CONE_DBG_TINT, DENOISE, DENOISE_OUT } from "./rtshadow.js";

export const RT_WG = 8; // workgroup side

// The static structure's choices (r_pt_accel): bvh.js's builds (one traversal) and grid.js's
// (one walk); the dynamic one's (r_pt_accel_dyn): the SAH BVH or the uniform grid.
export const PT_ACCELS = [...BVH_BUILDS, ...GRID_BUILDS];
export const PT_ACCELS_DYN = ["sah", "grid"];
export const BVH_WALK = { stat: "bvh", dyn: "bvh" };
export const walkOf = (accel) => (GRID_BUILDS.includes(accel) ? "grid" : "bvh");
// The cone shadow collects its boxes through the BVHs' nodes (rtshadow.js coneWalk): with the
// cone, a grid choice is built as the SAH BVH instead.
export const accelFor = (accel, mode) => (walkOf(accel) === "grid" && (mode === "cone" || mode === "cone-debug") ? "sah" : accel);

const STACK = 48;
const FAR = 400; // the raster's far plane

// The RT uniform block (group 2 binding 0): its layout, packed by rtUniforms.
//   eye, W | fwd, H | right (x tanX), spread | up (x tanY), aa | vp (mat4) |
//   cut (1: skip lid boxes), ovN, ovBase, underwater | ovRect (px: x0 y0 x1 y1) | fog colour, nDyn |
//   shadowRays (r_pt_shadow_rays: the rays variant's per light), dbgKinds (r_pt_shadow_debug: the
//   light kinds the cone's debug view shows, a bit per kind), shadowLights (r_pt_shadow_lights: the
//   budget, 0 all), shadowRest (r_pt_shadow_rest: the lights past it, 0 unshadowed, 1 hard)
const RT_STRUCT = `struct RT {
  eye: vec3f, W: f32,
  fwd: vec3f, H: f32,
  right: vec3f, spread: f32,
  up: vec3f, aa: i32,
  vp: mat4x4f,
  cut: u32, ovN: u32, ovBase: u32, underwater: u32,
  ovRect: vec4f,
  fogCol: vec3f, nDyn: u32,
  shadowRays: u32, dbgKinds: u32, shadowLights: u32, shadowRest: u32,
}`;
export const RT_UNIFORM_BYTES = 16 * 4 + 64 + 16 + 16 + 16 + 16;

// The triangles' ray test (WGSL: rtWgsl's and the cone's, with tris only).
const TRI_HIT = `// A triangle (bvh.js packTri, rayTri: Möller-Trumbore, both sides): (t, u, v), the
// barycentrics of v1 and v2; t INF: a miss, or not in (tmin, tmax).
fn triHit(v0: vec3f, v1: vec3f, v2: vec3f, o: vec3f, d: vec3f, tmin: f32, tmax: f32) -> vec3f {
  let e1 = v1 - v0; let e2 = v2 - v0;
  let pv = cross(d, e2);
  let det = dot(e1, pv);
  if (abs(det) < 1.0e-12) { return vec3f(INF, 0.0, 0.0); }
  let id = 1.0 / det;
  let tv = o - v0;
  let u = dot(tv, pv) * id;
  if (u < -${TRI_SLACK} || u > 1.0 + ${TRI_SLACK}) { return vec3f(INF, 0.0, 0.0); }
  let qv = cross(tv, e1);
  let v = dot(d, qv) * id;
  if (v < -${TRI_SLACK} || u + v > 1.0 + ${TRI_SLACK}) { return vec3f(INF, 0.0, 0.0); }
  let t = dot(e2, qv) * id;
  if (t <= tmin || t >= tmax) { return vec3f(INF, 0.0, 0.0); }
  return vec3f(t, u, v);
}
`;

// A traversal of one BVH (nodes N, records P of `stride` vec4) as WGSL, named suffix:
// trace<suffix>(o, d, inv, tmin, tmax, anyHit) -> vec2f(t, record or -1). heat (the
// heatmap's pipelines, r_pt_accel_debug): counts its node box tests and primitive tests
// into rtHeat<suffix> (x nodes, y primitives), as bvh.js trace's steps.
function traversal(suffix, N, P, test, heat = false) {
  const c = (what) => (heat ? ` rtHeat${suffix}.${what};` : "");
  return `fn trace${suffix}(o: vec3f, d: vec3f, inv: vec3f, tmin: f32, tmax: f32, anyHit: bool) -> vec2f {
  var best = tmax;
  var bi = -1.0;
  if (arrayLength(&${N}) < 2u || (${N}[1].w == 0.0 && ${N}[0].w == 0.0)) { return vec2f(best, bi); }
  ${heat ? `rtHeat${suffix}.x += 1u;\n  ` : ""}if (nodeT(${N}[0], ${N}[1], o, inv, best) >= best) { return vec2f(best, bi); }
  var stack: array<vec2f, ${STACK}>;
  var sp = 0u;
  var ni = 0u;
  loop {
    let b = ${N}[ni * 2u + 1u];
    let cnt = u32(b.w);
    if (cnt > 0u) {
      let first = u32(${N}[ni * 2u].w);
      for (var k = first; k < first + cnt; k++) {${c("y += 1u")}
        let t = ${test}(k, o, d, inv, tmin, best, anyHit);
        if (t < best) {
          best = t; bi = f32(k);
          if (anyHit) { return vec2f(best, bi); }
        }
      }
    } else {
      let l = u32(${N}[ni * 2u].w);${c("x += 2u")}
      let tl = nodeT(${N}[l * 2u], ${N}[l * 2u + 1u], o, inv, best);
      let tr = nodeT(${N}[l * 2u + 2u], ${N}[l * 2u + 3u], o, inv, best);
      if (tl < best && tr < best) {
        if (sp < ${STACK}u) {
          if (tl <= tr) { stack[sp] = vec2f(f32(l + 1u), tr); ni = l; } else { stack[sp] = vec2f(f32(l), tl); ni = l + 1u; }
          sp++;
        } else { ni = select(l + 1u, l, tl <= tr); }
        continue;
      }
      if (tl < best) { ni = l; continue; }
      if (tr < best) { ni = l + 1u; continue; }
    }
    var found = false;
    loop {
      if (sp == 0u) { break; }
      sp--;
      if (stack[sp].y < best) { ni = u32(stack[sp].x); found = true; break; }
    }
    if (!found) { break; }
  }
  return vec2f(best, bi);
}`;
}

// A walk through a grid (engine/grid.js: the uniform grid or the two-level one, nodes N) as
// WGSL, named suffix: trace<suffix>(o, d, inv, tmin, tmax, anyHit) -> vec2f(t, record or -1),
// as traversal's. grid.js gridTrace is its twin: the same cells in the same order (a 3D-DDA;
// in a cell holding a sub-grid, a DDA through that from where the ray enters the cell to
// where it leaves it), the same tests and counts; it stops after the cell the best hit is in.
function gridTraversal(suffix, N, test, heat = false) {
  const c = (what) => (heat ? ` rtHeat${suffix}.${what};` : "");
  return `fn trace${suffix}(o: vec3f, d: vec3f, inv: vec3f, tmin: f32, tmax: f32, anyHit: bool) -> vec2f {
  var best = tmax;
  var bi = -1.0;
  let h0 = ${N}[0]; let h1 = ${N}[1]; let h2 = ${N}[2];
  let lo = h0.xyz; let cs = h1.xyz;
  let res = vec3i(i32(h0.w), i32(h1.w), i32(h2.x));
  let cellsAt = u32(h2.y); let listAt = u32(h2.z);${heat ? `\n  rtHeat${suffix}.x += 1u;` : ""}
  let g0 = (lo - o) * inv;
  let g1 = (lo + cs * vec3f(res) - o) * inv;
  let t0 = max(max(max(min(g0.x, g1.x), min(g0.y, g1.y)), min(g0.z, g1.z)), 0.0);
  let tEnd = min(min(min(max(g0.x, g1.x), max(g0.y, g1.y)), max(g0.z, g1.z)), tmax);
  if (t0 > tEnd) { return vec2f(best, bi); }
  let stp = select(vec3i(-1), vec3i(1), d >= vec3f(0.0));
  let up = select(vec3f(0.0), vec3f(1.0), d >= vec3f(0.0));
  // the top DDA
  var tc = clamp(vec3i(floor((o + d * t0 - lo) / cs)), vec3i(0), res - 1);
  var tNext = (lo + (vec3f(tc) + up) * cs - o) * inv;
  let tDel = cs * abs(inv);
  var tIn = t0;
  // the sub-grid's (inSub: walking one)
  var inSub = false;
  var sc = vec3i(0); var sNext = vec3f(0.0); var sDel = vec3f(0.0); var sRes = vec3i(1); var sAt = 0u; var sEnd = 0.0;
  loop {
    var ci: i32; var at: u32;
    if (inSub) { ci = sc.x + sRes.x * (sc.y + sRes.y * sc.z); at = sAt; } else { ci = tc.x + res.x * (tc.y + res.y * tc.z); at = cellsAt; }
    let pair = ${N}[at + u32(ci) / 2u];
    let fc = select(pair.xy, pair.zw, (ci & 1) == 1);${c("x += 1u")}
    if (!inSub && fc.y < 0.0) { // a sub-grid over this cell: walk it from tIn to the cell's exit
      let sh = ${N}[u32(fc.x)];
      sRes = vec3i(i32(sh.x), i32(sh.y), i32(sh.z)); sAt = u32(sh.w);
      let scs = cs / vec3f(sRes);
      let slo = lo + vec3f(tc) * cs;
      sc = clamp(vec3i(floor((o + d * tIn - slo) / scs)), vec3i(0), sRes - 1);
      sNext = (slo + (vec3f(sc) + up) * scs - o) * inv;
      sDel = scs * abs(inv);
      sEnd = min(min(tNext.x, tNext.y), tNext.z);
      inSub = true;
      continue;
    }
    let first = u32(fc.x);
    let cnt = u32(fc.y);
    for (var j = 0u; j < cnt; j++) {${c("y += 1u")}
      let li = first + j;
      let k = u32(${N}[listAt + li / 4u][li & 3u]);
      let t = ${test}(k, o, d, inv, tmin, best, anyHit);
      if (t < best) {
        best = t; bi = f32(k);
        if (anyHit) { return vec2f(best, bi); }
      }
    }
    if (inSub) {
      let sx = min(min(sNext.x, sNext.y), sNext.z);
      if (best <= sx) { break; }
      if (sx < sEnd) {
        let a = select(select(2, 1, sNext.y < sNext.z), select(2, 0, sNext.x < sNext.z), sNext.x < sNext.y);
        sc[a] += stp[a]; sNext[a] += sDel[a];
        if (sc[a] >= 0 && sc[a] < sRes[a]) { continue; }
      }
      inSub = false;
    }
    let tx = min(min(tNext.x, tNext.y), tNext.z);
    if (best <= tx || tx >= min(tEnd, best)) { break; }
    let a = select(select(2, 1, tNext.y < tNext.z), select(2, 0, tNext.x < tNext.z), tNext.x < tNext.y);
    tIn = tNext[a];
    tc[a] += stp[a]; tNext[a] += tDel[a];
    if (tc[a] < 0 || tc[a] >= res[a]) { break; }
  }
  return vec2f(best, bi);
}`;
}

// The tracer's WGSL for a shadow variant (r_pt_shadows: engine/gpu/rtshadow.js).
// heat: the traversal heatmap (r_pt_accel_debug 1..ACCEL_DEBUG_MAX: its own pipelines, HEAT_WGSL);
// 0 leaves the WGSL as it was without it.
// walk: how the static and the dynamic structure are walked ({stat, dyn}: "bvh", or "grid" for
// both grids, accelWalk): the BVH by default.
// tris: the static structure holds triangles (a map's roads: buildStatic's tris > 0); without,
// the WGSL is the boxes' alone (SwiftShader's compiler has a size it crashes past: lab_lights'
// lamps are near it).
export const rtWgsl = (mode = "hard", budget = false, heat = 0, walk = BVH_WALK, tris = false) => `//@ engine/gpu/raytrace.js (hand-written: rays, traversal, the entry point)
${RT_STRUCT}
@group(2) @binding(0) var<uniform> rt: RT;
@group(2) @binding(1) var<storage, read> sNodes: array<vec4f>;
@group(2) @binding(2) var<storage, read> sPrims: array<vec4f>;
@group(2) @binding(3) var<storage, read> dNodes: array<vec4f>;
@group(2) @binding(4) var<storage, read> dPrims: array<vec4f>;
@group(2) @binding(5) var outCol: texture_storage_2d<rgba8unorm, write>;
@group(2) @binding(6) var outDepth: texture_storage_2d<rg32float, write>; // depth, the overlays' visibility (rtVisCode)
@group(2) @binding(7) var<storage, read_write> rtStats: array<atomic<u32>, 4>;
${mode === "contact" ? `@group(2) @binding(8) var outAux0: texture_storage_2d<rgba16float, write>;
@group(2) @binding(9) var outAux1: texture_storage_2d<rgba16float, write>;` : ""}
${mode === DENOISE ? `@group(2) @binding(8) var outAux0: texture_storage_2d<rgba32uint, write>;
@group(2) @binding(9) var outAux1: texture_storage_2d<rgba32uint, write>;` : ""}

const INF = 1.0e30;

// a non-zero copy of d (keeps the sign): no 0 * inf in the slab test
fn safeDir(d: vec3f) -> vec3f {
  let s = select(vec3f(-1.0), vec3f(1.0), d >= vec3f(0.0));
  return select(d, s * 1.0e-20, abs(d) < vec3f(1.0e-20));
}
// entry distance of a node's box (INF on a miss or beyond tmax)
fn nodeT(a: vec4f, b: vec4f, o: vec3f, inv: vec3f, tmax: f32) -> f32 {
  let t0 = (a.xyz - o) * inv;
  let t1 = (b.xyz - o) * inv;
  let tn = max(max(min(t0.x, t1.x), min(t0.y, t1.y)), max(min(t0.z, t1.z), 0.0));
  let tf = min(min(max(t0.x, t1.x), max(t0.y, t1.y)), max(t0.z, t1.z));
  return select(INF, tn, tn <= tf && tn < tmax);
}

// A map box or wedge (bvh.js packBox at P[base..base+3]): the entry t in (tmin, tmax) or
// INF; a ray from inside gets INF (bvh.js rayBox/rayWedge). n: the entry normal.
struct BoxHit { t: f32, n: vec3f }
fn boxHit(a: vec4f, b: vec4f, pl: vec4f, o: vec3f, d: vec3f, inv: vec3f, tmin: f32, tmax: f32) -> BoxHit {
  let t0 = (a.xyz - o) * inv;
  let t1 = (b.xyz - o) * inv;
  let lo = min(t0, t1);
  let hi = max(t0, t1);
  var tn = max(max(lo.x, lo.y), lo.z);
  var tf = min(min(hi.x, hi.y), hi.z);
  var n = vec3f(0.0);
  if (lo.x >= lo.y && lo.x >= lo.z) { n.x = -sign(d.x); } else if (lo.y >= lo.z) { n.y = -sign(d.y); } else { n.z = -sign(d.z); }
  if (b.w > 0.0) { // a wedge: clipped by its slope plane
    let dn = dot(pl.xyz, d);
    let on = dot(pl.xyz, o);
    if (abs(dn) < 1.0e-12) {
      if (on > pl.w) { return BoxHit(INF, n); }
    } else {
      let tp = (pl.w - on) / dn;
      if (dn < 0.0) { if (tp > tn) { tn = tp; n = pl.xyz; } } else { tf = min(tf, tp); }
    }
  }
  if (tn > tf || tn <= tmin || tn >= tmax) { return BoxHit(INF, n); }
  return BoxHit(tn, n);
}
${tris ? TRI_HIT : ""}// A static record (bvh.js STAT_VEC4): a box or wedge, or (tris) a triangle (row 1 .w < 0).
fn statT(k: u32, o: vec3f, d: vec3f, inv: vec3f, tmin: f32, tmax: f32, anyHit: bool) -> f32 {
  let base = k * ${STAT_VEC4}u;
  if (rt.cut != 0u && (u32(sPrims[base + 3u].w) & ${FLAG_LID}u) != 0u) { return INF; }
${tris ? `  let b = sPrims[base + 1u];
  if (b.w < 0.0) { return triHit(sPrims[base].xyz, b.xyz, sPrims[base + 2u].xyz, o, d, tmin, tmax).x; }
  return boxHit(sPrims[base], b, sPrims[base + 2u], o, d, inv, tmin, tmax).t;` : `  return boxHit(sPrims[base], sPrims[base + 1u], sPrims[base + 2u], o, d, inv, tmin, tmax).t;`}
}
// A solid: its unit cube in its own space (rows r0..r2: world -> cube). n in world space.
fn solidHit(base: u32, o: vec3f, d: vec3f, tmin: f32, tmax: f32) -> BoxHit {
  let r0 = dPrims[base]; let r1 = dPrims[base + 1u]; let r2 = dPrims[base + 2u];
  let lo = vec3f(dot(r0.xyz, o) + r0.w, dot(r1.xyz, o) + r1.w, dot(r2.xyz, o) + r2.w);
  let ld = vec3f(dot(r0.xyz, d), dot(r1.xyz, d), dot(r2.xyz, d));
  let h = boxHit(vec4f(-0.5, -0.5, -0.5, 0.0), vec4f(0.5, 0.5, 0.5, 0.0), vec4f(0.0), lo, ld, 1.0 / safeDir(ld), tmin, tmax);
  let m = mat3x3f(r0.xyz, r1.xyz, r2.xyz); // its transpose's columns are the rows: n_world ~ M^-T n_cube
  return BoxHit(h.t, normalize(m * h.n));
}
fn dynT(k: u32, o: vec3f, d: vec3f, inv: vec3f, tmin: f32, tmax: f32, anyHit: bool) -> f32 {
  let base = k * ${DYN_VEC4}u;
  let f = dPrims[base + 4u];
  if (anyHit && (u32(f.x) & ${FLAG_NO_SHADOW}u) != 0u) { return INF; }
  if (!anyHit && (u32(f.x) & ${FLAG_SHADOW_ONLY}u) != 0u) { return INF; }
  if (f.y == 0.0) { return boxHit(dPrims[base], dPrims[base + 1u], dPrims[base + 2u], o, d, inv, tmin, tmax).t; }
  return solidHit(base, o, d, tmin, tmax).t;
}
${heat ? HEAT_STATE : ""}${walk.stat === "grid" ? gridTraversal("Stat", "sNodes", "statT", !!heat) : traversal("Stat", "sNodes", "sPrims", "statT", !!heat)}
${walk.dyn === "grid" ? gridTraversal("Dyn", "dNodes", "dynT", !!heat) : traversal("Dyn", "dNodes", "dPrims", "dynT", !!heat)}

// The overlays' shadows (gen/glsl shadow.js RT_OVERLAY): beside the depth, the sun's
// visibility and the local lights' (their shadowed sum's luminance over the unshadowed's) at
// the hit, as light() recorded them (gRtSunV, gRtLocS, gRtLocU), 8 bits each:
// sun * 255 * 256 + local * 255 (exact in an f32). No hit, no light(): lit.
fn rtVisBegin() { gRtSunV = 1.0; gRtLocU = vec3f(0.0); gRtLocS = vec3f(0.0); }
fn rtVisCode() -> f32 {
  let lum = vec3f(0.2126, 0.7152, 0.0722);
  let u = dot(gRtLocU, lum);
  let l = select(1.0, clamp(dot(gRtLocS, lum) / u, 0.0, 1.0), u > 1.0e-6);
  return floor(clamp(gRtSunV, 0.0, 1.0) * 255.0 + 0.5) * 256.0 + floor(l * 255.0 + 0.5);
}
fn rtDepthOut(px: vec2i, depth: f32) { textureStore(outDepth, px, vec4f(depth, rtVisCode(), 0.0, 0.0)); }

// A hard shadow ray: 1 lit, 0 blocked. The lighting (gen/glsl shadow.js, lights.js) calls
// rtShadowL, the variant's (below), which casts these or its own.
fn rtShadow(o: vec3f, d: vec3f, tmax: f32) -> f32 {
  if (tmax <= 0.0) { return 1.0; }
  let inv = 1.0 / safeDir(d);
  if (traceStat(o, d, inv, 0.0, tmax, true).y >= 0.0) { return 0.0; }
  if (rt.nDyn > 0u && traceDyn(o, d, inv, 0.0, tmax, true).y >= 0.0) { return 0.0; }
  return 1.0;
}

${shadowWgsl(mode, budget, tris)}
${heat ? heatOut(heat) : outWgsl(mode)}

// The face of a box a hit is on, as engine/boxmesh.js lays its uv out: x faces u=z v=y,
// y faces (and a wedge's slope, stretched along its rise) u=x v=z, z faces u=x v=y.
struct Face { uv: vec4f, du: vec2f, dv: vec2f }
fn faceOf(a: vec4f, b: vec4f, n: vec3f, p: vec3f, dpx: vec3f, dpy: vec3f) -> Face {
  let ax = abs(n);
  var ua = 0; var va = 1;
  if (ax.x > 0.5 && n.y == 0.0) { ua = 2; va = 1; } else if (ax.z > 0.5 && n.y == 0.0) { ua = 0; va = 1; } else { ua = 0; va = 2; }
  var su = 1.0; var sv = 1.0;
  if (b.w > 0.0 && n.y > 0.0 && n.y < 0.9999) { // the slope: its uv along its length (len / run)
    let ramp = i32(b.w + 0.5);
    let rax = select(2, 0, ramp <= 2);
    let h = b.y - a.y;
    let l = b[rax] - a[rax];
    let st = sqrt(h * h + l * l) / l;
    if (rax == ua) { su = st; } else { sv = st; }
  }
  var f: Face;
  f.uv = vec4f((p[ua] - a[ua]) * su, (p[va] - a[va]) * sv, (b[ua] - a[ua]) * su, (b[va] - a[va]) * sv);
  f.du = vec2f(dpx[ua] * su, dpx[va] * sv);
  f.dv = vec2f(dpy[ua] * su, dpy[va] * sv);
  return f;
}

fn depthOf(p: vec3f) -> f32 {
  let c = rt.vp * vec4f(p, 1.0);
  return clamp((c.z / c.w + 1.0) * 0.5, 0.0, 1.0);
}

@compute @workgroup_size(${RT_WG}, ${RT_WG})
fn _cs(@builtin(global_invocation_id) gid: vec3u) {
  let W = u32(rt.W); let H = u32(rt.H);
  if (gid.x >= W || gid.y >= H) { return; }
  // Rows as the raster's offscreen targets have them (GL's: row 0 at the bottom).
  let ndc = vec2f((f32(gid.x) + 0.5) / rt.W * 2.0 - 1.0, (f32(gid.y) + 0.5) / rt.H * 2.0 - 1.0);
  let D = rt.fwd + ndc.x * rt.right + ndc.y * rt.up;
  let len = length(D);
  let d = D / len;
  let dDx = rt.right * (2.0 / rt.W);
  let dDy = rt.up * (2.0 / rt.H);
  let inv = 1.0 / safeDir(d);
  let px = vec2i(gid.xy);
  // The cone: the pixel's spread angle; width at a hit t*spread/|cos| (bounces will grow it).
  let spread = rt.spread;
  rtPixelBegin(gid.xy);
  rtVisBegin();

  // The viewmodel (drawn over everything, as the raster's overlay pass): a flat list.
  if (rt.ovN > 0u && f32(gid.x) >= rt.ovRect.x && f32(gid.x) <= rt.ovRect.z && f32(gid.y) >= rt.ovRect.y && f32(gid.y) <= rt.ovRect.w) {
    var bt = INF; var bk = 0u; var bn = vec3f(0.0);
    for (var k = 0u; k < rt.ovN; k++) {
      let h = solidHit((rt.ovBase + k) * ${DYN_VEC4}u, rt.eye, d, 0.01, bt);
      if (h.t < bt) { bt = h.t; bk = rt.ovBase + k; bn = h.n; }
    }
    if (bt < INF) {
      let base = bk * ${DYN_VEC4}u;
      let c = dPrims[base + 3u];
      // The viewmodel is drawn over everything: up against a wall it reaches into or past it,
      // and a shadow ray from there misses the wall (a ray leaving a box doesn't hit it). Lit
      // from just before the first wall or solid along the eye ray instead (as the raster's
      // depth compare does).
      var tl = bt;
      let ws = traceStat(rt.eye, d, inv, 0.0, bt, false).x;
      tl = min(tl, ws);
      if (rt.nDyn > 0u) { tl = min(tl, traceDyn(rt.eye, d, inv, 0.0, tl, false).x); }
      if (tl < bt) { tl = max(tl - 0.02, 0.01); }
      let p = rt.eye + d * tl;
      rtOut(px, solidLit(p, bn, c.xyz, c.w), 0.0, bn, 0.0);
      return;
    }
  }

  let hs = traceStat(rt.eye, d, inv, 0.0, ${FAR}.0, false);
  var hd = vec2f(INF, -1.0);
  if (rt.nDyn > 0u) { hd = traceDyn(rt.eye, d, inv, 0.0, min(hs.x, ${FAR}.0), false); }${heat ? "\n  rtHeatPrimary = rtHeatStat + rtHeatDyn; rtHeatPrimaryS = rtHeatStat;" : ""}
  var col: vec3f;
  var depth = 1.0;
  var hn = vec3f(0.0); var hdist = 0.0; // the hit's normal and distance (0: none)
  if (hd.y >= 0.0 && hd.x < hs.x) {
    let base = u32(hd.y) * ${DYN_VEC4}u;
    let p = rt.eye + d * hd.x;
    if (dPrims[base + 4u].y == 0.0) {
      let a = dPrims[base]; let b = dPrims[base + 1u];
      let h = boxHit(a, b, dPrims[base + 2u], rt.eye, d, inv, 0.0, INF);
      col = shadeBox(a, b, dPrims[base + 3u], h.n, p, hd.x / len, D, dDx, dDy, spread);
      hn = h.n;
    } else {
      let h = solidHit(base, rt.eye, d, 0.0, INF);
      let c = dPrims[base + 3u];
      col = solidLit(p, h.n, c.xyz, c.w);
      hn = h.n;
    }
    depth = depthOf(p);
    hdist = hd.x;
  } else if (hs.y >= 0.0) {
    let base = u32(hs.y) * ${STAT_VEC4}u;
    let a = sPrims[base]; let b = sPrims[base + 1u];
    let p = rt.eye + d * hs.x;
${tris ? `    if (b.w < 0.0) {
      let h = shadeTri(base, p, hs.x / len, D, dDx, dDy, spread);
      col = h.col; hn = h.n;
    } else {
      let h = boxHit(a, b, sPrims[base + 2u], rt.eye, d, inv, 0.0, INF);
      col = shadeBox(a, b, sPrims[base + 3u], h.n, p, hs.x / len, D, dDx, dDy, spread);
      hn = h.n;
    }` : `    let h = boxHit(a, b, sPrims[base + 2u], rt.eye, d, inv, 0.0, INF);
    col = shadeBox(a, b, sPrims[base + 3u], h.n, p, hs.x / len, D, dDx, dDy, spread);
    hn = h.n;`}
    depth = depthOf(p);
    hdist = hs.x;
  } else if (rt.underwater != 0u) {
    col = rt.fogCol;
  } else {
    col = sky(d);
  }
  rtOut(px, col, depth, hn, hdist);
}

// A hit on a map-material box at p (tD: its t along the unnormalised D): the face, the
// neighbouring pixels' points on its plane, the cone, then the material and lighting.
fn shadeBox(a: vec4f, b: vec4f, org: vec4f, n: vec3f, p: vec3f, tD: f32, D: vec3f, dDx: vec3f, dDy: vec3f, spread: f32) -> vec3f {
  let dn = dot(D, n);
  let dpx = tD * (dDx - (dot(dDx, n) / dn) * D);
  let dpy = tD * (dDy - (dot(dDy, n) / dn) * D);
  let f = faceOf(a, b, n, p, dpx, dpy);
  let dist = tD * length(D);
  let cone = dist * spread / max(abs(dn) / length(D), 0.05);
  let c = rtShadeMap(p, org.xyz, n, f.uv, i32(a.w + 0.5), dpx, f.du, dpy, f.dv, cone, rt.aa);
  if (rt.aa == 1 && rtMatDerivs(i32(a.w + 0.5))) {
    atomicAdd(&rtStats[1], 1u);
    if (_fw_rtDerivFailed()) { atomicAdd(&rtStats[0], 1u); }
  }
  return c;
}

${tris ? SHADE_TRI : ""}`;

// A hit on a triangle's shading (rtWgsl with tris).
const SHADE_TRI = `// A hit on a road triangle (bvh.js packTri) at p: its barycentrics by the plane's dual basis
// (g1, g2: the gradients of v1's and v2's), the smoothed normal and the face uv interpolated,
// the neighbouring pixels' points on its plane and their uv (the uv's gradient along dpx,
// dpy), then shadeBox's material and lighting. n: the shading normal, on the ray's side (as
// the geometric one: a hull's face seen from inside is lit as its outside).
struct TriShade { col: vec3f, n: vec3f }
fn shadeTri(base: u32, p: vec3f, tD: f32, D: vec3f, dDx: vec3f, dDy: vec3f, spread: f32) -> TriShade {
  let r0 = sPrims[base]; let r1 = sPrims[base + 1u]; let r2 = sPrims[base + 2u];
  let r4 = sPrims[base + 4u]; let r5 = sPrims[base + 5u]; let r6 = sPrims[base + 6u]; let r7 = sPrims[base + 7u];
  let e1 = r1.xyz - r0.xyz; let e2 = r2.xyz - r0.xyz;
  let ng0 = cross(e1, e2);
  let gg = max(dot(ng0, ng0), 1.0e-30);
  let g1 = cross(e2, ng0) / gg; let g2 = cross(ng0, e1) / gg;
  let q = p - r0.xyz;
  let b1 = dot(q, g1); let b2 = dot(q, g2); let b0 = 1.0 - b1 - b2;
  let side = select(1.0, -1.0, dot(ng0, D) > 0.0);
  let ng = ng0 * (side / sqrt(gg));
  let ns = r6.xyz * b0 + r7.xyz * b1 + vec3f(r6.w, r7.w, r2.w) * b2;
  let n = select(ng, normalize(ns) * side, dot(ns, ns) > 1.0e-12);
  let du1 = r4.zw - r4.xy; let du2 = r5.xy - r4.xy;
  let uv = r4.xy + du1 * b1 + du2 * b2;
  let dn = dot(D, ng);
  let dpx = tD * (dDx - (dot(dDx, ng) / dn) * D);
  let dpy = tD * (dDy - (dot(dDy, ng) / dn) * D);
  let du = du1 * dot(dpx, g1) + du2 * dot(dpx, g2);
  let dv = du1 * dot(dpy, g1) + du2 * dot(dpy, g2);
  let dist = tD * length(D);
  let cone = dist * spread / max(abs(dn) / length(D), 0.05);
  let k = i32(r0.w + 0.5);
  let c = rtShadeMap(p, sPrims[base + 3u].xyz, n, vec4f(uv, r5.zw), k, dpx, du, dpy, dv, cone, rt.aa);
  if (rt.aa == 1 && rtMatDerivs(k)) {
    atomicAdd(&rtStats[1], 1u);
    if (_fw_rtDerivFailed()) { atomicAdd(&rtStats[0], 1u); }
  }
  return TriShade(c, n);
}
`;

// The pixel's start (the rays variant's rotation; contact: its records reset) and its
// writes: colour and depth; contact also the sun's term, its hard visibility, the normal,
// the distance and the penumbra width in pixels for the filter pass (rtshadow.js
// CONTACT_WGSL). dist 0: no hit, or the viewmodel (the filter keeps those).
function outWgsl(mode) {
  if (mode === CONE_DEBUG) { // r_pt_shadow_debug: the cone's branches as tints (rtshadow.js CONE_DBG)
    const v = (c) => `vec3f(${c.map((x) => x.toFixed(2)).join(", ")})`;
    return `fn rtPixelBegin(p: vec2u) { rtRot = rtPixelRot(f32(p.x), f32(p.y)); coneDbg = 0u; }
fn rtOut(px: vec2i, col: vec3f, depth: f32, n: vec3f, dist: f32) {
  var tint = vec3f(0.5);
  if (coneDbg != 0u) {
    tint = vec3f(0.0);
${CONE_DBG_TINT.map(([bit, c]) => `    if ((coneDbg & ${bit}u) != 0u) { tint += ${v(c)}; }`).join("\n")}
  }
  let y = dot(col, vec3f(0.3, 0.59, 0.11));
  textureStore(outCol, px, vec4f(min(tint, vec3f(1.0)) * (0.25 + 0.75 * min(y, 1.0)), 1.0));
  rtDepthOut(px, depth);
}`;
  }
  if (mode === DENOISE) return DENOISE_OUT; // rtshadow.js: the shadow terms, normal, distance, penumbra widths
  if (mode !== "contact") {
    return `fn rtPixelBegin(p: vec2u) { rtRot = rtPixelRot(f32(p.x), f32(p.y)); }
fn rtOut(px: vec2i, col: vec3f, depth: f32, n: vec3f, dist: f32) {
  textureStore(outCol, px, vec4f(col, 1.0));
  rtDepthOut(px, depth);
}`;
  }
  return `fn rtPixelBegin(p: vec2u) { rtRot = rtPixelRot(f32(p.x), f32(p.y)); rtSunT = -1.0; gSun = vec3f(0.0); }
fn rtOctEncode(n: vec3f) -> vec2f {
  let s = abs(n.x) + abs(n.y) + abs(n.z);
  var e = vec2f(n.x, n.z) / s;
  if (n.y < 0.0) { e = (1.0 - abs(e.yx)) * select(vec2f(-1.0), vec2f(1.0), e >= vec2f(0.0)); }
  return e;
}
fn rtOut(px: vec2i, col: vec3f, depth: f32, n: vec3f, dist: f32) {
  textureStore(outCol, px, vec4f(col, 1.0));
  rtDepthOut(px, depth);
  var w = 0.0;
  if (rtSunT >= 0.0 && dist > 0.0) { // rtshadow.js penumbraWidth, penumbraPixels
    let ws = 2.0 * SUN_TAN * rtSunT / max(dot(n, rtSunD), 0.1);
    w = min(${2 * CONTACT_MAX_PX}.0, ws / max(dist * rt.spread, 1.0e-6));
  }
  textureStore(outAux0, px, vec4f(gSun, select(1.0, 0.0, rtSunT >= 0.0)));
  textureStore(outAux1, px, vec4f(rtOctEncode(n), dist, w));
}`;
}

export const RT_WGSL = rtWgsl("hard");

// ---- the acceleration structures (r_pt_accel) and the traversal heatmap (r_pt_accel_debug) ----
// The shadow variant a heatmap pipeline runs: its own rays counted, but its output is the
// heat: contact and denoise write their shadow terms for filter passes, so they count as
// hard (one ray per light); the cone's debug view as the cone.
export const heatShadowMode = (mode) => (mode === "contact" || mode === "denoise" ? "hard" : mode === "cone-debug" ? "cone" : mode);

// Per pixel the steps its rays took through the acceleration structures (node box tests +
// primitive tests, bvh.js trace's steps), by mode: 1 the primary ray (static + dynamic),
// 2 every ray (primary, shadow rays: the shadow variant's), 3 the primary ray in the static
// structure only, 4 in the dynamic one only. The pixel's colour is HEAT_RAMP at
// log2(1 + steps) / log2(1 + the mode's heatMax: 127 for a primary ray, 1023 for every
// ray), shaded by the hit's brightness so the scene still
// reads; the sums go to rtStats[2] (node tests) and [3] (primitive tests): the frame's
// steps per pixel (__cs.state().renderer.rt.accel). The viewmodel's pixels count nothing.
export const ACCEL_DEBUG_MAX = 4;
export const heatMax = (mode) => (mode === 2 ? 1023 : 127);
export const HEAT_RAMP = [[0, 0, 0.25], [0, 0.25, 1], [0, 0.85, 0.85], [0.1, 0.85, 0.1], [1, 0.9, 0], [1, 0.15, 0], [1, 1, 1]];
// the ramp at steps s, white from max on (the WGSL's heatColor)
export function heatColor(s, max = 127) {
  const t = Math.min(1, Math.log2(1 + Math.max(0, s)) / Math.log2(1 + max)) * (HEAT_RAMP.length - 1);
  const i = Math.min(HEAT_RAMP.length - 2, Math.floor(t)), f = t - i;
  return HEAT_RAMP[i].map((v, c) => v + (HEAT_RAMP[i + 1][c] - v) * f);
}
const HEAT_STATE = `var<private> rtHeatStat: vec2u;
var<private> rtHeatDyn: vec2u;
var<private> rtHeatPrimary: vec2u;
var<private> rtHeatPrimaryS: vec2u;
`;
function heatOut(mode) {
  const pick = { 1: "rtHeatPrimary", 2: "rtHeatStat + rtHeatDyn", 3: "rtHeatPrimaryS", 4: "rtHeatPrimary - rtHeatPrimaryS" }[mode] ?? "rtHeatPrimary";
  const v = (c) => `vec3f(${c.map((x) => x.toFixed(2)).join(", ")})`;
  return `fn rtPixelBegin(p: vec2u) { rtRot = rtPixelRot(f32(p.x), f32(p.y)); rtHeatStat = vec2u(0u); rtHeatDyn = vec2u(0u); rtHeatPrimary = vec2u(0u); rtHeatPrimaryS = vec2u(0u); }
const HEAT_RAMP = array<vec3f, ${HEAT_RAMP.length}>(${HEAT_RAMP.map(v).join(", ")});
fn heatColor(s: u32) -> vec3f {
  let t = min(1.0, log2(1.0 + f32(s)) / ${Math.log2(1 + heatMax(mode)).toFixed(6)}) * ${HEAT_RAMP.length - 1}.0;
  let i = min(${HEAT_RAMP.length - 2}u, u32(floor(t)));
  return mix(HEAT_RAMP[i], HEAT_RAMP[i + 1u], t - f32(i));
}
fn rtOut(px: vec2i, col: vec3f, depth: f32, n: vec3f, dist: f32) {
  let h = ${pick};
  atomicAdd(&rtStats[2], h.x);
  atomicAdd(&rtStats[3], h.y);
  let y = dot(col, vec3f(0.3, 0.59, 0.11));
  textureStore(outCol, px, vec4f(heatColor(h.x + h.y) * (0.55 + 0.45 * min(y, 1.0)), 1.0));
  rtDepthOut(px, depth);
}`;
}

// ---- the scene on the CPU ----

// The boxes of the map's static structure: [box, flags (FLAG_LID: above the cut)] (the boxes
// movers stand in for left out, the water's surfaces added).
export function staticBoxes(map, kindIndex) {
  const movers = map.movers || [];
  const solids = movers.length ? map.boxes.filter((b) => !replacedByMover(b, movers)) : map.boxes;
  const { below, lid } = splitCut(solids, map.cut ?? null);
  const surfaces = (map.water || []).map((w) => ({ min: [w.min[0], w.max[1] - 0.02, w.min[2]], max: [...w.max], kind: "water" }));
  return [...below.map((b) => [b, 0]), ...surfaces.map((b) => [b, 0]), ...lid.map((b) => [b, FLAG_LID])].filter(([b]) => b.kind in kindIndex);
}
// The map's road faces as the static structure's triangles (roadmesh.js: the faces the
// raster draws; a road on a material the look doesn't have left out, as boxes are): {mesh
// (roadMesh's arrays), idx (its triangles' corners, 3 a triangle, ones of no area out)}.
// Roads are never above the cut (never lid). Kept per map and kindIndex (roadMesh is ~0.25 s
// on lab_stunt's 100k triangles: a new r_pt_accel rebuilds without it).
const trisCache = new WeakMap();
export function staticTris(map, kindIndex) {
  const hit = trisCache.get(map);
  if (hit?.kindIndex === kindIndex) return hit.tris;
  const tris = staticTrisOf(map, kindIndex);
  trisCache.set(map, { kindIndex, tris });
  return tris;
}
function staticTrisOf(map, kindIndex) {
  const hulls = roadHulls(map).filter((h) => h.mat in kindIndex);
  if (!hulls.length) return { mesh: null, idx: new Uint32Array(0) };
  const mesh = roadMesh(hulls, (h) => kindIndex[h.mat]), P = mesh.pos, src = mesh.idx;
  const idx = new Uint32Array(src.length);
  let n = 0;
  for (let i = 0; i < src.length; i += 3) {
    const a = src[i] * 3, b = src[i + 1] * 3, c = src[i + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (!(cx * cx + cy * cy + cz * cz > 1e-14)) continue;
    idx[n++] = src[i]; idx[n++] = src[i + 1]; idx[n++] = src[i + 2];
  }
  return { mesh, idx: idx.subarray(0, n) };
}
// The map's static primitives (boxes, wedges, water surfaces, the lid above the cut, then
// the roads' triangles), in BVH order, built by method (r_pt_accel: bvh.js BVH_BUILDS):
// {nodes, prims (STAT_VEC4 a record), count, tris (how many of them are triangles), depth,
// nodeCount, bytes (nodes + records)}.
export function buildStatic(map, kindIndex, method = "sah") {
  const all = staticBoxes(map, kindIndex);
  const { mesh, idx } = staticTris(map, kindIndex);
  const nb = all.length, nt = idx.length / 3, count = nb + nt;
  const bounds = new Float32Array(count * 6);
  all.forEach(([b], i) => bounds.set([...b.min, ...b.max], i * 6));
  for (let t = 0; t < nt; t++) {
    const o = (nb + t) * 6;
    for (let a = 0; a < 3; a++) {
      const x = mesh.pos[idx[t * 3] * 3 + a], y = mesh.pos[idx[t * 3 + 1] * 3 + a], z = mesh.pos[idx[t * 3 + 2] * 3 + a];
      bounds[o + a] = Math.min(x, y, z); bounds[o + 3 + a] = Math.max(x, y, z);
    }
  }
  const prims = new Float32Array(Math.max(1, count) * STAT_VEC4 * 4);
  const v3 = (arr, x) => [arr[x * 3], arr[x * 3 + 1], arr[x * 3 + 2]];
  const pack = (i, k) => {
    const o = k * STAT_VEC4 * 4;
    if (i < nb) { packStatBox(prims, o, all[i][0], kindIndex[all[i][0].kind], all[i][1]); return; }
    const c = [idx[(i - nb) * 3], idx[(i - nb) * 3 + 1], idx[(i - nb) * 3 + 2]], F = mesh.face;
    packTri(prims, o, { v: c.map((x) => v3(mesh.pos, x)), n: c.map((x) => v3(mesh.nrm, x)), uv: c.map((x) => [F[x * 4], F[x * 4 + 1]]), size: [F[c[0] * 4 + 2], F[c[0] * 4 + 3]] }, mesh.kind[c[0]]);
  };
  if (walkOf(method) === "grid") { // the records in map order; the cells list them
    const g = gridBuild(bounds, count, method === "grid2");
    for (let i = 0; i < count; i++) pack(i, i);
    return { nodes: g.nodes, prims, count, tris: nt, depth: method === "grid2" ? 2 : 1, method, nodeCount: g.cells, refs: g.refs, bytes: g.nodes.byteLength + prims.byteLength };
  }
  const bvh = bvhBuild(bounds, count, method);
  bvh.order.forEach((i, k) => pack(i, k));
  const nodes = bvh.nodes.length ? bvh.nodes : new Float32Array(8);
  return { nodes, prims, count, tris: nt, depth: bvh.depth, method, nodeCount: nodes.length / 8, bytes: nodes.byteLength + prims.byteLength };
}

// The frame's dynamic primitives: movers' moving parts (map materials), the opaque solids
// (see-through ones are the raster's: alpha < 1), the casings (casings: the marks with
// r_casing_shadows on, else null: an oriented box each, instanced.js bitMatrix, that only
// shadow rays hit), then the overlay (viewmodel) after the BVH'd ones:
// {nodes, prims, n (in the structure), ovN, ovBase, casings, nodeCount}. scratch: reused
// arrays. method (r_pt_accel_dyn): "sah" a BVH, "grid" a uniform grid (records in order).
export function buildDynamic(f, movers, kindIndex, scratch = {}, casings = null, method = "sah") {
  const parts = movers?.length ? drawnMoverParts(movers, f.moverTime ?? f.time) : [];
  const solids = (f.solids || []).filter((s) => !(s.alpha < 1));
  const overlay = f.overlay || [];
  const bits = casings?.bits?.count && casings.kinds ? casings.bits : null, nc = bits ? bits.count : 0;
  const n = parts.length + solids.length + nc, total = n + overlay.length;
  const need = Math.max(1, total) * DYN_VEC4 * 4;
  if (!scratch.prims || scratch.prims.length < need) scratch.prims = new Float32Array(need * 2);
  if (!scratch.bounds || scratch.bounds.length < n * 6) scratch.bounds = new Float32Array(Math.max(6, n * 12));
  const bounds = scratch.bounds, prims = scratch.prims;
  const recs = [];
  parts.forEach((b) => { if (b.kind in kindIndex) { bounds.set([...b.min, ...b.max], recs.length * 6); recs.push({ b }); } });
  for (const s of solids) { solidBounds(bounds, recs.length * 6, s.m); recs.push({ s }); }
  const nr = recs.length;
  for (let i = 0; i < nc; i++) {
    const o = i * bits.stride, kind = casings.kinds[bits.data[o + 3] | 0];
    if (!kind) continue;
    const m = bitMatrix(bits.data, o, kind);
    solidBounds(bounds, recs.length * 6, m);
    recs.push({ c: m });
  }
  const grid = method === "grid";
  const g = grid ? gridBuild(bounds, recs.length) : null;
  const bvh = grid ? { order: recs.map((_, i) => i), nodes: g.nodes } : bvhBuild(bounds, recs.length);
  let k = 0;
  for (const i of bvh.order) {
    const r = recs[i], o = k * DYN_VEC4 * 4;
    if (r.b) packDynBox(prims, o, r.b, kindIndex[r.b.kind]);
    else if (r.c) { if (!packSolid(prims, o, r.c, CASING_COL, 0, FLAG_SHADOW_ONLY)) packDegenerate(prims, o); }
    else if (!packSolid(prims, o, r.s.m, r.s.color, r.s.emit, r.s.emit >= 1 ? FLAG_NO_SHADOW : 0)) packDegenerate(prims, o);
    k++;
  }
  let ov = 0;
  for (const s of overlay) {
    if (packSolid(prims, (k + ov) * DYN_VEC4 * 4, s.m, s.color, s.emit, FLAG_NO_SHADOW)) ov++;
  }
  return { nodes: bvh.nodes, prims, n: recs.length, ovN: ov, ovBase: k, floats: (k + ov) * DYN_VEC4 * 4, casings: recs.length - nr, method: grid ? "grid" : "sah", nodeCount: grid ? g.cells : bvh.nodes.length / 8 };
}
const CASING_COL = [0, 0, 0]; // never shaded (FLAG_SHADOW_ONLY)
// a record nothing hits (a zero-size solid)
function packDegenerate(prims, o) {
  prims.fill(0, o, o + DYN_VEC4 * 4);
  prims[o + 3] = 1e9; prims[o + 17] = 1;
}

// The overlay's screen rectangle in target pixels (GL rows), padded: [x0, y0, x1, y1], or
// null when it is off screen. vp: the frame's view-projection.
export function overlayRect(overlay, vp, W, H) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of overlay || []) {
    const m = s.m;
    for (let c = 0; c < 8; c++) {
      const l = [c & 1 ? 0.5 : -0.5, c & 2 ? 0.5 : -0.5, c & 4 ? 0.5 : -0.5];
      const p = [0, 1, 2].map((a) => m[a] * l[0] + m[4 + a] * l[1] + m[8 + a] * l[2] + m[12 + a]);
      const cx = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
      const cy = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
      const cw = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
      if (cw < 0.01) return [0, 0, W, H]; // behind the near plane: anywhere
      const sx = (cx / cw * 0.5 + 0.5) * W, sy = (cy / cw * 0.5 + 0.5) * H;
      x0 = Math.min(x0, sx); y0 = Math.min(y0, sy); x1 = Math.max(x1, sx); y1 = Math.max(y1, sy);
    }
  }
  if (!(x1 >= 0 && y1 >= 0 && x0 <= W && y0 <= H)) return null;
  return [Math.floor(x0) - 2, Math.floor(y0) - 2, Math.ceil(x1) + 2, Math.ceil(y1) + 2];
}

// The RT uniform block's bytes (RT_STRUCT). cam: {eye, fwd, right, up} with right/up
// scaled by tanX/tanY.
export function rtUniforms(buf, { cam, W, H, spread, aa, vp, cut, ovN, ovBase, underwater, ovRect, fog, nDyn, shadowRays = 1, dbgKinds = 0, shadowLights = 0, shadowRest = 1 }) {
  const f = new Float32Array(buf), u = new Uint32Array(buf), i = new Int32Array(buf);
  f.set(cam.eye, 0); f[3] = W;
  f.set(cam.fwd, 4); f[7] = H;
  f.set(cam.right, 8); f[11] = spread;
  f.set(cam.up, 12); i[15] = aa;
  f.set(vp, 16);
  u[32] = cut ? 1 : 0; u[33] = ovN; u[34] = ovBase; u[35] = underwater ? 1 : 0;
  f.set(ovRect || [0, 0, -1, -1], 36);
  f.set(fog, 40); u[43] = nDyn;
  u[44] = shadowRays; u[45] = dbgKinds; u[46] = shadowLights; u[47] = shadowRest;
}

// The shading library for a map's materials (lit: the light-grid variant) and a shadow
// variant (r_pt_shadows), its fwidth record slots and the materials that need them.
// heat: the traversal heatmap's mode (r_pt_accel_debug; 0 none). tris: rtWgsl's.
export function rtSource(look, used, lit, mode = "hard", budget = false, heat = 0, walk = BVH_WALK, tris = false) {
  const defs = [...(lit ? ["HAS_LIGHTS"] : []), ...shadowDefines(mode, budget)];
  const probe = rtLibrary(look.palette, look.materials, defs, used, look.sky);
  const counts = fwidthCounts(probe, { defines: ["RT_SHADOWS", ...defs], name: "rt" });
  const kinds = new Set(), max = [0];
  look.materials.forEach((m, i) => {
    if (used && !used.has(i)) return;
    const c = counts.get(`mat_${m.name}`) || 0;
    if (c > 0) { kinds.add(i); max.push(c); }
  });
  const slots = Math.min(DERIV_SLOTS, Math.max(...max));
  return { src: rtLibrary(look.palette, look.materials, defs, used, look.sky, kinds), slots, kinds, roots: RT_ROOTS, wgsl: rtWgsl(mode, budget, heat, walk, tris) };
}
