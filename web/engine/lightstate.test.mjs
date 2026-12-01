import { test } from "node:test";
import assert from "node:assert/strict";
import { createDynLightState, createLampShadows, casingSig, createLightGridState, lampShadowText, MOVER_TEXELS } from "./lightstate.js";
import { perspective, mul, fpsView } from "./math.js";
import { createRing } from "../game/marks.js";

// No flood (the default): a light is drawn through its cube shadow, or open, or not at all.
const state = () => createDynLightState({ grid: () => null }, () => true, () => false, () => {});

test("dynamic light state: moving lights refresh in place; a line light packs as -range + its segment; open lights draw without a shadow", () => {
  const st = state();
  st.add({ key: "gear:1", pos: [1, 2, 3], color: [1, 0.5, 0.25], intensity: 4, range: 6, shadow: true }, 0);
  st.add({ key: "beam:2", pos: [0, 1, 0], seg: [20, 0, 0], color: [0, 1, 0], intensity: 2, range: 3, open: true }, 0);
  st.add({ pos: [9, 1, 9], intensity: 3, range: 5, life: 0.1 }, 0); // no shadow, not open: not drawn
  st.update(0, [0, 1.6, 0]);
  st.plan(8, () => true);
  st.pack();
  let v = st.uniformValues();
  assert.equal(v.uDynN, 2);
  assert.deepEqual([...v.uDynPos.slice(0, 4)], [1, 2, 3, 6]);
  assert.deepEqual([...v.uDynCol.slice(0, 4)], [4, 2, 1, -1]);
  assert.equal(v.uDynSh[0], 0, "the rocket's shadow slot");
  assert.deepEqual([...v.uDynPos.slice(4, 8)], [0, 1, 0, -3], "a line light: negative range");
  assert.deepEqual([...v.uDynSh.slice(4, 8)], [-1, 20, 0, 0], "no cube shadow; the segment in yzw");
  // Next frame: the rocket moved (refreshed: no new add), the beam is gone (not added again).
  st.add({ key: "gear:1", pos: [5, 2, 3], color: [1, 0.5, 0.25], intensity: 2, range: 6, shadow: true }, 0.02);
  st.update(0.02, [0, 1.6, 0]);
  st.plan(8, () => true);
  st.pack();
  v = st.uniformValues();
  assert.equal(v.uDynN, 1);
  assert.deepEqual([...v.uDynPos.slice(0, 4)], [5, 2, 3, 6]);
  assert.equal(v.uDynCol[0], 2);
  const s = st.stats();
  assert.equal(s.dynLightsAdded, 3);
  assert.equal(s.dynLightsRefreshed, 1);
  assert.equal(s.dynLightsUnshadowed, 1);
});

// ---- casings in the lamps' static tiles (r_casing_shadows) ----

test("casingSig: 0 with none in reach; any casing in reach moving changes it, one out of reach doesn't", () => {
  const ring = createRing(8, 8), l = { pos: [0, 3, 0], range: 5 };
  assert.equal(casingSig(l, ring), 0);
  assert.equal(casingSig(l, null), 0);
  const put = (p) => { const o = ring.add() * 8; ring.data.set([...p, 1, 0.5, 0, 0, 0], o); return o; };
  const far = put([20, 0, 0]);
  assert.equal(casingSig(l, ring), 0, "out of reach");
  const near = put([1, 0, 1]);
  const s1 = casingSig(l, ring);
  assert.ok(s1 !== 0);
  ring.data[far] = 21;
  assert.equal(casingSig(l, ring), s1, "the far one moved: same");
  ring.data[near + 4] = 1.5; // turned
  assert.notEqual(casingSig(l, ring), s1);
});

