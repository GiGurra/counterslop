import test from "node:test";
import assert from "node:assert/strict";
import { chaseEye, convergeAim, stuntFrame, frameHeading } from "./carcam.js";
import { QuatYPR, QRot } from "../engine/sim.gen.js";
import { basis } from "../engine/math.js";

const spec = { size: [1.7, 1.2, 3] };

test("the chase camera sits behind and over the car, looking where we aim", () => {
  const e = chaseEye(spec, [0, 0, 0], 0, 0); // facing -z
  assert.deepEqual(e.map((v) => Math.round(v * 100) / 100), [0, 2.3, 6.5]);
  assert.ok(chaseEye(spec, [0, 0, 0], 0, -1.4)[1] >= 0.5, "never under the car");
});

test("the shot converges on the crosshair's point: from the seat to where the camera's centre ray hits", () => {
  const cam = chaseEye(spec, [0, 0, 0], 0, 0), seat = [0, 1.5, 0.3];
  const wall = (t) => () => ({ t }); // a wall t metres down the camera's ray
  const [y, p] = convergeAim(cam, 0, 0, seat, wall(16.5)); // the point: 10 m ahead of the car, at 2.3 m
  const d = basis(y, p).fwd, k = (10 + 0.3) / -d[2];
  const hitAt = seat.map((v, i) => v + d[i] * k);
  assert.ok(Math.abs(hitAt[0]) < 1e-9 && Math.abs(hitAt[1] - 2.3) < 1e-9 && Math.abs(hitAt[2] + 10) < 1e-9, `${hitAt}`);
  const [y2, p2] = convergeAim(cam, 0.3, 0, seat, () => null, 250); // nothing hit: converge at the far distance
  assert.ok(Math.abs(y2 - 0.3) < 0.01 && Math.abs(p2) < 0.01);
});

// A car pitched by a about its right axis (the loop's turn), heading north (-z).
const pitched = (a) => QuatYPR(0, a, 0);

test("stuntFrame: level (or no stunt car) is the plain chase camera; in a loop the view's up is the car's, smoothly, and on over the top", () => {
  assert.equal(stuntFrame({}, [0, 0, 0, 0], 0.016), null); // not a stunt car
  assert.equal(stuntFrame({}, pitched(0), 0.016), null); // level
  // Through a loop: the car's up turns about its right axis; the frame's up follows (60 fps).
  const st = {}, ups = [];
  let prev = null;
  for (let i = 0; i <= 120; i++) {
    const q = pitched((i / 120) * 2 * Math.PI);
    const f = stuntFrame(st, q, 1 / 60);
    const up = f ? [f[4], f[5], f[6]] : [0, 1, 0];
    ups.push(up);
    if (prev) assert.ok(Math.hypot(up[0] - prev[0], up[1] - prev[1], up[2] - prev[2]) < 0.2, `a jump at ${i}: ${prev} -> ${up}`);
    prev = up;
    const car = QRot(q, [0, 1, 0]);
    if (f) assert.ok(Math.abs(Math.hypot(...up) - 1) < 1e-5);
    void car;
  }
  assert.ok(Math.min(...ups.map((u) => u[1])) < -0.9, "upside down over the top");
  // Held upside down a while: the frame settles on the car's up (the screen's bottom on the road).
  const q = pitched(Math.PI), st2 = {};
  let f = null;
  for (let i = 0; i < 120; i++) f = stuntFrame(st2, q, 1 / 60);
  const u = QRot(q, [0, 1, 0]);
  assert.ok(Math.hypot(f[4] - u[0], f[5] - u[1], f[6] - u[2]) < 1e-3);
});

test("stuntFrame through a barrel roll turns about the car's forward, on over the inverted part", () => {
  const st = {};
  let prev = null, f = null;
  for (let i = 0; i <= 120; i++) {
    f = stuntFrame(st, QuatYPR(0, 0, (i / 120) * 2 * Math.PI), 1 / 60);
    const up = f ? [f[4], f[5], f[6]] : [0, 1, 0];
    if (prev) assert.ok(Math.hypot(up[0] - prev[0], up[1] - prev[1], up[2] - prev[2]) < 0.2, `a jump at ${i}`);
    assert.ok(Math.abs(up[2]) < 0.05, `the roll's up stays across the road: ${up}`);
    prev = up;
  }
});

test("frameHeading: the car's heading in the frame stays put over a loop's top (the world heading flips)", () => {
  const st = {}, hs = [];
  for (let i = 0; i <= 240; i++) {
    const q = QuatYPR(0, (Math.min(i, 120) / 120) * Math.PI, 0); // up and over to the top, then held there
    const f = stuntFrame(st, q, 1 / 60);
    hs.push(f ? frameHeading(f, q) : 0);
  }
  assert.ok(Math.abs(hs.at(-1)) < 1e-3, `heading ${hs.at(-1)} at the top, in the frame`);
});

test("the chase camera in a stunt car's frame: over the car along its up, behind it along the view", () => {
  const st = {};
  let f = null;
  for (let i = 0; i < 300; i++) f = stuntFrame(st, QuatYPR(0, Math.PI, 0), 1 / 60); // upside down, settled
  const e = chaseEye(spec, [0, 10, 0], 0, 0, f);
  assert.ok(e[1] < 10 - 2, `the eye is on the car's up side (below it): ${e}`);
  // The aim converges along the frame's centre ray: straight on, the view's forward.
  const d = basis(0, 0, f).fwd;
  const [yaw, pitch] = convergeAim(e, 0, 0, [0, 10, 0], () => null, 100, f);
  const a = basis(yaw, pitch).fwd, p = e.map((v, i) => v + d[i] * 100), want = p.map((v, i) => v - [0, 10, 0][i]);
  const n = Math.hypot(...want);
  assert.ok(Math.hypot(a[0] - want[0] / n, a[1] - want[1] / n, a[2] - want[2] / n) < 1e-6);
});
