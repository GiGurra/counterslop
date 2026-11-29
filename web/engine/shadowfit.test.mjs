// node --test web/  (also run by `go test ./web`)
import test from "node:test";
import assert from "node:assert/strict";
import { fitSun, fitCascades, applyXf, cascadeUniforms, sliceSphere, shadowCam, clampCascades, CASCADE_FAR } from "./shadowfit.js";
import { mul, ortho, lookAt, fpsView } from "./math.js";
import { SHADOW } from "../gen/glsl/shadow.js";

const BOUNDS = [[-60, -1, -45], [55, 14, 50]];
const SUN = (() => { const v = [0.4, 0.8, 0.3], l = Math.hypot(...v); return v.map((x) => x / l); })();
const apply = (m, p) => [0, 1, 2, 3].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
const near = (a, b, eps = 1e-4) => Math.abs(a - b) < eps;

test("fitSun is the one fixed frustum around the map it always was", () => {
  // the old gl.js fitShadow, verbatim
  const [mn, mx] = BOUNDS, sun = SUN;
  const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const view = lookAt([c[0] + sun[0], c[1] + sun[1], c[2] + sun[2]], c, [0, 1, 0]);
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, n = Infinity, f = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p = [i & 1 ? mx[0] : mn[0], i & 2 ? mx[1] : mn[1], i & 4 ? mx[2] : mn[2]];
    const x = view[0] * p[0] + view[4] * p[1] + view[8] * p[2] + view[12];
    const y = view[1] * p[0] + view[5] * p[1] + view[9] * p[2] + view[13];
    const z = view[2] * p[0] + view[6] * p[1] + view[10] * p[2] + view[14];
    l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y);
    n = Math.min(n, -z); f = Math.max(f, -z);
  }
  const old = mul(ortho(l, r, b, t, n - 1, f + 1), view);
  const base = fitSun(BOUNDS, SUN, 2048);
  assert.deepEqual([...base.vp], [...old]);
  assert.equal(base.texel, Math.max(r - l, t - b) / 2048);
  // a sun straight down picks another up vector
  assert.ok(fitSun(BOUNDS, [0, 1, 0], 1024).vp.every(Number.isFinite));
});

test("one cascade (or no camera) is the base alone", () => {
  const base = fitSun(BOUNDS, SUN, 2048);
  for (const cs of [fitCascades(base, null, 4), fitCascades(base, { eye: [0, 2, 0], fwd: [0, 0, -1], fov: 1.3, aspect: 1.6 }, 1)]) {
    assert.equal(cs.length, 1);
    assert.equal(cs[0].vp, base.vp);
    assert.deepEqual(cs[0].xf, [1, 1, 0, 0]);
  }
  assert.equal(clampCascades(0), 1);
  assert.equal(clampCascades(9), 4);
  assert.equal(clampCascades("3"), 3);
});

const cam = (eye, yaw, pitch, fov = 1.3, aspect = 16 / 9) => shadowCam(eye, fpsView(eye, yaw, pitch), fov, aspect);

test("cascades: fitted to the view slices, the last the whole map, each slice inside its square", () => {
  const base = fitSun(BOUNDS, SUN, 2048);
  for (const n of [2, 3, 4]) {
    const c = cam([-14, 1.7, 6], 0.7, -0.4);
    const cs = fitCascades(base, c, n);
    assert.equal(cs.length, n);
    assert.deepEqual(cs[n - 1].xf, [1, 1, 0, 0]);
    let d0 = 0.05;
    CASCADE_FAR[n].forEach((d1, i) => {
      assert.ok(cs[i].texel < base.texel * 0.75, `cascade ${i} of ${n}: ${cs[i].texel} vs ${base.texel}`);
      if (i) assert.ok(cs[i].texel > cs[i - 1].texel);
      // every corner of the slice is inside cascade i's square
      const t = Math.tan(c.fov / 2), right = [Math.cos(0.7), 0, -Math.sin(0.7)];
      const up = [c.fwd[1] * right[2] - c.fwd[2] * right[1], c.fwd[2] * right[0] - c.fwd[0] * right[2], c.fwd[0] * right[1] - c.fwd[1] * right[0]].map((x) => -x);
      for (const d of [d0, d1]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const p = [0, 1, 2].map((k) => c.eye[k] + c.fwd[k] * d + right[k] * sx * d * t * c.aspect + up[k] * sy * d * t);
        const q = apply(cs[i].vp, p);
        assert.ok(Math.abs(q[0]) <= 1 && Math.abs(q[1]) <= 1, `slice ${i} corner ${p} at ${q}`);
        // the shader's way: the base's clip xy, scaled and offset
        const b = apply(base.vp, p);
        assert.ok(near(b[0] * cs[i].xf[0] + cs[i].xf[2], q[0]) && near(b[1] * cs[i].xf[1] + cs[i].xf[3], q[1]));
        assert.ok(near(b[2], q[2])); // the base's depth
      }
      d0 = d1;
    });
  }
});