test("lamp shadows with casings: baked in; a lamp whose casings in reach changed bakes again, the others and an unchanged ring don't; off bakes them out", () => {
  const lights = [{ kind: "point", pos: [0, 3, 0], range: 5, shadow: true }, { kind: "point", pos: [40, 3, 0], range: 5, shadow: true }];
  const bakes = [];
  const dev = { alloc() {}, allocPool() {}, free() {}, begin() {}, end() {}, copy() {}, casters() {}, mats() {}, bake: (vp, x, y, size, casings, cull) => bakes.push({ x, y, casings: !!casings, cull }) };
  const lg = { lights: () => lights, setShadow() {} };
  const ls = createLampShadows(dev, lg);
  ls.setup(lights);
  const ring = createRing(8, 8), marks = { bits: ring, kinds: [{ len: 0.06, rad: 0.01 }] };
  const frame = (m) => { bakes.length = 0; ls.frame([0, 1.6, 0], [], [], null, 0, m); return bakes.length; };
  ls.bakeAll();
  assert.equal(frame(marks), 12, "both lamps baked: 6 faces each");
  assert.ok(bakes.every((b) => b.casings), "with the casings");
  assert.deepEqual(bakes[0].cull, [0, 3, 0, 5], "culled to the lamp's reach");
  assert.equal(frame(marks), 0, "nothing changed");
  ring.data.set([1, 0, 1, 0, 0, 0, 0, 0], ring.add() * 8); // one lands by the first lamp
  assert.equal(frame(marks), 6, "the first lamp bakes again");
  assert.ok(bakes.every((b) => b.cull[0] === 0));
  ring.touch();
  assert.equal(frame(marks), 0, "the ring changed, not in reach of either: no bake");
  ring.data.set([41, 0, 0, 0, 0, 0, 0, 0], ring.add() * 8);
  assert.equal(frame(marks), 6, "now the second");
  assert.equal(frame(null), 12, "off: both bake the casings out");
  assert.ok(bakes.every((b) => !b.casings));
  assert.equal(frame(null), 0);
  assert.equal(ls.stats(0, 0).lightShadowCasingRebakes, 4);
});

// A live renderer switch destroys the old renderer (game/main.js swapRenderer): its light grid's
// worker ends, a build under way never lands, and the GPU side is freed.
test("light grid state: dispose ends the worker and drops a build under way", () => {
  const made = [];
  globalThis.Worker = class { constructor() { this.posted = []; this.ended = false; made.push(this); } postMessage(m) { this.posted.push(m); } terminate() { this.ended = true; } };
  try {
    let frees = 0, uploads = 0, done = 0;
    const st = createLightGridState({ free() { frees++; }, upload() { uploads++; } }, () => true);
    st.setAsync({ boxes: [{ min: [0, 0, 0], max: [1, 1, 1] }], lights: [] }, null, () => done++);
    assert.equal(made.length, 1);
    assert.equal(st.pending(), true, "a build under way");
    const gen = made[0].posted[0].gen;
    st.dispose();
    assert.equal(made[0].ended, true, "the worker ends");
    assert.equal(st.pending(), false);
    made[0].onmessage?.({ data: { gen, done: { grid: null } } }); // a late answer
    assert.deepEqual([uploads, done], [0, 0], "nothing lands after dispose");
    assert.ok(frees >= 2, "the GPU side freed");
  } finally { delete globalThis.Worker; }
});

// ---- which lamps get shadow maps (r_lamp_shadows) ----

const lampDev = (bakes) => ({ alloc(lay) { bakes.lay = lay; }, allocPool() {}, free() {}, begin() {}, end() {}, copy() {}, casters() {}, mats() {}, bake: (vp, x, y) => bakes.push([x, y]) });
const lampLg = (lights, boxes = [], reach = null) => {
  const rows = new Map();
  return { lights: () => lights, boxes: () => boxes, reach: () => reach, setShadow(li, base) { rows.set(li, base); }, rows };
};

