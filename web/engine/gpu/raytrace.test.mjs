// The ray tracer's scene on the CPU (engine/gpu/raytrace.js): what goes into its BVHs and
// records, the viewmodel's screen rectangle, the uniform block, and the shading library
// it asks the translator for. The GPU side runs in scenario renderer-pathtrace(-lights).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildStatic, staticBoxes, staticTris, buildDynamic, overlayRect, rtUniforms, rtSource, rtWgsl, RT_UNIFORM_BYTES, RT_WGSL, PT_ACCELS, ACCEL_DEBUG_MAX, heatMax, HEAT_RAMP, heatColor, heatShadowMode, walkOf, accelFor, PT_ACCELS_DYN } from "./raytrace.js";
import { STAT_VEC4, DYN_VEC4, FLAG_LID, FLAG_NO_SHADOW, FLAG_SHADOW_ONLY, DYN_SOLID, DYN_BOX, affineInverse, solidBounds, trace, unpackStatic, rayTri } from "../bvh.js";
import { replacedByMover } from "../movers.js";
import { gridTrace } from "../grid.js";
import { createPhysics } from "../physics.js";
import { roadHulls } from "../roadmesh.js";
import { mulberry32 } from "../../gen/rng.js";
import { createRing } from "../../game/marks.js";
import { mul, perspective, fpsView, translate, scale, rotY } from "../math.js";
import { MATERIALS } from "../../assets/materials/index.js";
import { PALETTE } from "../../assets/palette.js";
import { SKY } from "../../assets/sky.js";

const mapOf = (name) => JSON.parse(readFileSync(new URL(`../../../internal/content/maps/testdata/${name}.json`, import.meta.url)));
const kindIndex = Object.fromEntries(MATERIALS.map((m, i) => [m.name, i]));
const look = { palette: PALETTE, materials: MATERIALS, sky: SKY };
const unpackBoxes = unpackStatic;
const norm3 = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };

test("static scene: every drawn box once (movers' stand-ins out), water surfaces in, the lid flagged", () => {
  const rack = mapOf("de_rackmount");
  const st = buildStatic(rack, kindIndex);
  const drawn = rack.boxes.filter((b) => !replacedByMover(b, rack.movers || []));
  assert.equal(st.count, drawn.length);
  const boxes = unpackBoxes(st.prims, st.count);
  const lid = boxes.filter((b) => b.flags & FLAG_LID);
  assert.equal(lid.length, drawn.filter((b) => b.min[1] >= rack.cut).length);
  assert.ok(lid.length > 0, "de_rackmount has a lid above its cut");
  for (const b of boxes) assert.equal(!!(b.flags & FLAG_LID), b.min[1] >= rack.cut);
  // hits through the packed records find what the map's boxes give
  const hit = trace({ nodes: st.nodes }, boxes, [0, 40, 0], [0, -1, 0]);
  assert.ok(hit && hit.n[1] === 1);

  const harbor = mapOf("lab_harbor");
  const hs = buildStatic(harbor, kindIndex);
  const water = unpackBoxes(hs.prims, hs.count).filter((b) => b.kind === kindIndex.water);
  assert.equal(water.length, harbor.water.length);
  assert.ok(Math.abs(water[0].max[1] - water[0].min[1] - 0.02) < 1e-5, "a thin slab at the top");
  const ramps = unpackBoxes(hs.prims, hs.count).filter((b) => b.ramp > 0);
  assert.equal(ramps.length, harbor.boxes.filter((b) => b.ramp > 0).length);

  const empty = buildStatic({ boxes: [] }, kindIndex);
  assert.equal(empty.count, 0);
  assert.equal(empty.nodes.length, 8);
  assert.equal(st.tris, 0, "no roads, no triangles");
});

