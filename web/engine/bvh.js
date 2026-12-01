// Bounding volume hierarchies for the ray tracer (r_renderer pathtrace, engine/gpu/raytrace.js):
// the map's static boxes (built once per map) and the frame's dynamic ones (players,
// movers, cars: rebuilt every frame, a few hundred at most).
//
// The GPU reads two flat Float32Arrays of vec4s:
//   nodes: 2 vec4 per node: (min.xyz, a), (max.xyz, count). count > 0: a leaf, its
//          primitives are [a, a + count) of the (reordered) primitive list; count 0: an
//          inner node, its children are nodes a and a + 1.
//   prims: STRIDE vec4 per primitive, as the caller packs them (packBox, packSolid); the
//          build only reorders whole records.
// The build (r_pt_accel, ACCELS) is binned SAH by default (BINS bins per axis, leaves of at
// most LEAF), or a median split, or an LBVH (Morton codes); every build is deterministic
// (the same boxes give the same arrays) and writes the same node layout, so one traversal
// (trace, and raytrace.js's WGSL) walks them all.
//
// The JS ray tests below (rayBox, rayWedge, trace) are the twins of the WGSL in
// engine/gpu/raytrace.js, for the tests (bvh.test.mjs pins them against internal/sim's
// raycast through physics.js).
import { SlopeNormal } from "./sim.gen.js";

export const BINS = 12, LEAF = 4;
export const NODE_VEC4 = 2;

// The static structure's builds (r_pt_accel): sah (binned SAH: the default), median (split
// at the median centroid on the widest axis: cheap, no cost model), lbvh (Morton codes of
// the centroids sorted once, split at the highest differing bit: the cheapest, loosest).
export const BVH_BUILDS = ["sah", "median", "lbvh"];

// bvhBuild(bounds, n, method): bounds a Float32Array/array of 6 floats per item (min xyz,
// max xyz). Returns {nodes: Float32Array, order: Int32Array (item index per leaf slot), depth}.
export function bvhBuild(bounds, n, method = "sah") {
  if (method === "median") return splitBuild(bounds, n, medianSplit);
  if (method === "lbvh") return splitBuild(bounds, n, mortonSplit(bounds, n));
  return sahBuild(bounds, n);
}

