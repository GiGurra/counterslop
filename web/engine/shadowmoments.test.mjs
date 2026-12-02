import test from "node:test";
import assert from "node:assert/strict";
import { momWeights, momRadius, momParams, MAX_R, BASE_R, SHM_C } from "./shadowmoments.js";
import { SHADOW } from "../gen/glsl/shadow.js";

test("the blur's weights sum to 1 over -r..r, fall off, and nothing past r", () => {
  for (let r = 1; r <= MAX_R; r++) {
    const w = momWeights(r);
    assert.equal(w.length, MAX_R + 1);
    assert.ok(Math.abs(w[0] + 2 * w.slice(1).reduce((a, b) => a + b, 0) - 1) < 1e-9, `r ${r}`);
    for (let k = 1; k <= r; k++) assert.ok(w[k] < w[k - 1], `r ${r}: falls at ${k}`);
    for (let k = r + 1; k <= MAX_R; k++) assert.equal(w[k], 0);
  }
});

test("near cascades blur over more texels (a penumbra as wide in metres), within MAX_R", () => {
  const texel = [0.004, 0.02, 0.1]; // metres a texel: near, mid, the whole map's
  assert.equal(momRadius(texel, 2), BASE_R);
  assert.equal(momRadius(texel, 1), Math.min(MAX_R, BASE_R * 5));
  assert.equal(momRadius(texel, 0), MAX_R);
  assert.equal(momRadius([0.1], 0), BASE_R);
});

test("a pass's params: layer, r, size, then the weights", () => {
  const b = momParams(2, 3, 1024), u = new Uint32Array(b, 0, 4), f = new Float32Array(b, 16);
  assert.deepEqual([...u], [2, 3, 1024, 0]);
  assert.ok(Math.abs(f[0] - momWeights(3)[0]) < 1e-6);
  assert.equal(b.byteLength % 16, 0);
});

test("the sampler's exponent is the generator's (fp16: exp(c)² fits)", () => {
  assert.match(SHADOW, new RegExp(`#define SHM_C ${SHM_C}\\b`));
  assert.ok(Math.exp(2 * SHM_C) < 65504);
});

test("PCSS: the shader's constants are shadowpcss.js's, the copy half size", async () => {
  const { PCSS_SUN, PCSS_MAX_R, pcssSize } = await import("./shadowpcss.js");
  assert.match(SHADOW, new RegExp(`#define PCSS_SUN ${PCSS_SUN}\\b`));
  assert.match(SHADOW, new RegExp(`#define PCSS_MAX_R ${PCSS_MAX_R.toFixed(1)}\\b`));
  assert.equal(pcssSize(2048), 1024);
  assert.equal(pcssSize(1), 1);
});
