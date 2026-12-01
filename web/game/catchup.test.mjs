import test from "node:test";
import assert from "node:assert/strict";
import { catchUp, CATCHUP_BUDGET_MS, CATCHUP_MAX_BACKLOG_S } from "./catchup.js";

test("catchUp: the ticks a frame owes, run in order", () => {
  let now = 0; const seen = [];
  const r = catchUp(0.035, 0.01, (acc) => seen.push(Math.round(acc * 1000)), () => now);
  assert.equal(r.ticks, 3); assert.equal(r.dropped, 0);
  assert.deepEqual(seen, [25, 15, 5]);
  assert.ok(Math.abs(r.acc - 0.005) < 1e-9);
});

test("catchUp: a slow tick can't make frame time grow without bound (the death spiral: tk_20e0417d)", () => {
  // Each tick costs 6 ms of a 10 ms sim tick... then 30 ms: without a budget every frame
  // would owe more ticks than the last (frame time = ticks x cost, growing to 25 x 30 ms).
  for (const cost of [6, 12, 30]) {
    let now = 0, frameMs = 16, worst = 0, acc = 0;
    for (let f = 0; f < 200; f++) {
      acc += frameMs / 1000;
      const t0 = now;
      const r = catchUp(acc, 0.01, () => { now += cost; }, () => now);
      acc = r.acc;
      frameMs = Math.max(16, now - t0); // the next frame's dt: this one's length
      worst = Math.max(worst, frameMs);
    }
    assert.ok(worst <= Math.max(16, CATCHUP_BUDGET_MS + cost) + 1e-9, `tick ${cost} ms: frames up to ${worst} ms`);
    assert.ok(acc <= CATCHUP_MAX_BACKLOG_S + 1e-9, `tick ${cost} ms: backlog ${acc} s left`);
  }
});

test("catchUp: at least one tick a frame, however slow (the game moves on)", () => {
  let now = 0;
  const r = catchUp(0.05, 0.01, () => { now += 100; }, () => now);
  assert.equal(r.ticks, 1); assert.equal(r.dropped, 0); assert.ok(r.behind); // the rest next frame
  const far = catchUp(0.5, 0.01, () => { now += 100; }, () => now);
  assert.equal(far.ticks, 1); assert.equal(far.dropped, 24); assert.ok(Math.abs(far.acc - CATCHUP_MAX_BACKLOG_S) < 1e-9); // past the cap: dropped
});

test("catchUp: a backlog the sim can afford is carried, never dropped (tk_e6e1b1f1: every tick is a command the server runs)", () => {
  // 2 ms ticks, 16 ms frames, and now and then a 120 ms frame (a hitch: GC, a shader compile).
  let now = 0, acc = 0, dropped = 0, ran = 0, owed = 0;
  for (let f = 0; f < 300; f++) {
    const frameMs = f % 50 === 10 ? 120 : 16;
    acc += frameMs / 1000; owed += frameMs / 10;
    const r = catchUp(acc, 0.01, () => { now += 2; }, () => now);
    acc = r.acc; dropped += r.dropped; ran += r.ticks;
  }
  assert.equal(dropped, 0);
  assert.ok(owed - ran < 1 + 1e-6, `ran ${ran} of ${owed}`);
});
