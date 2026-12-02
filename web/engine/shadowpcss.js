// Sun PCSS (r_shadow_aa pcss: percentage-closer soft shadows): after the sun's depth pass,
// each cascade's depth is copied at half resolution, the nearest of each 2x2 (blockers never
// missed), into an RGBA16F array the lit shader reads as numbers (the depth map itself only
// compares). gen/glsl/shadow.js shPcss searches it for blockers around a point, sizes the
// penumbra from their distance (contact hardening: sharp where a thing touches the ground,
// wide under a wall's top), and filters with a tent of that width, on a coarser cascade when
// the fine one would need more than PCSS_MAX_R texels (the tent's taps stay bounded).
// WebGL: a fragment pass a cascade (PCSS_MIN_FS); WebGPU: compute (PCSS_MIN_WGSL).
export const PCSS_SUN = 0.05; // the penumbra's widening per metre between blocker and receiver: shadow.js
export const PCSS_MAX_R = 6.0; // shTentWide's widest half-width (texels): shadow.js

// The depth copy's size for a shadow map of size (half, at least 1).
export const pcssSize = (size) => Math.max(1, size >> 1);

export const PCSS_MIN_FS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2DArray uDepth; uniform int uLayer;
out vec4 o;
void main(){
  ivec2 p = ivec2(gl_FragCoord.xy) * 2, hi = textureSize(uDepth, 0).xy - 1;
  float d = min(min(texelFetch(uDepth, ivec3(p, uLayer), 0).r, texelFetch(uDepth, ivec3(min(p + ivec2(1, 0), hi), uLayer), 0).r),
                min(texelFetch(uDepth, ivec3(min(p + ivec2(0, 1), hi), uLayer), 0).r, texelFetch(uDepth, ivec3(min(p + ivec2(1, 1), hi), uLayer), 0).r));
  o = vec4(d, 0.0, 0.0, 1.0);
}`;

export const PCSS_WG = 8;
export const PCSS_MIN_WGSL = `
struct Params { layer: u32, size: u32, pad0: u32, pad1: u32 };
@group(0) @binding(0) var dep: texture_depth_2d_array;
@group(0) @binding(1) var dst: texture_storage_2d_array<rgba16float, write>;
@group(0) @binding(2) var<uniform> P: Params;
@compute @workgroup_size(${PCSS_WG}, ${PCSS_WG})
fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= P.size || g.y >= P.size) { return; }
  let p = vec2i(g.xy) * 2;
  let hi = vec2i(textureDimensions(dep)) - 1;
  let l = i32(P.layer);
  let d = min(min(textureLoad(dep, p, l, 0), textureLoad(dep, min(p + vec2i(1, 0), hi), l, 0)),
              min(textureLoad(dep, min(p + vec2i(0, 1), hi), l, 0), textureLoad(dep, min(p + vec2i(1, 1), hi), l, 0)));
  textureStore(dst, vec2i(g.xy), l, vec4f(d, 0.0, 0.0, 1.0));
}`;
export const pcssParams = (layer, size) => new Uint32Array([layer, size, 0, 0]).buffer;
