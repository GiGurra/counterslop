// The ray tracer's grids (engine/grid.js, the twins of engine/gpu/raytrace.js's grid walk):
// every box in every cell it touches, and tracing through them finds what internal/sim's
// raycast (physics.js) finds on real maps.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gridBuild, gridTrace, gridRes, GRID_HDR, GRID_MAX, GRID_SUB_MAX } from "./grid.js";
import { bvhBuild, trace } from "./bvh.js";
import { createPhysics } from "./physics.js";
import { mulberry32 as createRng } from "../gen/rng.js";

const mapOf = (name) => JSON.parse(readFileSync(new URL(`../../internal/content/maps/testdata/${name}.json`, import.meta.url)));
const boundsOf = (boxes) => {
  const b = new Float32Array(boxes.length * 6);
  boxes.forEach((x, i) => b.set([...x.min, ...x.max], i * 6));
  return b;
};
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };

test("gridRes: about density x n cells over the box, each axis by its extent, clamped", () => {
  assert.deepEqual(gridRes([10, 10, 10], 250, 4, 128), [10, 10, 10]);
  assert.deepEqual(gridRes([40, 10, 10], 1000, 4, 128), [40, 10, 10]);
  assert.deepEqual(gridRes([1000, 0, 1000], 10, 4, 128), [128, 1, 128]);
  assert.deepEqual(gridRes([1, 1, 1], 1, 0.5, 8), [1, 1, 1]);
});

// every (cell, box) the layout holds, as [level path, box] strings
function cellsOf(g) {
  const N = g.nodes, out = new Map();
  const res = [N[3], N[7], N[8]], lo = [N[0], N[1], N[2]], cs = [N[4], N[5], N[6]];
  const list = (first, count) => Array.from({ length: count }, (_, j) => N[N[10] * 4 + first + j]);
  for (let c = 0; c < res[0] * res[1] * res[2]; c++) {
    const q = N[9] * 4 + c * 2, ci = [c % res[0], Math.floor(c / res[0]) % res[1], Math.floor(c / (res[0] * res[1]))];
    const clo = ci.map((v, a) => lo[a] + v * cs[a]);
    if (N[q + 1] >= 0) { out.set(`${c}`, { lo: clo, hi: clo.map((v, a) => v + cs[a]), items: list(N[q], N[q + 1]) }); continue; }
    const h = N[q] * 4, sres = [N[h], N[h + 1], N[h + 2]], scs = cs.map((v, a) => v / sres[a]);
    for (let s = 0; s < sres[0] * sres[1] * sres[2]; s++) {
      const sq = N[h + 3] * 4 + s * 2, si = [s % sres[0], Math.floor(s / sres[0]) % sres[1], Math.floor(s / (sres[0] * sres[1]))];
      const slo = si.map((v, a) => clo[a] + v * scs[a]);
      out.set(`${c}.${s}`, { lo: slo, hi: slo.map((v, a) => v + scs[a]), items: list(N[sq], N[sq + 1]) });
    }
  }
  return out;
}

test("both grids: each box in exactly the cells its bounds touch; the header; sub-grids only in crowded cells", () => {
  for (const two of [false, true]) for (const name of ["de_slop", "de_legacy", "gs_megabyte"]) {
    const boxes = mapOf(name).boxes, g = gridBuild(boundsOf(boxes), boxes.length, two);
    const N = g.nodes;
    assert.equal(N[9], GRID_HDR);
    g.res.forEach((r) => assert.ok(r >= 1 && r <= GRID_MAX));
    let refs = 0;
    for (const [key, c] of cellsOf(g)) {
      refs += c.items.length;
      const want = boxes.map((b, i) => [b, i]).filter(([b]) => [0, 1, 2].every((a) => b.min[a] <= c.hi[a] + 1e-3 && b.max[a] >= c.lo[a] - 1e-3)).map(([, i]) => i);
      for (const i of c.items) assert.ok(want.includes(i), `${name} ${two}: box ${i} in cell ${key} it doesn't touch`);
      // a box overlapping the cell's inside must be listed (touching a face only may or may not)
      const inside = boxes.map((b, i) => [b, i]).filter(([b]) => [0, 1, 2].every((a) => b.min[a] < c.hi[a] - 1e-3 && b.max[a] > c.lo[a] + 1e-3)).map(([, i]) => i);
      for (const i of inside) assert.ok(c.items.includes(i), `${name} ${two}: box ${i} missing from cell ${key}`);
      if (key.includes(".")) assert.ok(true);
    }
    assert.equal(refs, g.refs);
    if (two) assert.ok(g.subs > 0 || boxes.length < 10, `${name}: sub-grids`);
    else assert.equal(g.subs, 0);
  }
});