function sahBuild(bounds, n) {
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const cent = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) cent[i * 3 + a] = (bounds[i * 6 + a] + bounds[i * 6 + 3 + a]) * 0.5;
  const nodes = [];
  let maxDepth = 0;
  const node = () => { nodes.push(0, 0, 0, 0, 0, 0, 0, 0); return nodes.length / 8 - 1; };
  const root = node();
  const stack = [[root, 0, n, 1]];
  const binN = new Int32Array(BINS), binB = new Float64Array(BINS * 6);
  const leftA = new Float64Array(BINS), leftN = new Int32Array(BINS);
  while (stack.length) {
    const [ni, lo, hi, depth] = stack.pop();
    maxDepth = Math.max(maxDepth, depth);
    // bounds of the node and of its centroids
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    const cmn = [Infinity, Infinity, Infinity], cmx = [-Infinity, -Infinity, -Infinity];
    for (let k = lo; k < hi; k++) {
      const i = order[k];
      for (let a = 0; a < 3; a++) {
        mn[a] = Math.min(mn[a], bounds[i * 6 + a]); mx[a] = Math.max(mx[a], bounds[i * 6 + 3 + a]);
        cmn[a] = Math.min(cmn[a], cent[i * 3 + a]); cmx[a] = Math.max(cmx[a], cent[i * 3 + a]);
      }
    }
    const o = ni * 8;
    if (hi === lo) { nodes[o + 7] = 0; continue; } // an empty tree: a root without children or primitives
    nodes[o] = mn[0]; nodes[o + 1] = mn[1]; nodes[o + 2] = mn[2];
    nodes[o + 4] = mx[0]; nodes[o + 5] = mx[1]; nodes[o + 6] = mx[2];
    const count = hi - lo;
    const leaf = () => { nodes[o + 3] = lo; nodes[o + 7] = count; };
    if (count <= LEAF) { leaf(); continue; }
    // binned SAH over the widest centroid axes (all three, best cost wins)
    let best = { cost: area(mn, mx) * count, axis: -1, split: 0 }; // the leaf's cost
    for (let a = 0; a < 3; a++) {
      const ext = cmx[a] - cmn[a];
      if (!(ext > 1e-9)) continue;
      binN.fill(0);
      for (let b = 0; b < BINS; b++) for (let c = 0; c < 3; c++) { binB[b * 6 + c] = Infinity; binB[b * 6 + 3 + c] = -Infinity; }
      const binOf = (i) => Math.min(BINS - 1, Math.floor(((cent[i * 3 + a] - cmn[a]) / ext) * BINS));
      for (let k = lo; k < hi; k++) {
        const i = order[k], b = binOf(i);
        binN[b]++;
        for (let c = 0; c < 3; c++) {
          binB[b * 6 + c] = Math.min(binB[b * 6 + c], bounds[i * 6 + c]);
          binB[b * 6 + 3 + c] = Math.max(binB[b * 6 + 3 + c], bounds[i * 6 + 3 + c]);
        }
      }
      // sweep from the left, then from the right
      const lmn = [Infinity, Infinity, Infinity], lmx = [-Infinity, -Infinity, -Infinity];
      let cn = 0;
      for (let b = 0; b < BINS - 1; b++) {
        cn += binN[b];
        for (let c = 0; c < 3; c++) { lmn[c] = Math.min(lmn[c], binB[b * 6 + c]); lmx[c] = Math.max(lmx[c], binB[b * 6 + 3 + c]); }
        leftN[b] = cn; leftA[b] = cn ? area(lmn, lmx) : 0;
      }
      const rmn = [Infinity, Infinity, Infinity], rmx = [-Infinity, -Infinity, -Infinity];
      cn = 0;
      for (let b = BINS - 1; b > 0; b--) {
        cn += binN[b];
        for (let c = 0; c < 3; c++) { rmn[c] = Math.min(rmn[c], binB[b * 6 + c]); rmx[c] = Math.max(rmx[c], binB[b * 6 + 3 + c]); }
        const ln = leftN[b - 1];
        if (!ln || !cn) continue;
        const cost = 0.5 * area(mn, mx) + leftA[b - 1] * ln + area(rmn, rmx) * cn; // traversal step ~ half a primitive test
        if (cost < best.cost) best = { cost, axis: a, split: b, ext, min: cmn[a] };
      }
    }
    if (best.axis < 0) {
      if (count <= LEAF * 4) { leaf(); continue; }
      best = { axis: -2 }; // all centroids together (or no split pays): halve the list
    }
    // partition [lo, hi) by the split
    let mid;
    if (best.axis === -2) mid = (lo + hi) >> 1;
    else {
      const a = best.axis;
      let i = lo, j = hi - 1;
      while (i <= j) {
        const b = Math.min(BINS - 1, Math.floor(((cent[order[i] * 3 + a] - best.min) / best.ext) * BINS));
        if (b < best.split) i++;
        else { const t = order[i]; order[i] = order[j]; order[j] = t; j--; }
      }
      mid = i;
      if (mid === lo || mid === hi) mid = (lo + hi) >> 1;
    }
    const l = node();
    node();
    nodes[o + 3] = l; nodes[o + 7] = 0;
    stack.push([l + 1, mid, hi, depth + 1], [l, lo, mid, depth + 1]);
  }
  return { nodes: new Float32Array(nodes), order, depth: maxDepth };
}

// A top-down build whose split is split(order, cent, lo, hi, cmn, cmx) -> mid (it may
// reorder order[lo, hi)); leaves of at most LEAF; children allocated in pairs, the left
// one first (the layout sahBuild writes).
function splitBuild(bounds, n, split) {
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  const cent = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) cent[i * 3 + a] = (bounds[i * 6 + a] + bounds[i * 6 + 3 + a]) * 0.5;
  const nodes = [0, 0, 0, 0, 0, 0, 0, 0];
  let maxDepth = 0;
  const stack = [[0, 0, n, 1]];
  while (stack.length) {
    const [ni, lo, hi, depth] = stack.pop();
    maxDepth = Math.max(maxDepth, depth);
    const o = ni * 8;
    if (hi === lo) continue; // an empty tree
    const cmn = [Infinity, Infinity, Infinity], cmx = [-Infinity, -Infinity, -Infinity];
    for (let a = 0; a < 3; a++) { nodes[o + a] = Infinity; nodes[o + 4 + a] = -Infinity; }
    for (let k = lo; k < hi; k++) {
      const i = order[k];
      for (let a = 0; a < 3; a++) {
        nodes[o + a] = Math.min(nodes[o + a], bounds[i * 6 + a]); nodes[o + 4 + a] = Math.max(nodes[o + 4 + a], bounds[i * 6 + 3 + a]);
        cmn[a] = Math.min(cmn[a], cent[i * 3 + a]); cmx[a] = Math.max(cmx[a], cent[i * 3 + a]);
      }
    }
    if (hi - lo <= LEAF) { nodes[o + 3] = lo; nodes[o + 7] = hi - lo; continue; }
    let mid = split(order, cent, lo, hi, cmn, cmx);
    if (!(mid > lo && mid < hi)) mid = (lo + hi) >> 1;
    const l = nodes.length / 8;
    nodes.push(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);
    nodes[o + 3] = l; nodes[o + 7] = 0;
    stack.push([l + 1, mid, hi, depth + 1], [l, lo, mid, depth + 1]);
  }
  return { nodes: new Float32Array(nodes), order, depth: maxDepth };
}

