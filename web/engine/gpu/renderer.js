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
// ctx.pathtrace (r_renderer pathtrace, docs/raytrace.md): the ray tracer (engine/gpu/raytrace.js)
// draws the scene in a compute pass instead (sky, map, movers, opaque solids, viewmodel);
// decals, casings and see-through solids are rastered over it against its depth, then the
// same post pass. No shadow maps are rendered then (the tracer casts shadow rays).
import { mapLoaded } from "./mapready.js";
import { perspective, mul, fpsView, basis, fogFor } from "../math.js";
import { fitSun, fitCascades, cascadeUniforms, clampCascades, shadowCam } from "../shadowfit.js";
import { MOM_H_WGSL, MOM_V_WGSL, MOM_WG, momRadius, momParams } from "../shadowmoments.js";
import { PCSS_MIN_WGSL, PCSS_WG, pcssSize, pcssParams } from "../shadowpcss.js";
import { MAP_VS, mapFS, SOLID_VS, solidFS, DEPTH_VS, DEPTH_INST_VS, DEPTH_FS, SKY_VS, skyFS, POST_FS, DEPTH_FILL_VS, DEPTH_COPY_FS } from "../shaders.js";
import { DECAL_VS, decalFS, BIT_VS, bitFS, BIT_DEPTH_VS, kindUniforms, prism, sunPull, pointPull } from "../instanced.js";
import { aaPlan, scaledSize } from "../aa.js";
import { contactBlobs, sphereInFrustum, insideBox } from "../lights.js";
import { shadowScene, solidVis } from "./rtoverlay.js";
import { createLightGridState, createDynLightState, createLampShadows, dynCasters, shadowViews, listRows } from "../lightstate.js";
import { MAX_DYN_LIGHTS, MASK, LIST_W } from "../../gen/glsl/lights.js";
import { chunkMesh, chunkRanges } from "../meshchunks.js";
import { prof } from "../prof.js";
import { drawnMoverParts, replacedByMover, moverCasters } from "../movers.js";
import { splitCut, boxMesh, undersideHidden } from "../boxmesh.js";
import { roadHulls, roadMesh, joinMesh } from "../roadmesh.js";
import { translateProgram, writeUniform } from "./wgsl.js";
import { noWebGpuReason } from "../renderer.js";
import { inWater } from "../gl.js";
import { buildStatic, staticBoxes, buildDynamic, overlayRect, rtUniforms, rtSource, RT_UNIFORM_BYTES, RT_WG, PT_ACCELS, PT_ACCELS_DYN, ACCEL_DEBUG_MAX, heatShadowMode, walkOf, accelFor } from "./raytrace.js";
import { PT_SHADOWS, CONTACT_WGSL, CONTACT_WG, CONE_DEBUG, CONE_DBG_KINDS, MAX_SHADOW_LIGHTS, DENOISE, DN_PASSES, DN_WG, denoiseFilterWgsl, denoiseRays } from "./rtshadow.js";

const FOG_DEFAULT = 0.014;
const WATER_FOG = [0.08, 0.3, 0.34];
const COLOR = "rgba8unorm", DEPTH = "depth24plus", SHADOW = "depth32float";
// A view-projection with clip y negated (column-major: the y row, elements 1, 5, 9, 13).
const flipClipY = (m) => { const o = m.slice(); o[1] = -o[1]; o[5] = -o[5]; o[9] = -o[9]; o[13] = -o[13]; return o; };
const VM_DEPTH = 1 / 64; // the viewmodel's share of the depth range (drawn in the scene pass)
const ALIGN = 256; // minUniformBufferOffsetAlignment (the spec's maximum: always valid)
const MAX_BLOBS = 8;
const SOLID_DRAW = ["uModel", "uColor", "uEmit", "uAlpha", "uRtOvVis"];
const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

