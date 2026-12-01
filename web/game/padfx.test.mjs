import test from "node:test";
import assert from "node:assert/strict";
import { padGlow, glowParts, padLight, padHitLight, sparkParts, padScreen, PAD_HIT_TIME, PAD_SPARKS, PAD_LIME } from "./padfx.js";

const chain = (...m) => m.flat(), translate = (x, y, z) => [x, y, z], scale = (x, y, z) => [x, y, z];

test("padGlow: off without a push, pulsing within 0.6..1 of the pad level with one", () => {
  assert.equal(padGlow(0, 1), 0);
  for (let t = 0; t < 2; t += 0.05) { const g = padGlow(1, t); assert.ok(g >= 0.6 && g <= 1, `${t}: ${g}`); }
});

test("glowParts: unlit parts tint towards lime and glow; flames stay as they are; no glow: the same parts", () => {
  const parts = [{ m: 1, color: [0, 0, 0], emit: 0 }, { m: 2, color: [1, 0.5, 0], emit: 1 }];
  assert.equal(glowParts(parts, 0), parts);
  const g = glowParts(parts, 1);
  assert.ok(g[0].emit > 0.5 && g[0].color[1] > 0.4 && g[0].color[1] > g[0].color[2]);
  assert.equal(g[1], parts[1]);
});

test("padLight: the car's own lime light while pushed (keyed per car), none after; dimmer with cl_reduce_flash", () => {
  assert.equal(padLight({ id: 3, pos: [0, 0, 0], pad: 0, t: 0 }), null);
  const l = padLight({ id: 3, pos: [1, 2, 3], pad: 1, t: 0 });
  assert.equal(l.key, "carpad:3");
  assert.deepEqual(l.pos, [1, 3, 3]);
  assert.deepEqual(l.color, PAD_LIME);
  assert.ok(padLight({ id: 3, pos: [1, 2, 3], pad: 1, t: 0, reduce: true }).intensity < l.intensity);
});

test("padHitLight: the hit's flash lights the pad up, bright first and out by PAD_HIT_TIME", () => {
  const a = padHitLight({ id: 1, pos: [0, 0, 0], age: 0 }), b = padHitLight({ id: 1, pos: [0, 0, 0], age: 0.3 });
  assert.ok(a.intensity > 2 * b.intensity && b.intensity > 0);
  assert.equal(padHitLight({ id: 1, pos: [0, 0, 0], age: PAD_HIT_TIME }), null);
  assert.equal(padHitLight({ id: 1, pos: [0, 0, 0], age: Infinity }), null);
});

test("sparkParts: a burst thrown out and up from the hit, the same for a car everywhere, gone after PAD_HIT_TIME", () => {
  const s = sparkParts({ id: 2, pos: [10, 0, 10], age: 0.2 }, chain, translate, scale);
  assert.equal(s.length, PAD_SPARKS);
  assert.deepEqual(s, sparkParts({ id: 2, pos: [10, 0, 10], age: 0.2 }, chain, translate, scale));
  const d = s.map((p) => Math.hypot(p.m[0] - 10, p.m[2] - 10));
  assert.ok(d.every((x) => x > 0.9), "out from the hit");
  assert.ok(s.every((p) => p.m[1] > 0.2 && p.emit === 1), "up and bright");
  assert.deepEqual(sparkParts({ id: 2, pos: [10, 0, 10], age: PAD_HIT_TIME }, chain, translate, scale), []);
});

test("padScreen: the edge glow with the FOV kick, a flash at the hit; cl_reduce_flash: no flash, faint", () => {
  assert.equal(padScreen(0, Infinity), 0);
  assert.ok(Math.abs(padScreen(1, Infinity) - 0.6) < 1e-9);
  assert.equal(padScreen(0.2, 0), 1);
  assert.ok(padScreen(0.2, 0, true) < 0.1);
  assert.ok(padScreen(1, Infinity, true) < 0.3);
});