// median: order[lo, hi) sorted by the centroid on the widest centroid axis (ties by item),
// split in half.
function medianSplit(order, cent, lo, hi, cmn, cmx) {
  let a = 0;
  for (let c = 1; c < 3; c++) if (cmx[c] - cmn[c] > cmx[a] - cmn[a]) a = c;
  const part = Array.from(order.subarray(lo, hi)).sort((x, y) => cent[x * 3 + a] - cent[y * 3 + a] || x - y);
  order.set(part, lo);
  return (lo + hi) >> 1;
}

// lbvh: 30-bit Morton codes (10 bits an axis) of the centroids in the centroids' bounds,
// sorted once (ties by item); a node splits where its range's highest differing bit turns
// on (a binary search: the range is sorted), all-equal codes in half.
export const MORTON_BITS = 10;
export function mortonCode(x, y, z) { // x, y, z in [0, 1]
  const q = (v) => Math.min((1 << MORTON_BITS) - 1, Math.max(0, Math.floor(v * (1 << MORTON_BITS))));
  const spread = (v) => { let r = 0; for (let b = 0; b < MORTON_BITS; b++) r |= ((v >> b) & 1) << (3 * b); return r; };
  return ((spread(q(x)) << 2) | (spread(q(y)) << 1) | spread(q(z))) >>> 0;
}
function mortonSplit(bounds, n) {
  const code = new Uint32Array(n);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  const c = (i, a) => (bounds[i * 6 + a] + bounds[i * 6 + 3 + a]) * 0.5;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], c(i, a)); mx[a] = Math.max(mx[a], c(i, a)); }
  const u = (i, a) => (mx[a] > mn[a] ? (c(i, a) - mn[a]) / (mx[a] - mn[a]) : 0.5);
  for (let i = 0; i < n; i++) code[i] = mortonCode(u(i, 0), u(i, 1), u(i, 2));
  let sorted = false;
  return (order, cent, lo, hi) => {
    if (!sorted) { order.set(Array.from(order).sort((x, y) => code[x] - code[y] || x - y)); sorted = true; }
    const a = code[order[lo]], b = code[order[hi - 1]];
    if (a === b) return (lo + hi) >> 1;
    const bit = 31 - Math.clz32((a ^ b) >>> 0);
    let l = lo, h = hi - 1; // the first with the bit set: in (lo, hi - 1]
    while (l + 1 < h) { const m = (l + h) >> 1; if ((code[order[m]] >>> bit) & 1) h = m; else l = m; }
    return h;
  };
}

// A structure's size: nodes, leaves, depth, bytes (its nodes' and, given, its records').
export function bvhStats(bvh, primBytes = 0) {
  const nodes = bvh.nodes.length / 8;
  let leaves = 0;
  for (let i = 0; i < nodes; i++) if (bvh.nodes[i * 8 + 7] > 0) leaves++;
  return { nodes, leaves, depth: bvh.depth, bytes: bvh.nodes.byteLength + primBytes };
}

// The FPS overlay's line (cl_showfps) for the tracer's structures (renderer stats' rt.accel).
export function accelText(a) {
  const kb = (b) => `${(b / 1024).toFixed(0)} KB`;
  const ms = (v) => (v == null ? "n/a" : `${v.toFixed(1)} ms`);
  const heat = a.debug ? ` · heatmap ${a.debug}: ${a.stepsPerPixel == null || a.heatOf !== a.debug ? "…" : `${a.stepsPerPixel} steps/px (${a.nodeTestsPerPixel} node + ${a.primTestsPerPixel} prim tests)`}` : "";
  return `accel static ${a.static} ${a.staticNodes} nodes ${kb(a.staticBytes)} built ${ms(a.staticBuildMs)} · dynamic ${a.dynamic} ${a.dynamicNodes} nodes ${kb(a.dynamicBytes)} built ${ms(a.dynamicBuildMs)}${heat}`;
}

