// Grids for the ray tracer (r_pt_accel grid / grid2, r_pt_accel_dyn grid: docs/raytrace.md
// "Acceleration structures"): the uniform grid (one level, 3D-DDA) and the two-level grid
// (a coarse grid whose crowded cells hold a grid of their own). The primitive records stay
// as the BVH build ordered them; a grid's cells list record indices (a primitive in every
// cell its bounds touch: no splitting, no mailbox).
//
// The GPU reads one Float32Array of vec4s (the structure's nodes buffer):
//   0: grid min.xyz, nx        1: cell size.xyz, ny        2: nz, the cells' vec4, the list's vec4, 0
//   cells: two a vec4, (first, count) each: a range of the list; count < 0: a sub-grid,
//          first the vec4 of its header: (nx, ny, nz, its cells' vec4) over the cell's box
//   list: record indices, four a vec4
// Floats hold indices exactly below 2^24.
//
// gridTrace is the twin of the WGSL walk (engine/gpu/raytrace.js gridTraversal): the same
// cells in the same order, the same tests, the same counts (steps.nodes: cells visited,
// steps.prims: primitives tested; the grid's own box counts as a node, as a BVH's root).
import { rayWedge, slopePlane, rayBox, axisNormal, primHit } from "./bvh.js";

export const GRID_BUILDS = ["grid", "grid2"];
export const GRID_HDR = 3;
export const GRID_DENSITY = 4; // cells per primitive (one level)
export const GRID_TOP_DENSITY = 0.5, GRID_SUB_MIN = 6, GRID_SUB_DENSITY = 4, GRID_SUB_MAX = 8;
export const GRID_MAX = 128; // cells an axis at most (one level)

// The cells an axis for n primitives over box extent ext, density cells per primitive.
export function gridRes(ext, n, density, max) {
  const e = ext.map((v) => Math.max(v, 1e-3));
  const k = Math.cbrt((density * Math.max(n, 1)) / (e[0] * e[1] * e[2]));
  return e.map((v) => Math.max(1, Math.min(max, Math.round(v * k))));
}

// gridBuild(bounds, n, two): bounds 6 floats an item (min xyz, max xyz). Returns {nodes,
// cells, refs, subs, res}.
export function gridBuild(bounds, n, two = false) {
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], bounds[i * 6 + a]); mx[a] = Math.max(mx[a], bounds[i * 6 + 3 + a]); }
  if (!n) { for (let a = 0; a < 3; a++) { mn[a] = 0; mx[a] = 0; } }
  const ext = [0, 1, 2].map((a) => mx[a] - mn[a]);
  const res = two ? gridRes(ext, n, GRID_TOP_DENSITY, GRID_MAX) : gridRes(ext, n, GRID_DENSITY, GRID_MAX);
  const cs = ext.map((v, a) => Math.max(v, 1e-3) / res[a]);
  const top = binItems(bounds, [...Array(n).keys()], mn, cs, res);
  // the list and the sub-grids, then the layout
  const list = [], cellsOut = [], subs = [];
  const topCells = new Array(top.length);
  top.forEach((items, c) => {
    if (two && items.length > GRID_SUB_MIN) {
      const ci = [c % res[0], Math.floor(c / res[0]) % res[1], Math.floor(c / (res[0] * res[1]))];
      const smn = ci.map((v, a) => mn[a] + v * cs[a]);
      const sres = gridRes(cs, items.length, GRID_SUB_DENSITY, GRID_SUB_MAX);
      const scs = cs.map((v, a) => v / sres[a]);
      const sub = binItems(bounds, items, smn, scs, sres);
      subs.push({ c, res: sres, cells: sub });
      topCells[c] = { sub: subs.length - 1 };
    } else topCells[c] = { items };
  });
  // vec4 layout: header, top cells, sub headers + their cells, list
  const nTop = top.length;
  let v = GRID_HDR + Math.ceil(nTop / 2);
  const subAt = subs.map((s) => { const h = v; v += 1 + Math.ceil(s.cells.length / 2); return h; });
  const listBase = v;
  const range = (items) => { const first = list.length; list.push(...items); return [first, items.length]; };
  for (let c = 0; c < nTop; c++) cellsOut.push(topCells[c].items ? range(topCells[c].items) : [subAt[topCells[c].sub], -1]);
  const subRanges = subs.map((s) => s.cells.map(range));
  const total = listBase + Math.ceil(list.length / 4);
  const N = new Float32Array(Math.max(total, GRID_HDR + 1) * 4);
  N.set([mn[0], mn[1], mn[2], res[0], cs[0], cs[1], cs[2], res[1], res[2], GRID_HDR, listBase, 0], 0);
  cellsOut.forEach(([f, c], i) => { N[GRID_HDR * 4 + i * 2] = f; N[GRID_HDR * 4 + i * 2 + 1] = c; });
  subs.forEach((s, j) => {
    const h = subAt[j] * 4;
    N.set([s.res[0], s.res[1], s.res[2], subAt[j] + 1], h);
    subRanges[j].forEach(([f, c], i) => { N[h + 4 + i * 2] = f; N[h + 4 + i * 2 + 1] = c; });
  });
  list.forEach((k, i) => { N[listBase * 4 + i] = k; });
  return { nodes: N, cells: nTop + subs.reduce((s, x) => s + x.cells.length, 0), refs: list.length, subs: subs.length, res };
}

