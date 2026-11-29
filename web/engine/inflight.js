// How many frames may be in flight on the GPU (the fence: r_gpu_fence). Pure.
// fence: r_gpu_fence (0 = the default); backend: "webgl" | "webgpu" | "pathtrace";
// loop: cl_loop; lockstep: a test page on the virtual clock (cmd/sim), which draws
// only when told and can't queue up, where the default stays off so a frame is never
// skipped (an explicit fence still applies).
// The default limits the queue to 2 in unlocked mode, and always on WebGPU (the tracer
// too): the browser doesn't hold rAF back while a WebGPU queue is behind, so frames
// slower than the vsync interval (worse with r_late_input) piled up until the page
// stalled and the socket dropped (the tracer on de_rackmount). WebGL's context blocks.
export function maxInFlightFor(fence, backend, loop, lockstep = false) {
  if (fence) return fence;
  if (lockstep) return 0;
  return loop === "unlocked" || backend !== "webgl" ? 2 : 0;
}