function area(mn, mx) {
  const x = Math.max(0, mx[0] - mn[0]), y = Math.max(0, mx[1] - mn[1]), z = Math.max(0, mx[2] - mn[2]);
  return x * y + y * z + z * x;
}

// ---- primitives ----

// A map box (or a mover's moving part): 4 vec4.
//   0: min.xyz, material index      1: max.xyz, ramp (content.Box.Ramp, 0 none)
//   2: a wedge's slope: outward unit normal xyz, plane offset (inside: dot(n, p) <= w)
//   3: org.xyz (a mover's offset: its pattern space, movers.js), flags (FLAG_*)
export const BOX_VEC4 = 4;
export const FLAG_LID = 1; // above the map's cut (content.Map.Cut): skipped when the eye is above it
export function packBox(out, o, b, kind, flags = 0) {
  out[o] = b.min[0]; out[o + 1] = b.min[1]; out[o + 2] = b.min[2]; out[o + 3] = kind;
  out[o + 4] = b.max[0]; out[o + 5] = b.max[1]; out[o + 6] = b.max[2]; out[o + 7] = b.ramp > 0 ? b.ramp : 0;
  const s = slopePlane(b);
  out[o + 8] = s ? s.n[0] : 0; out[o + 9] = s ? s.n[1] : 0; out[o + 10] = s ? s.n[2] : 0; out[o + 11] = s ? s.c : 0;
  out[o + 12] = b.org?.[0] ?? 0; out[o + 13] = b.org?.[1] ?? 0; out[o + 14] = b.org?.[2] ?? 0; out[o + 15] = flags;
}

// A static record (the map's structure, raytrace.js buildStatic): STAT_VEC4 vec4, a box or
// wedge (packStatBox: packBox's 4, then zeros) or a triangle (packTri: a road's face,
// engine/roadmesh.js roadMesh):
//   0: v0.xyz, material index      1: v1.xyz, TRI_MARK (a box's row 1 .w is its ramp, >= 0)
//   2: v2.xyz, n2.z                3: org.xyz (0), flags (FLAG_*, as a box's)
//   4: uv0.xy, uv1.xy              5: uv2.xy, size.xy (the face's, roadMesh's face)
//   6: n0.xyz, n2.x                7: n1.xyz, n2.y   (the corners' smoothed normals)
export const STAT_VEC4 = 8, TRI_MARK = -1;
export function packStatBox(out, o, b, kind, flags = 0) {
  packBox(out, o, b, kind, flags);
  out.fill(0, o + BOX_VEC4 * 4, o + STAT_VEC4 * 4);
}
// t: {v: [p0, p1, p2], n: [n0, n1, n2], uv: [uv0, uv1, uv2], size: [su, sv]}
export function packTri(out, o, t, kind, flags = 0) {
  const [a, b, c] = t.v, [na, nb, nc] = t.n, [ua, ub, uc] = t.uv;
  out[o] = a[0]; out[o + 1] = a[1]; out[o + 2] = a[2]; out[o + 3] = kind;
  out[o + 4] = b[0]; out[o + 5] = b[1]; out[o + 6] = b[2]; out[o + 7] = TRI_MARK;
  out[o + 8] = c[0]; out[o + 9] = c[1]; out[o + 10] = c[2]; out[o + 11] = nc[2];
  out[o + 12] = 0; out[o + 13] = 0; out[o + 14] = 0; out[o + 15] = flags;
  out[o + 16] = ua[0]; out[o + 17] = ua[1]; out[o + 18] = ub[0]; out[o + 19] = ub[1];
  out[o + 20] = uc[0]; out[o + 21] = uc[1]; out[o + 22] = t.size[0]; out[o + 23] = t.size[1];
  out[o + 24] = na[0]; out[o + 25] = na[1]; out[o + 26] = na[2]; out[o + 27] = nc[0];
  out[o + 28] = nb[0]; out[o + 29] = nb[1]; out[o + 30] = nb[2]; out[o + 31] = nc[1];
}
// The static records as trace / gridTrace take them: a box {min, max, kind, ramp, flags} or a
// triangle {tri: [v0, v1, v2], min, max (its bounds), kind, flags}.
export function unpackStatic(prims, n) {
  return Array.from({ length: n }, (_, k) => {
    const o = k * STAT_VEC4 * 4, kind = prims[o + 3], flags = prims[o + 15];
    if (prims[o + 7] < 0) {
      const tri = [0, 4, 8].map((r) => [prims[o + r], prims[o + r + 1], prims[o + r + 2]]);
      const min = [0, 1, 2].map((a) => Math.min(tri[0][a], tri[1][a], tri[2][a])), max = [0, 1, 2].map((a) => Math.max(tri[0][a], tri[1][a], tri[2][a]));
      return { tri, min, max, kind, flags };
    }
    return { min: [prims[o], prims[o + 1], prims[o + 2]], max: [prims[o + 4], prims[o + 5], prims[o + 6]], kind, ramp: prims[o + 7], flags };
  });
}

