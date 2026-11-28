// WebGPU renderer (opt-in, r_renderer webgpu): the same public API as engine/gl.js
// (engine/renderer.js RENDERER_API), drawing the same GLSL programs
// (engine/shaders.js, engine/instanced.js) translated to WGSL (engine/gpu/wgsl.js),
// with the same light state (engine/lightstate.js: light grid, dynamic lights,
// lamp-shadow scheduling; this file only uploads and draws what it decides).
//
// Everything is drawn into an offscreen target with the translator's y flip (rows,
// viewports and texture coordinates as in GL), then one post pass puts it on the
// canvas (no flip; upscaled, FXAA when on). Uniforms: every program has a CPU copy
// of its uniform struct (U) and a per-draw one (D); both go into one per-frame arena
// buffer at dynamic offsets, written once before the frame's single submit.
// Depth atlases (lamp and muzzle-light shadows) can't be cleared or copied a tile at
// a time in WebGPU: a tile is cleared by a quad at depth 1 (DEPTH_FILL_VS) and copied
// by a pass writing the depth it reads (DEPTH_COPY_FS).
//
// Not yet (docs/webgpu.md, phase 3): map previews, GPU timings.
import { perspective, mul, fpsView, basis, ortho, lookAt, fogFor } from "../math.js";
import { MAP_VS, mapFS, SOLID_VS, solidFS, DEPTH_VS, DEPTH_FS, SKY_VS, skyFS, POST_FS, DEPTH_FILL_VS, DEPTH_COPY_FS } from "../shaders.js";
import { DECAL_VS, decalFS, BIT_VS, bitFS, prism, MAX_KINDS } from "../instanced.js";
import { aaPlan, scaledSize } from "../aa.js";
import { contactBlobs, sphereInFrustum } from "../lights.js";
import { createLightGridState, createDynLightState, createLampShadows, dynCasters, shadowViews, listRows } from "../lightstate.js";
import { MAX_DYN_LIGHTS, MASK, LIST_W } from "../../gen/glsl/lights.js";
import { chunkMesh, chunkRanges } from "../meshchunks.js";
import { prof } from "../prof.js";
import { drawnMoverParts, replacedByMover } from "../movers.js";
import { splitCut, boxMesh, lowestFloor } from "../boxmesh.js";
import { translateProgram, writeUniform } from "./wgsl.js";
import { inWater } from "../gl.js";

const FOG_DEFAULT = 0.014;
const WATER_FOG = [0.08, 0.3, 0.34];
const COLOR = "rgba8unorm", DEPTH = "depth24plus", SHADOW = "depth32float";
const ALIGN = 256; // minUniformBufferOffsetAlignment (the spec's maximum: always valid)
const MAX_BLOBS = 8;
const SOLID_DRAW = ["uModel", "uColor", "uEmit", "uAlpha"];
const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Asks for a device first: the canvas is only claimed (getContext("webgpu"), which
// rules WebGL out on it) once there is one. Throws with the reason when there isn't.
export async function createGpuRenderer(canvas, look, ctx = {}) {
  if (!globalThis.navigator?.gpu) throw new Error("this browser has no WebGPU (navigator.gpu)");
  const pp = ctx.powerPreference && ctx.powerPreference !== "default" ? { powerPreference: ctx.powerPreference } : {};
  const adapter = await navigator.gpu.requestAdapter(pp);
  if (!adapter) throw new Error("requestAdapter() found no GPU adapter");
  // The adapter's own texture limits, not the defaults (256 array layers, 8192 texels):
  // a tall map's light grid has more than 256 cell rows, as on GL
  // (MAX_ARRAY_TEXTURE_LAYERS, MAX_TEXTURE_SIZE).
  const L = adapter.limits, want = ["maxTextureArrayLayers", "maxTextureDimension2D", "maxTextureDimension3D"];
  const requiredFeatures = adapter.features?.has("timestamp-query") ? ["timestamp-query"] : []; // GPU times per pass (cl_showprof)
  const device = await adapter.requestDevice({ requiredFeatures, requiredLimits: Object.fromEntries(want.filter((k) => L?.[k]).map((k) => [k, L[k]])) });
  if (!device) throw new Error("requestDevice() failed");
  const gctx = canvas.getContext("webgpu");
  if (!gctx) throw new Error("the canvas gave no webgpu context");
  try {
    const canvasFormat = navigator.gpu.getPreferredCanvasFormat();
    gctx.configure({ device, format: canvasFormat, alphaMode: "opaque" });
    return build(canvas, look, ctx, adapter, device, gctx, canvasFormat);
  } catch (e) {
    device.destroy?.();
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { claimed: true }); // the canvas is WebGPU's now
  }
}

