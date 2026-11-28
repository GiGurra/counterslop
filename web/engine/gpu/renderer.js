// WebGPU renderer (opt-in, r_renderer webgpu): the same public API as engine/gl.js
// (engine/renderer.js RENDERER_API), drawing the same GLSL programs
// (engine/shaders.js) translated to WGSL (engine/gpu/wgsl.js).
//
// Everything is drawn into an offscreen target with the translator's y flip (rows,
// viewports and texture coordinates as in GL), then one post pass puts it on the
// canvas (no flip; upscaled, FXAA when on). Uniforms: every program has a CPU copy
// of its uniform struct (U) and a per-draw one (D); both go into one per-frame arena
// buffer at dynamic offsets, written once before the frame's single submit.
//
// Phase 1 (docs/webgpu.md): map + materials, sky, sun shadow, solids (blended ones
// too), viewmodel, moving treads, MSAA/FXAA/render scale, contact blobs. Not yet:
// map lights (the light grid, lamp shadows), dynamic lights, decals and casings,
// GPU timers, previews.
import { perspective, mul, fpsView, basis, ortho, lookAt, fogFor } from "../math.js";
import { MAP_VS, mapFS, SOLID_VS, solidFS, DEPTH_VS, DEPTH_FS, SKY_VS, skyFS, POST_FS } from "../shaders.js";
import { aaPlan, scaledSize } from "../aa.js";
import { contactBlobs } from "../lights.js";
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

