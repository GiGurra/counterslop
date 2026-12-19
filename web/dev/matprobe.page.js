// /dev/matprobe.html: the material probe (matprobe.js) on this page's own canvas, per shader variant.
import { createRendererFor } from "../engine/renderer.js";
import { settings } from "../ui/settings.js";
import { PALETTE } from "../assets/palette.js";
import { MATERIALS } from "../assets/materials/index.js";
import { SKY, SKIES, SUN_DIR } from "../assets/sky.js";
import { probeVariants, SHADER_VARIANTS, sizeCanvas } from "./matprobe.js";

// The default rows: de_legacy's materials (WebGL slower there on a Mac even before 9f4b2d2) and de_slop's.
const DEFAULT_ONLY = ["stucco", "concrete", "metal", "brick", "crate", "sand", "hazard"];
const q = new URLSearchParams(location.search);
const want = q.get("renderer") || settings.get().r_renderer;
const ms = +(q.get("ms") || 1500), reps = Math.max(1, +(q.get("reps") || 48));
const only = q.get("only") === "all" ? MATERIALS.map((m) => m.name) : q.get("only")?.split(",").filter(Boolean) ?? DEFAULT_ONLY;
const variants = q.get("variants")?.split(",").filter(Boolean) ?? Object.keys(SHADER_VARIANTS);
document.getElementById("reps").textContent = String(reps);
const look = { palette: PALETTE, materials: MATERIALS, sky: SKY, skies: SKIES, sun: SUN_DIR };
let who = "", res = () => "";
// One renderer per variant on a fresh canvas (its shaders built with the variant).
const make = async () => {
  const c = document.createElement("canvas");
  c.id = "gl";
  document.getElementById("gl").replaceWith(c);
  const size = sizeCanvas(c, { w: +(q.get("w") || 0), h: +(q.get("h") || 0) }); // ?w=&h=: a fixed drawing size (device pixels)
  const started = await createRendererFor(c, look, { fixedSize: size.fixed }, want);
  who = `${started.backend}${started.fallback ? ` (WebGPU failed: ${started.fallback})` : ""} · ${started.gfx.info?.().gpu ?? ""}`;
  res = () => `${c.width}×${c.height} px (${innerWidth}×${innerHeight} CSS @${+devicePixelRatio.toFixed(2)}${size.fixed ? ", fixed" : ""})`; // read when shown: the renderer sizes the canvas each frame
  document.getElementById("who").textContent = `${who} · measuring…`;
  return started;
};
const table = {}; // material -> variant -> ms/frame
const thead = document.querySelector("thead tr"), tbody = document.getElementById("rows"), out = document.getElementById("out");
thead.innerHTML = "";
for (const h of ["material", ...variants.map((v) => `${v} ms`)]) { const th = document.createElement("th"); th.textContent = h; thead.appendChild(th); }
const render = () => {
  tbody.innerHTML = "";
  const lines = [`material probe · ${who} · ${res()} · batches of ${reps} frames synced, ${ms} ms of GPU each · GPU ms a frame per shader variant`, `${"material".padEnd(16)} ${variants.map((v) => v.padStart(14)).join("")}`];
  for (const [mat, row] of Object.entries(table)) {
    const tr = document.createElement("tr");
    for (const v of [mat, ...variants.map((x) => (row[x] == null ? "…" : row[x].toFixed(2)))]) { const td = document.createElement("td"); td.textContent = v; tr.appendChild(td); }
    tbody.appendChild(tr);
    lines.push(`${mat.padEnd(16)} ${variants.map((x) => (row[x] == null ? "" : row[x].toFixed(2)).padStart(14)).join("")}`);
  }
  out.value = lines.join("\n");
};
await new Promise((r) => setTimeout(r, 500)); // wall: the page settles (layout, the first frames) before measuring
await probeVariants(make, only, variants, { ms, reps, onRow: (v, r) => { (table[r.material] ??= {})[v] = r.msPerFrame; render(); } });
document.getElementById("who").textContent = `${who} · ${res()} · done`;
