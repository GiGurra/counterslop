import { test } from "node:test";
import assert from "node:assert/strict";
import { maxInFlightFor } from "./inflight.js";

test("the driver's default (no fence) on WebGPU and the ray tracer, desktop or phone; on WebGL on a phone", () => {
  for (const b of ["webgpu", "pathtrace"]) for (const phone of [false, true]) assert.equal(maxInFlightFor(0, b, false, false, phone), 0, b);
  assert.equal(maxInFlightFor(0, "webgl", false, false, true), 0);
  assert.equal(maxInFlightFor(0, "webgl", true, false, true), 0);
});

test("desktop WebGL: 1 frame in flight by default (tk_8293f5b9), late latch or not", () => {
  assert.equal(maxInFlightFor(0, "webgl", false), 1);
  assert.equal(maxInFlightFor(0, "webgl", true), 1);
  assert.equal(maxInFlightFor(0, "webgl", false, false, false), 1);
});

test("late latch on WebGPU and the ray tracer caps the queue at 1 (phones too)", () => {
  assert.equal(maxInFlightFor(0, "webgpu", true), 1);
  assert.equal(maxInFlightFor(0, "pathtrace", true), 1);
  assert.equal(maxInFlightFor(0, "webgpu", true, false, true), 1);
});

test("an explicit r_gpu_fence wins; lockstep test pages keep the default off", () => {
  assert.equal(maxInFlightFor(2, "webgpu", true), 2);
  assert.equal(maxInFlightFor(1, "webgl", false), 1);
  assert.equal(maxInFlightFor(1, "webgl", false, true), 1);
  assert.equal(maxInFlightFor(0, "pathtrace", true, true), 0);
  assert.equal(maxInFlightFor(0, "webgl", false, true), 0);
  assert.equal(maxInFlightFor(2, "webgl", false, false, true), 2); // a phone player's own choice too
});