function build(canvas, look, ctx, adapter, device, gctx, canvasFormat) {
  const errors = []; // the first few validation errors (stats, tests)
  device.addEventListener?.("uncapturederror", (e) => {
    const m = e.error?.message || String(e.error);
    if (errors.length < 20) { errors.push(m); console.error("WebGPU:", m); }
  });
  let lost = null;
  device.lost?.then((i) => { lost = i.message || i.reason || "lost"; console.error("WebGPU device lost:", lost); });

  const pal = look.palette, sun = norm(look.sun), fogCol = pal.fog;
  const kindIndex = Object.fromEntries(look.materials.map((m, i) => [m.name, i]));
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;
  const TB = GPUTextureUsage.TEXTURE_BINDING, CD = GPUTextureUsage.COPY_DST, RA = GPUTextureUsage.RENDER_ATTACHMENT;

  // ---- the uniform arena ----
  const arena = { cap: 1 << 21, buf: null, data: null, used: 0, overflow: false, gen: 0 };
  function arenaAlloc() {
    arena.buf?.destroy();
    arena.buf = device.createBuffer({ size: arena.cap, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    arena.data = new Uint8Array(arena.cap);
    arena.gen++;
  }
  arenaAlloc();
  function alloc(bytes) {
    const off = arena.used;
    if (off + bytes > arena.cap) { arena.overflow = true; return -1; }
    arena.used = Math.ceil((off + bytes) / ALIGN) * ALIGN;
    return off;
  }

  // ---- resources ----
  const ids = new WeakMap();
  let nextId = 1;
  const idOf = (o) => { let i = ids.get(o); if (!i) { i = nextId++; ids.set(o, i); } return i; };
  const samplers = {
    linear: device.createSampler({ magFilter: "linear", minFilter: "linear", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" }),
    compare: device.createSampler({ magFilter: "linear", minFilter: "linear", compare: "less-equal", addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge" }),
  };
  const dummies = {};
  function dummy(b) { // a 1-texel texture of a binding's kind, for samplers with nothing bound yet
    const key = `${b.viewDimension}/${b.sampleType}`;
    if (dummies[key]) return dummies[key];
    const format = { float: "rgba8unorm", "unfilterable-float": "rgba32float", depth: SHADOW, uint: "r32uint", sint: "r32sint" }[b.sampleType];
    const t = device.createTexture({ size: [1, 1, 1], format, usage: TB | CD | (b.sampleType === "depth" ? RA : 0), dimension: b.viewDimension === "3d" ? "3d" : "2d" });
    if (b.sampleType === "depth") clearDepth(t);
    else if (format === "rgba8unorm") device.queue.writeTexture({ texture: t }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    return (dummies[key] = t.createView({ dimension: b.viewDimension }));
  }
  function clearDepth(t) {
    const enc = device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: t.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } }).end();
    device.queue.submit([enc.finish()]);
  }

  // ---- GPU times (timestamp-query): a begin/end pair per render pass, the pass's time
  // going to the prof section open when it began (as gl.js's timer queries: from a pass()
  // to the next); read back a few frames later through a small ring of map buffers. ----
  const QMAX = 64, RING = 4;
  const gt = device.features.has("timestamp-query") ? {
    qs: device.createQuerySet({ type: "timestamp", count: QMAX }),
    resolve: device.createBuffer({ size: QMAX * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }),
    free: Array.from({ length: RING }, () => device.createBuffer({ size: QMAX * 8, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })),
    nodes: [], n: 0, pending: 0, done: 0, skipped: 0, on: false,
  } : null;
  // A render pass, timed when there is room.
  function beginPass(desc) {
    if (gt?.on && gt.n + 2 <= QMAX) {
      desc.timestampWrites = { querySet: gt.qs, beginningOfPassWriteIndex: gt.n, endOfPassWriteIndex: gt.n + 1 };
      gt.nodes.push(prof.cur());
      gt.n += 2;
    }
    return enc.beginRenderPass(desc);
  }
  function timerStart() { if (gt) { gt.on = prof.on && gt.free.length > 0; gt.n = 0; gt.nodes = []; if (prof.on && !gt.on) gt.skipped++; } } // only while profiling, as gl.js
  function timerResolve() {
    if (!gt?.on || !gt.n) return null;
    const rb = gt.free.pop();
    enc.resolveQuerySet(gt.qs, 0, gt.n, gt.resolve, 0);
    enc.copyBufferToBuffer(gt.resolve, 0, rb, 0, gt.n * 8);
    return { rb, n: gt.n, nodes: gt.nodes };
  }
  function timerRead(r, root, at) {
    gt.pending++;
    r.rb.mapAsync(GPUMapMode.READ).then(() => {
      const t = new BigUint64Array(r.rb.getMappedRange(0, r.n * 8));
      const per = new Map();
      let total = 0;
      for (let i = 0; i < r.n; i += 2) {
        const ms = t[i + 1] > t[i] ? Number(t[i + 1] - t[i]) / 1e6 : 0;
        total += ms;
        const node = r.nodes[i / 2];
        if (node && node !== root) per.set(node, (per.get(node) || 0) + ms);
      }
      r.rb.unmap();
      for (const [node, ms] of per) prof.gpuSample(node, ms, at);
      if (root) prof.gpuSample(root, total, at);
      prof.gpuFrameSample(total, at);
      gt.done++;
    }).catch(() => {}).finally(() => { gt.pending--; gt.free.push(r.rb); });
  }
  function buffer(data, usage) {
    const b = device.createBuffer({ size: Math.max(4, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
    if (data.byteLength) device.queue.writeBuffer(b, 0, data); // our meshes are 4-byte typed arrays
    return b;
  }
  // A sampled texture filled from data (rows of bytesPerRow; layers for an array).
  function texture(format, w, h, layers, data, bytesPerRow, dimension = layers > 1 ? "2d-array" : "2d") {
    const t = device.createTexture({ size: [w, h, layers], format, usage: TB | CD });
    if (data) device.queue.writeTexture({ texture: t }, data, { bytesPerRow, rowsPerImage: h }, [w, h, layers]);
    return { tex: t, view: t.createView({ dimension }) };
  }
  const VB = GPUBufferUsage.VERTEX, IB = GPUBufferUsage.INDEX;

  // ---- programs ----
  // One GLSL program pair -> one WGSL module, its bind group layouts, a pipeline per
  // render state (cached). async: the first pipeline compiles in the background
  // (createRenderPipelineAsync, as KHR_parallel_shader_compile on GL); ready says when.
  // buffers: the vertex buffers, [{stride, step, attrs: {name: offset}}] (default: one
  // per attribute, tightly packed).
  const progs = [];
  function program(name, vs, fs, { draw = [], flipY = true, async = false, buffers = null } = {}) {
    const t0 = performance.now();
    const t = translateProgram({ vs, fs, draw, flipY, name });
    const module = device.createShaderModule({ code: t.code, label: name });
    module.getCompilationInfo?.().then((ci) => {
      const errs = ci.messages.filter((m) => m.type === "error");
      if (errs.length) {
        p.failed = errs.map((m) => `${m.lineNum}:${m.linePos} ${m.message}\n    ${t.code.split("\n")[m.lineNum - 1]?.trim()}`).join("\n");
        console.error(`WGSL ${name}:\n${p.failed}`);
      }
    });
    const bgl0 = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: VF, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: t.U.size } },
      { binding: 1, visibility: VF, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: t.D.size } },
    ] });
    const bgl1 = t.bindings.length ? device.createBindGroupLayout({ entries: t.bindings.map((b) => (b.kind === "texture"
      ? { binding: b.binding, visibility: VF, texture: { sampleType: b.sampleType, viewDimension: b.viewDimension } }
      : { binding: b.binding, visibility: VF, sampler: { type: b.comparison ? "comparison" : "filtering" } })) }) : null;
    const layout = device.createPipelineLayout({ bindGroupLayouts: bgl1 ? [bgl0, bgl1] : [bgl0] });
    const Ub = new ArrayBuffer(t.U.size), Db = new ArrayBuffer(t.D.size);
    const attr = Object.fromEntries(t.attribs.map((a) => [a.name, a]));
    const fmt = (a) => (dimOf(a.type) === 1 ? "float32" : `float32x${dimOf(a.type)}`);
    const vbufs = buffers
      ? buffers.map((b) => ({ arrayStride: b.stride, stepMode: b.step || "vertex", attributes: Object.entries(b.attrs).map(([n, off]) => ({ shaderLocation: attr[n].location, offset: off, format: fmt(attr[n]) })) }))
      : t.attribs.map((a) => ({ arrayStride: dimOf(a.type) * 4, attributes: [{ shaderLocation: a.location, offset: 0, format: fmt(a) }] }));
    const p = {
      name, t, module, layout, bgl0, bgl1, vbufs, pipes: new Map(), ready: !async, failed: null, compileMs: performance.now() - t0,
      U: { f32: new Float32Array(Ub), i32: new Int32Array(Ub), u8: new Uint8Array(Ub) }, D: { f32: new Float32Array(Db), i32: new Int32Array(Db), u8: new Uint8Array(Db) },
      uOff: -1, uFrame: -1, dirty: true, bg0: null, bg0Gen: -1, bg1: null, bg1Key: "", async,
      set(n, v) { if (writeUniform(t.U, p.U.f32, p.U.i32, n, v)) p.dirty = true; },
      setAll(o) { for (const k in o) p.set(k, o[k]); },
      dset(n, v) { writeUniform(t.D, p.D.f32, p.D.i32, n, v); },
    };
    progs.push(p);
    return p;
  }
  // st: {color (format | null), samples, depth (format | null), depthWrite, depthCompare, blend, bias: [units, slope]}
  function pipeline(p, st) {
    const key = `${st.color}|${st.samples}|${st.depth}|${st.depthWrite}|${st.depthCompare}|${st.blend}|${st.bias}`;
    let e = p.pipes.get(key);
    if (e) return e.pipe;
    const desc = {
      label: p.name, layout: p.layout,
      vertex: { module: p.module, entryPoint: "_vs", buffers: p.vbufs },
      primitive: { topology: "triangle-list", cullMode: "none" },
      multisample: { count: st.samples || 1 },
    };
    if (st.color) desc.fragment = { module: p.module, entryPoint: "_fs", targets: [{ format: st.color, ...(st.blend ? { blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } } } : {}) }] };
    else if (st.fragDepth) desc.fragment = { module: p.module, entryPoint: "_fs", targets: [] };
    if (st.depth) desc.depthStencil = { format: st.depth, depthWriteEnabled: !!st.depthWrite, depthCompare: st.depthCompare || "less", depthBias: st.bias?.[0] ?? 0, depthBiasSlopeScale: st.bias?.[1] ?? 0 };
    if (p.async && !p.pipes.size) {
      e = { pipe: null };
      p.pipes.set(key, e);
      const t0 = performance.now();
      device.createRenderPipelineAsync(desc).then((pipe) => { e.pipe = pipe; p.ready = true; loadMs.compile += performance.now() - t0; })
        .catch((err) => { p.failed = String(err.message || err); console.error(`WebGPU pipeline ${p.name}:`, p.failed); });
      return null;
    }
    e = { pipe: device.createRenderPipeline(desc) };
    p.pipes.set(key, e);
    return e.pipe;
  }
  function bind0(p) {
    if (!p.bg0 || p.bg0Gen !== arena.gen) {
      p.bg0 = device.createBindGroup({ layout: p.bgl0, entries: [
        { binding: 0, resource: { buffer: arena.buf, size: p.t.U.size } },
        { binding: 1, resource: { buffer: arena.buf, size: p.t.D.size } },
      ] });
      p.bg0Gen = arena.gen;
    }
    return p.bg0;
  }
  // res: name -> GPUTextureView (each sampler uniform's texture; a missing one gets a dummy)
  function bind1(p, res) {
    const entries = p.t.bindings.map((b) => {
      if (b.kind === "sampler") return { binding: b.binding, resource: b.comparison ? samplers.compare : samplers.linear };
      return { binding: b.binding, resource: res[b.name] || dummy(b) };
    });
    const key = entries.map((e) => idOf(e.resource)).join(",");
    if (key !== p.bg1Key) { p.bg1 = device.createBindGroup({ layout: p.bgl1, entries }); p.bg1Key = key; }
    return p.bg1;
  }
  // One draw: the program's U (copied into the arena when it changed this frame) and D.
  function draw(pass, p, st, { vbufs, ibuf, count, first = 0, instances = 1, res = {} }) {
    const pipe = pipeline(p, st);
    if (!pipe || !count || !instances) return false;
    if (p.dirty || p.uFrame !== frameNo) {
      const off = alloc(p.t.U.size);
      if (off < 0) return false;
      arena.data.set(p.U.u8, off);
      p.uOff = off; p.uFrame = frameNo; p.dirty = false;
    }
    const dOff = alloc(p.t.D.size);
    if (dOff < 0) return false;
    arena.data.set(p.D.u8, dOff);
    pass.setPipeline(pipe);
    pass.setBindGroup(0, bind0(p), [p.uOff, dOff]);
    if (p.bgl1) pass.setBindGroup(1, bind1(p, res));
    vbufs.forEach((b, i) => pass.setVertexBuffer(i, b));
    if (ibuf) { pass.setIndexBuffer(ibuf, "uint32"); pass.drawIndexed(count, instances, first); } else pass.draw(count, instances, first);
    draws++;
    return true;
  }

  const loadMs = { mesh: 0, lights: 0, shadows: 0, compile: 0, ready: 0 };
  const depthProg = program("depth", DEPTH_VS, DEPTH_FS, { draw: ["uModel"] });
  const fillProg = program("depth-fill", DEPTH_FILL_VS, DEPTH_FS);
  const copyProg = program("depth-copy", DEPTH_FILL_VS, DEPTH_COPY_FS, { draw: ["uCopyOff"] });
  const skyProg = program("sky", SKY_VS, skyFS(pal, look.sky));
  const postProg = program("post", SKY_VS, POST_FS, { flipY: false });
  const DEPTH_ST = { color: null, samples: 1, depth: SHADOW, depthWrite: true, depthCompare: "less" };
  const FILL_ST = { ...DEPTH_ST, depthCompare: "always" };
  const COPY_ST = { ...DEPTH_ST, depthCompare: "always", fragDepth: true };

  // Lit programs come in variants (gen/glsl/lights.js): with map lights, and with lamp
  // shadows too; built on first use (in the background) and kept. The map's also per
  // material set (usedKinds). Until a variant is ready the last ready one draws.
  const variants = {};
  let usedKinds = null, usedKey = "all";
  function variant(lights, shadows) {
    const key = `${+lights}${+shadows}`;
    if (!variants[key]) {
      const defs = [...(lights ? ["HAS_LIGHTS"] : []), ...(shadows ? ["HAS_LIGHT_SHADOWS"] : [])];
      variants[key] = { key, defs, maps: {}, solid: program(`solid${key}`, SOLID_VS, solidFS(pal, defs), { draw: SOLID_DRAW, async: key !== "00" && !ctx.syncLoad }), marks: null };
    }
    const v = variants[key];
    if (usedKinds && !v.maps[usedKey]) {
      const t0 = performance.now();
      v.maps[usedKey] = program(`map${key}[${usedKinds.size} materials]`, MAP_VS, mapFS(pal, look.materials, v.defs, usedKinds), { async: !ctx.syncLoad });
      loadMs.compile += performance.now() - t0;
    }
    return { map: v.maps[usedKey] || null, solid: v.solid, v, key: usedKey };
  }
  // The decal and casing programs of a variant (bullet holes, casings: engine/instanced.js).
  function marksOf(v) {
    if (!v.marks) {
      v.marks = {
        decal: program(`decal${v.key}`, DECAL_VS, decalFS(pal, v.defs), { async: !ctx.syncLoad, buffers: [{ stride: 8, attrs: { aCorner: 0 } }, { stride: 32, step: "instance", attrs: { aA: 0, aB: 16 } }] }),
        bit: program(`bit${v.key}`, BIT_VS, bitFS(pal, v.defs), { async: !ctx.syncLoad, buffers: [{ stride: 12, attrs: { aPos: 0 } }, { stride: 12, attrs: { aNrm: 0 } }, { stride: 32, step: "instance", attrs: { aA: 0, aB: 16 } }] }),
      };
    }
    return v.marks;
  }
  let cur = variant(false, false); // the programs drawing now: {map, solid, v, key}
  let mapProg = null, mapProgKey = null;
  const skyProgs = [skyProg];
  let loading = false, loadStart = 0;
  function pickPrograms(samples) {
    const want = variant(opts.lights && lg.lights().length > 0, opts.lights && lamps.baked() > 0);
    const st = mainState(samples);
    pipeline(want.solid, st); // start their compiles
    if (want.map) pipeline(want.map, st);
    if (want.solid.ready && (!want.map || want.map.ready)) {
      cur = want;
      mapProg = want.map; mapProgKey = want.key;
    } else if (mapProgKey !== want.key) mapProg = null;
  }

  const skyBuf = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]), VB);
  const cube = boxMesh([{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }], () => 0, -Infinity);
  const cubeB = { pos: buffer(cube.pos, VB), nrm: buffer(cube.nrm, VB), idx: buffer(cube.idx, IB), n: cube.idx.length };

  let mapB = null, mapCount = 0, mapBounds = null, mapCut = null, mapCutCount = 0, drawCount = 0, chunkB = null, mapChunks = null;
  let mapFog = null, skyMode = 0, waterVols = [], underwater = false;
  const fogColor = () => (underwater ? WATER_FOG : mapFog?.color ?? fogCol);
  let vp = null, fov = 1.3, aspect = 1, frameNo = 0, draws = 0, drawn = 0, enc = null;
  const opts = { shadowSize: 2048, shadowQuality: 2, maxInFlight: 0, finish: false, fog: FOG_DEFAULT, aa: "auto", renderScale: 1, lightShadows: 2, lightShadowSize: 512, lights: true, lightDebug: 0, dynShadows: 2, dynShadowSize: 128, dynFlood: false, aaSharp: 0 };
  const sh = { tex: null, view: null, size: 0, vp: null, texel: 0 };
  let blobs = { n: 0, data: new Float32Array(MAX_BLOBS * 4) };
  let lastPlan = { label: "auto", scale: 1, direct: false, samples: 0, fxaa: false };
  let inFlight = 0, mapBuilds = 0;
  const lat = { latchToGpu: null, submitToGpu: null, skipped: 0 };
  const ema = (old, v) => (old == null ? v : old * 0.9 + v * 0.1);

  // ---- depth tiles: one pass per atlas at a time (load, never clear: tiles are cleared by DEPTH_FILL) ----
  let tp = null;
  function tilePass(view) {
    if (tp?.view === view) return tp.pass;
    tp?.pass.end();
    tp = { view, pass: beginPass({ colorAttachments: [], depthStencilAttachment: { view, depthLoadOp: "load", depthStoreOp: "store" } }) };
    return tp.pass;
  }
  function endTiles() { tp?.pass.end(); tp = null; }
  function tile(pass, x, y, size) { pass.setViewport(x, y, size, size, 0, 1); pass.setScissorRect(x, y, size, size); }
  const clearTile = (pass) => draw(pass, fillProg, FILL_ST, { vbufs: [skyBuf], count: 3 });
  function depthSolids(pass, solids, st) {
    for (const sd of solids) {
      depthProg.dset("uModel", sd.m);
      draw(pass, depthProg, st, { vbufs: [cubeB.pos], ibuf: cubeB.idx, count: cubeB.n });
    }
  }

  // ---- local lights and sky visibility (engine/lightstate.js) ----
  let lgt = {};
  const lg = createLightGridState({
    free() { for (const k in lgt) lgt[k].tex.destroy(); lgt = {}; },
    upload(r, lights) {
      const g = r.grid;
      lgt.sky = texture("r8unorm", g.nx, g.nz, g.ny, r.sky, g.nx, "2d-array");
      let bytes = g.n;
      if (!lights.length) return bytes;
      if (r.cells) {
        const d = r.cDims;
        lgt.cells = texture("r32uint", d[0], d[2], d[1], r.cells, d[0] * 4, "2d-array");
        const list = listRows(r.list);
        lgt.list = texture("r16uint", LIST_W, list.length / LIST_W, 1, list, LIST_W * 2);
        bytes += r.cells.byteLength + list.byteLength;
      }
      lgt.data = texture("rgba32float", 4, lights.length, 1, r.data, 64);
      return bytes + r.data.byteLength;
    },
    updateRow(li, data) {
      device.queue.writeTexture({ texture: lgt.data.tex, origin: [3, li, 0] }, data, { offset: (li * 16 + 12) * 4, bytesPerRow: 16 }, [1, 1, 1]);
    },
  }, () => opts.lights);

  // ---- dynamic lights: their flood masks, MASK layers a slot ----
  const mask = texture("r8unorm", MAX_DYN_LIGHTS * MASK, MASK, MASK, null, MASK, "2d-array"); // slots side by side in x (gl.js)
  const fl = createDynLightState(lg, () => opts.lights, () => !!opts.dynFlood, (slot, data) => {
    device.queue.writeTexture({ texture: mask.tex, origin: [slot * MASK, 0, 0] }, data, { bytesPerRow: MASK, rowsPerImage: MASK }, [MASK, MASK, MASK]);
  });

  // ---- shadowed lamps (engine/lightstate.js createLampShadows decides) ----
  const lsd = { stat: null, statView: null, mat: null, dyn: null, dynView: null };
  const LAMP_ST = { ...DEPTH_ST, bias: [4, 2] };
  const lamps = createLampShadows({
    alloc(lay) {
      lsd.stat = device.createTexture({ size: [lay.width, lay.height], format: SHADOW, usage: TB | RA });
      lsd.statView = lsd.stat.createView();
      lsd.mat = texture("rgba32float", 5, lay.tiles, 1, new Float32Array(lay.tiles * 20), 80);
    },
    allocPool(cols, rows, T) {
      lsd.dyn?.destroy(); lsd.dyn = lsd.dynView = null;
      if (!cols) return;
      lsd.dyn = device.createTexture({ size: [cols * T, rows * T], format: SHADOW, usage: TB | RA });
      lsd.dynView = lsd.dyn.createView();
    },
    free() {
      lsd.stat?.destroy(); lsd.mat?.tex.destroy(); lsd.dyn?.destroy();
      Object.assign(lsd, { stat: null, statView: null, mat: null, dyn: null, dynView: null });
    },
    begin() {},
    end() {},
    bake(v, x, y, size) {
      const pass = tilePass(lsd.statView);
      tile(pass, x, y, size);
      clearTile(pass);
      depthProg.set("uVP", v);
      depthProg.dset("uModel", ID);
      draw(pass, depthProg, LAMP_ST, { vbufs: [mapB.pos], ibuf: mapB.idx, count: mapCount });
    },
    copy(sx, sy, dx, dy, T) {
      const pass = tilePass(lsd.dynView);
      tile(pass, dx, dy, T);
      copyProg.dset("uCopyOff", [sx - dx, sy - dy]);
      draw(pass, copyProg, COPY_ST, { vbufs: [skyBuf], count: 3, res: { uDepthSrc: lsd.statView } });
    },
    casters(v, x, y, size, solids) {
      const pass = tilePass(lsd.dynView);
      tile(pass, x, y, size);
      depthProg.set("uVP", v);
      depthSolids(pass, solids, LAMP_ST);
    },
    mats(m, base, count) {
      device.queue.writeTexture({ texture: lsd.mat.tex, origin: [0, base, 0] }, m, { offset: base * 80, bytesPerRow: 80 }, [5, count, 1]);
    },
  }, lg);

  // ---- cube shadows for dynamic lights (as gl.js dynShadowPass) ----
  const ds = { tex: null, view: null, mat: null, mats: null, size: 0, cap: 0, renders: 0, draws: 0, ranges: [] };
  function ensureDynShadows(n, size) {
    if (ds.cap === n && ds.size === size) return;
    fl.replan(); // the atlas is new: the lights lit now pick (and render) their slots again
    ds.tex?.destroy(); ds.mat?.tex.destroy();
    Object.assign(ds, { tex: null, view: null, mat: null, mats: null, cap: n, size });
    if (!n) return;
    ds.tex = device.createTexture({ size: [6 * size, n * size], format: SHADOW, usage: TB | RA });
    ds.view = ds.tex.createView();
    ds.mats = new Float32Array(n * 6 * 20);
    ds.mat = texture("rgba32float", 5, n * 6, 1, ds.mats, 80);
  }
  function dynShadowPass(solids) {
    if (!fl.lit()) return;
    const n = !mapB || !opts.lights ? 0 : opts.dynFlood ? Math.max(0, Math.min(4, opts.dynShadows | 0)) : MAX_DYN_LIGHTS;
    ensureDynShadows(n, opts.dynShadowSize | 0 || 128);
    const onScreen = (l) => !vp || sphereInFrustum(vp, l.pos, l.range * 0.5);
    const jobs = fl.plan(n, onScreen);
    if (!jobs.length) return;
    const S = ds.size, st = { ...DEPTH_ST, bias: [4, 2] };
    for (const { light } of jobs) {
      const l = { kind: "point", pos: light.pos, range: light.range }, s = light.sh;
      const casters = dynCasters(l, solids);
      const map = mapChunks ? chunkRanges(mapChunks, l.pos, l.range, ds.ranges) : null;
      shadowViews(l, S).forEach((v, f) => {
        ds.mats.set(v.vp, (s * 6 + f) * 20);
        ds.mats[(s * 6 + f) * 20 + 16] = v.texel;
        const pass = tilePass(ds.view);
        tile(pass, f * S, s * S, S);
        clearTile(pass);
        depthProg.set("uVP", v.vp);
        depthProg.dset("uModel", ID);
        if (map) for (let k = 0; k < map.length; k += 2) draw(pass, depthProg, st, { vbufs: [mapB.pos], ibuf: chunkB, count: map[k + 1], first: map[k] });
        else draw(pass, depthProg, st, { vbufs: [mapB.pos], ibuf: mapB.idx, count: mapCount });
        ds.draws += map ? map.length / 2 : 1;
        depthSolids(pass, casters, st);
      });
      ds.renders++;
    }
    endTiles();
    device.queue.writeTexture({ texture: ds.mat.tex }, ds.mats, { bytesPerRow: 80 }, [5, ds.cap * 6, 1]);
  }

  function setOptions(o) { Object.assign(opts, o); }
  function canRender() {
    if (!opts.maxInFlight) return true;
    const ok = inFlight < opts.maxInFlight;
    if (!ok) lat.skipped++;
    return ok;
  }
  const ainfo = adapter.info || {};
  const infoCache = {
    backend: "webgpu", desynchronized: false, powerPreference: ctx.powerPreference || "default",
    gpu: `WebGPU ${[ainfo.vendor, ainfo.architecture, ainfo.device, ainfo.description].filter(Boolean).join(" ")}`.trim(),
    timerQuery: !!gt, antialias: false, msaaSamples: [4],
  };
  const info = () => infoCache;
  // WebGPU has 1 or 4 samples; no canvas MSAA (auto: our own, 4x).
  const plan = () => aaPlan(opts.aa, { builtin: false, samples: [4] }, opts.renderScale);

  // ---- targets ----
  const tg = { w: 0, h: 0, samples: -1, color: null, colorView: null, ms: null, msView: null, depth: null, depthView: null };
  function ensureTarget(w, h, samples) {
    if (tg.w === w && tg.h === h && tg.samples === samples) return;
    for (const t of [tg.color, tg.ms, tg.depth]) t?.destroy();
    tg.color = device.createTexture({ size: [w, h], format: COLOR, usage: RA | TB });
    tg.colorView = tg.color.createView();
    tg.ms = samples ? device.createTexture({ size: [w, h], format: COLOR, usage: RA, sampleCount: samples }) : null;
    tg.msView = tg.ms?.createView() ?? null;
    tg.depth = device.createTexture({ size: [w, h], format: DEPTH, usage: RA, sampleCount: samples || 1 });
    tg.depthView = tg.depth.createView();
    Object.assign(tg, { w, h, samples });
  }
  function ensureShadowMap() {
    const size = opts.shadowSize;
    if (sh.size === size) return;
    sh.tex?.destroy();
    sh.tex = device.createTexture({ size: [size, size], format: SHADOW, usage: RA | TB });
    sh.view = sh.tex.createView();
    sh.size = size;
    sh.vp = null;
  }
  function fitShadow() { // as gl.js: one fixed ortho frustum from the sun around the map
    const [mn, mx] = mapBounds;
    const c = [(mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2];
    const up = Math.abs(sun[1]) > 0.99 ? [0, 0, 1] : [0, 1, 0];
    const view = lookAt([c[0] + sun[0], c[1] + sun[1], c[2] + sun[2]], c, up);
    let l = Infinity, r = -Infinity, b = Infinity, t = -Infinity, n = Infinity, f = -Infinity;
    for (let i = 0; i < 8; i++) {
      const p = [i & 1 ? mx[0] : mn[0], i & 2 ? mx[1] : mn[1], i & 4 ? mx[2] : mn[2]];
      const x = view[0] * p[0] + view[4] * p[1] + view[8] * p[2] + view[12];
      const y = view[1] * p[0] + view[5] * p[1] + view[9] * p[2] + view[13];
      const z = view[2] * p[0] + view[6] * p[1] + view[10] * p[2] + view[14];
      l = Math.min(l, x); r = Math.max(r, x); b = Math.min(b, y); t = Math.max(t, y);
      n = Math.min(n, -z); f = Math.max(f, -z);
    }
    sh.vp = mul(ortho(l, r, b, t, n - 1, f + 1), view);
    sh.texel = Math.max(r - l, t - b) / sh.size;
  }
  function shadowPass(solids) {
    ensureShadowMap();
    if (!sh.vp) fitShadow();
    const pass = beginPass({ colorAttachments: [], depthStencilAttachment: { view: sh.view, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
    const st = { ...DEPTH_ST, bias: [2, 1.5] };
    depthProg.set("uVP", sh.vp);
    depthProg.dset("uModel", ID);
    draw(pass, depthProg, st, { vbufs: [mapB.pos], ibuf: mapB.idx, count: drawCount });
    depthSolids(pass, solids.filter((s) => !(s.emit >= 1 || s.alpha < 1)), st);
    pass.end();
  }

  // ---- the map ----
  const belts = { movers: [], floor: 0, steps: 0, bufs: null, caps: null, idx: null, idxCap: 0 };
  function beltBuffers(m) {
    const arrs = [m.pos, m.nrm, m.face, m.kind, m.org];
    if (!belts.bufs) { belts.bufs = []; belts.caps = []; }
    arrs.forEach((a, i) => {
      if (!belts.bufs[i] || belts.caps[i] < a.byteLength) {
        belts.bufs[i]?.destroy();
        belts.caps[i] = Math.max(256, a.byteLength * 2);
        belts.bufs[i] = device.createBuffer({ size: belts.caps[i], usage: VB | GPUBufferUsage.COPY_DST });
      }
      device.queue.writeBuffer(belts.bufs[i], 0, a);
    });
    if (!belts.idx || belts.idxCap < m.idx.byteLength) {
      belts.idx?.destroy();
      belts.idxCap = Math.max(256, m.idx.byteLength * 2);
      belts.idx = device.createBuffer({ size: belts.idxCap, usage: IB | GPUBufferUsage.COPY_DST });
    }
    device.queue.writeBuffer(belts.idx, 0, m.idx);
  }
  function drawBelts(pass, st, t, res) {
    if (!belts.movers.length) { belts.steps = 0; return; }
    const steps = drawnMoverParts(belts.movers, t);
    const m = boxMesh(steps, (b) => kindIndex[b.kind] ?? -1, belts.floor);
    if (!m.idx.length) { belts.steps = 0; return; }
    beltBuffers(m);
    draw(pass, mapProg, st, { vbufs: belts.bufs, ibuf: belts.idx, count: m.idx.length, res });
    belts.steps = steps.length;
  }
  let gridStep = null; // the light grid's build while it runs in the worker: {step, frac}
  function setMap(map, { preview = false } = {}) {
    const unknown = new Set(), t0 = performance.now();
    if (!preview) Object.assign(loadMs, { mesh: 0, lights: 0, shadows: 0, compile: 0, ready: 0 });
    loading = true; loadStart = t0;
    const movers = preview ? [] : map.movers || [];
    belts.floor = lowestFloor(map.boxes);
    waterVols = preview ? [] : map.water || [];
    const surfaces = waterVols.map((w) => ({ min: [w.min[0], w.max[1] - 0.02, w.min[2]], max: [...w.max], kind: "water" }));
    let solids = movers.length ? map.boxes.filter((b) => !replacedByMover(b, movers)) : map.boxes;
    mapCut = map.cut ?? null;
    const { below, lid } = splitCut(solids, mapCut);
    solids = below;
    const kindOf = (b) => { if (b.kind in kindIndex) return kindIndex[b.kind]; unknown.add(b.kind); return -1; };
    mapCutCount = lid.length ? boxMesh([...solids, ...surfaces], kindOf, belts.floor).idx.length : 0;
    const m = boxMesh([...solids, ...surfaces, ...lid], kindOf, belts.floor);
    belts.movers = movers;
    if (unknown.size) console.warn(`map uses unknown materials: ${[...unknown].join(", ")}`);
    usedKinds = preview ? new Set(Object.values(kindIndex)) : new Set([...map.boxes, ...surfaces, ...movers.map((mv) => ({ kind: mv.mat }))].map((b) => kindIndex[b.kind]).filter((i) => i != null));
    usedKey = preview ? "all" : [...usedKinds].sort((a, b) => a - b).join(",");
    if (mapB) for (const b of Object.values(mapB)) b.destroy?.();
    chunkB?.destroy();
    mapB = { pos: buffer(m.pos, VB), nrm: buffer(m.nrm, VB), face: buffer(m.face, VB), kind: buffer(m.kind, VB), org: buffer(new Float32Array(m.pos.length), VB), idx: buffer(m.idx, IB) };
    mapCount = drawCount = m.idx.length;
    mapChunks = preview ? null : chunkMesh(m.pos, m.idx);
    chunkB = mapChunks ? buffer(mapChunks.idx, IB) : null;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const b of map.boxes) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], b.min[a]); mx[a] = Math.max(mx[a], b.max[a]); }
    mx[1] = Math.max(mx[1], mn[1] + 1) + 4;
    mapBounds = [mn, mx];
    mapFog = map.fog ?? null;
    skyMode = Math.max(0, (look.skies ?? [""]).indexOf(map.sky ?? ""));
    sh.vp = null;
    variant(false, false); // the unlit map program starts compiling now
    const t1 = performance.now();
    if (preview || ctx.syncLoad) {
      lg.set(preview ? { boxes: [], lights: [] } : map);
      gridStep = null;
      gridDone(t0, t1, preview);
      return;
    }
    // The light grid in a worker (seconds on a big lit map): the page, its
    // loading screen and its socket stay live meanwhile.
    lamps.free();
    gridStep = { step: "grid", frac: 0 };
    lg.setAsync(map, (step, frac) => { gridStep = { step, frac }; }, () => { gridStep = null; gridDone(t0, t1, false); });
    fl.reset(); // no grid yet: no dynamic lights until it lands
    if (gridStep) loadMs.mesh = t1 - t0;
  }
  function gridDone(t0, t1, preview) {
    fl.reset();
    if (!preview) mapBuilds++;
    const t2 = performance.now();
    lamps.setup(lg.lights());
    if (!preview) Object.assign(loadMs, { mesh: loadMs.mesh || t1 - t0, lights: t2 - t1, shadows: performance.now() - t2 });
  }
  // The map's pipeline compiled (async): the map is drawn from now on.
  function isLoading() {
    if (loading && mapProg?.ready) { loading = false; loadMs.ready = performance.now() - loadStart; }
    return loading || !!gridStep;
  }
  const GRID_STEPS = { grid: [0, 0.15], sky: [0.15, 0.2], lights: [0.35, 0.55], zones: [0.9, 0.1] };
  function loadStep() {
    if (gridStep) { const [a, w] = GRID_STEPS[gridStep.step] || [0, 0]; return { step: "lights", frac: Math.min(1, a + w * gridStep.frac) }; }
    return isLoading() && !ctx.syncLoad ? { step: "shaders", frac: 0 } : null;
  }

  function resize() {
    if (ctx.fixedSize) { aspect = canvas.width / Math.max(canvas.height, 1); return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    aspect = w / Math.max(h, 1);
  }

  // The lighting uniforms every lit program shares (gl.js common).
  function common(p, eye, time) {
    p.set("uEye", eye); p.set("uSun", sun); p.set("uFog", fogColor());
    p.set("uFogK", underwater ? 0.15 : mapFog ? mapFog.density * opts.fog / FOG_DEFAULT : fogFor(opts.fog, mapBounds));
    p.set("uTime", time);
    p.set("uAaSharp", opts.aaSharp || 0);
    p.setAll(lg.uniformValues());
    p.setAll(fl.uniformValues());
    p.set("uDSTile", ds.size || 1);
    p.set("uDSAtlas", [ds.size * 6 || 1, ds.size * ds.cap || 1]);
    p.setAll(lamps.uniformValues());
    p.set("uLightDebug", opts.lightDebug | 0);
    p.set("uBlobN", blobs.n);
    if (blobs.n) p.set("uBlobs", blobs.data);
    const q = sh.vp && mapB ? opts.shadowQuality : 0;
    p.set("uShadowQ", q);
    if (q) { p.set("uShadowVP", sh.vp); p.set("uShadowTexel", sh.texel); }
  }
  let res = {};
  const litRes = () => ({
    uShadowMap: sh.view, uSkyVis: lgt.sky?.view, uLightCells: lgt.cells?.view, uLightList: lgt.list?.view, uLightData: lgt.data?.view,
    uLShadow: lsd.statView, uLSMat: lsd.mat?.view, uLShadowDyn: lsd.dynView, uDynMask: mask.view, uDynShadow: ds.view, uDynSMat: ds.mat?.view,
  });

  function drawSolids(pass, list, st) {
    const p = cur.solid;
    let clear = 0;
    p.dset("uAlpha", 1);
    for (const s of list) { if (s.alpha < 1) { clear++; continue; } drawSolid(pass, p, s, st); }
    if (!clear) return;
    const stb = { ...st, blend: true, depthWrite: false };
    for (const s of list) {
      if (!(s.alpha < 1)) continue;
      p.dset("uAlpha", Math.max(0, s.alpha));
      drawSolid(pass, p, s, stb);
    }
  }
  function drawSolid(pass, p, s, st) {
    p.dset("uModel", s.m);
    p.dset("uColor", s.color);
    p.dset("uEmit", s.emit || 0);
    draw(pass, p, st, { vbufs: [cubeB.pos, cubeB.nrm], ibuf: cubeB.idx, count: cubeB.n, res });
  }

  // ---- decals and casings (engine/instanced.js: the same records, one draw each) ----
  const decalCorners = buffer(new Float32Array([-1, -1, 1, -1, 1, 1, -1, -1, 1, 1, -1, 1]), VB);
  const prismMesh = prism();
  const prismB = { pos: buffer(prismMesh.pos, VB), nrm: buffer(prismMesh.nrm, VB) };
  const rings = { decals: { buf: null, cap: 0, version: -1 }, bits: { buf: null, cap: 0, version: -1 } };
  const markStats = { decals: 0, bits: 0, draws: 0 };
  function ringBuffer(r, ring) {
    if (r.cap < ring.data.byteLength) {
      r.buf?.destroy();
      r.cap = ring.data.byteLength;
      r.buf = device.createBuffer({ size: r.cap, usage: VB | GPUBufferUsage.COPY_DST });
      r.version = -1;
    }
    if (r.version !== ring.version && ring.count) device.queue.writeBuffer(r.buf, 0, ring.data, 0, ring.count * ring.stride);
    r.version = ring.version;
    return r.buf;
  }
  function drawMarks(pass, m, st, eye, time) {
    markStats.decals = markStats.bits = markStats.draws = 0;
    if (!m) return;
    const mp = marksOf(cur.v);
    if (m.bits?.count && m.kinds) {
      const p = mp.bit;
      common(p, eye, time);
      p.set("uVP", vp);
      const dims = new Float32Array(MAX_KINDS * 2), cols = new Float32Array(MAX_KINDS * 3), base = new Float32Array(MAX_KINDS);
      m.kinds.slice(0, MAX_KINDS).forEach((k, i) => { dims.set([k.len, k.rad], i * 2); cols.set(k.color, i * 3); base[i] = k.base ?? 1; });
      p.set("uKDim", dims); p.set("uKCol", cols); p.set("uKBase", base);
      if (draw(pass, p, st, { vbufs: [prismB.pos, prismB.nrm, ringBuffer(rings.bits, m.bits)], count: prismMesh.n, instances: m.bits.count, res })) {
        markStats.bits = m.bits.count; markStats.draws++;
      }
    }
    if (m.decals?.count) {
      const p = mp.decal;
      common(p, eye, time);
      p.set("uVP", vp);
      p.set("uCam", [eye[0], eye[1], eye[2], (2 * Math.tan(fov / 2)) / Math.max(1, canvas.height)]);
      // blended, on the face (never z-fighting it): GL's polygonOffset(-1, -4)
      if (draw(pass, p, { ...st, blend: true, depthWrite: false, bias: [-4, -1] }, { vbufs: [decalCorners, ringBuffer(rings.decals, m.decals)], count: 6, instances: m.decals.count, res })) {
        markStats.decals = m.decals.count; markStats.draws++;
      }
    }
  }

  function frame(f) {
    prof.begin("gfx");
    root = prof.cur();
    try { frameIn(f); } finally { prof.end(); }
  }
  let root = null;
  function frameIn(f) {
    if (f.noGL) {
      resize();
      fov = f.fov ?? 1.3;
      vp = mul(perspective(fov, aspect, 0.05, 400), fpsView(f.eye, f.yaw, f.pitch, f.frame));
      lastPlan = plan();
      pickPrograms(lastPlan.samples); // starts their compiles
      isLoading();
      return;
    }
    if (lost) return;
    if (arena.overflow) { arena.cap *= 2; arenaAlloc(); arena.overflow = false; }
    arena.used = 0;
    frameNo++; drawn++; draws = 0;
    underwater = inWater(waterVols, f.eye);
    drawCount = mapCutCount && f.eye[1] > mapCut ? mapCutCount : mapCount;
    enc = device.createCommandEncoder();
    timerStart();
    if (mapB && opts.shadowQuality > 0) { prof.begin("shadow"); shadowPass(f.solids || []); prof.end(); }
    prof.begin("lights");
    resize();
    fov = f.fov ?? 1.3;
    vp = mul(perspective(fov, aspect, 0.05, 400), fpsView(f.eye, f.yaw, f.pitch, f.frame));
    lg.cull(f.eye, vp);
    fl.update(f.dynNow, f.eye);
    prof.end();
    if (mapB) {
      prof.begin("lamps");
      if (opts.lights) lamps.frame(f.eye, f.solids || [], f.players || [], vp, opts.lightShadows);
      endTiles();
      prof.end();
    }
    prof.begin("dynshadow"); dynShadowPass(f.solids || []); prof.end();
    prof.begin("setup");
    fl.pack();
    blobs = contactBlobs(f.players || [], f.eye, MAX_BLOBS, blobs.data);
    const pl = lastPlan = plan();
    pickPrograms(pl.samples);
    isLoading();
    res = litRes();
    const [w, h] = scaledSize(canvas.width, canvas.height, pl.scale, device.limits.maxTextureDimension2D);
    ensureTarget(w, h, pl.samples);
    const fc = fogColor();
    const hasOverlay = !!f.overlay?.length;
    const colorAtt = (load, last) => (pl.samples
      ? { view: tg.msView, resolveTarget: last ? tg.colorView : undefined, loadOp: load ? "load" : "clear", storeOp: last ? "discard" : "store", clearValue: [fc[0], fc[1], fc[2], 1] }
      : { view: tg.colorView, loadOp: load ? "load" : "clear", storeOp: "store", clearValue: [fc[0], fc[1], fc[2], 1] });
    prof.end();
    prof.begin("scene"); // the main pass: sky, world, marks, solids (one GPU time)
    let pass = beginPass({ colorAttachments: [colorAtt(false, !hasOverlay)], depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" } });

    prof.begin("sky");
    const st = mainState(pl.samples);
    common(skyProg, f.eye, f.time);
    const b = basis(f.yaw, f.pitch, f.frame);
    skyProg.set("uFwd", b.fwd); skyProg.set("uRight", b.right); skyProg.set("uUp", b.up);
    const ty = Math.tan(fov / 2);
    skyProg.set("uTan", [ty * aspect, ty]);
    const fm = f.sky == null ? -1 : (look.skies ?? [""]).indexOf(f.sky);
    skyProg.set("uSkyMode", fm >= 0 ? fm : skyMode);
    if (!underwater) draw(pass, skyProg, { ...st, depthWrite: false, depthCompare: "always" }, { vbufs: [skyBuf], count: 3 });
    prof.end();

    prof.begin("world");
    if (mapB && mapProg) {
      common(mapProg, f.eye, f.time);
      mapProg.set("uVP", vp);
      if (draw(pass, mapProg, st, { vbufs: [mapB.pos, mapB.nrm, mapB.face, mapB.kind, mapB.org], ibuf: mapB.idx, count: drawCount, res })) drawBelts(pass, st, f.moverTime ?? f.time, res);
    }
    prof.end();
    prof.begin("marks");
    drawMarks(pass, f.marks, st, f.eye, f.time);
    prof.end();
    prof.begin("solids");
    common(cur.solid, f.eye, f.time);
    cur.solid.set("uVP", vp);
    drawSolids(pass, f.solids || [], st);
    prof.end();
    pass.end();
    prof.end(); // scene
    if (hasOverlay) {
      prof.begin("viewmodel");
      pass = beginPass({ colorAttachments: [colorAtt(true, true)], depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" } });
      drawSolids(pass, f.overlay, st);
      pass.end();
      prof.end();
    }
    prof.begin("post");
    const out = beginPass({ colorAttachments: [{ view: gctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
    postProg.set("uTexel", [1 / tg.w, 1 / tg.h]);
    postProg.set("uFxaa", pl.fxaa ? 1 : 0);
    postProg.set("uOutTexel", [1 / canvas.width, 1 / canvas.height]);
    postProg.set("uDown", tg.w > canvas.width ? 1 : 0);
    draw(out, postProg, { color: canvasFormat, samples: 1, depth: null }, { vbufs: [skyBuf], count: 3, res: { uSrc: tg.colorView } });
    out.end();
    prof.end();
    prof.begin("submit");
    device.queue.writeBuffer(arena.buf, 0, arena.data.buffer, 0, arena.used);
    const timed = timerResolve();
    device.queue.submit([enc.finish()]);
    enc = null;
    if (timed) timerRead(timed, root, performance.now());
    inFlight++;
    const t = performance.now(), latch = f.latch;
    device.queue.onSubmittedWorkDone().then(() => {
      inFlight--;
      const now = performance.now();
      if (latch != null) lat.latchToGpu = ema(lat.latchToGpu, now - latch);
      lat.submitToGpu = ema(lat.submitToGpu, now - t);
    });
    prof.end();
  }
  const mainState = (samples) => ({ color: COLOR, samples: samples || 1, depth: DEPTH, depthWrite: true, depthCompare: "less" });

  function project(p) {
    if (!vp) return null;
    const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
    const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
    const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
    if (w < 0.1) return null;
    return [(x / w * 0.5 + 0.5) * canvas.clientWidth, (1 - (y / w * 0.5 + 0.5)) * canvas.clientHeight, w];
  }

  // A prof section's CPU and GPU ms (smoothed), as gl.js cpuOf / gpuOf.
  const node = (name) => root?.byName?.get(name);
  const cpuOf = (name) => node(name)?.ema ?? 0, gpuOf = (name) => node(name)?.gpuEma ?? null;
  function stats() {
    const q = mapB ? opts.shadowQuality : 0;
    return {
      backend: "webgpu", shadowQuality: q, shadowSize: sh.size, shadowCpuMs: q ? cpuOf("shadow") : 0, shadowGpuMs: q ? gpuOf("shadow") : null,
      mapPrograms: Object.values(variants).reduce((n, v) => n + Object.keys(v.maps).length, 0), lightGridBuilds: mapBuilds,
      drawn, draws, aa: lastPlan.label, renderScale: lastPlan.scale, target: [tg.w, tg.h],
      gpuFrameMs: prof.gpuFrameEma, gpuTimer: gt ? { done: gt.done, pending: gt.pending, disjoint: 0, skipped: gt.skipped } : null, inFlight, maxInFlight: opts.maxInFlight, finish: opts.finish,
      latchToGpuMs: lat.latchToGpu, submitToGpuMs: lat.submitToGpu, skipped: lat.skipped,
      ...lg.stats(), ...fl.stats(),
      dynShadows: fl.shadowed(), dynShadowBudget: ds.cap, dynShadowRenders: ds.renders, dynShadowMapDraws: ds.draws, dynFlood: !!opts.dynFlood, dynShadowSize: ds.size, dynShadowCpuMs: cpuOf("dynshadow"), dynShadowGpuMs: gpuOf("dynshadow"),
      marks: { ...markStats }, beltSteps: belts.steps, mapLoadMs: { ...loadMs }, mapLoading: isLoading(),
      ...lamps.stats(cpuOf("lamps"), gpuOf("lamps")),
      uniformKB: Math.round(arena.used / 1024), gpuErrors: [...errors], shaderErrors: progs.filter((p) => p.failed).map((p) => `${p.name}: ${p.failed}`), deviceLost: lost,
    };
  }
  // Benchmarks wait for the GPU with this (WebGPU can't block: a promise).
  const sync = () => device.queue.onSubmittedWorkDone();
  const addDynamicLight = (l, now) => fl.add(l, now);
  const bakeLightShadows = () => lamps.bakeAll();
  return { setMap, setOptions, frame, project, stats, canRender, info, sync, addDynamicLight, bakeLightShadows, loading: isLoading, loadStep, pollGpu: () => gt?.pending ?? 0, backend: "webgpu", device };
}

const dimOf = (t) => (t === "float" ? 1 : +t.slice(-1));
function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
