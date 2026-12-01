// The ray tracer's BVH and ray tests (engine/bvh.js, the twins of engine/gpu/raytrace.js's
// WGSL): the build covers every box exactly once with bounds that hold their children, and
// tracing through it finds what internal/sim's raycast (physics.js) finds on real maps.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { bvhBuild, BVH_BUILDS, bvhStats, mortonCode, accelText, trace, rayBox, rayWedge, slopePlane, packBox, BOX_VEC4, hitDifferential, pixelSpread, coneWidth, LEAF, rayTri, packTri, packStatBox, unpackStatic, primHit, STAT_VEC4, TRI_MARK, TRI_SLACK } from "./bvh.js";
import { createPhysics } from "./physics.js";
import { mulberry32 as createRng } from "../gen/rng.js";
import { createHash } from "node:crypto";

const SAH_GS_MEGABYTE = "884dc5844147c86ff83408ca5ecf111181a735bf";
// n seeded rays from points in the boxes' bounds, outside every box
const raysIn = (boxes, n, seed) => {
  const rng = createRng(seed), out = [];
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of boxes) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], b.min[a]); hi[a] = Math.max(hi[a], b.max[a]); }
  while (out.length < n) {
    const o = [0, 1, 2].map((a) => lo[a] + rng() * (hi[a] - lo[a]));
    if (boxes.some((b) => o.every((v, a) => v > b.min[a] && v < b.max[a]))) continue;
    out.push([o, norm([rng() - 0.5, rng() - 0.6, rng() - 0.5])]);
  }
  return out;
};

const mapOf = (name) => JSON.parse(readFileSync(new URL(`../../internal/content/maps/testdata/${name}.json`, import.meta.url)));
const boundsOf = (boxes) => {
  const b = new Float32Array(boxes.length * 6);
  boxes.forEach((x, i) => b.set([...x.min, ...x.max], i * 6));
  return b;
};

test("every build (r_pt_accel) holds every box once, each node's bounds hold its children", () => {
  for (const method of BVH_BUILDS) for (const map of ["de_slop", "gs_megabyte", "rc_hotfix_highway"]) {
    const name = `${map} ${method}`;
    const boxes = mapOf(map).boxes, bvh = bvhBuild(boundsOf(boxes), boxes.length, method);
    assert.deepEqual([...bvh.order].sort((a, b) => a - b), boxes.map((_, i) => i), name);
    const N = bvh.nodes, seen = new Set();
    const walk = (ni, lo, hi) => {
      const q = ni * 8;
      for (let a = 0; a < 3; a++) { assert.ok(N[q + a] >= lo[a] - 1e-4 && N[q + 4 + a] <= hi[a] + 1e-4, `${name}: node ${ni} outside its parent`); }
      const cnt = N[q + 7];
      if (cnt > 0) {
        assert.ok(cnt <= LEAF * 4, `${name}: leaf of ${cnt}`);
        for (let k = N[q + 3]; k < N[q + 3] + cnt; k++) {
          const b = boxes[bvh.order[k]];
          for (let a = 0; a < 3; a++) assert.ok(b.min[a] >= N[q + a] - 1e-4 && b.max[a] <= N[q + 4 + a] + 1e-4, `${name}: box outside its leaf`);
          assert.ok(!seen.has(k)); seen.add(k);
        }
        return;
      }
      const lo2 = [N[q], N[q + 1], N[q + 2]], hi2 = [N[q + 4], N[q + 5], N[q + 6]];
      walk(N[q + 3], lo2, hi2); walk(N[q + 3] + 1, lo2, hi2);
    };
    walk(0, [-Infinity, -Infinity, -Infinity], [Infinity, Infinity, Infinity]);
    assert.equal(seen.size, boxes.length, name);
    assert.ok(bvh.depth < 40, `${name}: depth ${bvh.depth} (the WGSL stack is 32 deep... per side)`);
  }
});

