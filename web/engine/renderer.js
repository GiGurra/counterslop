// The renderer backends behind one API: WebGL 2 (engine/gl.js, the default) and the
// opt-in WebGPU one (engine/gpu/renderer.js, r_renderer webgpu). Callers (game/main.js,
// garage, gallery) get an object with RENDERER_API and don't care which one it is.

// What every backend's renderer object has (gl.js's public API, which the WebGPU one copies).
export const RENDERER_API = ["setMap", "setOptions", "frame", "project", "stats", "canRender", "info", "sync", "addDynamicLight", "bakeLightShadows", "loading", "loadStep", "pollGpu"];
export const BACKENDS = ["webgl", "webgpu"];

// want: "webgl" | "webgpu". WebGPU that can't start (no navigator.gpu, no adapter or
// device, a throw while building) falls back to WebGL; the result says why:
// {gfx, backend, fallback: null | reason}. The canvas a failed WebGPU attempt claimed
// can't do WebGL any more: then a fresh one replaces it in the page (same id and class).
// Both backends load on demand (only the one asked for, plus WebGL on a fallback).
export async function createRendererFor(canvas, look, ctx = {}, want = "webgl") {
  const createGl = async (c) => (await import("./gl.js")).createRenderer(c, look, ctx);
  if (want === "webgpu") {
    try {
      const { createGpuRenderer } = await import("./gpu/renderer.js");
      const gfx = await createGpuRenderer(canvas, look, ctx);
      return { gfx, backend: "webgpu", fallback: null, canvas };
    } catch (e) {
      const reason = String(e?.message || e);
      console.warn("WebGPU renderer failed, using WebGL:", e);
      if (e?.claimed) canvas = replaceCanvas(canvas);
      return { gfx: await createGl(canvas), backend: "webgl", fallback: reason, canvas };
    }
  }
  return { gfx: await createGl(canvas), backend: "webgl", fallback: null, canvas };
}

function replaceCanvas(old) {
  const c = old.cloneNode(false);
  old.replaceWith?.(c);
  return c;
}
