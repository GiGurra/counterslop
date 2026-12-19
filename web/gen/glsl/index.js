// Assemble GLSL from chunks: a tiny #include by concatenation, no build step.
import { NOISE } from "./noise.js";
import { PATTERNS } from "./patterns.js";
import { LIGHTING } from "./lighting.js";
import { SHADOW } from "./shadow.js";

export { NOISE, PATTERNS, LIGHTING, SHADOW };

// vec3 constants from a {name: [r,g,b]} palette: sand -> PAL_SAND.
export function paletteGlsl(pal) {
  return Object.entries(pal)
    .map(([k, c]) => `const vec3 PAL_${k.replace(/[A-Z]/g, (m) => "_" + m).toUpperCase()} = vec3(${c.map(f).join(", ")});`)
    .join("\n");
}

// Dev only: shader variants to compare on one GPU (web/dev/matprobe.js: the hash, the fragment
// int precision; tk_8293f5b9). {noise?: a NOISE replacement, highpInt?: false drops the int
// precision line}. Read when a renderer builds its shaders; null (always, in the game) = as is.
let probe = null;
export function setShaderProbe(p) { probe = p; }
export const shaderProbe = () => probe; // engine/shaders.js: the one-material dispatch

const f = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(x));

// Fragment shader prelude shared by every lit shader.
// Each chunk starts with a //@file line: a comment to GL, the source name in the
// WebGPU translator's errors (engine/gpu/wgsl.js).
// defines: names #defined before the chunks (HAS_LIGHTS, HAS_LIGHT_SHADOWS: gen/glsl/lights.js).
export function prelude(pal, defines = []) {
  const src = preludeIn(pal, defines);
  return probe?.highpInt === false ? src.replace(/^precision highp int;.*$/m, "") : src; // the probe's no-highp-int variant only
}
function preludeIn(pal, defines) {
  return `#version 300 es
precision highp float;
precision highp int; // a fragment shader's ints default to mediump: 16 bits on mobile GPUs (light-list offsets overflowed)
${defines.map((d) => `#define ${d}`).join("\n")}
//@file assets/palette.js
${paletteGlsl(pal)}
//@file gen/glsl/noise.js
${probe?.noise ?? NOISE}
//@file gen/glsl/patterns.js
${PATTERNS}
//@file gen/glsl/lighting.js
${LIGHTING}`;
}
