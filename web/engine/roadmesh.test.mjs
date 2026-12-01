import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { roadHulls, roadMesh, joinMesh } from "./roadmesh.js";
import { boxMesh } from "./boxmesh.js";

const stunt = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/lab_stunt.json", import.meta.url)));

test("roadHulls: compiled once per map, none without roads", () => {
  const hs = roadHulls(stunt);
  assert.ok(hs.length > 1000);
  assert.equal(roadHulls(stunt), hs);
  assert.deepEqual(roadHulls({ boxes: [] }), []);
});

test("roadMesh: every hull face as a fan, unit normals on the face's side, uv within its part's extent", () => {
  const hs = roadHulls(stunt).slice(0, 400), m = roadMesh(hs, (h) => (h.part === 0 ? 7 : 3));
  let faces = 0, tris = 0;
  for (const h of hs) for (const f of h.f) { faces++; tris += f.length - 2; }
  assert.equal(m.idx.length, tris * 3);
  assert.ok(faces > 0);
  const n = m.pos.length / 3;
  for (let i = 0; i < n; i++) {
    const l = Math.hypot(m.nrm[i * 3], m.nrm[i * 3 + 1], m.nrm[i * 3 + 2]);
    assert.ok(Math.abs(l - 1) < 1e-5, `normal ${i}: ${l}`);
    const [u, v, su, sv] = m.face.slice(i * 4, i * 4 + 4);
    assert.ok(u >= -1e-4 && v >= -1e-4 && u <= su + 1e-4 && v <= sv + 1e-4, `uv ${i}: ${u},${v} of ${su},${sv}`);
    assert.ok(m.kind[i] === 7 || m.kind[i] === 3);
  }
  // A flat deck's top (the first road's run-up) faces up, smoothed or not.
  let up = 0;
  for (let i = 0; i < n; i++) if (m.nrm[i * 3 + 1] > 0.999) up++;
  assert.ok(up > n / 8);
});

test("joinMesh: b's indices after a's vertices", () => {
  const a = boxMesh([{ min: [0, 0, 0], max: [1, 1, 1], kind: "x" }], () => 0, -Infinity), b = roadMesh(roadHulls(stunt).slice(0, 2), () => 1);
  const j = joinMesh(a, b), na = a.pos.length / 3;
  assert.equal(j.pos.length, a.pos.length + b.pos.length);
  assert.equal(j.idx.length, a.idx.length + b.idx.length);
  assert.equal(j.idx[a.idx.length], b.idx[0] + na);
  assert.equal(joinMesh(a, roadMesh([], () => 0)), a);
});
