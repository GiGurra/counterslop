import { test } from "node:test";
import assert from "node:assert/strict";
import { translateProgram, uniformLayout, writeUniform, WgslError, fwidthCounts, DERIV_SLOTS } from "./wgsl.js";
import { MAP_VS, mapFS, SOLID_VS, solidFS, DEPTH_VS, DEPTH_FS, SKY_VS, skyFS, POST_FS, DEPTH_FILL_VS, DEPTH_COPY_FS, rtLibrary, RT_ROOTS } from "../shaders.js";
import { DECAL_VS, decalFS, BIT_VS, bitFS, BIT_DEPTH_VS } from "../instanced.js";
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
  const bd = translateProgram({ vs: BIT_DEPTH_VS, fs: DEPTH_FS, name: "bit-depth" }); // r_casing_shadows
  assert.deepEqual(bd.attribs.map((a) => a.name), ["aPos", "aA", "aB"]);
  assert.ok(bd.U.fields.uCull && bd.U.fields.uKDim, "uCull, uKDim");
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

test("a ?: branch that writes a global inside a larger expression is refused", () => {
  assert.throws(() => tr("outCol = vec4(uX > 0.0 ? w() : 0.0);", "uniform float uX; float g; float w(){ g = 1.0; return g; }"), /writes a global/);
});

