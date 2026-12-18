// Material probe (tk_8293f5b9): each material on one wall that fills the screen, drawn by the
// real renderer (WebGL 2 or WebGPU) for a while, and the frame rate it holds. Where the GPU
// can't time passes (WebGL on ANGLE/Metal), this is how a material's per-pixel cost on one
// renderer compares with the other: open /dev/matprobe.html?renderer=webgl and ?renderer=webgpu
// on the same machine and window size. A row is the frame interval with `reps` frames drawn
// each display refresh (so a cheap material still shows below the vsync cap), and its cost
// over the first row, the sky alone (the sky's full-screen pass runs under every wall too).
// Used by /dev/matprobe.html and testapi matProbe (scenario perf-matprobe).
import { NOISE, setShaderProbe } from "../gen/glsl/index.js";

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

// Shader variants to compare on one GPU (gen/glsl/index.js setShaderProbe), each with a renderer of
// its own: the hash (gen/glsl/noise.js) and the fragment int precision. pcg is the game's.
// WebGL 2 on the operator's Mac lost ~3 ms a frame since 460fad5, whose shaders had the sine hash
// and no highp int (9f4b2d2, c891ba7: tk_8293f5b9).
const line = (start) => NOISE.split("\n").find((l) => l.startsWith(start));
const swap = (pairs) => pairs.reduce((s, [start, to]) => s.replace(line(start), to), NOISE);
export const SHADER_VARIANTS = {
  pcg: null, // as the game draws
  sin: { noise: swap([
    ["float hash(vec2", "float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); } // sin-hash-probe: 460fad5's"],
    ["float hash3(vec3", "float hash3(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); } // sin-hash-probe"],
  ]) },
  "pcg-constshift": { noise: swap([["uint pcg(uint", "uint pcg(uint v){ uint s = v*747796405u + 2891336453u; uint w = ((s >> 22u) ^ s)*277803737u; return (w >> 22u) ^ w; }"]]) },
  lowbias32: { noise: swap([["uint pcg(uint", "uint pcg(uint v){ uint x = v; x ^= x >> 16u; x *= 2146121005u; x ^= x >> 15u; x *= 2221713035u; x ^= x >> 16u; return x; }"]]) },
  "no-highp-int": { highpInt: false },
};

// Each variant: a renderer made for it (make(): {gfx, canvas}, destroyed after), the materials
// measured. Returns {variant: rows}.
export async function probeVariants(make, names, variants, opts = {}) {
  const out = {};
  try {
    for (const v of variants) {
      if (!(v in SHADER_VARIANTS)) throw new Error(`no shader variant ${v} (${Object.keys(SHADER_VARIANTS).join(", ")})`);
      setShaderProbe(SHADER_VARIANTS[v]);
      const r = await make();
      try { out[v] = await probeMaterials(r.gfx, names, { ...opts, onRow: (row) => opts.onRow?.(v, row) }); } finally { r.gfx.destroy?.(); }
    }
  } finally { setShaderProbe(null); }
  return out;
}
