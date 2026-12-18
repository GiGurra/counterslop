// /dev/matprobe.html: the material probe (matprobe.js) on this page's own canvas.
import { createRendererFor } from "../engine/renderer.js";
import { settings } from "../ui/settings.js";
import { PALETTE } from "../assets/palette.js";
import { MATERIALS } from "../assets/materials/index.js";
import { SKY, SKIES, SUN_DIR } from "../assets/sky.js";
import { probeMaterials } from "./matprobe.js";

const q = new URLSearchParams(location.search);
const want = q.get("renderer") || settings.get().r_renderer;
const ms = +(q.get("ms") || 1500), reps = Math.max(1, +(q.get("reps") || 16));
const only = q.get("only")?.split(",").filter(Boolean);
document.getElementById("reps").textContent = String(reps);
const started = await createRendererFor(document.getElementById("gl"), { palette: PALETTE, materials: MATERIALS, sky: SKY, skies: SKIES, sun: SUN_DIR }, {}, want);
const gfx = started.gfx, canvas = started.canvas;
const who = `${started.backend}${started.fallback ? ` (WebGPU failed: ${started.fallback})` : ""} · ${gfx.info?.().gpu ?? ""}`;
const res = () => `${canvas.width}×${canvas.height} px (${innerWidth}×${innerHeight} CSS @${+devicePixelRatio.toFixed(2)})`;
const tbody = document.getElementById("rows"), out = document.getElementById("out");
const lines = [];
const show = (r) => {
  const tr = document.createElement("tr");
  for (const v of [r.material, r.fps, r.msPerFrame.toFixed(2), r.overSky.toFixed(2)]) { const td = document.createElement("td"); td.textContent = String(v); tr.appendChild(td); }
  tbody.appendChild(tr);
  lines.push(`${r.material.padEnd(16)} ${String(r.fps).padStart(5)} fps  ${r.msPerFrame.toFixed(2).padStart(6)} ms/frame  ${r.overSky.toFixed(2).padStart(6)} over sky`);
  out.value = [`material probe · ${who} · ${res()} · ${reps} frames a refresh, ${ms} ms each`, ...lines].join("\n");
};
document.getElementById("who").textContent = `${who} · ${res()}`;
await new Promise((r) => setTimeout(r, 500)); // wall: the page settles (layout, the first frames) before measuring
await probeMaterials(gfx, only ?? MATERIALS.map((m) => m.name), { ms, reps, onRow: show });
