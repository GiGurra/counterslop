import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RENDERER_API, BACKENDS, createRendererFor, noWebGpuReason } from "./renderer.js";
import { CVARS } from "../ui/settings.js";

// The object each backend's factory returns: its last `return { ... };` of the factory
// (neither backend can start in Node, so the source is read).
function returned(file, fn) {
  const src = readFileSync(new URL(file, import.meta.url), "utf8");
  const body = src.slice(src.indexOf(`function ${fn}(`));
  const m = [...body.matchAll(/\n {2}return \{([^}]*)\};\n\}/g)][0];
  assert.ok(m, `${file}: ${fn}'s returned object`);
  return m[1].split(",").map((s) => s.trim().split(":")[0].trim()).filter(Boolean);
}

test("both backends return every function of the renderer API", () => {
  for (const [file, fn] of [["./gl.js", "createRenderer"], ["./gpu/renderer.js", "build"]]) {
    const keys = returned(file, fn);
    for (const k of RENDERER_API) assert.ok(keys.includes(k), `${file} lacks ${k}`);
  }
});

test("r_renderer offers exactly the backends, WebGPU by default", () => {
  assert.deepEqual(CVARS.r_renderer.enum, BACKENDS);
  assert.equal(CVARS.r_renderer.def, "webgpu");
});

// The default choice: WebGPU where it starts; else WebGL (legacy) with the reason. A
// canvas the failed attempt claimed is replaced by a fresh one for WebGL.
test("createRendererFor: WebGPU by default, WebGL with the reason where it can't start", async () => {
  const canvas = { id: "gl", cloneNode() { return { id: "gl", fresh: true }; }, replaceWith() {} };
  const gl = async (c) => ({ kind: "gl", c }), gpu = async (c, look, ctx) => ({ kind: "gpu", c, pt: ctx.pathtrace });
  let r = await createRendererFor(canvas, {}, {}, undefined, { gl, gpu });
  assert.deepEqual([r.backend, r.fallback, r.gfx.kind, r.canvas], ["webgpu", null, "gpu", canvas]);
  r = await createRendererFor(canvas, {}, {}, "pathtrace", { gl, gpu });
  assert.deepEqual([r.backend, r.gfx.pt], ["pathtrace", true]);
  r = await createRendererFor(canvas, {}, {}, "webgl", { gl, gpu });
  assert.deepEqual([r.backend, r.fallback, r.gfx.kind], ["webgl", null, "gl"]);
  const noGpu = async () => { throw new Error("this browser has no WebGPU (navigator.gpu)"); };
  r = await createRendererFor(canvas, {}, {}, "webgpu", { gl, gpu: noGpu });
  assert.deepEqual([r.backend, r.fallback, r.gfx.kind, r.canvas], ["webgl", "this browser has no WebGPU (navigator.gpu)", "gl", canvas]);
  const claimed = async () => { throw Object.assign(new Error("lost"), { claimed: true }); };
  r = await createRendererFor(canvas, {}, {}, "webgpu", { gl, gpu: claimed });
  assert.equal(r.backend, "webgl");
  assert.ok(r.canvas.fresh, "a canvas WebGPU claimed is replaced for WebGL");
});

// tk_6d6ff614: over plain http on a LAN address the page is no secure context, so the
// browser hides navigator.gpu: the reason says that (HTTPS or localhost brings WebGPU
// back), not that the browser lacks WebGPU.
test("noWebGpuReason: no secure context vs a browser without WebGPU", () => {
  assert.equal(noWebGpuReason({ isSecureContext: false, location: { protocol: "http:", host: "192.168.1.20:8080" } }),
    "WebGPU needs HTTPS or localhost (this page is plain http on 192.168.1.20:8080)");
  assert.equal(noWebGpuReason({ isSecureContext: true, location: { protocol: "https:", host: "slop.example" } }),
    "this browser has no WebGPU (navigator.gpu)");
  assert.equal(noWebGpuReason({ location: { protocol: "http:", host: "127.0.0.1:8080" } }), "this browser has no WebGPU (navigator.gpu)",
    "isSecureContext unknown (an old browser): no claim about the origin");
});