// A ?: whose branch calls one of our functions: a temp and an if/else ahead of the statement, GLSL's
// short-circuit (select() runs both: the sun shadow for every pixel facing away from the sun).
const F = "uniform float uX; uniform float uY; float f(float x){ return x * 2.0; }";
test("?: calling a function: if/else ahead of its statement, only the branch GLSL runs", () => {
  const r = tr("float s = uX > 0.0 ? f(uX) : 1.0; outCol = vec4(s);", F);
  assert.doesNotMatch(r.code, /select\([^;]*f\(/);
  assert.match(r.code, /  var _q0: f32;\n  if \(\(_u\.uX > 0\.0\)\) \{\n    _q0 = f\(_u\.uX\);\n  \} else \{\n    _q0 = 1\.0;\n  \}\n  var s: f32 = _q0;/);
  // plain arithmetic stays select()
  assert.match(tr("outCol = vec4(uX > 0.0 ? uY * 2.0 : 1.0);", F).code, /select\(1\.0, \(_u\.uY \* 2\.0\), \(_u\.uX > 0\.0\)\)/);
  // the world shader's sun shadow (gen/glsl/lighting.js light()): skipped facing away, as on GL
  for (const defs of VARIANTS) {
    const m = translateProgram({ vs: MAP_VS, fs: mapFS(PALETTE, MATERIALS, defs), name: "map" }).code;
    assert.doesNotMatch(m, /select\(1\.0, shadow\(/);
    assert.match(m, /if \(\(diff > 0\.0\)\) \{\n    _q\d+ = shadow\(world, n\);/);
  }
});

test("?: hoisting: nested, after && / || (short-circuit kept), return and if conditions", () => {
  const nest = tr("float s = uX > 0.0 ? (uY > 0.0 ? f(1.0) : 2.0) : 3.0; outCol = vec4(s);", F).code;
  assert.match(nest, /  var _q1: f32;\n  if \(\(_u\.uX > 0\.0\)\) \{\n    var _q0: f32;\n    if \(\(_u\.uY > 0\.0\)\) \{\n      _q0 = f\(1\.0\);\n    \} else \{\n      _q0 = 2\.0;\n    \}\n    _q1 = _q0;\n  \} else \{\n    _q1 = 3\.0;\n  \}/); // the inner one inside the outer's branch
  const and = tr("bool b = uX > 0.0 && (uY > 0.0 ? f(uY) : 0.0) > 0.5; outCol = vec4(b ? 1.0 : 0.0);", F).code;
  assert.match(and, /  var _q1: bool = \(_u\.uX > 0\.0\);\n  if \(_q1\) \{\n    var _q0: f32;\n    if \(\(_u\.uY > 0\.0\)\) \{[^]*\n    _q1 = \(_q0 > 0\.5\);\n  \}\n  var b: bool = _q1;/); // the right side only when the left holds
  const or = tr("bool b = uX > 0.0 || (uY > 0.0 ? f(uY) : 0.0) > 0.5; outCol = vec4(b ? 1.0 : 0.0);", F).code;
  assert.match(or, /if \(!_q1\) \{/);
  assert.match(tr("outCol = vec4(g());", F + " float g(){ return uX > 0.0 ? f(uX) : 0.0; }").code, /fn g\(\) -> f32 \{\n  var _q0: f32;\n  if [^]*return _q0;/);
  assert.match(tr("if ((uX > 0.0 ? f(uX) : 0.0) > 1.0) { outCol = vec4(1.0); } else { outCol = vec4(0.0); }", F).code, /\}\n  if \(\(_q0 > 1\.0\)\) \{/);
});

test("?: hoisting: a global-writing branch as the whole value runs only when chosen; refused where it would reorder", () => {
  const W = F + " float g; float w(){ g += 1.0; return g; }";
  assert.match(tr("float a = uX > 0.0 ? w() : 0.0; outCol = vec4(a);", W).code, /if \(\(_u\.uX > 0\.0\)\) \{\n    _q0 = w\(\);/);
  assert.throws(() => tr("float a = w() + (uX > 0.0 ? f(1.0) : 0.0); outCol = vec4(a);", W), /runs ahead of the rest of this statement[^]*calls w/);
});

test("?: stays select(): a loop header (nowhere to hoist to) and a branch taking derivatives", () => {
  const loop = tr("float s = 0.0; for (int i = 0; float(i) < (uX > 0.0 ? f(2.0) : 1.0); i++) { s += 1.0; } outCol = vec4(s);", F).code;
  assert.match(loop, /for \(var i: i32 = 0; \(f32\(i\) < select\(1\.0, f\(2\.0\), \(_u\.uX > 0\.0\)\)\);/);
  const d = tr("float s = uX > 0.0 ? fw(uX) : 0.0; outCol = vec4(s);", F + " float fw(float x){ return fwidth(x); }").code;
  assert.match(d, /var s: f32 = select\(0\.0, fw\(_u\.uX\), \(_u\.uX > 0\.0\)\);/);
  const el = tr("if (uX > 1.0) { outCol = vec4(1.0); } else if ((uY > 0.0 ? f(uY) : 0.0) > 1.0) { outCol = vec4(0.5); } else { outCol = vec4(0.0); }", F).code;
  assert.match(el, /\} else if \(\(select\(0\.0, f\(_u\.uY\), \(_u\.uY > 0\.0\)\) > 1\.0\)\) \{/);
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

// ---- the compute option (the ray tracer's shading library: engine/gpu/raytrace.js) ----

const LIB = (body) => `#version 300 es
precision highp float;
${body}`;
const comp = (body, roots = ["f"], extra = {}) => translateProgram({ fs: LIB(body), name: "lib", compute: { roots, wgsl: "// hand", slots: 4, ...extra } });

test("the ray tracer's library translates: every material, lit and not, all at once and one at a time", () => {
  for (const defs of [[], ["HAS_LIGHTS"]]) {
    const t = translateProgram({ fs: rtLibrary(PALETTE, MATERIALS, defs, null, SKY), name: "rt", compute: { roots: RT_ROOTS, wgsl: "// hand", slots: DERIV_SLOTS } });
    for (const r of ["fn rtShadeMap(", "fn solidLit(", "fn sky(", "fn mapLit(", "fn rtMatDerivs("]) assert.ok(t.code.includes(r), r);
    for (const m of MATERIALS) assert.ok(t.code.includes(`fn mat_${m.name}(`), m.name);
    assert.ok(!/@vertex|@fragment|_main_fs/.test(t.code), "no entry points of its own");
    assert.ok(t.code.trimEnd().endsWith("// hand"), "the hand-written WGSL comes last");
    assert.match(t.code, /rtShadowL\(/, "shadows are the tracer's rays");
    assert.ok(!/_t_uShadowMap|_t_uLShadow|_t_uDynShadow/.test(t.code), "no shadow maps");
    assert.ok("uSkyMode" in t.U.fields && "uEye" in t.U.fields);
  }
  MATERIALS.forEach((m, i) => {
    const t = translateProgram({ fs: rtLibrary(PALETTE, MATERIALS, ["HAS_LIGHTS"], new Set([i]), SKY, new Set([i])), name: m.name, compute: { roots: RT_ROOTS, wgsl: "", slots: 4 } });
    assert.ok(t.code.includes(`fn mat_${m.name}(`), m.name);
    assert.match(t.code, new RegExp(`return \\(k == ${i}\\);`), `${m.name}: its record runs`);
  });
});

test("compute: fwidth/dFdx/dFdy go through the record/replay state, one site each; mode calls drive it", () => {
  const t = comp(`float f(vec2 p){
    rtDerivMode(1); rtDerivCone(0.5);
    float a = fwidth(p.x) + fwidth(p).y + dFdx(p.x) + dFdy(vec3(p, 1.0)).z;
    return rtDerivFailed() ? 0.0 : a;
  }`);
  assert.equal(t.derivSites, 4);
  assert.match(t.code, /_fwidth_f32\(0u, vec4f\(p\.x, 0\.0, 0\.0, 0\.0\)\)/);
  assert.match(t.code, /_fwidth_vec2f\(1u, vec4f\(p, 0\.0, 0\.0\)\)/);
  assert.match(t.code, /_dFdx_f32\(2u, /);
  assert.match(t.code, /_dFdy_vec3f\(3u, vec4f\(vec3f\(p, 1\.0\), 0\.0\)\)/);
  assert.match(t.code, /fn _dFdy_vec3f\(site: u32, p: vec4f\) -> vec3f \{ return vec3f\(_fwGet\(site, p, 2\)\.xyz\); \}/);
  assert.match(t.code, /const _FWN: u32 = 4u;/);
  assert.match(t.code, /var<private> _fwX: array<vec4f, 4>;/);
  for (const c of ["_fw_rtDerivMode(1)", "_fw_rtDerivCone(0.5)", "_fw_rtDerivFailed()"]) assert.ok(t.code.includes(c), c);
  const none = comp("float f(float x){ return x * 2.0; }");
  assert.ok(!none.code.includes("_fwGet"), "no derivatives: no state");
  assert.throws(() => comp("float f(){ rtDerivMode(1.0); return 0.0; }"), /rtDerivMode\(int\)/);
});

test("compute: prototypes are the hand-written WGSL's functions, typed by the prototype", () => {
  const t = comp("float rtShadow(vec3 o, vec3 d, float tmax);\nfloat f(vec3 p){ return rtShadow(p, vec3(0.0, 1.0, 0.0), 10.0); }");
  assert.match(t.code, /return rtShadow\(p, vec3f\(0\.0, 1\.0, 0\.0\), 10\.0\);/);
  assert.ok(!t.code.includes("fn rtShadow("));
  assert.throws(() => comp("float rtShadow(vec3 o, vec3 d, float tmax);\nfloat f(vec3 p){ return rtShadow(p, p, 1); }"), /takes \(vec3, vec3, float\)/);
});

test("compute: what has no meaning there is refused; roots must exist", () => {
  assert.throws(() => comp("float f(){ return gl_FragCoord.x; }"), /gl_FragCoord in a compute library/);
  assert.throws(() => comp("void f(){ discard; }"), /discard outside a fragment shader/);
  assert.throws(() => comp("float f(){ return 1.0; }", ["g"]), /no function g\(\) to export/);
  const t = comp("uniform float uA; uniform float uB; float f(){ return uA; } float g(){ return uB; }");
  assert.deepEqual(Object.keys(t.U.fields), ["uA"], "only what the roots reach");
});

test("fwidthCounts: the most derivative calls on any path; both sides of ?: count; a loop is unbounded", () => {
  const c = fwidthCounts(LIB(`float a(float x){ return fwidth(x); }
    float b(float x){ if (x > 0.0) { return a(x) + a(x); } else { return dFdx(x); } }
    float s(float x){ return x > 0.0 ? a(x) : fwidth(x) + fwidth(x); }
    float l(float x){ float r = 0.0; for (int i = 0; i < 3; i++) r += a(x); return r; }
    float n(float x){ for (int i = 0; i < 3; i++) x += 1.0; return x; }
    float top(float x){ return b(x) + s(x); }`));
  assert.deepEqual(Object.fromEntries(c), { a: 1, b: 2, s: 3, l: Infinity, n: 0, top: 5 });
  const mats = fwidthCounts(rtLibrary(PALETTE, MATERIALS, ["HAS_LIGHTS"], null, SKY), { defines: ["RT_SHADOWS", "HAS_LIGHTS"] });
  assert.equal(mats.get("mat_plaster"), 0, "plaster draws no lines");
  assert.ok(mats.get("mat_brick") > 0, "bricks have mortar lines");
});

test("sampler2DArrayShadow: a depth array, a comparison sampler, vec4(uv, layer, ref)", () => {
  const r = tr("outCol = vec4(texture(uA, vec4(0.5, 0.5, 1.0, 0.3)), float(textureSize(uA, 0).z), 0.0, 1.0);",
    "uniform highp sampler2DArrayShadow uA;");
  assert.match(r.code, /var _t_uA: texture_depth_2d_array;/);
  assert.match(r.code, /textureSampleCompareLevel\(t, s, p\.xy, clamp\(i32\(floor\(p\.z \+ 0\.5\)\), 0, i32\(textureNumLayers\(t\)\) - 1\), p\.w\)/);
  assert.match(r.code, /textureNumLayers\(_t_uA\)/);
  assert.deepEqual(r.bindings.map((b) => b.kind + (b.comparison ? "/cmp" : "") + (b.viewDimension ? "/" + b.viewDimension : "")).slice(0, 2)[1], "sampler/cmp");
  assert.equal(r.bindings[0].viewDimension, "2d-array");
  assert.equal(r.bindings[0].sampleType, "depth");
  assert.throws(() => tr("outCol = vec4(texture(uA, vec3(0.5)));", "uniform highp sampler2DArrayShadow uA;"), /vec4/);
});
