// Instanced batches: surface decals (one quad per record, the look in GLSL)
// and small rigid bits (casings: one prism per record). One draw call each,
// however many there are. Game-agnostic: the caller hands in rings of float
// records ({data, count, version}, layouts below) and the kinds' look.
import { prelude } from "../gen/glsl/index.js";
import { DEPTH_ONLY_FS } from "./shaders.js";

export const DECAL_MIN_PX = 4; // the smallest a hole's decal gets on screen (radius, px)

// Decal record (8 floats): pos.xyz, kind + seed (an integer kind, a seed in
// [0, 1) as the fraction), normal.xyz, size (radius, m).
export const DECAL_VS = `#version 300 es
layout(location=0) in vec2 aCorner;
layout(location=1) in vec4 aA; layout(location=2) in vec4 aB;
uniform mat4 uVP;
uniform vec4 uCam; // eye.xyz, radians per pixel (vertical)
out vec3 vWorld; out vec3 vNrm; out vec2 vUv; flat out float vSeed; flat out int vKind;
void main(){
  vec3 n = normalize(aB.xyz);
  vec3 t = abs(n.y) > 0.5 ? vec3(1.0, 0.0, 0.0) : normalize(cross(vec3(0.0, 1.0, 0.0), n));
  vec3 b = cross(n, t);
  float a = aA.w * 6.2831853, c = cos(a), s = sin(a); // each hole turned its own way (whole kinds are whole turns)
  vec2 q = vec2(c*aCorner.x - s*aCorner.y, s*aCorner.x + c*aCorner.y);
  // Far away a hole keeps at least MIN_PX of radius on screen (its pit ~1.5 px
  // across, the pale ring around it), so a spray still reads at 20 m; up close
  // (and scoped in) it is its real size.
  float size = max(aB.w, ${DECAL_MIN_PX.toFixed(1)} * uCam.w * length(aA.xyz - uCam.xyz));
  vec3 w = aA.xyz + n * 0.002 + (t*q.x + b*q.y) * size;
  vWorld = w; vNrm = n; vUv = aCorner; vSeed = fract(aA.w); vKind = int(floor(aA.w));
  gl_Position = uVP * vec4(w, 1.0);
}`;

