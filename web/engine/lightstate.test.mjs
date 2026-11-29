import { test } from "node:test";
import assert from "node:assert/strict";
import { createDynLightState, createLampShadows, casingSig, createLightGridState } from "./lightstate.js";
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