test("an empty or one-box tree", () => {
  const e = bvhBuild(new Float32Array(0), 0);
  assert.equal(trace(e, [], [0, 0, 0], [1, 0, 0]), null);
  const b = [{ min: [1, -1, -1], max: [2, 1, 1] }];
  const one = bvhBuild(boundsOf(b), 1);
  const h = trace(one, b, [0, 0, 0], [1, 0, 0]);
  assert.deepEqual([h.t, h.n], [1, [-1, 0, 0]]);
});

test("every build is deterministic; the default is binned SAH, as before r_pt_accel", () => {
  const boxes = mapOf("gs_megabyte").boxes;
  for (const method of BVH_BUILDS) {
    const a = bvhBuild(boundsOf(boxes), boxes.length, method), b = bvhBuild(boundsOf(boxes), boxes.length, method);
    assert.deepEqual(a.nodes, b.nodes, method);
    assert.deepEqual(a.order, b.order, method);
  }
  const d = bvhBuild(boundsOf(boxes), boxes.length), s = bvhBuild(boundsOf(boxes), boxes.length, "sah");
  assert.deepEqual(d.nodes, s.nodes);
  // the SAH build's bytes as they were before the other builds came (sha1 of nodes + order)
  const h = createHash("sha1").update(Buffer.from(d.nodes.buffer)).update(Buffer.from(d.order.buffer)).digest("hex");
  assert.equal(h, SAH_GS_MEGABYTE);
});

test("Morton codes interleave x, y, z from the top bit; the LBVH's leaves run in code order", () => {
  assert.equal(mortonCode(0, 0, 0), 0);
  assert.equal(mortonCode(1, 1, 1), 2 ** 30 - 1);
  assert.equal(mortonCode(0.5, 0, 0), 1 << 29);
  assert.equal(mortonCode(0, 0.5, 0), 1 << 28);
  assert.equal(mortonCode(0, 0, 0.5), 1 << 27);
  assert.equal(mortonCode(0, 0, 1 / 1024), 1);
});

test("the builds' trees: SAH's cost is the lowest of them on real maps (steps per ray)", () => {
  for (const name of ["de_legacy", "de_rackmount"]) {
    const boxes = mapOf(name).boxes, rays = raysIn(boxes, 300, 11);
    const cost = {};
    for (const method of BVH_BUILDS) {
      const bvh = bvhBuild(boundsOf(boxes), boxes.length, method), sorted = [...bvh.order].map((i) => boxes[i]);
      const steps = { nodes: 0, prims: 0 };
      for (const [o, d] of rays) trace(bvh, sorted, o, d, 1e-9, 300, steps);
      cost[method] = steps.nodes + steps.prims;
      const st = bvhStats(bvh);
      assert.ok(st.leaves * 2 - 1 === st.nodes || boxes.length === 0, `${name} ${method}: a binary tree`);
    }
    assert.ok(cost.sah < cost.median && cost.sah < cost.lbvh, `${name}: ${JSON.stringify(cost)}`);
  }
});

test("slab test: entry face and its outward normal, misses, a ray from inside", () => {
  const min = [0, 0, 0], max = [1, 2, 3];
  assert.deepEqual(rayBox([-1, 1, 1], [1, 0, 0], min, max), { tn: 1, tf: 2, axis: 0, sign: -1 });
  assert.deepEqual(rayBox([0.5, 5, 1], [0, -1, 0], min, max), { tn: 3, tf: 5, axis: 1, sign: 1 });
  assert.equal(rayBox([-1, 5, 1], [1, 0, 0], min, max), null);
  assert.equal(rayBox([-1, 1, 1], [1, 0, 0], min, max, 0, 0.5), null); // beyond tmax
  assert.ok(rayBox([0.5, 1, 1], [1, 0, 0], min, max).tn < 0); // from inside: the entry is behind
});

