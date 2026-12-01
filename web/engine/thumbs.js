// Offscreen previews: one hidden renderer (created on first use) draws a map
// from a camera into an image. Game-agnostic: the caller passes the look
// (palette, materials, sky, sun), the map and the camera.
//
// createThumbnailer runs the renderer on the page's thread (it blocks while it
// compiles and draws); createWorkerThumbnailer runs the same code in a Web
// Worker on an OffscreenCanvas (thumbs.worker.js in the caller's tree), so the
// page never stalls on a preview, and falls back to the page's thread where a
// worker can't draw (no OffscreenCanvas WebGL2).
//
// backend: "webgl" or "webgpu" (r_renderer: previews drawn by the renderer the game
// runs). WebGPU that can't start here falls back to WebGL (stats().fallback says why).
import { createRenderer } from "./gl.js";

// A preview renderer on a fresh canvas: WebGPU when asked and it starts, else WebGL.
async function makeRenderer(look, makeCanvas, w, h, backend) {
  let canvas = makeCanvas(w, h), fallback = null;
  if (backend === "webgpu") {
    try {
      const { createGpuRenderer } = await import("./gpu/renderer.js");
      return { canvas, gfx: await createGpuRenderer(canvas, look, { fixedSize: true }), fallback };
    } catch (e) {
      fallback = String(e?.message || e);
      console.warn(`previews: WebGPU failed (${fallback}), using WebGL`);
      if (e?.claimed) canvas = makeCanvas(w, h); // that one is WebGPU's now
    }
  }
  return { canvas, gfx: createRenderer(canvas, look, { fixedSize: true, preserveDrawingBuffer: true }), fallback };
}

// The renderer half, usable on any canvas (a page canvas or an OffscreenCanvas).
export function previewRenderer(look, makeCanvas, w = 384, h = 216, backend = "webgl") {
  let gfx = null, canvas = null, made = null, fallback = null;
  const times = []; // per preview (ms): {map, setup, build, frame}
  return {
    // Draws map from cam ({eye, yaw, pitch, fov?}) and resolves to the canvas
    // (once the map's shader has compiled: in the background where it can).
    async draw(map, cam) {
      const t0 = performance.now();
      if (!gfx) {
        const r = await (made ??= makeRenderer(look, makeCanvas, w, h, backend));
        if (!gfx) { ({ canvas, gfx, fallback } = r); gfx.setOptions({ shadowSize: 1024, shadowQuality: 1, fog: 0.004 }); }
      }
      const t1 = performance.now();
      gfx.setMap(map, { preview: true });
      const t2 = performance.now();
      gfx.frame({ ...cam, time: 40, solids: [] });
      while (gfx.loading()) {
        await new Promise((r) => setTimeout(r, 10));
        gfx.frame({ ...cam, time: 40, solids: [] });
      }
      // No await from here to the caller's encode: a WebGPU canvas keeps its image only
      // until it is presented (the end of this task).
      times.push({ map: map.name, setup: t1 - t0, build: t2 - t1, frame: performance.now() - t2, roadTris: gfx.stats().roadTris || 0 }); // roadTris: its stunt roads drawn
      return canvas;
    },
    // Renderer counters (tests: previews compile one shader and build no light grid).
    // roadMaps: the maps whose preview drew stunt roads
    stats() { return gfx ? { ...gfx.stats(), backend: gfx.backend || "webgl", fallback, times, roadMaps: times.filter((t) => t.roadTris > 0).map((t) => t.map) } : null; },
  };
}

// On the page's thread: render(map, cam) -> Promise<JPEG Blob>.
export function createThumbnailer(look, w = 384, h = 216, backend = "webgl") {
  const r = previewRenderer(look, (cw, ch) => Object.assign(document.createElement("canvas"), { width: cw, height: ch }), w, h, backend);
  return {
    async render(map, cam) {
      const canvas = await r.draw(map, cam);
      const t0 = performance.now();
      const blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("no preview"))), "image/jpeg", 0.85));
      r.stats().times.at(-1).encode = performance.now() - t0;
      return blob;
    },
    stats: () => r.stats(),
    where: "page",
  };
}

// In a worker (workerUrl: a module that calls serveThumbnails with the look);
// the page's thread only receives the finished JPEG (a Blob). Falls back to
// createThumbnailer(fallbackLook) if the worker can't draw.
export function createWorkerThumbnailer(workerUrl, fallbackLook, w = 384, h = 216, backend = "webgl") {
  let worker = null, fallback = null, stats = null, seq = 0;
  const waiting = new Map(); // id -> {resolve, reject}
  const useFallback = () => (fallback ??= createThumbnailer(fallbackLook, w, h, backend));
  const canWork = typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined";
  function start() {
    worker = new Worker(workerUrl, { type: "module" });
    worker.onmessage = ({ data }) => {
      const p = waiting.get(data.id);
      waiting.delete(data.id);
      if (data.stats) stats = data.stats;
      if (data.blob) p?.resolve(data.blob);
      else p?.reject(new Error(data.error || "no preview"));
    };
    worker.onerror = (e) => { // the module failed to load: everything waiting goes to the page's thread
      e.preventDefault?.();
      worker = null;
      for (const p of waiting.values()) p.reject(new Error("worker failed"));
      waiting.clear();
    };
  }
  return {
    async render(map, cam) {
      if (!canWork || fallback) return useFallback().render(map, cam);
      if (!worker) start();
      try {
        return await new Promise((resolve, reject) => {
          const id = ++seq;
          waiting.set(id, { resolve, reject });
          worker.postMessage({ id, map, cam, w, h, backend });
        });
      } catch (e) {
        if (!/WebGL2|worker failed/.test(e.message)) throw e;
        worker?.terminate(); worker = null;
        return useFallback().render(map, cam); // this browser's workers can't draw
      }
    },
    stats: () => (fallback ? fallback.stats() : stats),
    get where() { return fallback ? "page" : canWork ? "worker" : "page"; },
  };
}

// The worker's side: answer {id, map, cam, w, h, backend} with {id, blob, stats}.
export function serveThumbnails(look) {
  let r = null;
  self.onmessage = async ({ data: { id, map, cam, w, h, backend } }) => {
    try {
      r ??= previewRenderer(look, (cw, ch) => new OffscreenCanvas(cw, ch), w, h, backend); // createRenderer throws "WebGL2 not supported" where workers can't draw
      const canvas = await r.draw(map, cam);
      const t0 = performance.now();
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.85 });
      const st = r.stats();
      st.times.at(-1).encode = performance.now() - t0;
      self.postMessage({ id, blob, stats: JSON.parse(JSON.stringify(st)) });
    } catch (e) {
      self.postMessage({ id, error: String(e?.message || e) });
    }
  };
}