test("cascades are stable: turning keeps their size, moving shifts them by whole texels", () => {
  const base = fitSun(BOUNDS, SUN, 2048);
  const a = fitCascades(base, cam([3, 1.7, 2], 0.2, -0.1), 3), b = fitCascades(base, cam([3, 1.7, 2], 2.9, 0.6), 3);
  a.forEach((c, i) => assert.equal(c.texel, b[i].texel));
  const m = fitCascades(base, cam([3.013, 1.71, 2.37], 0.2, -0.1), 3);
  for (let i = 0; i < 2; i++) {
    // the offset in clip units is 2 / size per texel: a whole number of texels
    for (const k of [2, 3]) {
      const texels = (m[i].xf[k] - a[i].xf[k]) * 2048 / 2;
      assert.ok(near(texels, Math.round(texels), 1e-3), `cascade ${i} moved ${texels} texels`);
    }
  }
  // a zoom (scope) makes the near slices smaller
  const z = fitCascades(base, cam([3, 1.7, 2], 0.2, -0.1, 0.4), 3);
  assert.ok(z[0].texel < a[0].texel);
});

test("a slice as big as the map is left to the base", () => {
  const tiny = [[-3, 0, -3], [3, 2, 3]];
  const base = fitSun(tiny, SUN, 1024);
  const cs = fitCascades(base, cam([0, 1.7, 0], 0, 0), 4);
  assert.ok(cs.length < 4);
  assert.deepEqual(cs.at(-1).xf, [1, 1, 0, 0]);
});

test("applyXf and the uniform packing", () => {
  const base = fitSun(BOUNDS, SUN, 512), xf = [3, 2.5, 0.25, -0.5];
  const m = applyXf(base.vp, xf), p = [5, 2, -7], a = apply(base.vp, p), q = apply(m, p);
  assert.ok(near(q[0], a[0] * 3 + 0.25) && near(q[1], a[1] * 2.5 - 0.5) && near(q[2], a[2]) && near(q[3], 1));
  const u = cascadeUniforms(fitCascades(base, cam([0, 2, 0], 1, 0), 2));
  assert.equal(u.n, 2);
  assert.equal(u.xf.length, 16);
  assert.equal(u.texel.length, 4);
  assert.deepEqual([...u.xf.slice(4, 8)], [1, 1, 0, 0]);
  assert.equal(u.texel[1], Math.fround(base.texel));
});

test("sliceSphere holds the slice's corners", () => {
  for (const [d0, d1, fov, asp] of [[0.05, 3, 1.3, 1.78], [5, 20, 1.3, 1.78], [10, 30, 0.4, 1.33]]) {
    const { dc, radius } = sliceSphere(d0, d1, fov, asp), t = Math.tan(fov / 2);
    for (const d of [d0, d1]) assert.ok(Math.hypot(d - dc, d * t * Math.hypot(1, asp)) <= radius + 1e-9);
  }
});

// Castaño's optimized PCF (gen/glsl/shadow.js shTent), mirrored: the taps (texel offsets from
// the base texel corner) and weights for a sample at fraction s of its texel.
function tent1D(s, size) {
  if (size === 5) {
    const uw = [4 - 3 * s, 7, 1 + 3 * s];
    return { w: uw.map((x) => x / 12), u: [(3 - 2 * s) / uw[0] - 2, (3 + s) / 7, s / uw[2] + 2] };
  }
  const uw = [5 * s - 6, 11 * s - 28, -(11 * s + 17), -(5 * s + 1)];
  return { w: uw.map((x) => x / -52), u: [(4 * s - 5) / uw[0] - 3, (4 * s - 16) / uw[1] - 1, -(7 * s + 5) / uw[2] + 1, -s / uw[3] + 3] };
}
// A 1D "bilinear compare": a lit (1) / shadowed (0) texel row, linearly interpolated.
const bilin = (row, x) => { const t = x - 0.5, i = Math.floor(t), f = t - i, g = (k) => row[Math.max(0, Math.min(row.length - 1, k))]; return g(i) * (1 - f) + g(i + 1) * f; };
function tentAt(row, x, size) {
  const b = Math.floor(x + 0.5), s = x + 0.5 - b, { w, u } = tent1D(s, size);
  return w.reduce((a, wi, i) => a + wi * bilin(row, b - 0.5 + u[i]), 0);
}

