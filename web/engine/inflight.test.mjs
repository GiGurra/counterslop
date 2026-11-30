import { test } from "node:test";
import assert from "node:assert/strict";
import { maxInFlightFor } from "./inflight.js";

test("the driver's default (no fence) on every renderer", () => {
  for (const b of ["webgl", "webgpu", "pathtrace"]) assert.equal(maxInFlightFor(0, b, false), 0, b);
});

test("late latch on WebGPU and the ray tracer caps the queue at 1; WebGL keeps the driver's", () => {
  assert.equal(maxInFlightFor(0, "webgpu", true), 1);
  assert.equal(maxInFlightFor(0, "pathtrace", true), 1);
  assert.equal(maxInFlightFor(0, "webgl", true), 0);
});

test("an explicit r_gpu_fence wins; lockstep test pages keep the default off", () => {
  assert.equal(maxInFlightFor(2, "webgpu", true), 2);
  assert.equal(maxInFlightFor(1, "webgl", false), 1);
  assert.equal(maxInFlightFor(1, "webgl", false, true), 1);
  assert.equal(maxInFlightFor(0, "pathtrace", true, true), 0);
});
