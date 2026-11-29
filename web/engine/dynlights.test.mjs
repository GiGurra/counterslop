import { test } from "node:test";
import assert from "node:assert/strict";
import { envelope, createLightPool, createLightFlood, lightMask, MASK, ATTACK, CURVES, MAX_DYN_LIGHTS } from "./dynlights.js";
import { buildGrid, cellOf } from "./lights.js";

const box = (x0, y0, z0, x1, y1, z1) => ({ min: [x0, y0, z0], max: [x1, y1, z1], kind: "concrete" });

test("envelope: bright from the first instant, peak at the attack, smooth decay to exactly zero", () => {
  const life = 0.06;
  assert.equal(envelope(0, life), 0.5);
  assert.ok(Math.abs(envelope(ATTACK, life) - 1) < 1e-9, "full at the end of the attack");
  for (let t = 0; t < ATTACK; t += 0.001) assert.ok(envelope(t + 0.001, life) >= envelope(t, life), "rises during the attack");
  let prev = 1;
  for (let t = ATTACK; t <= life; t += 0.0005) {
    const v = envelope(t, life);
    assert.ok(v <= prev + 1e-12, `decays monotonically (t ${t})`);
    assert.ok(prev - v < 0.06, `no jump at t ${t}: ${prev} -> ${v}`);
    prev = v;
  }
  assert.equal(envelope(life, life), 0);
  assert.equal(envelope(1, life), 0);
  assert.equal(envelope(-0.01, life), 0);
  assert.ok(envelope(life - 0.001, life) < 1e-3, "no hard cut: almost nothing left just before the end");
  // Exponential-ish: half-way through the decay well under half.
  assert.ok(envelope(ATTACK + (life - ATTACK) / 2, life) < 0.25);
});

test("pool: free slots first, then the weakest lit flash is evicted (ties: the oldest)", () => {
  const p = createLightPool(3);
  const f = (intensity, life = 0.1) => ({ pos: [0, 0, 0], color: [1, 1, 1], intensity, range: 6, life });
  assert.equal(p.add(f(10), 0), 0);
  assert.equal(p.add(f(5), 0), 1);
  assert.equal(p.add(f(8), 0), 2);
  assert.equal(p.add(f(9), 0.001), 1, "full: replaces the weakest (5)");
  assert.equal(p.slots[1].intensity, 9);
  assert.equal(p.add(f(1), 0.002), -1, "weaker than everything lit: dropped");
  // Equal strength at the same age: the oldest goes.
  const q = createLightPool(2);
  q.add(f(4), 0); q.add(f(4), 0);
  assert.equal(q.add(f(4), 0), 0);
  // Expired slots are free again, and live() drops them.
  assert.equal(p.add(f(1), 0.5), 0, "slot 0 expired: taken");
  assert.deepEqual(p.live(0.5).map((e) => e.slot), [0]);
  assert.equal(p.slots[1], null);
  assert.ok(Math.abs(p.live(0.5)[0].strength - 0.5) < 1e-9, "strength = intensity x envelope");
});

test("pool: with an eye, a far flash matters less than a near one", () => {
  const p = createLightPool(1);
  const eye = [0, 0, 0];
  p.add({ pos: [1, 0, 0], intensity: 10, range: 6, life: 0.1 }, 0, eye);
  assert.equal(p.add({ pos: [40, 0, 0], intensity: 10, range: 6, life: 0.1 }, 0.001, eye), -1);
  assert.equal(p.add({ pos: [0.5, 0, 0], intensity: 10, range: 6, life: 0.1 }, 0.001, eye), 0);
});

// Two rooms split by a thin wall at x 10..10.1; a door at z 4..5 when door is set.
function rooms(door) {
  const b = [box(-1, -1, -1, 21, 0, 11), box(-1, 4, -1, 21, 4.3, 11)];
  b.push(box(-1, 0, -1, 0, 4, 11), box(20, 0, -1, 21, 4, 11), box(0, 0, -1, 20, 4, 0), box(0, 0, 10, 20, 4, 11));
  if (door) b.push(box(10, 0, 0, 10.1, 4, 4), box(10, 0, 5, 10.1, 4, 10), box(10, 2.5, 4, 10.1, 4, 5));
  else b.push(box(10, 0, 0, 10.1, 4, 10));
  return b;
}
const lit = (g, m, p) => {
  const c = cellOf(g, p).map((k, a) => k - m.off[a]);
  return m.data[c[0] + MASK * (c[2] + MASK * c[1])] === 255;
};

