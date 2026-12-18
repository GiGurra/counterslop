// How many frames may be in flight on the GPU (the fence: r_gpu_fence). Pure.
// fence: r_gpu_fence (0 = the default); backend: "webgl" | "webgpu" | "pathtrace";
// lateInput: r_late_input; lockstep: a test page on the virtual clock (cmd/sim),
// which draws only when told and can't queue up, where the default stays off so a
// frame is never skipped (an explicit fence still applies).
// phone: a touch device (pointer: coarse, as PHONE_DEFAULTS): its queue is never limited by
// default ("that breaks things", the operator). Desktop WebGL 2 keeps 1 (tk_8293f5b9): on a Mac
// (ANGLE on Metal) the driver's queue was 4 frames deep, ~120 ms input to photon, and fence 1
// cut that with the frame rate unchanged (the operator's A/B).
// Otherwise the default is the driver's own (0: no fence) on every renderer, cl_loop unlocked
// included: measured GPU-bound on a real GPU (docs/profiling.md) the browser's queue
// stays a few frames deep and flat. One exception: r_late_input on WebGPU (the tracer
// too) keeps 1: late latch submits off rAF's pacing, and that is where a GPU-bound
// queue once ran away until the page stalled and the socket dropped (the tracer on
// de_rackmount).
export function maxInFlightFor(fence, backend, lateInput, lockstep = false, phone = false) {
  if (fence) return fence;
  if (lockstep) return 0;
  if (backend === "webgl" && !phone) return 1;
  return lateInput && backend !== "webgl" ? 1 : 0;
}
