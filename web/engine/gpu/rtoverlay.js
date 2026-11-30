// The ray tracer's overlays' shadows (docs/raytrace.md "Overlays"): what the raster draws
// over the traced image (decals, casings, see-through solids) is lit by the same light grid,
// lamps and sun, and shadowed by the trace:
// - decals and casings lie on traced surfaces: the trace writes, beside its depth, the sun's
//   and the local lights' visibility at each hit (raytrace.js rtVisCode, 8 bits each; visCode
//   is its twin), and the overlay's fragment reads it at its pixel (gen/glsl shadow.js
//   rtOvBegin; a casing the brightest of its pixel and 4 taps CASING_TAP_M off, past its own
//   shadow on the floor). Whatever the variant drew (hard, rays, cone, hybrid's map; contact
//   and denoise: their visibility before the filter).
// - a see-through solid floats (a replay ghost, a car's smoke): the surface behind it is
//   somewhere else, so the renderer casts hard rays per solid from its centre (solidVis: the
//   sun, and each lamp in reach weighted by its unshadowed light there) through the map's
//   static boxes (the JS twin of the tracer's static structure, bvh.js trace), and hands the
//   result to its draw (uRtOvVis).
import { bvhBuild, trace } from "../bvh.js";
import { coneOf } from "../lights.js";

const LUM = [0.2126, 0.7152, 0.0722];
const q8 = (v) => Math.floor(Math.min(1, Math.max(0, v)) * 255 + 0.5);
// raytrace.js rtVisCode: sun and local visibility (0..1) as one exact f32
export const visCode = (sun, local) => q8(sun) * 256 + q8(local);
// gen/glsl shadow.js rtOvAt
export function visDecode(g) {
  const s = Math.floor(g / 256);
  return [s / 255, (g - s * 256) / 255];
}
// The local lights' visibility the trace records: the shadowed sum's luminance over the
// unshadowed's (1 where nothing lights it). u, s: rgb sums.
export function localVis(u, s) {
  const lu = u[0] * LUM[0] + u[1] * LUM[1] + u[2] * LUM[2];
  if (!(lu > 1e-6)) return 1;
  return Math.min(1, Math.max(0, (s[0] * LUM[0] + s[1] * LUM[1] + s[2] * LUM[2]) / lu));
}

// The static boxes the tracer holds (raytrace.js staticBoxes: [box, lid] pairs) in a SAH BVH
// for the CPU's rays: {bvh, boxes (in its order), lid (per box)}; lid boxes are skipped by
// solidVis when the eye is above the map's cut, as the tracer does.
export function shadowScene(pairs) {
  const bounds = new Float32Array(Math.max(1, pairs.length) * 6);
  pairs.forEach(([b], i) => bounds.set([...b.min, ...b.max], i * 6));
  const bvh = bvhBuild(bounds, pairs.length, "sah");
  const order = Array.from(bvh.order); // (an Int32Array: its map() would give numbers)
  const both = { bvh, boxes: order.map((i) => pairs[i][0]), lid: order.some((i) => pairs[i][1]) };
  // above the cut: the same without the lid (built when first asked)
  let open = both.lid ? null : both;
  both.open = () => (open ||= shadowScene(pairs.filter(([, l]) => !l)));
  return both;
}

// Lit along o + t*d for t in (tmin, tmax)?
function clear(sc, o, d, tmax) {
  return !trace(sc.bvh, sc.boxes, o, d, 1e-3, tmax);
}

// A see-through solid's [sun, local] visibility at p (its centre): a hard ray to the sun
// (sun: the unit direction towards it), and one to each lamp in reach that the tracer traces
// (traced(i)), averaged by the lamp's unshadowed light at p (as the trace's localVis; no N.L:
// a solid faces every way). lights: lg.lights() (pos, range, color, intensity, spot cone).
// above: the eye is above the map's cut (its lid is open).
export function solidVis(scene, p, sun, lights, traced, above = false) {
  const sc = above ? scene.open() : scene;
  const sunV = clear(sc, p, sun, 1e4) ? 1 : 0;
  let u = 0, s = 0;
  lights.forEach((l, i) => {
    const L = [l.pos[0] - p[0], l.pos[1] - p[1], l.pos[2] - p[2]];
    const d2 = L[0] * L[0] + L[1] * L[1] + L[2] * L[2], r2 = l.range * l.range;
    if (d2 >= r2) return;
    const d = Math.sqrt(d2), w = 1 - d2 / r2;
    let att = (w * w) / (1 + d2);
    if (l.kind === "spot") {
      const c = coneOf(l), cos = -(L[0] * c.dir[0] + L[1] * c.dir[1] + L[2] * c.dir[2]) / Math.max(d, 1e-4);
      att *= smoothstep(c.cosOuter, c.cosInner, cos);
    }
    const k = l.intensity ?? 1, col = l.color || [1, 1, 1];
    const wl = att * k * (col[0] * LUM[0] + col[1] * LUM[1] + col[2] * LUM[2]);
    if (!(wl > 0)) return;
    u += wl;
    if (!traced(i) || d < 0.06 || clear(sc, p, L.map((x) => x / d), d - 0.05)) s += wl;
  });
  return [sunV, u > 1e-6 ? s / u : 1];
}
function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