// A wedge's sloped face as a plane: unit outward normal n (internal/sim SlopeNormal) and
// c, inside where dot(n, p) <= c. The plane holds the box's low edge (the end the slope
// starts from, at min y): a wedge rising towards +x (ramp 1) starts at min x.
export function slopePlane(b) {
  if (!(b.ramp > 0)) return null;
  const n = SlopeNormal(b), ax = b.ramp <= 2 ? 0 : 2, sg = b.ramp % 2 ? 1 : -1;
  const p = [0, b.min[1], 0];
  p[ax] = sg > 0 ? b.min[ax] : b.max[ax];
  return { n, c: n[0] * p[0] + n[1] * p[1] + n[2] * p[2] };
}

// A dynamic record: DYN_VEC4 vec4. A map-material box (a mover's part) is packBox's 4 then
// (flags, DYN_BOX, 0, 0); a solid (a player's part, a car, a prop: an oriented unit cube,
// engine/gl.js solids' uModel) is the three rows of its world -> cube matrix (the cube is
// -0.5..0.5), (colour, emit), (flags, DYN_SOLID, 0, 0).
export const DYN_VEC4 = 5, DYN_BOX = 0, DYN_SOLID = 1;
export const FLAG_NO_SHADOW = 2; // casts no shadow (an emissive or see-through solid, as the raster's shadow pass)
export const FLAG_SHADOW_ONLY = 4; // only shadow rays hit it (a casing: the raster draws its prism over the traced image)
export function packDynBox(out, o, b, kind, flags = 0) {
  packBox(out, o, b, kind, flags);
  out[o + 16] = flags; out[o + 17] = DYN_BOX; out[o + 18] = 0; out[o + 19] = 0;
}
// m: a column-major affine mat4 (GL). Returns false for a degenerate one (not packed).
export function packSolid(out, o, m, color, emit, flags = 0) {
  const inv = affineInverse(m);
  if (!inv) return false;
  for (let r = 0; r < 3; r++) { out[o + r * 4] = inv[r]; out[o + r * 4 + 1] = inv[4 + r]; out[o + r * 4 + 2] = inv[8 + r]; out[o + r * 4 + 3] = inv[12 + r]; }
  out[o + 12] = color[0]; out[o + 13] = color[1]; out[o + 14] = color[2]; out[o + 15] = emit || 0;
  out[o + 16] = flags; out[o + 17] = DYN_SOLID; out[o + 18] = 0; out[o + 19] = 0;
  return true;
}
// The world bounds of a solid's unit cube under m: [min xyz, max xyz] into out at o.
export function solidBounds(out, o, m) {
  for (let a = 0; a < 3; a++) {
    const c = m[12 + a], e = 0.5 * (Math.abs(m[a]) + Math.abs(m[4 + a]) + Math.abs(m[8 + a]));
    out[o + a] = c - e; out[o + 3 + a] = c + e;
  }
}
// The inverse of a column-major affine 4x4 (null when singular).
export function affineInverse(m) {
  const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-12)) return null;
  const k = 1 / det;
  const r = [A * k, (c * h - b * i) * k, (b * f - c * e) * k, B * k, (a * i - c * g) * k, (c * d - a * f) * k, C * k, (b * g - a * h) * k, (a * e - b * d) * k];
  // r is row-major 3x3: r[row*3 + col]
  const t = [m[12], m[13], m[14]];
  const out = new Array(16).fill(0);
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) out[col * 4 + row] = r[row * 3 + col];
    out[12 + row] = -(r[row * 3] * t[0] + r[row * 3 + 1] * t[1] + r[row * 3 + 2] * t[2]);
  }
  out[15] = 1;
  return out;
}