// A bullet hole, by the surface's kind (game/marks.js HOLE_KINDS): a dark pit
// with a pale ring of broken material around it, so it reads on dark brick as
// on light plaster (alpha blended, lit like the surface it sits on).
//   0 stone: near-black ragged pit, a thin scorch, pale chips with dust spokes
//   1 metal: a smaller pit in a bright ring of bare metal (a dent), no dust
//   2 wood: a dark brown pit, fresh pale splinters along the grain
//   3 glass: a small pit in a white cracked star with a ring crack
//   4 soft (dirt, cardboard, carpet): a dark tear, a faint ring
export function decalFS(pal, defs) {
  return `${prelude(pal, defs)}
in vec3 vWorld; in vec3 vNrm; in vec2 vUv; flat in float vSeed; flat in int vKind;
out vec4 outCol;
void main(){
  float r = length(vUv);
  float ang = atan(vUv.y, vUv.x);
  vec2 sd = vec2(vSeed * 91.7, vSeed * 37.3);
  // Ragged edges: the radius wobbles with angle (seeded), plus fine grain.
  float wob = noise(vec2(ang * 1.6, 0.0) + sd) - 0.5;
  float grain = noise(vUv * 9.0 + sd) - 0.5;
  float rr = r * (1.0 + wob * 0.45 + grain * 0.12);
  float spokes = smoothstep(0.5, 0.9, noise(vec2(ang * 3.0, 3.0) + sd * 1.7));
  vec3 pitCol = vec3(0.015, 0.013, 0.012), chipCol = vec3(0.86, 0.82, 0.74);
  float pit = 0.0, burn = 0.0, chip = 0.0;
  if (vKind == 1) { // metal: a dent, bright where the paint came off
    pit = 1.0 - smoothstep(0.11, 0.16, rr);
    chip = smoothstep(0.13, 0.18, rr) * (1.0 - smoothstep(0.3, 0.36, rr));
    chipCol = vec3(0.8, 0.82, 0.86) * (0.9 + 0.3 * grain);
    burn = (1.0 - smoothstep(0.32, 0.42, rr)) * 0.35;
  } else if (vKind == 2) { // wood: splinters along the grain (the decal's x)
    float rw = length(vUv * vec2(0.6, 1.25)) * (1.0 + wob * 0.6 + grain * 0.2);
    pit = 1.0 - smoothstep(0.14, 0.21, rr);
    pitCol = vec3(0.06, 0.035, 0.02);
    chip = smoothstep(0.18, 0.24, rr) * (1.0 - smoothstep(0.34, 0.5 + 0.3 * spokes, rw)) * (0.6 + 0.6 * grain + 0.3 * spokes);
    chipCol = vec3(0.92, 0.77, 0.53);
  } else if (vKind == 3) { // glass: a cracked star
    pit = 1.0 - smoothstep(0.08, 0.12, rr);
    pitCol = vec3(0.12, 0.13, 0.14);
    float rays = pow(abs(sin(ang * 3.5 + vSeed * 20.0 + wob * 1.5)), 40.0) * (1.0 - smoothstep(0.3, 0.95, r));
    float ringc = (1.0 - smoothstep(0.0, 0.025, abs(rr - 0.38))) * (0.5 + spokes);
    chip = max(max(rays, ringc), (1.0 - smoothstep(0.1, 0.2, rr)) * 0.8);
    chipCol = vec3(0.95, 0.97, 1.0);
  } else if (vKind == 4) { // soft: a dark tear, little to chip
    pit = 1.0 - smoothstep(0.15, 0.24, rr);
    pitCol = vec3(0.04, 0.035, 0.03);
    burn = (1.0 - smoothstep(0.24, 0.34, rr)) * 0.6;
    chip = smoothstep(0.26, 0.3, rr) * (1.0 - smoothstep(0.36, 0.44, rr)) * 0.35;
    chipCol = vec3(0.55, 0.5, 0.42);
  } else { // stone
    pit = 1.0 - smoothstep(0.15, 0.22, rr);
    burn = 1.0 - smoothstep(0.22, 0.3, rr);
    chip = smoothstep(0.24, 0.3, rr) * (1.0 - smoothstep(0.44, 0.58 + 0.35 * spokes, rr)) * (0.65 + 0.45 * grain + 0.3 * spokes);
  }
  if (pit + burn + chip < 0.01) discard;
  vec3 col = mix(chipCol, vec3(0.1, 0.09, 0.08), burn);
  col = mix(col, pitCol, pit);
  float alpha = clamp(max(max(pit, burn * 0.8), chip * 0.85), 0.0, 1.0);
  vec3 n = normalize(vNrm);
  float ao = n.y > 0.5 ? 1.0 : mix(0.55, 1.0, smoothstep(0.0, 1.6, vWorld.y)); // as the map's faces
#ifdef RT_OVERLAY
  rtOvBegin(0.0); // the tracer's: the shadows its face got (gen/glsl/shadow.js)
#endif
  vec3 lit = light(col, vWorld, n, ao * (1.0 - 0.6 * pit));
  outCol = vec4(fog(lit, vWorld), alpha);
}`;
}

