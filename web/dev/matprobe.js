// Material probe (tk_8293f5b9): each material on one wall that fills the screen, drawn by the
// real renderer (WebGL 2 or WebGPU) for a while, and the frame rate it holds. Where the GPU
// can't time passes (WebGL on ANGLE/Metal), this is how a material's per-pixel cost on one
// renderer compares with the other: open /dev/matprobe.html?renderer=webgl and ?renderer=webgpu
// on the same machine and window size. A row is the GPU time a frame takes (batches of `reps`
// frames, each synced), and its cost over the first row, the sky alone (the sky's
// full-screen pass runs under every wall too).
// Used by /dev/matprobe.html and testapi matProbe (scenario perf-matprobe).
import { NOISE, setShaderProbe } from "../gen/glsl/index.js";

// The wall: its front face 4 m ahead of the eye (yaw 0 looks down -z), far wider than any view.
const WALL = { min: [-80, -50, -6], max: [80, 50, -4] };
const EYE = [0, 0, 0];

// gfx: a renderer (engine/renderer.js createRendererFor's gfx) on its own canvas; materials:
// names (default: every one of look.materials); ms: GPU time measured per row; reps: frames a
// batch; warmMs: batches drawn first, unmeasured (the driver settles, the program is hot);
// now: the page's clock (wall time); idle: a yield to the page between batches (untimed).
// onRow(row) as each is done. Returns [{material, msPerFrame, frames, overSky}].
//
// The measure (tk_8293f5b9): batches of reps frames, each followed by a GPU sync (gfx.sync: a
// readback on WebGL, the queue's onSubmittedWorkDone on WebGPU), timed from the batch's first
// draw to the end of its sync; a row is the timed total over the frames drawn. Not the display's
// frame interval: neither API has backpressure there (a Mac queued 445 WebGPU frames, ~670 GL),
// so a rAF interval read GPU work that hadn't happened yet.
export async function probeMaterials(gfx, names, { ms = 1500, reps = 48, warmMs = 1500, onRow = () => {}, now = () => performance.now(), idle = () => new Promise((r) => setTimeout(r, 0)) } = {}) {
  const rows = [];
  let t = 0;
  const draw = () => gfx.frame({ eye: EYE, yaw: 0, pitch: 0, time: (t += 1000 / 60) / 1000, solids: [] });
  const sync = async () => { await gfx.sync?.(); };
  // One batch: its GPU time (draws submitted and done), ms.
  const batch = async () => {
    const t0 = now(); // wall: the measure is the GPU's own time for the batch
    for (let i = 0; i < reps; i++) draw();
    await sync();
    return now() - t0; // wall: as above
  };
  const run = async (material) => {
    gfx.setMap({ boxes: material ? [{ ...WALL, kind: material }] : [] });
    while (gfx.loading?.()) { draw(); await sync(); await idle(); } // its program compiles (in the background where it can)
    await sync();
    // At most MAX_BATCHES each way: a sync that returns at once (no GPU time) ends the row, not the page.
    for (let w = 0, k = 0; w < warmMs && k < MAX_BATCHES; k++) { w += await batch(); await idle(); }
    let gpu = 0, frames = 0;
    for (let k = 0; gpu < ms && k < MAX_BATCHES; k++) { gpu += await batch(); frames += reps; await idle(); }
    const row = { material: material || "(sky only)", msPerFrame: round2(gpu / frames), frames };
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
const MAX_BATCHES = 2000;

// Shader variants to compare on one GPU (gen/glsl/index.js setShaderProbe), each with a renderer of
// its own: the hash (gen/glsl/noise.js) and the fragment int precision. pcg is the game's.
// WebGL 2 on the operator's Mac lost ~3 ms a frame since 460fad5, whose shaders had the sine hash
// and no highp int (9f4b2d2, c891ba7: tk_8293f5b9).
const line = (start) => NOISE.split("\n").find((l) => l.startsWith(start));
const swap = (pairs) => pairs.reduce((s, [start, to]) => s.replace(line(start), to), NOISE);
// A probe canvas's drawing buffer: its CSS box times the device pixel ratio, or w x h (device pixels)
// when given. A canvas made in script is 300x150 until its width and height are set, whatever its CSS
// size, and the renderers draw at canvas.width x height: the probe measured a 300x150 frame, overhead
// rather than pixels (the Mac agent). Call it once the canvas is laid out; returns [width, height].
export function sizeCanvas(c, { w = 0, h = 0, dpr = globalThis.devicePixelRatio || 1 } = {}) {
  c.width = Math.max(1, Math.round(w || c.clientWidth * dpr));
  c.height = Math.max(1, Math.round(h || c.clientHeight * dpr));
  return [c.width, c.height];
}

export const SHADER_VARIANTS = {
  pcg: null, // as the game draws
  sin: { noise: swap([
    ["float hash(vec2", "float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); } // sin-hash-probe: 460fad5's"],
    ["float hash3(vec3", "float hash3(vec3 p){ return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); } // sin-hash-probe"],
  ]) },
  "pcg-constshift": { noise: swap([["uint pcg(uint", "uint pcg(uint v){ uint s = v*747796405u + 2891336453u; uint w = ((s >> 22u) ^ s)*277803737u; return (w >> 22u) ^ w; }"]]) },
  lowbias32: { noise: swap([["uint pcg(uint", "uint pcg(uint v){ uint x = v; x ^= x >> 16u; x *= 2146121005u; x ^= x >> 15u; x *= 2221713035u; x ^= x >> 16u; return x; }"]]) },
  "no-highp-int": { highpInt: false },
  // The world program with the probed material called outright (no if (k == id) dispatch):
  // the probe's map has one material, so the program already holds only its branch.
  "one-material": { oneMaterial: true },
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
