import { test } from "node:test";
import assert from "node:assert/strict";
import { translateProgram, uniformLayout, writeUniform, WgslError } from "./wgsl.js";
import { MAP_VS, mapFS, SOLID_VS, solidFS, DEPTH_VS, DEPTH_FS, SKY_VS, skyFS, POST_FS, DEPTH_FILL_VS, DEPTH_COPY_FS } from "../shaders.js";
import { DECAL_VS, decalFS, BIT_VS, bitFS } from "../instanced.js";
import { MATERIALS } from "../../assets/materials/index.js";
import { PALETTE } from "../../assets/palette.js";
import { SKY } from "../../assets/sky.js";

const VARIANTS = [[], ["HAS_LIGHTS"], ["HAS_LIGHTS", "HAS_LIGHT_SHADOWS"]];
const FS = (body, decls = "") => `#version 300 es
precision highp float;
${decls}
out vec4 outCol;
void main(){ ${body} }`;
const VS = "#version 300 es\nlayout(location=0) in vec2 aPos;\nvoid main(){ gl_Position = vec4(aPos, 0.0, 1.0); }";
const tr = (body, decls) => translateProgram({ vs: VS, fs: FS(body, decls), name: "t" });

test("every material translates, alone and all together, in every lighting variant", () => {
  for (const defs of VARIANTS) {
    const all = translateProgram({ vs: MAP_VS, fs: mapFS(PALETTE, MATERIALS, defs), name: "map", defines: [] });
    assert.ok(all.code.includes("fn _fs("));
    for (const m of MATERIALS) assert.ok(all.code.includes(`fn mat_${m.name}(`), m.name);
  }
  MATERIALS.forEach((m, i) => {
    const one = translateProgram({ vs: MAP_VS, fs: mapFS(PALETTE, MATERIALS, [], new Set([i])), name: m.name });
    assert.ok(one.code.includes(`fn mat_${m.name}(`), m.name);
  });
});

test("the renderer's other programs translate (solid, depth, sky, post)", () => {
  for (const defs of VARIANTS) {
    const s = translateProgram({ vs: SOLID_VS, fs: solidFS(PALETTE, defs), draw: ["uModel", "uColor", "uEmit", "uAlpha"], name: "solid" });
    assert.deepEqual(Object.keys(s.D.fields).sort(), ["uAlpha", "uColor", "uEmit", "uModel"]);
    assert.ok(!("uModel" in s.U.fields));
  }
  const d = translateProgram({ vs: DEPTH_VS, fs: DEPTH_FS, name: "depth" });
  assert.equal(d.bindings.length, 0);
  const sky = translateProgram({ vs: SKY_VS, fs: skyFS(PALETTE, SKY), name: "sky" });
  assert.ok("uSkyMode" in sky.U.fields);
  const post = translateProgram({ vs: SKY_VS, fs: POST_FS, flipY: false, name: "post" });
  assert.deepEqual(post.bindings.map((b) => `${b.kind}:${b.name}`), ["texture:uSrc", "sampler:uSrc"]);
  assert.ok(!post.code.includes("-_glPosition.y"), "the canvas pass keeps GL's y");
});