test("flood mask: a flash lights its room, not the next one through the wall; through a door it spills", () => {
  for (const door of [false, true]) {
    const g = buildGrid(rooms(door));
    const fl = createLightFlood(g);
    const pos = [8, 1.5, 4.5], m = lightMask(g, pos, fl.cells(pos, 8));
    assert.ok(lit(g, m, [6, 1, 5]), "own room");
    assert.ok(lit(g, m, [9.9, 1, 7]), "up to the wall");
    assert.ok(!lit(g, m, [19, 1, 1]), "beyond the range");
    assert.equal(lit(g, m, [10.6, 1, 4.5]), door, `just behind the wall (door ${door})`);
  }
});

test("flood: cached per start cell; a shot from the same cell floods nothing", () => {
  const g = buildGrid(rooms(false));
  const fl = createLightFlood(g);
  const a = fl.cells([5.1, 1.6, 5.1], 7);
  const b = fl.cells([5.2, 1.7, 5.2], 7);
  assert.equal(a, b);
  assert.deepEqual(fl.stats().floods, 1);
  assert.equal(fl.stats().hits, 1);
  fl.cells([3, 1.6, 5], 7);
  assert.equal(fl.stats().floods, 2);
});

test("pool: a light's curve sets its strength (a name or a function); steady lights stay until their life ends", () => {
  const p = createLightPool(2);
  p.add({ pos: [0, 0, 0], intensity: 4, range: 6, life: 10, curve: "steady" }, 0);
  p.add({ pos: [0, 0, 0], intensity: 2, range: 6, life: 1, curve: (t, life) => 1 - t / life }, 0);
  const at = (t) => p.live(t).map((e) => +e.strength.toFixed(3));
  assert.deepEqual(at(0.5), [4, 1]);
  assert.deepEqual(at(5), [4]);
  assert.deepEqual(at(10), []);
  assert.equal(CURVES.steady(3, 2), 0);
});

test("shadows: the budget goes to the most important new lights, own shots first; the rest keep only their mask", async () => {
  const { planShadows, dynImportance } = await import("./dynlights.js");
  const p = createLightPool(8), eye = [0, 1.6, 0];
  const L = (x, intensity, extra = {}) => ({ pos: [x, 1.6, 0], color: [1, 1, 1], intensity, range: 8, life: 0.06, shadow: true, ...extra });
  p.add(L(20, 10), 0);              // far
  p.add(L(2, 10), 0);               // near
  p.add(L(30, 10, { own: true }), 0); // our own, far: still first
  p.add(L(1, 10, { shadow: false }), 0);
  let jobs = planShadows(p.live(0), 2, eye);
  const sh = () => p.slots.filter(Boolean).map((s) => s.sh);
  assert.deepEqual(sh(), [-1, 1, 0, -1]);
  assert.equal(jobs.length, 2, "the two new shadows render now");
  assert.ok(dynImportance(L(2, 10), eye) > dynImportance(L(20, 10), eye));
  // Next frame: nothing new to render (flashes render once), the decisions stand.
  assert.equal(planShadows(p.live(0.01), 2, eye).length, 0);
  assert.deepEqual(sh(), [-1, 1, 0, -1]);
  // The lights end: their slots free for the next ones.
  p.add(L(3, 10), 0.1);
  jobs = planShadows(p.live(0.1), 2, eye);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].light.sh, 0);
  // Off screen counts a quarter.
  assert.equal(dynImportance(L(2, 10), eye, () => false), dynImportance(L(2, 10), eye) / 4);
});

test("shadows: a long-lived light re-renders every frame; a lowered budget drops slots beyond it", async () => {
  const { planShadows } = await import("./dynlights.js");
  const p = createLightPool(4), eye = [0, 0, 0];
  p.add({ pos: [1, 0, 0], intensity: 5, range: 6, life: 5, curve: "steady", shadow: true }, 0);
  p.add({ pos: [2, 0, 0], intensity: 5, range: 6, life: 5, curve: "steady", shadow: true }, 0);
  assert.equal(planShadows(p.live(0), 2, eye).length, 2);
  assert.equal(planShadows(p.live(1), 2, eye).length, 2, "steady lights: every frame");
  const jobs = planShadows(p.live(2), 1, eye);
  assert.equal(jobs.length, 1);
  assert.deepEqual(p.slots.filter(Boolean).map((s) => s.sh).sort(), [-1, 0]);
});