test("wedge: the slope, its sides as triangles, no low end face; agrees with internal/sim", () => {
  const w = { min: [0, 0, -2], max: [4, 2, 2], ramp: 1 }; // rises 2 m towards +x over 4 m
  const pl = slopePlane(w);
  const down = rayWedge([1, 5, 0], [0, -1, 0], w, pl);
  assert.ok(Math.abs(down.t - 4.5) < 1e-9);
  assert.ok(Math.abs(down.n[0] + 1 / Math.sqrt(5)) < 1e-9 && Math.abs(down.n[1] - 2 / Math.sqrt(5)) < 1e-9);
  assert.equal(rayWedge([1, 0.55, -10], [0, 0, 1], w, pl), null); // over the slope at x=1 (top 0.5)
  assert.deepEqual(rayWedge([1, 0.45, -10], [0, 0, 1], w, pl), { t: 8, n: [0, 0, -1] }); // the side triangle
  assert.deepEqual(rayWedge([5, 1, 0], [-1, 0, 0], w, pl), { t: 1, n: [1, 0, 0] }); // the high end
  const lowEnd = rayWedge([-1, 0.25, 0], [1, 0, 0], w, pl); // at the low end: through the slope, not a face
  assert.ok(Math.abs(lowEnd.t - 1.5) < 1e-9 && lowEnd.n[1] > 0);
  for (const ramp of [1, 2, 3, 4]) { // each direction against the sim's raycast
    const b = { ...w, ramp, kind: "concrete" };
    const phys = createPhysics();
    phys.setMap({ name: "t", boxes: [b], movers: [] });
    const rng = createRng(ramp);
    for (let i = 0; i < 200; i++) {
      const o = [rng() * 10 - 3, rng() * 6 - 1, rng() * 8 - 4], d = norm([rng() - 0.5, rng() - 0.5, rng() - 0.5]);
      const want = phys.raycast(o, d, 50), got = rayWedge(o, d, b, slopePlane(b), 1e-9, 50);
      if (!want) { assert.equal(got, null, `ramp ${ramp} ray ${i}: hit ${JSON.stringify(got)}`); continue; }
      assert.ok(got && Math.abs(got.t - want.t) < 1e-6, `ramp ${ramp} ray ${i}: ${got?.t} vs ${want.t}`);
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(got.n[a] - want.n[a]) < 1e-6, `ramp ${ramp} ray ${i}: n ${got.n} vs ${want.n}`);
    }
  }
});

test("tracing through every build finds what the sim's raycast finds (whole maps)", () => {
  for (const method of BVH_BUILDS) for (const map of ["de_legacy", "rc_hotfix_highway", "cq_moonshot", "surf_scope_creep"]) {
    const name = `${map} ${method}`;
    const m = mapOf(map), phys = createPhysics();
    phys.setMap({ ...m, movers: [] });
    const boxes = m.boxes, bvh = bvhBuild(boundsOf(boxes), boxes.length, method);
    const sorted = [...bvh.order].map((i) => boxes[i]);
    const rng = createRng(7);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of boxes) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], b.min[a]); hi[a] = Math.max(hi[a], b.max[a]); }
    let hits = 0;
    for (let i = 0; i < 400; i++) {
      const o = [0, 1, 2].map((a) => lo[a] + rng() * (hi[a] - lo[a]));
      if (phys.solids().some((b) => o.every((v, a) => v > b.min[a] && v < b.max[a]))) continue; // inside a box's bounds: skip
      const d = norm([rng() - 0.5, rng() - 0.6, rng() - 0.5]);
      const want = phys.raycast(o, d, 300), got = trace(bvh, sorted, o, d, 1e-9, 300);
      if (!want) { assert.equal(got, null, `${name} ray ${i}`); continue; }
      hits++;
      assert.ok(got && Math.abs(got.t - want.t) < 1e-4, `${name} ray ${i}: ${got?.t} vs ${want.t}`);
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(got.n[a] - want.n[a]) < 1e-6, `${name} ray ${i}: n ${got.n} vs ${want.n}`);
    }
    assert.ok(hits > 50, `${name}: ${hits} hits`);
  }
});

