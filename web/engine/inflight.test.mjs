import { test } from "node:test";
import assert from "node:assert/strict";
import { maxInFlightFor } from "./inflight.js";

test("WebGPU and the ray tracer limit the GPU queue to 2 by default; WebGL only when unlocked", () => {
  assert.equal(maxInFlightFor(0, "webgpu", "vsync"), 2);
  assert.equal(maxInFlightFor(0, "pathtrace", "vsync"), 2);
  assert.equal(maxInFlightFor(0, "webgl", "vsync"), 0);
  assert.equal(maxInFlightFor(0, "webgl", "unlocked"), 2);
});

test("an explicit r_gpu_fence wins; lockstep test pages keep the default off", () => {
  assert.equal(maxInFlightFor(1, "webgpu", "vsync"), 1);
  assert.equal(maxInFlightFor(1, "webgl", "vsync", true), 1);
  assert.equal(maxInFlightFor(0, "pathtrace", "vsync", true), 0);
});
