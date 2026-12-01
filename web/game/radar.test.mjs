import { test } from "node:test";
import assert from "node:assert/strict";
import { radarLayout, radarShade, toRadar, radarRoads } from "./radar.js";
import { readFileSync } from "node:fs";
import { roadHulls } from "../engine/roadmesh.js";

const near = (a, b) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `${a} vs ${b}`));

test("layout: the boxes' footprint, drawn low to high; nothing below the floor", () => {
  const l = radarLayout({ boxes: [
    { min: [-10, 0, -5], max: [-8, 3, 5] }, { min: [-20, -1, -20], max: [20, 0, 20] }, { min: [0, -9, 0], max: [1, -2, 1] },
  ] });
  assert.deepEqual([l.x0, l.z0, l.x1, l.z1], [-20, -20, 20, 20]);
  assert.deepEqual(l.order.map((b) => b.max[1]), [0, 3]);
  assert.equal(radarLayout({ boxes: [] }), null);
});

test("shade: the floor is dark, walls get lighter with height", () => {
  assert.ok(radarShade(0) < radarShade(1) && radarShade(1) < radarShade(3));
  assert.ok(radarShade(50) <= 0.85);
});

test("toRadar: north up without rotation; rotating puts where you look at the top", () => {
  const me = [5, 0, 5];
  near(toRadar(5, -5, me, 0, false, 2, 100, 100), [100, 80]); // 10 m north (-z) is 20 px up
  // Looking west (yaw π/2, forward = -x): a point 10 m west is straight up.
  near(toRadar(-5, 5, me, Math.PI / 2, true, 2, 100, 100), [100, 80]);
  // ... and one 10 m north is to the right.
  near(toRadar(5, -5, me, Math.PI / 2, true, 2, 100, 100), [120, 100]);
});

test("layout: a ceiling over the whole map is left out; boxes overhead are kept apart, drawn faint", () => {
  const floor = { min: [-20, -1, -20], max: [20, 0, 20] }, wall = { min: [-10, 0, -5], max: [-8, 3, 5] };
  const ceiling = { min: [-20, 16, -20], max: [20, 17, 20] }, hanging = { min: [2, 10, 2], max: [4, 16, 4] };
  const l = radarLayout({ boxes: [floor, wall, ceiling, hanging] });
  assert.deepEqual([l.x0, l.z0, l.x1, l.z1], [-20, -20, 20, 20]);
  assert.deepEqual(l.order, [floor, wall]);
  assert.deepEqual(l.over, [hanging]);
});

test("roads on the radar: each hull's outline from above, lowest first, curbs and walls marked; they grow the footprint", () => {
  const stunt = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/lab_stunt.json", import.meta.url)));
  const hs = roadHulls(stunt), rs = radarRoads(hs);
  assert.ok(rs.length > hs.length * 0.9); // (a hull standing edge-on from above has no outline)
  for (let i = 1; i < rs.length; i++) assert.ok(rs[i].top >= rs[i - 1].top);
  assert.ok(rs.some((r) => r.edge) && rs.some((r) => !r.edge));
  // The roll lane's boost pad: its deck marked (drawn lime), never a curb or wall.
  assert.ok(rs.some((r) => r.boost && !r.edge) && rs.every((r) => !r.boost || !r.edge));
  // A flat deck hull: a convex outline, counter-clockwise (x right, z down the page).
  const r = rs.find((q) => !q.edge && Math.abs(q.top - 0.6) < 1e-9);
  let area = 0;
  r.pts.forEach((p, i) => { const q = r.pts[(i + 1) % r.pts.length]; area += p[0] * q[1] - q[0] * p[1]; });
  assert.ok(area > 0.5, `area ${area}`);
  const l = radarLayout(stunt), nob = radarLayout({ ...stunt, roads: [] });
  assert.equal(l.roads.length, rs.length);
  assert.ok(l.x1 >= nob.x1 && l.z0 <= nob.z0);
  assert.deepEqual(radarLayout({ boxes: [] }), null);
});

test("radarLayout counts heights from the lowest spawn: a map 30 m up shades and sorts as one on the ground", () => {
  const box = (x, y0, y1) => ({ min: [x, y0, 0], max: [x + 4, y1, 4] });
  const up = radarLayout({ spawns: [[0, 30, 0], [5, 31, 0]], boxes: [box(0, 29, 30), box(8, 30, 32), box(16, 34, 35), box(24, -40, -38)] });
  assert.equal(up.base, 30);
  assert.deepEqual(up.order.map((b) => b.min[0]), [0, 8]); // the floor and a wall, not overhead; the sea far below left out
  assert.deepEqual(up.over.map((b) => b.min[0]), [16]);
  const ground = radarLayout({ boxes: [box(0, -1, 0), box(8, 0, 2)] });
  assert.equal(ground.base, 0);
  assert.equal(radarShade(up.order[0].max[1] - up.base), radarShade(ground.order[0].max[1] - ground.base));
});