test("tent filter: weights sum to one, the taps reproduce a tent over the texels, smooth across texel borders", () => {
  for (const size of [5, 7]) {
    for (let s = 0; s <= 1; s += 0.125) { const { w } = tent1D(s, size); assert.ok(near(w.reduce((a, b) => a + b), 1, 1e-12)); assert.ok(w.every((x) => x > 0)); }
    // a texel's weight as the sample moves is the tent: what the taps give equals a box-filtered texel weight
    const row = Array.from({ length: 24 }, () => 0);
    row[12] = 1;
    let prev = null, maxJump = 0;
    for (let x = 6; x < 19; x += 1 / 64) {
      const v = tentAt(row, x, size);
      if (prev !== null) maxJump = Math.max(maxJump, Math.abs(v - prev));
      prev = v;
    }
    assert.ok(maxJump < 0.01, `size ${size}: jumps by ${maxJump}`);
    // a stepped edge (the operator's stairs): the filtered value rises monotonically, no plateau copies
    const edge = Array.from({ length: 24 }, (_, i) => (i < 12 ? 0 : 1));
    let last = -1;
    for (let x = 6; x < 19; x += 1 / 32) { const v = tentAt(edge, x, size); assert.ok(v >= last - 1e-12); last = v; }
  }
  // and the shader has exactly these coefficients
  for (const e of ["4.0 - 3.0*s", "(3.0 - 2.0*s)/uw.x - 2.0", "(3.0 + s)/7.0", "s/uw.z + 2.0", "/ 144.0",
    "5.0*s - 6.0", "11.0*s - 28.0", "-(11.0*s + 17.0)", "-(5.0*s + 1.0)", "(4.0*s - 5.0)/uw.x - 3.0", "(4.0*s - 16.0)/uw.y - 1.0", "-(7.0*s + 5.0)/uw.z + 1.0", "-s/uw.w + 3.0", "/ 2704.0"])
    assert.ok(SHADOW.includes(e), e);
});

// gen/glsl/shadow.js shTentWide, mirrored in 1D: texel pairs merged into bilinear taps.
function tentWideAt(row, x, R) {
  const w = (c) => Math.max(0, R - Math.abs(c - x)), i0 = Math.floor(x - R - 0.5) + 1, m = Math.ceil(R);
  let sum = 0, ws = 0;
  for (let p = 0; p < m; p++) {
    const c = i0 + 2 * p + 0.5, a = w(c), b = w(c + 1);
    if (a + b > 0) { sum += (a + b) * bilin(row, c + b / (a + b)); ws += a + b; }
  }
  return sum / ws;
}

test("wide tent: the merged taps give the tent's exact texel weights at any width, smoothly", () => {
  const rand = Array.from({ length: 40 }, (_, i) => ((i * 7919) % 13) / 12);
  for (const R of [2.5, 3.1, 4.2, 5, 6]) {
    for (let x = 12; x < 26; x += 1 / 16) {
      // direct: every texel weighted by the tent at its centre
      let s = 0, ws = 0;
      for (let i = 0; i < rand.length; i++) { const wi = Math.max(0, R - Math.abs(i + 0.5 - x)); s += wi * rand[i]; ws += wi; }
      assert.ok(near(tentWideAt(rand, x, R), s / ws, 1e-9), `R ${R} x ${x}`);
    }
    // ceil(R) taps cover every texel inside the tent
    const x = 17.3, i0 = Math.floor(x - R - 0.5) + 1;
    assert.ok(i0 + 0.5 > x - R && i0 - 0.5 <= x - R && i0 + 2 * Math.ceil(R) - 0.5 >= x + R - 1); // first centre inside, the one before outside, the last covered centre at or past the last inside
  }
  for (const e of ["float shTentWide(", "vec2 i0 = floor(x - R - 0.5) + 1.0;", "int m = int(ceil(R));", "shTap(vec2(cx + d / wx, ty) * inv, L, z)"]) assert.ok(SHADOW.includes(e), e);
});
