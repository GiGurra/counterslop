import test from "node:test";
import assert from "node:assert/strict";
import { createCasingCasters, REPICK } from "./casingcast.js";
import { createRing } from "./marks.js";

// A ring of casings at x = 0, 1, 2, ... (stride 8: pos.xyz, kind, ...).
function casings(n) {
  const r = createRing(64, 8);
  for (let i = 0; i < n; i++) { const s = r.add(); r.data.set([i, 0, 0, 1, 0, 0, 0, 0], s * 8); }
  return { bits: r, kinds: [{}, {}] };
}
const xs = (m) => [...Array(m.bits.count)].map((_, i) => m.bits.data[i * m.bits.stride]);

test("no limits: the marks themselves (every casing casts)", () => {
  const m = casings(5), c = createCasingCasters();
  assert.equal(c.pick(m, [0, 0, 0]), m);
  assert.equal(c.pick(m, [0, 0, 0], { dist: 0, max: 0 }), m);
});

test("within dist of the camera, the nearest max of them, in the ring's order", () => {
  const m = casings(10), c = createCasingCasters();
  assert.deepEqual(xs(c.pick(m, [0, 0, 0], { dist: 3.5 })), [0, 1, 2, 3]);
  assert.deepEqual(xs(createCasingCasters().pick(m, [6.2, 0, 0], { max: 3 })), [5, 6, 7]);
  assert.deepEqual(xs(createCasingCasters().pick(m, [9, 0, 0], { dist: 4, max: 2 })), [8, 9]);
  assert.equal(createCasingCasters().pick(m, [100, 0, 0], { dist: 5 }).bits.count, 0);
});

test("the subset's version changes only when its members do, never like a ring's", () => {
  const m = casings(10), c = createCasingCasters();
  const v0 = c.pick(m, [0, 0, 0], { max: 3 }).bits.version;
  assert.equal(typeof v0, "string");
  assert.equal(c.pick(m, [0.2, 0, 0], { max: 3 }).bits.version, v0, "moved a little: not chosen again");
  assert.equal(c.pick(m, [0.2 + REPICK * 0.9, 0, 0], { max: 3 }).bits.version, v0, "within REPICK of the last pick");
  m.bits.touch(); // the ring changed (a casing settled, say) but not these three
  assert.equal(c.pick(m, [0, 0, 0], { max: 3 }).bits.version, v0, "same members, same data: same version");
  const v1 = c.pick(m, [5, 0, 0], { max: 3 }).bits.version;
  assert.notEqual(v1, v0, "new nearest three");
  assert.deepEqual(xs(c.pick(m, [5, 0, 0], { max: 3 })), [4, 5, 6]);
  m.bits.data[5 * 8 + 1] = 0.5; m.bits.touch(); // one of them moved
  assert.notEqual(c.pick(m, [5, 0, 0], { max: 3 }).bits.version, v1, "a member moved: a new version");
});
