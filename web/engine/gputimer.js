// How WebGL times the GPU (gl.js's timer queries; tk_8293f5b9). Pure.
//   "pass":  a TIME_ELAPSED query per pass (shadow, world, ...): engine/prof.js's GPU column.
//   "frame": one query around the whole frame: the GPU frame time, no passes.
//   "off":   none.
// On ANGLE's Metal translation (Chrome on a Mac) each query ends Metal's command buffer, so a
// query per pass split the frame into a buffer per pass, and the profiler cost the frame it
// measured: on an M4, de_legacy's WebGL frame read 5 ms worse with it on (8.3 ms with it off,
// at WebGPU's). There the profiler and benches get one query a frame, and the fps overlay
// alone (cl_showfps) none: it costs nothing. Every other GPU keeps a query per pass.
// want: { prof: cl_showprof or a bench, fps: cl_showfps }; gpu: gfx.info().gpu.
export const angleMetal = (gpu) => /\bANGLE\b/.test(gpu ?? "") && /\bMetal\b/.test(gpu ?? "");

export function gpuTimerMode({ prof = false, fps = false } = {}, gpu = "") {
  if (!prof && !fps) return "off";
  if (!angleMetal(gpu)) return "pass";
  return prof ? "frame" : "off";
}