// Asks for a device first: the canvas is only claimed (getContext("webgpu"), which
// rules WebGL out on it) once there is one. Throws with the reason when there isn't.
export async function createGpuRenderer(canvas, look, ctx = {}) {
  if (!globalThis.navigator?.gpu) throw new Error("this browser has no WebGPU (navigator.gpu)");
  const pp = ctx.powerPreference && ctx.powerPreference !== "default" ? { powerPreference: ctx.powerPreference } : {};
  const adapter = await navigator.gpu.requestAdapter(pp);
  if (!adapter) throw new Error("requestAdapter() found no GPU adapter");
  const device = await adapter.requestDevice();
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
  const errors = []; // the last few validation errors (stats, tests)
  device.addEventListener?.("uncapturederror", (e) => {
    const m = e.error?.message || String(e.error);
    if (errors.length < 20) { errors.push(m); console.error("WebGPU:", m); }
  });
  let lost = null;
  device.lost?.then((i) => { lost = i.message || i.reason || "lost"; console.error("WebGPU device lost:", lost); });

  const pal = look.palette, sun = norm(look.sun), fogCol = pal.fog;
  const kindIndex = Object.fromEntries(look.materials.map((m, i) => [m.name, i]));
  const VF = GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT;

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
    const format = { float: "rgba8unorm", "unfilterable-float": "rgba32float", depth: "depth32float", uint: "r32uint", sint: "r32sint" }[b.sampleType];
    const t = device.createTexture({ size: [1, 1, 1], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | (b.sampleType === "depth" ? GPUTextureUsage.RENDER_ATTACHMENT : 0), dimension: b.viewDimension === "3d" ? "3d" : "2d" });
    if (b.sampleType === "depth") clearDepth(t);
    else if (format === "rgba8unorm") device.queue.writeTexture({ texture: t }, new Uint8Array([255, 255, 255, 255]), { bytesPerRow: 4 }, [1, 1]);
    return (dummies[key] = t.createView({ dimension: b.viewDimension }));
  }
  function clearDepth(t) {
    const enc = device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: t.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } }).end();
    device.queue.submit([enc.finish()]);
  }
  function buffer(data, usage) {
    const b = device.createBuffer({ size: Math.max(4, Math.ceil(data.byteLength / 4) * 4), usage: usage | GPUBufferUsage.COPY_DST });
    if (data.byteLength) device.queue.writeBuffer(b, 0, data); // our meshes are 4-byte typed arrays
    return b;
  }
  const VB = GPUBufferUsage.VERTEX, IB = GPUBufferUsage.INDEX;

  // ---- programs ----
  // One GLSL program pair -> one WGSL module, its bind group layouts, a pipeline per
  // render state (cached). async: the first pipeline compiles in the background
  // (createRenderPipelineAsync, as KHR_parallel_shader_compile on GL); ready says when.
  const progs = [];
  function program(name, vs, fs, { draw = [], flipY = true, async = false } = {}) {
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
    const p = {
      name, t, module, layout, bgl0, bgl1, pipes: new Map(), ready: !async, failed: null, compileMs: performance.now() - t0,
      U: { f32: new Float32Array(Ub), i32: new Int32Array(Ub), u8: new Uint8Array(Ub) }, D: { f32: new Float32Array(Db), i32: new Int32Array(Db), u8: new Uint8Array(Db) },
      uOff: -1, uFrame: -1, dirty: true, bg0: null, bg0Gen: -1, bg1: null, bg1Key: "", async,
      set(n, v) { if (writeUniform(t.U, p.U.f32, p.U.i32, n, v)) p.dirty = true; },
      dset(n, v) { writeUniform(t.D, p.D.f32, p.D.i32, n, v); },
      has: (n) => n in t.U.fields || n in t.D.fields,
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
      vertex: { module: p.module, entryPoint: "_vs", buffers: p.t.attribs.map((a) => ({ arrayStride: dimOf(a.type) * 4, attributes: [{ shaderLocation: a.location, offset: 0, format: dimOf(a.type) === 1 ? "float32" : `float32x${dimOf(a.type)}` }] })) },
      primitive: { topology: "triangle-list", cullMode: "none" },
      multisample: { count: st.samples || 1 },
    };
    if (st.color) desc.fragment = { module: p.module, entryPoint: "_fs", targets: [{ format: st.color, ...(st.blend ? { blend: { color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" }, alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" } } } : {}) }] };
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
  function draw(pass, p, st, { vbufs, ibuf, count, first = 0, res = {} }) {
    const pipe = pipeline(p, st);
    if (!pipe || !count) return false;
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
    if (ibuf) { pass.setIndexBuffer(ibuf, "uint32"); pass.drawIndexed(count, 1, first); } else pass.draw(count, 1, first);
    draws++;
    return true;
  }

  const loadMs = { mesh: 0, lights: 0, shadows: 0, compile: 0, ready: 0 };
  const solidProg = program("solid", SOLID_VS, solidFS(pal, []), { draw: SOLID_DRAW });
  const depthProg = program("depth", DEPTH_VS, DEPTH_FS, { draw: ["uModel"] });
  const skyProg = program("sky", SKY_VS, skyFS(pal, look.sky));
  const postProg = program("post", SKY_VS, POST_FS, { flipY: false });
  const mapProgs = {}; // material set key -> program
  let mapProg = null, loading = false, loadStart = 0;

  const skyBuf = buffer(new Float32Array([-1, -1, 3, -1, -1, 3]), VB);
  const cube = boxMesh([{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }], () => 0, -Infinity);
  const cubeB = { pos: buffer(cube.pos, VB), nrm: buffer(cube.nrm, VB), idx: buffer(cube.idx, IB), n: cube.idx.length };

  let mapB = null, mapCount = 0, mapBounds = null, mapCut = null, mapCutCount = 0, drawCount = 0;
  let mapFog = null, skyMode = 0, waterVols = [], underwater = false;
  const fogColor = () => (underwater ? WATER_FOG : mapFog?.color ?? fogCol);
  let vp = null, fov = 1.3, aspect = 1, frameNo = 0, draws = 0, drawn = 0;
  const opts = { shadowSize: 2048, shadowQuality: 2, maxInFlight: 0, finish: false, fog: FOG_DEFAULT, aa: "auto", renderScale: 1, lightShadows: 2, lightShadowSize: 512, lights: true, lightDebug: 0, dynShadows: 2, dynShadowSize: 128, dynFlood: false };
  const sh = { tex: null, view: null, size: 0, vp: null, texel: 0 };
  let blobs = { n: 0, data: new Float32Array(MAX_BLOBS * 4) };
  let lastPlan = { label: "auto", scale: 1, direct: false, samples: 0, fxaa: false };
  let inFlight = 0;
  const lat = { latchToGpu: null, submitToGpu: null, skipped: 0 };
  const ema = (old, v) => (old == null ? v : old * 0.9 + v * 0.1);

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
    timerQuery: false, antialias: false, msaaSamples: [4],
  };
  const info = () => infoCache;
  const plan = () => aaPlan(opts.aa === "auto" ? "msaa4" : opts.aa, { builtin: false, samples: [4] }, opts.renderScale);

  // ---- targets ----
  const tg = { w: 0, h: 0, samples: -1, color: null, colorView: null, ms: null, msView: null, depth: null, depthView: null };
  function ensureTarget(w, h, samples) {
    if (tg.w === w && tg.h === h && tg.samples === samples) return;
    for (const t of [tg.color, tg.ms, tg.depth]) t?.destroy();
    const RA = GPUTextureUsage.RENDER_ATTACHMENT;
    tg.color = device.createTexture({ size: [w, h], format: COLOR, usage: RA | GPUTextureUsage.TEXTURE_BINDING });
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
    sh.tex = device.createTexture({ size: [size, size], format: SHADOW, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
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
  const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  function shadowPass(enc, solids) {
    ensureShadowMap();
    if (!sh.vp) fitShadow();
    const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: sh.view, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" } });
    const st = { color: null, samples: 1, depth: SHADOW, depthWrite: true, depthCompare: "less", bias: [2, 1.5] };
    depthProg.set("uVP", sh.vp);
    depthProg.dset("uModel", ID);
    draw(pass, depthProg, st, { vbufs: [mapB.pos], ibuf: mapB.idx, count: drawCount });
    for (const s of solids) {
      if (s.emit >= 1 || s.alpha < 1) continue;
      depthProg.dset("uModel", s.m);
      draw(pass, depthProg, st, { vbufs: [cubeB.pos], ibuf: cubeB.idx, count: cubeB.n });
    }
    pass.end();
  }

  // ---- the map ----
  const belts = { movers: [], floor: 0, steps: 0, bufs: null, caps: null };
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
    const usedKinds = preview ? new Set(Object.values(kindIndex)) : new Set([...map.boxes, ...surfaces, ...movers.map((mv) => ({ kind: mv.mat }))].map((b) => kindIndex[b.kind]).filter((i) => i != null));
    const usedKey = preview ? "all" : [...usedKinds].sort((a, b) => a - b).join(",");
    if (mapB) for (const b of Object.values(mapB)) b.destroy?.();
    mapB = { pos: buffer(m.pos, VB), nrm: buffer(m.nrm, VB), face: buffer(m.face, VB), kind: buffer(m.kind, VB), org: buffer(new Float32Array(m.pos.length), VB), idx: buffer(m.idx, IB) };
    mapCount = drawCount = m.idx.length;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const b of map.boxes) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], b.min[a]); mx[a] = Math.max(mx[a], b.max[a]); }
    mx[1] = Math.max(mx[1], mn[1] + 1) + 4;
    mapBounds = [mn, mx];
    mapFog = map.fog ?? null;
    skyMode = Math.max(0, (look.skies ?? [""]).indexOf(map.sky ?? ""));
    sh.vp = null;
    loadMs.mesh = performance.now() - t0;
    if (!mapProgs[usedKey]) {
      const t1 = performance.now();
      mapProgs[usedKey] = program(`map[${usedKey.length > 40 ? usedKinds.size + " materials" : usedKey}]`, MAP_VS, mapFS(pal, look.materials, [], usedKinds), { async: !ctx.syncLoad });
      loadMs.compile += performance.now() - t1;
    }
    mapProg = mapProgs[usedKey];
  }
  // The map's pipeline compiled (async): the map is drawn from now on.
  function isLoading() {
    if (loading && mapProg?.ready) { loading = false; loadMs.ready = performance.now() - loadStart; }
    return loading;
  }
  function loadStep() { return isLoading() && !ctx.syncLoad ? { step: "shaders", frac: 0 } : null; }

  function resize() {
    if (ctx.fixedSize) { aspect = canvas.width / Math.max(canvas.height, 1); return; }
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    aspect = w / Math.max(h, 1);
  }

  // The lighting uniforms every lit program shares (gl.js common): phase 1 has no
  // map lights, dynamic lights or lamp shadows, so those stay off (their zeroes).
  function common(p, eye, time) {
    p.set("uEye", eye); p.set("uSun", sun); p.set("uFog", fogColor());
    p.set("uFogK", underwater ? 0.15 : mapFog ? mapFog.density * opts.fog / FOG_DEFAULT : fogFor(opts.fog, mapBounds));
    p.set("uTime", time);
    p.set("uLightDebug", opts.lightDebug | 0);
    p.set("uSkyOn", 0); p.set("uLightsOn", 0); p.set("uDynN", 0); p.set("uLSOn", 0);
    p.set("uBlobN", blobs.n);
    if (blobs.n) p.set("uBlobs", blobs.data);
    const q = sh.vp && mapB ? opts.shadowQuality : 0;
    p.set("uShadowQ", q);
    if (q) { p.set("uShadowVP", sh.vp); p.set("uShadowTexel", sh.texel); }
  }
  const litRes = () => ({ uShadowMap: sh.view });

  function drawSolids(pass, list, st) {
    let clear = 0;
    solidProg.dset("uAlpha", 1);
    for (const s of list) { if (s.alpha < 1) { clear++; continue; } drawSolid(pass, s, st); }
    if (!clear) return;
    const stb = { ...st, blend: true, depthWrite: false };
    for (const s of list) {
      if (!(s.alpha < 1)) continue;
      solidProg.dset("uAlpha", Math.max(0, s.alpha));
      drawSolid(pass, s, stb);
    }
  }
  function drawSolid(pass, s, st) {
    solidProg.dset("uModel", s.m);
    solidProg.dset("uColor", s.color);
    solidProg.dset("uEmit", s.emit || 0);
    draw(pass, solidProg, st, { vbufs: [cubeB.pos, cubeB.nrm], ibuf: cubeB.idx, count: cubeB.n, res: litRes() });
  }

  function frame(f) {
    prof.begin("gfx");
    try { frameIn(f); } finally { prof.end(); }
  }
  function frameIn(f) {
    isLoading();
    if (f.noGL) {
      resize();
      fov = f.fov ?? 1.3;
      vp = mul(perspective(fov, aspect, 0.05, 400), fpsView(f.eye, f.yaw, f.pitch, f.frame));
      lastPlan = plan();
      if (mapProg && !mapProg.pipes.size) pipeline(mapProg, mainState(lastPlan.samples)); // start its compile
      return;
    }
    if (lost) return;
    if (arena.overflow) { arena.cap *= 2; arenaAlloc(); arena.overflow = false; }
    arena.used = 0;
    frameNo++; drawn++; draws = 0;
    underwater = inWater(waterVols, f.eye);
    drawCount = mapCutCount && f.eye[1] > mapCut ? mapCutCount : mapCount;
    const enc = device.createCommandEncoder();
    if (mapB && opts.shadowQuality > 0) { prof.begin("shadow"); shadowPass(enc, f.solids || []); prof.end(); }
    prof.begin("setup");
    resize();
    fov = f.fov ?? 1.3;
    vp = mul(perspective(fov, aspect, 0.05, 400), fpsView(f.eye, f.yaw, f.pitch, f.frame));
    blobs = contactBlobs(f.players || [], f.eye, MAX_BLOBS, blobs.data);
    const pl = lastPlan = plan();
    const [w, h] = scaledSize(canvas.width, canvas.height, pl.scale);
    ensureTarget(w, h, pl.samples);
    const fc = fogColor();
    const hasOverlay = !!f.overlay?.length;
    const colorAtt = (load, last) => (pl.samples
      ? { view: tg.msView, resolveTarget: last ? tg.colorView : undefined, loadOp: load ? "load" : "clear", storeOp: last ? "discard" : "store", clearValue: [fc[0], fc[1], fc[2], 1] }
      : { view: tg.colorView, loadOp: load ? "load" : "clear", storeOp: "store", clearValue: [fc[0], fc[1], fc[2], 1] });
    let pass = enc.beginRenderPass({ colorAttachments: [colorAtt(false, !hasOverlay)], depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" } });
    prof.end();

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
      const res = litRes();
      if (draw(pass, mapProg, st, { vbufs: [mapB.pos, mapB.nrm, mapB.face, mapB.kind, mapB.org], ibuf: mapB.idx, count: drawCount, res })) drawBelts(pass, st, f.moverTime ?? f.time, res);
    }
    prof.end();
    prof.begin("solids");
    common(solidProg, f.eye, f.time);
    solidProg.set("uVP", vp);
    drawSolids(pass, f.solids || [], st);
    prof.end();
    pass.end();
    if (hasOverlay) {
      prof.begin("viewmodel");
      pass = enc.beginRenderPass({ colorAttachments: [colorAtt(true, true)], depthStencilAttachment: { view: tg.depthView, depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "discard" } });
      drawSolids(pass, f.overlay, st);
      pass.end();
      prof.end();
    }
    prof.begin("post");
    const out = enc.beginRenderPass({ colorAttachments: [{ view: gctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }] });
    postProg.set("uTexel", [1 / tg.w, 1 / tg.h]);
    postProg.set("uFxaa", pl.fxaa ? 1 : 0);
    draw(out, postProg, { color: canvasFormat, samples: 1, depth: null }, { vbufs: [skyBuf], count: 3, res: { uSrc: tg.colorView } });
    out.end();
    prof.end();
    prof.begin("submit");
    device.queue.writeBuffer(arena.buf, 0, arena.data.buffer, 0, arena.used);
    device.queue.submit([enc.finish()]);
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

  function stats() {
    const q = mapB ? opts.shadowQuality : 0;
    return {
      backend: "webgpu", shadowQuality: q, shadowSize: sh.size, shadowCpuMs: 0, shadowGpuMs: null,
      mapPrograms: Object.keys(mapProgs).length, lightGridBuilds: 0, drawn, draws, aa: lastPlan.label, renderScale: lastPlan.scale, target: [tg.w, tg.h],
      gpuFrameMs: null, gpuTimer: null, inFlight, maxInFlight: opts.maxInFlight, finish: opts.finish,
      latchToGpuMs: lat.latchToGpu, submitToGpuMs: lat.submitToGpu, skipped: lat.skipped,
      lights: 0, lightsActive: 0, lightEntries: 0, lightBuildMs: 0, lightGpuKB: 0,
      dynLights: 0, dynLightsAdded: 0, dynLightsDropped: 0, dynLightsUnshadowed: 0, dynLightAddMs: 0, dynLightAddPeakMs: 0, dynLightFrameMsMax: 0, dynLightUploads: 0,
      dynShadows: 0, dynShadowBudget: 0, dynShadowRenders: 0, dynShadowMapDraws: 0, dynFlood: !!opts.dynFlood, dynShadowSize: 0, dynShadowCpuMs: 0, dynShadowGpuMs: null,
      marks: { decals: 0, bits: 0, draws: 0 }, beltSteps: belts.steps, mapLoadMs: { ...loadMs }, mapLoading: isLoading(),
      lightShadowTiles: 0, lightShadowBaked: 0, lightShadowQueued: 0, lightShadowSize: 0, lightShadowBakeMs: 0, lightShadowKB: 0,
      lightShadows: 0, lightShadowBudget: 0, lightShadowCpuMs: 0, lightShadowGpuMs: null, lightShadowMapRenders: 0, lightShadowSolidRenders: 0,
      uniformKB: Math.round(arena.used / 1024), gpuErrors: [...errors], shaderErrors: progs.filter((p) => p.failed).map((p) => `${p.name}: ${p.failed}`), deviceLost: lost,
    };
  }
  // Benchmarks wait for the GPU with this (WebGPU can't block: a promise).
  const sync = () => device.queue.onSubmittedWorkDone();
  const addDynamicLight = () => -1; // phase 2
  const bakeLightShadows = () => 0;
  return { setMap, setOptions, frame, project, stats, canRender, info, sync, addDynamicLight, bakeLightShadows, loading: isLoading, loadStep, pollGpu: () => 0, backend: "webgpu", device };
}

const dimOf = (t) => (t === "float" ? 1 : +t.slice(-1));
function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