// Asks for a device first: the canvas is only claimed (getContext("webgpu"), which
// rules WebGL out on it) once there is one. Throws with the reason when there isn't.
export async function createGpuRenderer(canvas, look, ctx = {}) {
  if (!globalThis.navigator?.gpu) throw new Error(noWebGpuReason());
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
  const PT = !!ctx.pathtrace, BACKEND = PT ? "pathtrace" : "webgpu";
  // The scene's colour targets: the canvas's own format, so a plain frame resolves its MSAA
  // straight into the canvas (no copy pass); the tracer writes its target as storage: COLOR.
  const TARGET = PT ? COLOR : canvasFormat;
  const errors = []; // the first few validation errors (stats, tests)
  device.addEventListener?.("uncapturederror", (e) => {
    const m = e.error?.message || String(e.error);
    if (errors.length < 20) { errors.push(m); console.error("WebGPU:", m); }
  });
  let lost = null;
  let destroyed = false, gone = false; // destroy(): the device ends on purpose, not a loss; gone: it has ended
  // A loss that isn't our own destroy() (a driver reset, the GPU process crashing, a phone
  // reclaiming a backgrounded tab's GPU) tells the owner, which makes a new renderer
  // (ctx.onLost(device, reason): game/main.js, docs/webgpu.md "A lost device").
  device.lost?.then((i) => {
    gone = true;
    if (destroyed) return;
    lost = i.message || i.reason || "lost";
    console.error("WebGPU device lost:", lost);
    ctx.onLost?.(device, lost);
  });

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
  // A render (or compute) pass, timed when there is room.
  function timed(desc) {
    if (gt?.on && gt.n + 2 <= QMAX) {
      desc.timestampWrites = { querySet: gt.qs, beginningOfPassWriteIndex: gt.n, endOfPassWriteIndex: gt.n + 1 };
      gt.nodes.push(prof.cur());
      gt.n += 2;
    }
    return desc;
  }
  const beginPass = (desc) => enc.beginRenderPass(timed(desc));
  const beginCompute = (desc = {}) => enc.beginComputePass(timed(desc));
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
  // The background compiles since the last setMap (loadStep: "compiling shaders n/m").
  const compiles = { gen: 0, total: 0, done: 0 };
  const lateCompiles = []; // pipelines created synchronously while no map was loading (frame spikes)
  function compileStarted() {
    const gen = compiles.gen;
    compiles.total++;
    return () => { if (gen === compiles.gen) compiles.done++; };
  }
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
      uOff: -1, uFrame: -1, dirty: true, dOff: -1, dFrame: -1, dDirty: true, bg0: null, bg0Gen: -1, bg1: null, bg1Key: "", async,
      set(n, v) { if (writeUniform(t.U, p.U.f32, p.U.i32, n, v)) p.dirty = true; },
      setAll(o) { for (const k in o) p.set(k, o[k]); },
      dset(n, v) { if (writeUniform(t.D, p.D.f32, p.D.i32, n, v)) p.dDirty = true; },
    };
    progs.push(p);
    return p;
  }
  // st: {color (format | null), samples, depth (format | null), depthWrite, depthCompare, blend, bias: [units, slope]}
  // Per draw: the last (program, state) pair answers at once, a state's key is built once
  // (stKeys): the key string built every draw was a fifth of a draw's JS (tk_9cc620db).
  const stKeys = new WeakMap();
  function pipeline(p, st) {
    if (p.lastSt === st && p.lastPipe) return p.lastPipe;
    let key = stKeys.get(st);
    if (key === undefined) { key = `${st.color}|${st.samples}|${st.depth}|${st.depthWrite}|${st.depthCompare}|${st.blend}|${st.bias}`; stKeys.set(st, key); }
    let e = p.pipes.get(key);
    if (e) { if (e.pipe) { p.lastSt = st; p.lastPipe = e.pipe; } return e.pipe; }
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
      const t0 = performance.now(), fin = compileStarted();
      device.createRenderPipelineAsync(desc).then((pipe) => { e.pipe = pipe; p.ready = true; loadMs.compile += performance.now() - t0; })
        .catch((err) => { p.failed = String(err.message || err); console.error(`WebGPU pipeline ${p.name}:`, p.failed); }).finally(fin);
      return null;
    }
    const t0 = performance.now();
    e = { pipe: device.createRenderPipeline(desc) };
    p.pipes.set(key, e);
    if (!isLoading() && lateCompiles.length < 64) lateCompiles.push({ name: p.name, key, ms: Math.round((performance.now() - t0) * 10) / 10 }); // made mid-game: a frame waits on the driver (stats lateCompiles)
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
  // What the render pass being recorded has bound (draw sets only what changed: the pipeline,
  // group 1, the vertex and index buffers; each call is a binding crossing with validation,
  // and per draw they cost several times WebGL's uniform + drawElements: tk_9cc620db). Group 0
  // takes the draw's dynamic offsets every time, from one reused array.
  const bound = { pass: null, pipe: null, bg0: null, uOff: -1, dOff: -1, bg1: null, ib: null, vb: [] };
  const dynOffs = new Uint32Array(2);
  const NO_RES = {};
  // One draw: the program's U (copied into the arena when it changed this frame) and D.
  function draw(pass, p, st, { vbufs, ibuf, count, first = 0, instances = 1, firstInstance = 0, res = NO_RES }) {
    const pipe = pipeline(p, st);
    if (!pipe || !count || !instances) return false;
    if (p.dirty || p.uFrame !== frameNo) {
      const off = alloc(p.t.U.size);
      if (off < 0) return false;
      arena.data.set(p.U.u8, off);
      p.uOff = off; p.uFrame = frameNo; p.dirty = false;
    }
    // D (the per-draw uniforms) copied only when dset changed it since its last copy this frame:
    // a run of draws with the same model (the map's chunks) shares one copy and one group-0 bind.
    if (p.dDirty || p.dFrame !== frameNo) {
      const off = alloc(p.t.D.size);
      if (off < 0) return false;
      arena.data.set(p.D.u8, off);
      p.dOff = off; p.dFrame = frameNo; p.dDirty = false;
    }
    if (bound.pass !== pass) { bound.pass = pass; bound.pipe = bound.bg0 = bound.bg1 = bound.ib = null; bound.vb.length = 0; }
    if (bound.pipe !== pipe) { pass.setPipeline(pipe); bound.pipe = pipe; }
    const bg0 = bind0(p);
    if (bound.bg0 !== bg0 || bound.uOff !== p.uOff || bound.dOff !== p.dOff) {
      dynOffs[0] = p.uOff; dynOffs[1] = p.dOff;
      pass.setBindGroup(0, bg0, dynOffs, 0, 2);
      bound.bg0 = bg0; bound.uOff = p.uOff; bound.dOff = p.dOff;
    }
    if (p.bgl1) { const bg = bind1(p, res); if (bound.bg1 !== bg) { pass.setBindGroup(1, bg); bound.bg1 = bg; } }
    for (let i = 0; i < vbufs.length; i++) if (bound.vb[i] !== vbufs[i]) { pass.setVertexBuffer(i, vbufs[i]); bound.vb[i] = vbufs[i]; }
    if (ibuf) {
      if (bound.ib !== ibuf) { pass.setIndexBuffer(ibuf, "uint32"); bound.ib = ibuf; }
      pass.drawIndexed(count, instances, first, 0, firstInstance);
    } else pass.draw(count, instances, first, firstInstance);
    draws++;
    return true;
  }

  // A compute library (wgsl.js translateProgram's compute option) + hand-written WGSL with
  // its own group 2 (layout entries g2): the same U/D arena and group-1 textures as program().
  function computeProgram(name, src, { roots, wgsl, slots, g2, async = false }) {
    const t0 = performance.now();
    const t = translateProgram({ fs: src, name, compute: { roots, wgsl, slots } });
    const module = device.createShaderModule({ code: t.code, label: name });
    const CS = GPUShaderStage.COMPUTE;
    const p = {
      name, t, module, ready: false, failed: null, pipe: null, compileMs: 0,
      U: null, D: null, uOff: -1, uFrame: -1, dirty: true, bg0: null, bg0Gen: -1, bg1: null, bg1Key: "",
      set(n, v) { if (writeUniform(t.U, p.U.f32, p.U.i32, n, v)) p.dirty = true; },
      setAll(o) { for (const k in o) p.set(k, o[k]); },
    };
    module.getCompilationInfo?.().then((ci) => {
      const errs = ci.messages.filter((m) => m.type === "error");
      if (errs.length) {
        p.failed = errs.map((m) => `${m.lineNum}:${m.linePos} ${m.message}\n    ${t.code.split("\n")[m.lineNum - 1]?.trim()}`).join("\n");
        console.error(`WGSL ${name}:\n${p.failed}`);
      }
    });
    p.bgl0 = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: CS, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: t.U.size } },
      { binding: 1, visibility: CS, buffer: { type: "uniform", hasDynamicOffset: true, minBindingSize: t.D.size } },
    ] });
    p.bgl1 = device.createBindGroupLayout({ entries: t.bindings.map((b) => (b.kind === "texture"
      ? { binding: b.binding, visibility: CS, texture: { sampleType: b.sampleType, viewDimension: b.viewDimension } }
      : { binding: b.binding, visibility: CS, sampler: { type: b.comparison ? "comparison" : "filtering" } })) });
    p.bgl2 = device.createBindGroupLayout({ entries: g2.map((e, i) => ({ binding: i, visibility: CS, ...e })) });
    const Ub = new ArrayBuffer(t.U.size), Db = new ArrayBuffer(t.D.size);
    p.U = { f32: new Float32Array(Ub), i32: new Int32Array(Ub), u8: new Uint8Array(Ub) };
    p.D = { f32: new Float32Array(Db), i32: new Int32Array(Db), u8: new Uint8Array(Db) };
    const desc = { label: name, layout: device.createPipelineLayout({ bindGroupLayouts: [p.bgl0, p.bgl1, p.bgl2] }), compute: { module, entryPoint: "_cs" } };
    const done = (pipe) => { p.pipe = pipe; p.ready = true; p.compileMs = performance.now() - t0; loadMs.compile += p.compileMs; };
    if (async) { const fin = compileStarted(); device.createComputePipelineAsync(desc).then(done).catch((err) => { p.failed = String(err.message || err); console.error(`WebGPU pipeline ${name}:`, p.failed); }).finally(fin); }
    else done(device.createComputePipeline(desc));
    progs.push(p);
    return p;
  }
  // One dispatch of a compute program over w x h invocations (workgroups of RT_WG^2).
  function dispatch(pass, p, res, bg2, w, h) {
    if (!p.pipe) return false;
    if (p.dirty || p.uFrame !== frameNo) {
      const off = alloc(p.t.U.size);
      if (off < 0) return false;
      arena.data.set(p.U.u8, off);
      p.uOff = off; p.uFrame = frameNo; p.dirty = false;
    }
    const dOff = alloc(p.t.D.size);
    if (dOff < 0) return false;
    pass.setPipeline(p.pipe);
    pass.setBindGroup(0, bind0(p), [p.uOff, dOff]);
    pass.setBindGroup(1, bind1(p, res));
    pass.setBindGroup(2, bg2);
    pass.dispatchWorkgroups(Math.ceil(w / RT_WG), Math.ceil(h / RT_WG));
    draws++;
    return true;
  }

  const loadMs = { mesh: 0, lights: 0, shadows: 0, compile: 0, ready: 0 };
  const depthProg = program("depth", DEPTH_VS, DEPTH_FS, { draw: ["uModel"] });
  const depthInstProg = program("depth-inst", DEPTH_INST_VS, DEPTH_FS, { buffers: [{ stride: 12, attrs: { aPos: 0 } }, { stride: 64, step: "instance", attrs: { aM0: 0, aM1: 16, aM2: 32, aM3: 48 } }] });
  // The shadow casters' model matrices, a frame's worth (depthSolids): each list written once a
  // frame (a light's six faces share it), appended, never rewritten (writeBuffer lands before
  // the whole submit: a region reused mid-frame would race), uploaded at the submit.
  const inst = { cap: 1 << 20, buf: null, data: null, used: 0, overflow: false, lists: new WeakMap(), draws: 0, solo: 0 }; // draws: instanced, solo: per-solid fallbacks (stats casterDraws)
  function instAlloc() {
    inst.buf?.destroy();
    inst.buf = device.createBuffer({ size: inst.cap, usage: VB | GPUBufferUsage.COPY_DST });
    inst.data = new Float32Array(inst.cap / 4);
  }
  instAlloc();
  // The list's first instance this frame, or -1 (no room: grown next frame).
  function instMats(list) {
    const hit = inst.lists.get(list);
    if (hit && hit.frame === frameNo) return hit.at;
    const bytes = list.length * 64;
    if (inst.used + bytes > inst.cap) { inst.overflow = true; return -1; }
    const at = inst.used / 64, d = inst.data;
    for (let i = 0; i < list.length; i++) d.set(list[i].m, (at + i) * 16);
    inst.used += bytes;
    inst.lists.set(list, { frame: frameNo, at });
    return at;
  }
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
      const defs = [...(lights ? ["HAS_LIGHTS"] : []), ...(shadows ? ["HAS_LIGHT_SHADOWS"] : []), ...(PT ? ["RT_OVERLAY"] : [])]; // the tracer's overlays: its shadows (rtoverlay.js)
      variants[key] = { key, defs, maps: {}, solid: program(`solid${key}`, SOLID_VS, solidFS(pal, defs), { draw: SOLID_DRAW, async: key !== "00" && !ctx.syncLoad }), marks: null };
    }
    const v = variants[key];
    if (usedKinds && !v.maps[usedKey] && !PT) { // (the tracer shades the map itself)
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
    const want = variant(opts.lights && lg.lights().length > 0, opts.lights && lamps.has()); // lamps with shadow maps: their program from the load on
    const st = mainState(samples);
    pipeline(want.solid, st); // start their compiles
    if (want.map) pipeline(want.map, st);
    if (PT && mapB) rtProgram(opts.lights && lg.lights().length > 0); // starts its compile
    if (want.solid.ready && (PT || !want.map || want.map.ready)) {
      cur = want;
      mapProg = want.map; mapProgKey = want.key;
    } else if (mapProgKey !== want.key) mapProg = null;
  }

  const skyBuf = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]), VB);
  const cube = boxMesh([{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }], () => 0);
  const cubeB = { pos: buffer(cube.pos, VB), nrm: buffer(cube.nrm, VB), idx: buffer(cube.idx, IB), n: cube.idx.length };

  let roadTris = 0; // the map mesh's road triangles (roadmesh.js)
  let mapB = null, mapCount = 0, mapBounds = null, mapCut = null, mapCutCount = 0, drawCount = 0, chunkB = null, mapChunks = null;
  let mapFog = null, skyMode = 0, waterVols = [], underwater = false;
  const fogColor = () => (underwater ? WATER_FOG : mapFog?.color ?? fogCol);
  let vp = null, fov = 1.3, aspect = 1, frameNo = 0, draws = 0, drawn = 0, enc = null;
  let haze = 1; // the frame's fog scale (f.haze: an overview of a big map looks through the haze)
  const opts = { shadowSize: 2048, shadowQuality: 2, shadowCascades: 1, shadowFilter: 1, shadowAA: 0, maxInFlight: 0, finish: false, fog: FOG_DEFAULT, aa: "auto", renderScale: 1, lightShadows: 2, lightShadowSize: 512, lampShadows: "flagged", lampShadowCount: 16, lampShadowFilter: "tent", lights: true, lightDebug: 0, dynShadows: 2, dynShadowSize: 128, dynFlood: false, aaSharp: 0, casingShadows: false, ptShadows: "hard", ptShadowRays: 16, ptDenoiseRays: 4, ptShadowDebug: 0, ptShadowLights: 0, ptShadowRest: "hard", ptAccel: "sah", ptAccelDyn: "sah", ptAccelDebug: 0 };
  const sh = { tex: null, view: null, layerViews: [], size: 0, layers: 0, base: null, cs: [], vp: null };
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
  // The casings into a depth pass (r_casing_shadows, engine/instanced.js BIT_DEPTH_VS): one
  // instanced draw. v: the view's matrix, cull: [x, y, z, range] of a light (null: all).
  const bitDepthProg = program("bit-depth", BIT_DEPTH_VS, DEPTH_FS, { buffers: [{ stride: 12, attrs: { aPos: 0 } }, { stride: 32, step: "instance", attrs: { aA: 0, aB: 16 } }] });
  const bitDepth = { draws: 0, casings: 0, ver: null }; // ver: the casters' ring version the depth draws were given
  // pull: the sun's [x, y, z, metres] or a point light's pointPull (instanced.js).
  function depthBits(pass, m, v, st, cull = null, pull = null) {
    if (!m?.bits?.count || !m.kinds) return;
    bitDepth.ver = m.bits.version;
    bitDepthProg.set("uVP", v);
    bitDepthProg.set("uKDim", kindUniforms(m.kinds).dims);
    bitDepthProg.set("uCull", cull ?? [0, 0, 0, 0]);
    bitDepthProg.set("uPull", pull ?? [0, 0, 0, 0]);
    if (draw(pass, bitDepthProg, st, { vbufs: [prismB.pos, ringBuffer(rings.cast, m.bits)], count: prismMesh.n, instances: m.bits.count })) { bitDepth.draws++; bitDepth.casings += m.bits.count; }
  }
  // The solids into a depth pass (the sun's cascades, a lamp's tile, a dynamic light's cube
  // faces): one instanced draw of the cube over their model matrices (tk_9cc620db). One draw
  // each cost ~1 µs of JS: a pack of cars in 8 moving lights' cubes was ~23,000 draws and
  // 23 ms a frame. vp: the view (depthProg's uVP, which the per-solid fallback draws with).
  function depthSolids(pass, solids, st, vp) {
    if (!solids.length) return;
    const at = opts.instancedCasters === false ? -1 : instMats(solids); // false: one draw per solid (testapi gfxOptions: the per-draw cost measured on its own)
    if (at >= 0) {
      depthInstProg.set("uVP", vp);
      if (draw(pass, depthInstProg, st, { vbufs: [cubeB.pos, inst.buf], ibuf: cubeB.idx, count: cubeB.n, instances: solids.length, firstInstance: at })) { inst.draws++; return; }
    }
    inst.solo += solids.length;
    cubeDraw.vbufs[0] = cubeB.pos; cubeDraw.ibuf = cubeB.idx; cubeDraw.count = cubeB.n;
    for (const sd of solids) { // no room this frame (grown for the next) or the pipeline not ready yet
      depthProg.dset("uModel", sd.m);
      draw(pass, depthProg, st, cubeDraw);
    }
  }
  // Draw descriptors reused across a loop's draws (an object and an array per draw otherwise).
  const cubeDraw = { vbufs: [null], ibuf: null, count: 0 };
  const chunkDraw = { vbufs: [null], ibuf: null, count: 0, first: 0 };
  function drawChunks(pass, st, map) {
    chunkDraw.vbufs[0] = mapB.pos; chunkDraw.ibuf = chunkB;
    for (let k = 0; k < map.length; k += 2) { chunkDraw.first = map[k]; chunkDraw.count = map[k + 1]; draw(pass, depthProg, st, chunkDraw); }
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
    bake(v, x, y, size, casings, cull, texel) {
      const pass = tilePass(lsd.statView);
      tile(pass, x, y, size);
      clearTile(pass);
      depthProg.set("uVP", v);
      depthProg.dset("uModel", ID);
      draw(pass, depthProg, LAMP_ST, { vbufs: [mapB.pos], ibuf: mapB.idx, count: mapCount });
      if (casings) depthBits(pass, casings, v, LAMP_ST, cull, pointPull(texel));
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
      depthSolids(pass, solids, LAMP_ST, v);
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
  function dynShadowPass(solids, casings) {
    ds.frameDraws = 0;
    if (!fl.lit()) return;
    const n = !mapB || !opts.lights ? 0 : opts.dynFlood ? Math.max(0, Math.min(4, opts.dynShadows | 0)) : MAX_DYN_LIGHTS;
    ensureDynShadows(n, opts.dynShadowSize | 0 || 128);
    const onScreen = (l) => !vp || sphereInFrustum(vp, l.pos, l.range * 0.5);
    const jobs = fl.plan(n, onScreen);
    if (!jobs.length) return;
    const S = ds.size, st = { ...DEPTH_ST, bias: [4, 2] }, d0 = draws;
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
        if (map) drawChunks(pass, st, map);
        else draw(pass, depthProg, st, { vbufs: [mapB.pos], ibuf: mapB.idx, count: mapCount });
        ds.draws += map ? map.length / 2 : 1;
        depthSolids(pass, casters, st, v.vp);
        if (casings) depthBits(pass, casings, v.vp, st, [l.pos[0], l.pos[1], l.pos[2], l.range], pointPull(v.texel));
      });
      ds.renders++;
    }
    endTiles();
    ds.frameDraws = draws - d0; ds.drawsTotal = (ds.drawsTotal ?? 0) + ds.frameDraws;
    device.queue.writeTexture({ texture: ds.mat.tex }, ds.mats, { bytesPerRow: 80 }, [5, ds.cap * 6, 1]);
  }

  function setOptions(o) { Object.assign(opts, o); lamps.select({ mode: opts.lampShadows, n: opts.lampShadowCount, filter: opts.lampShadowFilter === "tent" }); }
  function canRender() {
    if (!opts.maxInFlight) return true;
    const ok = inFlight < opts.maxInFlight;
    if (!ok) lat.skipped++;
    return ok;
  }
  const ainfo = adapter.info || {};
  const infoCache = {
    backend: BACKEND, desynchronized: false, powerPreference: ctx.powerPreference || "default",
    gpu: `WebGPU ${[ainfo.vendor, ainfo.architecture, ainfo.device, ainfo.description].filter(Boolean).join(" ")}`.trim(),
    timerQuery: !!gt, antialias: false, msaaSamples: PT ? [] : [4],
  };
  const info = () => infoCache;
  // WebGPU has 1 or 4 samples; no canvas MSAA (auto: our own, 4x). The tracer: one ray per pixel (FXAA only).
  const plan = () => aaPlan(opts.aa, { builtin: false, samples: PT ? [] : [4] }, opts.renderScale);

  // ---- targets ----
  const tg = { w: 0, h: 0, samples: -1, color: null, colorView: null, ms: null, msView: null, depth: null, depthView: null };
  function ensureTarget(w, h, samples) {
    if (tg.w === w && tg.h === h && tg.samples === samples) return;
    for (const t of [tg.color, tg.ms, tg.depth]) t?.destroy();
    tg.color = device.createTexture({ size: [w, h], format: TARGET, usage: RA | TB | (PT ? GPUTextureUsage.STORAGE_BINDING : 0) });
    tg.colorView = tg.color.createView();
    tg.ms = samples ? device.createTexture({ size: [w, h], format: TARGET, usage: RA, sampleCount: samples }) : null;
    tg.msView = tg.ms?.createView() ?? null;
    tg.depth = device.createTexture({ size: [w, h], format: DEPTH, usage: RA, sampleCount: samples || 1 });
    tg.depthView = tg.depth.createView();
    Object.assign(tg, { w, h, samples });
  }
  // The sun's depth maps: a layer per cascade (engine/shadowfit.js, as gl.js), each shadowSize².
  function ensureShadowMap() {
    const size = opts.shadowSize, layers = clampCascades(opts.shadowCascades);
    if (sh.size === size && sh.layers === layers) return;
    sh.tex?.destroy();
    sh.tex = device.createTexture({ size: [size, size, layers], format: SHADOW, usage: RA | TB });
    sh.view = sh.tex.createView({ dimension: "2d-array" });
    sh.layerViews = Array.from({ length: layers }, (_, i) => sh.tex.createView({ dimension: "2d", baseArrayLayer: i, arrayLayerCount: 1 }));
    sh.size = size;
    sh.layers = layers;
    sh.base = null;
  }
  // cam: {eye, fwd, fov, aspect}: the view the cascades fit (the base alone without one).
  // casings: the marks with r_casing_shadows on (null: off), one instanced draw a cascade.
  function shadowPass(solids, cam, casings) {
    ensureShadowMap();
    if (!sh.base) sh.base = fitSun(mapBounds, sun, sh.size); // one fixed frustum around the map: stable
    sh.cs = fitCascades(sh.base, cam, sh.layers);
    sh.vp = sh.base.vp;
    const st = { ...DEPTH_ST, bias: [2, 1.5] };
    const casters = solids.filter((s) => !(s.emit >= 1 || s.alpha < 1));
    sh.cs.forEach((c, i) => {
      const pass = beginPass({ colorAttachments: [], depthStencilAttachment: { view: sh.layerViews[i], depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
      depthProg.set("uVP", c.vp);
      depthProg.dset("uModel", ID);
      draw(pass, depthProg, st, { vbufs: [mapB.pos], ibuf: mapB.idx, count: drawCount });
      depthSolids(pass, casters, st, c.vp);
      if (casings) depthBits(pass, casings, c.vp, st, null, [sun[0], sun[1], sun[2], sunPull(c.texel, sh.cs[sh.cs.length - 1].texel, opts.shadowQuality, opts.shadowFilter | 0)]);
      pass.end();
    });
  }

  // ---- the sun's moments (r_shadow_aa moments: engine/shadowmoments.js): compute passes ----
  const mom = { tex: null, view: null, layerViews: [], tmp: null, tmpView: null, size: 0, layers: 0, h: null, v: null, ubufs: [], bgs: [], key: "", on: false };
  function ensureMoments() {
    if (mom.size !== sh.size || mom.layers !== sh.layers) {
      mom.tex?.destroy(); mom.tmp?.destroy();
      const SB = GPUTextureUsage.STORAGE_BINDING;
      mom.tex = device.createTexture({ size: [sh.size, sh.size, sh.layers], format: "rgba16float", usage: SB | TB, label: "sun moments" });
      mom.view = mom.tex.createView({ dimension: "2d-array" });
      mom.tmp = device.createTexture({ size: [sh.size, sh.size], format: "rgba16float", usage: SB | TB, label: "sun moments scratch" });
      mom.tmpView = mom.tmp.createView();
      mom.size = sh.size; mom.layers = sh.layers; mom.key = "";
    }
    if (!mom.h) {
      const pipe = (code, label) => device.createComputePipeline({ label, layout: "auto", compute: { module: device.createShaderModule({ code, label }), entryPoint: "main" } });
      mom.h = pipe(MOM_H_WGSL, "sun-moments-h");
      mom.v = pipe(MOM_V_WGSL, "sun-moments-v");
    }
    while (mom.ubufs.length < sh.layers * 2) mom.ubufs.push(device.createBuffer({ size: momParams(0, 1, 1).byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    const key = `${idOf(sh.view)},${idOf(mom.view)}`;
    if (mom.key !== key) {
      mom.bgs = [];
      for (let i = 0; i < sh.layers; i++) {
        const bg = (pipe, a, b, u) => device.createBindGroup({ layout: pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: a }, { binding: 1, resource: b }, { binding: 2, resource: { buffer: u } }] });
        mom.bgs.push([bg(mom.h, sh.view, mom.tmpView, mom.ubufs[i * 2]), bg(mom.v, mom.tmpView, mom.view, mom.ubufs[i * 2 + 1])]);
      }
      mom.key = key;
    }
  }
  // After shadowPass: each cascade's moments, blurred (two dispatches a cascade).
  function momentsPass() {
    ensureMoments();
    const texel = sh.cs.map((c) => c.texel), n = Math.ceil(mom.size / MOM_WG);
    sh.cs.forEach((c, i) => {
      const r = momRadius(texel, i);
      device.queue.writeBuffer(mom.ubufs[i * 2], 0, momParams(i, r, mom.size));
      device.queue.writeBuffer(mom.ubufs[i * 2 + 1], 0, momParams(i, r, mom.size));
    });
    const cp = beginCompute({ label: "sun moments" });
    sh.cs.forEach((c, i) => {
      cp.setPipeline(mom.h); cp.setBindGroup(0, mom.bgs[i][0]); cp.dispatchWorkgroups(n, n);
      cp.setPipeline(mom.v); cp.setBindGroup(0, mom.bgs[i][1]); cp.dispatchWorkgroups(n, n);
      draws += 2;
    });
    cp.end();
    mom.on = true;
  }

  // ---- the sun's depth copy (r_shadow_aa pcss: engine/shadowpcss.js), half size: compute ----
  const pc = { tex: null, view: null, size: 0, layers: 0, pipe: null, ubufs: [], bgs: [], key: "", on: false };
  function pcssPass() {
    const size = pcssSize(sh.size);
    if (pc.size !== size || pc.layers !== sh.layers) {
      pc.tex?.destroy();
      pc.tex = device.createTexture({ size: [size, size, sh.layers], format: "rgba16float", usage: GPUTextureUsage.STORAGE_BINDING | TB, label: "sun depth copy" });
      pc.view = pc.tex.createView({ dimension: "2d-array" });
      pc.size = size; pc.layers = sh.layers; pc.key = "";
    }
    pc.pipe ||= device.createComputePipeline({ label: "sun-depth-copy", layout: "auto", compute: { module: device.createShaderModule({ code: PCSS_MIN_WGSL, label: "sun-depth-copy" }), entryPoint: "main" } });
    while (pc.ubufs.length < sh.layers) pc.ubufs.push(device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }));
    const key = `${idOf(sh.view)},${idOf(pc.view)}`;
    if (pc.key !== key) {
      pc.bgs = pc.ubufs.slice(0, sh.layers).map((u) => device.createBindGroup({ layout: pc.pipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: sh.view }, { binding: 1, resource: pc.view }, { binding: 2, resource: { buffer: u } }] }));
      pc.key = key;
    }
    sh.cs.forEach((c, i) => device.queue.writeBuffer(pc.ubufs[i], 0, pcssParams(i, size)));
    const cp = beginCompute({ label: "sun depth copy" }), n = Math.ceil(size / PCSS_WG);
    sh.cs.forEach((c, i) => { cp.setPipeline(pc.pipe); cp.setBindGroup(0, pc.bgs[i]); cp.dispatchWorkgroups(n, n); draws++; });
    cp.end();
    pc.on = true;
  }

  // ---- the map ----
  const belts = { movers: [], hidden: undefined, steps: 0, bufs: null, caps: null, idx: null, idxCap: 0 };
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
    const m = boxMesh(steps, (b) => kindIndex[b.kind] ?? -1, belts.hidden);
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
    if (!preview) Object.assign(compiles, { gen: compiles.gen + 1, total: 0, done: 0 });
    const movers = preview ? [] : map.movers || [];
    belts.hidden = undersideHidden(map.boxes); // the undersides that rest on other boxes (not built)
    waterVols = preview ? [] : map.water || [];
    const surfaces = waterVols.map((w) => ({ min: [w.min[0], w.max[1] - 0.02, w.min[2]], max: [...w.max], kind: "water" }));
    let solids = movers.length ? map.boxes.filter((b) => !replacedByMover(b, movers)) : map.boxes;
    mapCut = map.cut ?? null;
    const { below, lid } = splitCut(solids, mapCut);
    solids = below;
    const kindOf = (b) => { if (b.kind in kindIndex) return kindIndex[b.kind]; unknown.add(b.kind); return -1; };
    // The roads' hulls (engine/roadmesh.js) with the boxes, before a cut's lid (the cut hides only the lid).
    const hulls = roadHulls(map); // previews too: a stunt track is its roads
    const rm = roadMesh(hulls, (h) => kindOf({ kind: h.mat }));
    roadTris = rm.idx.length / 3;
    const under = joinMesh(boxMesh([...solids, ...surfaces], kindOf, belts.hidden), rm);
    mapCutCount = lid.length ? under.idx.length : 0;
    const m = lid.length ? joinMesh(under, boxMesh(lid, kindOf, belts.hidden)) : under;
    belts.movers = movers;
    if (PT && !preview) rtSetMap(map);
    if (unknown.size) console.warn(`map uses unknown materials: ${[...unknown].join(", ")}`);
    usedKinds = preview ? new Set(Object.values(kindIndex)) : new Set([...map.boxes, ...surfaces, ...hulls.map((h) => ({ kind: h.mat })), ...movers.map((mv) => ({ kind: mv.mat }))].map((b) => kindIndex[b.kind]).filter((i) => i != null));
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
    sh.vp = sh.base = null;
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
    if (PT) rtMarkLamps(); else lamps.setup(lg.lights());
    if (!preview) Object.assign(loadMs, { mesh: loadMs.mesh || t1 - t0, lights: t2 - t1, shadows: performance.now() - t2 });
    // The shadow casters' depth pipelines (the sun's bias; lamps' and dynamic lights'), made
    // while the map loads: the first boost pad or muzzle flash must not wait on the driver.
    if (!preview) for (const st of [{ ...DEPTH_ST, bias: [2, 1.5] }, LAMP_ST]) { pipeline(depthProg, st); pipeline(depthInstProg, st); }
  }
  // The map's pipeline compiled (async): the map is drawn from now on.
  function isLoading() {
    if (loading && (PT ? !!rt.prog : mapLoaded(mapProg, mapProgKey, usedKey))) { loading = false; loadMs.ready = performance.now() - loadStart; }
    return loading || !!gridStep;
  }
  const GRID_STEPS = { grid: [0, 0.15], sky: [0.15, 0.2], lights: [0.35, 0.55], zones: [0.9, 0.1] };
  function loadStep() {
    if (gridStep) { const [a, w] = GRID_STEPS[gridStep.step] || [0, 0]; return { step: "lights", frac: Math.min(1, a + w * gridStep.frac) }; }
    if (!isLoading() || ctx.syncLoad) return null;
    const total = Math.max(compiles.total, 1), done = Math.min(compiles.done, compiles.total);
    return { step: "shaders", frac: done / total, done, total: compiles.total };
  }

  // ---- the ray tracer (PT: engine/gpu/raytrace.js) ----
  const STO = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
  const rt = PT ? {
    boxes: [], movers: [], statN: 0, statDepth: 0, sNodes: null, sPrims: null, dNodes: null, dPrims: null, scratch: {},
    uni: device.createBuffer({ size: RT_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST }), ubuf: new ArrayBuffer(RT_UNIFORM_BYTES),
    stats: device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST }),
    read: device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }), reading: false,
    progs: {}, prog: null, depth: null, depthView: null, dw: 0, dh: 0, bg2: null, bg2Key: "",
    aux: null, filter: null, filterBg: null, filterKey: "", // contact: the trace's own colour + aux targets, the filter pass
    dn: null, dnFilters: null, dnBgs: [], dnKey: "", // denoise: its targets (colour, aux0, aux1, two work), the filter passes
    derivPixels: 0, fallbackPixels: 0, dyn: 0, ov: 0, casings: 0, lampsTraced: 0, buildMs: 0, dynMs: 0,
    map: null, accel: null, statNodes: 0, statBytes: 0, dynNodes: 0, dynBytes: 0, // r_pt_accel: the static structure built, its size
    heatNodes: 0, heatPrims: 0, heatPixels: 0, heatPending: 0, heatShown: 0, // r_pt_accel_debug: the heatmap frame's sums (rtStats[2], [3]) and pixels
  } : null;
  const G2 = [
    { buffer: { type: "uniform" } },
    { buffer: { type: "read-only-storage" } }, { buffer: { type: "read-only-storage" } },
    { buffer: { type: "read-only-storage" } }, { buffer: { type: "read-only-storage" } },
    { storageTexture: { access: "write-only", format: COLOR } }, { storageTexture: { access: "write-only", format: "rg32float" } },
    { buffer: { type: "storage" } },
  ];
  // contact (r_pt_shadows): the sun's term + visibility, normal + distance + penumbra width
  const G2_CONTACT = [...G2, { storageTexture: { access: "write-only", format: "rgba16float" } }, { storageTexture: { access: "write-only", format: "rgba16float" } }];
  // denoise: the shadow terms + visibilities, normal + distance + penumbra widths (packed)
  const G2_DENOISE = [...G2, { storageTexture: { access: "write-only", format: "rgba32uint" } }, { storageTexture: { access: "write-only", format: "rgba32uint" } }];
  const ZERO16 = new Uint32Array(4);
  // r_pt_shadow_debug: cone's own pipeline, tinted by the branch that set each shadow
  // the rays per light of the variant drawing: rays' r_pt_shadow_rays, denoise's r_pt_denoise_rays
  const shadowRays = (mode) => (mode === DENOISE ? denoiseRays(opts.ptDenoiseRays) : Math.max(1, Math.min(64, opts.ptShadowRays | 0)));
  const shadowLights = () => Math.max(0, Math.min(MAX_SHADOW_LIGHTS, opts.ptShadowLights | 0)); // r_pt_shadow_lights (0: all)
  const shadowMode = () => (!PT_SHADOWS.includes(opts.ptShadows) ? "hard" : opts.ptShadows === "cone" && opts.ptShadowDebug ? CONE_DEBUG : opts.ptShadows);
  // The tracer's program for the map's materials, lit by the light grid or not, and the
  // shadow variant (r_pt_shadows: engine/gpu/rtshadow.js).
  // r_pt_accel_debug: the traversal heatmap's mode (raytrace.js heatOut; 0 off): its own pipelines
  const heatMode = () => Math.max(0, Math.min(ACCEL_DEBUG_MAX, opts.ptAccelDebug | 0));
  // r_pt_accel (a grid with the cone shadow: the SAH BVH, accelFor), r_pt_accel_dyn
  const accelOf = () => accelFor(PT_ACCELS.includes(opts.ptAccel) ? opts.ptAccel : "sah", shadowMode());
  const accelDynOf = () => (accelFor(PT_ACCELS_DYN.includes(opts.ptAccelDyn) ? opts.ptAccelDyn : "sah", shadowMode()) === "grid" ? "grid" : "sah");
  function rtProgram(lit) {
    const heat = heatMode(), mode = heat ? heatShadowMode(shadowMode()) : shadowMode(), budget = shadowLights() > 0; // the budget: its own pipelines (RT_BUDGET)
    const walk = { stat: walkOf(accelOf()), dyn: walkOf(accelDynOf()) };
    const wk = `${walk.stat === "grid" ? "+grid" : ""}${walk.dyn === "grid" ? "+dgrid" : ""}${rt.tris ? "+tris" : ""}`; // tris: the map's roads (raytrace.js rtWgsl)
    const key = `${+lit}|${mode}|${+budget}|${usedKey}${heat ? `|heat${heat}` : ""}${wk}`;
    if (!rt.progs[key]) {
      const t0 = performance.now();
      const src = rtSource(look, usedKinds, lit, mode, budget, heat, walk, !!rt.tris);
      rt.progs[key] = computeProgram(`pathtrace${+lit}-${mode}${budget ? "+budget" : ""}${heat ? `+heat${heat}` : ""}${wk}[${usedKinds?.size ?? "all"} materials]`, src.src, { roots: src.roots, wgsl: src.wgsl, slots: src.slots, g2: mode === "contact" ? G2_CONTACT : mode === DENOISE ? G2_DENOISE : G2, async: !ctx.syncLoad });
      rt.progs[key].mode = mode;
      rt.progs[key].budget = budget;
      rt.progs[key].heat = heat;
      rt.progs[key].walk = walk;
      rt.progs[key].derivKinds = src.kinds.size;
      loadMs.compile += performance.now() - t0;
    }
    const p = rt.progs[key];
    if (p.ready) rt.prog = p;
    return p;
  }
  // A storage buffer holding data, grown (doubled) when it no longer fits.
  function storageFor(old, data) {
    const bytes = Math.max(16, data.byteLength);
    if (old && old.size >= bytes) { device.queue.writeBuffer(old, 0, data); return old; }
    old?.destroy();
    const b = device.createBuffer({ size: Math.ceil(bytes * 1.5 / 16) * 16, usage: STO });
    device.queue.writeBuffer(b, 0, data);
    return b;
  }
  // The map's static structure, built by r_pt_accel (again when it changes: rtScene).
  function rtSetMap(map, accel = accelOf()) {
    const t0 = performance.now();
    const st = buildStatic(map, kindIndex, accel);
    rt.buildMs = performance.now() - t0;
    rt.sNodes?.destroy(); rt.sPrims?.destroy(); rt.sNodes = rt.sPrims = null;
    rt.sNodes = storageFor(null, st.nodes);
    rt.sPrims = storageFor(null, st.prims);
    rt.statN = st.count; rt.statDepth = st.depth; rt.tris = st.tris > 0;
    rt.map = map; rt.accel = st.method; rt.statNodes = st.nodeCount; rt.statBytes = st.bytes;
    rt.boxes = map.boxes; rt.movers = map.movers || [];
    const t1 = performance.now();
    rt.cpu = shadowScene(staticBoxes(map, kindIndex)); // the see-through solids' rays (rtoverlay.js): 0.2-22 ms, here rather than a hitch when the first one shows
    rt.cpuBuildMs = performance.now() - t1;
    rt.prog = null; rt.bg2 = null;
  }
  // The lamps the tracer shadows: every one whose light isn't inside a box (a fixture it
  // sits in would shadow it whole); their row's texel 3 .y >= 0 says so (gen/glsl/lights.js).
  function rtMarkLamps() {
    rt.lampsTraced = 0; rt.lampTraced = [];
    lg.lights().forEach((l, i) => { if (!insideBox(rt.boxes, l.pos)) { lg.setShadow(i, 0, -1, 0); rt.lampsTraced++; rt.lampTraced[i] = true; } });
  }
  function rtTargets(w, h, contact, denoise) {
    if (!(rt.dw === w && rt.dh === h && rt.depth)) {
      rt.depth?.destroy();
      rt.depth = device.createTexture({ size: [w, h], format: "rg32float", usage: GPUTextureUsage.STORAGE_BINDING | TB });
      rt.depthView = rt.depth.createView();
      rt.dw = w; rt.dh = h;
      rt.bg2 = null;
      if (rt.aux) { for (const t of rt.aux.tex) t.destroy(); rt.aux = null; }
      if (rt.dn) { for (const t of rt.dn.tex) t.destroy(); rt.dn = null; }
    }
    if (denoise && !rt.dn) {
      const tex = [COLOR, "rgba32uint", "rgba32uint", "rgba16float", "rgba16float"].map((format) => device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.STORAGE_BINDING | TB }));
      rt.dn = { tex, views: tex.map((t) => t.createView()) };
    }
    if (contact && !rt.aux) {
      const tex = [COLOR, "rgba16float", "rgba16float"].map((format) => device.createTexture({ size: [w, h], format, usage: GPUTextureUsage.STORAGE_BINDING | TB }));
      rt.aux = { tex, views: tex.map((t) => t.createView()) };
    }
  }
  function rtGroup(p) {
    const contact = p.mode === "contact", dn = p.mode === DENOISE;
    const aux = contact ? rt.aux.views : dn ? rt.dn.views.slice(0, 3) : null;
    const res = [rt.uni, rt.sNodes, rt.sPrims, rt.dNodes, rt.dPrims, aux ? aux[0] : tg.colorView, rt.depthView, rt.stats, ...(aux ? aux.slice(1) : [])];
    const key = [p.bgl2, ...res].map(idOf).join(",");
    if (rt.bg2 && rt.bg2Key === key) return rt.bg2;
    rt.bg2 = device.createBindGroup({ layout: p.bgl2, entries: res.map((r, i) => ({ binding: i, resource: r instanceof GPUBuffer ? { buffer: r } : r })) });
    rt.bg2Key = key;
    return rt.bg2;
  }
  // contact: the filter pass (rtshadow.js CONTACT_WGSL) from the trace's targets into tg.color.
  function rtFilter(cp, w, h) {
    if (!rt.filter) {
      const module = device.createShaderModule({ code: CONTACT_WGSL, label: "pt-contact-filter" });
      rt.filter = device.createComputePipeline({ label: "pt-contact-filter", layout: "auto", compute: { module, entryPoint: "main" } });
    }
    const res = [...rt.aux.views, tg.colorView];
    const key = res.map(idOf).join(",");
    if (!rt.filterBg || rt.filterKey !== key) {
      rt.filterBg = device.createBindGroup({ layout: rt.filter.getBindGroupLayout(0), entries: res.map((r, i) => ({ binding: i, resource: r })) });
      rt.filterKey = key;
    }
    cp.setPipeline(rt.filter);
    cp.setBindGroup(0, rt.filterBg);
    cp.dispatchWorkgroups(Math.ceil(w / CONTACT_WG), Math.ceil(h / CONTACT_WG));
    draws++;
  }
  // denoise: the filter's passes (rtshadow.js denoiseFilterWgsl) from the trace's targets
  // (colour, aux0, aux1) through the work targets into tg.color.
  function rtDenoise(cp, w, h) {
    if (!rt.dnFilters) {
      rt.dnFilters = Array.from({ length: DN_PASSES }, (_, i) => {
        const module = device.createShaderModule({ code: denoiseFilterWgsl(i), label: `pt-denoise-${i}` });
        return device.createComputePipeline({ label: `pt-denoise-${i}`, layout: "auto", compute: { module, entryPoint: "main" } });
      });
    }
    const [col, aux0, aux1, wa, wb] = rt.dn.views;
    const passes = rt.dnFilters.map((_, i) => {
      const last = i === DN_PASSES - 1, src = i % 2 ? wa : wb, dst = i % 2 ? wb : wa;
      return [aux0, aux1, ...(i ? [src] : []), ...(last ? [col, tg.colorView] : [dst])];
    });
    const key = passes.flat().map(idOf).join(",");
    if (rt.dnKey !== key) {
      rt.dnBgs = passes.map((res, i) => device.createBindGroup({ layout: rt.dnFilters[i].getBindGroupLayout(0), entries: res.map((r, j) => ({ binding: j, resource: r })) }));
      rt.dnKey = key;
    }
    for (let i = 0; i < DN_PASSES; i++) {
      cp.setPipeline(rt.dnFilters[i]);
      cp.setBindGroup(0, rt.dnBgs[i]);
      cp.dispatchWorkgroups(Math.ceil(w / DN_WG), Math.ceil(h / DN_WG));
      draws++;
    }
  }
  const PT_DEPTH_ST = { color: null, samples: 1, depth: DEPTH, depthWrite: true, depthCompare: "always", fragDepth: true };
  // The traced scene into tg.color (+ its depth into tg.depth), then the raster's marks and see-through solids over it.
  function rtScene(f, pl, w, h, fc) {
    prof.begin("trace");
    const p = mapB ? rtProgram(opts.lights && lg.lights().length > 0) : null;
    const P = p?.ready ? p : rt.prog;
    // The structures as the pipeline drawing walks them: while a pipeline for another walk
    // compiles, the last one draws over a structure of its own kind (a grid walked as a BVH
    // would read garbage).
    const fits = (want, walk) => (walkOf(want) === walk ? want : walk === "grid" ? "grid" : "sah");
    const sWant = P?.walk ? fits(accelOf(), P.walk.stat) : accelOf(), dWant = P?.walk ? fits(accelDynOf(), P.walk.dyn) : accelDynOf();
    if (rt.map && rt.accel !== sWant) { const keep = rt.prog; rtSetMap(rt.map, sWant); rt.prog = keep; } // r_pt_accel changed
    rtTargets(w, h, P?.mode === "contact", P?.mode === DENOISE);
    const t0 = performance.now();
    const dyn = buildDynamic(f, rt.movers, kindIndex, rt.scratch, opts.casingShadows ? f.shadowMarks || f.marks : null, dWant);
    rt.dNodes = storageFor(rt.dNodes, dyn.nodes.length ? dyn.nodes : new Float32Array(8));
    rt.dPrims = storageFor(rt.dPrims, dyn.prims.subarray(0, Math.max(4, dyn.floats)));
    rt.dynMs = performance.now() - t0;
    rt.dynAccel = dyn.method; rt.dynNodes = dyn.nodeCount; rt.dynBytes = dyn.nodes.byteLength + dyn.floats * 4;
    const rect = dyn.ovN ? overlayRect(f.overlay, vp, w, h) : null;
    rt.dyn = dyn.n; rt.ov = rect ? dyn.ovN : 0; rt.casings = dyn.casings;
    const b = basis(f.yaw, f.pitch, f.frame), ty = Math.tan(fov / 2), tx = ty * aspect;
    rtUniforms(rt.ubuf, {
      cam: { eye: f.eye, fwd: b.fwd, right: b.right.map((v) => v * tx), up: b.up.map((v) => v * ty) }, W: w, H: h, spread: (2 * ty) / h, aa: opts.ptAa ?? 1, vp,
      cut: !!(mapCutCount && f.eye[1] > mapCut), ovN: rt.ov, ovBase: dyn.ovBase, underwater, ovRect: rect, fog: fc, nDyn: dyn.n,
      shadowRays: shadowRays(P?.mode), dbgKinds: CONE_DBG_KINDS[opts.ptShadowDebug | 0] ?? 0,
      shadowLights: shadowLights(), shadowRest: opts.ptShadowRest === "off" ? 0 : 1,
    });
    device.queue.writeBuffer(rt.uni, 0, rt.ubuf);
    device.queue.writeBuffer(rt.stats, 0, ZERO16);
    let traced = false;
    if (P && rt.sNodes) {
      common(P, f.eye, f.time);
      const fm = f.sky == null ? -1 : (look.skies ?? [""]).indexOf(f.sky);
      P.set("uSkyMode", fm >= 0 ? fm : skyMode);
      const cp = beginCompute();
      traced = dispatch(cp, P, res, rtGroup(P), w, h);
      rt.heatPending = traced ? P.heat : 0; rt.heatPx = w * h; rt.heatVpPending = traced ? [...vp] : null;
      if (traced && P.mode === "contact") rtFilter(cp, w, h);
      if (traced && P.mode === DENOISE) rtDenoise(cp, w, h);
      cp.end();
    }
    prof.end();
    prof.begin("marks"); // decals, casings, see-through solids: rastered against the traced depth
    const st = mainState(0);
    const clear = [fc[0], fc[1], fc[2], 1];
    if (traced) {
      const dp = beginPass({ colorAttachments: [], depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
      copyProg.dset("uCopyOff", [0, 0]);
      draw(dp, copyProg, PT_DEPTH_ST, { vbufs: [skyBuf], count: 3, res: { uDepthSrc: rt.depthView } });
      dp.end();
    }
    const pass = beginPass({ colorAttachments: [{ view: tg.colorView, loadOp: traced ? "load" : "clear", storeOp: "store", clearValue: clear }],
      depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: traced ? "load" : "clear", depthStoreOp: "discard" } });
    if (traced) {
      res = { ...res, uRtVis: rt.depthView }; // the trace's visibility beside its depth (rtoverlay.js)
      drawMarks(pass, f.marks, st, f.eye, f.time);
      const seeThrough = (f.solids || []).filter((s) => s.alpha < 1);
      const t1 = performance.now();
      const vis = seeThrough.map((s) => rtSolidVis(s, f.eye));
      rt.ovSolids = seeThrough.length; rt.ovSolidMs = performance.now() - t1;
      common(cur.solid, f.eye, f.time);
      cur.solid.set("uVP", vp);
      cur.solid.set("uRtOv", opts.ptOverlayShadows === false ? 0 : 2);
      drawSolids(pass, seeThrough, st, vis);
    }
    pass.end();
    prof.end();
  }
  // A see-through solid's [sun, local] visibility: hard rays from its centre (rtoverlay.js).
  function rtSolidVis(s, eye) {
    if (opts.ptOverlayShadows === false || !rt.cpu) return null;
    const m = s.m, p = [m[12], m[13], m[14]];
    return solidVis(rt.cpu, p, sun, lg.lights(), (i) => !!rt.lampTraced?.[i], !!(mapCutCount && eye[1] > mapCut));
  }
  function rtStatsCopy() {
    if (rt.reading) return false;
    enc.copyBufferToBuffer(rt.stats, 0, rt.read, 0, 16);
    rt.reading = true;
    return true;
  }
  function rtStatsRead() {
    const heat = rt.heatPending, px = rt.heatPx, accel = rt.accel, hvp = rt.heatVpPending;
    rt.read.mapAsync(GPUMapMode.READ).then(() => {
      const v = new Uint32Array(rt.read.getMappedRange(0, 16));
      rt.fallbackPixels = v[0]; rt.derivPixels = v[1];
      if (heat) { rt.heatNodes = v[2]; rt.heatPrims = v[3]; rt.heatPixels = px; rt.heatShown = heat; rt.heatAccel = accel; rt.heatVp = hvp; }
      rt.read.unmap();
    }).catch(() => {}).finally(() => { rt.reading = false; });
  }
  const perPx = (v) => (rt.heatPixels ? +(v / rt.heatPixels).toFixed(2) : null);
  const rtStatsOf = () => ({
    rt: {
      program: rt.prog?.name ?? null, compileMs: rt.prog?.compileMs ?? null, derivMaterials: rt.prog?.derivKinds ?? 0, aa: opts.ptAa ?? 1,
      staticPrims: rt.statN, bvhDepth: rt.statDepth, bvhBuildMs: rt.buildMs, dynamicPrims: rt.dyn, overlayPrims: rt.ov, casingPrims: rt.casings, dynamicBuildMs: rt.dynMs,
      overlaySolids: rt.ovSolids ?? 0, overlaySolidMs: rt.ovSolidMs ?? 0, overlaySceneMs: rt.cpuBuildMs ?? 0, // the see-through solids' shadow rays (rtoverlay.js solidVis): last frame's, and the scene's build
      lampsTraced: rt.lampsTraced, derivPixels: rt.derivPixels, derivFallbackPixels: rt.fallbackPixels,
      shadows: rt.prog?.mode ?? null, shadowRays: shadowRays(rt.prog?.mode), shadowLights: shadowLights(), shadowRest: opts.ptShadowRest === "off" ? "off" : "hard", budget: rt.prog?.budget ?? false,
      traceCpuMs: cpuOf("trace"), traceGpuMs: gpuOf("trace"),
      // r_pt_accel: the static structure (its build, nodes, bytes: nodes + records) and the
      // frame's dynamic one; r_pt_accel_debug: the heatmap's mode and, from the last frame it
      // drew (null before), its steps per pixel (node box tests + primitive tests); heat: the
      // mode of the pipeline drawing (0 while the heatmap's compiles), heatOf / heatAccel: the
      // mode and the static structure of the frame the steps are from, heatFresh: that frame's
      // view is the last frame's
      accel: {
        static: rt.accel, staticNodes: rt.statNodes, staticBytes: rt.statBytes, staticBuildMs: rt.buildMs,
        dynamic: rt.dynAccel ?? "sah", dynamicNodes: rt.dynNodes, dynamicBytes: rt.dynBytes, dynamicBuildMs: rt.dynMs,
        debug: heatMode(), heat: rt.prog?.heat ?? 0, heatOf: rt.heatShown, heatAccel: rt.heatAccel ?? null, heatFresh: !!rt.heatVp && rt.heatVp.every((x, i) => x === vp[i]), nodeTestsPerPixel: perPx(rt.heatNodes), primTestsPerPixel: perPx(rt.heatPrims), stepsPerPixel: perPx(rt.heatNodes + rt.heatPrims),
      },
    },
  });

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
    p.set("uFogK", underwater ? 0.15 : haze * (mapFog ? mapFog.density * opts.fog / FOG_DEFAULT : fogFor(opts.fog, mapBounds)));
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
    if (q) {
      const u = cascadeUniforms(sh.cs);
      p.set("uShadowVP", sh.vp); p.set("uShadowTexel", u.texel); p.set("uShadowXf", u.xf);
      p.set("uShadowN", u.n); p.set("uShadowFilter", opts.shadowFilter | 0);
    }
    p.set("uShadowAA", q > 1 && (mom.on || pc.on) ? opts.shadowAA | 0 : 0);
    if (pc.on) p.set("uShadowRange", sh.base.f - sh.base.n);
  }
  let res = {};
  const litRes = () => ({
    uShadowMap: sh.view, uShadowMom: mom.on ? mom.view : undefined, uShadowDepth: pc.on ? pc.view : undefined, uSkyVis: lgt.sky?.view, uLightCells: lgt.cells?.view, uLightList: lgt.list?.view, uLightData: lgt.data?.view,
    uLShadow: lsd.statView, uLSMat: lsd.mat?.view, uLShadowDyn: lsd.dynView, uDynMask: mask.view, uDynShadow: ds.view, uDynSMat: ds.mat?.view,
  });

  // vis (the tracer's see-through solids): each one's [sun, local] visibility (uRtOvVis)
  function drawSolids(pass, list, st, vis = null) {
    const p = cur.solid;
    let clear = 0;
    p.dset("uAlpha", 1);
    for (const s of list) { if (s.alpha < 1) { clear++; continue; } drawSolid(pass, p, s, st); }
    if (!clear) return;
    const stb = { ...st, blend: true, depthWrite: false };
    list.forEach((s, i) => {
      if (!(s.alpha < 1)) return;
      p.dset("uAlpha", Math.max(0, s.alpha));
      if (vis) p.dset("uRtOvVis", vis[i] || [1, 1]);
      drawSolid(pass, p, s, stb);
    });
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
  const rings = { decals: { buf: null, cap: 0, version: -1 }, bits: { buf: null, cap: 0, version: -1 }, cast: { buf: null, cap: 0, version: -1 } }; // cast: the casters' own (writeBuffer runs before the whole submit: drawing's and the shadows' rings in one buffer would race)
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
  function drawMarks(pass, m, st, eye, time, lift = !!opts.casingShadows) { // lift: instanced.js CASING_LIFT
    markStats.decals = markStats.bits = markStats.draws = 0;
    if (!m) return;
    const mp = marksOf(cur.v);
    if (m.bits?.count && m.kinds) {
      const p = mp.bit;
      common(p, eye, time);
      p.set("uVP", vp);
      const { dims, cols, base } = kindUniforms(m.kinds);
      p.set("uKDim", dims); p.set("uKCol", cols); p.set("uKBase", base); p.set("uLift", lift ? 1 : 0);
      p.set("uRtOv", PT && opts.ptOverlayShadows !== false ? 1 : 0); // the tracer's shadows at its pixel (rtoverlay.js)
      if (draw(pass, p, st, { vbufs: [prismB.pos, prismB.nrm, ringBuffer(rings.bits, m.bits)], count: prismMesh.n, instances: m.bits.count, res })) {
        markStats.bits = m.bits.count; markStats.draws++;
      }
    }
    if (m.decals?.count) {
      const p = mp.decal;
      common(p, eye, time);
      p.set("uVP", vp);
      p.set("uCam", [eye[0], eye[1], eye[2], (2 * Math.tan(fov / 2)) / Math.max(1, canvas.height)]);
      p.set("uRtOv", PT && opts.ptOverlayShadows !== false ? 1 : 0);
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
      fov = f.fov ?? 1.3; haze = f.haze ?? 1;
      vp = mul(perspective(fov, aspect, 0.05, f.far || 400), fpsView(f.eye, f.yaw, f.pitch, f.frame));
      lastPlan = plan();
      pickPrograms(lastPlan.samples); // starts their compiles
      isLoading();
      return;
    }
    if (lost) return;
    if (arena.overflow) { arena.cap *= 2; arenaAlloc(); arena.overflow = false; }
    arena.used = 0;
    if (inst.overflow) { inst.cap *= 2; instAlloc(); inst.overflow = false; }
    inst.used = 0;
    frameNo++; drawn++; draws = 0;
    underwater = inWater(waterVols, f.eye);
    drawCount = mapCutCount && f.eye[1] > mapCut ? mapCutCount : mapCount;
    enc = device.createCommandEncoder();
    timerStart();
    // (the tracer: only its hybrid shadows use the sun's map)
    prof.begin("lights");
    resize();
    fov = f.fov ?? 1.3; haze = f.haze ?? 1;
    const view = fpsView(f.eye, f.yaw, f.pitch, f.frame);
    vp = mul(perspective(fov, aspect, 0.05, f.far || 400), view);
    lg.cull(f.eye, vp);
    fl.update(f.dynNow, f.eye);
    prof.end();
    const cast = f.shadowMarks || f.marks, casings = opts.casingShadows && cast?.bits ? cast : null; // r_casing_shadows: into every shadow (shadowMarks: those within r_casing_shadow_dist / _max)
    bitDepth.draws = bitDepth.casings = 0; bitDepth.ver = null;
    // The movers cast like any solid, where they are drawn (drawBelts): the map's mesh has none.
    const mvc = mapB ? moverCasters(belts.movers, f.moverTime ?? f.time) : [], solids = mvc.length ? [...(f.solids || []), ...mvc] : f.solids || [];
    const skip = (n) => opts.skipPass === n; // r_debug_skip: one pass left out (as gl.js; tk_8293f5b9)
    if (mapB && opts.shadowQuality > 0 && (!PT || rt.prog?.mode === "hybrid") && !skip("shadow")) { prof.begin("shadow"); shadowPass(solids, shadowCam(f.eye, view, fov, aspect), casings); prof.end(); }
    mom.on = false; pc.on = false;
    if (mapB && !PT && opts.shadowQuality > 1 && opts.shadowAA === 1) { prof.begin("moments"); momentsPass(); prof.end(); }
    if (mapB && !PT && opts.shadowQuality > 1 && opts.shadowAA === 2) { prof.begin("pcss"); pcssPass(); prof.end(); }
    if (mapB && !PT) {
      prof.begin("lamps");
      if (opts.lights && !skip("lamps")) lamps.frame(f.eye, f.solids || [], f.players || [], vp, opts.lightShadows, casings, mvc);
      endTiles();
      prof.end();
    }
    if (PT) fl.plan(MAX_DYN_LIGHTS, () => true); // every lit one gets a slot: the tracer shadows them all
    else { prof.begin("dynshadow"); if (!skip("dynshadow")) dynShadowPass(solids, casings); prof.end(); }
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
    // direct: nothing for the post pass to do (no FXAA, no render scale): the scene resolves
    // (or, without MSAA, draws) into the canvas itself, as WebGL's browser MSAA does. The
    // offscreen passes store rows flipped (wgsl.js flipY) and the post pass flips them back;
    // a direct frame flips its view-projection's y instead (and the sky's up), so the same
    // pipelines draw upright. Nothing in the scene's shaders depends on which way y runs.
    const direct = !PT && !pl.fxaa && w === canvas.width && h === canvas.height;
    const outView = direct ? gctx.getCurrentTexture().createView() : tg.colorView;
    const colorAtt = pl.samples
      ? { view: tg.msView, resolveTarget: outView, loadOp: "clear", storeOp: "discard", clearValue: [fc[0], fc[1], fc[2], 1] }
      : { view: outView, loadOp: "clear", storeOp: "store", clearValue: [fc[0], fc[1], fc[2], 1] };
    prof.end();
    if (PT) rtScene(f, pl, w, h, fc);
    else {
    prof.begin("scene"); // the main pass: sky, world, marks, solids, the viewmodel (one GPU time)
    const cullVp = vp;
    if (direct) vp = flipClipY(vp); // restored after the pass (culling and project() use the real one)
    const pass = beginPass({ colorAttachments: [colorAtt], depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" } });
    // The viewmodel in the same pass (VM_DEPTH): the world's depth in [VM_DEPTH, 1], the
    // viewmodel's in [0, VM_DEPTH], so it lands in front with no depth clear. A pass of its
    // own (load + store of the 4x MSAA target) cost ~0.1-0.15 ms on a Vega iGPU (tk_eda34579).
    if (hasOverlay) pass.setViewport(0, 0, w, h, VM_DEPTH, 1);

    prof.begin("sky");
    const st = mainState(pl.samples);
    common(skyProg, f.eye, f.time);
    const b = basis(f.yaw, f.pitch, f.frame);
    skyProg.set("uFwd", b.fwd); skyProg.set("uRight", b.right); skyProg.set("uUp", direct ? b.up.map((v) => -v) : b.up);
    const ty = Math.tan(fov / 2);
    skyProg.set("uTan", [ty * aspect, ty]);
    const fm = f.sky == null ? -1 : (look.skies ?? [""]).indexOf(f.sky);
    skyProg.set("uSkyMode", fm >= 0 ? fm : skyMode);
    if (!underwater && !skip("sky")) draw(pass, skyProg, { ...st, depthWrite: false, depthCompare: "always" }, { vbufs: [skyBuf], count: 3 });
    prof.end();

    prof.begin("world");
    if (mapB && mapProg && !skip("world")) {
      common(mapProg, f.eye, f.time);
      mapProg.set("uVP", vp);
      if (draw(pass, mapProg, st, { vbufs: [mapB.pos, mapB.nrm, mapB.face, mapB.kind, mapB.org], ibuf: mapB.idx, count: drawCount, res })) drawBelts(pass, st, f.moverTime ?? f.time, res);
    }
    prof.end();
    prof.begin("marks");
    if (!skip("marks")) drawMarks(pass, f.marks, st, f.eye, f.time);
    prof.end();
    prof.begin("solids");
    common(cur.solid, f.eye, f.time);
    cur.solid.set("uVP", vp);
    if (!skip("solids")) drawSolids(pass, f.solids || [], st);
    prof.end();
    if (hasOverlay) {
      prof.begin("viewmodel"); // CPU only: its GPU time is the scene's
      pass.setViewport(0, 0, w, h, 0, VM_DEPTH);
      if (!skip("viewmodel")) drawSolids(pass, f.overlay, st);
      prof.end();
    }
    pass.end();
    vp = cullVp;
    prof.end(); // scene
    }
    if (PT || !direct) {
      prof.begin("post");
      const out = beginPass({ colorAttachments: [{ view: gctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
      postProg.set("uTexel", [1 / tg.w, 1 / tg.h]);
      postProg.set("uFxaa", pl.fxaa ? 1 : 0);
      postProg.set("uOutTexel", [1 / canvas.width, 1 / canvas.height]);
      postProg.set("uDown", tg.w > canvas.width ? 1 : 0);
      draw(out, postProg, { color: canvasFormat, samples: 1, depth: null }, { vbufs: [skyBuf], count: 3, res: { uSrc: tg.colorView } });
      out.end();
      prof.end();
    }
    prof.begin("submit");
    device.queue.writeBuffer(arena.buf, 0, arena.data.buffer, 0, arena.used);
    if (inst.used) device.queue.writeBuffer(inst.buf, 0, inst.data.buffer, 0, inst.used);
    const timedQ = timerResolve();
    const rtRead = PT ? rtStatsCopy() : false;
    device.queue.submit([enc.finish()]);
    enc = null;
    if (timedQ) timerRead(timedQ, root, performance.now());
    if (rtRead) rtStatsRead();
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
  const mainState = (samples) => ({ color: TARGET, samples: samples || 1, depth: DEPTH, depthWrite: true, depthCompare: "less" });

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
      backend: BACKEND, shadowQuality: PT && rt.prog?.mode !== "hybrid" ? 0 : q, shadowSize: sh.size, shadowCascades: q ? sh.cs.length : 0, shadowAA: mom.on || pc.on ? opts.shadowAA | 0 : 0, shadowFilter: opts.shadowFilter | 0, shadowTexelsCm: q ? sh.cs.map((c) => +(c.texel * 100).toFixed(2)) : [], shadowCpuMs: q ? cpuOf("shadow") : 0, shadowGpuMs: q ? gpuOf("shadow") : null,
      mapPrograms: Object.values(variants).reduce((n, v) => n + Object.keys(v.maps).length, 0), lightGridBuilds: mapBuilds, roadTris,
      drawn, draws, aa: lastPlan.label, renderScale: lastPlan.scale, target: [tg.w, tg.h],
      gpuFrameMs: prof.gpuFrameEma, gpuTimer: gt ? { done: gt.done, pending: gt.pending, disjoint: 0, skipped: gt.skipped } : null, inFlight, maxInFlight: opts.maxInFlight, finish: opts.finish,
      latchToGpuMs: lat.latchToGpu, submitToGpuMs: lat.submitToGpu, skipped: lat.skipped,
      lateCompiles: [...lateCompiles],
      ...lg.stats(), ...fl.stats(),
      casterDraws: { instanced: inst.draws, perSolid: inst.solo }, skipPass: opts.skipPass || "off", // shadow casters into depth since load: one instanced draw per pass; per solid only as a fallback (tk_9cc620db)
      dynShadows: fl.shadowed(), dynShadowBudget: ds.cap, dynShadowRenders: ds.renders, dynShadowMapDraws: ds.draws, dynShadowFrameDraws: ds.frameDraws ?? 0, dynShadowDrawsTotal: ds.drawsTotal ?? 0, dynFlood: !!opts.dynFlood, dynShadowSize: ds.size, dynShadowCpuMs: cpuOf("dynshadow"), dynShadowGpuMs: gpuOf("dynshadow"),
      marks: { ...markStats, depthDraws: bitDepth.draws, depthCasings: bitDepth.casings, depthStale: bitDepth.ver !== null && rings.cast.version !== bitDepth.ver }, casingShadows: !!opts.casingShadows, lampShadowProgram: !!cur.v?.defs.includes("HAS_LIGHT_SHADOWS"), beltSteps: belts.steps, mapLoadMs: { ...loadMs }, mapLoading: isLoading(),
      ...lamps.stats(cpuOf("lamps"), gpuOf("lamps")),
      ...(PT ? rtStatsOf() : {}),
      uniformKB: Math.round(arena.used / 1024), gpuErrors: [...errors], shaderErrors: progs.filter((p) => p.failed).map((p) => `${p.name}: ${p.failed}`), deviceLost: lost,
    };
  }
  // Benchmarks wait for the GPU with this (WebGPU can't block: a promise).
  const sync = () => device.queue.onSubmittedWorkDone();
  const addDynamicLight = (l, now) => fl.add(l, now);
  const bakeLightShadows = () => lamps.bakeAll();
  // The renderer is replaced (a live renderer switch, docs/webgpu.md): the light grid's worker
  // ends, the canvas lets go of the device and the device is destroyed, freeing every buffer and texture.
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    lg.dispose();
    try { gctx.unconfigure(); } catch { /* already gone */ }
    device.destroy();
  }
  // destroyed(): destroy() ran and the context / device really has ended (tests: no leak).
  return { setMap, setOptions, frame, project, stats, canRender, info, sync, addDynamicLight, bakeLightShadows, loading: isLoading, loadStep, pollGpu: () => gt?.pending ?? 0, backend: BACKEND, device, destroy, destroyed: () => destroyed && gone, lost: () => lost };
}

const dimOf = (t) => (t === "float" ? 1 : +t.slice(-1));
function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
