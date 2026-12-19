import { test } from "node:test";
import assert from "node:assert/strict";
import { gpuTimerMode, angleMetal } from "./gputimer.js";

const mac = "ANGLE (Apple, ANGLE Metal Renderer: Apple M4, Unspecified Version)";
const linux = "ANGLE (AMD, Vulkan 1.4.354 (AMD Radeon Graphics (RADV RENOIR) (0x00001638)), radv)";

test("ANGLE on Metal: one query a frame for the profiler, none for the fps overlay alone", () => {
  assert.ok(angleMetal(mac));
  assert.equal(gpuTimerMode({ prof: true }, mac), "frame");
  assert.equal(gpuTimerMode({ prof: true, fps: true }, mac), "frame");
  assert.equal(gpuTimerMode({ fps: true }, mac), "off");
  assert.equal(gpuTimerMode({}, mac), "off");
});

test("every other GPU: a query per pass, as ever", () => {
  for (const gpu of [linux, "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)", "Apple M4", "", undefined]) {
    assert.ok(!angleMetal(gpu), gpu);
    assert.equal(gpuTimerMode({ prof: true }, gpu), "pass");
    assert.equal(gpuTimerMode({ fps: true }, gpu), "pass");
  }
});
