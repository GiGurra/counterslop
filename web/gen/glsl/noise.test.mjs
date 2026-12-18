import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { NOISE, pcg, hashRef, hashRef3 } from "./noise.js";
import { expected, W, H } from "../../engine/hashprobe.js";

const WEB = new URL("../../", import.meta.url).pathname;

// The JS reference pinned: the GPU probe (sim/scenarios/hash-probe*.json, engine/hashprobe.js)
// holds SwiftShader and real GPUs to these same bits.
test("hashRef: pinned values (PCG on uint, inputs quantised to 1/256)", () => {
  assert.equal(pcg(0), 129708002);
  assert.deepEqual([hashRef(0, 0), hashRef(1, 0), hashRef(-1, 5), hashRef3(3, 4, 5), hashRef(0.37 * 3, 1.7)],
    [3194371, 5805315, 10962595, 10587675, 13762440]);
  assert.equal(hashRef(-0, 0), hashRef(0, 0), "-0 is cell 0");
  assert.equal(hashRef(2.001, 7), hashRef(2, 7), "last-bit noise on an input stays in its cell");
  assert.notEqual(hashRef(2, 7), hashRef(7, 2));
});

test("hash: uniform on 0..1 and uncorrelated with its neighbours (the visual distribution)", () => {
  const n = 200, bins = new Array(16).fill(0);
  let same = 0, corr = 0, mean = 0;
  for (let y = -n / 2; y < n / 2; y++) for (let x = -n / 2; x < n / 2; x++) {
    const h = hashRef(x, y) / 16777216, r = hashRef(x + 1, y) / 16777216;
    bins[Math.floor(h * 16)]++; mean += h; corr += (h - 0.5) * (r - 0.5);
    if (hashRef(x, y) === hashRef(y, x) && x !== y) same++;
  }
  const N = n * n;
  for (const b of bins) assert.ok(Math.abs(b / N - 1 / 16) < 0.006, `bins ${bins}`);
  assert.ok(Math.abs(mean / N - 0.5) < 0.005, `mean ${mean / N}`);
  assert.ok(Math.abs(corr / N) < 0.003, `neighbour correlation ${corr / N}`);
  assert.ok(same < 5, `symmetric pairs ${same}`);
  // hash3 (the stars: a 1.4 % tail) the same
  let tail = 0;
  for (let i = 0; i < N; i++) if (hashRef3(i % 61, Math.floor(i / 61) % 67, Math.floor(i / 4087)) / 16777216 > 0.986) tail++;
  assert.ok(Math.abs(tail / N - 0.014) < 0.002, `hash3 tail ${tail / N}`);
});

test("the probe's expectations are distinct per pixel (a constant readback can't pass)", () => {
  const seen = new Set();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) seen.add(expected(x, y).join());
  assert.equal(seen.size, W * H);
});

test("NOISE declares the integer hash and no sin()", () => {
  for (const f of ["uint pcg(uint v)", "float hash(vec2 p)", "float hash3(vec3 p)"]) assert.ok(NOISE.includes(f), f);
  assert.ok(!/\bsin\s*\(/.test(NOISE));
});

// The bug this replaced: fract(sin(x) * 43758.5453) magnifies the last bits of the GPU's
// sin(), so procedural placements differed between GPUs. None may come back, in any shader.
test("no sin()-based hash anywhere in the client", () => {
  const files = [];
  const walk = (d) => {
    for (const e of readdirSync(d)) {
      const p = join(d, e);
      if (e === "third_party" || e === "node_modules") continue;
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(m?js|html|glsl|wgsl)$/.test(e) && !e.endsWith(".test.mjs")) files.push(p);
    }
  };
  walk(WEB);
  const bad = [];
  const pats = [/fract\s*\(\s*sin\s*\(/, /sin\s*\(\s*dot\s*\(/, /4375\d\.\d/];
  for (const f of files) readFileSync(f, "utf8").split("\n").forEach((l, i) => {
    if (relative(WEB, f).startsWith("dev/") && l.includes("sin-hash-probe")) return; // the material probe's old-hash variant, to measure it (tk_8293f5b9): never a game shader
    if (pats.some((r) => r.test(l))) bad.push(`${relative(WEB, f)}:${i + 1}: ${l.trim()}`);
  });
  assert.deepEqual(bad, [], "use hash()/hash3() (gen/glsl/noise.js), not a sin hash");
});