test("mask cache: hits are free, misses flood within a per-frame budget (own shots always), never a neighbour's mask", async () => {
  const { createMaskCache } = await import("./dynlights.js");
  const g = buildGrid(rooms(false));
  const mc = createMaskCache(g, { size: 2, floodsPerFrame: 1 });
  const a = mc.get([5.1, 1.6, 5.1], 7);
  assert.ok(a && a.data.length === MASK ** 3);
  assert.equal(mc.get([5.2, 1.7, 5.2], 7), a, "same cell: the cached mask");
  assert.equal(mc.get([3, 1.6, 5], 7), null, "a new cell over budget: skipped");
  assert.ok(mc.get([3, 1.6, 5], 7, true), "own shots flood anyway");
  mc.frame();
  assert.ok(mc.get([7, 1.6, 5], 7), "next frame: budget again");
  mc.frame();
  assert.ok(mc.get([12, 1.6, 5], 7), "cache size 2: the oldest goes");
  assert.equal(mc.stats().skipped, 1);
  assert.equal(mc.stats().built, 4);
  assert.equal(mc.stats().hits, 1);
  // The mask is the light's own: the next room through the wall stays dark.
  const m = mc.get([12, 1.6, 5], 7);
  assert.ok(lit(g, m, [13, 1, 5]) && !lit(g, m, [9, 1, 5]));
});

test("shadow-only (no flood): a full pool's lights all get a slot; past the budget the least important get none (not drawn)", async () => {
  const { planShadows } = await import("./dynlights.js");
  const eye = [0, 1.6, 0];
  const L = (x, extra = {}) => ({ pos: [x, 1.6, 0], color: [1, 1, 1], intensity: 10, range: 7.5, life: 0.06, shadow: true, ...extra });
  // The pool is MAX_DYN_LIGHTS and so is the shadow-only budget: every lit light has a shadow.
  const p = createLightPool(MAX_DYN_LIGHTS);
  for (let i = 0; i < 12; i++) p.add(L(1 + i), 0, eye); // more than fit: the pool keeps the 8 that matter most
  const jobs = planShadows(p.live(0), MAX_DYN_LIGHTS, eye);
  assert.equal(jobs.length, MAX_DYN_LIGHTS, "each renders its cube once, now");
  assert.ok(p.slots.every((s) => s.sh >= 0));
  assert.equal(new Set(p.slots.map((s) => s.sh)).size, MAX_DYN_LIGHTS, "one slot each");
  assert.equal(planShadows(p.live(0.01), MAX_DYN_LIGHTS, eye).length, 0, "rendered once, at the start");
  // A smaller budget: the closest win, own shots first, the rest get -1 (gl.js pack() skips them).
  const q = createLightPool(MAX_DYN_LIGHTS);
  [9, 2, 5, 30].forEach((x) => q.add(L(x), 0, eye));
  q.add(L(40, { own: true }), 0, eye);
  planShadows(q.live(0), 3, eye);
  const by = Object.fromEntries(q.slots.filter(Boolean).map((s) => [s.pos[0], s.sh]));
  assert.ok(by[40] >= 0 && by[2] >= 0 && by[5] >= 0, JSON.stringify(by));
  assert.equal(by[9], -1);
  assert.equal(by[30], -1);
});

test("moving lights (key): updated in place, keeping slot and shadow; out the frame after they stop being added", async () => {
  const { planShadows } = await import("./dynlights.js");
  const p = createLightPool(3), eye = [0, 1.6, 0];
  const R = (x, i = 10) => ({ key: "gear:7", pos: [x, 1, 0], color: [1, 0.6, 0.3], intensity: i, range: 6, shadow: true });
  const s = p.add(R(2), 0, eye);
  assert.equal(p.slotOf("gear:7"), s);
  let live = p.live(0);
  assert.equal(live.length, 1);
  assert.equal(live[0].strength, 10, "steady by default, no end");
  planShadows(live, 2, eye);
  const sh = p.slots[s].sh;
  assert.ok(sh >= 0);
  assert.equal(p.add(R(3, 6), 0.5, eye), s, "the same slot");
  live = p.live(0.5);
  assert.deepEqual(live[0].light.pos, [3, 1, 0]);
  assert.equal(live[0].strength, 6);
  assert.equal(planShadows(live, 2, eye).length, 1, "a long-lived light re-renders its shadow every frame");
  assert.equal(p.slots[s].sh, sh, "and keeps its shadow slot");
  p.add(R(4), 30, eye); // a minute on: still lit as long as it is added
  assert.equal(p.live(30).length, 1);
  assert.equal(p.live(30.02).length, 0, "not added since the last frame: gone");
  assert.equal(p.slotOf("gear:7"), -1);
  // Two keys, two slots; a flash beside them is a light of its own.
  p.add({ ...R(1), key: "a" }, 40, eye); p.add({ ...R(1), key: "b" }, 40, eye); p.add({ pos: [1, 1, 0], intensity: 5, range: 5, life: 0.1 }, 40, eye);
  assert.equal(p.live(40).length, 3);
});