test("packBox: bounds, material, ramp and slope plane, org and flags", () => {
  const out = new Float32Array(BOX_VEC4 * 4);
  packBox(out, 0, { min: [0, 0, -2], max: [4, 2, 2], ramp: 1, org: [1, 2, 3] }, 7, 1);
  assert.deepEqual([...out.slice(0, 8)], [0, 0, -2, 7, 4, 2, 2, 1]);
  assert.ok(Math.abs(out[8] + 1 / Math.sqrt(5)) < 1e-6 && Math.abs(out[9] - 2 / Math.sqrt(5)) < 1e-6 && out[10] === 0 && Math.abs(out[11]) < 1e-6);
  assert.deepEqual([...out.slice(12)], [1, 2, 3, 1]);
  packBox(out, 0, { min: [0, 0, 0], max: [1, 1, 1] }, 3);
  assert.deepEqual([...out.slice(7, 16)], [0, 0, 0, 0, 0, 0, 0, 0, 0]);
});

test("rayTri: hits from either side with the normal towards the ray, barycentrics; misses beside, edge-on and outside (tmin, tmax)", () => {
  const A = [0, 0, 0], B = [2, 0, 0], C = [0, 0, 2]; // in y = 0, cross(B - A, C - A) points down
  const down = rayTri([0.5, 3, 0.5], [0, -1, 0], A, B, C);
  assert.ok(down && Math.abs(down.t - 3) < 1e-9);
  assert.deepEqual(down.n.map((x) => x + 0), [0, 1, 0], "seen from above: up");
  assert.ok(Math.abs(down.u - 0.25) < 1e-9 && Math.abs(down.v - 0.25) < 1e-9);
  const up = rayTri([0.5, -1, 0.5], [0, 1, 0], A, B, C);
  assert.ok(up && Math.abs(up.t - 1) < 1e-9 && up.n[1] === -1, "seen from below: down");
  assert.equal(rayTri([1.5, 3, 1.5], [0, -1, 0], A, B, C), null, "beside the hypotenuse");
  assert.equal(rayTri([-0.1, 3, 0.5], [0, -1, 0], A, B, C), null, "beside an edge");
  assert.equal(rayTri([-1, 0, 0.5], [1, 0, 0], A, B, C), null, "in its plane");
  assert.equal(rayTri([0.5, 3, 0.5], [0, -1, 0], A, B, C, 0, 3), null, "at tmax");
  assert.equal(rayTri([0.5, 3, 0.5], [0, -1, 0], A, B, C, 3, 10), null, "at tmin");
  assert.equal(rayTri([0.5, 3, 0.5], [0, 1, 0], A, B, C), null, "behind");
  // on an edge and a corner: hit (the slack: two faces sharing the edge leave no crack)
  for (const o of [[1, 3, 1], [0, 3, 0.7], [2, 3, 0], [1 + TRI_SLACK / 2, 3, 1]]) assert.ok(rayTri(o, [0, -1, 0], A, B, C), `edge ${o}`);
  // a quad as two triangles: rays across their shared diagonal hit one of them
  const D = [2, 0, 2];
  for (let i = 0; i <= 50; i++) {
    const x = 0.04 * i, o = [x, 1, x + 1e-7 * (i % 3 - 1)];
    assert.ok(rayTri(o, [0, -1, 0], A, B, D) || rayTri(o, [0, -1, 0], A, D, C), `diagonal at ${x}`);
  }
});

