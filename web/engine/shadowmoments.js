// Sun shadow moments (r_shadow_aa moments: EVSM, exponential variance shadow maps): after
// the sun's depth pass, each cascade's depth becomes four moments, (exp(c x), its square,
// -exp(-c x), its square) with x the depth warped to [-1, 1], blurred by a separable Gaussian
// into an RGBA16F array layer. gen/glsl/shadow.js shMoments samples them filtered (one tap,
// any sub-texel position: smooth edges, no PCF steps) and bounds the lit share by Chebyshev.
//
// The blur's half-width grows on the near cascades like the tent's (shadow.js shadowIn): a
// wall's penumbra as wide in metres as on the whole map's layer, within MAX_R.
// Two passes a cascade: horizontal (from the depth map) into a scratch layer, vertical into
// the moments' layer. WebGL: fragment passes (MOM_H_FS, MOM_V_FS: the depth read through a
// sampler with compare off); WebGPU: compute (MOM_H_WGSL, MOM_V_WGSL).
export const SHM_C = 5.54; // exp(c)² must fit in fp16 (65504): shadow.js SHM_C
export const BASE_R = 3; // texels each side on the whole map's layer
export const MAX_R = 8;

// The blur's half-width on cascade i (texel: metres a texel of each, the last the whole map's).
export function momRadius(texel, i) {
  const last = texel[texel.length - 1];
  return Math.max(1, Math.min(MAX_R, Math.round(BASE_R * Math.max(1, last / texel[i]))));
}

// Normalised Gaussian weights for taps -r..r (sigma r / 2), padded to MAX_R + 1 (centre first).
export function momWeights(r) {
  const s = r / 2, w = [];
  for (let k = 0; k <= MAX_R; k++) w.push(k <= r ? Math.exp(-(k * k) / (2 * s * s)) : 0);
  const sum = w[0] + 2 * w.slice(1).reduce((a, b) => a + b, 0);
  return w.map((v) => v / sum);
}

const MOMENTS_GLSL = `
vec4 momOf(float d){
  float x = clamp(2.0*d - 1.0, -1.0, 1.0), p = exp(${SHM_C.toFixed(2)} * x), n = -exp(-${SHM_C.toFixed(2)} * x);
  return vec4(p, p*p, n, n*n);
}`;

// WebGL: a full-screen triangle (shaders.js SKY_VS) over the cascade's square.
export const MOM_H_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2DArray uDepth; uniform int uLayer; uniform int uR; uniform float uW[${MAX_R + 1}];
out vec4 o;
${MOMENTS_GLSL}
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy), sz = textureSize(uDepth, 0).xy;
  vec4 s = uW[0] * momOf(texelFetch(uDepth, ivec3(p, uLayer), 0).r);
  for (int k = 1; k <= ${MAX_R}; k++) {
    if (k > uR) break;
    s += uW[k] * (momOf(texelFetch(uDepth, ivec3(clamp(p + ivec2(k, 0), ivec2(0), sz - 1), uLayer), 0).r)
                + momOf(texelFetch(uDepth, ivec3(clamp(p - ivec2(k, 0), ivec2(0), sz - 1), uLayer), 0).r));
  }
  o = s;
}`;
export const MOM_V_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D uSrc; uniform int uR; uniform float uW[${MAX_R + 1}];
out vec4 o;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy), sz = textureSize(uSrc, 0);
  vec4 s = uW[0] * texelFetch(uSrc, p, 0);
  for (int k = 1; k <= ${MAX_R}; k++) {
    if (k > uR) break;
    s += uW[k] * (texelFetch(uSrc, clamp(p + ivec2(0, k), ivec2(0), sz - 1), 0) + texelFetch(uSrc, clamp(p - ivec2(0, k), ivec2(0), sz - 1), 0));
  }
  o = s;
}`;

// WebGPU: compute, 8x8 a group. P: (layer, r, size, 0); W: the weights (MAX_R + 1, padded to vec4s).
export const MOM_WG = 8;
const WGSL_COMMON = `
struct Params { layer: u32, r: u32, size: u32, pad: u32, w: array<vec4f, ${Math.ceil((MAX_R + 1) / 4)}> };
fn wAt(p: Params, k: u32) -> f32 { return p.w[k / 4u][k % 4u]; }
fn momOf(d: f32) -> vec4f {
  let x = clamp(2.0*d - 1.0, -1.0, 1.0);
  let p = exp(${SHM_C.toFixed(2)} * x);
  let n = -exp(-${SHM_C.toFixed(2)} * x);
  return vec4f(p, p*p, n, n*n);
}`;
export const MOM_H_WGSL = `${WGSL_COMMON}
@group(0) @binding(0) var dep: texture_depth_2d_array;
@group(0) @binding(1) var dst: texture_storage_2d<rgba16float, write>;
@group(0) @binding(2) var<uniform> P: Params;
@compute @workgroup_size(${MOM_WG}, ${MOM_WG})
fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= P.size || g.y >= P.size) { return; }
  let p = vec2i(g.xy);
  let hi = i32(P.size) - 1;
  var s = wAt(P, 0u) * momOf(textureLoad(dep, p, i32(P.layer), 0));
  for (var k = 1u; k <= P.r; k++) {
    let a = vec2i(min(p.x + i32(k), hi), p.y);
    let b = vec2i(max(p.x - i32(k), 0), p.y);
    s += wAt(P, k) * (momOf(textureLoad(dep, a, i32(P.layer), 0)) + momOf(textureLoad(dep, b, i32(P.layer), 0)));
  }
  textureStore(dst, p, s);
}`;
export const MOM_V_WGSL = `${WGSL_COMMON}
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var dst: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var<uniform> P: Params;
@compute @workgroup_size(${MOM_WG}, ${MOM_WG})
fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= P.size || g.y >= P.size) { return; }
  let p = vec2i(g.xy);
  let hi = i32(P.size) - 1;
  var s = wAt(P, 0u) * textureLoad(src, p, 0);
  for (var k = 1u; k <= P.r; k++) {
    s += wAt(P, k) * (textureLoad(src, vec2i(p.x, min(p.y + i32(k), hi)), 0) + textureLoad(src, vec2i(p.x, max(p.y - i32(k), 0)), 0));
  }
  textureStore(dst, p, i32(P.layer), s);
}`;

// The uniform block of a WebGPU pass: Params as 4 u32 + the weights.
export function momParams(layer, r, size) {
  const n = Math.ceil((MAX_R + 1) / 4) * 4, buf = new ArrayBuffer(16 + n * 4);
  new Uint32Array(buf, 0, 4).set([layer, r, size, 0]);
  new Float32Array(buf, 16, n).set(momWeights(r));
  return buf;
}
