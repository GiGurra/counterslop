// The renderer's GLSL programs, one copy for both backends: engine/gl.js compiles
// them, engine/gpu (WebGPU) translates them to WGSL (engine/gpu/wgsl.js).
import { prelude } from "../gen/glsl/index.js";
import { FXAA } from "../gen/glsl/fxaa.js";

export const MAP_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
layout(location=2) in vec4 aFace; layout(location=3) in float aKind;
layout(location=4) in vec3 aOrg; // a mover's offset (its faces are patterned in its own space); 0 for the map
uniform mat4 uVP;
out vec3 vWorld; out vec3 vNrm; out vec4 vFace; out vec3 vOrg; flat out int vKind;
void main(){ vWorld = aPos; vNrm = aNrm; vFace = aFace; vOrg = aOrg; vKind = int(aKind + 0.5); gl_Position = uVP * vec4(aPos, 1.0); }`;

// Surface handed to every material function.
export const SURF = `struct Surf {
  vec3 world; vec3 n;
  vec2 uv;   // face-local, in metres from the box corner
  vec2 sz;   // face size in metres
  vec2 wuv;  // world-aligned uv, continuous across neighbouring boxes
  bool top;  // upward-facing
};`;

// used: the material indices this map's boxes use (null = all); only those compile and
// dispatch (a map pays for its own materials only; ids stay the registry's).
export function mapFS(pal, materials, defs, used = null) {
  const mats = materials.map((m, i) => [m, i]).filter(([, i]) => !used || used.has(i));
  const dispatch = mats.map(([m, i]) => `if (k == ${i}) return mat_${m.name}(s);`).join("\n  ");
  return `${prelude(pal, defs)}
in vec3 vWorld; in vec3 vNrm; in vec4 vFace; in vec3 vOrg; flat in int vKind;
out vec4 outCol;
${SURF}
// Emissive amount a material may set (0..1): that much of its colour is shown unlit
// (screens, neon, LEDs glow in the shade). main() resets it before every shade().
float gEmit;
${mats.map(([m]) => `//@file assets/materials/${m.name}.js\n${m.glsl}`).join("\n")}
//@file engine/shaders.js (map)
vec3 shade(Surf s, int k){
  ${dispatch}
  return vec3(1.0, 0.0, 1.0);
}
void main(){
  Surf s;
  // The pattern space: the world for the map, a mover's own space for its
  // boxes (vOrg: where it has moved; the ship's carpet goes with the ship).
  // Lighting and fog use the real world position.
  vec3 pw = vWorld - vOrg;
  s.world = pw; s.n = normalize(vNrm); s.uv = vFace.xy; s.sz = vFace.zw;
  s.wuv = abs(s.n.x) > 0.5 ? pw.zy : abs(s.n.y) > 0.5 ? pw.xz : pw.xy;
  s.top = s.n.y > 0.5;
  float ao = s.top ? 1.0 : mix(0.55, 1.0, smoothstep(0.0, 1.6, pw.y));
  gEmit = 0.0;
  vec3 col = shade(s, vKind);
  vec3 lit = light(col, vWorld, s.n, ao);
  outCol = vec4(fog(mix(lit, col, clamp(gEmit, 0.0, 1.0)), vWorld), 1.0);
}`;
}

export const SOLID_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
uniform mat4 uVP; uniform mat4 uModel;
out vec3 vWorld; out vec3 vNrm;
void main(){ vec4 w = uModel * vec4(aPos, 1.0); vWorld = w.xyz; vNrm = mat3(uModel) * aNrm; gl_Position = uVP * w; }`;

export function solidFS(pal, defs) {
  return `${prelude(pal, defs)}
in vec3 vWorld; in vec3 vNrm;
uniform vec3 uColor; uniform float uEmit; uniform float uAlpha;
out vec4 outCol;
void main(){
  vec3 n = normalize(vNrm);
  vec3 v = normalize(uEye - vWorld);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 c = light(uColor, vWorld, n, 1.0) + rim*0.35*uColor;
  c = mix(c, uColor*1.4, uEmit);
  outCol = vec4(fog(c, vWorld), uAlpha);
}`;
}

// Depth-only pass from the sun: map (uModel = identity) and solids share it.
export const DEPTH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uVP; uniform mat4 uModel;
void main(){ gl_Position = uVP * uModel * vec4(aPos, 1.0); }`;
export const DEPTH_FS = `#version 300 es
precision mediump float;
out vec4 o;
void main(){ o = vec4(1.0); }`;

export const SKY_VS = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vNdc;
void main(){ vNdc = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }`;

export function skyFS(pal, sky) {
  return `${prelude(pal)}
in vec2 vNdc;
uniform vec3 uFwd, uRight, uUp; uniform vec2 uTan; uniform int uSkyMode;
out vec4 outCol;
//@file assets/sky.js
${sky}
//@file engine/shaders.js (sky)
void main(){
  vec3 d = normalize(uFwd + vNdc.x*uTan.x*uRight + vNdc.y*uTan.y*uUp);
  outCol = vec4(sky(d), 1.0);
}`;
}

// Post pass: the offscreen target onto the canvas (upscaled when the render scale is
// below 100%), through FXAA when that is on.
export const POST_FS = `#version 300 es
precision highp float;
uniform sampler2D uSrc; uniform vec2 uTexel; uniform int uFxaa; uniform vec2 uOutTexel; uniform int uDown;
in vec2 vNdc; out vec4 outCol;
${FXAA}
// Supersampled (render scale > 100%): four bilinear taps a quarter of an output pixel
// off the centre, a box over the output pixel's footprint (exact at 200%: 2x2 texels).
vec3 down(vec2 uv){
  vec2 o = 0.25 * uOutTexel;
  return 0.25 * (texture(uSrc, uv + vec2(-o.x, -o.y)).rgb + texture(uSrc, uv + vec2(o.x, -o.y)).rgb
               + texture(uSrc, uv + vec2(-o.x, o.y)).rgb + texture(uSrc, uv + vec2(o.x, o.y)).rgb);
}
void main(){
  vec2 uv = vNdc * 0.5 + 0.5;
  outCol = vec4(uFxaa == 1 ? fxaa(uSrc, uv, uTexel) : uDown == 1 ? down(uv) : texture(uSrc, uv).rgb, 1.0);
}`;


// Depth tiles where only whole textures can be copied or cleared (WebGPU: the lamp
// shadow atlases): DEPTH_FILL_VS covers the viewport at depth 1 (a tile's clear, with
// DEPTH_FS; drawn with the depth test off); DEPTH_COPY_FS writes the depth of the
// texel uCopyOff away in uDepthSrc (a static tile into a live one).
export const DEPTH_FILL_VS = `#version 300 es
layout(location=0) in vec2 aPos;
void main(){ gl_Position = vec4(aPos, 1.0, 1.0); }`;
export const DEPTH_COPY_FS = `#version 300 es
precision highp float;
uniform highp sampler2D uDepthSrc; uniform vec2 uCopyOff;
void main(){ gl_FragDepth = texelFetch(uDepthSrc, ivec2(gl_FragCoord.xy + uCopyOff), 0).r; }`;
