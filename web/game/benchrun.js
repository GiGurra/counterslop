// The benches' frames (testapi bench/profile, tk_8293f5b9). Pure: the renderer, the frame
// and the clock are passed in.
//
// withoutFence: fn's frames past the frames-in-flight fence (r_gpu_fence; desktop WebGL keeps 1).
// A bench waits on the GPU after every frame, so nothing queues; but WebGL updates a fence's
// status only between tasks, and an awaited gl sync() (undefined) never yields one: under the
// fence every frame after the first was skipped and bench timed nothing (the Mac agent).
//
// warmUp: n frames drawn and synced before anything is timed, and not timed. Apple GPUs (and
// others) ramp their clocks up under load (DVFS): the first 20-80 frames after idle ran at about
// twice the warm frame time on both APIs (docs/profiling.md).
export async function withoutFence(gfx, fn) {
  const m = gfx.stats().maxInFlight | 0;
  if (m) gfx.setOptions({ maxInFlight: 0 });
  try { return await fn(); } finally { if (m) gfx.setOptions({ maxInFlight: m }); }
}

export async function warmUp(gfx, frame, n) {
  for (let i = 0; i < n; i++) { frame(); await gfx.sync(); }
  return n;
}

// n timed frames after warm untimed ones, the fence lifted: each frame's ms, drawn and synced.
// frame(i): i the timed frame's index, -1 for a warm-up frame.
export function timedFrames(gfx, frame, n, { warm = 0, now }) {
  return withoutFence(gfx, async () => {
    await warmUp(gfx, () => frame(-1), warm);
    const ms = [];
    for (let i = 0; i < n; i++) { const t = now(); frame(i); await gfx.sync(); ms.push(now() - t); }
    return ms;
  });
}

// The default warm-up: frames enough for a GPU to reach its clocks (the Mac agent saw 20-80).
export const WARM_FRAMES = 120;
