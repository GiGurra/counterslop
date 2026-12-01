// tk_3102fae6: the effects placed on a car are in the car's frame (its q): an
// upside-down car's shield rings, pad light, pad sparks and fire light are on
// its roof side (below it), not up the world's y (into the deck it drives on).
import test from "node:test";
import assert from "node:assert/strict";
import { shieldParts } from "./pickups.js";
import { padLight, padHitLight, sparkParts } from "./padfx.js";
import { damageLight } from "../assets/models/car.js";
import { QuatYPR } from "../engine/sim.gen.js";
import { chain, translate, scale } from "../engine/math.js";

const inverted = QuatYPR(0.4, 0, Math.PI), pos = [10, 20, 30];
const below = (p) => p[1] < pos[1];

test("an upside-down car's shield rings are on its roof side (below it)", () => {
  const parts = shieldParts(pos, 2.5, 0.3, inverted);
  assert.ok(parts.length > 0);
  for (const pt of parts) assert.ok(below([pt.m[12], pt.m[13], pt.m[14]]), `a ring dash at y ${pt.m[13]}`);
});

test("an upside-down car's pad light, pad hit light and fire light hang below it", () => {
  assert.ok(below(padLight({ id: 1, pos, pad: 1, t: 0, q: inverted }).pos));
  assert.ok(below(padHitLight({ id: 1, pos, age: 0.05, q: inverted }).pos));
  const spec = { size: [1.8, 1.2, 4] };
  assert.ok(below(damageLight({ spec, pos, yaw: 0.4, hp: 0, maxHP: 100, id: 1, q: inverted }, 0).pos));
});

test("an upside-down car's pad sparks leave its roof side (below it) first", () => {
  const parts = sparkParts({ id: 3, pos, yaw: 0.4, age: 0.05, q: inverted }, chain, translate, scale);
  assert.ok(parts.length > 0);
  for (const pt of parts) assert.ok(below([pt.m[12], pt.m[13], pt.m[14]]), `a spark at y ${pt.m[13]}`);
});

test("a level car's effects in its frame are where they were (q of its yaw alone)", () => {
  const q = QuatYPR(0.7, 0, 0), near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-9);
  const pos2 = (pt) => [pt.m[12], pt.m[13], pt.m[14]];
  const a = sparkParts({ id: 3, pos, yaw: 0.7, age: 0.1 }, chain, translate, scale), b = sparkParts({ id: 3, pos, yaw: 0.7, age: 0.1, q }, chain, translate, scale);
  a.forEach((p, i) => assert.ok(near(pos2(p), pos2(b[i])), `spark ${i}`));
  const sa = shieldParts(pos, 2.5, 0.3), sb = shieldParts(pos, 2.5, 0.3, q);
  assert.equal(sa.length, sb.length);
  const spec = { size: [1.8, 1.2, 4] };
  assert.ok(near(damageLight({ spec, pos, yaw: 0.7, hp: 0, maxHP: 100 }, 0).pos, damageLight({ spec, pos, yaw: 0.7, hp: 0, maxHP: 100, q }, 0).pos));
  assert.ok(near(padLight({ id: 1, pos, pad: 1, t: 0 }).pos, padLight({ id: 1, pos, pad: 1, t: 0, q }).pos));
});
