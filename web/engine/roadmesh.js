// Road meshes (docs/stunt-racing.md P3): the faces of a map's road hulls
// (internal/road Compile, run here as web/gen/road.gen.js: the same hulls the
// server and the prediction collide with) as triangles in boxMesh's layout
// (position, normal, face uv + size, material kind, origin), so the map's
// programs, its shadows and its chunks draw them as any other face.
//
// A face's uv is in its road's own frame, not the hull's: each hull vertex
// carries (distance along the road, across it, over the deck) in hull.t; a
// face keeps the two of the three that vary over it (the deck's top: along
// and across; a side: along and up; an end: across and up), measured from
// the least value over every hull of the same road and part, and the size is
// that part's whole extent. A material's edges and trims then fall on the
// road's edges, not on every hull's (a hull is a metre or so of road).
import { Compile } from "../gen/road.gen.js";

const cache = new WeakMap();
const SMOOTH = Math.cos(30 * Math.PI / 180);

// roadHulls: the map's road hulls (compiled once per map object; [] none).
export function roadHulls(map) {
  if (!map?.roads?.length) return [];
  let hs = cache.get(map);
  if (!hs) { hs = Compile(map.roads); cache.set(map, hs); }
  return hs;
}

// roadMesh: hulls as a mesh (boxMesh's arrays); kindOf(hull) its material index.
export function roadMesh(hulls, kindOf) {
  // Each road part's extent in its road frame.
  const ext = new Map();
  for (const h of hulls) {
    const key = h.road * 16 + h.part;
    let e = ext.get(key);
    if (!e) ext.set(key, (e = { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] }));
    for (const t of h.t) for (let a = 0; a < 3; a++) { e.lo[a] = Math.min(e.lo[a], t[a]); e.hi[a] = Math.max(e.hi[a], t[a]); }
  }
  // Smooth normals: at a corner, the mean of the normals of the faces of the same road
  // part that meet there within SMOOTH of each other (a curved deck shades round, its
  // edges stay sharp).
  const key = (h, v) => `${h.road}:${h.part}:${Math.round(h.v[v][0] * 1e3)},${Math.round(h.v[v][1] * 1e3)},${Math.round(h.v[v][2] * 1e3)}`;
  const at = new Map();
  for (const h of hulls) h.f.forEach((f, fi) => { for (const v of f) { const k = key(h, v); (at.get(k) ?? at.set(k, []).get(k)).push(h.p[fi]); } });
  const smooth = (h, v, pl) => {
    const n = [0, 0, 0];
    for (const q of at.get(key(h, v))) if (q[0] * pl[0] + q[1] * pl[1] + q[2] * pl[2] >= SMOOTH) { n[0] += q[0]; n[1] += q[1]; n[2] += q[2]; }
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  const pos = [], nrm = [], face = [], kind = [], idx = [], org = [];
  for (const h of hulls) {
    const k = kindOf(h), e = ext.get(h.road * 16 + h.part);
    h.f.forEach((f, fi) => {
      const pl = h.p[fi];
      // The road-frame axis that varies least over the face is dropped.
      let drop = 0, least = Infinity;
      for (let a = 0; a < 3; a++) {
        let lo = Infinity, hi = -Infinity;
        for (const v of f) { lo = Math.min(lo, h.t[v][a]); hi = Math.max(hi, h.t[v][a]); }
        if (hi - lo < least) { least = hi - lo; drop = a; }
      }
      const [ua, va] = [0, 1, 2].filter((a) => a !== drop);
      const su = e.hi[ua] - e.lo[ua], sv = e.hi[va] - e.lo[va];
      const base = pos.length / 3;
      for (const v of f) {
        pos.push(h.v[v][0], h.v[v][1], h.v[v][2]);
        nrm.push(...smooth(h, v, pl));
        face.push(h.t[v][ua] - e.lo[ua], h.t[v][va] - e.lo[va], su, sv);
        kind.push(k);
        org.push(0, 0, 0);
      }
      for (let i = 1; i + 1 < f.length; i++) idx.push(base, base + i, base + i + 1);
    });
  }
  return {
    pos: new Float32Array(pos), nrm: new Float32Array(nrm), face: new Float32Array(face),
    kind: new Float32Array(kind), idx: new Uint32Array(idx), org: new Float32Array(org),
  };
}

// joinMesh: two meshes (boxMesh's arrays) as one, b's indices after a's.
export function joinMesh(a, b) {
  if (!b.idx.length) return a;
  const cat = (x, y) => { const o = new x.constructor(x.length + y.length); o.set(x); o.set(y, x.length); return o; };
  const n = a.pos.length / 3, idx = new Uint32Array(a.idx.length + b.idx.length);
  idx.set(a.idx);
  for (let i = 0; i < b.idx.length; i++) idx[a.idx.length + i] = b.idx[i] + n;
  return { pos: cat(a.pos, b.pos), nrm: cat(a.nrm, b.nrm), face: cat(a.face, b.face), kind: cat(a.kind, b.kind), idx, org: cat(a.org, b.org) };
}
