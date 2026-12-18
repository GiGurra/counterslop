// Material probe (tk_8293f5b9): each material on one wall that fills the screen, drawn by the
// real renderer (WebGL 2 or WebGPU) for a while, and the frame rate it holds. Where the GPU
// can't time passes (WebGL on ANGLE/Metal), this is how a material's per-pixel cost on one
// renderer compares with the other: open /dev/matprobe.html?renderer=webgl and ?renderer=webgpu
// on the same machine and window size. A row is the frame interval with `reps` frames drawn
// each display refresh (so a cheap material still shows below the vsync cap), and its cost
// over the first row, the sky alone (the sky's full-screen pass runs under every wall too).
// Used by /dev/matprobe.html and testapi matProbe (scenario perf-matprobe).

// The wall: its front face 4 m ahead of the eye (yaw 0 looks down -z), far wider than any view.
const WALL = { min: [-80, -50, -6], max: [80, 50, -4] };
const EYE = [0, 0, 0];

// gfx: a renderer (engine/renderer.js createRendererFor's gfx) on its own canvas; materials:
// names (default: every one of look.materials); ms: how long each is measured; reps: frames
// drawn per refresh; raf/now: the browser's (a page's own loop and clock: wall time).
// onRow(row) as each is done. Returns [{material, fps, frameMs, msPerFrame, overSky}].
export async function probeMaterials(gfx, names, { ms = 1500, reps = 4, settleMs = 300, onRow = () => {}, raf = (f) => requestAnimationFrame(f), now = () => performance.now() } = {}) {
  const rows = [];
  const draw = (t) => gfx.frame({ eye: EYE, yaw: 0, pitch: 0, time: t / 1000, solids: [] });
  const frames = (n) => new Promise((done) => { let k = 0; const step = (t) => { draw(t); if (++k >= n) done(); else raf(step); }; raf(step); });
  const run = async (material) => {
    gfx.setMap({ boxes: material ? [{ ...WALL, kind: material }] : [] });
    while (gfx.loading?.()) await frames(1); // its program compiles (in the background where it can)
    const settle = now(); // wall: lets the driver warm up before the measure
    while (now() - settle < settleMs) await frames(1); // wall: as above
    let n = 0;
    const t0 = now(); // wall: the measure is the frame rate itself
    await new Promise((done) => {
      const step = (t) => {
        for (let i = 0; i < reps; i++) draw(t);
        n++;
        if (now() - t0 < ms) raf(step); else done(); // wall: as above
      };
      raf(step);
    });
    const frameMs = (now() - t0) / Math.max(1, n); // wall: as above
    const row = { material: material || "(sky only)", fps: Math.round(1000 / frameMs), frameMs: round2(frameMs), msPerFrame: round2(frameMs / reps) };
    rows.push(row);
    return row;
  };
  const sky = await run(null);
  sky.overSky = 0;
  onRow(sky);
  for (const name of names) {
    const row = await run(name);
    row.overSky = round2(row.msPerFrame - sky.msPerFrame);
    onRow(row);
  }
  return rows;
}

const round2 = (v) => Math.round(v * 100) / 100;
