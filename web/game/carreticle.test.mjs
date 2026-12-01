import { test } from "node:test";
import assert from "node:assert/strict";
import { carAim, reticlePx } from "./carreticle.js";
import { CarShotWorld, MapBounds } from "./shared.gen.js";
import { NewWorld } from "../engine/sim.gen.js";

const spec = { size: [1.7, 1.2, 3.0] };
const car = { pos: [0, 0, 0], yaw: 0, pitch: 0 }; // heading -z
const beam = { kind: "beam", range: 70 };

test("the reticle's ray: from the car's nose along its heading, onto a wall ahead (the server's own ray: CarShotWorld)", () => {
  const boxes = [{ min: [-5, 0, -32], max: [5, 4, -30], mat: "concrete" }];
  const w = NewWorld({ boxes, movers: null });
  const [lo, hi] = MapBounds(boxes);
  const shot = (o, d, max) => CarShotWorld(w, boxes, lo, hi, o, d, max);
  const a = carAim(spec, car, beam, shot);
  assert.equal(a.hit, "world");
  assert.ok(Math.abs(a.at[2] + 30) < 1e-6, `on the wall's face: ${a.at}`);
  assert.ok(Math.abs(a.at[1] - 0.72) < 1e-6, "at the nose's height (0.6 of the car's)");
  assert.ok(Math.abs(a.o[2] + 1.8) < 1e-9, "from the nose (half its length + 0.3)");
  // A car in front of the wall: the reticle on it.
  const b = carAim(spec, car, beam, shot, [{ id: 7, p: [0, 0, -12], y: 0, k: "x" }], 1, () => [1.7, 1.2, 3.0]);
  assert.equal(b.hit, "car");
  assert.ok(Math.abs(b.at[2] + 10.5) < 1e-6, `on its near face: ${b.at}`);
  // Our own car is no target.
  assert.equal(carAim(spec, car, beam, shot, [{ id: 1, p: [0, 0, 0], y: 0, k: "x" }], 1, () => [1.7, 1.2, 3.0]).hit, "world");
  // Out of range: nothing hit, the reticle at the range's end.
  const far = carAim(spec, car, { kind: "beam", range: 20 }, shot);
  assert.equal(far.hit, null);
  assert.ok(Math.abs(far.t - 20) < 1e-9);
  // No shot: the ram plate, no item.
  assert.equal(carAim(spec, car, { kind: "ram", range: 0 }, shot), null);
  assert.equal(carAim(spec, car, null, shot), null);
});

test("the reticle's size: a fixed world size on screen, kept readable", () => {
  assert.ok(reticlePx(10, 800, 1.2) > reticlePx(40, 800, 1.2));
  assert.equal(reticlePx(0.1, 800, 1.2), 90);
  assert.equal(reticlePx(1e4, 800, 1.2), 14);
});

// tk_9875cfbf: a stunt car (q) fires from its nose as its orientation turns
// it: upside down (rolled half a turn), 0.6 of its height down the world's y
// (its up), along its forward.
test("the reticle's ray from an upside-down stunt car: from its nose, up its own up, along its forward", async () => {
  const { QuatYPR } = await import("../engine/sim.gen.js");
  const q = QuatYPR(0, 0, Math.PI), a = carAim(spec, { pos: [0, 10, 0], yaw: 0, pitch: 0, q }, beam, () => 50);
  assert.ok(Math.abs(a.o[1] - (10 - 0.72)) < 1e-9 && Math.abs(a.o[2] + 1.8) < 1e-9 && Math.abs(a.o[0]) < 1e-9, `the nose: ${a.o}`);
  assert.ok(Math.abs(a.d[2] + 1) < 1e-9, `along its forward: ${a.d}`);
});