test("own lights outlast others' when the pool is full", () => {
  const p = createLightPool(2), eye = [0, 1.6, 0];
  const L = (x, own) => ({ pos: [x, 1.6, 0], intensity: 10, range: 6, life: 1, own });
  p.add(L(10, true), 0, eye); p.add(L(4, false), 0, eye); // weights 24 (6 x4: own) and 15
  p.add(L(3, false), 0, eye); // 20: evicts the other one at 4, not our farther own
  assert.deepEqual(p.slots.map((s) => [s.pos[0], !!s.own]).sort(), [[10, true], [3, false]]);
});

test("line lights: the closest point on the segment; importance by it", async () => {
  const { nearestPoint, dynImportance } = await import("./dynlights.js");
  const l = { pos: [0, 1, 0], seg: [10, 0, 0], intensity: 5, range: 3 };
  assert.deepEqual(nearestPoint(l, [4, 3, 2]), [4, 1, 0]);
  assert.deepEqual(nearestPoint(l, [-5, 1, 0]), [0, 1, 0]);
  assert.deepEqual(nearestPoint(l, [15, 1, 0]), [10, 1, 0]);
  assert.deepEqual(nearestPoint({ pos: [1, 2, 3] }, [9, 9, 9]), [1, 2, 3]);
  assert.ok(dynImportance(l, [5, 1, 1]) > dynImportance({ ...l, seg: undefined }, [5, 1, 1]), "a beam passing by matters more than its far start");
});

test("flicker: seeded, 0..1, smooth, the same for the same seed and time, different per seed", async () => {
  const { flicker } = await import("./dynlights.js");
  let prev = flicker(7, 0), lo = 1, hi = 0, same = 0;
  for (let t = 0; t < 3; t += 0.001) {
    const v = flicker(7, t);
    assert.ok(v >= 0 && v <= 1);
    assert.ok(Math.abs(v - prev) < 0.05, `smooth at ${t}`);
    assert.equal(v, flicker(7, t));
    if (Math.abs(v - flicker(8, t)) < 1e-3) same++;
    lo = Math.min(lo, v); hi = Math.max(hi, v); prev = v;
  }
  assert.ok(hi - lo > 0.4, `it flickers: ${lo}..${hi}`);
  assert.ok(same < 300, "another seed, another flicker");
});

test("area lights: a small fire one light at its centroid; a wide one up to n over its extent, by angle (the same split every time)", async () => {
  const { areaLights } = await import("./dynlights.js");
  assert.deepEqual(areaLights([]), []);
  const small = areaLights([[0, 0, 0], [1, 0, 0], [0, 0, 1]]);
  assert.equal(small.length, 1);
  assert.deepEqual(small[0].pos.map((v) => +v.toFixed(3)), [0.333, 0.6, 0.333]);
  assert.equal(small[0].w, 1);
  const wide = [];
  for (let i = 0; i < 24; i++) { const a = (i / 24) * Math.PI * 2; wide.push([10 + Math.cos(a) * 4, 2, Math.sin(a) * 4]); }
  const L = areaLights(wide, 3);
  assert.equal(L.length, 3);
  assert.ok(Math.abs(L.reduce((s, l) => s + l.w, 0) - 1) < 1e-9, "shares sum to one");
  for (const l of L) {
    assert.ok(Math.abs(l.pos[1] - 2.6) < 1e-9);
    assert.ok(Math.hypot(l.pos[0] - 10, l.pos[2]) > 1.5, "each out on its part of the ring");
    assert.ok(l.range > 3.5 && l.range <= 9.5);
  }
  assert.deepEqual(areaLights(wide, 3), L, "deterministic");
  assert.ok(areaLights(wide, 3, { maxRange: 5 }).every((l) => l.range <= 5));
});
