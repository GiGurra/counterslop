// The renderer's GLSL programs, one copy for both backends: engine/gl.js compiles
// them, engine/gpu (WebGPU) translates them to WGSL (engine/gpu/wgsl.js).
import { prelude, shaderProbe } from "../gen/glsl/index.js";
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

// The map's materials and their shading, from what a fragment (or a ray's hit:
// engine/gpu/raytrace.js) gives: world position, pattern origin, normal, face uv + size,
// material. mapSurf builds the Surf, mapLit shades, lights and fogs it.
// used: the material indices this map's boxes use (null = all); only those compile and
// dispatch (a map pays for its own materials only; ids stay the registry's).
function mapLibrary(pal, materials, defs, used) {
  const mats = materials.map((m, i) => [m, i]).filter(([, i]) => !used || used.has(i));
  // Dev probe only (web/dev/matprobe.js "one-material"): a single material called outright, no
  // branch on the material id, to see what the dispatch costs a shader compiler (tk_8293f5b9).
  const one = shaderProbe()?.oneMaterial && mats.length === 1;
  const dispatch = one ? `return mat_${mats[0][0].name}(s);` : mats.map(([m, i]) => `if (k == ${i}) return mat_${m.name}(s);`).join("\n  ");
  return `${prelude(pal, defs)}
${SURF}
// Emissive amount a material may set (0..1): that much of its colour is shown unlit
// (screens, neon, LEDs glow in the shade). main() resets it before every shade().
float gEmit;
${mats.map(([m]) => `//@file assets/materials/${m.name}.js\n${m.glsl}`).join("\n")}
//@file engine/shaders.js (map)
vec3 shade(Surf s, int k){
  ${dispatch}${one ? "" : "\n  return vec3(1.0, 0.0, 1.0);"}
}
// The pattern space: the world for the map, a mover's own space for its
// boxes (org: where it has moved; the ship's carpet goes with the ship).
// Lighting and fog use the real world position.
Surf mapSurf(vec3 world, vec3 org, vec3 nrm, vec4 face){
  Surf s;
  vec3 pw = world - org;
  s.world = pw; s.n = normalize(nrm); s.uv = face.xy; s.sz = face.zw;
  s.wuv = abs(s.n.x) > 0.5 ? pw.zy : abs(s.n.y) > 0.5 ? pw.xz : pw.xy;
  s.top = s.n.y > 0.5;
  return s;
}
vec3 mapLit(Surf s, int k, vec3 world){
  float ao = s.top ? 1.0 : mix(0.55, 1.0, smoothstep(0.0, 1.6, s.world.y));
  gEmit = 0.0;
  vec3 col = shade(s, k);
  vec3 lit = light(col, world, s.n, ao);
#ifdef RT_CONTACT
  gSun *= 1.0 - clamp(gEmit, 0.0, 1.0);
#endif
#ifdef RT_DENOISE
  gDnSun *= 1.0 - clamp(gEmit, 0.0, 1.0); gDnLocU *= 1.0 - clamp(gEmit, 0.0, 1.0);
#endif
  return fog(mix(lit, col, clamp(gEmit, 0.0, 1.0)), world);
}`;
}
export function mapFS(pal, materials, defs, used = null) {
  return `${mapLibrary(pal, materials, defs, used)}
//@file engine/shaders.js (map main)
in vec3 vWorld; in vec3 vNrm; in vec4 vFace; in vec3 vOrg; flat in int vKind;
out vec4 outCol;
void main(){ outCol = vec4(mapLit(mapSurf(vWorld, vOrg, vNrm, vFace), vKind, vWorld), 1.0); }`;
}

export const SOLID_VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aNrm;
uniform mat4 uVP; uniform mat4 uModel;
out vec3 vWorld; out vec3 vNrm;
void main(){ vec4 w = uModel * vec4(aPos, 1.0); vWorld = w.xyz; vNrm = mat3(uModel) * aNrm; gl_Position = uVP * w; }`;

// A solid (players, props, the viewmodel): flat colour, lit, a rim, emissive share.
const SOLID_LIT = `vec3 solidLit(vec3 world, vec3 nrm, vec3 color, float emit){
  vec3 n = normalize(nrm);
  vec3 v = normalize(uEye - world);
  float rim = pow(1.0 - max(dot(n, v), 0.0), 3.0);
  vec3 c = light(color, world, n, 1.0) + rim*0.35*color;
  c = mix(c, color*1.4, emit);
#ifdef RT_CONTACT
  gSun *= 1.0 - emit;
#endif
#ifdef RT_DENOISE
  gDnSun *= 1.0 - emit; gDnLocU *= 1.0 - emit;
#endif
  return fog(c, world);
}`;
export function solidFS(pal, defs) {
  return `${prelude(pal, defs)}
//@file engine/shaders.js (solid)
in vec3 vWorld; in vec3 vNrm;
uniform vec3 uColor; uniform float uEmit; uniform float uAlpha;
out vec4 outCol;
${SOLID_LIT}
void main(){
#ifdef RT_OVERLAY
  rtOvBegin(0.0); // the tracer's see-through solids: uRtOvVis, the renderer's rays per solid
#endif
  outCol = vec4(solidLit(vWorld, vNrm, uColor, uEmit), uAlpha);
}`;
}

// The ray tracer's shading library (engine/gpu/raytrace.js, translated with
// translateProgram's compute option): the map's materials, the solids' and the sky's
// shading as above, lit with shadow rays (RT_SHADOWS: gen/glsl shadow.js, lights.js call
// rtShadow, defined in the tracer's WGSL). Roots: rtShadeMap, solidLit, sky.
// derivKinds: the materials that reach fwidth (wgsl.js fwidthCounts): only those run the
// two extra record passes for their derivatives (aa 1); aa 0 uses the cone width alone.
export const RT_ROOTS = ["rtShadeMap", "solidLit", "sky"];
export function rtLibrary(pal, materials, defs, used, sky, derivKinds = null) {
  const need = derivKinds ? [...derivKinds].sort((a, b) => a - b).map((k) => `k == ${k}`).join(" || ") || "false" : "true";
  return `${mapLibrary(pal, materials, ["RT_SHADOWS", ...defs], used)}
//@file engine/shaders.js (solid)
${SOLID_LIT}
uniform int uSkyMode;
//@file assets/sky.js
${sky}
//@file engine/shaders.js (ray tracer)
bool rtMatDerivs(int k){ return ${need}; }
// A hit on a map box: at world, its neighbouring pixels' points world + dpx / + dpy (face
// uv + duvx / + duvy), cone the isotropic footprint width; aa 1: derivatives from the
// two record runs, 0: the cone.
vec3 rtShadeMap(vec3 world, vec3 org, vec3 nrm, vec4 face, int k, vec3 dpx, vec2 duvx, vec3 dpy, vec2 duvy, float cone, int aa){
  rtDerivCone(cone);
  if (aa == 1 && rtMatDerivs(k)) {
    rtDerivMode(1);
    shade(mapSurf(world + dpx, org, nrm, face + vec4(duvx, 0.0, 0.0)), k);
    rtDerivMode(2);
    shade(mapSurf(world + dpy, org, nrm, face + vec4(duvy, 0.0, 0.0)), k);
    rtDerivMode(0);
  } else {
    rtDerivMode(3);
  }
  return mapLit(mapSurf(world, org, nrm, face), k, world);
}`;
}

// Depth-only pass from the sun: map (uModel = identity) and solids share it.
export const DEPTH_VS = `#version 300 es
layout(location=0) in vec3 aPos;
uniform mat4 uVP; uniform mat4 uModel;
void main(){ gl_Position = uVP * uModel * vec4(aPos, 1.0); }`;
// DEPTH_VS for many solids in one draw (WebGPU's shadow casters, tk_9cc620db): each instance's
// model matrix from an instance buffer (columns aM0..aM3), the same product as DEPTH_VS's.
export const DEPTH_INST_VS = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 aM0; layout(location=2) in vec4 aM1; layout(location=3) in vec4 aM2; layout(location=4) in vec4 aM3;
uniform mat4 uVP;
void main(){ mat4 model = mat4(aM0, aM1, aM2, aM3); gl_Position = uVP * model * vec4(aPos, 1.0); }`;
export const DEPTH_FS = `#version 300 es
precision mediump float;
out vec4 o;
void main(){ o = vec4(1.0); }`;

// The WebGL renderer's depth-only passes (sun cascades, lamp tiles, light cube faces, casings): no
// output at all. Their targets have no colour attachment, and WebGPU runs them with no fragment
// stage; a fragment shader that writes a colour nobody stores still runs per fragment on some
// drivers (ANGLE on Metal: the sun's depth pass 5.7x WebGPU's on the operator's M4; tk_8293f5b9).
export const DEPTH_ONLY_FS = `#version 300 es
precision mediump float;
void main(){}`;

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
precision highp int;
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
precision highp int;
uniform highp sampler2D uDepthSrc; uniform vec2 uCopyOff;
void main(){ gl_FragDepth = texelFetch(uDepthSrc, ivec2(gl_FragCoord.xy + uCopyOff), 0).r; }`;
