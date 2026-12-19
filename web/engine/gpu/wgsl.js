// GLSL -> WGSL for the subset of GLSL ES 3.00 this repo writes (the materials,
// gen/glsl chunks, the sky and the renderer's programs), so every shader keeps
// one copy: GLSL. In the spirit of cmd/gojs: a translator for OUR code, not for
// GLSL at large, that fails loudly (file and line) on anything it doesn't know.
//
//   translateProgram({vs, fs, draw, flipY, name}) -> {code, U, D, bindings, attribs}
//
// vs/fs: the two stages' sources (the strings gl.js compiles). One WGSL module
// comes out with both entry points (_vs, _fs), only what main() reaches in it.
//   - Loose uniforms become fields of one uniform struct (U, group 0 binding 0),
//     those named in `draw` of a second one (D, binding 1: per-draw values like
//     a solid's model matrix); both are dynamic-offset bindings. U/D are their
//     layouts ({size, fields: {name: {off, type, n, stride}}}) for writeUniform.
//   - Each sampler uniform X becomes a texture _t_X (+ a sampler _s_X when it is
//     sampled, not only fetched), group 1; `bindings` lists them.
//   - The vertex wrapper turns GL clip space into WebGPU's: z from -w..w to 0..w,
//     and y negated when flipY (every offscreen pass): then rows in memory, the
//     viewport, texture coordinates and the depth range all mean what they mean
//     in GL, and the GL maths in the shaders (shadow lookups) stays as it is. The
//     last pass onto the canvas runs without the flip.
//
// The subset (anything else throws with file:line): #define (object-like),
// #ifdef/#ifndef/#else/#endif; struct; global const, uniform, in/out, private
// variables; functions (overloads, forward declarations dropped, sampler
// parameters); declarations, if/else, for, while, return, break, continue,
// discard, statement-level assignments and ++/--; every operator but the comma;
// gl_Position, gl_FragCoord, gl_FragDepth, gl_FrontFacing, gl_VertexID, gl_InstanceID;
// the GLSL built-ins in BUILTINS below. Not: out/inout parameters, switch,
// do-while, local arrays, assignment to a multi-component swizzle, assignment
// inside an expression, uniform blocks. Ternaries become select() (both sides
// evaluated): a branch calling a function that writes a global is refused.
//
// Source names for errors: a line "//@file <name>" in the GLSL (a comment to GL)
// starts that file's numbering; builders put one before each chunk.

export class WgslError extends Error {}

// ---- lexer + preprocessor ----

const PUNCT = ["<<=", ">>=", "++", "--", "<=", ">=", "==", "!=", "&&", "||", "^^", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>",
  "(", ")", "[", "]", "{", "}", ".", ",", ";", "?", ":", "=", "+", "-", "*", "/", "%", "<", ">", "!", "~", "&", "|", "^"];

function lex(src, defines, progName) {
  const toks = [];
  const macros = new Map(); // name -> tokens
  for (const d of defines || []) macros.set(d, []);
  let file = progName, base = 0; // line numbers count from the last //@file
  const lines = src.split("\n");
  const stack = []; // #if states: {on, seenElse, parentOn}
  let on = true, inComment = false;
  for (let li = 0; li < lines.length; li++) {
    let line = lines[li];
    const mark = /^\s*\/\/@file\s+(.+?)\s*$/.exec(line);
    if (mark) { file = mark[1]; base = li + 1; continue; }
    const at = { file, line: li - base + 1, text: line.trim() };
    const fail = (msg) => { throw new WgslError(`${at.file}:${at.line}: ${msg}\n    ${at.text}`); };
    if (!inComment && /^\s*#/.test(line)) {
      const m = /^\s*#\s*(\w+)\s*(.*?)\s*(\/\/.*)?$/.exec(line);
      const [, dir, rest] = m || [];
      if (dir === "version" || dir === "extension") continue;
      if (dir === "ifdef" || dir === "ifndef") {
        stack.push({ on, seenElse: false });
        on = on && (dir === "ifdef") === macros.has(rest);
        continue;
      }
      if (dir === "else") {
        const s = stack[stack.length - 1];
        if (!s || s.seenElse) fail("#else without #ifdef");
        s.seenElse = true;
        on = s.on && !on;
        continue;
      }
      if (dir === "endif") {
        const s = stack.pop();
        if (!s) fail("#endif without #ifdef");
        on = s.on;
        continue;
      }
      if (!on) continue;
      if (dir === "define") {
        const d = /^(\w+)(\()?\s*(.*)$/.exec(rest);
        if (!d) fail("bad #define");
        if (d[2]) fail("function-like macros are not supported");
        macros.set(d[1], tokenize(d[3], at, fail));
        continue;
      }
      if (dir === "undef") { macros.delete(rest); continue; }
      fail(`#${dir} is not supported (only #define, #ifdef, #ifndef, #else, #endif)`);
    }
    // strip comments (block comments may span lines)
    let out = "";
    for (let i = 0; i < line.length; i++) {
      if (inComment) {
        if (line[i] === "*" && line[i + 1] === "/") { inComment = false; i++; }
        continue;
      }
      if (line[i] === "/" && line[i + 1] === "/") break;
      if (line[i] === "/" && line[i + 1] === "*") { inComment = true; i++; continue; }
      out += line[i];
    }
    if (!on) continue;
    for (const t of tokenize(out, at, fail)) {
      if (t.t === "id" && macros.has(t.v)) {
        for (const r of expand(t.v, macros, new Set())) toks.push({ ...r, at });
      } else toks.push(t);
    }
  }
  if (stack.length) throw new WgslError(`${progName}: #ifdef without #endif`);
  toks.push({ t: "eof", v: "<end>", at: { file, line: lines.length - base, text: "" } });
  return toks;
}

function expand(name, macros, seen) {
  if (seen.has(name)) return [];
  seen.add(name);
  const out = [];
  for (const t of macros.get(name)) {
    if (t.t === "id" && macros.has(t.v)) out.push(...expand(t.v, macros, seen));
    else out.push(t);
  }
  seen.delete(name);
  return out;
}

function tokenize(s, at, fail) {
  const out = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < s.length && /\w/.test(s[j])) j++;
      out.push({ t: "id", v: s.slice(i, j), at });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(s[i + 1] || ""))) {
      const m = /^(0[xX][0-9a-fA-F]+[uU]?|(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)(?:[eE][+-]?[0-9]+)?[uUfF]?)/.exec(s.slice(i));
      if (!m) fail("bad number");
      out.push({ t: "num", v: m[1], at });
      i += m[1].length;
      continue;
    }
    const p = PUNCT.find((q) => s.startsWith(q, i));
    if (!p) fail(`unexpected character '${c}'`);
    out.push({ t: "op", v: p, at });
    i += p.length;
  }
  return out;
}

// ---- types ----

const SCALARS = new Set(["float", "int", "uint", "bool"]);
const VEC = /^([biu]?)vec([234])$/;
const MAT = /^mat([234])$/;
const SAMPLERS = {
  sampler2D: { wgsl: "texture_2d<f32>", dim: "2d", sample: "float", coord: 2 },
  sampler2DShadow: { wgsl: "texture_depth_2d", dim: "2d", sample: "depth", coord: 2, shadow: true },
  sampler2DArrayShadow: { wgsl: "texture_depth_2d_array", dim: "2d-array", sample: "depth", coord: 2, shadow: true, array: true },
  sampler2DArray: { wgsl: "texture_2d_array<f32>", dim: "2d-array", sample: "float", coord: 2, array: true },
  usampler2D: { wgsl: "texture_2d<u32>", dim: "2d", sample: "uint", coord: 2 },
  isampler2D: { wgsl: "texture_2d<i32>", dim: "2d", sample: "sint", coord: 2 },
  usampler2DArray: { wgsl: "texture_2d_array<u32>", dim: "2d-array", sample: "uint", coord: 2, array: true },
  isampler2DArray: { wgsl: "texture_2d_array<i32>", dim: "2d-array", sample: "sint", coord: 2, array: true },
  sampler3D: { wgsl: "texture_3d<f32>", dim: "3d", sample: "float", coord: 3 },
};
const isType = (n, structs) => n === "void" || SCALARS.has(n) || VEC.test(n) || MAT.test(n) || n in SAMPLERS || structs.has(n);

function scal(t) {
  if (SCALARS.has(t)) return t;
  const m = VEC.exec(t);
  if (m) return { "": "float", i: "int", u: "uint", b: "bool" }[m[1]];
  if (MAT.test(t)) return "float";
  return null;
}
function dim(t) {
  if (SCALARS.has(t)) return 1;
  const m = VEC.exec(t) || MAT.exec(t);
  return m ? +m[m.length - 1] : 0;
}
const isVec = (t) => VEC.test(t);
const isMat = (t) => MAT.test(t);
const isNum = (t) => t === "float" || t === "int" || t === "uint";
function mkvec(s, n) { return n === 1 ? s : { float: "", int: "i", uint: "u", bool: "b" }[s] + "vec" + n; }
function wt(t) {
  if (t === "float") return "f32";
  if (t === "int") return "i32";
  if (t === "uint") return "u32";
  if (t === "bool") return "bool";
  let m = VEC.exec(t);
  if (m) return m[1] === "b" ? `vec${m[2]}<bool>` : `vec${m[2]}${{ "": "f", i: "i", u: "u" }[m[1]]}`;
  m = MAT.exec(t);
  if (m) return `mat${m[1]}x${m[1]}f`;
  if (t in SAMPLERS) return SAMPLERS[t].wgsl;
  return t; // a struct
}