// items into the cells their bounds touch (a box on a cell's face goes in both)
function binItems(bounds, items, mn, cs, res) {
  const cells = Array.from({ length: res[0] * res[1] * res[2] }, () => []);
  const cl = (v, a) => Math.max(0, Math.min(res[a] - 1, v));
  for (const i of items) {
    const lo = [0, 1, 2].map((a) => cl(Math.floor((bounds[i * 6 + a] - mn[a]) / cs[a]), a));
    const hi = [0, 1, 2].map((a) => cl(Math.floor((bounds[i * 6 + 3 + a] - mn[a]) / cs[a]), a));
    for (let z = lo[2]; z <= hi[2]; z++) for (let y = lo[1]; y <= hi[1]; y++) for (let x = lo[0]; x <= hi[0]; x++) cells[x + res[0] * (y + res[1] * z)].push(i);
  }
  return cells;
}

// A DDA over one grid (its box lo, cell size cs, res) along o + t*d from t0: its state.
function ddaStart(lo, cs, res, o, d, inv, t0) {
  const cell = [0, 0, 0], step = [0, 0, 0], tNext = [0, 0, 0], tDelta = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const p = o[a] + d[a] * t0;
    cell[a] = Math.max(0, Math.min(res[a] - 1, Math.floor((p - lo[a]) / cs[a])));
    step[a] = d[a] >= 0 ? 1 : -1;
    tNext[a] = (lo[a] + (cell[a] + (step[a] > 0 ? 1 : 0)) * cs[a] - o[a]) * inv[a];
    tDelta[a] = cs[a] * Math.abs(inv[a]);
  }
  return { cell, step, tNext, tDelta, res, tIn: t0 };
}
// the DDA's next cell (tIn: where the ray enters it); false once it leaves the grid
function ddaStep(s) {
  const a = s.tNext[0] < s.tNext[1] ? (s.tNext[0] < s.tNext[2] ? 0 : 2) : (s.tNext[1] < s.tNext[2] ? 1 : 2);
  s.tIn = s.tNext[a];
  s.cell[a] += s.step[a];
  s.tNext[a] += s.tDelta[a];
  return s.cell[a] >= 0 && s.cell[a] < s.res[a];
}
const tExitOf = (s) => Math.min(s.tNext[0], s.tNext[1], s.tNext[2]);

// Nearest hit of o + t*d in (tmin, tmax) through a grid (gridBuild's nodes; boxes: the
// records' boxes): {t, n, i} or null; steps (optional {nodes, prims}) counts cells and tests.
export function gridTrace(grid, boxes, o, d, tmin = 1e-4, tmax = Infinity, steps = null) {
  const N = grid.nodes;
  const inv = [0, 1, 2].map((a) => 1 / (Math.abs(d[a]) < 1e-20 ? (d[a] >= 0 ? 1e-20 : -1e-20) : d[a]));
  const lo = [N[0], N[1], N[2]], cs = [N[4], N[5], N[6]], res = [N[3], N[7], N[8]];
  const hi = lo.map((v, a) => v + cs[a] * res[a]);
  if (steps) steps.nodes++; // the grid's box, as a BVH's root
  const r = rayBox(o, d, lo, hi, 0, tmax);
  if (!r) return null;
  const t0 = Math.max(r.tn, 0), tEnd = Math.min(r.tf, tmax);
  if (t0 > tEnd) return null;
  let best = null, bt = tmax;
  const top = ddaStart(lo, cs, res, o, d, inv, t0);
  let sub = null, sbase = 0;
  for (;;) {
    const s = sub || top;
    const c = s.cell[0] + s.res[0] * (s.cell[1] + s.res[1] * s.cell[2]);
    const cq = (sub ? sbase : N[9]) * 4 + c * 2;
    const first = N[cq], count = N[cq + 1];
    if (steps) steps.nodes++;
    if (!sub && count < 0) { // a sub-grid over this cell, from where the ray enters it to where it leaves
      const h = first * 4;
      const sres = [N[h], N[h + 1], N[h + 2]], scs = cs.map((v, a) => v / sres[a]);
      const slo = top.cell.map((v, a) => lo[a] + v * cs[a]);
      sub = ddaStart(slo, scs, sres, o, d, inv, top.tIn);
      sub.tEnd = tExitOf(top);
      sbase = N[h + 3];
      continue;
    }
    for (let j = 0; j < count; j++) {
      const k = N[N[10] * 4 + first + j];
      if (steps) steps.prims++;
      const b = boxes[k];
      const h = b.tri ? primHit(o, d, b, tmin, bt) : b.ramp > 0 ? rayWedge(o, d, b, slopePlane(b), tmin, bt) : boxHitIn(o, d, b, tmin, bt);
      if (h && h.t > tmin && h.t < bt) { best = { ...h, i: k }; bt = h.t; }
    }
    const tx = tExitOf(s);
    if (bt <= tx) return best;
    if (sub) {
      if (tx < sub.tEnd && ddaStep(sub)) continue;
      sub = null;
    }
    if (tExitOf(top) >= Math.min(tEnd, bt) || !ddaStep(top)) return best;
  }
}
function boxHitIn(o, d, b, tmin, tmax) {
  const r = rayBox(o, d, b.min, b.max, tmin, tmax);
  if (!r || r.tn <= tmin || r.tn >= tmax) return null;
  return { t: r.tn, n: axisNormal(r.axis, r.sign) };
}
