// The renderer's loading indicator (docs/webgpu.md "Switching live"): what the HUD
// says while a renderer is being made (the first load, a live switch, a WebGPU that
// fell back to WebGL, a lost device made anew) until its first real frame.
//
// Pure: main.js passes what it knows; the HUD draws the result (ui/hud.js RendererLoad).

// The backends' names as the indicator says them.
export const RENDERER_NAMES = { webgl: "WebGL 2 (legacy)", webgpu: "WebGPU", pathtrace: "Ray tracer (WebGPU, experimental)" };

// Each phase of the making, in order:
//   start  asking for the context (a WebGPU adapter and device, or a WebGL 2 context)
//   map    building the map on it (meshes; the ray tracer's BVH)
//   step   the renderer's own loadStep(): "lights" (the light grid, frac) or "shaders" (n/m compiled)
//   frame  ready: the first frame on it
export const PHASES = ["start", "map", "step", "frame"];

// The indicator's view, or null for none. load: {phase, backend, why, step} (step:
// the renderer's loadStep(), {step, frac, done, total} or null); null: nothing being made.
export function rendererLoadView(load) {
  if (!load?.phase) return null;
  const name = RENDERER_NAMES[load.backend] ?? String(load.backend || "renderer");
  const v = { name, why: load.why || "", text: "", pct: null };
  if (load.phase === "start") v.text = load.backend === "webgl" ? "creating the WebGL context" : "asking for a WebGPU device";
  else if (load.phase === "map") v.text = load.backend === "pathtrace" ? "building the map and its BVH" : "building the map";
  else if (load.phase === "frame") v.text = "drawing the first frame";
  else Object.assign(v, stepText(load.step));
  return v;
}

function stepText(st) {
  if (!st) return { text: "drawing the first frame", pct: null };
  const pct = Math.max(0, Math.min(100, Math.floor((st.frac || 0) * 100)));
  if (st.step === "lights") return { text: `building the lights ${pct}%`, pct };
  if (st.step === "shaders") return { text: st.total ? `compiling shaders ${st.done}/${st.total}` : "compiling shaders", pct: st.total ? pct : null };
  return { text: String(st.step), pct: null };
}

// Why a renderer is being made, for the indicator's second line. ctx: {boot, from, fallback, lost, restored}
// (from: the backend running before a live switch; fallback: why WebGPU didn't start;
// lost: a lost WebGPU device's reason; restored: a WebGL context back after a loss).
export function rendererLoadWhy({ boot = false, from = "", fallback = "", lost = "", restored = false } = {}) {
  if (fallback) return `WebGPU didn't start: ${fallback}`;
  if (lost) return `WebGPU device lost (${lost}): restarting`;
  if (restored) return "WebGL context lost: restarting";
  if (boot) return "starting";
  if (from) return `switching from ${RENDERER_NAMES[from] ?? from}`;
  return "";
}
