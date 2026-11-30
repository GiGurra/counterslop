import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { POST_FS, DEPTH_COPY_FS } from "./shaders.js";
import { prelude } from "../gen/glsl/index.js";
import { PALETTE } from "../assets/palette.js";

// A fragment shader's int and uint default to mediump in GLSL ES 3.00: 16 bits on mobile
// GPUs (PowerVR, Mali), 32 on desktop ones. The light-list offsets (gen/glsl/lights.js:
// e >> 8, up to LIST_W x rows) passed 65535 on de_rackmount, so on an Android phone's
// WebGL every lamp read garbage and the map was dark. Every fragment shader asks for highp ints.
test("every fragment shader asks for highp ints (mobile GPUs: mediump int is 16 bits)", () => {
  for (const [name, src] of [["prelude", prelude(PALETTE)], ["POST_FS", POST_FS], ["DEPTH_COPY_FS", DEPTH_COPY_FS]]) {
    assert.match(src, /precision highp int;/, `${name} lacks precision highp int`);
  }
  const root = new URL("..", import.meta.url).pathname;
  const walk = (d) => readdirSync(d).flatMap((f) => {
    const p = join(d, f);
    if (statSync(p).isDirectory()) return f === "third_party" ? [] : walk(p);
    return /\.js$/.test(f) && !/\.test\.|\.bench\./.test(f) ? [p] : [];
  });
  let n = 0;
  for (const p of walk(root)) {
    const lines = readFileSync(p, "utf8").split("\n");
    lines.forEach((l, i) => {
      if (!/^precision highp float;/.test(l)) return;
      n++;
      assert.match(lines[i + 1] || "", /^precision highp int;/, `${p}:${i + 1}: precision highp float without highp int on the next line`);
    });
  }
  assert.ok(n >= 3, `found ${n} fragment shader preludes`);
});
