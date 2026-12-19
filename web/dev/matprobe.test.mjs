// The material probe's measure (tk_8293f5b9): synced batches count the GPU's work, and the
// one-material shader variant calls the probed material outright.
import { test } from "node:test";
import assert from "node:assert/strict";
import { probeMaterials, SHADER_VARIANTS } from "./matprobe.js";
import { setShaderProbe } from "../gen/glsl/index.js";
import { mapFS } from "../engine/shaders.js";
import { PALETTE } from "../assets/palette.js";
import { MATERIALS } from "../assets/materials/index.js";

// A GPU that queues work without backpressure (as WebGPU, and GL on a Mac): each frame adds
// `cost` ms of queued work, the CPU submits in no time, and sync() waits until the queue has
// drained.
function fakeGpu(cost) {
  const clock = { t: 0, busyUntil: 0 };
  const gfx = {
    setMap() {},
    frame() { clock.busyUntil = Math.max(clock.busyUntil, clock.t) + cost; },
    sync: async () => { clock.t = Math.max(clock.t, clock.busyUntil); },
  };
  return { gfx, now: () => clock.t, idle: async () => { clock.t += 3; } }; // the page's turn between batches: not GPU time
}

test("a row is the GPU time per frame, synced batch by batch, the page's turns between batches untimed", async () => {
  const { gfx, now, idle } = fakeGpu(5);
  const rows = await probeMaterials(gfx, ["stucco"], { ms: 1000, reps: 48, warmMs: 100, now, idle });
  const wall = rows.find((r) => r.material === "stucco");
  // Unsynced, submitting takes no time and the rows read ~0; the work is 5 ms a frame.
  assert.equal(wall.msPerFrame, 5);
  assert.ok(wall.frames >= 1000 / 5, `frames ${wall.frames}`);
});

test("one-material: the probed material is called outright, no dispatch on its id", () => {
  const i = MATERIALS.findIndex((m) => m.name === "stucco");
  const plain = mapFS(PALETTE, MATERIALS, [], new Set([i]));
  assert.match(plain, new RegExp(`if \\(k == ${i}\\) return mat_stucco\\(s\\);`));
  setShaderProbe(SHADER_VARIANTS["one-material"]);
  try {
    const one = mapFS(PALETTE, MATERIALS, [], new Set([i]));
    assert.match(one, /vec3 shade\(Surf s, int k\)\{\n  return mat_stucco\(s\);\n\}/);
    assert.doesNotMatch(one, /if \(k == /);
    // more than one material: the dispatch as ever
    const two = mapFS(PALETTE, MATERIALS, [], new Set([i, (i + 1) % MATERIALS.length]));
    assert.match(two, /if \(k == /);
  } finally {
    setShaderProbe(null);
  }
});
