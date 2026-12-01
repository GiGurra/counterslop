import test from "node:test";
import assert from "node:assert/strict";
import { overview, playBounds, BACKDROP_BELOW, createObserver } from "./observer.js";

const box = (x0, y0, z0, x1, y1, z1) => ({ min: [x0, y0, z0], max: [x1, y1, z1] });

test("overview: framed on the boxes played on, not a backdrop far below (rc_ci_pipeline's 520 m data sea)", () => {
  const track = [box(-90, -1, -90, 90, 0, 90), box(-1, -30, -1, 1, 0, 1)]; // a road and a pillar down into the void
  const sea = box(-260, -50, -260, 260, -48, 260);
  const map = { boxes: [...track, sea], spawns: [[0, 0, 0]] };
  const o = overview(map);
  assert.ok(o.eye[1] < 200 && o.eye[1] > 150, `eye at ${o.eye[1]} m: inside the far plane (400 m), the track filling the view`);
  assert.deepEqual(overview({ boxes: track, spawns: [[0, 0, 0]] }), o);
  // No spawns, or only backdrop: everything counts.
  assert.ok(overview({ boxes: [...track, sea] }).eye[1] > 400);
  assert.ok(overview({ boxes: [sea], spawns: [[0, 0, 0]] }).eye[1] > 400);
  assert.ok(BACKDROP_BELOW > 0);
  assert.deepEqual(overview(null), { eye: [0, 75, 0.01], yaw: 0, pitch: -1.5 });
});

test("overview: stunt roads are played on too (rc_infinite_loop: the lap is framed, not just the paddock)", async () => {
  const { readFileSync } = await import("node:fs");
  const map = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/rc_infinite_loop.json", import.meta.url)));
  const o = overview(map);
  // The figure of eight spans about 690 x 610 m: the camera sits over its middle
  // (the paddock and the lap's hulls), high enough to see it all.
  const mid = (b) => [(b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2];
  assert.ok(o.eye[1] > 400, `eye ${o.eye}`);
  const [cx, cz] = mid(playBounds(map));
  assert.ok(Math.abs(o.eye[0] - cx) < 1 && Math.abs(o.eye[2] - cz) < 1 && cz < -100, `eye ${o.eye}`);
  // Past the renderer's 400 m far plane: the camera carries its own, far enough for the lap's corners.
  const b = playBounds(map), corner = Math.hypot(o.eye[1] - 30, (b.x1 - b.x0) / 2, (b.z1 - b.z0) / 2);
  assert.ok(o.far >= corner, `far ${o.far} < ${corner}`);
  assert.ok(o.haze > 0 && o.haze < 1, `haze ${o.haze}`);
  // The sea (24 m under the deck) is backdrop: the bounds are the lap's and the paddock's.
  assert.ok(b.x0 > -260 && b.x1 < 470 && b.z1 < 150 && b.z0 > -480, `bounds ${JSON.stringify(b)}`);
  // A small map keeps the renderer's far plane.
  const small = overview({ boxes: [box(-20, -1, -20, 20, 0, 20)], spawns: [[0, 0, 0]] });
  assert.equal(small.far, undefined);
  assert.equal(small.haze, undefined);
  assert.equal(playBounds({ boxes: [] }), null);
});

test("chase cam on a driver: turns with its car, upside down over a loop's top, the eye on the car's side of the road (seatIn, carcam.js stuntFrame)", () => {
  const spec = { size: [2, 1.2, 4] };
  const o = createObserver({ raycast: () => null });
  o.setMode("chase");
  const driver = (q, y = 0) => ({ id: 7, team: "vibe", p: [0, 10, 0], yaw: 1, pitch: 0, gv: 0, seatIn: { spec, p: [0, 10, 0], y, q } });
  // Level (no stunt orientation): the plain chase camera, level, behind the car's heading.
  let v = o.view([driver(null, 0.5)], null, 1 / 60);
  assert.equal(v.frame, null);
  assert.ok(Math.abs(v.yaw - 0.5) < 1e-9, `yaw ${v.yaw}: the car's heading`);
  // The car turns 0.3 rad: the orbit turns with it.
  v = o.view([driver(null, 0.8)], null, 1 / 60);
  assert.ok(Math.abs(v.yaw - 0.8) < 1e-9);
  // Upside down (half a turn about x: over a loop's top): after a while the camera's up is
  // the car's (down), and the eye is on the car's up side, below it, not above in the deck.
  const flip = [0, 1, 0, 0];
  for (let i = 0; i < 120; i++) v = o.view([driver(flip)], null, 1 / 60);
  assert.ok(v.frame && v.frame[5] < -0.9, `up ${v.frame && [v.frame[4], v.frame[5], v.frame[6]]}`);
  assert.ok(v.eye[1] < 10 - 1, `eye ${v.eye}: under the upside-down car, on its side of the road`);
  // A wall in the way: pulled in front of it.
  const near = createObserver({ raycast: () => ({ t: 2 }) });
  near.setMode("chase");
  v = near.view([driver(null, 0)], null, 1 / 60);
  const from = [0, 10 + 1, 0]; // in the car: a metre up from its centre (carcam.js unoccluded)
  assert.ok(Math.abs(Math.hypot(...v.eye.map((x, i) => x - from[i])) - 1.7) < 1e-9);
});
