import test from "node:test";
import assert from "node:assert/strict";
import { createSegfault, segfaultParts, SEG_TIME, FRESH_S, CAR_SIZE } from "./segfault.js";
import { translate } from "../engine/math.js";

const body = [{ m: translate(0, 1.5, 0), color: [1, 0, 0], emit: 0 }, { m: translate(0.3, 0.5, 0), color: [0, 1, 0], emit: 0 }];

test("a burst death in state blasts once, where it fell, with the body's parts; an old one (a late joiner) or a corpse: none", () => {
  const sounds = [], lights = [];
  const sf = createSegfault({ sfx: { segfault: () => sounds.push(1) }, light: (l) => lights.push(l), bodyParts: () => body });
  sf.fromState([{ id: 3, p: [1, -60, 2], dk: 500, db: true, age: 0.05 }], 1000);
  sf.fromState([{ id: 3, p: [1, -60, 2], dk: 500, db: true, age: 0.07 }], 1020); // the next frame: the same death
  assert.equal(sf.count, 1);
  assert.deepEqual(sf.list[0].p, [1, -60, 2]);
  assert.equal(sounds.length, 1);
  assert.equal(lights.length, 1);
  sf.fromState([{ id: 4, p: [0, 0, 0], dk: 300, db: true, age: FRESH_S + 2 }], 1040); // dead before we came
  sf.fromState([{ id: 5, p: [0, 0, 0], dk: 300, db: false, age: 0.01 }], 1040); // shot: a corpse
  assert.equal(sf.count, 1);
  sf.fromState([{ id: 3, p: [9, -60, 2], dk: 900, db: true, age: 0.01 }], 5000); // the next life's fall
  assert.equal(sf.count, 2);
  sf.update(SEG_TIME + 0.01);
  assert.equal(sf.count, 0);
});

test("the car its driver drove goes up with them (a wreck's blast at the car); one driven long before doesn't", () => {
  const sf = createSegfault({ bodyParts: () => body });
  sf.noteCars([{ id: 1, d: 7, p: [5, -2, 5] }], 1000);
  sf.fromState([{ id: 7, p: [5, -3, 5], dk: 10, db: true, age: 0.02 }], 1100);
  assert.equal(sf.list[0].car, true);
  sf.noteCars([{ id: 2, d: 8, p: [0, 0, 0] }], 1000);
  sf.fromState([{ id: 8, p: [0, -9, 0], dk: 10, db: true, age: 0.02 }], 9000);
  assert.equal(sf.list[1].car, false);
  assert.ok(sf.solids().length > segfaultParts([0, 0, 0], 0, body).length);
});

test("a segfault event (a parkour fall, out of the world) blasts without a death", () => {
  const sf = createSegfault({ bodyParts: (r) => (r.id === 2 ? body : []) });
  sf.event({ t: "segfault", p: [0, -100, 0], id: 2 });
  sf.event({ t: "segfault", p: [0, -100, 0], car: 4 });
  sf.event({ t: "segfault" }); // no place: nothing
  assert.equal(sf.count, 2);
});

test("the debris flies out from the blast and shrinks away; cl_reduce_flash dims the core and the ring", () => {
  const at = (pt) => [pt.m[12], pt.m[13], pt.m[14]];
  const deb = (t) => segfaultParts([0, 0, 0], t, body).filter((p) => p.kind === "debris");
  assert.equal(deb(0).length, 2);
  assert.ok(Math.hypot(...at(deb(0.4)[1])) > Math.hypot(...at(deb(0)[1])) + 1, "flung out");
  assert.ok(deb(SEG_TIME * 0.99).every((p) => Math.abs(p.m[0]) + Math.abs(p.m[5]) + Math.abs(p.m[10]) < 0.2), "shrunk away");
  const core = (reduce) => segfaultParts([0, 0, 0], 0.1, [], reduce).find((p) => p.kind === "core");
  assert.ok(core(true).emit < core(false).emit && core(true).m[0] < core(false).m[0]);
  assert.deepEqual(segfaultParts([0, 0, 0], SEG_TIME + 0.1, body), []);
  assert.ok(segfaultParts([0, 0, 0], 0.05).some((p) => p.kind === "flash"), "a flash");
  assert.ok(!segfaultParts([0, 0, 0], 0.05, [], true).some((p) => p.kind === "flash"), "no flash with cl_reduce_flash");
  const ball = (size) => { const m = segfaultParts([0, 0, 0], 0.4, [], false, size).find((p) => p.kind === "core").m; return Math.hypot(m[0], m[1], m[2]); };
  assert.ok(ball(CAR_SIZE) > ball(1) * 1.5, "a car's fireball is bigger than a body's");
  assert.ok(ball(1) > 3, "a body's fireball's core reads from afar (m across; its lumps reach further)");
  for (const k of ["spark", "smoke", "ring", "lump"]) assert.ok(segfaultParts([0, 0, 0], 0.5).some((p) => p.kind === k), k);
});