// ---- ray tests (the WGSL's twins) ----

// The slab test: {tn, tf, axis (of the entry face), sign (-1: entered through the min face)}
// or null; the ray o + t*d for t in [tmin, tmax].
export function rayBox(o, d, min, max, tmin = 0, tmax = Infinity) {
  let tn = -Infinity, tf = Infinity, axis = -1, sign = 0;
  for (let a = 0; a < 3; a++) {
    const inv = 1 / d[a];
    let t0 = (min[a] - o[a]) * inv, t1 = (max[a] - o[a]) * inv;
    let s = -1;
    if (t0 > t1) { const t = t0; t0 = t1; t1 = t; s = 1; }
    if (t0 > tn) { tn = t0; axis = a; sign = s; }
    if (t1 < tf) tf = t1;
  }
  if (Number.isNaN(tn) || tn > tf || tf < tmin || tn > tmax) return null;
  return { tn, tf, axis, sign };
}

// A wedge: the box clipped by its slope plane. Returns {t, n} of the entry or null.
// Rays starting inside give null (as for a box: we never shade from inside a solid).
export function rayWedge(o, d, b, plane, tmin = 0, tmax = Infinity) {
  const r = rayBox(o, d, b.min, b.max, tmin, tmax);
  if (!r) return null;
  let { tn, tf } = r;
  let n = axisNormal(r.axis, r.sign);
  const dn = plane.n[0] * d[0] + plane.n[1] * d[1] + plane.n[2] * d[2];
  const on = plane.n[0] * o[0] + plane.n[1] * o[1] + plane.n[2] * o[2];
  if (Math.abs(dn) < 1e-12) { if (on > plane.c) return null; } else {
    const tp = (plane.c - on) / dn;
    if (dn < 0) { if (tp > tn) { tn = tp; n = plane.n.slice(); } } // entering the half space
    else if (tp < tf) tf = tp; // leaving it
  }
  if (tn > tf || tn < tmin || tn > tmax) return null;
  return { t: tn, n };
}

// A triangle (Möller-Trumbore, both sides): {t, u, v (the barycentrics of v1, v2), n (its
// unit normal, towards the ray's side)} for t in (tmin, tmax), or null. The barycentric bounds
// have TRI_SLACK of slack so neighbouring faces leave no crack between them on the GPU's f32.
export const TRI_SLACK = 1e-5;
export function rayTri(o, d, v0, v1, v2, tmin = 0, tmax = Infinity) {
  const e1 = sub(v1, v0), e2 = sub(v2, v0), pv = cross(d, e2), det = dot(e1, pv);
  if (Math.abs(det) < 1e-12) return null;
  const id = 1 / det, tv = sub(o, v0), u = dot(tv, pv) * id;
  if (u < -TRI_SLACK || u > 1 + TRI_SLACK) return null;
  const qv = cross(tv, e1), v = dot(d, qv) * id;
  if (v < -TRI_SLACK || u + v > 1 + TRI_SLACK) return null;
  const t = dot(e2, qv) * id;
  if (!(t > tmin && t < tmax)) return null;
  let n = cross(e1, e2);
  const l = Math.hypot(n[0], n[1], n[2]), s = dot(n, d) > 0 ? -1 / l : 1 / l;
  n = [n[0] * s, n[1] * s, n[2] * s];
  return { t, u, v, n };
}
// a static record's hit (trace's and grid.js gridTrace's leaves)
export function primHit(o, d, b, tmin, tmax) {
  if (b.tri) { const h = rayTri(o, d, b.tri[0], b.tri[1], b.tri[2], tmin, tmax); return h && { t: h.t, n: h.n }; }
  return b.ramp > 0 ? rayWedge(o, d, b, slopePlane(b), tmin, tmax) : boxHit(o, d, b, tmin, tmax);
}

export const axisNormal = (axis, sign) => { const n = [0, 0, 0]; n[axis] = sign; return n; };

