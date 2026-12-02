// A material may not cut cells (floor, fract, step, hash: a value that jumps) out
// of the raw world position: faces sit on round coordinates, so the coordinate
// across a face (world.y on a floor at y 8) lands on a cell edge and the last bits
// of the interpolation flip it from pixel to pixel: a striped flicker that reads as
// z-fighting (de_serverless's and pk_happy_path's lambdas did). Use faceIn(s.world,
// s.n) (1.3 mm into the box), faceHash / faceOrigin (per face), or s.wuv / s.uv.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const JUMPS = /\b(floor|fract|ceil|round|trunc|mod|step|hash|hash3)\(/g;
const SAFE = /\b(faceIn|faceHash|faceOrigin|noise|fbm)\(/g; // continuous in the position, or already stable per face

// The argument list of the call whose "(" is at open, balanced.
function args(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

// src with every safe call (name and arguments) taken out.
function stripSafe(src) {
  let out = "", at = 0;
  for (const m of src.matchAll(SAFE)) {
    if (m.index < at) continue;
    out += src.slice(at, m.index);
    at = m.index + m[0].length - 1 + args(src, m.index + m[0].length - 1).length + 2;
  }
  return out + src.slice(at);
}

export function rawWorldCells(glsl) {
  const bad = [];
  for (const m of glsl.matchAll(JUMPS)) {
    if (/s\.world/.test(stripSafe(args(glsl, m.index + m[0].length - 1)))) bad.push(glsl.slice(m.index, m.index + 70).split("\n")[0]);
  }
  return bad;
}

test("the check finds a cell cut from the raw world position, and passes the stable forms", () => {
  assert.equal(rawWorldCells("float h = hash(cell + floor(s.world.y));").length, 2); // the hash and the floor
  assert.equal(rawWorldCells("float h = hash(cell + floor(faceIn(s.world, s.n).y));").length, 0);
  assert.equal(rawWorldCells("float c = step(0.85, faceHash(s.world, s.n, s.uv, 2.0));").length, 0);
  assert.equal(rawWorldCells("float g = smoothstep(0.6, 0.8, fbm(vec2(s.wuv.x, s.world.y)));").length, 0);
});

test("no material cuts cells out of the raw world position", async () => {
  const dir = new URL("./", import.meta.url), bad = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".js") && f !== "index.js")) {
    if (!readFileSync(new URL(f, dir), "utf8").includes("glsl")) continue;
    const mat = (await import(new URL(f, dir))).default;
    for (const b of mat?.glsl ? rawWorldCells(mat.glsl) : []) bad.push(`${f}: ${b}`);
  }
  assert.deepEqual(bad, [], "cells from the raw s.world flicker on faces at round coordinates; use faceIn(s.world, s.n)");
});