test("static scene with roads (lab_stunt): the road faces as triangles after the boxes, never lid; traced, the roads the sim's raycast finds", () => {
  const stunt = mapOf("lab_stunt");
  const st = buildStatic(stunt, kindIndex);
  const { idx } = staticTris(stunt, kindIndex);
  assert.equal(st.tris, idx.length / 3);
  assert.ok(st.tris > 10000, `${st.tris} triangles`);
  assert.equal(st.count, staticBoxes(stunt, kindIndex).length + st.tris);
  assert.equal(st.prims.length, st.count * STAT_VEC4 * 4);
  const recs = unpackStatic(st.prims, st.count), tris = recs.filter((r) => r.tri);
  assert.equal(tris.length, st.tris);
  const mats = new Set(roadHulls(stunt).map((h) => kindIndex[h.mat]));
  for (const t of tris) { assert.equal(t.flags, 0); assert.ok(mats.has(t.kind), `kind ${t.kind}`); }
  // straight down onto the road decks, and slanted rays through the loop and the wall ride:
  // the traced triangles agree with internal/sim's hulls (World.RayRoads through physics.js)
  const phys = createPhysics();
  phys.setMap({ ...stunt, movers: [] });
  const hulls = roadHulls(stunt), rng = mulberry32(3);
  let roads = 0;
  for (let i = 0; i < 200; i++) {
    // at a face's centre (not a corner or an edge, where which face is hit is a tie), from
    // above it or from off its outside
    const h = hulls[Math.floor(rng() * hulls.length)], fi = Math.floor(rng() * h.f.length), f = h.f[fi], pl = h.p[fi];
    const v = [0, 1, 2].map((a) => f.reduce((s, k) => s + h.v[k][a], 0) / f.length);
    // (straight down, a little off the centre: a ray exactly in a node's face plane with a zero
    // direction component misses the node, here and on the GPU, a tie of no width)
    const o = i % 2 ? [v[0] + 0.013, v[1] + 6, v[2] + 0.007] :[0, 1, 2].map((a) => v[a] + pl[a] * 4 + (rng() - 0.5) * 3);
    const d = i % 2 ? [0, -1, 0] : norm3([v[0] - o[0], v[1] - o[1], v[2] - o[2]]);
    // (a start inside a road (another hull's: a curb overlapping the deck) sees the face it
    // leaves through on the GPU, never in the sim's raycast: not a case either draws)
    if (hulls.some((q) => q.p.every((p) => p[0] * o[0] + p[1] * o[1] + p[2] * o[2] - p[3] < 0))) continue;
    const want = phys.raycast(o, d, 300), got = trace({ nodes: st.nodes }, recs, o, d, 1e-4, 300);
    if (!want) { assert.equal(got, null, `ray ${i}`); continue; }
    assert.ok(got && Math.abs(got.t - want.t) < 2e-3, `ray ${i}: ${got?.t} vs ${want.t}`);
    if (recs[got.i].tri) {
      roads++;
      for (let a = 0; a < 3; a++) assert.ok(Math.abs(got.n[a] - want.n[a]) < 2e-3, `ray ${i}: n ${got.n} vs ${want.n}`);
    }
  }
  assert.ok(roads > 100, `${roads} rays on a road`);
  // and the tracer's statT tests them (row 1 .w < 0), its hit shading interpolates them: in the
  // pipelines for a map with roads (tris) only; without, the WGSL is the boxes' alone (its size:
  // SwiftShader's compiler crashes past one, lab_lights' lamps are near it)
  for (const mode of ["hard", "cone", "denoise"]) for (const walk of [undefined, { stat: "grid", dyn: "grid" }]) {
    const w = rtWgsl(mode, false, 0, walk, true);
    assert.match(w, /if \(b\.w < 0\.0\) \{ return triHit\(/, mode);
    assert.match(w, /let h = shadeTri\(base, p, hs\.x \/ len, D, dDx, dDy, spread\);/, mode);
    assert.equal(/fn triHit\(/.test(rtWgsl(mode, false, 0, walk)), false, `${mode}: no triangles without roads`);
    assert.equal(/shadeTri|q\.tri/.test(rtWgsl(mode, false, 0, walk)), false, mode);
  }
  assert.match(rtSource(look, new Set([0]), true, "hard", false, 0, undefined, true).wgsl, /fn shadeTri\(/);
});

test("dynamic scene: movers' parts and opaque solids in the BVH, see-through ones left to the raster, the viewmodel after", () => {
  const moon = mapOf("lab_crusher");
  const solid = (m, extra = {}) => ({ m, color: [1, 0, 0], emit: 0, alpha: 1, ...extra });
  const f = {
    time: 3, moverTime: 3,
    solids: [solid(translate(1, 2, 3)), solid(scale(2, 1, 1), { alpha: 0.5 }), solid(translate(0, 1, 0), { emit: 1 }), solid(scale(0, 0, 0))],
    overlay: [solid(mul(translate(0, 1.5, -0.5), scale(0.1, 0.1, 0.4)))],
  };
  const d = buildDynamic(f, moon.movers, kindIndex);
  const parts = d.n - 3; // three solids reach it: the opaque, the emissive and the degenerate one
  assert.ok(parts > 0, "lab_crusher's movers have parts");
  assert.equal(d.ovN, 1);
  assert.equal(d.ovBase, d.n);
  assert.equal(d.floats, (d.n + 1) * DYN_VEC4 * 4);
  const rec = (k) => d.prims.slice(k * DYN_VEC4 * 4, (k + 1) * DYN_VEC4 * 4);
  const kinds = Array.from({ length: d.n }, (_, k) => rec(k)[17]);
  assert.equal(kinds.filter((t) => t === DYN_BOX).length, parts);
  assert.equal(kinds.filter((t) => t === DYN_SOLID).length, 3);
  const emissive = Array.from({ length: d.n }, (_, k) => rec(k)).find((r) => r[17] === DYN_SOLID && r[15] === 1);
  assert.equal(emissive[16] & FLAG_NO_SHADOW, FLAG_NO_SHADOW, "emissive solids cast no shadow (the raster's shadow pass skips them)");
  const ov = rec(d.ovBase);
  assert.equal(ov[17], DYN_SOLID);
  assert.equal(ov[16] & FLAG_NO_SHADOW, FLAG_NO_SHADOW);
  // a solid's record is the inverse of its matrix: the cube's centre maps to the origin
  const r = Array.from({ length: d.n }, (_, k) => rec(k)).find((x) => x[17] === DYN_SOLID && x[3] === -1 && x[7] === -2);
  assert.ok(r, "translate(1, 2, 3)'s inverse rows");
  // reuse: a second frame into the same scratch
  const scratch = {};
  buildDynamic(f, [], kindIndex, scratch);
  const again = buildDynamic({ ...f, solids: [] }, [], kindIndex, scratch);
  assert.equal(again.n, 0);
  assert.equal(again.ovN, 1);
  assert.equal(buildDynamic({ time: 0 }, null, kindIndex).n, 0);
});

test("affine inverse, solid bounds", () => {
  const m = mul(translate(1, 2, 3), mul(rotY(0.7), scale(2, 3, 4)));
  const inv = affineInverse(m), id = mul(inv, m);
  for (let i = 0; i < 16; i++) assert.ok(Math.abs(id[i] - (i % 5 === 0 ? 1 : 0)) < 1e-9, `${i}: ${id[i]}`);
  assert.equal(affineInverse(scale(1, 0, 1)), null);
  const b = new Float32Array(6);
  solidBounds(b, 0, mul(translate(1, 2, 3), scale(2, 4, 6)));
  assert.deepEqual([...b], [0, 0, 0, 2, 4, 6]);
});

test("the viewmodel's rectangle on screen (GL rows), padded; off screen: none; a corner behind the near plane: everywhere (conservative)", () => {
  const W = 480, H = 270, vp = mul(perspective(1.3, W / H, 0.05, 400), fpsView([0, 1.6, 0], 0, 0));
  const front = [{ m: mul(translate(0.2, 1.4, -0.6), scale(0.05, 0.05, 0.3)) }];
  const r = overlayRect(front, vp, W, H);
  assert.ok(r[0] > W / 2 - 40 && r[2] < W && r[1] < H / 2 && r[3] > 0, `lower right: ${r}`);
  assert.equal(overlayRect([{ m: mul(translate(50, 1.6, -5), scale(0.1, 0.1, 0.1)) }], vp, W, H), null, "off to the side");
  assert.deepEqual(overlayRect([{ m: mul(translate(0, 1.6, 0), scale(1, 1, 1)) }], vp, W, H), [0, 0, W, H]);
});

test("the uniform block: the WGSL struct's offsets", () => {
  const buf = new ArrayBuffer(RT_UNIFORM_BYTES), f = new Float32Array(buf), u = new Uint32Array(buf), i = new Int32Array(buf);
  const vp = Array.from({ length: 16 }, (_, k) => k + 0.5);
  rtUniforms(buf, { cam: { eye: [1, 2, 3], fwd: [0, 0, -1], right: [4, 0, 0], up: [0, 5, 0] }, W: 480, H: 270, spread: 0.01, aa: 1, vp, cut: true, ovN: 7, ovBase: 9, underwater: false, ovRect: null, fog: [0.1, 0.2, 0.3], nDyn: 11, shadowRays: 13 });
  assert.deepEqual([...f.slice(0, 4)], [1, 2, 3, 480]);
  assert.deepEqual([...f.slice(4, 8)], [0, 0, -1, 270]);
  assert.equal(f[8], 4); assert.ok(Math.abs(f[11] - 0.01) < 1e-9);
  assert.equal(f[13], 5); assert.equal(i[15], 1);
  assert.deepEqual([...f.slice(16, 32)], vp);
  assert.deepEqual([...u.slice(32, 36)], [1, 7, 9, 0]);
  assert.deepEqual([...f.slice(36, 40)], [0, 0, -1, -1], "no rectangle: an empty one");
  assert.equal(u[43], 11);
  assert.equal(u[44], 13);
  assert.equal(RT_UNIFORM_BYTES, 192);
  for (const field of ["eye: vec3f, W: f32", "vp: mat4x4f", "cut: u32, ovN: u32, ovBase: u32, underwater: u32", "ovRect: vec4f", "fogCol: vec3f, nDyn: u32", "shadowRays: u32"]) assert.ok(RT_WGSL.includes(field), field);
});

test("the shading library: only the materials that draw lines run the record passes; slots from their counts", () => {
  const used = new Set([kindIndex.plaster, kindIndex.brick, kindIndex.concrete]);
  const s = rtSource(look, used, true);
  assert.deepEqual([...s.kinds].sort(), [kindIndex.brick, kindIndex.concrete].sort());
  assert.ok(s.slots >= 2 && s.slots <= 32);
  assert.match(s.src, new RegExp(`bool rtMatDerivs\\(int k\\)\\{ return k == ${Math.min(kindIndex.brick, kindIndex.concrete)} \\|\\| k == ${Math.max(kindIndex.brick, kindIndex.concrete)}; \\}`));
  assert.ok(s.src.includes("#define HAS_LIGHTS"));
  const none = rtSource(look, new Set([kindIndex.plaster]), false);
  assert.equal(none.kinds.size, 0);
  assert.match(none.src, /bool rtMatDerivs\(int k\)\{ return false; \}/);
  assert.ok(!none.src.includes("#define HAS_LIGHTS"));
  assert.equal(rtSource(look, null, false).slots, 32, "a loop with lines in it (pctower): the cap");
});

test("dynamic scene with casings (r_casing_shadows): an oriented box each in the BVH, hit by shadow rays only; none without the option", () => {
  const ring = createRing(16, 8), kinds = [{ len: 0.065, rad: 0.01 }];
  ring.data.set([1, 0.01, 2, 0, 0.5, 0, 0, 0], ring.add() * 8);
  ring.data.set([3, 0.01, 2, 0, 1.5, 0.2, 0.4, 0], ring.add() * 8);
  const f = { time: 0, solids: [{ m: translate(0, 1, 0), color: [1, 1, 1], emit: 0, alpha: 1 }] };
  assert.equal(buildDynamic(f, [], kindIndex, {}, null).n, 1);
  const d = buildDynamic(f, [], kindIndex, {}, { bits: ring, kinds });
  assert.equal(d.n, 3);
  assert.equal(d.casings, 2);
  const recs = Array.from({ length: d.n }, (_, k) => d.prims.slice(k * DYN_VEC4 * 4, (k + 1) * DYN_VEC4 * 4));
  const cas = recs.filter((r) => r[16] & FLAG_SHADOW_ONLY);
  assert.equal(cas.length, 2);
  assert.ok(cas.every((r) => r[17] === DYN_SOLID && !(r[16] & FLAG_NO_SHADOW)));
  // the first casing's box: its centre maps to the cube's origin
  const c = cas.find((r) => Math.abs(r[0] * 1 + r[1] * 0.01 + r[2] * 2 + r[3]) < 1e-5 && Math.abs(r[8] * 1 + r[9] * 0.01 + r[10] * 2 + r[11]) < 1e-5);
  assert.ok(c, "a box centred on the casing");
  assert.ok(RT_WGSL.includes(`if (!anyHit && (u32(f.x) & ${FLAG_SHADOW_ONLY}u) != 0u) { return INF; }`), "primary rays pass through them");
});

test("r_pt_accel: buildStatic by each build traces the same hits; the size and the build it reports", () => {
  const rack = mapOf("de_rackmount");
  const sah = buildStatic(rack, kindIndex);
  assert.deepEqual(sah.nodes, buildStatic(rack, kindIndex, "sah").nodes, "sah is the default");
  const rays = Array.from({ length: 64 }, (_, i) => [[(i % 8) * 4 - 16, 3 + (i % 3), Math.floor(i / 8) * 4 - 16], [Math.cos(i), -0.3, Math.sin(i)]]);
  const hitsOf = (st) => { const boxes = unpackBoxes(st.prims, st.count), tr = walkOf(st.method) === "grid" ? gridTrace : trace; return rays.map(([o, d]) => { const h = tr({ nodes: st.nodes }, boxes, o, d); return h ? [+h.t.toFixed(5), h.n.join()] : null; }); };
  const want = hitsOf(sah);
  assert.ok(want.filter(Boolean).length > 30);
  for (const method of PT_ACCELS) {
    const st = buildStatic(rack, kindIndex, method);
    assert.equal(st.method, method);
    if (walkOf(method) === "bvh") assert.equal(st.nodeCount, st.nodes.length / 8);
    else assert.ok(st.nodeCount >= st.nodes[3] * st.nodes[7] * st.nodes[8] && st.refs >= st.count, `${method}: cells, refs`);
    assert.equal(st.bytes, st.nodes.byteLength + st.prims.byteLength);
    assert.deepEqual(hitsOf(st), want, method);
  }
});

test("the traversal heatmap (r_pt_accel_debug): its own WGSL counts node and primitive tests; off, the WGSL is as before", () => {
  for (const mode of ["hard", "rays", "contact", "cone", "hybrid", "denoise", "cone-debug"]) for (const budget of [false, true]) {
    assert.equal(rtWgsl(mode, budget, 0), rtWgsl(mode, budget), mode);
    assert.ok(!/rtHeat/.test(rtWgsl(mode, budget)), `${mode}: no counters without the heatmap`);
  }
  for (let heat = 1; heat <= ACCEL_DEBUG_MAX; heat++) {
    const w = rtWgsl(heatShadowMode("cone-debug"), false, heat);
    for (const s of ["Stat", "Dyn"]) {
      assert.equal(w.split(`rtHeat${s}.x += 1u`).length - 1, 1, `${s}: the root's test`);
      assert.equal(w.split(`rtHeat${s}.x += 2u`).length - 1, 1, `${s}: an inner node's two`);
      assert.equal(w.split(`rtHeat${s}.y += 1u`).length - 1, 1, `${s}: a primitive's`);
    }
    assert.match(w, /atomicAdd\(&rtStats\[2\], h\.x\)/);
    assert.match(w, /atomicAdd\(&rtStats\[3\], h\.y\)/);
    assert.equal(w.split("fn rtOut(").length - 1, 1, "one rtOut: the heat's");
  }
  assert.match(rtWgsl("hard", false, 1), /let h = rtHeatPrimary;/);
  assert.match(rtWgsl("hard", false, 2), /let h = rtHeatStat \+ rtHeatDyn;/);
  assert.match(rtWgsl("hard", false, 4), /let h = rtHeatPrimary - rtHeatPrimaryS;/);
  // contact and denoise write their shadow terms for a filter: their heat runs as hard
  assert.deepEqual(["hard", "rays", "contact", "cone", "hybrid", "denoise", "cone-debug"].map(heatShadowMode), ["hard", "rays", "hard", "cone", "hybrid", "hard", "cone"]);
});

test("the heatmap's ramp: dark blue at 0, its knots on a log scale, white at the mode's max and past it", () => {
  assert.deepEqual([1, 2, 3, 4].map(heatMax), [127, 1023, 127, 127]);
  for (const max of [127, 1023]) {
    assert.deepEqual(heatColor(0, max), HEAT_RAMP[0]);
    assert.deepEqual(heatColor(max, max), HEAT_RAMP.at(-1));
    assert.deepEqual(heatColor(1e6, max), HEAT_RAMP.at(-1));
    // the knots at 2^(k log2(1 + max) / 6) - 1 steps
    const k3 = Math.pow(2, (3 * Math.log2(1 + max)) / (HEAT_RAMP.length - 1)) - 1;
    heatColor(k3, max).forEach((v, c) => assert.ok(Math.abs(v - HEAT_RAMP[3][c]) < 1e-9));
  }
  const sum = (c) => c[0] + c[1] + c[2];
  assert.ok(sum(heatColor(2)) > sum(heatColor(0)) && sum(heatColor(120)) > sum(heatColor(30)));
  for (const mode of [1, 2]) assert.match(rtWgsl("hard", false, mode), new RegExp(`log2\\(1\\.0 \\+ f32\\(s\\)\\) / ${Math.log2(1 + heatMax(mode)).toFixed(6)}`));
});

test("the grids' walk (r_pt_accel grid / grid2, r_pt_accel_dyn grid): its own WGSL per part; the BVH's untouched; the cone keeps BVHs", () => {
  assert.deepEqual(PT_ACCELS, ["sah", "median", "lbvh", "grid", "grid2"]);
  assert.deepEqual(PT_ACCELS_DYN, ["sah", "grid"]);
  assert.deepEqual(PT_ACCELS.map(walkOf), ["bvh", "bvh", "bvh", "grid", "grid"]);
  for (const mode of ["hard", "rays", "contact", "hybrid", "denoise"]) assert.equal(accelFor("grid2", mode), "grid2");
  assert.equal(accelFor("grid", "cone"), "sah");
  assert.equal(accelFor("grid2", "cone-debug"), "sah");
  assert.equal(accelFor("lbvh", "cone"), "lbvh");
  const bvh = rtWgsl("hard"), both = rtWgsl("hard", false, 0, { stat: "grid", dyn: "grid" }), st = rtWgsl("hard", false, 0, { stat: "grid", dyn: "bvh" });
  assert.equal(rtWgsl("hard", false, 0, { stat: "bvh", dyn: "bvh" }), bvh);
  const walks = (w) => ["Stat", "Dyn"].map((s) => (w.includes(`fn trace${s}(`) && w.slice(w.indexOf(`fn trace${s}(`)).split("\n}")[0].includes("cellsAt") ? "grid" : "bvh"));
  assert.deepEqual(walks(bvh), ["bvh", "bvh"]);
  assert.deepEqual(walks(both), ["grid", "grid"]);
  assert.deepEqual(walks(st), ["grid", "bvh"]);
  // one call site of each part's primitive test, as the BVH's
  assert.equal(both.split("statT(k,").length - 1, 1);
  assert.equal(both.split("dynT(k,").length - 1, 1);
  const heat = rtWgsl("hard", false, 2, { stat: "grid", dyn: "grid" });
  assert.equal(heat.split("rtHeatStat.x += 1u").length - 1, 2, "the grid's box, a cell visited");
  assert.equal(heat.split("rtHeatStat.y += 1u").length - 1, 1, "a primitive tested");
});

test("buildDynamic with r_pt_accel_dyn grid: the records in order, the grid over them, its size", () => {
  const solids = Array.from({ length: 30 }, (_, i) => ({ m: mul(translate((i % 6) * 3, 1, Math.floor(i / 6) * 3), scale(1, 2, 1)), color: [1, 1, 1], emit: 0 }));
  const f = { solids, time: 0 };
  const a = buildDynamic(f, [], kindIndex, {}, null, "sah"), g = buildDynamic(f, [], kindIndex, {}, null, "grid");
  assert.equal(a.method, "sah"); assert.equal(g.method, "grid");
  assert.equal(g.n, 30); assert.ok(g.nodeCount >= 1);
  // the grid's records are the solids in order: record k's translation row is solid k's
  for (let k = 0; k < 30; k++) assert.ok(Math.abs(g.prims[k * DYN_VEC4 * 4 + 3] + (k % 6) * 3) < 1e-5, `record ${k}`);
});