// Bit record (8 floats): pos.xyz, kind, yaw, tilt, roll, unused. A kind is a
// prism along x: {len, rad, color, base (share of the length in brass)}.
export const MAX_KINDS = 8;
export const BIT_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
layout(location=2) in vec4 aA; layout(location=3) in vec4 aB;
uniform mat4 uVP; uniform vec2 uKDim[${MAX_KINDS}];
out vec3 vWorld; out vec3 vNrm; out float vX; flat out int vKind;
mat3 rx(float a){ float c = cos(a), s = sin(a); return mat3(1.0,0.0,0.0, 0.0,c,s, 0.0,-s,c); }
mat3 ry(float a){ float c = cos(a), s = sin(a); return mat3(c,0.0,-s, 0.0,1.0,0.0, s,0.0,c); }
mat3 rz(float a){ float c = cos(a), s = sin(a); return mat3(c,s,0.0, -s,c,0.0, 0.0,0.0,1.0); }
void main(){
  int k = int(aA.w + 0.5);
  vec2 dim = uKDim[k];
  mat3 R = ry(aB.x) * rz(aB.y) * rx(aB.z);
  vec3 w = aA.xyz + R * (aPos * vec3(dim.x, dim.y, dim.y));
  vWorld = w; vNrm = R * aNrm; vX = aPos.x + 0.5; vKind = k;
  gl_Position = uVP * vec4(w, 1.0);
}`;
// The ray tracer's overlay pass: a casing takes the brightest of the trace's visibility at
// its pixel and CASING_TAP_M away on screen (gen/glsl/shadow.js rtOvBegin).
export const CASING_TAP_M = 0.05;
// A casing closer than this (m) to a light casts nothing into its shadow (BIT_DEPTH_VS uCull).
export const CULL_NEAR = 0.15;
// A lying casing is ~2 cm tall, less than the normal offset every shadow lookup lifts its
// receiver by (gen/glsl shadow.js, lights.js: a few texels, 3-9 cm), so drawn as it is it
// would shadow nothing. The depth pass pulls the casings toward the light by that offset
// (uPull; along the light's own rays, so the shadow's footprint stays where it was), and
// the casings shade themselves from a point CASING_LIFT off them (uLift 1, bitFS), toward
// the sun and up, so they don't fall in their own pulled shadow. Pulls stay under
// PULL_MAX, the lift above it.
export const PULL_MAX = 0.1, CASING_LIFT = { sun: 0.25, up: 0.15 };
// The sun's pull for a cascade of texel (m) under shadow.js's kernel: its normal offset at
// a typical 45 deg (te (1 + r) (1 + 1.5 (1 - ndl))) and the depth bias's few mm.
// last: the whole-map cascade's texel, q: r_shadow_quality (r = q - 1), filter: 0 grid,
// 1 tent, 2 disc.
export function sunPull(texel, last, q, filter) {
  const r = Math.max(0, q - 1), kmax = r > 0 && filter ? (filter === 2 ? 4 : r === 1 ? 2 : 6 / 3.5) : 1;
  const te = texel * Math.min(kmax, Math.max(1, last / texel));
  return Math.min(PULL_MAX, te * (1 + r) * 1.5 + 0.01);
}
// A point light's (lamp tiles, muzzle cubes): metres per metre of distance (lights.js's
// offset, texel * dist * (2 + 2 (1 - ndl)), at its widest) and a margin.
export const pointPull = (texelPerM) => [texelPerM * 4, 0.01, 0, 0];
// The casings into a depth map (r_casing_shadows: the sun's cascades, the lamps' tiles,
// the muzzle lights' cubes): BIT_VS's placement, depth only. uCull (light pos, range; w 0:
// none) drops a casing out of the light's reach, or one the light sits in (a fresh casing
// at the shooter's ejection port would shadow its muzzle light whole, as lightstate.js
// dynCasters skips the shooter's gun), by moving its every vertex outside the clip volume.
export const BIT_DEPTH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=2) in vec4 aA; layout(location=3) in vec4 aB;
uniform mat4 uVP; uniform vec2 uKDim[${MAX_KINDS}]; uniform vec4 uCull;
uniform vec4 uPull; // the sun: xyz toward it, w the pull; a point light (uCull.w > 0): x per metre of distance, y a margin
mat3 rx(float a){ float c = cos(a), s = sin(a); return mat3(1.0,0.0,0.0, 0.0,c,s, 0.0,-s,c); }
mat3 ry(float a){ float c = cos(a), s = sin(a); return mat3(c,0.0,-s, 0.0,1.0,0.0, s,0.0,c); }
mat3 rz(float a){ float c = cos(a), s = sin(a); return mat3(c,s,0.0, -s,c,0.0, 0.0,0.0,1.0); }
void main(){
  int k = int(aA.w + 0.5);
  vec2 dim = uKDim[k];
  if (uCull.w > 0.0) {
    float d = length(aA.xyz - uCull.xyz);
    if (d > uCull.w + dim.x || d < ${CULL_NEAR.toFixed(2)}) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  }
  mat3 R = ry(aB.x) * rz(aB.y) * rx(aB.z);
  vec3 w = aA.xyz + R * (aPos * vec3(dim.x, dim.y, dim.y));
  if (uCull.w > 0.0) {
    vec3 tl = uCull.xyz - w;
    float d = max(length(tl), 1e-4);
    w += tl / d * min(uPull.x * d + uPull.y, ${PULL_MAX.toFixed(2)});
  } else {
    w += uPull.xyz * uPull.w;
  }
  gl_Position = uVP * vec4(w, 1.0);
}`;

