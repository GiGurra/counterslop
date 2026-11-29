// Sun shadow frusta (gl.js and gpu/renderer.js alike; gen/glsl/shadow.js samples them).
//
// The base: one fixed orthographic frustum from the sun around the map's bounds, as it
// always was (r_shadow_cascades 1 is exactly that). Cascades (2-4): the first n-1 are
// fitted to slices of the camera's view frustum, the last is the base (the whole map:
// everything farther, and anything a slice's square misses, still has a shadow).
//
// A slice's square is its bounding sphere's (a radius that only the fov and aspect change,
// not where the camera looks), its centre snapped to whole texels of its own size in the
// light's view: the camera moving or turning shifts the map by whole texels, so shadow
// edges don't swim. Every cascade shares the base's light view and depth range (one depth
// bias for all), so a cascade is the base's clip xy scaled and offset:
//   cascade xy = base xy * xf.xy + xf.zw
// and its depth-pass matrix is the base's with that applied.

import { lookAt, mul, ortho } from "./math.js";

// The view distances (metres) the fitted cascades end at, per cascade count (the last
// cascade, the whole map, has none). A rifle on the floor at your feet is in the first.
export const CASCADE_FAR = { 2: [8], 3: [5, 16], 4: [3, 8, 20] };
export const MAX_CASCADES = 4;
export const clampCascades = (n) => Math.max(1, Math.min(MAX_CASCADES, n | 0 || 1));

// The base frustum around the map's bounds [mn, mx] from the sun direction (unit, towards the sun).
export function fitSun(bounds, sun, size) {
  const [mn, mx] = bounds;
  const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
  const up = Math.abs(sun[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
  const view = lookAt([c[0] + sun[0], c[1] + sun[1], c[2] + sun[2]], c, up);
  let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, n = Infinity, f = -Infinity;
  for (let i = 0; i < 8; i++) {
    const p = [i & 1 ? mx[0] : mn[0], i & 2 ? mx[1] : mn[1], i & 4 ? mx[2] : mn[2]];
    const [x, y, z] = xform(view, p);
    l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y);
    n = Math.min(n, -z); f = Math.max(f, -z);
  }
  const proj = ortho(l, r, b, t, n - 1, f + 1);
  return { view, l, r, b, t, n: n - 1, f: f + 1, vp: mul(proj, view), texel: Math.max(r - l, t - b) / size, size };
}

// A slice [d0, d1] of a view frustum (vertical fov, aspect): the bounding sphere's centre
// distance along the view axis and its radius.
export function sliceSphere(d0, d1, fov, aspect) {
  const t = Math.tan(fov / 2), k2 = t * t * (1 + aspect * aspect);
  let dc = (d0 + d1) * (1 + k2) / 2;
  if (dc > d1) dc = d1;
  return { dc, radius: Math.hypot(d1 - dc, d1 * Math.sqrt(k2)) };
}

// The cascades for this view: [{vp, xf: [sx, sy, ox, oy], texel (m), radius?}], the last the base.
// cam: {eye, fwd (unit), fov, aspect}; n: 1-4 (1 or no camera: the base alone).
export function fitCascades(base, cam, n) {
  const last = { vp: base.vp, xf: [1, 1, 0, 0], texel: base.texel };
  n = clampCascades(n);
  if (n === 1 || !cam) return [last];
  const fars = CASCADE_FAR[n], out = [];
  const hx = (base.r - base.l) / 2, hy = (base.t - base.b) / 2, mx = (base.r + base.l) / 2, my = (base.t + base.b) / 2;
  let d0 = 0.05;
  for (const d1 of fars) {
    const s = sliceSphere(d0, d1, cam.fov, cam.aspect);
    d0 = d1;
    // Radius up to a 1/16 m step: a zoom changes it, a slightly different aspect doesn't.
    const R = Math.ceil(s.radius * 16) / 16, texel = 2 * R / base.size;
    if (R >= Math.max(hx, hy)) break; // as big as the map's: the base does it
    const w = [0, 1, 2].map((i) => cam.eye[i] + cam.fwd[i] * s.dc);
    const v = xform(base.view, w);
    const cx = Math.round(v[0] / texel) * texel, cy = Math.round(v[1] / texel) * texel;
    const xf = [hx / R, hy / R, (mx - cx) / R, (my - cy) / R];
    out.push({ vp: applyXf(base.vp, xf), xf, texel, radius: R });
  }
  out.push(last);
  return out;
}

// m with clip xy scaled and offset (an ortho m: w = 1): rows 0 and 1 of xf·m.
export function applyXf(m, xf) {
  const o = new Float32Array(m);
  for (let c = 0; c < 4; c++) {
    o[c * 4] = m[c * 4] * xf[0] + m[c * 4 + 3] * xf[2];
    o[c * 4 + 1] = m[c * 4 + 1] * xf[1] + m[c * 4 + 3] * xf[3];
  }
  return o;
}

// The uniform values: uShadowXf (vec4 per cascade), uShadowTexel (one per cascade), uShadowN.
export function cascadeUniforms(cs) {
  const xf = new Float32Array(MAX_CASCADES * 4), tx = new Float32Array(MAX_CASCADES);
  cs.forEach((c, i) => { xf.set(c.xf, i * 4); tx[i] = c.texel; });
  return { xf, texel: tx, n: cs.length };
}

function xform(m, p) {
  return [0, 1, 2].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
}

// The camera the cascades fit, from its view matrix (rows: right, up, back).
export const shadowCam = (eye, view, fov, aspect) => ({ eye, fwd: [-view[2], -view[6], -view[10]], fov, aspect });