// WGSL keywords, reserved words and predeclared names GLSL code may use as
// identifiers: renamed with a trailing underscore.
const RESERVED = new Set(`alias break case const const_assert continue continuing default diagnostic discard else enable false fn for if let loop
override requires return struct switch true var while NULL Self abstract active alignas alignof as asm asm_fragment async attribute auto await become
binding_array cast catch class co_await co_return co_yield coherent column_major common compile compile_fragment concept const_cast consteval constexpr
constinit crate debugger decltype delete demote demote_to_helper do dynamic_cast enum explicit export extends extern external fallthrough filter final
finally friend from fxgroup get goto groupshared highp impl implements import inline instanceof interface layout lowp macro macro_rules match mediump
meta mod module move mut mutable namespace new nil noexcept noinline nointerpolation non_coherent noncoherent noperspective null nullptr of operator
package packoffset partition pass patch pixelfragment precise precision premerge priv protected pub public readonly ref regardless register
reinterpret_cast require resource restrict self set shared sizeof smooth snorm static static_assert static_cast std subroutine super target template
this thread_local throw trait try type typedef typeid typename typeof union unless unorm unsafe unsized use using varying virtual volatile wgsl where
with writeonly yield f32 f16 i32 u32 bool array atomic ptr sampler sampler_comparison mat2x2 mat2x3 mat2x4 mat3x2 mat3x3 mat3x4 mat4x2 mat4x3 mat4x4
vec2 vec3 vec4 vec2f vec3f vec4f vec2i vec3i vec4i vec2u vec3u vec4u mat2x2f mat3x3f mat4x4f select atan2 inverseSqrt dpdx dpdy dpdxFine dpdyFine
dpdxCoarse dpdyCoarse saturate bitcast countOneBits extractBits insertBits firstLeadingBit firstTrailingBit reverseBits quantizeToF16 arrayLength
textureSample textureSampleLevel textureSampleCompare textureSampleCompareLevel textureLoad textureDimensions textureNumLayers textureGather
textureStore workgroupBarrier storageBarrier fma modf frexp ldexp countLeadingZeros countTrailingZeros dot4I8Packed dot4U8Packed`.split(/\s+/));
const safe = (n) => (RESERVED.has(n) ? n + "_" : n);

// ---- parser ----