// The kinds' uniforms (uKDim, uKCol, uKBase) from [{len, rad, color, base}].
export function kindUniforms(kinds) {
  const dims = new Float32Array(MAX_KINDS * 2), cols = new Float32Array(MAX_KINDS * 3), base = new Float32Array(MAX_KINDS);
  kinds.slice(0, MAX_KINDS).forEach((k, i) => { dims.set([k.len, k.rad], i * 2); cols.set(k.color, i * 3); base[i] = k.base ?? 1; });
  return { dims, cols, base };
}

// A casing record's placement as a column-major mat4 of the unit cube (-0.5..0.5) that
// bounds its prism (BIT_VS: R = ry(yaw) rz(tilt) rx(roll), scaled len x 2rad x 2rad): the
// ray tracer's oriented box for it (bvh.js packSolid). The octagon's flats sit at
// cos(22.5 deg) of its radius, its corners at the radius: the box's half side is their
// mean, so it neither grows nor thins the shadow much. d: the ring's floats, o: the record.
export const BOX_FIT = (1 + Math.cos(Math.PI / 8)) / 2;
export function bitMatrix(d, o, kind, out = new Array(16)) {
  const p = [d[o], d[o + 1], d[o + 2]], a = d[o + 4], b = d[o + 5], c = d[o + 6];
  const ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
  // columns of ry(a) * rz(b) * rx(c)
  const Ry = [[ca, 0, -sa], [0, 1, 0], [sa, 0, ca]], Rz = [[cb, sb, 0], [-sb, cb, 0], [0, 0, 1]], Rx = [[1, 0, 0], [0, cc, sc], [0, -sc, cc]];
  const mul = (A, B) => B.map((col) => [0, 1, 2].map((r) => A[0][r] * col[0] + A[1][r] * col[1] + A[2][r] * col[2]));
  const R = mul(mul(Ry, Rz), Rx), s = [kind.len, 2 * kind.rad * BOX_FIT, 2 * kind.rad * BOX_FIT];
  for (let j = 0; j < 3; j++) { for (let r = 0; r < 3; r++) out[j * 4 + r] = R[j][r] * s[j]; out[j * 4 + 3] = 0; }
  out[12] = p[0]; out[13] = p[1]; out[14] = p[2]; out[15] = 1;
  return out;
}
export function bitFS(pal, defs) {
  return `${prelude(pal, defs)}
in vec3 vWorld; in vec3 vNrm; in float vX; flat in int vKind;
uniform vec3 uKCol[${MAX_KINDS}]; uniform float uKBase[${MAX_KINDS}];
uniform float uLift; // 1 with r_casing_shadows: lit from CASING_LIFT off (BIT_DEPTH_VS's pull), 0 as before
out vec4 outCol;
void main(){
  vec3 n = normalize(vNrm), v = normalize(uEye - vWorld);
  vec3 brass = vec3(0.86, 0.66, 0.3);
  vec3 col = vX > 1.0 - uKBase[vKind] ? (uKBase[vKind] >= 1.0 ? uKCol[vKind] : brass) : uKCol[vKind];
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 lp = vWorld + (uSun * ${CASING_LIFT.sun.toFixed(2)} + vec3(0.0, ${CASING_LIFT.up.toFixed(2)}, 0.0)) * uLift;
#ifdef RT_OVERLAY
  // the tracer's: the shadows of the floor around it, the brightest of 5 cm off (past its own shadow)
  rtOvBegin(clamp(${CASING_TAP_M.toFixed(2)} / max(length(fwidth(vWorld)), 1e-5), 1.5, 32.0));
#endif
  vec3 c = light(col, lp, n, 1.0) + rim * 0.3 * col;
  outCol = vec4(fog(c, vWorld), 1.0);
}`;
}

