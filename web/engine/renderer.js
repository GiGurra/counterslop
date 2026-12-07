// The renderer backends behind one API: WebGPU (engine/gpu/renderer.js, r_renderer webgpu,
// the default), WebGL 2 (engine/gl.js, legacy: where WebGPU can't start) and the experimental ray
// tracer on it (r_renderer pathtrace: engine/gpu/raytrace.js, docs/raytrace.md). Callers
// (game/main.js, garage, gallery) get an object with RENDERER_API and don't care which one it is.

// What every backend's renderer object has (gl.js's public API, which the WebGPU one copies).
export const RENDERER_API = ["setMap", "setOptions", "frame", "project", "stats", "canRender", "info", "sync", "addDynamicLight", "bakeLightShadows", "loading", "loadStep", "pollGpu", "destroy", "destroyed"];
export const BACKENDS = ["webgl", "webgpu", "pathtrace"];

// Why there is no navigator.gpu (createGpuRenderer's error): WebGPU exists only in a secure
// context, so a page over plain http on a LAN address or a hostname (friends playing at
// http://<lan-ip>:<port>) has none even in a browser that has it; HTTPS or localhost brings it
// back (tk_6d6ff614). isSecureContext unknown (an old browser): no claim about the origin.
export function noWebGpuReason(g = globalThis) {
  if (g.isSecureContext === false) return `WebGPU needs HTTPS or localhost (this page is plain ${String(g.location?.protocol ?? "http:").replace(/:$/, "")} on ${g.location?.host ?? "this address"})`;
  return "this browser has no WebGPU (navigator.gpu)";
}

// want: "webgl" | "webgpu" | "pathtrace" (WebGPU's, tracing the scene). WebGPU that can't start (no navigator.gpu, no adapter or
// device, a throw while building) falls back to WebGL; the result says why:
// {gfx, backend, fallback: null | reason}. The canvas a failed WebGPU attempt claimed
// can't do WebGL any more: then a fresh one replaces it in the page (same id and class).
// Both backends load on demand (only the one asked for, plus WebGL on a fallback).
// make (tests): {gl, gpu} factories in place of the real ones.
export async function createRendererFor(canvas, look, ctx = {}, want = "webgpu", make = {}) {
  const createGl = async (c) => (make.gl ?? (await import("./gl.js")).createRenderer)(c, look, ctx);
  if (want === "webgpu" || want === "pathtrace") {
    try {
      const createGpuRenderer = make.gpu ?? (await import("./gpu/renderer.js")).createGpuRenderer;
      const gfx = await createGpuRenderer(canvas, look, { ...ctx, pathtrace: want === "pathtrace" });
      return { gfx, backend: want, fallback: null, canvas };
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
