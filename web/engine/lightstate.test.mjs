import { test } from "node:test";
import assert from "node:assert/strict";
import { createDynLightState } from "./lightstate.js";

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