// An octagonal prism along x: length 1 (x in -0.5..0.5), radius 1.
export function prism(sides = 8) {
  const pos = [], nrm = [];
  const tri = (a, b, c, n) => { for (const p of [a, b, c]) { pos.push(...p); nrm.push(...(n || [0, p[1], p[2]])); } };
  for (let i = 0; i < sides; i++) {
    const a0 = (i / sides) * Math.PI * 2, a1 = ((i + 1) / sides) * Math.PI * 2;
    const y0 = Math.cos(a0), z0 = Math.sin(a0), y1 = Math.cos(a1), z1 = Math.sin(a1);
    tri([-0.5, y0, z0], [0.5, y0, z0], [0.5, y1, z1]);
    tri([-0.5, y0, z0], [0.5, y1, z1], [-0.5, y1, z1]);
    tri([0.5, 0, 0], [0.5, y0, z0], [0.5, y1, z1], [1, 0, 0]);
    tri([-0.5, 0, 0], [-0.5, y1, z1], [-0.5, y0, z0], [-1, 0, 0]);
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), n: pos.length / 3 };
}

// gl, pal; helpers {program, loc} from the renderer. Programs per lighting
// variant (the renderer's defs), compiled on first use.
export function createInstanced(gl, pal, { program, loc, samplers }) {
  const progs = {};
  function progsFor(defs) {
    const key = defs.join(",");
    if (!progs[key]) {
      progs[key] = { decal: program(gl, DECAL_VS, decalFS(pal, defs)), bit: program(gl, BIT_VS, bitFS(pal, defs)) };
      samplers(progs[key].decal); samplers(progs[key].bit);
    }
    return progs[key];
  }

  const buf = (data, usage = gl.STATIC_DRAW) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, usage); return b; };
  const inst = (b, i, size, stride, off) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, off * 4);
    gl.vertexAttribDivisor(i, 1);
  };
  function batch(setup) {
    const vao = gl.createVertexArray(), ib = gl.createBuffer();
    gl.bindVertexArray(vao);
    setup(ib);
    gl.bindVertexArray(null);
    return { vao, ib, version: -1, cap: 0 };
  }
  const decals = batch((ib) => {
    buf(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]));
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, ib);
    inst(ib, 1, 4, 8, 0); inst(ib, 2, 4, 8, 4);
  });
  const mesh = prism();
  const prismBatch = () => batch((ib) => {
    buf(mesh.pos); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    buf(mesh.nrm); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, ib);
    inst(ib, 2, 4, 8, 0); inst(ib, 3, 4, 8, 4);
  });
  // cast: the shadow casters' own instances (r_casing_shadow_dist / _max: a subset of the
  // drawn ones), so drawing and the shadows don't upload over each other every frame.
  const bits = prismBatch(), cast = prismBatch();
  // Upload a ring's records when they changed (the whole valid range: slots 0..count).
  function upload(b, ring) {
    if (b.version === ring.version) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, b.ib);
    if (b.cap !== ring.data.length) { gl.bufferData(gl.ARRAY_BUFFER, ring.data.byteLength, gl.DYNAMIC_DRAW); b.cap = ring.data.length; }
    if (ring.count) gl.bufferSubData(gl.ARRAY_BUFFER, 0, ring.data, 0, ring.count * ring.stride);
    b.version = ring.version;
  }

  const stats = { decals: 0, bits: 0, draws: 0 };
  // m: {decals?: ring, bits?: ring, kinds?: [{len, rad, color, base}]}; common(p) sets the
  // shared lighting uniforms on a program (the renderer's), vp the view-projection,
  // cam {eye, pxAngle (radians per pixel)}: the decals' on-screen size floor.
  // lift: r_casing_shadows on (the casings shade from CASING_LIFT off, BIT_DEPTH_VS's pull).
  function draw(m, defs, vp, common, cam = null, lift = false) {
    stats.decals = stats.bits = stats.draws = 0;
    if (!m) return;
    const p = progsFor(defs);
    if (m.bits?.count && m.kinds) {
      upload(bits, m.bits);
      common(p.bit);
      gl.uniformMatrix4fv(loc(gl, p.bit, "uVP"), false, vp);
      const { dims, cols, base } = kindUniforms(m.kinds);
      gl.uniform2fv(loc(gl, p.bit, "uKDim[0]"), dims);
      gl.uniform3fv(loc(gl, p.bit, "uKCol[0]"), cols);
      gl.uniform1fv(loc(gl, p.bit, "uKBase[0]"), base);
      gl.uniform1f(loc(gl, p.bit, "uLift"), lift ? 1 : 0);
      gl.bindVertexArray(bits.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.n, m.bits.count);
      stats.bits = m.bits.count; stats.draws++;
    }
    if (m.decals?.count) {
      upload(decals, m.decals);
      common(p.decal);
      gl.uniformMatrix4fv(loc(gl, p.decal, "uVP"), false, vp);
      gl.uniform4f(loc(gl, p.decal, "uCam"), cam?.eye[0] ?? 0, cam?.eye[1] ?? 0, cam?.eye[2] ?? 0, cam?.pxAngle ?? 0);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-1, -4); // on the face, never z-fighting it
      gl.bindVertexArray(decals.vao);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, m.decals.count);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      stats.decals = m.decals.count; stats.draws++;
    }
    gl.bindVertexArray(null);
  }
  // The casings into the depth target bound now (r_casing_shadows): one instanced draw.
  // vp: the shadow view's; cull: [x, y, z, range] of the light (null: every casing);
  // pull: the sun's [x, y, z (toward it), metres], a point light's pointPull.
  // Leaves its program in use: the caller rebinds its own. Returns whether it drew.
  let depthProg = null;
  const depth = { draws: 0, casings: 0, ver: null };
  function drawDepth(m, vp, cull = null, pull = null) {
    if (!m?.bits?.count || !m.kinds) return false;
    if (!depthProg) depthProg = program(gl, BIT_DEPTH_VS, DEPTH_ONLY_FS);
    upload(cast, m.bits);
    depth.ver = m.bits.version;
    gl.useProgram(depthProg);
    gl.uniformMatrix4fv(loc(gl, depthProg, "uVP"), false, vp);
    gl.uniform2fv(loc(gl, depthProg, "uKDim[0]"), kindUniforms(m.kinds).dims);
    gl.uniform4f(loc(gl, depthProg, "uCull"), cull?.[0] ?? 0, cull?.[1] ?? 0, cull?.[2] ?? 0, cull?.[3] ?? 0);
    gl.uniform4f(loc(gl, depthProg, "uPull"), pull?.[0] ?? 0, pull?.[1] ?? 0, pull?.[2] ?? 0, pull?.[3] ?? 0);
    gl.bindVertexArray(cast.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.n, m.bits.count);
    gl.bindVertexArray(null);
    depth.draws++; depth.casings += m.bits.count;
    return true;
  }
  // This frame's depth draws and the casings they drew (resetDepth at the frame's start).
  const resetDepth = () => { depth.draws = depth.casings = 0; depth.ver = null; };
  return { draw, drawDepth, resetDepth, stats: () => ({ ...stats, depthDraws: depth.draws, depthCasings: depth.casings, depthStale: depth.ver !== null && cast.version !== depth.ver }) };
}