test("decals, casings and the depth-tile programs translate; gl_FragDepth, no colour outputs", () => {
  for (const defs of VARIANTS) {
    const d = translateProgram({ vs: DECAL_VS, fs: decalFS(PALETTE, defs), name: "decal" });
    assert.deepEqual(d.attribs.map((a) => a.name), ["aCorner", "aA", "aB"]);
    const b = translateProgram({ vs: BIT_VS, fs: bitFS(PALETTE, defs), name: "bit" });
    assert.equal(b.U.fields.uKBase.wgsl, "array<vec4f, 8>", "a float array widens to vec4");
  }
  translateProgram({ vs: DEPTH_FILL_VS, fs: DEPTH_FS, name: "fill" });
  const fill = translateProgram({ vs: DEPTH_FILL_VS, fs: "#version 300 es\nprecision highp float;\nvoid main(){}", name: "none" });
  assert.ok(!fill.code.includes("struct _FSOut"), "no outputs: no output struct");
  assert.match(fill.code, /@fragment fn _fs\(_in: _FSIn\) \{/);
  const copy = translateProgram({ vs: DEPTH_FILL_VS, fs: DEPTH_COPY_FS, name: "copy" });
  assert.match(copy.code, /@builtin\(frag_depth\) _fd: f32/);
  assert.match(copy.code, /_out\._fd = _glFragDepth;/);
  assert.deepEqual(copy.bindings.map((b) => `${b.kind}:${b.name}:${b.sampleType}`), ["texture:uDepthSrc:unfilterable-float"]);
  assert.throws(() => translateProgram({ vs: "#version 300 es\nvoid main(){ gl_FragDepth = 1.0; gl_Position = vec4(0.0); }", fs: DEPTH_FS, name: "v" }), /gl_FragDepth in a vertex shader/);
});

test("only what main reaches is emitted: unused functions, uniforms and samplers drop out", () => {
  const r = tr("outCol = vec4(used(), 0.0, 0.0, 1.0);", "uniform float uA; uniform float uB; uniform sampler2D uT;\nfloat used(){ return uA; }\nfloat unused(){ return uB + texture(uT, vec2(0.0)).r; }");
  assert.ok(r.code.includes("fn used("));
  assert.ok(!r.code.includes("fn unused("));
  assert.deepEqual(Object.keys(r.U.fields), ["uA"]);
  assert.equal(r.bindings.length, 0);
});

test("GLSL idioms map to their WGSL forms", () => {
  const r = tr(`float a = mod(uX, 2.0); vec3 c = clamp(uV, 0.0, 1.0); float t = uX > 0.5 ? 1.0 : 0.0;
    vec2 m = step(0.5, uV.xy); float w = atan(uV.y, uV.x); float k = float(int(uX) + 1);
    outCol = vec4(c * a + t + m.x + w + k, 1.0);`, "uniform float uX; uniform vec3 uV;");
  assert.match(r.code, /_mod_f32\(_u\.uX, 2\.0\)/);
  assert.match(r.code, /clamp\(_u\.uV, vec3f\(0\.0\), vec3f\(1\.0\)\)/);
  assert.match(r.code, /select\(0\.0, 1\.0, \(_u\.uX > 0\.5\)\)/);
  assert.match(r.code, /step\(vec2f\(0\.5\), _u\.uV\.xy\)/);
  assert.match(r.code, /atan2\(/);
  assert.match(r.code, /f32\(\(i32\(_u\.uX\) \+ 1\)\)/);
  assert.ok(r.code.startsWith("diagnostic(off, derivative_uniformity);"));
});

test("overloads get distinct names; assigned parameters become local copies; sampler parameters split", () => {
  const r = tr("outCol = vec4(f(1.0), f(vec2(1.0)).x, g(2.0), sh(uS, vec3(0.5)));",
    `uniform highp sampler2DShadow uS;
    float f(float x){ return x; } vec2 f(vec2 x){ return x; }
    float g(float x){ x = max(x, 1.0); return x; }
    float sh(highp sampler2DShadow t, vec3 p){ return texture(t, p); }`);
  assert.match(r.code, /fn f_f\(x: f32\)/);
  assert.match(r.code, /fn f_v2\(x: vec2f\)/);
  assert.match(r.code, /fn g\(x_in: f32\) -> f32 \{\n {2}var x: f32 = x_in;/);
  assert.match(r.code, /fn sh\(t_t: texture_depth_2d, t_s: sampler_comparison, p: vec3f\)/);
  assert.match(r.code, /sh\(_t_uS, _s_uS, /);
  assert.deepEqual(r.bindings.map((b) => b.kind + (b.comparison ? "/cmp" : "")), ["texture", "sampler/cmp"]);
});

test("#define, #ifdef/#ifndef/#else and the variant defines", () => {
  const fs = FS("outCol = vec4(V, 0.0, 0.0, 1.0);", "#define ONE 1.0\n#ifdef X\nconst float V = ONE;\n#else\nconst float V = 0.0;\n#endif");
  assert.match(translateProgram({ vs: VS, fs, name: "t", defines: ["X"] }).code, /const V: f32 = 1\.0;/);
  assert.match(translateProgram({ vs: VS, fs, name: "t" }).code, /const V: f32 = 0\.0;/);
});

test("vertex wrapper: clip z to 0..w, y flipped for offscreen passes; varyings by location, ints flat", () => {
  const r = translateProgram({
    vs: "#version 300 es\nlayout(location=0) in vec3 aPos; layout(location=3) in float aK;\nout vec3 vW; flat out int vK;\nvoid main(){ vW = aPos; vK = int(aK); gl_Position = vec4(aPos, 1.0); }",
    fs: "#version 300 es\nprecision highp float;\nin vec3 vW; flat in int vK;\nout vec4 o;\nvoid main(){ o = vec4(vW, float(vK)); }", name: "t",
  });
  assert.match(r.code, /_out\._pos = vec4f\(_glPosition\.x, -_glPosition\.y, \(_glPosition\.z \+ _glPosition\.w\) \* 0\.5, _glPosition\.w\);/);
  assert.match(r.code, /@location\(1\) @interpolate\(flat\) vK: i32/);
  assert.deepEqual(r.attribs.map((a) => [a.name, a.location]), [["aPos", 0], ["aK", 3]]);
});

test("errors name the source file and line (the //@file markers the builders put in)", () => {
  const bad = { name: "broken", glsl: "vec3 mat_broken(Surf s){\n  float x = 1.0;\n  return frobnicate(x);\n}" };
  assert.throws(() => translateProgram({ vs: MAP_VS, fs: mapFS(PALETTE, [bad], []), name: "map" }),
    (e) => e instanceof WgslError && /^assets\/materials\/broken\.js:3: unknown function frobnicate\(\)/.test(e.message) && e.message.includes("return frobnicate(x);"));
  const cases = [
    ["switch (1) {}", "switch is not supported"],
    ["float a[2];", "local arrays are not supported"],
    ["vec3 v = vec3(0.0); v.xy = vec2(1.0);", "multi-component swizzle"],
    ["float a = 1.0; float b = (a = 2.0);", "assignment only as a statement"],
    ["float a = 1.0 + 1;", "+ of float and int"],
  ];
  for (const [body, msg] of cases) assert.throws(() => tr(body + " outCol = vec4(1.0);"), (e) => e instanceof WgslError && e.message.includes(msg) && /^t\.fs:\d+: /.test(e.message), msg);
  assert.throws(() => tr("outCol = vec4(1.0);", "float f(out float x){ x = 1.0; return x; }"), /out\/inout parameters are not supported/);
});

test("a ?: branch that writes a global is refused (select runs both)", () => {
  assert.throws(() => tr("outCol = vec4(uX > 0.0 ? w() : 0.0);", "uniform float uX; float g; float w(){ g = 1.0; return g; }"), /writes a global/);
});

test("uniform layout follows WGSL's uniform rules; writeUniform packs like gl.uniform*", () => {
  const L = uniformLayout([{ name: "a", type: "float" }, { name: "v", type: "vec3" }, { name: "m", type: "mat4" }, { name: "arr", type: "float", n: 3 }, { name: "i", type: "ivec3", n: 2 }, { name: "b", type: "vec2" }]);
  assert.equal(L.fields.a.off, 0);
  assert.equal(L.fields.v.off, 16);
  assert.equal(L.fields.m.off, 32);
  assert.equal(L.fields.arr.off, 96);
  assert.equal(L.fields.arr.stride, 16);
  assert.equal(L.fields.arr.wgsl, "array<vec4f, 3>");
  assert.equal(L.fields.i.off, 144);
  assert.equal(L.fields.b.off, 176);
  assert.equal(L.size, 192);
  const buf = new ArrayBuffer(L.size), f = new Float32Array(buf), i = new Int32Array(buf);
  writeUniform(L, f, i, "arr", [1, 2, 3]);
  assert.deepEqual([f[24], f[28], f[32]], [1, 2, 3]);
  writeUniform(L, f, i, "i", [1, 2, 3, 4, 5, 6]);
  assert.deepEqual([...i.slice(36, 39), ...i.slice(40, 43)], [1, 2, 3, 4, 5, 6]);
  writeUniform(L, f, i, "m", Array.from({ length: 16 }, (_, k) => k));
  assert.deepEqual([...f.slice(8, 24)], Array.from({ length: 16 }, (_, k) => k));
  assert.equal(writeUniform(L, f, i, "nope", 1), false);
});
