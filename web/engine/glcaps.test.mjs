import { test } from "node:test";
import assert from "node:assert/strict";
import { readCaps, capsText, gridFits } from "./glcaps.js";

// A fake WebGL 2 context: a phone's limits (PowerVR-like), mediump ints of 16 bits.
function fakeGl({ maxTexture = 4096, maxLayers = 256, exts = ["EXT_color_buffer_float"] } = {}) {
  const K = { MAX_TEXTURE_SIZE: 1, MAX_ARRAY_TEXTURE_LAYERS: 2, MAX_3D_TEXTURE_SIZE: 3, MAX_RENDERBUFFER_SIZE: 4, MAX_SAMPLES: 5, MAX_FRAGMENT_UNIFORM_VECTORS: 6, FRAGMENT_SHADER: 7, HIGH_FLOAT: 8, HIGH_INT: 9, MEDIUM_INT: 10 };
  const vals = { 1: maxTexture, 2: maxLayers, 3: 2048, 4: maxTexture, 5: 4, 6: 1024 };
  return {
    ...K,
    getParameter: (k) => vals[k],
    getShaderPrecisionFormat: (_s, t) => ({ 8: { rangeMin: 127, rangeMax: 127, precision: 23 }, 9: { rangeMin: 31, rangeMax: 31, precision: 0 }, 10: { rangeMin: 15, rangeMax: 15, precision: 0 } })[t],
    getExtension: (n) => (exts.includes(n) ? {} : null),
  };
}

test("readCaps: limits, float targets, precision; capsText says them in one line", () => {
  const c = readCaps(fakeGl());
  assert.deepEqual(c, { maxTexture: 4096, maxLayers: 256, max3D: 2048, maxRenderbuffer: 4096, maxSamples: 4, maxUniformVectors: 1024, floatTargets: true, floatLinear: false, highpFloat: true, highpIntRange: 31, mediumpIntRange: 15 });
  assert.equal(capsText(c), "max tex 4096 · layers 256 · 3d 2048 · rb 4096 · samples 4 · float RT yes · float linear NO · highp float yes · int range highp 2^31 / mediump 2^15");
  assert.equal(capsText(null), "");
});

test("gridFits: the sky and the lights each fit, or say which limit they pass", () => {
  const c = readCaps(fakeGl());
  // de_rackmount's grid (150 x 42 layers x 86, cells 146 x 34 x 82, 560 list rows of 4096, 21 lights): fits.
  assert.deepEqual(gridFits(c, { nx: 150, ny: 42, nz: 86 }, [146, 34, 82], 4096, 560, 21), { sky: true, lights: true, reasons: [] });
  // A tall map: more layers than the phone has: the sky is off, the lights too (their cells are as tall).
  let f = gridFits(c, { nx: 100, ny: 300, nz: 100 }, [90, 280, 90], 4096, 10, 5);
  assert.deepEqual([f.sky, f.lights], [false, false]);
  assert.deepEqual(f.reasons, ["sky 300 layers > MAX_ARRAY_TEXTURE_LAYERS 256", "light cells 280 layers > MAX_ARRAY_TEXTURE_LAYERS 256"]);
  // A light list longer than the texture limit: only the lights are off.
  f = gridFits(readCaps(fakeGl({ maxTexture: 2048 })), { nx: 100, ny: 40, nz: 100 }, [90, 30, 90], 4096, 3000, 5);
  assert.deepEqual([f.sky, f.lights], [true, false]);
  assert.deepEqual(f.reasons, ["light list 4096x3000 > MAX_TEXTURE_SIZE 2048"]);
  // No lights (no cells): only the sky and the (empty) data.
  assert.deepEqual(gridFits(c, { nx: 10, ny: 10, nz: 10 }, null, 4096, 0, 0), { sky: true, lights: true, reasons: [] });
});