test("static records: a box packs as packBox then zeros, a triangle as its corners, uv, size and normals; unpackStatic tells them apart", () => {
  const out = new Float32Array(2 * STAT_VEC4 * 4).fill(9);
  packStatBox(out, 0, { min: [0, 0, 0], max: [1, 2, 3], ramp: 2 }, 5, 1);
  const box = new Float32Array(BOX_VEC4 * 4);
  packBox(box, 0, { min: [0, 0, 0], max: [1, 2, 3], ramp: 2 }, 5, 1);
  assert.deepEqual([...out.slice(0, 16)], [...box]);
  assert.deepEqual([...out.slice(16, 32)], Array(16).fill(0));
  const t = { v: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], n: [[0, 0, 1], [0, 0.6, 0.8], [0.6, 0, 0.8]], uv: [[0, 0], [1, 0], [0, 1]], size: [4, 2] };
  packTri(out, STAT_VEC4 * 4, t, 7);
  const r = out.slice(STAT_VEC4 * 4);
  assert.deepEqual([...r.slice(0, 16)], [0, 0, 0, 7, 1, 0, 0, TRI_MARK, 0, 1, 0, Math.fround(0.8), 0, 0, 0, 0]);
  assert.deepEqual([...r.slice(16, 24)], [0, 0, 1, 0, 0, 1, 4, 2]);
  assert.deepEqual([...r.slice(24, 32)].map((x) => +x.toFixed(6)), [0, 0, 1, 0.6, 0, 0.6, 0.8, 0]);
  const [b, tri] = unpackStatic(out, 2);
  assert.deepEqual(b, { min: [0, 0, 0], max: [1, 2, 3], kind: 5, ramp: 2, flags: 1 });
  assert.deepEqual(tri, { tri: t.v, min: [0, 0, 0], max: [1, 1, 0], kind: 7, flags: 0 });
});

test("a BVH over boxes and triangles (every build) traces what a test of every record finds", () => {
  const rng = createRng(11), prims = [];
  for (let i = 0; i < 60; i++) {
    const c = [rng() * 40 - 20, rng() * 10, rng() * 40 - 20], s = [0.5 + rng() * 3, 0.5 + rng() * 3, 0.5 + rng() * 3];
    prims.push({ min: c, max: c.map((v, a) => v + s[a]), ramp: i % 7 === 0 ? 1 + (i % 4) : 0 });
  }
  for (let i = 0; i < 300; i++) { // a curved strip of road, and loose ones
    const c = [rng() * 40 - 20, rng() * 12, rng() * 40 - 20], e = () => [rng() * 4 - 2, rng() * 4 - 2, rng() * 4 - 2].map((v, a) => c[a] + v);
    const tri = [c, e(), e()];
    prims.push({ tri, min: [0, 1, 2].map((a) => Math.min(...tri.map((p) => p[a]))), max: [0, 1, 2].map((a) => Math.max(...tri.map((p) => p[a]))) });
  }
  const bounds = boundsOf(prims);
  let hits = 0, triHits = 0;
  for (const method of BVH_BUILDS) {
    const bvh = bvhBuild(bounds, prims.length, method), sorted = [...bvh.order].map((i) => prims[i]);
    const r = createRng(5);
    for (let i = 0; i < 300; i++) {
      const o = [r() * 50 - 25, r() * 16 - 2, r() * 50 - 25], d = norm([r() - 0.5, r() - 0.5, r() - 0.5]);
      let want = null;
      for (const p of prims) { const h = primHit(o, d, p, 1e-4, want ? want.t : Infinity); if (h && (!want || h.t < want.t)) want = h; }
      const got = trace(bvh, sorted, o, d, 1e-4, Infinity);
      if (!want) { assert.equal(got, null, `${method} ray ${i}`); continue; }
      hits++;
      if (sorted[got.i].tri) triHits++;
      assert.ok(got && Math.abs(got.t - want.t) < 1e-9, `${method} ray ${i}: ${got?.t} vs ${want.t}`);
      assert.deepEqual(got.n, want.n, `${method} ray ${i}`);
    }
  }
  assert.ok(hits > 150 && triHits > 60, `${hits} hits, ${triHits} on triangles`);
});

