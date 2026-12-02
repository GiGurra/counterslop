// Box meshes: the faces of axis-aligned boxes as vertex arrays (position,
// normal, face uv + size, material kind) and triangle indices, for gl.js.
// A wedge (b.ramp > 0, content.Box.Ramp: the box's lower half under a slope
// rising towards +x, -x, +z or -z) is the same box with its top corners on
// the low side pulled down: the top face becomes the slope, the sides
// triangles (a quad with two corners together), the low end face goes.
import { SlopeNormal } from "./sim.gen.js";

// undersideHidden(boxes): a predicate b -> true when b's underside rests on the
// tops of other boxes at exactly its height covering all of its footprint (a
// crate on the floor, a wall on its slab): nobody can see it, so it isn't built.
// Every other underside is: a platform over open space (a void the hook swings
// you under), a ledge, a basement's ceiling, the ground slab itself (from above
// the top hides it). A wedge's top is a slope: it covers nothing. The same rule
// as internal/content/mapcheck/undersides.go (testdata/undersides_cases.json).
export const TOP_KEY = 1e4; // tops within 0.1 mm are one height
export function undersideHidden(boxes) {
  const key = (y) => Math.round(y * TOP_KEY), tops = new Map();
  for (const b of boxes) {
    if (b.ramp > 0) continue; // a wedge: a slope for a top
    const k = key(b.max[1]);
    if (!tops.has(k)) tops.set(k, []);
    tops.get(k).push(b);
  }
  return (b) => {
    const list = tops.get(key(b.min[1]));
    if (!list) return false;
    const [x0, , z0] = b.min, [x1, , z1] = b.max;
    const on = list.filter((o) => o !== b && o.max[0] > x0 && o.min[0] < x1 && o.max[2] > z0 && o.min[2] < z1);
    return on.length > 0 && covers(on, x0, z0, x1, z1);
  };
}

// covers: the union of the boxes' xz footprints holds the rectangle (x0, z0)-(x1, z1):
// every cell of the grid their edges cut it into is inside one of them.
function covers(on, x0, z0, x1, z1) {
  const cut = (lo, hi, a) => [...new Set([lo, hi, ...on.flatMap((o) => [o.min[a], o.max[a]]).filter((v) => v > lo && v < hi)])].sort((p, q) => p - q);
  const xs = cut(x0, x1, 0), zs = cut(z0, z1, 2);
  for (let i = 0; i + 1 < xs.length; i++) {
    for (let j = 0; j + 1 < zs.length; j++) {
      const x = (xs[i] + xs[i + 1]) / 2, z = (zs[j] + zs[j + 1]) / 2;
      if (!on.some((o) => o.min[0] < x && x < o.max[0] && o.min[2] < z && z < o.max[2])) return false;
    }
  }
  return true;
}

const FACES = [
  { n: [1, 0, 0], ax: 0, hi: 1, u: 2, v: 1 }, { n: [-1, 0, 0], ax: 0, hi: 0, u: 2, v: 1 },
  { n: [0, 1, 0], ax: 1, hi: 1, u: 0, v: 2 }, { n: [0, -1, 0], ax: 1, hi: 0, u: 0, v: 2 },
  { n: [0, 0, 1], ax: 2, hi: 1, u: 0, v: 1 }, { n: [0, 0, -1], ax: 2, hi: 0, u: 0, v: 1 },
];

// hidden(b): b's underside isn't built (undersideHidden of the map: it rests on
// other boxes' tops); none: every face is.
// A box with an org ([x, y, z]: movers.js drawnMoverParts) gets it on each
// vertex (out.org; zero for the others): the origin its materials' world
// patterns are drawn from (gl.js aOrg).
export function boxMesh(boxes, kindOf, hidden = () => false) {
  const pos = [], nrm = [], face = [], kind = [], idx = [], org = [];
  for (const b of boxes) {
    const k = kindOf(b), w = wedge(b);
    for (const f of FACES) {
      if (f.n[1] < 0 && hidden(b)) continue; // it rests on other boxes: nobody sees under it
      if (w && f.ax === w.ax && f.hi === (w.sg < 0 ? 1 : 0)) continue; // a wedge's low end: no face
      const base = pos.length / 3;
      const slope = w && f.n[1] > 0;
      // The slope's uv runs along it (its length, not its footprint).
      const stretch = (a) => (slope && a === w.ax ? w.len / w.l : 1);
      const su = (b.max[f.u] - b.min[f.u]) * stretch(f.u), sv = (b.max[f.v] - b.min[f.v]) * stretch(f.v);
      for (const [i, j] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const p = [0, 0, 0];
        p[f.ax] = f.hi ? b.max[f.ax] : b.min[f.ax];
        p[f.u] = i ? b.max[f.u] : b.min[f.u];
        p[f.v] = j ? b.max[f.v] : b.min[f.v];
        if (w && p[1] === b.max[1]) p[1] = b.min[1] + w.h * (w.sg > 0 ? p[w.ax] - b.min[w.ax] : b.max[w.ax] - p[w.ax]) / w.l;
        pos.push(...p);
        nrm.push(...(slope ? w.n : f.n));
        face.push((p[f.u] - b.min[f.u]) * stretch(f.u), (p[f.v] - b.min[f.v]) * stretch(f.v), su, sv);
        kind.push(k);
        if (b.org) org.push(b.org[0], b.org[1], b.org[2]);
        else org.push(0, 0, 0);
      }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  return {
    pos: new Float32Array(pos), nrm: new Float32Array(nrm), face: new Float32Array(face),
    kind: new Float32Array(kind), idx: new Uint32Array(idx), org: new Float32Array(org),
  };
}

// A wedge's slope: the axis it rises along, which way, rise, run, slope
// length and outward unit normal (internal/sim's SlopeNormal; null for a
// plain box).
export function wedge(b) {
  if (!(b.ramp > 0)) return null;
  const ax = b.ramp <= 2 ? 0 : 2, sg = b.ramp % 2 ? 1 : -1;
  const h = b.max[1] - b.min[1], l = b.max[ax] - b.min[ax];
  return { ax, sg, h, l, len: Math.hypot(h, l), n: SlopeNormal(b) };
}

// splitCut: a map's boxes below its cut (content.Map.Cut) and its lid, the
// boxes wholly above it, which a view from over the map leaves out. No cut:
// everything is below.
export function splitCut(boxes, cut) {
  if (cut == null) return { below: boxes, lid: [] };
  return { below: boxes.filter((b) => b.min[1] < cut), lid: boxes.filter((b) => b.min[1] >= cut) };
}