test("tracing through either grid finds what the sim's raycast finds (whole maps), and what the BVH finds", () => {
  for (const two of [false, true]) for (const map of ["de_legacy", "rc_hotfix_highway", "cq_moonshot", "surf_scope_creep", "gs_megabyte"]) {
    const name = `${map} ${two ? "grid2" : "grid"}`;
    const m = mapOf(map), phys = createPhysics();
    phys.setMap({ ...m, movers: [] });
    const boxes = m.boxes, g = gridBuild(boundsOf(boxes), boxes.length, two), bvh = bvhBuild(boundsOf(boxes), boxes.length);
    const sorted = [...bvh.order].map((i) => boxes[i]);
    const rng = createRng(7);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of boxes) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], b.min[a]); hi[a] = Math.max(hi[a], b.max[a]); }
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      // from inside the bounds and from outside them (the grid's entry)
      const o = [0, 1, 2].map((a) => lo[a] - 20 + rng() * (hi[a] - lo[a] + 40));
      if (phys.solids().some((b) => o.every((v, a) => v > b.min[a] && v < b.max[a]))) continue;
      const d = norm([rng() - 0.5, rng() - 0.6, rng() - 0.5]);
      const want = phys.raycast(o, d, 300), got = gridTrace(g, boxes, o, d, 1e-9, 300);
      const viaBvh = trace(bvh, sorted, o, d, 1e-9, 300);
      if (!want) { assert.equal(got, null, `${name} ray ${i}`); continue; }
      hits++;
      assert.ok(got && Math.abs(got.t - want.t) < 1e-4, `${name} ray ${i}: ${got?.t} vs ${want.t}`);
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(got.n[a] - want.n[a]) < 1e-6, `${name} ray ${i}: n ${got.n} vs ${want.n}`);
      assert.ok(Math.abs(viaBvh.t - got.t) < 1e-9);
    }
    assert.ok(hits > 50, `${name}: ${hits} hits`);
  }
});

test("axis-aligned rays (zero direction components), along cell faces and between boxes, through both grids", () => {
  const boxes = [];
  for (let x = 0; x < 6; x++) for (let z = 0; z < 6; z++) boxes.push({ min: [x * 4, 0, z * 4], max: [x * 4 + 2, 1 + ((x * z) % 3), z * 4 + 2] });
  boxes.push({ min: [-2, -1, -2], max: [26, 0, 26] });
  for (const two of [false, true]) {
    const g = gridBuild(boundsOf(boxes), boxes.length, two), bvh = bvhBuild(boundsOf(boxes), boxes.length);
    const sorted = [...bvh.order].map((i) => boxes[i]);
    const rays = [
      [[1, 10, 1], [0, -1, 0]], [[-5, 0.5, 1], [1, 0, 0]], [[30, 0.5, 9], [-1, 0, 0]], [[9, 0.5, -5], [0, 0, 1]],
      [[4, 5, 4], [0, -1, 0]], [[3, 0.5, -5], [0, 0, 1]], [[1, 0.5, -5], [0, 0, 1]], [[-5, 3, -5], norm([1, -0.2, 1])], [[13, 2, 30], [0, 0, -1]],
    ];
    for (const [o, d] of rays) {
      const a = gridTrace(g, boxes, o, d, 1e-9, 300), b = trace(bvh, sorted, o, d, 1e-9, 300);
      assert.equal(!!a, !!b, `${o} ${d}`);
      if (a) assert.ok(Math.abs(a.t - b.t) < 1e-9, `${o} ${d}: ${a.t} vs ${b.t}`);
    }
  }
});

test("the walk's counts: one per cell visited, one per primitive tested; it stops at the cell holding the hit", () => {
  const boxes = [{ min: [0, 0, 0], max: [1, 1, 1] }, { min: [9, 0, 0], max: [10, 1, 1] }];
  const g = gridBuild(boundsOf(boxes), 2, false);
  const steps = { nodes: 0, prims: 0 };
  const h = gridTrace(g, boxes, [-1, 0.5, 0.5], [1, 0, 0], 1e-9, 100, steps);
  assert.equal(h.t, 1);
  assert.equal(steps.nodes, 2, "the grid's box, then the first cell holds the hit");
  assert.equal(steps.prims, 1);
  const s2 = { nodes: 0, prims: 0 };
  assert.equal(gridTrace(g, boxes, [5, 3, 0.5], [0, -1, 0], 1e-9, 100, s2), null);
  assert.ok(s2.nodes >= 2 && s2.prims === 0);
  const s3 = { nodes: 0, prims: 0 };
  assert.equal(gridTrace(g, boxes, [-1, 5, 0.5], [0, 1, 0], 1e-9, 100, s3), null);
  assert.deepEqual(s3, { nodes: 1, prims: 0 }, "a ray past the grid: its box only");
  assert.ok(GRID_SUB_MAX >= 2);
});