function parse(toks, structs) {
  let p = 0;
  const peek = (o = 0) => toks[p + o];
  const at = () => toks[p].at;
  const fail = (msg, a = at()) => { throw new WgslError(`${a.file}:${a.line}: ${msg}\n    ${a.text}`); };
  const is = (v, o = 0) => { const t = toks[p + o]; return t.t !== "num" && t.v === v; };
  const next = () => toks[p++];
  const eat = (v) => { if (!is(v)) fail(`expected '${v}', found '${peek().v}'`); return next(); };
  const ident = () => { const t = next(); if (t.t !== "id") fail(`expected a name, found '${t.v}'`, t.at); return t.v; };
  const QUALS = new Set(["uniform", "in", "out", "inout", "flat", "smooth", "centroid", "const", "highp", "mediump", "lowp", "invariant"]);

  function quals() {
    const q = new Set();
    let layout = null;
    for (;;) {
      if (is("layout")) {
        next(); eat("(");
        layout = {};
        while (!is(")")) {
          const k = ident();
          if (is("=")) { next(); layout[k] = +next().v; } else layout[k] = true;
          if (is(",")) next();
        }
        eat(")");
        continue;
      }
      if (peek().t === "id" && QUALS.has(peek().v)) { q.add(next().v); continue; }
      return { q, layout };
    }
  }
  function type() {
    const a = at(), n = ident();
    if (!isType(n, structs)) fail(`unknown type '${n}'`, a);
    if (is("[")) fail("array types are not supported here");
    return n;
  }
  function arraySize() {
    if (!is("[")) return 0;
    next();
    const t = next();
    if (t.t !== "num") fail("array size must be a number (or a #define of one)", t.at);
    eat("]");
    return parseInt(t.v, 10);
  }

  function top() {
    const out = [];
    while (peek().t !== "eof") {
      const a = at();
      if (is("precision")) { while (!is(";")) next(); next(); continue; }
      if (is(";")) { next(); continue; }
      if (is("struct")) {
        next();
        const name = ident();
        structs.add(name);
        eat("{");
        const fields = [];
        while (!is("}")) {
          quals();
          const t = type();
          do { const f = ident(); const n = arraySize(); if (n) fail("arrays in structs are not supported"); fields.push({ type: t, name: f }); } while (is(",") && next());
          eat(";");
        }
        eat("}"); eat(";");
        out.push({ k: "struct", name, fields, at: a });
        continue;
      }
      const { q, layout } = quals();
      if (q.has("uniform") && peek().t === "id" && !isType(peek().v, structs)) fail("uniform blocks are not supported");
      const t = type();
      const name = ident();
      if (is("(")) {
        next();
        const params = [];
        if (is("void") && is(")", 1)) next();
        while (!is(")")) {
          const pq = quals().q;
          if (pq.has("out") || pq.has("inout")) fail("out/inout parameters are not supported");
          const pt = type();
          const pn = peek().t === "id" ? ident() : `_p${params.length}`;
          if (arraySize()) fail("array parameters are not supported");
          params.push({ type: pt, name: pn });
          if (is(",")) next();
        }
        eat(")");
        if (is(";")) { next(); out.push({ k: "proto", name, ret: t, params, at: a }); continue; }
        out.push({ k: "fn", ret: t, name, params, body: block(), at: a });
        continue;
      }
      const vars = [];
      let first = name;
      for (;;) {
        const va = at(), n = arraySize();
        let init = null;
        if (is("=")) { next(); init = expr(); }
        vars.push({ name: first, n, init, at: va });
        if (!is(",")) break;
        next();
        first = ident();
      }
      eat(";");
      out.push({ k: "global", q, layout, type: t, vars, at: a });
    }
    return out;
  }

  function block() {
    const a = at();
    eat("{");
    const body = [];
    while (!is("}")) body.push(stmt());
    next();
    return { k: "block", body, at: a };
  }
  function isDeclStart() {
    const t = peek();
    if (t.t !== "id") return false;
    if (t.v === "const" || t.v === "highp" || t.v === "mediump" || t.v === "lowp") return true;
    return isType(t.v, structs) && peek(1).t === "id";
  }
  function decl() {
    const a = at();
    const { q } = quals();
    const t = type();
    const vars = [];
    do {
      const va = at(), n = ident();
      if (arraySize()) fail("local arrays are not supported");
      let init = null;
      if (is("=")) { next(); init = expr(); }
      vars.push({ name: n, init, at: va });
    } while (is(",") && next());
    return { k: "decl", konst: q.has("const"), type: t, vars, at: a };
  }
  function stmt() {
    const a = at();
    if (is("{")) return block();
    if (is(";")) { next(); return { k: "empty", at: a }; }
    if (is("if")) {
      next(); eat("(");
      const c = expr();
      eat(")");
      const t = stmt();
      let e = null;
      if (is("else")) { next(); e = stmt(); }
      return { k: "if", c, t, e, at: a };
    }
    if (is("for")) {
      next(); eat("(");
      let init = null;
      if (is(";")) next();
      else if (isDeclStart()) { init = decl(); if (init.vars.length > 1) fail("one variable per for-loop init"); eat(";"); }
      else { init = { k: "expr", e: expr(), at: at() }; eat(";"); }
      const cond = is(";") ? null : expr();
      eat(";");
      const upd = is(")") ? null : expr();
      eat(")");
      return { k: "for", init, cond, upd, body: stmt(), at: a };
    }
    if (is("while")) {
      next(); eat("(");
      const c = expr();
      eat(")");
      return { k: "while", c, body: stmt(), at: a };
    }
    if (is("do")) fail("do-while is not supported");
    if (is("switch")) fail("switch is not supported");
    if (is("return")) {
      next();
      const e = is(";") ? null : expr();
      eat(";");
      return { k: "ret", e, at: a };
    }
    if (is("break")) { next(); eat(";"); return { k: "break", at: a }; }
    if (is("continue")) { next(); eat(";"); return { k: "continue", at: a }; }
    if (is("discard")) { next(); eat(";"); return { k: "discard", at: a }; }
    if (isDeclStart()) { const d = decl(); eat(";"); return d; }
    const e = expr();
    eat(";");
    return { k: "expr", e, at: a };
  }

  // expressions, by precedence
  const ASSIGN = new Set(["=", "+=", "-=", "*=", "/=", "%=", "<<=", ">>=", "&=", "|=", "^="]);
  function expr() {
    const a = at();
    const l = cond();
    if (peek().t === "op" && ASSIGN.has(peek().v)) {
      const op = next().v;
      return { k: "assign", op, a: l, b: expr(), at: a };
    }
    if (is(",")) {
      // a comma here is a separator of the caller (arguments, declarators): not an operator
    }
    return l;
  }
  function cond() {
    const a = at();
    const c = bin(0);
    if (!is("?")) return c;
    next();
    const t = expr();
    eat(":");
    const e = cond();
    return { k: "cond", c, a: t, b: e, at: a };
  }
  const LEVELS = [["||"], ["^^"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];
  function bin(lv) {
    if (lv === LEVELS.length) return unary();
    let l = bin(lv + 1);
    while (peek().t === "op" && LEVELS[lv].includes(peek().v)) {
      const a = at(), op = next().v;
      l = { k: "bin", op, a: l, b: bin(lv + 1), at: a };
    }
    return l;
  }
  function unary() {
    const a = at();
    if (peek().t === "op" && ["-", "+", "!", "~"].includes(peek().v)) { const op = next().v; return { k: "un", op, a: unary(), at: a }; }
    if (is("++") || is("--")) { const op = next().v; return { k: "pre", op, a: unary(), at: a }; }
    return postfix();
  }
  function postfix() {
    let e = primary();
    for (;;) {
      const a = at();
      if (is("[")) { next(); const i = expr(); eat("]"); e = { k: "idx", a: e, i, at: a }; continue; }
      if (is(".")) { next(); e = { k: "mem", a: e, name: ident(), at: a }; continue; }
      if (is("++") || is("--")) { e = { k: "post", op: next().v, a: e, at: a }; continue; }
      return e;
    }
  }
  function primary() {
    const a = at(), t = next();
    if (t.t === "num") return { k: "num", v: t.v, at: a };
    if (t.t === "op" && t.v === "(") { const e = expr(); eat(")"); return e; }
    if (t.t !== "id") fail(`unexpected '${t.v}'`, a);
    if (t.v === "true" || t.v === "false") return { k: "bool", v: t.v, at: a };
    if (is("(")) {
      next();
      const args = [];
      if (is("void") && is(")", 1)) next();
      while (!is(")")) { args.push(cond()); if (is(",")) next(); else break; }
      eat(")");
      return { k: "call", name: t.v, args, at: a };
    }
    if (is("[") && isType(t.v, structs)) fail("array constructors are not supported");
    return { k: "id", name: t.v, at: a };
  }
  return top();
}

// ---- uniform layout (WGSL uniform address space rules) ----

function layoutOf(t) { // {size, align} of a uniform field type
  const s = scal(t), n = dim(t);
  if (SCALARS.has(t)) return { size: 4, align: 4 };
  if (isVec(t)) return { size: 4 * n, align: n === 2 ? 8 : 16 };
  if (isMat(t)) return { size: 16 * n, align: 16, cols: n }; // matNxNf: N columns of vec(N->4 for 3) ... see below
  if (s == null) return null;
  return null;
}

// fields: [{name, type, n}] -> {size, fields: {name: {off, type, n, stride, wgsl}}}; scalar and
// vec2 arrays are widened to vec4 elements (a uniform array's stride is a multiple of 16).
export function uniformLayout(fields) {
  let off = 0, align = 16;
  const out = {};
  for (const f of fields) {
    let { type } = f;
    const n = f.n || 0;
    let L = layoutOf(type);
    if (!L) throw new WgslError(`uniform ${f.name}: type ${type} can't be in a uniform buffer`);
    if (isMat(type) && dim(type) === 2) L = { size: 16, align: 8 };
    if (isMat(type) && dim(type) === 3) L = { size: 48, align: 16 };
    let wgsl = wt(type), widened = false, stride = 0, size = L.size, al = L.align;
    if (n) {
      if (SCALARS.has(type) || (isVec(type) && dim(type) === 2)) { widened = true; wgsl = wt(mkvec(scal(type), 4)); size = 16; al = 16; }
      stride = Math.ceil(size / 16) * 16;
      al = Math.max(al, 16);
      wgsl = `array<${wgsl}, ${n}>`;
      size = stride * n;
    }
    off = Math.ceil(off / al) * al;
    out[f.name] = { off, type, n, stride, wgsl, widened };
    off += size;
    align = Math.max(align, al);
  }
  return { size: Math.max(16, Math.ceil(off / align) * align), fields: out };
}

// Write a uniform's value into a layout's buffer (an ArrayBuffer of layout.size):
// numbers for scalars, arrays (any array-like of floats/ints) for the rest; an
// array uniform takes all its elements packed (as gl.uniform4fv takes them).
// Per field, its type read once (f.w): a draw's uniforms are written per draw (tk_9cc620db).
export function writeUniform(L, f32, i32, name, v) {
  const f = L.fields[name];
  if (!f) return false;
  const w = f.w ??= { float: scal(f.type) === "float", mat: isMat(f.type) ? dim(f.type) : 0 };
  const view = w.float ? f32 : i32; // uint as int bits
  const o = f.off >> 2;
  if (typeof v === "number" || typeof v === "boolean") { view[o] = +v; return true; }
  if (w.mat === 4 && v.length === 16) { view.set(v, o); return true; } // mat4: columns already 4 apart
  if (w.mat) {
    const N = w.mat, colStride = N === 2 ? 2 : 4;
    for (let c = 0; c < N; c++) for (let r = 0; r < N; r++) view[o + c * colStride + r] = v[c * N + r];
    return true;
  }
  const comps = dim(f.type);
  if (!f.n) { for (let k = 0; k < comps; k++) view[o + k] = v[k] ?? 0; return true; }
  const per = f.stride >> 2;
  const count = Math.min(f.n, Math.floor(v.length / comps));
  for (let e = 0; e < count; e++) for (let k = 0; k < comps; k++) view[o + e * per + k] = v[e * comps + k];
  return true;
}

// ---- derivatives in a compute library (translateProgram's compute option) ----

// Records per pixel and run (the most fwidth/dFdx/dFdy calls one shading can make;
// the renderer passes the materials' static count, fwidthCounts, capped here).
export const DERIV_SLOTS = 32;
// The functions a compute library may call to drive them (engine/shaders.js rtLibrary):
//   rtDerivMode(m): 1 = record at the +x neighbour's point, 2 = at the +y one, 0 = the
//   real run (GL's definitions from the records), 3 = the isotropic cone width only;
//   rtDerivCone(w): that width (metres); rtDerivFailed(): the real run fell back.
const DERIV_CALLS = { rtDerivMode: ["int"], rtDerivCone: ["float"], rtDerivFailed: [] };
function derivCode(N) {
  return `// fwidth / dFdx / dFdy in a compute shader: no pixel quads, so the material first runs at
// the two neighbouring pixels' points of the hit (modes 1, 2), each call recording its
// argument; the real run (mode 0) then has GL's definitions: dFdx(x) = x(p + dPx) - x(p),
// fwidth(x) = |dFdx(x)| + |dFdy(x)|. When the two record runs differ (count, call sites)
// every call of the real run, else from a call with a missing record or another call
// site on, uses the isotropic cone width (rtDerivFailed() says so). Mode 3: always it.
const _FWN: u32 = ${N}u;
var<private> _fwMode: i32 = 3;
var<private> _fwK: u32; var<private> _fwNX: u32; var<private> _fwNY: u32;
var<private> _fwBad: bool; var<private> _fwConeW: f32;
var<private> _fwX: array<vec4f, ${N}>; var<private> _fwY: array<vec4f, ${N}>;
var<private> _fwSX: array<u32, ${N}>; var<private> _fwSY: array<u32, ${N}>;
fn _fw_rtDerivMode(m: i32) {
  if (_fwMode == 1) { _fwNX = _fwK; } else if (_fwMode == 2) { _fwNY = _fwK; }
  if (m == 1) { _fwBad = false; _fwNX = 0u; _fwNY = 0u; }
  if (m == 0 && _fwNX != _fwNY) { _fwBad = true; }
  if (m == 0 && !_fwBad) {
    for (var k = 0u; k < min(_fwNX, _FWN); k++) { if (_fwSX[k] != _fwSY[k]) { _fwBad = true; break; } }
  }
  _fwMode = m; _fwK = 0u;
}
fn _fw_rtDerivCone(w: f32) { _fwConeW = w; }
fn _fw_rtDerivFailed() -> bool { return _fwBad; }
fn _fwGet(site: u32, p: vec4f, kind: i32) -> vec4f {
  let k = _fwK;
  _fwK = k + 1u;
  if (_fwMode == 1 || _fwMode == 2) {
    if (k < _FWN) { if (_fwMode == 1) { _fwX[k] = p; _fwSX[k] = site; } else { _fwY[k] = p; _fwSY[k] = site; } }
    return vec4f(0.0);
  }
  var ok = _fwMode == 0 && !_fwBad && k < _fwNX && k < _FWN;
  if (ok) { ok = _fwSX[k] == site; }
  if (!ok) {
    if (_fwMode == 0) { _fwBad = true; }
    return select(vec4f(0.0), vec4f(_fwConeW), kind == 0);
  }
  let dx = _fwX[k] - p;
  let dy = _fwY[k] - p;
  if (kind == 1) { return dx; }
  if (kind == 2) { return dy; }
  return abs(dx) + abs(dy);
}`;
}

// The most fwidth/dFdx/dFdy calls one call of each function can make (on any path,
// both sides of a ?: as select() runs them; Infinity under a loop): name -> count.
export function fwidthCounts(src, { defines = [], name = "library" } = {}) {
  const decls = parse(lex(src, defines, name), new Set());
  const fns = new Map();
  for (const d of decls) if (d.k === "fn") fns.set(d.name, [...(fns.get(d.name) || []), d]);
  const memo = new Map();
  const fnCount = (n) => {
    if (memo.has(n)) return memo.get(n);
    memo.set(n, 0);
    const c = Math.max(0, ...fns.get(n).map((f) => count(f.body)));
    memo.set(n, c);
    return c;
  };
  const sum = (xs) => xs.reduce((a, x) => a + count(x), 0);
  function count(n) {
    if (!n || typeof n !== "object") return 0;
    if (Array.isArray(n)) return sum(n);
    switch (n.k) {
      case "call": return sum(n.args) + (n.name === "fwidth" || n.name === "dFdx" || n.name === "dFdy" ? 1 : fns.has(n.name) ? fnCount(n.name) : 0);
      case "if": return count(n.c) + Math.max(count(n.t), count(n.e));
      case "for": case "while": return count(n.init) + (count(n.c) + count(n.cond) + count(n.upd) + count(n.body) > 0 ? Infinity : 0);
      case "decl": return sum(n.vars.map((v) => v.init));
      default: return ["a", "b", "c", "i", "e", "t", "body"].reduce((a, k) => a + count(n[k]), 0);
    }
  }
  return new Map([...fns.keys()].map((n) => [n, fnCount(n)]));
}

// ---- translation ----

const COMPONENTWISE = {
  abs: "abs", sign: "sign", floor: "floor", ceil: "ceil", fract: "fract", sin: "sin", cos: "cos", tan: "tan", asin: "asin", acos: "acos",
  exp: "exp", exp2: "exp2", log: "log", log2: "log2", sqrt: "sqrt", inversesqrt: "inverseSqrt", radians: "radians", degrees: "degrees",
  round: "round", trunc: "trunc", normalize: "normalize", fwidth: "fwidth", dFdx: "dpdx", dFdy: "dpdy", sinh: "sinh", cosh: "cosh", tanh: "tanh",
};
const CMP = { lessThan: "<", lessThanEqual: "<=", greaterThan: ">", greaterThanEqual: ">=", equal: "==", notEqual: "!=" };
export const BUILTINS = [...Object.keys(COMPONENTWISE), ...Object.keys(CMP), "atan", "min", "max", "clamp", "mix", "step", "smoothstep", "pow", "mod",
  "dot", "length", "distance", "cross", "reflect", "any", "all", "not", "texture", "textureLod", "texelFetch", "textureSize", "transpose", "determinant"];

export function translateProgram({ vs, fs, draw = [], flipY = true, name = "program", defines = [], compute = null }) {
  const structs = new Set();
  const stages = compute ? { fs: parse(lex(fs, defines, name), structs) } : { vs: parse(lex(vs, defines, `${name}.vs`), structs), fs: parse(lex(fs, defines, `${name}.fs`), structs) };
  const externs = new Map(); // compute: prototypes without a body, defined by the hand-written WGSL
  const drawSet = new Set(draw);

  // Globals of both stages, merged by name (the same uniform in both is one field).
  const fns = new Map(); // name -> [decl]  (overloads)
  const globals = new Map(); // name -> {kind, type, n, q, init, stage, at, layout}
  const structDecls = new Map();
  const io = { vs: { in: [], out: [] }, fs: { in: [], out: [] } };
  const mains = {};
  for (const [st, decls] of Object.entries(stages)) {
    for (const d of decls) {
      const fail = (msg, a = d.at) => { throw new WgslError(`${a.file}:${a.line}: ${msg}\n    ${a.text}`); };
      if (d.k === "struct") { structDecls.set(d.name, d); continue; }
      if (d.k === "proto") { externs.set(d.name, d); continue; }
      if (d.k === "fn") {
        if (d.name === "main") { mains[st] = d; continue; }
        const list = fns.get(d.name) || [];
        const sig = d.params.map((x) => x.type).join(",");
        const dup = list.find((o) => o.params.map((x) => x.type).join(",") === sig);
        if (dup) { if (dup.stage !== st) continue; fail(`${d.name}(${sig}) defined twice`); }
        d.stage = st;
        list.push(d);
        fns.set(d.name, list);
        continue;
      }
      for (const v of d.vars) {
        let kind;
        if (d.q.has("uniform")) kind = d.type in SAMPLERS ? "sampler" : "uniform";
        else if (d.q.has("in")) kind = "in";
        else if (d.q.has("out")) kind = "out";
        else if (d.q.has("const")) kind = "const";
        else kind = "private";
        if (kind === "in" || kind === "out") {
          if (v.n) fail("arrays in the stage interface are not supported", v.at);
          io[st][kind].push({ name: v.name, type: d.type, flat: d.q.has("flat"), loc: d.layout?.location, at: v.at });
          continue;
        }
        if (v.n && kind !== "uniform") fail(`global arrays are only supported as uniforms`, v.at);
        const key = v.name;
        const prev = globals.get(key);
        if (prev) {
          if (prev.kind !== kind || prev.type !== d.type || prev.n !== v.n) fail(`'${key}' declared twice with different types`, v.at);
          continue;
        }
        globals.set(key, { kind, type: d.type, n: v.n, init: v.init, at: v.at, stage: st });
      }
    }
  }
  if (!compute && (!mains.vs || !mains.fs)) throw new WgslError(`${name}: both stages need a main()`);

  // Reachability from the two mains, by name (all overloads of a reached name).
  const reach = { fns: new Set(), globals: new Set(), structs: new Set() };
  const fnStage = new Map(); // fn name -> Set of stages that reach it
  function walk(node, st) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach((n) => walk(n, st)); return; }
    if (node.k === "id" && globals.has(node.name)) {
      if (!reach.globals.has(node.name)) { reach.globals.add(node.name); walk(globals.get(node.name).init, st); }
    }
    if (node.k === "call") {
      if (fns.has(node.name)) {
        const seen = fnStage.get(node.name) || new Set();
        if (!seen.has(st)) {
          seen.add(st); fnStage.set(node.name, seen); reach.fns.add(node.name);
          for (const f of fns.get(node.name)) walk(f.body, st);
        }
      }
      if (structDecls.has(node.name)) reach.structs.add(node.name);
    }
    if (node.k === "decl" && structDecls.has(node.type)) reach.structs.add(node.type);
    for (const k of ["a", "b", "c", "i", "e", "t", "init", "cond", "upd", "body", "args", "vars"]) if (node[k]) walk(node[k], st);
  }
  if (compute) {
    for (const r of compute.roots) {
      if (!fns.has(r)) throw new WgslError(`${name}: no function ${r}() to export`);
      walk({ k: "call", name: r, args: [] }, "fs");
    }
  } else {
    walk(mains.vs.body, "vs");
    walk(mains.fs.body, "fs");
  }
  for (const fl of fns.values()) for (const f of fl) {
    if (!reach.fns.has(f.name)) continue;
    for (const p of f.params) if (structDecls.has(p.type)) reach.structs.add(p.type);
    if (structDecls.has(f.ret)) reach.structs.add(f.ret);
  }

  // Functions that write a global (directly or through a call): not allowed in a select() branch.
  const writes = new Map();
  function writesGlobal(name, stack = new Set()) {
    if (writes.has(name)) return writes.get(name);
    if (stack.has(name)) return false;
    stack.add(name);
    let w = false;
    const scan = (n) => {
      if (w || !n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(scan); return; }
      if ((n.k === "assign" || n.k === "post" || n.k === "pre") && globals.get(rootName(n.a))?.kind === "private") w = true;
      if (n.k === "call" && fns.has(n.name) && writesGlobal(n.name, stack)) w = true;
      for (const k of ["a", "b", "c", "i", "e", "t", "init", "cond", "upd", "body", "args", "vars"]) if (n[k]) scan(n[k]);
    };
    for (const f of fns.get(name) || []) scan(f.body);
    writes.set(name, w);
    return w;
  }

  // Overload names: one decl -> its name; several -> name_sig.
  const fnName = (f) => {
    const list = fns.get(f.name);
    const base = safe(f.name);
    return list.length === 1 ? base : `${f.name}_${f.params.map((x) => x.type.replace(/^(\w)\w*?(\d?)$/, "$1$2")).join("")}`;
  };

  const samplerUse = new Map(); // global sampler name -> {sampled, fetched}
  let derivUsed = false, derivSite = 0; // compute: fwidth & co. through the record/replay state (derivCode)
  const helpers = new Map(); // helper name -> code
  const used = { U: [], D: [] };
  const usedSet = new Set();
  const builtinsUsed = { vs: new Set(), fs: new Set() };
  let stage = "fs";

  // ---- ?: with a call: if/else, not select() ----
  // select() evaluates both operands, so `diff > 0.0 ? shadow(world, n) : 1.0` ran the sun shadow
  // (a filter of up to 36 taps; on the tracer a ray through the BVH) for every pixel facing away from
  // the sun, which GL skips (tk_8293f5b9's WebGPU audit). A ?: whose branch calls one of our functions
  // becomes a temp and an if/else emitted ahead of its statement (GLSL's evaluation: the condition,
  // then one branch), as does an && / || whose right side holds one. Plain arithmetic stays
  // select(). Kept as select(): where no statement can go ahead (a loop's condition or update, an
  // else-if's condition) and a branch that takes derivatives (fwidth/dFdx/dFdy: undefined in
  // divergent control flow, and the tracer's record/replay runs need the same calls every run).
  let sink = null; // {lines, ind}: the statement being translated takes hoisted code; null: none can
  let tmpN = 0;
  const hoisted = new Set(); // the ?: nodes this statement hoisted
  const derivMemo = new Map();
  function callsUser(n) {
    if (!n || typeof n !== "object") return false;
    if (Array.isArray(n)) return n.some(callsUser);
    if (n.k === "call" && fns.has(n.name)) return true;
    return ["a", "b", "c", "i", "args"].some((k) => n[k] && callsUser(n[k]));
  }
  function usesDeriv(n) {
    if (!n || typeof n !== "object") return false;
    if (Array.isArray(n)) return n.some(usesDeriv);
    if (n.k === "call") {
      if (n.name === "fwidth" || n.name === "dFdx" || n.name === "dFdy") return true;
      if (fns.has(n.name)) {
        if (!derivMemo.has(n.name)) {
          derivMemo.set(n.name, false); // (recursion: GLSL has none)
          derivMemo.set(n.name, fns.get(n.name).some((f) => usesDeriv(f.body)));
        }
        if (derivMemo.get(n.name)) return true;
      }
    }
    return ["a", "b", "c", "i", "e", "t", "init", "cond", "upd", "body", "args", "vars"].some((k) => n[k] && usesDeriv(n[k]));
  }
  // An expression's code in a branch of hoisted code: its own hoisted lines one level deeper.
  function branchE(x, sc) {
    const outer = sink, s2 = { lines: [], ind: outer.ind + 1 };
    sink = s2;
    try { return { r: E(x, sc), lines: s2.lines }; } finally { sink = outer; }
  }
  // f() translates a statement's expression(s) (root: its value expression, or null) with hoisting
  // on; the hoisted lines go to out first. A hoisted ?: runs ahead of the rest of the statement, so
  // a call there that writes a global, or a hoisted branch that writes one inside a larger
  // expression, would change what GLSL computes: refused.
  let hoistOff = 0;
  function withHoist(ind, out, root, fail, f) {
    if (hoistOff) return f();
    const outer = sink;
    sink = { lines: [], ind };
    hoisted.clear();
    try {
      const r = f();
      if (hoisted.size) {
        const outside = (n) => {
          if (!n || typeof n !== "object") return null;
          if (Array.isArray(n)) { for (const x of n) { const w = outside(x); if (w) return w; } return null; }
          if (hoisted.has(n)) return null;
          if (n.k === "call" && fns.has(n.name) && writesGlobal(n.name)) return n.name;
          for (const k of ["a", "b", "c", "i", "args"]) { const w = n[k] && outside(n[k]); if (w) return w; }
          return null;
        };
        const w = outside(root);
        if (w) fail(`a ?: calling a function runs ahead of the rest of this statement (if/else), which calls ${w} (writes a global): split the statement`);
        for (const h of hoisted) if (h !== root && (checkWrites(h.a) || checkWrites(h.b))) fail("a ?: branch that writes a global inside a larger expression: make it the whole statement's value, or use if/else");
      }
      out.push(...sink.lines);
      return r;
    } finally { sink = outer; hoisted.clear(); }
  }
  function checkWrites(n) {
    if (!n || typeof n !== "object") return false;
    if (Array.isArray(n)) return n.some(checkWrites);
    if (n.k === "call" && fns.has(n.name) && writesGlobal(n.name)) return true;
    return ["a", "b", "c", "i", "args"].some((k) => n[k] && checkWrites(n[k]));
  }

  // ---- expression typing + emission ----
  function E(n, sc) {
    const fail = (msg, a = n.at) => { throw new WgslError(`${a.file}:${a.line}: ${msg}\n    ${a.text}`); };
    switch (n.k) {
      case "num": {
        let v = n.v.toLowerCase();
        if (/^0x/.test(v)) return v.endsWith("u") ? { c: v, t: "uint" } : { c: v, t: "int", lit: true };
        if (v.endsWith("u")) return { c: v, t: "uint" };
        if (v.endsWith("f")) v = v.slice(0, -1);
        if (/[.e]/.test(v)) return { c: v.endsWith(".") ? v + "0" : v, t: "float", lit: true };
        return { c: v, t: "int", lit: true };
      }
      case "bool": return { c: n.v, t: "bool" };
      case "id": return ident(n, sc, fail);
      case "un": {
        const a = E(n.a, sc);
        if (n.op === "+") return a;
        if (n.op === "!" && a.t !== "bool") fail("! needs a bool");
        return { c: `(${n.op}${a.c})`, t: a.t, lit: a.lit };
      }
      case "pre": case "post": fail("++/-- only as a statement or a for-loop update");
      // falls through (unreachable)
      case "assign": fail("assignment only as a statement");
      // falls through (unreachable)
      case "bin": return binary(n, sc, fail);
      case "cond": {
        const c = E(n.c, sc);
        if (c.t !== "bool") fail("?: needs a bool condition");
        if (sink && (callsUser(n.a) || callsUser(n.b)) && !usesDeriv(n.a) && !usesDeriv(n.b)) {
          const A = branchE(n.a, sc), B = branchE(n.b, sc), t = unify(A.r, B.r, fail);
          if (!(SCALARS.has(t) || isVec(t))) fail(`?: of ${t} is not supported`);
          const v = `_q${tmpN++}`, pad = "  ".repeat(sink.ind), ip = pad + "  ";
          sink.lines.push(`${pad}var ${v}: ${wt(t)};`, `${pad}if (${c.c}) {`, ...A.lines, `${ip}${v} = ${conv(A.r, t)};`, `${pad}} else {`, ...B.lines, `${ip}${v} = ${conv(B.r, t)};`, `${pad}}`);
          hoisted.add(n);
          return { c: v, t };
        }
        const a = E(n.a, sc), b = E(n.b, sc);
        for (const br of [n.a, n.b]) checkPure(br, fail);
        const t = unify(a, b, fail);
        if (!(SCALARS.has(t) || isVec(t))) fail(`?: of ${t} can't become select()`);
        return { c: `select(${conv(b, t)}, ${conv(a, t)}, ${c.c})`, t };
      }
      case "idx": {
        const a = E(n.a, sc), i = E(n.i, sc);
        if (!(i.t === "int" || i.t === "uint")) fail("index must be an int");
        if (a.arr) return { c: `${a.c}[${i.c}]${a.widen || ""}`, t: a.t };
        if (isVec(a.t)) return { c: `${a.c}[${i.c}]`, t: scal(a.t) };
        if (isMat(a.t)) return { c: `${a.c}[${i.c}]`, t: mkvec("float", dim(a.t)) };
        fail(`can't index a ${a.t}`);
      }
      // falls through (unreachable)
      case "mem": {
        const a = E(n.a, sc);
        if (structDecls.has(a.t)) {
          const f = structDecls.get(a.t).fields.find((x) => x.name === n.name);
          if (!f) fail(`${a.t} has no field ${n.name}`);
          return { c: `${a.c}.${safe(n.name)}`, t: f.type };
        }
        if (isVec(a.t) || SCALARS.has(a.t)) {
          if (!/^([xyzw]{1,4}|[rgba]{1,4}|[stpq]{1,4})$/.test(n.name)) fail(`bad swizzle .${n.name}`);
          const sw = n.name.replace(/[stpq]/g, (ch) => "xyzw"["stpq".indexOf(ch)]);
          const d = dim(a.t), idx = { x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 };
          for (const ch of sw) if (idx[ch] >= d) fail(`.${n.name} is out of range for ${a.t}`);
          if (SCALARS.has(a.t)) fail("swizzling a scalar is not supported");
          return { c: `${a.c}.${sw}`, t: mkvec(scal(a.t), sw.length) };
        }
        fail(`.${n.name} on a ${a.t}`);
      }
      // falls through (unreachable)
      case "call": return call(n, sc, fail);
    }
    fail(`unsupported expression ${n.k}`);
  }

  function checkPure(n, fail) {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { n.forEach((x) => checkPure(x, fail)); return; }
    if (n.k === "call" && fns.has(n.name) && writesGlobal(n.name)) fail(`a ?: branch calls ${n.name}, which writes a global (select() runs both branches): use if/else`);
    for (const k of ["a", "b", "c", "i", "args"]) if (n[k]) checkPure(n[k], fail);
  }

  function ident(n, sc, fail) {
    if (compute && /^gl_/.test(n.name)) fail(`${n.name} in a compute library`);
    if (n.name === "gl_Position") { if (stage !== "vs") fail("gl_Position in a fragment shader"); return { c: "_glPosition", t: "vec4", lv: true }; }
    if (n.name === "gl_FragCoord") { builtinsUsed.fs.add("fragCoord"); return { c: "_glFragCoord", t: "vec4" }; }
    if (n.name === "gl_FrontFacing") { builtinsUsed.fs.add("frontFacing"); return { c: "_glFrontFacing", t: "bool" }; }
    if (n.name === "gl_InstanceID") { builtinsUsed.vs.add("instance"); return { c: "_glInstanceID", t: "int" }; }
    if (n.name === "gl_VertexID") { builtinsUsed.vs.add("vertex"); return { c: "_glVertexID", t: "int" }; }
    if (n.name === "gl_FragDepth") { if (stage !== "fs") fail("gl_FragDepth in a vertex shader"); builtinsUsed.fs.add("fragDepth"); return { c: "_glFragDepth", t: "float", lv: true }; }
    for (let s = sc; s; s = s.up) if (s.vars.has(n.name)) return s.vars.get(n.name);
    const ioSym = sc.io.get(n.name);
    if (ioSym) return ioSym;
    const g = globals.get(n.name);
    if (!g) fail(`unknown name '${n.name}'`);
    if (g.kind === "uniform") {
      const which = drawSet.has(n.name) ? "D" : "U";
      if (!usedSet.has(n.name)) { usedSet.add(n.name); used[which].push({ name: n.name, type: g.type, n: g.n }); }
      const base = `_${which.toLowerCase()}.${safe(n.name)}`;
      const widen = g.n && (SCALARS.has(g.type) || (isVec(g.type) && dim(g.type) === 2)) ? (SCALARS.has(g.type) ? ".x" : ".xy") : "";
      if (g.n) return { c: base, t: g.type, arr: true, widen };
      return { c: base, t: g.type };
    }
    if (g.kind === "sampler") {
      if (!samplerUse.has(n.name)) samplerUse.set(n.name, { sampled: false, fetched: false, type: g.type });
      return { c: `_t_${n.name}`, t: g.type, sampler: { tex: `_t_${n.name}`, smp: `_s_${n.name}`, global: n.name } };
    }
    return { c: safe(n.name), t: g.type, lv: g.kind === "private" };
  }

  function unify(a, b, fail) {
    if (a.t === b.t) return a.t;
    fail(`mismatched types ${a.t} and ${b.t}`);
  }
  // expr r as type t (constructor arguments, splats)
  function conv(r, t) {
    if (r.t === t) return r.c;
    if (r.lit && t === "float" && (r.t === "int" || r.t === "float")) return /[.e]/.test(r.c) ? r.c : r.c + ".0";
    if (SCALARS.has(t) && SCALARS.has(r.t)) return `${wt(t)}(${r.c})`;
    if (isVec(t) && SCALARS.has(r.t)) return `${wt(t)}(${conv(r, scal(t))})`; // splat
    if (isVec(t) && isVec(r.t) && dim(t) === dim(r.t)) return `${wt(t)}(${r.c})`;
    return `${wt(t)}(${r.c})`;
  }

  function binary(n, sc, fail) {
    if ((n.op === "&&" || n.op === "||") && sink) { // its right side hoisted code: run only when GLSL would
      const a = E(n.a, sc), B = branchE(n.b, sc);
      if (a.t !== "bool" || B.r.t !== "bool") fail(`${n.op} needs bools`);
      if (!B.lines.length) return { c: `(${a.c} ${n.op} ${B.r.c})`, t: "bool" };
      const v = `_q${tmpN++}`, pad = "  ".repeat(sink.ind);
      sink.lines.push(`${pad}var ${v}: bool = ${a.c};`, `${pad}if (${n.op === "&&" ? v : `!${v}`}) {`, ...B.lines, `${pad}  ${v} = ${B.r.c};`, `${pad}}`);
      return { c: v, t: "bool" };
    }
    const a = E(n.a, sc), b = E(n.b, sc), op = n.op;
    if (op === "&&" || op === "||" || op === "^^") {
      if (a.t !== "bool" || b.t !== "bool") fail(`${op} needs bools`);
      return { c: `(${a.c} ${op === "^^" ? "!=" : op} ${b.c})`, t: "bool" };
    }
    if (op === "==" || op === "!=") {
      if (a.t !== b.t && !(a.lit && b.lit)) fail(`${op} of ${a.t} and ${b.t}`);
      if (isVec(a.t)) return { c: `${op === "==" ? "all" : "any"}(${a.c} ${op} ${b.c})`, t: "bool" };
      return { c: `(${a.c} ${op} ${b.c})`, t: "bool" };
    }
    if (["<", ">", "<=", ">="].includes(op)) {
      if (!(SCALARS.has(a.t) && a.t === b.t)) fail(`${op} of ${a.t} and ${b.t}`);
      return { c: `(${a.c} ${op} ${b.c})`, t: "bool" };
    }
    if (op === "<<" || op === ">>") {
      if (!(scal(a.t) === "int" || scal(a.t) === "uint")) fail(`${op} of a ${a.t}`);
      const sh = b.t === "uint" || scal(b.t) === "uint" ? b.c : b.lit ? b.c + "u" : `${wt(mkvec("uint", dim(b.t)))}(${b.c})`;
      return { c: `(${a.c} ${op} ${sh})`, t: a.t };
    }
    if (["&", "|", "^", "%"].includes(op)) {
      if (op === "%" && scal(a.t) === "float") fail("% on floats: use mod()");
      if (a.t !== b.t && !(SCALARS.has(b.t) && scal(a.t) === b.t) && !(SCALARS.has(a.t) && scal(b.t) === a.t)) fail(`${op} of ${a.t} and ${b.t}`);
      return { c: `(${a.c} ${op} ${b.c})`, t: isVec(a.t) ? a.t : b.t };
    }
    // + - * /
    let t;
    if (a.t === b.t) t = a.t;
    else if (SCALARS.has(a.t) && scal(b.t) === a.t && !isMat(b.t)) t = b.t;
    else if (SCALARS.has(b.t) && scal(a.t) === b.t && !isMat(a.t)) t = a.t;
    else if (isMat(a.t) && isVec(b.t) && op === "*" && dim(a.t) === dim(b.t)) t = b.t;
    else if (isVec(a.t) && isMat(b.t) && op === "*" && dim(a.t) === dim(b.t)) t = a.t;
    else if (isMat(a.t) && b.t === "float" && (op === "*" || op === "/")) t = a.t;
    else if (isMat(b.t) && a.t === "float" && op === "*") t = b.t;
    else fail(`${op} of ${a.t} and ${b.t}`);
    if (scal(t) === "bool") fail(`${op} on bools`);
    return { c: `(${a.c} ${op} ${b.c})`, t };
  }

  function helper(name, code) { if (!helpers.has(name)) helpers.set(name, code); return name; }

  function call(n, sc, fail) {
    const name = n.name;
    // constructors
    if (SCALARS.has(name)) {
      if (n.args.length !== 1) fail(`${name}() takes one argument`);
      const a = E(n.args[0], sc);
      if (!SCALARS.has(a.t)) { if (isVec(a.t)) return { c: conv({ c: `${a.c}.x`, t: scal(a.t) }, name), t: name }; fail(`${name}(${a.t})`); }
      return { c: conv(a, name), t: name };
    }
    if (isVec(name)) {
      const args = n.args.map((x) => E(x, sc)), s = scal(name), N = dim(name);
      if (args.length === 1 && SCALARS.has(args[0].t)) return { c: `${wt(name)}(${conv(args[0], s)})`, t: name };
      if (args.length === 1 && isVec(args[0].t) && dim(args[0].t) > N) return { c: conv({ c: `${args[0].c}.${"xyzw".slice(0, N)}`, t: mkvec(scal(args[0].t), N) }, name), t: name };
      let comps = 0;
      const parts = args.map((a) => {
        if (SCALARS.has(a.t)) { comps += 1; return conv(a, s); }
        if (isVec(a.t)) { comps += dim(a.t); return scal(a.t) === s ? a.c : `${wt(mkvec(s, dim(a.t)))}(${a.c})`; }
        fail(`${name}(... ${a.t} ...)`);
        return "";
      });
      if (comps !== N) fail(`${name}() with ${comps} components`);
      return { c: `${wt(name)}(${parts.join(", ")})`, t: name };
    }
    if (isMat(name)) {
      const args = n.args.map((x) => E(x, sc)), N = dim(name);
      if (args.length === 1 && isMat(args[0].t)) {
        const M = dim(args[0].t);
        if (M < N) fail(`${name}(${args[0].t}) is not supported`);
        const cols = [...Array(N)].map((_, i) => (M === N ? `${args[0].c}[${i}]` : `${args[0].c}[${i}].${"xyzw".slice(0, N)}`));
        return { c: `${wt(name)}(${cols.join(", ")})`, t: name };
      }
      if (args.length === 1 && args[0].t === "float") {
        const v = args[0].c, el = [];
        for (let c = 0; c < N; c++) for (let r = 0; r < N; r++) el.push(c === r ? v : "0.0");
        return { c: `${wt(name)}(${el.join(", ")})`, t: name };
      }
      return { c: `${wt(name)}(${args.map((a) => (SCALARS.has(a.t) ? conv(a, "float") : a.c)).join(", ")})`, t: name };
    }
    if (structDecls.has(name)) {
      const s = structDecls.get(name), args = n.args.map((x) => E(x, sc));
      if (args.length !== s.fields.length) fail(`${name}() needs ${s.fields.length} arguments`);
      return { c: `${name}(${args.map((a, i) => conv(a, s.fields[i].type)).join(", ")})`, t: name };
    }
    // user functions
    if (fns.has(name)) {
      const args = n.args.map((x) => E(x, sc));
      const f = fns.get(name).find((o) => o.params.length === args.length && o.params.every((p, i) => p.type === args[i].t || (args[i].lit && p.type === "float" && args[i].t === "float")));
      if (!f) fail(`no ${name}(${args.map((a) => a.t).join(", ")})`);
      const parts = [];
      args.forEach((a, i) => {
        if (f.params[i].type in SAMPLERS) {
          if (!a.sampler) fail(`argument ${i + 1} of ${name} must be a sampler`);
          if (a.sampler.global) samplerUse.get(a.sampler.global).sampled = true;
          parts.push(a.sampler.tex, a.sampler.smp);
        } else parts.push(a.c);
      });
      return { c: `${fnName(f)}(${parts.join(", ")})`, t: f.ret };
    }
    if (compute && externs.has(name)) {
      const f = externs.get(name), args = n.args.map((x) => E(x, sc));
      if (f.params.length !== args.length || f.params.some((p, i) => p.type !== args[i].t)) fail(`${name}(${args.map((a) => a.t).join(", ")}): the prototype takes (${f.params.map((p) => p.type).join(", ")})`);
      return { c: `${safe(name)}(${args.map((a) => a.c).join(", ")})`, t: f.ret };
    }
    if (compute && DERIV_CALLS[name]) {
      const args = n.args.map((x) => E(x, sc));
      if (args.length !== DERIV_CALLS[name].length || args.some((a, i) => a.t !== DERIV_CALLS[name][i])) fail(`${name}(${DERIV_CALLS[name].join(", ")})`);
      derivUsed = true;
      return { c: `_fw_${name}(${args.map((a) => a.c).join(", ")})`, t: name === "rtDerivFailed" ? "bool" : "void" };
    }
    if (!BUILTINS.includes(name)) fail(`unknown function ${name}()`);
    const args = n.args.map((x) => E(x, sc));
    const A = args.map((a) => a.c), T = args.map((a) => a.t);
    const need = (k) => { if (args.length !== k) fail(`${name}() takes ${k} arguments`); };
    const vecOf = () => args.map((a) => a.t).find((t) => isVec(t)) || args[0].t; // the genType of a call
    if (COMPONENTWISE[name]) {
      need(1);
      if (scal(T[0]) !== "float" && !(name === "abs" || name === "sign")) fail(`${name}(${T[0]})`);
      if ((name === "fwidth" || name === "dFdx" || name === "dFdy") && stage !== "fs") fail(`${name}() outside a fragment shader`);
      if (compute && (name === "fwidth" || name === "dFdx" || name === "dFdy")) {
        if (dim(T[0]) > 4 || isMat(T[0])) fail(`${name}(${T[0]})`);
        derivUsed = true;
        const w = wt(T[0]), N = dim(T[0]), pack = N === 1 ? `vec4f(${A[0]}, 0.0, 0.0, 0.0)` : N === 4 ? A[0] : `vec4f(${A[0]}, ${"0.0, ".repeat(4 - N).slice(0, -2)})`;
        const sw = N === 1 ? ".x" : N === 4 ? "" : "." + "xyzw".slice(0, N);
        const h = helper(`_${name}_${w}`, `fn _${name}_${w}(site: u32, p: vec4f) -> ${w} { return ${N === 1 ? "" : w}(_fwGet(site, p, ${{ fwidth: 0, dFdx: 1, dFdy: 2 }[name]})${sw}); }`);
        return { c: `${h}(${derivSite++}u, ${pack})`, t: T[0] };
      }
      return { c: `${COMPONENTWISE[name]}(${A[0]})`, t: T[0] };
    }
    if (CMP[name]) { need(2); return { c: `(${A[0]} ${CMP[name]} ${A[1]})`, t: mkvec("bool", dim(T[0])) }; }
    switch (name) {
      case "atan":
        if (args.length === 1) return { c: `atan(${A[0]})`, t: T[0] };
        need(2);
        return { c: `atan2(${A[0]}, ${A[1]})`, t: T[0] };
      case "min": case "max": case "pow": case "mod": {
        need(2);
        const t = vecOf();
        const [x, y] = args.map((a) => conv(a, t));
        if (name === "mod") {
          if (scal(t) !== "float") fail("mod() of ints: use %");
          const h = helper(`_mod_${wt(t)}`, `fn _mod_${wt(t)}(x: ${wt(t)}, y: ${wt(t)}) -> ${wt(t)} { return x - y * floor(x / y); }`);
          return { c: `${h}(${x}, ${y})`, t };
        }
        return { c: `${name}(${x}, ${y})`, t };
      }
      case "clamp": {
        need(3);
        const t = T[0];
        return { c: `clamp(${A[0]}, ${conv(args[1], t)}, ${conv(args[2], t)})`, t };
      }
      case "mix": {
        need(3);
        const t = isVec(T[0]) ? T[0] : T[1];
        if (scal(T[2]) === "bool") return { c: `select(${conv(args[0], t)}, ${conv(args[1], t)}, ${A[2]})`, t };
        return { c: `mix(${conv(args[0], t)}, ${conv(args[1], t)}, ${conv(args[2], t)})`, t };
      }
      case "step": {
        need(2);
        const t = T[1];
        return { c: `step(${conv(args[0], t)}, ${A[1]})`, t };
      }
      case "smoothstep": {
        need(3);
        const t = T[2];
        return { c: `smoothstep(${conv(args[0], t)}, ${conv(args[1], t)}, ${A[2]})`, t };
      }
      case "dot": need(2); return { c: `dot(${A[0]}, ${A[1]})`, t: scal(T[0]) };
      case "length": need(1); return { c: `length(${A[0]})`, t: "float" };
      case "distance": need(2); return { c: `distance(${A[0]}, ${A[1]})`, t: "float" };
      case "cross": need(2); return { c: `cross(${A[0]}, ${A[1]})`, t: "vec3" };
      case "reflect": need(2); return { c: `reflect(${A[0]}, ${A[1]})`, t: T[0] };
      case "any": case "all": need(1); return { c: `${name}(${A[0]})`, t: "bool" };
      case "not": need(1); return { c: `(!${A[0]})`, t: T[0] };
      case "transpose": need(1); return { c: `transpose(${A[0]})`, t: T[0] };
      case "determinant": need(1); return { c: `determinant(${A[0]})`, t: "float" };
      case "texture": case "textureLod": case "texelFetch": case "textureSize": {
        const s = args[0];
        if (!s.sampler) fail(`${name}() needs a sampler`);
        const info = SAMPLERS[s.t];
        const fetch = name === "texelFetch" || name === "textureSize";
        if (s.sampler.global) {
          const u = samplerUse.get(s.sampler.global);
          if (fetch) u.fetched = true; else u.sampled = true;
        }
        const res = info.shadow ? "float" : info.sample === "uint" ? "uvec4" : info.sample === "sint" ? "ivec4" : "vec4";
        if (name === "textureSize") {
          need(2);
          if (info.array) return { c: `vec3i(vec2i(textureDimensions(${s.sampler.tex}, ${A[1]})), i32(textureNumLayers(${s.sampler.tex})))`, t: "ivec3" };
          return { c: `${wt(mkvec("int", info.coord))}(textureDimensions(${s.sampler.tex}, ${A[1]}))`, t: mkvec("int", info.coord) };
        }
        if (name === "texelFetch") {
          need(3);
          if (info.shadow) fail("texelFetch on a shadow sampler");
          if (info.array) {
            const h = helper(`_fetch_${s.t}`, `fn _fetch_${s.t}(t: ${info.wgsl}, c: vec3i, l: i32) -> ${wt(res)} { return textureLoad(t, c.xy, c.z, l); }`);
            return { c: `${h}(${s.sampler.tex}, ${A[1]}, ${A[2]})`, t: res };
          }
          return { c: `textureLoad(${s.sampler.tex}, ${A[1]}, ${A[2]})`, t: res };
        }
        if (info.sample === "uint" || info.sample === "sint") fail(`${name}() on an integer sampler: use texelFetch`);
        const lod = name === "textureLod" ? (need(3), conv(args[2], "float")) : (args.length === 3 ? fail("texture() with a bias is not supported") : (need(2), "0.0"));
        if (info.shadow && info.array) { // texture(sampler2DArrayShadow, vec4(uv, layer, ref))
          if (T[1] !== "vec4") fail("texture(sampler2DArrayShadow, vec4)");
          if (name === "textureLod") fail("textureLod on a shadow sampler");
          const h = helper("_texShadowArray", "fn _texShadowArray(t: texture_depth_2d_array, s: sampler_comparison, p: vec4f) -> f32 { return textureSampleCompareLevel(t, s, p.xy, clamp(i32(floor(p.z + 0.5)), 0, i32(textureNumLayers(t)) - 1), p.w); }");
          return { c: `${h}(${s.sampler.tex}, ${s.sampler.smp}, ${A[1]})`, t: "float" };
        }
        if (info.shadow) {
          if (T[1] !== "vec3") fail("texture(sampler2DShadow, vec3)");
          if (name === "textureLod") fail("textureLod on a shadow sampler");
          const h = helper("_texShadow", "fn _texShadow(t: texture_depth_2d, s: sampler_comparison, p: vec3f) -> f32 { return textureSampleCompareLevel(t, s, p.xy, p.z); }");
          return { c: `${h}(${s.sampler.tex}, ${s.sampler.smp}, ${A[1]})`, t: "float" };
        }
        if (info.array) {
          const h = helper("_texArray", "fn _texArray(t: texture_2d_array<f32>, s: sampler, p: vec3f, l: f32) -> vec4f { return textureSampleLevel(t, s, p.xy, clamp(i32(floor(p.z + 0.5)), 0, i32(textureNumLayers(t)) - 1), l); }");
          return { c: `${h}(${s.sampler.tex}, ${s.sampler.smp}, ${A[1]}, ${lod})`, t: "vec4" };
        }
        return { c: `textureSampleLevel(${s.sampler.tex}, ${s.sampler.smp}, ${A[1]}, ${lod})`, t: "vec4" };
      }
    }
    fail(`${name}() is not supported`);
    return null;
  }

  // ---- statements ----
  function rootName(e) { while (e && (e.k === "mem" || e.k === "idx")) e = e.a; return e?.k === "id" ? e.name : null; }
  function lvalue(n, sc, fail) {
    if (n.k === "mem") {
      const a = E(n.a, sc);
      if (isVec(a.t) && n.name.length > 1) fail("assignment to a multi-component swizzle is not supported");
    }
    if (n.k !== "id" && n.k !== "mem" && n.k !== "idx") fail("not assignable");
    const r = E(n, sc);
    const root = rootName(n);
    let sym = null;
    for (let s = sc; s; s = s.up) if (s.vars.has(root)) { sym = s.vars.get(root); break; }
    if (!sym) sym = sc.io.get(root) || (root === "gl_Position" || root === "gl_FragDepth" ? { lv: true } : null);
    if (!sym && globals.get(root)?.kind === "private") sym = { lv: true };
    if (!sym || !sym.lv) fail(`'${root}' is not assignable`);
    return r;
  }

  function S(n, sc, ind, out) {
    const fail = (msg, a = n.at) => { throw new WgslError(`${a.file}:${a.line}: ${msg}\n    ${a.text}`); };
    const pad = "  ".repeat(ind);
    switch (n.k) {
      case "block": {
        const inner = { vars: new Map(), up: sc, io: sc.io, fn: sc.fn };
        for (const s of n.body) S(s, inner, ind, out);
        return;
      }
      case "empty": return;
      case "decl":
        for (const v of n.vars) {
          const t = n.type;
          if (t in SAMPLERS) fail("sampler variables are not supported");
          const init = v.init ? withHoist(ind, out, v.init, fail, () => E(v.init, sc)) : null;
          if (init && init.t !== t && !(init.lit && t === "float" && init.t === "float")) fail(`${t} ${v.name} = ${init.t}`);
          const wn = safe(v.name);
          if (n.konst) out.push(`${pad}let ${wn}: ${wt(t)} = ${init.c};`);
          else out.push(`${pad}var ${wn}: ${wt(t)}${init ? ` = ${init.c}` : ""};`);
          sc.vars.set(v.name, { c: wn, t, lv: !n.konst });
        }
        return;
      case "expr": { const e = withHoist(ind, out, n.e.k === "assign" ? n.e.b : n.e, fail, () => simple(n.e, sc, fail)); out.push(pad + e + ";"); return; }
      case "if": {
        const c = withHoist(ind, out, n.c, fail, () => E(n.c, sc));
        if (c.t !== "bool") fail("if needs a bool");
        out.push(`${pad}if (${c.c}) {`);
        S(n.t, { vars: new Map(), up: sc, io: sc.io, fn: sc.fn }, ind + 1, out);
        let e = n.e;
        while (e) {
          if (e.k === "if") {
            hoistOff++; // (no statement can go between "} else if" and its condition)
            let c2;
            try { c2 = E(e.c, sc); } finally { hoistOff--; }
            if (c2.t !== "bool") fail("if needs a bool", e.at);
            out.push(`${pad}} else if (${c2.c}) {`);
            S(e.t, { vars: new Map(), up: sc, io: sc.io, fn: sc.fn }, ind + 1, out);
            e = e.e;
          } else {
            out.push(`${pad}} else {`);
            S(e, { vars: new Map(), up: sc, io: sc.io, fn: sc.fn }, ind + 1, out);
            e = null;
          }
        }
        out.push(`${pad}}`);
        return;
      }
      case "for": {
        const inner = { vars: new Map(), up: sc, io: sc.io, fn: sc.fn };
        let init = "", cond = "", upd = "";
        hoistOff++; // a loop's header holds no statements: its ?: stay select()
        try {
          if (n.init?.k === "decl") {
            const tmp = [];
            S(n.init, inner, 0, tmp);
            init = tmp[0].replace(/;$/, "");
          } else if (n.init) init = simple(n.init.e, inner, fail);
          if (n.cond) { const c = E(n.cond, inner); if (c.t !== "bool") fail("for needs a bool condition"); cond = c.c; }
          if (n.upd) upd = simple(n.upd, inner, fail);
        } finally { hoistOff--; }
        out.push(`${pad}for (${init}; ${cond}; ${upd}) {`);
        S(n.body, { vars: new Map(), up: inner, io: sc.io, fn: sc.fn }, ind + 1, out);
        out.push(`${pad}}`);
        return;
      }
      case "while": {
        hoistOff++;
        let c;
        try { c = E(n.c, sc); } finally { hoistOff--; }
        if (c.t !== "bool") fail("while needs a bool");
        out.push(`${pad}while (${c.c}) {`);
        S(n.body, { vars: new Map(), up: sc, io: sc.io, fn: sc.fn }, ind + 1, out);
        out.push(`${pad}}`);
        return;
      }
      case "ret": {
        const ret = sc.fn.ret;
        if (!n.e) { if (ret !== "void") fail("return without a value"); out.push(`${pad}return;`); return; }
        const r = withHoist(ind, out, n.e, fail, () => E(n.e, sc));
        if (r.t !== ret) fail(`returns ${r.t}, the function ${ret}`);
        out.push(`${pad}return ${r.c};`);
        return;
      }
      case "break": out.push(`${pad}break;`); return;
      case "continue": out.push(`${pad}continue;`); return;
      case "discard": if (stage !== "fs" || compute) fail(`discard outside a fragment shader`); out.push(`${pad}discard;`); return;
    }
    fail(`unsupported statement ${n.k}`);
  }
  // A statement-level expression: assignment, ++/--, or a call.
  function simple(e, sc, fail) {
    if (e.k === "assign") {
      const l = lvalue(e.a, sc, fail), r = E(e.b, sc);
      if (e.op === "=") {
        if (r.t !== l.t && !(r.lit && l.t === "float" && r.t === "float")) fail(`${l.t} = ${r.t}`);
        return `${l.c} = ${r.c}`;
      }
      const op = e.op.slice(0, -1);
      if ((op === "<<" || op === ">>") && r.t !== "uint") return `${l.c} ${e.op} ${r.lit ? r.c + "u" : `u32(${r.c})`}`;
      return `${l.c} ${e.op} ${r.c}`;
    }
    if (e.k === "post" || e.k === "pre") {
      const l = lvalue(e.a, sc, fail);
      return `${l.c}${e.op}`;
    }
    if (e.k === "call") {
      const r = E(e, sc);
      return r.t === "void" ? r.c : `_ = ${r.c}`;
    }
    fail("this expression does nothing as a statement");
    return "";
  }

  function assigned(body, names) { // param names assigned in a body
    const out = new Set();
    const scan = (n) => {
      if (!n || typeof n !== "object") return;
      if (Array.isArray(n)) { n.forEach(scan); return; }
      if (n.k === "assign" || n.k === "post" || n.k === "pre") { const r = rootName(n.a); if (names.has(r)) out.add(r); }
      for (const k of ["a", "b", "c", "i", "e", "t", "init", "cond", "upd", "body", "args", "vars"]) if (n[k]) scan(n[k]);
    };
    scan(body);
    return out;
  }

  function fnCode(f, ioMap) {
    stage = f.stage || stage;
    const sc = { vars: new Map(), up: null, io: ioMap, fn: f };
    const ps = [], pre = [];
    const asg = assigned(f.body, new Set(f.params.map((p) => p.name)));
    for (const p of f.params) {
      const wn = safe(p.name);
      if (p.type in SAMPLERS) {
        const info = SAMPLERS[p.type];
        ps.push(`${wn}_t: ${info.wgsl}`, `${wn}_s: ${info.shadow ? "sampler_comparison" : "sampler"}`);
        sc.vars.set(p.name, { c: `${wn}_t`, t: p.type, sampler: { tex: `${wn}_t`, smp: `${wn}_s` } });
        continue;
      }
      if (asg.has(p.name)) {
        ps.push(`${wn}_in: ${wt(p.type)}`);
        pre.push(`  var ${wn}: ${wt(p.type)} = ${wn}_in;`);
        sc.vars.set(p.name, { c: wn, t: p.type, lv: true });
      } else {
        ps.push(`${wn}: ${wt(p.type)}`);
        sc.vars.set(p.name, { c: wn, t: p.type });
      }
    }
    const body = [];
    for (const s of f.body.body) S(s, sc, 1, body);
    const nm = f.name === "main" ? `_main_${f.stage}` : fnName(f);
    return `fn ${nm}(${ps.join(", ")})${f.ret === "void" ? "" : ` -> ${wt(f.ret)}`} {\n${[...pre, ...body].join("\n")}\n}`;
  }

  // ---- stage interface ----
  const fsIn = io.fs.in, vsOut = io.vs.out;
  const varyings = []; // {name, type, flat, loc}
  fsIn.forEach((v, i) => {
    const o = vsOut.find((x) => x.name === v.name);
    if (!o) throw new WgslError(`${v.at.file}:${v.at.line}: fragment input '${v.name}' has no vertex output\n    ${v.at.text}`);
    if (o.type !== v.type) throw new WgslError(`${v.at.file}:${v.at.line}: '${v.name}' is ${o.type} in the vertex shader\n    ${v.at.text}`);
    varyings.push({ name: v.name, type: v.type, flat: v.flat || o.flat || scal(v.type) !== "float", loc: i });
  });
  const ioVs = new Map(), ioFs = new Map();
  for (const v of io.vs.in) ioVs.set(v.name, { c: safe(v.name), t: v.type });
  for (const v of vsOut) ioVs.set(v.name, { c: safe(v.name), t: v.type, lv: true });
  for (const v of fsIn) ioFs.set(v.name, { c: safe(v.name), t: v.type });
  const fsOut = io.fs.out;
  if (fsOut.length > 1 && fsOut.some((o) => o.loc == null)) throw new WgslError(`${name}: several fragment outputs need layout(location)`);
  for (const v of fsOut) ioFs.set(v.name, { c: safe(v.name), t: v.type, lv: true });

  // ---- emit (functions first: they decide which uniforms and samplers are used) ----
  const fnOut = [];
  const order = [...fns.values()].flat().filter((f) => reach.fns.has(f.name));
  // Functions are emitted per stage that reaches them (one copy: WGSL is order free;
  // a function both stages reach must translate the same in both, so the vertex
  // stage's io names never leak into shared helpers).
  for (const f of order) {
    const st = fnStage.get(f.name);
    stage = st.has("fs") ? "fs" : "vs";
    f.stage = stage;
    fnOut.push(fnCode(f, new Map()));
  }
  let vsMain = "", fsMain = "";
  if (!compute) {
    stage = "vs"; mains.vs.stage = "vs";
    vsMain = fnCode(mains.vs, ioVs);
    stage = "fs"; mains.fs.stage = "fs";
    fsMain = fnCode(mains.fs, ioFs);
  }

  // globals: consts and privates that are reached
  const gOut = [];
  for (const [gname, g] of globals) {
    if (!reach.globals.has(gname)) continue;
    if (g.kind === "const") {
      stage = g.stage;
      const r = E(g.init, { vars: new Map(), up: null, io: new Map(), fn: { ret: "void" } });
      gOut.push(`const ${safe(gname)}: ${wt(g.type)} = ${r.c};`);
    } else if (g.kind === "private") {
      let init = "";
      if (g.init) init = ` = ${E(g.init, { vars: new Map(), up: null, io: new Map(), fn: { ret: "void" } }).c}`;
      gOut.push(`var<private> ${safe(gname)}: ${wt(g.type)}${init};`);
    }
  }

  const U = uniformLayout(used.U), D = uniformLayout(used.D);
  const head = ["diagnostic(off, derivative_uniformity);"];
  for (const [sn, s] of structDecls) if (reach.structs.has(sn)) head.push(`struct ${sn} {\n${s.fields.map((f) => `  ${safe(f.name)}: ${wt(f.type)},`).join("\n")}\n}`);
  const ustruct = (nm, L) => `struct ${nm} {\n${Object.entries(L.fields).map(([k, f]) => `  ${safe(k)}: ${f.wgsl},`).join("\n") || "  _pad: vec4f,"}\n}`;
  head.push(ustruct("_U", U), "@group(0) @binding(0) var<uniform> _u: _U;");
  head.push(ustruct("_D", D), "@group(0) @binding(1) var<uniform> _d: _D;");
  const bindings = [];
  let b = 0;
  for (const [sname, u] of samplerUse) {
    const info = SAMPLERS[u.type];
    const sampleType = info.shadow ? "depth" : info.sample === "float" ? (u.sampled ? "float" : "unfilterable-float") : info.sample;
    bindings.push({ name: sname, kind: "texture", binding: b, type: u.type, viewDimension: info.dim, sampleType });
    head.push(`@group(1) @binding(${b++}) var _t_${sname}: ${info.wgsl};`);
    if (u.sampled) {
      bindings.push({ name: sname, kind: "sampler", binding: b, comparison: !!info.shadow });
      head.push(`@group(1) @binding(${b++}) var _s_${sname}: ${info.shadow ? "sampler_comparison" : "sampler"};`);
    }
  }
  head.push(...gOut);
  if (compute) {
    if (derivUsed) head.push(derivCode(Math.max(1, compute.slots ?? DERIV_SLOTS)));
    const code = [...head, ...helpers.values(), ...fnOut, compute.wgsl || ""].join("\n\n") + "\n";
    return { code, U, D, bindings, derivSites: derivSite };
  }
  // stage io as private globals, copied in and out by the entry points
  const priv = new Map();
  for (const v of [...io.vs.in, ...vsOut, ...fsIn, ...fsOut]) priv.set(v.name, v.type);
  for (const [k, t] of priv) head.push(`var<private> ${safe(k)}: ${wt(t)};`);
  head.push("var<private> _glPosition: vec4f;");
  if (builtinsUsed.fs.has("fragCoord")) head.push("var<private> _glFragCoord: vec4f;");
  if (builtinsUsed.fs.has("frontFacing")) head.push("var<private> _glFrontFacing: bool;");
  if (builtinsUsed.fs.has("fragDepth")) head.push("var<private> _glFragDepth: f32;");
  if (builtinsUsed.vs.has("instance")) head.push("var<private> _glInstanceID: i32;");
  if (builtinsUsed.vs.has("vertex")) head.push("var<private> _glVertexID: i32;");

  const attribs = io.vs.in.map((v, i) => {
    if (v.loc == null) throw new WgslError(`${v.at.file}:${v.at.line}: vertex inputs need layout(location=N)\n    ${v.at.text}`);
    return { name: v.name, type: v.type, location: v.loc, slot: i };
  });
  const vin = attribs.map((a) => `  @location(${a.location}) ${safe(a.name)}: ${wt(a.type)},`);
  if (builtinsUsed.vs.has("instance")) vin.push("  @builtin(instance_index) _ii: u32,");
  if (builtinsUsed.vs.has("vertex")) vin.push("  @builtin(vertex_index) _vi: u32,");
  const vary = varyings.map((v) => `  @location(${v.loc})${v.flat ? " @interpolate(flat)" : ""} ${safe(v.name)}: ${wt(v.type)},`);
  const ent = [];
  ent.push(`struct _VSIn {\n${vin.join("\n") || "  @builtin(vertex_index) _vi0: u32,"}\n}`);
  ent.push(`struct _VSOut {\n  @builtin(position) _pos: vec4f,\n${vary.join("\n")}\n}`);
  ent.push(`@vertex fn _vs(_in: _VSIn) -> _VSOut {
${attribs.map((a) => `  ${safe(a.name)} = _in.${safe(a.name)};`).join("\n")}${builtinsUsed.vs.has("instance") ? "\n  _glInstanceID = i32(_in._ii);" : ""}${builtinsUsed.vs.has("vertex") ? "\n  _glVertexID = i32(_in._vi);" : ""}
  _main_vs();
  var _out: _VSOut;
  _out._pos = vec4f(_glPosition.x, ${flipY ? "-" : ""}_glPosition.y, (_glPosition.z + _glPosition.w) * 0.5, _glPosition.w);
${varyings.map((v) => `  _out.${safe(v.name)} = ${safe(v.name)};`).join("\n")}
  return _out;
}`);
  const fin = [...vary];
  if (builtinsUsed.fs.has("fragCoord")) fin.unshift("  @builtin(position) _fc: vec4f,");
  if (builtinsUsed.fs.has("frontFacing")) fin.unshift("  @builtin(front_facing) _ff: bool,");
  if (!fin.length) fin.push("  @builtin(position) _fc0: vec4f,");
  ent.push(`struct _FSIn {\n${fin.join("\n")}\n}`);
  const outs = fsOut.map((o, i) => ({ ...o, loc: o.loc ?? i }));
  const fd = builtinsUsed.fs.has("fragDepth");
  const outFields = [...outs.map((o) => `  @location(${o.loc}) ${safe(o.name)}: ${wt(o.type)},`), ...(fd ? ["  @builtin(frag_depth) _fd: f32,"] : [])];
  const hasOut = outFields.length > 0;
  if (hasOut) ent.push(`struct _FSOut {\n${outFields.join("\n")}\n}`);
  ent.push(`@fragment fn _fs(_in: _FSIn)${hasOut ? " -> _FSOut" : ""} {
${varyings.map((v) => `  ${safe(v.name)} = _in.${safe(v.name)};`).join("\n")}${builtinsUsed.fs.has("fragCoord") ? "\n  _glFragCoord = vec4f(_in._fc.xy, _in._fc.z, 1.0 / _in._fc.w);" : ""}${builtinsUsed.fs.has("frontFacing") ? "\n  _glFrontFacing = _in._ff;" : ""}
  _main_fs();${hasOut ? `
  var _out: _FSOut;
${outs.map((o) => `  _out.${safe(o.name)} = ${safe(o.name)};`).join("\n")}${fd ? "\n  _out._fd = _glFragDepth;" : ""}
  return _out;` : ""}
}`);
  const code = [...head, ...helpers.values(), ...fnOut, vsMain, fsMain, ...ent].join("\n\n") + "\n";
  return { code, U, D, bindings, attribs, varyings, outputs: outs.map((o) => ({ name: o.name, type: o.type, location: o.loc })) };
}