test("lamp shadows: flagged bakes the Shadow lamps; all every lamp out of a box; a mode change lays out again and unshadows what went", () => {
  const lights = [
    { kind: "point", pos: [0, 3, 0], range: 5, shadow: true },
    { kind: "spot", pos: [10, 3, 0], dir: [0, -1, 0], cone: 40, range: 5 },
    { kind: "point", pos: [20, 3, 0], range: 5 }, // in its fixture
  ];
  const bakes = [], lg = lampLg(lights, [{ min: [19, 2, -1], max: [21, 4, 1] }]), ls = createLampShadows(lampDev(bakes), lg);
  ls.setup(lights);
  ls.bakeAll();
  ls.select({ mode: "flagged", n: 16 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  assert.equal(bakes.length, 6);
  assert.deepEqual([ls.stats(0, 0).lightShadowMode, ls.stats(0, 0).lightShadowLamps, ls.stats(0, 0).lightShadowBaked], ["flagged", 1, 1]);
  bakes.length = 0;
  ls.select({ mode: "all", n: 16 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  ls.bakeAll();
  ls.select({ mode: "all", n: 16 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  assert.equal(bakes.length, 7, "the point light and the spot; not the lamp in its box");
  const s = ls.stats(0, 0);
  assert.deepEqual([s.lightShadowMode, s.lightShadowLamps, s.lightShadowBaked, s.lightShadowQueued, s.lightShadowPool], ["all", 2, 2, 0, 0]);
  assert.ok(lg.rows.get(1) >= 0);
  assert.equal(lg.rows.get(2), undefined, "never given tiles");
  assert.match(lampShadowText(s, (v) => `${v}`), /lamp shadows \(all\): 2\/2 lamps baked/);
  ls.select({ mode: "flagged", n: 16 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  assert.equal(lg.rows.get(1), -1, "back to flagged: the spot's row unshadowed");
});

test("lamp shadows near: every other lamp fits the pool: baked once like all; more than fit: the n most important near the view, pushed out as the view moves", () => {
  const row = (n, x0) => Array.from({ length: n }, (_, i) => ({ kind: "point", pos: [x0 + i * 10, 3, 0], range: 6, intensity: 1 }));
  // Fits: 3 point lights in a pool of 4.
  let lights = row(3, 0), bakes = [], lg = lampLg(lights), ls = createLampShadows(lampDev(bakes), lg);
  ls.select({ mode: "near", n: 4 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  ls.setup(lights);
  ls.bakeAll();
  ls.select({ mode: "near", n: 4 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  assert.equal(bakes.length, 18);
  assert.equal(ls.stats(0, 0).lightShadowPool, 0, "no pool: all fixed");
  // More than fit: 10 lamps, a pool of 4, plus a flagged one that always stays.
  lights = [{ kind: "spot", pos: [-50, 3, 0], dir: [0, -1, 0], cone: 30, range: 6, shadow: true }, ...row(10, 0)];
  bakes = []; lg = lampLg(lights); ls = createLampShadows(lampDev(bakes), lg);
  ls.select({ mode: "near", n: 4 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  ls.setup(lights);
  assert.equal(ls.stats(0, 0).lightShadowQueued, 2, "the flagged one, and the pool's (not picked yet: at least 1)");
  assert.equal(bakes.lay.tiles, 1 + 24, "the flagged spot's tile + 4 blocks");
  ls.bakeAll();
  ls.select({ mode: "near", n: 4 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  let s = ls.stats(0, 0);
  assert.deepEqual([s.lightShadowLamps, s.lightShadowBaked, s.lightShadowPool, s.lightShadowQueued], [11, 5, 4, 0]);
  assert.deepEqual([1, 2, 3, 4].map((i) => lg.rows.get(i) >= 0), [true, true, true, true], "the 4 nearest");
  assert.equal(lg.rows.get(5), undefined);
  // Walk to the far end: the far ones come in (BAKE_TILES a frame: one point light each), the near ones go.
  for (let i = 0; i < 6; i++) ls.frame([90, 1.6, 0], [], [], null, 0);
  s = ls.stats(0, 0);
  assert.deepEqual([7, 8, 9, 10].map((i) => lg.rows.get(i) >= 0), [true, true, true, true]);
  assert.deepEqual([1, 2, 3, 4].map((i) => lg.rows.get(i)), [-1, -1, -1, -1], "pushed out, unshadowed");
  assert.equal(lg.rows.get(0) >= 0, true, "the flagged lamp stays");
  assert.deepEqual([s.lightShadowBaked, s.lightShadowEvictions, s.lightShadowQueued], [5, 4, 0]);
  assert.match(lampShadowText(s, (v) => `${v}`), /near: flagged \+ the 4 nearest of the others\): 5\/11 lamps baked, 4 pushed out/);
  // Reach: lamps the camera's zones don't reach aren't picked.
  bakes = []; lg = lampLg(lights, [], [0, 9, 10]); ls = createLampShadows(lampDev(bakes), lg);
  ls.select({ mode: "near", n: 4 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  ls.setup(lights); ls.bakeAll();
  ls.select({ mode: "near", n: 4 }); ls.frame([0, 1.6, 0], [], [], null, 0);
  assert.equal(ls.stats(0, 0).lightShadowBaked, 3, "the flagged one + the two reached");
});

test("lampShadowText: the tracer traces; no tiles says why", () => {
  assert.equal(lampShadowText({ rt: { lampsTraced: 21, shadows: "cone", shadowLights: 0 } }, String), "lamp shadows: traced, 21 lamps (cone)");
  assert.match(lampShadowText({ rt: { lampsTraced: 5, shadows: "hard", shadowLights: 4, shadowRest: "off" } }, String), /the 4 strongest per pixel, the rest off/);
  assert.equal(lampShadowText({ lightShadowMode: "flagged", lightShadowTiles: 0 }, String), "no lamp shadows (flagged: this map flags none)");
});

// ---- movers (Map.Movers): never baked, live in the lamps they are in range of ----

test("lamp shadows with movers: a baked lamp with a mover in range is live at once (no fade), the budget aside, only its own movers drawn in; out of range it goes back to its baked tiles", () => {
  const lights = [{ kind: "point", pos: [0, 3, 0], range: 5, shadow: true }, { kind: "spot", pos: [40, 3, 0], dir: [0, -1, 0], cone: 40, range: 5, shadow: true }];
  const drawn = [], rows = new Map(), pools = [];
  const dev = { alloc() {}, allocPool: (c, r, T) => pools.push(c * r), free() {}, begin() {}, end() {}, copy() {}, mats() {}, bake: (vp, x, y, size, casings) => drawn.push({ bake: true, casings }), casters: (vp, x, y, size, solids) => drawn.push({ solids }) };
  const lg = { lights: () => lights, setShadow(li, base, dyn, w) { rows.set(li, { base, dyn, w }); } };
  const ls = createLampShadows(dev, lg);
  ls.setup(lights);
  ls.bakeAll();
  const box = (x) => ({ m: new Float32Array([2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 2, 0, x, 1, 0, 1]), mover: true });
  const frame = (mv) => { drawn.length = 0; ls.frame([0, 1.6, 0], [], [], null, 0, null, mv); return drawn; };
  frame([box(1)]); // the bake frame: both lamps' tiles hold the map only (bake() takes no solids)
  assert.ok(drawn.filter((d) => d.bake).length === 7, "6 faces + 1 spot baked");
  assert.deepEqual(rows.get(0).w, 1, "the point lamp live at once, r_light_shadows 0 or not");
  assert.ok(rows.get(0).dyn >= 0);
  assert.equal(rows.get(1).dyn, -1, "the spot has no mover in range: its baked tiles, untouched");
  assert.equal(pools.at(-1), 6, "the pool holds the mover lamp's tiles");
  const n = frame([box(1), box(40.5)]).filter((d) => d.solids).length;
  assert.ok(n >= 2 && n < 7, `both lamps now, only the tiles a mover is in (${n})`);
  assert.ok(drawn.filter((d) => d.solids).every((d) => d.solids.length === 1), "only the mover in its range");
  assert.equal(ls.stats(0, 0).lightShadowMoverLamps, 2);
  assert.equal(ls.stats(0, 0).lightShadows, 0, "not players' lamps: the budget is theirs");
  frame([box(40.5)]);
  assert.equal(rows.get(0).dyn, -1, "the point lamp's mover left: back to its baked tiles at once");
  assert.equal(rows.get(1).w, 1);
  assert.match(lampShadowText({ ...ls.stats(0, 0), lightShadowSolidRenders: 0 }, (v) => `${v}`), /movers: 1 lamps live/);
});

test("lamp shadows with movers: lamps off screen don't redraw; the nearest first within MOVER_TEXELS", () => {
  const lights = Array.from({ length: 80 }, (_, i) => ({ kind: "spot", pos: [i * 3, 3, 0], dir: [0, -1, 0], cone: 40, range: 4, shadow: true }));
  const lg = { lights: () => lights, setShadow() {} }, casters = [];
  const dev = { alloc() {}, allocPool() {}, free() {}, begin() {}, end() {}, copy() {}, mats() {}, bake() {}, casters: (vp, x, y, size, s) => casters.push(s) };
  const ls = createLampShadows(dev, lg);
  ls.setup(lights);
  ls.bakeAll();
  const T = ls.stats(0, 0).lightShadowSize, cap = Math.max(6, Math.floor(MOVER_TEXELS / (T * T)));
  const movers = lights.map((l) => ({ m: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, l.pos[0], 1, 0, 1]) }));
  ls.frame([0, 1.6, 0], [], [], null, 0, null, movers);
  assert.equal(ls.stats(0, 0).lightShadowMoverLamps, Math.min(80, cap), "spots: a tile each, up to the cap");
  // A view looking down -x from x -10: every lamp behind it.
  const vp = mul(perspective(1.2, 1, 0.05, 400), fpsView([-10, 1.6, 0], Math.PI / 2, 0));
  casters.length = 0;
  ls.frame([-10, 1.6, 0], [], [], vp, 0, null, movers);
  assert.equal(ls.stats(0, 0).lightShadowMoverLamps, 0, "none on screen");
  assert.equal(casters.length, 0);
});

test("lamp shadows with movers: a point lamp redraws only the faces a mover is in (or just left); a fresh entry copies all six", () => {
  const lights = [{ kind: "point", pos: [0, 5, 0], range: 8, shadow: true }];
  const copies = [], draws = [];
  const dev = { alloc() {}, allocPool() {}, free() {}, begin() {}, end() {}, mats() {}, bake() {}, copy: (sx, sy, dx, dy) => copies.push([dx, dy]), casters: (vp, x, y) => draws.push([x, y]) };
  const ls = createLampShadows(dev, { lights: () => lights, setShadow() {} });
  ls.setup(lights);
  ls.bakeAll();
  const below = (x) => [{ m: new Float32Array([0.3, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0.3, 0, x, 0.5, 0, 1]) }]; // small, straight down (-y face)
  const frame = (mv) => { copies.length = draws.length = 0; ls.frame([0, 1.6, 9], [], [], null, 0, null, mv); };
  frame(below(0));
  assert.equal(copies.length, 6, "fresh: every face copied");
  assert.equal(draws.length, 1, "drawn into the -y face only");
  frame(below(0.1));
  assert.deepEqual([copies.length, draws.length], [1, 1], "then only that face");
  frame([{ m: new Float32Array([0.3, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0.3, 0, 6, 5, 0, 1]) }]); // now off to +x
  assert.deepEqual([copies.length, draws.length], [2, 1], "the -y face copied clean, the +x face drawn");
});

// tk_71e03dbd: a wide spot's cube faces reach the shader through its base tile (base + mask/64),
// and the lamps' PCF (uLSFilter) follows r_shadow_filter without laying the atlas out again.
test("lamp shadows: the base tile row carries the faces; the filter is a uniform", () => {
  const lights = [
    { pos: [0, 3, 0], range: 5, color: [1, 1, 1], kind: "spot", dir: [0, -1, 0], cone: 80, shadow: true },
    { pos: [10, 3, 0], range: 5, color: [1, 1, 1], kind: "spot", dir: [0, -1, 0], cone: 30, shadow: true },
    { pos: [20, 3, 0], range: 5, color: [1, 1, 1], kind: "point", shadow: true },
  ];
  const rows = [];
  const lg = createLightGridState({ free() {}, upload: () => 0, updateRow: (li, data) => rows.push([li, data[li * 16 + 13]]) }, () => true);
  lg.set({ boxes: [{ min: [-5, -1, -5], max: [25, 0, 5] }], lights });
  const bakes = [], ls = createLampShadows(lampDev(bakes), lg);
  ls.select({ mode: "flagged", n: 16, filter: true });
  ls.setup(lights);
  ls.bakeAll();
  ls.frame([0, 1.6, 0], [], [], null, 0);
  assert.equal(bakes.length, 5 + 1 + 6, "the wide spot's five faces (not up), the narrow spot's one tile, the point's six");
  const at = (li) => rows.filter((r) => r[0] === li).at(-1)[1];
  assert.equal(at(0), 0 + 59 / 64, "faces 0, 1, 3, 4, 5");
  assert.equal(at(1), 5, "one tile: no mask");
  assert.equal(at(2), 6 + 63 / 64);
  assert.equal(ls.uniformValues().uLSFilter, 1);
  ls.select({ mode: "flagged", n: 16, filter: false });
  assert.equal(ls.uniformValues().uLSFilter, 0);
  assert.equal(bakes.length, 12, "no new layout");
});
