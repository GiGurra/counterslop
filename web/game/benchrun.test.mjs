// The benches draw every frame under the desktop fence, warm up untimed, and put the fence back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { timedFrames, withoutFence } from "./benchrun.js";

// WebGL as a bench sees it: a fence per drawn frame whose status never changes inside the task
// (sync() waits for the GPU but the fences only signal between tasks), canRender as gl.js's.
function fakeGl(maxInFlight) {
  const st = { maxInFlight, inFlight: 0, drawn: 0, skipped: 0, t: 0 };
  const gfx = {
    stats: () => ({ maxInFlight: st.maxInFlight }),
    setOptions(o) { if ("maxInFlight" in o) st.maxInFlight = o.maxInFlight; },
    canRender: () => !st.maxInFlight || st.inFlight < st.maxInFlight,
    sync: () => undefined, // WebGL: blocks, returns nothing
  };
  const frame = () => { if (!gfx.canRender()) { st.skipped++; return; } st.inFlight++; st.drawn++; st.t += 4; };
  return { st, gfx, frame, now: () => st.t };
}

test("the old bench loop (frames awaited, the fence kept) drew one frame of 31 under the fence", async () => {
  const { st, gfx, frame } = fakeGl(1);
  frame(); await gfx.sync();
  for (let i = 0; i < 30; i++) { frame(); await gfx.sync(); }
  assert.equal(st.drawn, 1);
  assert.equal(st.skipped, 30);
});

test("under the desktop fence (1) every warm-up and timed frame draws, and the fence comes back", async () => {
  const { st, gfx, frame, now } = fakeGl(1);
  const seen = [];
  const ms = await timedFrames(gfx, (i) => { seen.push(i); frame(); }, 30, { warm: 10, now });
  assert.deepEqual(seen, [...Array(10).fill(-1), ...Array(30).keys()]); // warm-up frames -1, then the timed ones' indices
  assert.equal(st.skipped, 0);
  assert.equal(st.drawn, 40);
  assert.deepEqual(ms, Array(30).fill(4)); // timed frames only: no skipped 0-ms frame among them
  assert.equal(st.maxInFlight, 1);
});

test("the fence comes back when the frames throw; no fence: left alone", async () => {
  const { st, gfx } = fakeGl(2);
  await assert.rejects(withoutFence(gfx, async () => { assert.equal(st.maxInFlight, 0); throw new Error("x"); }));
  assert.equal(st.maxInFlight, 2);
  const off = fakeGl(0);
  let set = 0;
  off.gfx.setOptions = () => set++;
  await withoutFence(off.gfx, async () => {});
  assert.equal(set, 0);
});
