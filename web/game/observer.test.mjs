import test from "node:test";
import assert from "node:assert/strict";
import { overview, playBounds, BACKDROP_BELOW } from "./observer.js";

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
  // The figure of eight spans about 630 x 580 m: the camera sits over its middle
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
  assert.ok(b.x0 > -260 && b.x1 < 420 && b.z1 < 150 && b.z0 > -480, `bounds ${JSON.stringify(b)}`);
  // A small map keeps the renderer's far plane.
  const small = overview({ boxes: [box(-20, -1, -20, 20, 0, 20)], spawns: [[0, 0, 0]] });
  assert.equal(small.far, undefined);
  assert.equal(small.haze, undefined);
  assert.equal(playBounds({ boxes: [] }), null);
});
