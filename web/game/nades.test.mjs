import { test } from "node:test";
import assert from "node:assert/strict";
import { fireParts } from "./nades.js";

// Fire pools (#11): every flame point gets a scorch tile and three lit tongues,
// the same on every client (seeded by pool id and point), flickering with time
// and shrinking to bare scorch as the pool dies (k).
test("fire pool parts: per flame, seeded, flickering, dying down", () => {
  const pts = [[0, 0, 0], [0.7, 0, 0], [0, 0, 0.7]];
  const a = fireParts(pts, 3, 1.5), b = fireParts(pts, 3, 1.5);
  assert.equal(a.length, pts.length * 4);
  assert.deepEqual(a.map((p) => [...p.m]), b.map((p) => [...p.m]), "the same on every client");
  assert.ok(a.filter((p) => p.emit === 1).length === pts.length * 3, "lit tongues");
  const later = fireParts(pts, 3, 1.62);
  assert.notDeepEqual(a.map((p) => [...p.m]), later.map((p) => [...p.m]), "it flickers");
  assert.equal(fireParts(pts, 3, 1.5, 0).length, pts.length, "out: only the scorch is left");
  assert.deepEqual(fireParts(null, 3, 1), []);
});

test("fire pool lights: over the flames, flickering on the server clock, growing and dying with the pool; HE and flash blasts flash", async () => {
  const { createNades, NADE_LIGHT, fireBurn } = await import("./nades.js");
  const lit = [];
  const n = createNades({ sfx: {}, spatial: () => undefined, light: (f) => lit.push(f), myId: () => 3 });
  const fl = [];
  for (let i = 0; i < 12; i++) fl.push([Math.cos(i) * 3, 0, Math.sin(i) * 3]);
  const pool = (left) => ({ id: 9, w: "hotreload", k: "fire", st: "fire", p: [0, 0, 0], v: [0, 0, 0], left, fl });
  n.ingest([pool(5)], 1000, 40);
  const L = n.lights(1000);
  assert.ok(L.length >= 2 && L.length <= 3);
  assert.ok(L.every((l, j) => l.key === `fire:9:${j}` && l.shadow && l.pos[1] === 0.6 && l.intensity > 0));
  const k = L[0].intensity / fireBurn(9, 0, 40) / NADE_LIGHT.fire.intensity; // the light's share x the pool's growth (full here)
  assert.ok(k >= 0.5 - 1e-9 && k <= 1 + 1e-9, String(k));
  assert.deepEqual(n.lights(1000), L, "the same at the same time");
  n.ingest([pool(5)], 1000, 40.3);
  assert.notDeepEqual(n.lights(1000).map((l) => l.intensity), L.map((l) => l.intensity), "it flickers");
  n.ingest([pool(0.3)], 1000, 41);
  const dying = n.lights(1000);
  n.ingest([pool(5)], 1000, 41);
  const full = n.lights(1000);
  assert.ok(dying[0].intensity < full[0].intensity * 0.3, "dying down");
  n.ingest([{ ...pool(5), st: "fly" }], 1000, 41);
  assert.equal(n.lights(1000).length, 0, "in flight: no fire");
  n.event({ ev: "he", p: [1, 0, 1], by: 3 }, 0);
  n.event({ ev: "flash", p: [1, 0, 1], by: 4 }, 0);
  n.event({ ev: "smoke", p: [1, 0, 1] }, 0);
  assert.deepEqual(lit.map((f) => [f.intensity, f.own]), [[NADE_LIGHT.he.intensity, true], [NADE_LIGHT.flash.intensity, false]]);
  assert.deepEqual(lit[0].pos, [1, 0.8, 1]);
});
