// The ray tracer's acceleration structures (r_pt_accel) per map, on the CPU: build ms, nodes,
// bytes, depth and, through the JS twin of the WGSL traversal (bvh.js trace), the steps per
// primary ray (node box tests or grid cells visited + primitive tests, what r_pt_accel_debug 1 shows) and the
// twin's trace time per ray, from four eyes (each team's spawn towards the other's, and two
// views from above). Medians of interleaved runs. docs/raytrace.md "Acceleration structures".
//   node web/engine/accel.bench.mjs [map...]    (-md: a markdown table)
import { readFileSync } from "node:fs";
import { buildStatic, PT_ACCELS, walkOf } from "./gpu/raytrace.js";
import { gridTrace } from "./grid.js";
import { trace, BOX_VEC4 } from "./bvh.js";
import { MATERIALS } from "../assets/materials/index.js";

const args = process.argv.slice(2), md = args.includes("-md");
const MAPS = args.filter((a) => !a.startsWith("-"));
const maps = MAPS.length ? MAPS : ["de_slop", "de_legacy", "de_stack", "de_rackmount", "de_cloudfarm", "gs_megabyte", "cq_moonshot", "rc_hotfix_highway"];
const kindIndex = Object.fromEntries(MATERIALS.map((m, i) => [m.name, i]));
const W = 160, H = 90, FOV = 1.2, ROUNDS = 5;

const mapOf = (name) => JSON.parse(readFileSync(new URL(`../../internal/content/maps/testdata/${name}.json`, import.meta.url)));
const unpack = (prims, n) => Array.from({ length: n }, (_, k) => {
  const o = k * BOX_VEC4 * 4;
  return { min: [prims[o], prims[o + 1], prims[o + 2]], max: [prims[o + 4], prims[o + 5], prims[o + 6]], ramp: prims[o + 7] };
});
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function eyes(map) {
  const ts = map.teamSpawns || {}, teams = Object.values(ts).filter((s) => s.length);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const b of map.boxes) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], b.min[a]); hi[a] = Math.max(hi[a], b.max[a]); }
  const c = lo.map((v, a) => (v + hi[a]) / 2), r = Math.max(hi[0] - lo[0], hi[2] - lo[2]) * 0.6;
  const out = [];
  if (teams.length >= 2) {
    const a = [teams[0][0][0], teams[0][0][1] + 1.6, teams[0][0][2]], b = [teams[1][0][0], teams[1][0][1] + 1.6, teams[1][0][2]];
    out.push([a, b], [b, a]);
  }
  out.push([[c[0] + r * 0.7, c[1] + 65, c[2] + r * 0.7], c], [[c[0] - r * 0.7, c[1] + 65, c[2] - r * 0.7], c]);
  return out;
}
function rays(map) {
  const out = [];
  for (const [eye, at] of eyes(map)) {
    const f = norm(at.map((v, a) => v - eye[a])), right = norm(cross(f, [0, 1, 0])), up = cross(right, f);
    const ty = Math.tan(FOV / 2), tx = ty * (W / H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const nx = ((x + 0.5) / W) * 2 - 1, ny = ((y + 0.5) / H) * 2 - 1;
      out.push([eye, norm([0, 1, 2].map((a) => f[a] + nx * tx * right[a] + ny * ty * up[a]))]);
    }
  }
  return out;
}
const median = (v) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };

const rows = [];
for (const name of maps) {
  const map = mapOf(name), rs = rays(map);
  const res = Object.fromEntries(PT_ACCELS.map((m) => [m, { build: [], trace: [] }]));
  for (let r = 0; r < ROUNDS; r++) for (const m of r % 2 ? [...PT_ACCELS].reverse() : PT_ACCELS) { // interleaved
    const t0 = process.hrtime.bigint();
    const st = buildStatic(map, kindIndex, m);
    const t1 = process.hrtime.bigint();
    const boxes = unpack(st.prims, st.count), bvh = { nodes: st.nodes }, steps = { nodes: 0, prims: 0 };
    let hits = 0;
    const t2 = process.hrtime.bigint();
    const tr = walkOf(m) === "grid" ? gridTrace : trace;
    for (const [o, d] of rs) if (tr(bvh, boxes, o, d, 0, 400, steps)) hits++;
    const t3 = process.hrtime.bigint();
    const x = res[m];
    x.build.push(Number(t1 - t0) / 1e6); x.trace.push(Number(t3 - t2) / rs.length); // ns per ray
    Object.assign(x, { st, steps, hits });
  }
  for (const m of PT_ACCELS) {
    const x = res[m];
    rows.push({ map: name, accel: m, prims: x.st.count, buildMs: median(x.build), nodes: x.st.nodeCount, kb: x.st.bytes / 1024, depth: x.st.depth,
      nodeTests: x.steps.nodes / rs.length, primTests: x.steps.prims / rs.length, traceNs: median(x.trace), hits: x.hits });
  }
}
if (md) {
  console.log("| map | structure | prims | build ms | nodes | KB | depth | node tests / ray | prim tests / ray | steps / ray | JS trace ns / ray |");
  console.log("|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of rows) console.log(`| ${r.map} | ${r.accel} | ${r.prims} | ${r.buildMs.toFixed(1)} | ${r.nodes} | ${r.kb.toFixed(0)} | ${r.depth} | ${r.nodeTests.toFixed(1)} | ${r.primTests.toFixed(1)} | ${(r.nodeTests + r.primTests).toFixed(1)} | ${r.traceNs.toFixed(0)} |`);
} else console.table(rows.map((r) => ({ ...r, buildMs: +r.buildMs.toFixed(2), kb: +r.kb.toFixed(1), nodeTests: +r.nodeTests.toFixed(1), primTests: +r.primTests.toFixed(1), traceNs: +r.traceNs.toFixed(0) })));