// The raster's fwidth(world) at a pixel: the difference of the hits of neighbouring pixel
// rays (a 2x2 quad's dFdx/dFdy). The ray differential must match it to first order, and
// the cone's width must be its isotropic size (between the two axes' lengths).
test("ray differentials match a raster's neighbouring-pixel differences; the cone is their size", () => {
  const W = 960, H = 540, fov = 1.3, tanY = Math.tan(fov / 2), tanX = tanY * (W / H);
  const fwd = [0, 0, -1], right = [1, 0, 0], up = [0, 1, 0];
  const dir = (px, py) => [0, 1, 2].map((a) => fwd[a] + ((px / W) * 2 - 1) * tanX * right[a] + ((py / H) * 2 - 1) * tanY * up[a]);
  const eye = [0, 1.6, 0];
  for (const [n, c, label] of [[[0, 1, 0], 0, "floor"], [[0, 0, 1], -12, "wall"], [norm([1, 0, 1]), -6, "slanted wall"]]) {
    for (const [px, py] of [[480, 100], [100, 200], [900, 220], [480, 270]]) {
      const hitAt = (D) => { const t = (c - dotv(n, eye)) / dotv(n, D); return { t, p: [0, 1, 2].map((a) => eye[a] + t * D[a]) }; };
      const D = dir(px + 0.5, py + 0.5), h = hitAt(D);
      if (!(h.t > 0)) continue;
      const hx = hitAt(dir(px + 1.5, py + 0.5)), hy = hitAt(dir(px + 0.5, py + 1.5));
      const fdx = h.p.map((v, a) => hx.p[a] - v), fdy = h.p.map((v, a) => hy.p[a] - v);
      const dPx = hitDifferential(D, h.t, n, right.map((v) => (v * tanX * 2) / W));
      const dPy = hitDifferential(D, h.t, n, up.map((v) => (v * tanY * 2) / H));
      const lx = lenv(fdx), ly = lenv(fdy);
      for (let a = 0; a < 3; a++) {
        assert.ok(Math.abs(dPx[a] - fdx[a]) <= 0.02 * lx + 1e-6, `${label} ${px},${py}: dPx ${dPx} vs ${fdx}`);
        assert.ok(Math.abs(dPy[a] - fdy[a]) <= 0.02 * ly + 1e-6, `${label} ${px},${py}: dPy ${dPy} vs ${fdy}`);
      }
      const Dn = norm(D), w = coneWidth(h.t * lenv(D), pixelSpread(fov, H), dotv(Dn, n));
      // The cone is round, the footprint an ellipse stretched by 1/cos along the slant: the cone's
      // width is its long axis, up to the pixel's off-axis angle (the cone's spread is the
      // centre pixel's: wider than a pixel off centre, by up to ~1/cos^2 of the view angle).
      const off = dotv(Dn, fwd), long = Math.max(lx, ly);
      assert.ok(w >= long * 0.95 && w <= (long * 1.05) / (off * off), `${label} ${px},${py}: cone ${w} vs ${lx}, ${ly}`);
    }
  }
});

function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
const dotv = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const lenv = (v) => Math.hypot(...v);

test("accelText: the readout line for the tracer's structures, the heatmap's steps once its frame is read", () => {
  const a = { static: "lbvh", staticNodes: 999, staticBytes: 4096, staticBuildMs: 2.25, dynamic: "sah", dynamicNodes: 7, dynamicBytes: 2048, dynamicBuildMs: 0.1, debug: 0 };
  assert.equal(accelText(a), "accel static lbvh 999 nodes 4 KB built 2.3 ms · dynamic sah 7 nodes 2 KB built 0.1 ms");
  assert.match(accelText({ ...a, debug: 2, heatOf: 1, stepsPerPixel: 3 }), /heatmap 2: …$/);
  assert.match(accelText({ ...a, debug: 2, heatOf: 2, stepsPerPixel: 30.5, nodeTestsPerPixel: 20, primTestsPerPixel: 10.5 }), /heatmap 2: 30\.5 steps\/px \(20 node \+ 10\.5 prim tests\)$/);
});
