import { test } from "node:test";
import assert from "node:assert/strict";
import { bitMatrix, kindUniforms, prism, BOX_FIT, MAX_KINDS, BIT_DEPTH_VS, CULL_NEAR } from "./instanced.js";

// BIT_VS's placement of a prism vertex, written as the shader applies it: rx(roll), then
// rz(tilt), then ry(yaw) (R = ry * rz * rx), scaled by (len, rad, rad), then the position.
function shaderVertex(rec, kind, v) {
  let [x, y, z] = [v[0] * kind.len, v[1] * kind.rad, v[2] * kind.rad];
  const [yaw, tilt, roll] = [rec[4], rec[5], rec[6]];
  [y, z] = [Math.cos(roll) * y - Math.sin(roll) * z, Math.sin(roll) * y + Math.cos(roll) * z];
  [x, y] = [Math.cos(tilt) * x - Math.sin(tilt) * y, Math.sin(tilt) * x + Math.cos(tilt) * y];
  [x, z] = [Math.cos(yaw) * x + Math.sin(yaw) * z, -Math.sin(yaw) * x + Math.cos(yaw) * z];
  return [x + rec[0], y + rec[1], z + rec[2]];
}
const apply = (m, p) => [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);

test("bitMatrix: the tracer's box for a casing sits where BIT_VS draws its prism, and bounds it closely", () => {
  const kind = { len: 0.065, rad: 0.01 };
  const mesh = prism();
  for (const rec of [[1, 2, 3, 0, 0, 0, 0, 0], [-4, 0.01, 7, 1, 0.7, 1.9, 2.4, 0], [0, 0, 0, 2, 5.1, 0, 0.3, 0]]) {
    const m = bitMatrix(rec, 0, kind);
    // the prism's axis ends: the box's x faces' centres
    for (const s of [-0.5, 0.5]) {
      const a = shaderVertex(rec, kind, [s, 0, 0]), b = apply(m, [s, 0, 0]);
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-9, `${rec}: axis end ${s}: ${a} vs ${b}`);
    }
    // the octagon's corners (radius 1) poke out of the box by at most 1 - BOX_FIT of the radius,
    // its flats (cos 22.5) lie inside: every vertex in box space is within 0.5 / BOX_FIT
    const inv = inverse3(m);
    for (let i = 0; i < mesh.n; i++) {
      const w = shaderVertex(rec, kind, [mesh.pos[i * 3], mesh.pos[i * 3 + 1], mesh.pos[i * 3 + 2]]);
      const l = inv([w[0] - rec[0], w[1] - rec[1], w[2] - rec[2]]);
      assert.ok(Math.abs(l[0]) <= 0.5 + 1e-9, `x ${l[0]}`);
      for (const c of [l[1], l[2]]) assert.ok(Math.abs(c) <= 0.5 / BOX_FIT + 1e-9, `yz ${c}`);
    }
  }
});
// the inverse of m's linear part as a function
function inverse3(m) {
  const [a, d, g, b, e, h, c, f, i] = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
  const r = [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((x) => x / det);
  return (p) => [0, 1, 2].map((row) => r[row * 3] * p[0] + r[row * 3 + 1] * p[1] + r[row * 3 + 2] * p[2]);
}

test("kindUniforms: dims, colours, brass shares by kind; the depth shader culls by a light's reach", () => {
  const u = kindUniforms([{ len: 0.04, rad: 0.009, color: [1, 0.5, 0], base: 0.25 }, { len: 0.09, rad: 0.012, color: [0, 1, 0] }]);
  assert.equal(u.dims.length, MAX_KINDS * 2);
  assert.deepEqual([...u.dims.slice(0, 4)].map((x) => +x.toFixed(3)), [0.04, 0.009, 0.09, 0.012]);
  assert.deepEqual([...u.cols.slice(0, 6)], [1, 0.5, 0, 0, 1, 0]);
  assert.deepEqual([...u.base.slice(0, 2)], [0.25, 1]);
  assert.match(BIT_DEPTH_VS, /uniform vec4 uCull;/);
  assert.ok(BIT_DEPTH_VS.includes(CULL_NEAR.toFixed(2)));
});
