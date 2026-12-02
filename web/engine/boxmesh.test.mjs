import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boxMesh, undersideHidden, wedge, splitCut } from "./boxmesh.js";

// Downward faces built (4 vertices each).
const undersides = (m) => { let n = 0; for (let i = 1; i < m.nrm.length; i += 3) if (m.nrm[i] < 0) n++; return n / 4; };

const CASES = JSON.parse(readFileSync(new URL("../../internal/content/mapcheck/testdata/undersides_cases.json", import.meta.url))).cases;

test("an underside is built unless other boxes' tops cover it (the cases Go's mapcheck.UndersideHidden passes too)", () => {
  for (const c of CASES) {
    const hidden = undersideHidden(c.boxes);
    assert.deepEqual(c.boxes.map((b, i) => (hidden(b) ? i : -1)).filter((i) => i >= 0), c.hidden, c.name);
    assert.equal(undersides(boxMesh(c.boxes, () => 0, hidden)), c.boxes.length - c.hidden.length, `${c.name}: built`);
  }
  assert.equal(undersides(boxMesh(CASES[0].boxes, () => 0)), 3, "no predicate: every underside");
});

test("a wedge is 5 faces: the slope (its normal, uv along its length), the back, two triangles, the bottom", () => {
  for (const ramp of [1, 2, 3, 4]) {
    const b = { min: [0, 0, 0], max: [4, 3, 4], kind: "x", ramp };
    const m = boxMesh([b], () => 0);
    assert.equal(m.idx.length, 5 * 6, `ramp ${ramp}`);
    const w = wedge(b);
    // Every vertex is on or under the slope's plane (y <= its height there).
    for (let v = 0; v < m.pos.length / 3; v++) {
      const p = [m.pos[v * 3], m.pos[v * 3 + 1], m.pos[v * 3 + 2]];
      const u = w.sg > 0 ? p[w.ax] - b.min[w.ax] : b.max[w.ax] - p[w.ax];
      assert.ok(p[1] <= (3 * u) / 4 + 1e-6, `ramp ${ramp} vertex ${p}`);
    }
    // The slope: 4 vertices with the normal (n.y 0.8, 5 m long).
    let slope = 0;
    for (let v = 0; v < m.nrm.length / 3; v++) {
      if (Math.abs(m.nrm[v * 3 + 1] - 0.8) < 1e-6) {
        slope++;
        assert.ok(Math.abs(m.nrm[v * 3 + w.ax] + w.sg * 0.6) < 1e-6);
        assert.ok(Math.abs(Math.max(m.face[v * 4 + 2], m.face[v * 4 + 3]) - 5) < 1e-6, "uv along the slope");
      }
    }
    assert.equal(slope, 4, `ramp ${ramp}`);
  }
});

// An enclosed map's lid (content.Map.Cut): the boxes wholly above the cut are
// the lid, left out of a view from above; a box reaching through it stays (a
// wall up to the ceiling), and without a cut nothing is.
test("splitCut: the boxes wholly above the cut are the lid", () => {
  const floor = { min: [-10, -1, -10], max: [10, 0, 10] }, wall = { min: [-10, 0, -10], max: [-9, 16, 10] };
  const lid = { min: [-10, 16, -10], max: [10, 17, 10] }, hanging = { min: [0, 13, 0], max: [1, 16, 1] };
  const all = [floor, wall, lid, hanging];
  assert.deepEqual(splitCut(all, 16), { below: [floor, wall, hanging], lid: [lid] });
  assert.deepEqual(splitCut(all, undefined), { below: all, lid: [] });
  assert.deepEqual(splitCut(all, null).lid, []);
});