// Nearest hit of o + t*d in (tmin, tmax) over a BVH of boxes and triangles (b: the
// reordered record list, as packed: unpackStatic): {t, n, i} or null. The WGSL's twin: the nearer child first, the farther one
// on the stack with its entry t (popped only while it is nearer than the best hit). steps
// (optional, {nodes, prims}): adds the node box tests and primitive tests made, as the
// heatmap (r_pt_accel_debug) counts them.
export function trace(bvh, boxes, o, d, tmin = 1e-4, tmax = Infinity, steps = null) {
  const N = bvh.nodes;
  if (!N.length || (N[7] === 0 && N[3] === 0)) return null; // empty: a root with neither children nor primitives
  const inv = [1 / safe(d[0]), 1 / safe(d[1]), 1 / safe(d[2])];
  let best = null, bt = tmax;
  if (steps) steps.nodes++;
  if (nodeT(N, 0, o, inv, bt) >= bt) return null;
  const stack = []; // [node, entry t]
  let ni = 0;
  for (;;) {
    const q = ni * 8, cnt = N[q + 7];
    let next = -1;
    if (cnt > 0) {
      for (let k = N[q + 3]; k < N[q + 3] + cnt; k++) {
        if (steps) steps.prims++;
        const b = boxes[k];
        const h = primHit(o, d, b, tmin, bt);
        if (h && h.t > tmin && h.t < bt) { best = { ...h, i: k }; bt = h.t; }
      }
    } else {
      const l = N[q + 3];
      if (steps) steps.nodes += 2;
      const tl = nodeT(N, l, o, inv, bt), tr = nodeT(N, l + 1, o, inv, bt);
      if (tl < bt && tr < bt) { if (tl <= tr) { stack.push([l + 1, tr]); next = l; } else { stack.push([l, tl]); next = l + 1; } }
      else if (tl < bt) next = l;
      else if (tr < bt) next = l + 1;
    }
    while (next < 0 && stack.length) { const [s, t] = stack.pop(); if (t < bt) next = s; }
    if (next < 0) return best;
    ni = next;
  }
}
// a node's entry t (Infinity on a miss or at/after tmax): the WGSL's nodeT
function nodeT(N, ni, o, inv, tmax) {
  const q = ni * 8;
  let tn = 0, tf = Infinity;
  for (let a = 0; a < 3; a++) {
    const t0 = (N[q + a] - o[a]) * inv[a], t1 = (N[q + 4 + a] - o[a]) * inv[a];
    tn = Math.max(tn, Math.min(t0, t1)); tf = Math.min(tf, Math.max(t0, t1));
  }
  return tn <= tf && tn < tmax ? tn : Infinity;
}
const safe = (v) => (Math.abs(v) < 1e-20 ? (v >= 0 ? 1e-20 : -1e-20) : v);

function boxHit(o, d, b, tmin, tmax) {
  const r = rayBox(o, d, b.min, b.max, tmin, tmax);
  if (!r || r.tn < tmin) return null;
  return { t: r.tn, n: axisNormal(r.axis, r.sign) };
}

// ---- ray differentials (the fwidth of a material at a primary hit) ----

// A primary ray through pixel p is D(p) = fwd + x(p)*right*tanX + y(p)*up*tanY (not
// normalised); one pixel to the right D changes by dDx = right*tanX*2/W, one up by
// dDy = up*tanY*2/H. Where the ray hits a plane with normal n at t (o + t*D), the hit
// moves by dP = t*(dD - (dot(dD, n)/dot(D, n))*D) (Igehy 1999, transfer to a plane):
// exactly the first-order difference of neighbouring pixels' hits, which is what a
// raster fragment's dFdx / dFdy of the world position is. The material then runs at
// p + dPx and p + dPy (raytrace.js: record mode) and fwidth(x) = |x(dx) - x| + |x(dy) - x|.
export function hitDifferential(D, t, n, dD) {
  const k = dot(dD, n) / dot(D, n);
  return [t * (dD[0] - k * D[0]), t * (dD[1] - k * D[1]), t * (dD[2] - k * D[2])];
}
// The ray cone (Akenine-Moller et al. 2019, "Texture level of detail strategies for real-time
// ray tracing", Ray Tracing Gems ch. 20): spread = the pixel's angle, width at the hit
// t*spread/|cos| (planar surfaces: no curvature term). The isotropic fallback (r_pt_aa 0).
export const pixelSpread = (fovY, height) => (2 * Math.tan(fovY / 2)) / height;
export const coneWidth = (t, spread, cosAngle) => (t * spread) / Math.max(Math.abs(cosAngle), 0.05);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
