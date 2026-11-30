import { test } from "node:test";
import assert from "node:assert/strict";
import { rendererLoadView, rendererLoadWhy, RENDERER_NAMES } from "./rendererload.js";

test("no load, no indicator", () => {
  assert.equal(rendererLoadView(null), null);
  assert.equal(rendererLoadView({ phase: null, backend: "webgpu" }), null);
});

test("each phase says what the renderer is doing, with its name", () => {
  assert.deepEqual(rendererLoadView({ phase: "start", backend: "webgpu", why: "starting" }), { name: "WebGPU", why: "starting", text: "asking for a WebGPU device", pct: null });
  assert.equal(rendererLoadView({ phase: "start", backend: "webgl" }).text, "creating the WebGL context");
  assert.equal(rendererLoadView({ phase: "map", backend: "pathtrace" }).text, "building the map and its BVH");
  assert.equal(rendererLoadView({ phase: "map", backend: "webgl" }).text, "building the map");
  assert.equal(rendererLoadView({ phase: "frame", backend: "webgl" }).text, "drawing the first frame");
  assert.equal(rendererLoadView({ phase: "frame", backend: "pathtrace" }).name, RENDERER_NAMES.pathtrace);
  assert.equal(rendererLoadView({ phase: "frame", backend: "vulkan" }).name, "vulkan");
  assert.equal(rendererLoadView({ phase: "frame" }).name, "renderer");
});

test("the renderer's own step: lights in percent, shaders n/m", () => {
  const v = (step) => rendererLoadView({ phase: "step", backend: "webgpu", step });
  assert.deepEqual(v({ step: "shaders", frac: 0.5, done: 3, total: 6 }), { name: "WebGPU", why: "", text: "compiling shaders 3/6", pct: 50 });
  assert.deepEqual(v({ step: "shaders", frac: 0 }), { name: "WebGPU", why: "", text: "compiling shaders", pct: null }); // none counted yet
  assert.deepEqual(v({ step: "lights", frac: 0.426 }), { name: "WebGPU", why: "", text: "building the lights 42%", pct: 42 });
  assert.equal(v({ step: "lights", frac: 2 }).pct, 100);
  assert.equal(v({ step: "lights" }).pct, 0);
  assert.equal(v({ step: "bake" }).text, "bake");
  assert.equal(v(null).text, "drawing the first frame"); // loaded: the next frame
});

test("why: a fallback, a lost device, a restored context, the boot, a switch", () => {
  assert.equal(rendererLoadWhy({ fallback: "no adapter", boot: true }), "WebGPU didn't start: no adapter");
  assert.equal(rendererLoadWhy({ lost: "unknown", from: "webgpu" }), "WebGPU device lost (unknown): restarting");
  assert.equal(rendererLoadWhy({ restored: true, from: "webgl" }), "WebGL context lost: restarting");
  assert.equal(rendererLoadWhy({ boot: true }), "starting");
  assert.equal(rendererLoadWhy({ from: "webgl" }), "switching from WebGL 2 (legacy)");
  assert.equal(rendererLoadWhy({ from: "metal" }), "switching from metal");
  assert.equal(rendererLoadWhy(), "");
});
