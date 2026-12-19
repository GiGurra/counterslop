// WebGL2 renderer core. Game-agnostic: the scene's look (palette, materials,
// sky) is passed in, and everything besides the map is drawn as "solids":
// unit cubes with a model matrix, a colour and an emissive amount. No textures.
import { perspective, mul, fpsView, basis, identity, fogFor } from "./math.js";
import { MAP_VS, mapFS, SOLID_VS, solidFS, DEPTH_VS, DEPTH_INST_VS, DEPTH_ONLY_FS, SKY_VS, skyFS, POST_FS } from "./shaders.js";
import { aaPlan, scaledSize } from "./aa.js";
import { shadowViews, sphereInFrustum, contactBlobs } from "./lights.js";
import { createLightGridState, createDynLightState, createLampShadows, dynCasters, listRows } from "./lightstate.js";
import { readCaps, gridFits } from "./glcaps.js";
import { createInstanced, sunPull, pointPull } from "./instanced.js";
import { prof } from "./prof.js";
import { fitSun, fitCascades, cascadeUniforms, clampCascades, shadowCam } from "./shadowfit.js";
import { MOM_H_FS, MOM_V_FS, momRadius, momWeights } from "./shadowmoments.js";
import { PCSS_MIN_FS, pcssSize } from "./shadowpcss.js";
import { drawnMoverParts, replacedByMover, moverCasters } from "./movers.js";
import { splitCut, boxMesh, undersideHidden } from "./boxmesh.js";
import { roadHulls, roadMesh, joinMesh } from "./roadmesh.js";
import { LIST_W, MAX_DYN_LIGHTS, MASK } from "../gen/glsl/lights.js";
import { chunkMesh, chunkRanges } from "./meshchunks.js";

const FOG_DEFAULT = 0.014; // distance fog per metre (the fog option's default)
// Underwater the fog is the water's: thick and teal.
const WATER_FOG = [0.08, 0.3, 0.34];
// The eye at e is in one of the water volumes ws (under its surface).
export const inWater = (ws, e) => ws.some((w) => e[0] >= w.min[0] && e[0] <= w.max[0] && e[2] >= w.min[2] && e[2] <= w.max[2] && e[1] >= w.min[1] && e[1] < w.max[1]);

// look: {palette, materials, sky (GLSL defining vec3 sky(vec3 dir); it may branch on int uSkyMode),
// skies (names of the skies it draws: uSkyMode is the map's sky's index, 0 unknown), sun: [x,y,z]}
// Options (setOptions): shadowSize (texels, power of two), shadowQuality 0 off .. 3 softest,
// maxInFlight (0 = no limit: frames queued on the GPU before canRender() says no),
// finish (gl.finish() after every frame), aa (r_aa mode, engine/aa.js), renderScale (0.5..2).
// casingShadows (r_casing_shadows): the marks' casings cast into every shadow map (sun, lamps,
// muzzle-light cubes): an instanced depth draw each (engine/instanced.js BIT_DEPTH_VS).
// ctx: context creation flags {desynchronized, powerPreference, antialias (default true: the
// browser's MSAA, what aa "auto" uses)}; changing them needs a new renderer.
const VM_DEPTH = 1 / 64; // the viewmodel's share of the depth range (as gpu/renderer.js)

export function createRenderer(canvas, look, ctx = {}) {
  const gl = canvas.getContext("webgl2", {
    antialias: ctx.antialias ?? true, desynchronized: !!ctx.desynchronized, powerPreference: ctx.powerPreference || "default",
    preserveDrawingBuffer: !!ctx.preserveDrawingBuffer,
  });
  if (!gl) throw new Error("WebGL2 not supported");
  // What this GPU can do (engine/glcaps.js), read once: the overlay shows it, and textures stay
  // inside it (one past a limit fails to allocate and samples black: mobile GPUs).
  const caps = readCaps(gl);
  // GL errors and limits the renderer worked around ({what, err} / text), for the overlay and tests.
  const glErrors = [], limits = [];
  const glCheck = (what) => {
    const e = gl.getError();
    if (e && e !== gl.CONTEXT_LOST_WEBGL && glErrors.length < 16) { glErrors.push(`${what}: 0x${e.toString(16)}`); console.warn(`WebGL error after ${what}: 0x${e.toString(16)}`); }
  };
  // GL calls per frame by name (gfxOptions countCalls, testapi; tk_8293f5b9): ANGLE on Metal pays per
  // call far more than on Linux, so the count is what carries over to a Mac. Off: no wrapper at all.
  const calls = { on: false, n: {}, frames: 0 };
  function countCalls(on) {
    if (on === calls.on) return;
    calls.on = on; calls.n = {}; calls.frames = 0;
    for (const k of Object.getOwnPropertyNames(WebGL2RenderingContext.prototype)) {
      const d = Object.getOwnPropertyDescriptor(WebGL2RenderingContext.prototype, k);
      if (k === "constructor" || typeof d.value !== "function") continue;
      if (!on) { delete gl[k]; continue; }
      const fn = d.value;
      gl[k] = function (...a) { calls.n[k] = (calls.n[k] || 0) + 1; return fn.apply(gl, a); };
    }
  }
  const limit = (text) => { if (!limits.includes(text)) { limits.push(text); console.warn(`WebGL limit: ${text}`); } };
  gl.vertexAttrib3f(4, 0, 0, 0); // aOrg where a VAO has no buffer for it (the map's boxes): the world's patterns
  const pal = look.palette, sun = norm(look.sun), fogCol = pal.fog;
  const kindIndex = Object.fromEntries(look.materials.map((m, i) => [m.name, i]));

  // Lit programs come in variants (gen/glsl/lights.js): with map lights, and with lamp
  // shadows too; compiled on first use and kept.
  const variants = {};
  // The map program also depends on the map's material set (usedKinds, from setMap).
  let usedKinds = null, usedKey = "all";
  // Where the last map load's time went (ms): mesh, light grid, shadow setup, shader compiles.
  // ready: from setMap until the map is drawn (its program compiled in the background).
  const loadMs = { mesh: 0, lights: 0, shadows: 0, compile: 0, ready: 0 };
  // Programs compile in the background where the driver can (par); a variant is
  // used once its programs are ready (ready() sets their samplers then).
  // ctx.syncLoad (lockstep test pages): a map loads on the frame it is set,
  // shaders and light grid alike, so when it is ready never depends on the wall clock.
  const par = ctx.syncLoad ? null : gl.getExtension("KHR_parallel_shader_compile");
  const ready = (p) => {
    if (!p || p.samplersSet) return !!p;
    if (!programReady(gl, p)) return false;
    samplers(p); p.samplersSet = true;
    return true;
  };
  // The background compiles since the last setMap (loadStep: "compiling shaders n/m").
  let compiling = [];
  const compiled = (p) => { if (p.pending) compiling.push(p); return p; };
  // Programs compiled while no map loads (a variant first needed mid-game: the first
  // dynamic light, a lamp's shadows): async (KHR_parallel_shader_compile) or a frame
  // waiting on the driver (stats lateCompiles: frame spikes, tk_e6e1b1f1).
  const lateCompiles = [];
  let initDone = false; // set when the renderer is built (its own first programs aren't late)
  const late = (name, p, ms) => { if (initDone && !loading && !gridStep && lateCompiles.length < 64) lateCompiles.push({ name, async: !!p.pending, ms: Math.round(ms * 10) / 10 }); return p; };
  function variant(lights, shadows, async = true) {
    const key = `${+lights}${+shadows}`;
    if (!variants[key]) {
      const defs = [...(lights ? ["HAS_LIGHTS"] : []), ...(shadows ? ["HAS_LIGHT_SHADOWS"] : [])];
      const t0 = performance.now(), solid = compiled(program(gl, SOLID_VS, solidFS(pal, defs), async ? par : null));
      variants[key] = { defs, maps: {}, solid: late(`solid${key}`, solid, performance.now() - t0) };
    }
    const v = variants[key];
    if (usedKinds && !v.maps[usedKey]) {
      const t0 = performance.now();
      v.maps[usedKey] = compiled(program(gl, MAP_VS, mapFS(pal, look.materials, v.defs, usedKinds), async ? par : null));
      loadMs.compile += performance.now() - t0;
      late(`map${key}`, v.maps[usedKey], performance.now() - t0);
    }
    return { map: v.maps[usedKey] || null, solid: v.solid, defs: v.defs, key: usedKey };
  }
  let mapProg, solidProg;
  const skyProg = program(gl, SKY_VS, skyFS(pal, look.sky));
  const depthProg = program(gl, DEPTH_VS, DEPTH_ONLY_FS);
  const postProg = program(gl, SKY_VS, POST_FS);
  const ID = identity();
  // Texture units: 0 sun shadow map, 1 post source, 2-5 the light grid (lights.js),
  // 6 the lamp shadows' static atlas, 7 their view matrices, 8 the live (players) pool,
  // 9 the dynamic lights' cell masks, 10 their cube shadows, 11 those shadows' matrices,
  // 12 the sun's moments (r_shadow_aa moments; a 1x1 dummy otherwise), 13 its depth copy (pcss).
  const UNITS = { uShadowMap: 0, uLightCells: 2, uLightList: 3, uLightData: 4, uSkyVis: 5, uLShadow: 6, uLSMat: 7, uLShadowDyn: 8, uDynMask: 9, uDynShadow: 10, uDynSMat: 11, uShadowMom: 12, uShadowDepth: 13 };
  function samplers(p) {
    gl.useProgram(p);
    for (const [name, unit] of Object.entries(UNITS)) gl.uniform1i(loc(gl, p, name), unit);
  }
  samplers(skyProg);
  ({ map: mapProg, solid: solidProg } = variant(false, false, false)); // the unlit solid program: always there to fall back to
  ready(solidProg);
  let mapProgKey = null; // the material set mapProg was built for
  let loading = false, loadStart = 0; // a map set, its program not compiled yet (nothing of it drawn)
  const lg = createLightGrid(gl, () => opts.lights, caps, limit, glCheck);
  const inst = createInstanced(gl, pal, { program, loc, samplers });
  let litDefs = [];
  const fl = createDynLights(gl, lg, () => opts.lights, () => !!opts.dynFlood);

  const skyVao = gl.createVertexArray();
  gl.bindVertexArray(skyVao);
  attrib(gl, 0, 2, new Float32Array([-1, -1, 3, -1, -1, 3]));

  const cube = boxMesh([{ min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }], () => 0);
  const cubeVao = gl.createVertexArray();
  gl.bindVertexArray(cubeVao);
  attrib(gl, 0, 3, cube.pos);
  attrib(gl, 1, 3, cube.nrm);
  indexBuf(gl, cube.idx);

  // The shadow casters into a depth pass as one instanced draw over their model matrices
  // (DEPTH_INST_VS, as the WebGPU renderer's depthSolids; tk_9cc620db): one draw call per solid
  // per face cost a pack of cars in moving lights' cube shadows ~2.7 ms CPU and ~4.8 ms GPU.
  // A list's matrices go into the buffer once a frame (a light's six faces share them), appended;
  // full: orphaned and started again (GL keeps the draws already issued on the old storage).
  const depthInstProg = program(gl, DEPTH_INST_VS, DEPTH_ONLY_FS);
  const casterVao = gl.createVertexArray();
  gl.bindVertexArray(casterVao);
  attrib(gl, 0, 3, cube.pos);
  indexBuf(gl, cube.idx);
  const caster = { buf: gl.createBuffer(), cap: 0, used: 0, data: new Float32Array(0), lists: new WeakMap(), frame: 0, draws: 0, solo: 0 };
  gl.bindBuffer(gl.ARRAY_BUFFER, caster.buf);
  for (let i = 1; i <= 4; i++) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); }
  gl.bindVertexArray(null);
  // The list's byte offset in caster.buf this frame (uploaded if it isn't yet).
  function casterMats(list) {
    const hit = caster.lists.get(list);
    if (hit && hit.frame === caster.frame && hit.gen === caster.gen) return hit.off;
    const bytes = list.length * 64;
    gl.bindBuffer(gl.ARRAY_BUFFER, caster.buf);
    if (caster.used + bytes > caster.cap) {
      caster.cap = Math.max(1 << 18, caster.cap, bytes) * 2;
      gl.bufferData(gl.ARRAY_BUFFER, caster.cap, gl.DYNAMIC_DRAW); // orphan: a fresh store
      caster.used = 0; caster.gen = (caster.gen ?? 0) + 1;
    }
    if (caster.data.length < list.length * 16) caster.data = new Float32Array(list.length * 32);
    for (let i = 0; i < list.length; i++) caster.data.set(list[i].m, i * 16);
    const off = caster.used;
    gl.bufferSubData(gl.ARRAY_BUFFER, off, caster.data, 0, list.length * 16);
    caster.used += bytes;
    caster.lists.set(list, { frame: caster.frame, gen: caster.gen, off });
    return off;
  }
  // solids into the bound depth target with vp; leaves depthProg in use (the callers' program).
  function depthCasters(solids, vp) {
    if (!solids.length) return;
    if (opts.instancedCasters === false) { // one draw per solid (testapi gfxOptions: the per-draw cost measured)
      caster.solo += solids.length;
      gl.bindVertexArray(cubeVao);
      for (const sd of solids) {
        gl.uniformMatrix4fv(loc(gl, depthProg, "uModel"), false, sd.m);
        gl.drawElements(gl.TRIANGLES, cube.idx.length, gl.UNSIGNED_INT, 0);
      }
      return;
    }
    const off = casterMats(solids);
    gl.useProgram(depthInstProg);
    gl.uniformMatrix4fv(loc(gl, depthInstProg, "uVP"), false, vp);
    gl.bindVertexArray(casterVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, caster.buf);
    for (let i = 0; i < 4; i++) gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, 64, off + i * 16);
    gl.drawElementsInstanced(gl.TRIANGLES, cube.idx.length, gl.UNSIGNED_INT, 0, solids.length);
    caster.draws++;
    gl.useProgram(depthProg);
  }

  let mapVao = null, mapCount = 0, mapBounds = null, roadTris = 0; // roadTris: the map mesh's road triangles (roadmesh.js)
  // The map's triangles again, sorted into xz columns (engine/meshchunks.js), for the
  // depth passes that need only the geometry near a point (dynamic lights' cube shadows).
  let mapChunks = null, chunkVao = null, chunkBufs = [];
  // The map's cut (content.Map.Cut): the boxes wholly above it come last in the
  // index buffer, and while the eye is above it only the ones below are drawn
  // (an enclosed map seen from outside: its lid off). drawCount: this frame's.
  let mapCut = null, mapCutCount = 0, drawCount = 0;
  let mapFog = null; // the map's own fog (content.Map.Fog: an enclosed map's haze), null: the palette's
  let skyMode = 0; // index of the map's sky in look.skies (content.Map.Sky; 0: the default)
  const fogColor = () => underwater ? WATER_FOG : (mapFog?.color ?? fogCol);
  let waterVols = [], underwater = false; // the map's water volumes; the eye is in one (fog turns to water)
  let vp = null, fov = 1.3, aspect = 1;
  let haze = 1; // the frame's fog scale (f.haze: an overview of a big map looks through the haze)
  // fog: distance fog density (per metre); offscreen previews of a whole map use less.
  // lightDebug: 1 shows the local lights alone (testapi gfxOptions).
  // lights: false renders as before map lights (no local lights, sky everywhere): for A/B benchmarks.
  // lightShadows: how many shadowed local lights get a shadow map (r_light_shadows, 0-4);
  // lightShadowSize: texels per tile (a spot uses one tile, a point light six).
  // lampShadows / lampShadowCount (r_lamp_shadows, r_lamp_shadow_count): which lamps get
  // shadow maps (engine/lightstate.js createLampShadows).
  // dynFlood: dynamic lights flood the light grid (a cell mask each, r_dynflood); then
  // dynShadows of them get a cube shadow (r_dynlight_shadows, 0-4). Without the flood
  // (the default) the MAX_DYN_LIGHTS most important each get one and are lit through it
  // alone; dynShadowSize: texels per cube face.
  const opts = { shadowSize: 2048, shadowQuality: 2, shadowCascades: 1, shadowFilter: 1, shadowAA: 0, maxInFlight: 0, finish: false, gpuTimer: "pass", fog: FOG_DEFAULT, aa: "auto", renderScale: 1, lightShadows: 2, lightShadowSize: 512, lampShadows: "flagged", lampShadowCount: 16, lampShadowFilter: "tent", lights: true, lightDebug: 0, dynShadows: 2, dynShadowSize: 128, dynFlood: false, aaSharp: 0, casingShadows: false };
  const sh = { tex: null, fbos: [], size: 0, layers: 0, base: null, cs: [], vp: null };
  const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  // GPU pass timer (engine/prof.js sections): one TIME_ELAPSED query per pass, back to
  // back (queries can't nest), so the passes add up to the frame. Results arrive a few
  // frames later; at most GPU_FRAMES frames in flight, else that frame goes unmeasured.
  // Only while the profiler is on (cl_showprof, cl_showfps, benches), and as opts.gpuTimer says
  // (engine/gputimer.js): "pass" as above, "frame" one query round the whole frame (ANGLE on
  // Metal: a query per pass split its command buffer, tk_8293f5b9), "off" none.
  const GPU_FRAMES = 6;
  const gt = { pool: [], frames: [], cur: null, open: null, done: 0, disjoint: 0, skipped: 0 }; // done/disjoint/skipped: frames measured / thrown away / not measured (stats)
  function gpuFrameBegin() {
    const on = timer && prof.on && opts.gpuTimer !== "off";
    gt.cur = on && gt.frames.length < GPU_FRAMES ? { at: prof.now(), root: prof.cur(), parts: [], whole: null } : null;
    if (on && !gt.cur) gt.skipped++;
    if (gt.cur && opts.gpuTimer === "frame") {
      gt.cur.whole = gt.pool.pop() || gl.createQuery();
      gl.beginQuery(timer.TIME_ELAPSED_EXT, gt.cur.whole);
      gt.open = gt.cur.whole;
    }
  }
  function gpuPass(node) { // what follows, up to the next pass, is this section's
    if (!gt.cur || gt.cur.whole) return;
    gpuStop();
    const q = gt.pool.pop() || gl.createQuery();
    gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
    gt.open = q; gt.cur.parts.push(node, q);
  }
  function gpuStop() { if (gt.open) { gl.endQuery(timer.TIME_ELAPSED_EXT); gt.open = null; } }
  function gpuFrameEnd() {
    gpuStop();
    if (gt.cur?.parts.length || gt.cur?.whole) gt.frames.push(gt.cur);
    gt.cur = null;
  }
  // A section of the frame: CPU time (prof) and, from here to the next one, GPU time.
  const passNodes = {}; // name -> prof node (stats readouts)
  function pass(name) {
    prof.begin(name);
    const n = prof.cur();
    if (n) { passNodes[name] = n; gpuPass(n); }
  }
  const passEnd = () => prof.end();
  const cpuOf = (name) => passNodes[name]?.ema ?? 0, gpuOf = (name) => passNodes[name]?.gpuEma ?? null;
  // GPU fences, one per frame: frames in flight and latch -> GPU-done latency.
  const fences = [];
  const lat = { latchToGpu: null, submitToGpu: null, skipped: 0 };
  const ema = (old, v) => (old == null ? v : old * 0.9 + v * 0.1);

  function pollFences() {
    const now = performance.now();
    while (fences.length) {
      const r = gl.clientWaitSync(fences[0].s, 0, 0);
      if (r !== gl.ALREADY_SIGNALED && r !== gl.CONDITION_SATISFIED) break;
      const f = fences.shift();
      gl.deleteSync(f.s);
      if (f.latch != null) lat.latchToGpu = ema(lat.latchToGpu, now - f.latch);
      lat.submitToGpu = ema(lat.submitToGpu, now - f.t);
    }
    return fences.length;
  }
  // Whether a new frame may be queued now (the frames-in-flight limit).
  function canRender() {
    if (!opts.maxInFlight) return true;
    const ok = pollFences() < opts.maxInFlight;
    if (!ok) lat.skipped++;
    return ok;
  }
  // What the browser actually granted, and which GPU.
  // What the context got. Read once: getParameter is a synchronous round trip
  // to the GPU process (it waits for the frames in flight: ~0.1-0.2 s a call
  // under SwiftShader), and none of it changes for the context's life.
  let infoCache = null;
  function info() {
    if (infoCache) return infoCache;
    const a = gl.getContextAttributes() || {};
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    infoCache = {
      desynchronized: !!a.desynchronized, powerPreference: a.powerPreference || "default",
      gpu: String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER)), timerQuery: !!timer,
      antialias: !!a.antialias, msaaSamples: msaaSamples(),
      caps, // engine/glcaps.js: limits, float targets, precision
    };
    return infoCache;
  }

  function setOptions(o) { Object.assign(opts, o); if ("countCalls" in o) countCalls(!!o.countCalls); lamps.select({ mode: opts.lampShadows, n: opts.lampShadowCount, filter: opts.lampShadowFilter === "tent" }); }

  // Sample counts the GPU can do for an RGBA8 renderbuffer (descending), read once.
  let samplesCache = null;
  function msaaSamples() {
    if (!samplesCache) {
      try { samplesCache = [...(gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA8, gl.SAMPLES) || [])]; } catch { samplesCache = []; }
    }
    return samplesCache;
  }
  let granted = null; // the canvas's own MSAA, read once
  function plan() {
    if (granted == null) granted = !!(gl.getContextAttributes() || {}).antialias;
    return aaPlan(opts.aa, { builtin: granted, samples: msaaSamples() }, opts.renderScale);
  }

  // The offscreen target (any AA mode but the direct one): a colour texture + depth, and a
  // multisampled colour + depth pair in front of it when MSAA is on (blit-resolved into the texture).
  const tg = { w: 0, h: 0, samples: -1, fbo: null, tex: null, depth: null, msFbo: null, msColor: null, msDepth: null };
  function ensureTarget(w, h, samples) {
    if (tg.w === w && tg.h === h && tg.samples === samples) return;
    for (const r of [tg.depth, tg.msColor, tg.msDepth]) if (r) gl.deleteRenderbuffer(r);
    for (const f of [tg.fbo, tg.msFbo]) if (f) gl.deleteFramebuffer(f);
    if (tg.tex) gl.deleteTexture(tg.tex);
    const rb = (fmt, n) => {
      const r = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, r);
      if (n) gl.renderbufferStorageMultisample(gl.RENDERBUFFER, n, fmt, w, h);
      else gl.renderbufferStorage(gl.RENDERBUFFER, fmt, w, h);
      return r;
    };
    // Set up on a unit no lit shader samples, so the frame's unit 0 (the sun shadow map) stays
    // bound: tg.tex left on it made this frame's map and solid draws sample their own target
    // (a feedback loop GL drops them for), so the first frame after a resize or AA change drew sky only.
    gl.activeTexture(gl.TEXTURE15);
    tg.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tg.tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    tg.fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, tg.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tg.tex, 0);
    tg.depth = samples ? null : rb(gl.DEPTH_COMPONENT24, 0);
    if (tg.depth) gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, tg.depth);
    tg.msFbo = tg.msColor = tg.msDepth = null;
    if (samples) {
      tg.msColor = rb(gl.RGBA8, samples);
      tg.msDepth = rb(gl.DEPTH_COMPONENT24, samples);
      tg.msFbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, tg.msFbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, tg.msColor);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, tg.msDepth);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    Object.assign(tg, { w, h, samples });
  }
  function freeTarget() {
    if (!tg.fbo) return;
    for (const r of [tg.depth, tg.msColor, tg.msDepth]) if (r) gl.deleteRenderbuffer(r);
    for (const f of [tg.fbo, tg.msFbo]) if (f) gl.deleteFramebuffer(f);
    gl.deleteTexture(tg.tex);
    Object.assign(tg, { w: 0, h: 0, samples: -1, fbo: null, tex: null, depth: null, msFbo: null, msColor: null, msDepth: null });
  }

  // The sun's depth maps: a layer per cascade (engine/shadowfit.js), each shadowSize².
  function ensureShadowMap() {
    // Inside the GPU's limits (a phone's can be 4096 or 2048): a smaller map rather than none.
    const size = Math.min(opts.shadowSize, caps.maxTexture), layers = Math.min(clampCascades(opts.shadowCascades), caps.maxLayers);
    if (size < opts.shadowSize) limit(`sun shadow map ${opts.shadowSize}² > MAX_TEXTURE_SIZE: ${size}²`);
    if (sh.size === size && sh.layers === layers) return;
    if (sh.tex) { gl.deleteTexture(sh.tex); for (const f of sh.fbos) gl.deleteFramebuffer(f); }
    sh.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, sh.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, size, size, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    sh.fbos = [];
    for (let i = 0; i < layers; i++) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, sh.tex, 0, i);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      sh.fbos.push(fb);
      if (i === layers - 1) glCheck("sun shadow map");
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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
    gl.viewport(0, 0, sh.size, sh.size);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2.0);
    gl.useProgram(depthProg);
    const casters = solids.filter((s) => !(s.emit >= 1 || s.alpha < 1)); // glowing debug lines, muzzle flashes, puffs, see-through (a ghost): no shadow
    sh.cs.forEach((c, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, sh.fbos[i]);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(loc(gl, depthProg, "uVP"), false, c.vp);
      gl.uniformMatrix4fv(loc(gl, depthProg, "uModel"), false, ID);
      gl.bindVertexArray(mapVao);
      gl.drawElements(gl.TRIANGLES, drawCount, gl.UNSIGNED_INT, 0);
      depthCasters(casters, c.vp);
      if (casings && inst.drawDepth(casings, c.vp, null, [sun[0], sun[1], sun[2], sunPull(c.texel, sh.cs[sh.cs.length - 1].texel, opts.shadowQuality, opts.shadowFilter | 0)])) gl.useProgram(depthProg);
    });
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ---- the sun's moments (r_shadow_aa moments: engine/shadowmoments.js) ----
  // An RGBA16F array like the depth map (a layer per cascade), a scratch layer for the
  // horizontal pass; made on first use. Without EXT_color_buffer_float: none (the filter).
  const mom = { tex: null, tmp: null, tmpFbo: null, fbos: [], size: 0, layers: 0, h: null, v: null, noCmp: null, dummy: null, on: false, ext: undefined };
  function momDummy() {
    if (!mom.dummy) {
      mom.dummy = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, mom.dummy);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, 1, 1, 1);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    }
    return mom.dummy;
  }
  const noCmp = () => { // a sampler reading the depth map as numbers (its texture compares)
    if (!mom.noCmp) {
      mom.noCmp = gl.createSampler();
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_COMPARE_MODE, gl.NONE]]) gl.samplerParameteri(mom.noCmp, k, v);
    }
    return mom.noCmp;
  };
  const floatTargets = (what) => {
    if (mom.ext === undefined) mom.ext = !!gl.getExtension("EXT_color_buffer_float");
    if (!mom.ext) limit(`r_shadow_aa ${what}: no EXT_color_buffer_float (float render targets): the filter instead`);
    return mom.ext;
  };
  // ---- the sun's depth copy (r_shadow_aa pcss: engine/shadowpcss.js), half size ----
  const pc = { tex: null, fbos: [], size: 0, layers: 0, prog: null, on: false };
  function ensurePcss() {
    if (!floatTargets("pcss")) return false;
    const size = pcssSize(sh.size);
    if (pc.size === size && pc.layers === sh.layers) return true;
    if (pc.tex) { gl.deleteTexture(pc.tex); for (const f of pc.fbos) gl.deleteFramebuffer(f); }
    pc.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pc.tex);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, size, size, sh.layers);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, v);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    pc.fbos = [];
    for (let i = 0; i < sh.layers; i++) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, pc.tex, 0, i);
      pc.fbos.push(fb);
    }
    glCheck("sun shadow depth copy");
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    pc.prog ||= program(gl, SKY_VS, PCSS_MIN_FS);
    pc.size = size; pc.layers = sh.layers;
    return true;
  }
  function pcssPass() {
    pc.on = ensurePcss();
    if (!pc.on) return;
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, pc.size, pc.size);
    gl.bindVertexArray(skyVao);
    gl.useProgram(pc.prog);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, sh.tex);
    gl.bindSampler(1, noCmp());
    gl.uniform1i(loc(gl, pc.prog, "uDepth"), 1);
    sh.cs.forEach((c, i) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, pc.fbos[i]);
      gl.uniform1i(loc(gl, pc.prog, "uLayer"), i);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    });
    gl.bindSampler(1, null);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DEPTH_TEST);
  }
  function ensureMoments() {
    if (!floatTargets("moments")) return false;
    if (mom.size === sh.size && mom.layers === sh.layers) return true;
    if (mom.tex) { gl.deleteTexture(mom.tex); gl.deleteTexture(mom.tmp); gl.deleteFramebuffer(mom.tmpFbo); for (const f of mom.fbos) gl.deleteFramebuffer(f); }
    const tex = (target) => {
      const t = gl.createTexture();
      gl.bindTexture(target, t);
      if (target === gl.TEXTURE_2D_ARRAY) gl.texStorage3D(target, 1, gl.RGBA16F, sh.size, sh.size, sh.layers);
      else gl.texStorage2D(target, 1, gl.RGBA16F, sh.size, sh.size);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(target, k, v);
      gl.bindTexture(target, null);
      return t;
    };
    mom.tex = tex(gl.TEXTURE_2D_ARRAY);
    mom.tmp = tex(gl.TEXTURE_2D);
    mom.tmpFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, mom.tmpFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, mom.tmp, 0);
    mom.fbos = [];
    for (let i = 0; i < sh.layers; i++) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, mom.tex, 0, i);
      mom.fbos.push(fb);
    }
    glCheck("sun shadow moments");
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!mom.h) {
      mom.h = program(gl, SKY_VS, MOM_H_FS);
      mom.v = program(gl, SKY_VS, MOM_V_FS);
    }
    mom.size = sh.size; mom.layers = sh.layers;
    return true;
  }
  // After shadowPass: each cascade's moments, blurred (two passes a cascade).
  function momentsPass() {
    mom.on = ensureMoments();
    if (!mom.on) return;
    const texel = sh.cs.map((c) => c.texel);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.viewport(0, 0, mom.size, mom.size);
    gl.bindVertexArray(skyVao);
    gl.activeTexture(gl.TEXTURE1);
    sh.cs.forEach((c, i) => {
      const r = momRadius(texel, i), w = momWeights(r);
      gl.bindFramebuffer(gl.FRAMEBUFFER, mom.tmpFbo);
      gl.useProgram(mom.h);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, sh.tex);
      gl.bindSampler(1, noCmp());
      gl.uniform1i(loc(gl, mom.h, "uDepth"), 1);
      gl.uniform1i(loc(gl, mom.h, "uLayer"), i);
      gl.uniform1i(loc(gl, mom.h, "uR"), r);
      gl.uniform1fv(loc(gl, mom.h, "uW[0]"), w);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindSampler(1, null);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, mom.fbos[i]);
      gl.useProgram(mom.v);
      gl.bindTexture(gl.TEXTURE_2D, mom.tmp);
      gl.uniform1i(loc(gl, mom.v, "uSrc"), 1);
      gl.uniform1i(loc(gl, mom.v, "uR"), r);
      gl.uniform1fv(loc(gl, mom.v, "uW[0]"), w);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, null);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DEPTH_TEST);
  }

  // ---- depth tiles (lamp shadows: engine/lightstate.js createLampShadows) ----
  const MAX_BLOBS = 8;
  let blobs = { n: 0, data: new Float32Array(MAX_BLOBS * 4) };
  function depthTex(w, h, compare) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT16, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, compare ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, compare ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (compare) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    }
    return t;
  }
  function depthFbo(t) {
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    return f;
  }
  // map: true draws the whole map, an array of [offset, count, ...] ranges of the
  // column-sorted copy (chunkRanges) only those; either clears the tile first.
  function drawDepth(fbo, vp, x, y, size, map, solids) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(x, y, size, size);
    gl.uniformMatrix4fv(loc(gl, depthProg, "uVP"), false, vp);
    if (map) {
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(x, y, size, size);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.disable(gl.SCISSOR_TEST);
      gl.uniformMatrix4fv(loc(gl, depthProg, "uModel"), false, ID);
      if (Array.isArray(map)) {
        gl.bindVertexArray(chunkVao);
        for (let k = 0; k < map.length; k += 2) gl.drawElements(gl.TRIANGLES, map[k + 1], gl.UNSIGNED_INT, map[k] * 4);
      } else {
        gl.bindVertexArray(mapVao);
        gl.drawElements(gl.TRIANGLES, mapCount, gl.UNSIGNED_INT, 0);
      }
    }
    if (solids?.length) depthCasters(solids, vp);
  }
  // ---- shadowed lamps: engine/lightstate.js createLampShadows decides, these draw ----
  const lsd = { stat: null, statFbo: null, matTex: null, dyn: null, dynFbo: null, dummy: depthTex(1, 1, true) };
  const lamps = createLampShadows({
    maxSize: caps.maxTexture,
    alloc(lay) {
      lsd.stat = depthTex(lay.width, lay.height, true);
      lsd.statFbo = depthFbo(lsd.stat);
      lsd.matTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, lsd.matTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 5, lay.tiles, 0, gl.RGBA, gl.FLOAT, new Float32Array(lay.tiles * 20));
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      glCheck("lamp shadow atlas");
    },
    allocPool(cols, rows, T) {
      if (lsd.dyn) { gl.deleteTexture(lsd.dyn); gl.deleteFramebuffer(lsd.dynFbo); lsd.dyn = lsd.dynFbo = null; }
      if (!cols) return;
      lsd.dyn = depthTex(cols * T, rows * T, true);
      lsd.dynFbo = depthFbo(lsd.dyn);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    },
    free() {
      for (const t of [lsd.stat, lsd.matTex, lsd.dyn]) if (t) gl.deleteTexture(t);
      for (const f of [lsd.statFbo, lsd.dynFbo]) if (f) gl.deleteFramebuffer(f);
      Object.assign(lsd, { stat: null, statFbo: null, matTex: null, dyn: null, dynFbo: null });
    },
    begin() {
      gl.useProgram(depthProg);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(2.0, 4.0);
    },
    end() { gl.disable(gl.POLYGON_OFFSET_FILL); gl.bindFramebuffer(gl.FRAMEBUFFER, null); },
    bake(vp, x, y, size, casings, cull, texel) {
      drawDepth(lsd.statFbo, vp, x, y, size, true, null);
      if (casings && inst.drawDepth(casings, vp, cull, pointPull(texel))) gl.useProgram(depthProg);
    },
    copy(sx, sy, dx, dy, T) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, lsd.statFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, lsd.dynFbo);
      gl.blitFramebuffer(sx, sy, sx + T, sy + T, dx, dy, dx + T, dy + T, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    },
    casters: (vp, x, y, size, solids) => drawDepth(lsd.dynFbo, vp, x, y, size, false, solids),
    mats(m, base, count) {
      gl.bindTexture(gl.TEXTURE_2D, lsd.matTex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, base, 5, count, gl.RGBA, gl.FLOAT, m, base * 20);
    },
  }, lg);
  // ---- cube shadows for dynamic lights ----
  // The most important dynamic lights (engine/dynlights.js planShadows) get 6 faces of
  // dynShadowSize^2 in one atlas (a row per slot): the map's columns within the light's
  // range (meshchunks.js: a few draws a face) and the solids near it, rendered when the
  // light starts (and every frame for long-lived lights). Without the flood
  // (opts.dynFlood) that is all that lights them: MAX_DYN_LIGHTS slots, and a light
  // without one isn't drawn. With it, dynShadows slots and every light keeps its cell mask.
  const ds = { tex: null, fbo: null, matTex: null, mats: null, size: 0, cap: 0, renders: 0, draws: 0, ranges: [] };
  function ensureDynShadows(n, size) {
    if (ds.cap === n && ds.size === size) return;
    fl.replan(); // the atlas is new: the lights lit now pick (and render) their slots again
    if (ds.tex) { gl.deleteTexture(ds.tex); gl.deleteFramebuffer(ds.fbo); gl.deleteTexture(ds.matTex); }
    Object.assign(ds, { tex: null, fbo: null, matTex: null, mats: null, cap: n, size });
    if (!n) return;
    ds.tex = depthTex(6 * size, n * size, true);
    ds.fbo = depthFbo(ds.tex);
    ds.mats = new Float32Array(n * 6 * 20);
    ds.matTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, ds.matTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 5, n * 6, 0, gl.RGBA, gl.FLOAT, ds.mats);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function dynShadowPass(solids, casings) {
    ds.frameDraws = 0; // the last frame's draw calls in it (stats dynShadowFrameDraws: the per-draw cost, against WebGPU's)
    if (!fl.lit()) return; // nothing lit: no atlas either (r_muzzle_light 0 never allocates one)
    const n = !mapVao || !opts.lights ? 0 : opts.dynFlood ? Math.max(0, Math.min(4, opts.dynShadows | 0)) : MAX_DYN_LIGHTS;
    ensureDynShadows(n, opts.dynShadowSize | 0 || 128);
    const onScreen = (l) => !vp || sphereInFrustum(vp, l.pos, l.range * 0.5);
    const jobs = fl.plan(n, onScreen);
    if (!jobs.length) return;
    const S = ds.size;
    gl.useProgram(depthProg);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(2.0, 4.0);
    for (const { light } of jobs) {
      const l = { kind: "point", pos: light.pos, range: light.range }, s = light.sh;
      const casters = dynCasters(l, solids); // not the solids the light sits in (the shooter's own gun)
      const map = mapChunks ? chunkRanges(mapChunks, l.pos, l.range, ds.ranges) : true;
      shadowViews(l, S).forEach((v, f) => {
        ds.mats.set(v.vp, (s * 6 + f) * 20);
        ds.mats[(s * 6 + f) * 20 + 16] = v.texel;
        drawDepth(ds.fbo, v.vp, f * S, s * S, S, map, casters);
        ds.draws += map === true ? 1 : map.length / 2;
        const n = (map === true ? 1 : map.length / 2) + (!casters.length ? 0 : opts.instancedCasters === false ? casters.length : 1); // the map, the solids (the clear is no draw here)
        ds.frameDraws += n; ds.drawsTotal = (ds.drawsTotal ?? 0) + n;
        if (casings && inst.drawDepth(casings, v.vp, [l.pos[0], l.pos[1], l.pos[2], l.range], pointPull(v.texel))) gl.useProgram(depthProg);
      });
      ds.renders++;
    }
    gl.bindTexture(gl.TEXTURE_2D, ds.matTex);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 5, ds.cap * 6, gl.RGBA, gl.FLOAT, ds.mats);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }
  function lightShadowUniforms(p) {
    const v = lamps.uniformValues();
    gl.uniform1i(loc(gl, p, "uLSOn"), v.uLSOn);
    if (!lamps.has()) return;
    gl.uniform1f(loc(gl, p, "uLSTile"), v.uLSTile);
    gl.uniform2f(loc(gl, p, "uLSAtlas"), ...v.uLSAtlas);
    gl.uniform1i(loc(gl, p, "uLSCols"), v.uLSCols);
    gl.uniform1i(loc(gl, p, "uLSFilter"), v.uLSFilter);
    gl.uniform2f(loc(gl, p, "uLDAtlas"), ...v.uLDAtlas);
    gl.uniform1i(loc(gl, p, "uLDCols"), v.uLDCols);
  }

  // Reads the GPU times that are in (frames come back in order); returns how many frames are still out.
  function pollTimers() {
    pollTimersIn();
    return gt.frames.length;
  }
  function pollTimersIn() {
    if (!timer || !gt.frames.length) return;
    const recycle = (f) => { for (let i = 1; i < f.parts.length; i += 2) gt.pool.push(f.parts[i]); if (f.whole) gt.pool.push(f.whole); };
    if (gl.getParameter(timer.GPU_DISJOINT_EXT)) { gt.disjoint += gt.frames.length; gt.frames.forEach(recycle); gt.frames.length = 0; return; } // timings invalid
    while (gt.frames.length) {
      const f = gt.frames[0], parts = f.parts;
      if (!gl.getQueryParameter(f.whole || parts[parts.length - 1], gl.QUERY_RESULT_AVAILABLE)) break; // in order: the last done means all are
      let total = f.whole ? gl.getQueryParameter(f.whole, gl.QUERY_RESULT) / 1e6 : 0; // "frame": the whole frame, no passes
      for (let i = 0; i < parts.length; i += 2) {
        const ms = gl.getQueryParameter(parts[i + 1], gl.QUERY_RESULT) / 1e6;
        total += ms;
        prof.gpuSample(parts[i], ms, f.at);
      }
      prof.gpuSample(f.root, total, f.at);
      prof.gpuFrameSample(total, f.at);
      recycle(f);
      gt.frames.shift();
      gt.done++;
    }
  }

  // Costs and queue state for the perf overlay.
  function stats() {
    const q = mapVao ? opts.shadowQuality : 0;
    return {
      shadowQuality: q, shadowSize: sh.size, shadowCascades: q ? sh.cs.length : 0, shadowFilter: opts.shadowFilter | 0, shadowAA: mom.on || pc.on ? opts.shadowAA | 0 : 0, shadowTexelsCm: q ? sh.cs.map((c) => +(c.texel * 100).toFixed(2)) : [], shadowCpuMs: q ? cpuOf("shadow") : 0, shadowGpuMs: q ? gpuOf("shadow") : null,
      mapPrograms: Object.values(variants).reduce((n, v) => n + Object.keys(v.maps).length, 0), lightGridBuilds: mapBuilds, roadTris, lateCompiles: [...lateCompiles],
      drawn, aa: lastPlan.label, renderScale: lastPlan.scale, target: lastPlan.direct ? null : [tg.w, tg.h],
      gpuFrameMs: prof.gpuFrameEma, gpuTimer: timer ? { done: gt.done, pending: gt.frames.length, disjoint: gt.disjoint, skipped: gt.skipped } : null, gpuTimerMode: timer ? opts.gpuTimer : null, inFlight: fences.length, maxInFlight: opts.maxInFlight, finish: opts.finish,
      latchToGpuMs: lat.latchToGpu, submitToGpuMs: lat.submitToGpu, skipped: lat.skipped,
      ...lg.stats(), ...fl.stats(),
      dynShadows: fl.shadowed(), dynShadowBudget: ds.cap, dynShadowRenders: ds.renders, dynShadowMapDraws: ds.draws, dynShadowFrameDraws: ds.frameDraws ?? 0, dynShadowDrawsTotal: ds.drawsTotal ?? 0, casterDraws: { instanced: caster.draws, perSolid: caster.solo }, skipPass: opts.skipPass || "off",
      glCalls: calls.on ? { frames: calls.frames, perFrame: Object.fromEntries(Object.entries(calls.n).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(v / Math.max(1, calls.frames))])) } : null, dynFlood: !!opts.dynFlood, dynShadowSize: ds.size, dynShadowCpuMs: cpuOf("dynshadow"), dynShadowGpuMs: gpuOf("dynshadow"),
      marks: inst.stats(), // {decals, bits, draws, depthDraws, depthCasings: the casings' shadow draws}
      casingShadows: !!opts.casingShadows, // r_casing_shadows
      lampShadowProgram: litDefs.includes("HAS_LIGHT_SHADOWS"), // the lamps' shadows are in the program drawing now (it compiles in the background)
      beltSteps: belts.steps, // moving escalator steps drawn last frame
      mapLoadMs: { ...loadMs }, // the last map load: mesh, light grid, shadow setup, shader compiles
      glErrors: [...glErrors], limits: [...limits], // GL errors seen at allocations; limits worked around (engine/glcaps.js)
      contextLost: gl.isContextLost(),
      mapLoading: loading || !!gridStep, // the map's program is still compiling: the map isn't drawn yet
      // Lamp shadows: static tiles baked / to bake, their size, live ones (players drawn in) / budget.
      ...lamps.stats(cpuOf("lamps"), gpuOf("lamps")),
    };
  }

  // preview: a one-shot still (map thumbnails) with no lamp lighting, no
  // indoor sky grid and one all-materials shader shared by every map, so a
  // thumbnail costs a draw, not a light-grid build and a shader compile
  // (each preview froze the page for ~1 s).
  let mapBuilds = 0;

  // Moving solids (engine/movers.js: escalator treads): a few hundred vertices
  // rebuilt each frame from the movers at time t (our own command clock, so
  // what we stand on is what we see) and drawn with the map's program, so they
  // have their material, lights and shadows received like any map box.
  const belts = { movers: [], vao: null, bufs: null, count: 0, steps: 0, hidden: undefined };
  function drawBelts(t) {
    if (!belts.movers.length) { belts.steps = 0; return; }
    const steps = drawnMoverParts(belts.movers, t);
    const m = boxMesh(steps, (b) => kindIndex[b.kind] ?? -1, belts.hidden);
    if (!belts.vao) {
      belts.vao = gl.createVertexArray();
      gl.bindVertexArray(belts.vao);
      belts.bufs = [3, 3, 4, 1, 3].map((size, i) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, size, gl.FLOAT, false, 0, 0);
        return b;
      });
      belts.idx = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, belts.idx);
    }
    gl.bindVertexArray(belts.vao);
    [m.pos, m.nrm, m.face, m.kind, m.org].forEach((d, i) => { gl.bindBuffer(gl.ARRAY_BUFFER, belts.bufs[i]); gl.bufferData(gl.ARRAY_BUFFER, d, gl.DYNAMIC_DRAW); });
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.DYNAMIC_DRAW);
    gl.drawElements(gl.TRIANGLES, m.idx.length, gl.UNSIGNED_INT, 0);
    belts.steps = steps.length;
  }
  function setMap(map, { preview = false } = {}) {
    const unknown = new Set(), t0 = performance.now();
    if (!preview) Object.assign(loadMs, { mesh: 0, lights: 0, shadows: 0, compile: 0, ready: 0 });
    loading = true; loadStart = t0;
    if (!preview) compiling = [];
    // The static treads the movers replace aren't drawn: the movers are (drawBelts).
    const movers = preview ? [] : map.movers || [];
    belts.hidden = undersideHidden(map.boxes); // the undersides that rest on other boxes (not built)
    // Water volumes (map.water): a thin slab at each one's surface, drawn from above and below.
    waterVols = preview ? [] : map.water || [];
    const surfaces = waterVols.map((w) => ({ min: [w.min[0], w.max[1] - 0.02, w.min[2]], max: [...w.max], kind: "water" }));
    let solids = movers.length ? map.boxes.filter((b) => !replacedByMover(b, movers)) : map.boxes;
    mapCut = map.cut ?? null;
    const { below, lid } = splitCut(solids, mapCut);
    solids = below;
    const kindOf = (b) => {
      if (b.kind in kindIndex) return kindIndex[b.kind];
      unknown.add(b.kind);
      return -1; // magenta: the shader's fallback
    };
    // The roads' hulls (engine/roadmesh.js) with the boxes, before a cut's lid (the cut hides only the lid).
    const hulls = roadHulls(map); // previews too: a stunt track is its roads
    const rm = roadMesh(hulls, (h) => kindOf({ kind: h.mat }));
    roadTris = rm.idx.length / 3;
    const under = joinMesh(boxMesh([...solids, ...surfaces], kindOf, belts.hidden), rm);
    mapCutCount = lid.length ? under.idx.length : 0;
    const m = lid.length ? joinMesh(under, boxMesh(lid, kindOf, belts.hidden)) : under;
    belts.movers = movers;
    if (unknown.size) console.warn(`map uses unknown materials: ${[...unknown].join(", ")}`);
    usedKinds = preview ? new Set(Object.values(kindIndex)) : new Set([...map.boxes, ...surfaces, ...hulls.map((h) => ({ kind: h.mat })), ...movers.map((m) => ({ kind: m.mat }))].map((b) => kindIndex[b.kind]).filter((i) => i != null));
    usedKey = preview ? "all" : [...usedKinds].sort((a, b) => a - b).join(",");
    if (mapVao) gl.deleteVertexArray(mapVao);
    mapVao = gl.createVertexArray();
    gl.bindVertexArray(mapVao);
    attrib(gl, 0, 3, m.pos);
    attrib(gl, 1, 3, m.nrm);
    attrib(gl, 2, 4, m.face);
    attrib(gl, 3, 1, m.kind);
    indexBuf(gl, m.idx);
    mapCount = m.idx.length;
    if (chunkVao) { gl.deleteVertexArray(chunkVao); chunkBufs.forEach((b) => gl.deleteBuffer(b)); chunkVao = null; chunkBufs = []; }
    mapChunks = preview ? null : chunkMesh(m.pos, m.idx);
    if (mapChunks) {
      chunkVao = gl.createVertexArray();
      gl.bindVertexArray(chunkVao);
      chunkBufs = [gl.createBuffer(), gl.createBuffer()];
      gl.bindBuffer(gl.ARRAY_BUFFER, chunkBufs[0]);
      gl.bufferData(gl.ARRAY_BUFFER, m.pos, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, chunkBufs[1]);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mapChunks.idx, gl.STATIC_DRAW);
    }
    drawCount = mapCount;
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (const b of map.boxes) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], b.min[a]); mx[a] = Math.max(mx[a], b.max[a]); }
    mx[1] = Math.max(mx[1], mn[1] + 1) + 4; // headroom for players above the tallest box
    mapBounds = [mn, mx];
    mapFog = map.fog ?? null;
    skyMode = Math.max(0, (look.skies ?? [""]).indexOf(map.sky ?? "")); // the map's sky (look.skies names them; the shader branches on uSkyMode)
    sh.vp = sh.base = null;
    const t1 = performance.now();
    if (preview || ctx.syncLoad) {
      lg.set(preview ? { boxes: [], lights: [] } : map, opts);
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
  let gridStep = null; // the light grid's build while it runs in the worker: {step, frac}
  function gridDone(t0, t1, preview) {
    fl.reset();
    if (!preview) mapBuilds++;
    const t2 = performance.now();
    lamps.setup(lg.lights());
    if (!preview) Object.assign(loadMs, { mesh: loadMs.mesh || t1 - t0, lights: t2 - t1, shadows: performance.now() - t2 });
  }
  // How far the last setMap is: null when its map is drawn; else the step
  // ("lights": the grid in the worker, frac 0..1 over its parts; "shaders":
  // compiling) for the loading screen.
  const GRID_STEPS = { grid: [0, 0.15], sky: [0.15, 0.2], lights: [0.35, 0.55], zones: [0.9, 0.1] };
  function loadStep() {
    if (gridStep) { const [a, w] = GRID_STEPS[gridStep.step] || [0, 0]; return { step: "lights", frac: Math.min(1, a + w * gridStep.frac) }; }
    // A lockstep test page draws only for a snapshot, which waits for the
    // compile itself (testapi mapReady): its load is done without it.
    if (!loading || ctx.syncLoad) return null;
    const done = compiling.filter((p) => !p.pending || gl.getProgramParameter(p, p.pending.par.COMPLETION_STATUS_KHR)).length;
    return { step: "shaders", frac: done / Math.max(compiling.length, 1), done, total: compiling.length };
  }

  function resize() {
    if (ctx.fixedSize) { aspect = canvas.width / Math.max(canvas.height, 1); return; } // offscreen: the caller sizes it
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.floor(canvas.clientWidth * dpr), h = Math.floor(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    aspect = w / Math.max(h, 1);
  }

  function common(p, eye, time) {
    gl.useProgram(p);
    u3(gl, p, "uEye", eye);
    u3(gl, p, "uSun", sun);
    u3(gl, p, "uFog", fogColor());
    // a map's own density scales with the fog option as the default does (previews use less)
    gl.uniform1f(loc(gl, p, "uFogK"), underwater ? 0.15 : haze * (mapFog ? mapFog.density * opts.fog / FOG_DEFAULT : fogFor(opts.fog, mapBounds)));
    gl.uniform1f(loc(gl, p, "uTime"), time);
    gl.uniform1f(loc(gl, p, "uAaSharp"), opts.aaSharp || 0);
    lg.uniforms(p);
    fl.uniforms(p);
    gl.uniform1f(loc(gl, p, "uDSTile"), ds.size || 1);
    gl.uniform2f(loc(gl, p, "uDSAtlas"), ds.size * 6 || 1, ds.size * ds.cap || 1);
    lightShadowUniforms(p);
    gl.uniform1i(loc(gl, p, "uLightDebug"), opts.lightDebug | 0);
    gl.uniform1i(loc(gl, p, "uBlobN"), blobs.n);
    if (blobs.n) gl.uniform4fv(loc(gl, p, "uBlobs[0]"), blobs.data);
    const q = sh.vp && mapVao ? opts.shadowQuality : 0;
    gl.uniform1i(loc(gl, p, "uShadowQ"), q);
    if (q) {
      const u = cascadeUniforms(sh.cs);
      gl.uniformMatrix4fv(loc(gl, p, "uShadowVP"), false, sh.vp);
      gl.uniform4fv(loc(gl, p, "uShadowTexel"), u.texel);
      gl.uniform4fv(loc(gl, p, "uShadowXf[0]"), u.xf);
      gl.uniform1i(loc(gl, p, "uShadowN"), u.n);
      gl.uniform1i(loc(gl, p, "uShadowFilter"), opts.shadowFilter | 0);
    }
    gl.uniform1i(loc(gl, p, "uShadowAA"), q > 1 && (mom.on || pc.on) ? opts.shadowAA | 0 : 0);
    if (pc.on) gl.uniform1f(loc(gl, p, "uShadowRange"), sh.base.f - sh.base.n);
  }

  // drawSolids: the opaque ones, then the see-through ones (alpha < 1: a
  // race's ghost) blended over them, depth tested but not written.
  function drawSolids(list) {
    let clear = 0;
    gl.uniform1f(loc(gl, solidProg, "uAlpha"), 1);
    for (const s of list) {
      if (s.alpha < 1) { clear++; continue; }
      drawSolid(s);
    }
    if (!clear) return;
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const s of list) {
      if (!(s.alpha < 1)) continue;
      gl.uniform1f(loc(gl, solidProg, "uAlpha"), Math.max(0, s.alpha));
      drawSolid(s);
    }
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }
  function drawSolid(s) {
    gl.uniformMatrix4fv(loc(gl, solidProg, "uModel"), false, s.m);
    u3(gl, solidProg, "uColor", s.color);
    gl.uniform1f(loc(gl, solidProg, "uEmit"), s.emit || 0);
    gl.drawElements(gl.TRIANGLES, cube.idx.length, gl.UNSIGNED_INT, 0);
  }

  // f: {eye, yaw, pitch, frame? (the view's own frame: engine/gravity.js), time, fov?, latch? (performance.now() when input was sampled),
  //     solids: [{m, color, emit, alpha? (< 1: see-through, drawn last)}], overlay: [...] drawn on top (viewmodel),
  //     marks?: {decals, bits, kinds}: instanced batches (engine/instanced.js), one draw each,
  //     moverTime?: seconds on the movers' clock (our predicted command time); default time}
  let lastPlan = { label: "auto", scale: 1, direct: true }, drawn = 0; // drawn: frames rendered on the GPU (stats)
  // The wanted variant once its programs are compiled; until then the last one
  // ready (the map program only for the same material set: none right after a
  // map change, while the loading screen is up).
  function pickPrograms() {
    const want = variant(opts.lights && lg.lights().length > 0, opts.lights && lamps.has()); // lamps with shadow maps: their program from the load on
    if (ready(want.solid) && (!want.map || ready(want.map))) {
      ({ map: mapProg, solid: solidProg, defs: litDefs } = want);
      mapProgKey = want.key;
    } else if (mapProgKey !== want.key) mapProg = null;
    if (mapProg && loading) { loading = false; loadMs.ready = performance.now() - loadStart; }
  }
  // f.noGL: only the camera (for project) and the map's load state; nothing is drawn.
  function frame(f) {
    prof.begin("gfx");
    try { frameIn(f); } finally { prof.end(); }
  }
  function frameIn(f) {
    pollTimers();
    pollFences();
    if (f.noGL) { // the camera (project) and the map's load state, no GPU work (lockstep harness frames)
      resize();
      fov = f.fov ?? 1.3; haze = f.haze ?? 1;
      vp = mul(perspective(fov, aspect, 0.05, f.far || 400), fpsView(f.eye, f.yaw, f.pitch, f.frame));
      pickPrograms();
      lastPlan = plan(); // the AA path this frame would take (stats: aa, renderScale)
      return;
    }
    drawn++;
    caster.frame++;
    if (calls.on) calls.frames++;
    underwater = inWater(waterVols, f.eye);
    drawCount = mapCutCount && f.eye[1] > mapCut ? mapCutCount : mapCount; // the lid off from above
    gpuFrameBegin();
    pass("lights");
    resize();
    fov = f.fov ?? 1.3; haze = f.haze ?? 1; // vertical, radians; scopes zoom by passing less
    const proj = perspective(fov, aspect, 0.05, f.far || 400);
    const view = fpsView(f.eye, f.yaw, f.pitch, f.frame);
    vp = mul(proj, view);
    lg.cull(f.eye, vp);
    fl.update(f.dynNow, f.eye);
    passEnd();
    const cast = f.shadowMarks || f.marks, casings = opts.casingShadows && cast?.bits ? cast : null; // r_casing_shadows: into every shadow (shadowMarks: those within r_casing_shadow_dist / _max)
    inst.resetDepth();
    // The movers cast like any solid, where they are drawn (drawBelts): the map's mesh has none.
    const mvc = mapVao ? moverCasters(belts.movers, f.moverTime ?? f.time) : [], solids = mvc.length ? [...(f.solids || []), ...mvc] : f.solids || [];
    // r_debug_skip (opts.skipPass): one pass left out of every frame, to read what it costs by the fps
    // where the GPU can't time passes (WebGL on ANGLE/Metal: tk_8293f5b9). Debug only: what reads it draws stale.
    const skip = (n) => opts.skipPass === n;
    if (mapVao && opts.shadowQuality > 0 && !skip("shadow")) { pass("shadow"); shadowPass(solids, shadowCam(f.eye, view, fov, aspect), casings); passEnd(); }
    mom.on = false; pc.on = false;
    if (mapVao && opts.shadowQuality > 1 && opts.shadowAA === 1) { pass("moments"); momentsPass(); passEnd(); }
    if (mapVao && opts.shadowQuality > 1 && opts.shadowAA === 2) { pass("pcss"); pcssPass(); passEnd(); }
    if (mapVao) { pass("lamps"); if (opts.lights && !skip("lamps")) lamps.frame(f.eye, f.solids || [], f.players || [], vp, opts.lightShadows, casings, mvc); passEnd(); }
    pass("dynshadow"); if (!skip("dynshadow")) dynShadowPass(solids, casings); passEnd();
    pass("setup");
    fl.pack();
    blobs = contactBlobs(f.players || [], f.eye, MAX_BLOBS, blobs.data);
    pickPrograms();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, sh.tex); // uShadowMap = unit 0 (after the passes that bind textures)
    gl.activeTexture(gl.TEXTURE12);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, mom.on ? mom.tex : momDummy());
    gl.activeTexture(gl.TEXTURE13);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, pc.on ? pc.tex : momDummy());
    gl.activeTexture(gl.TEXTURE0);
    lg.bind();
    gl.activeTexture(gl.TEXTURE6);
    gl.bindTexture(gl.TEXTURE_2D, lsd.stat || lsd.dummy);
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, lsd.matTex || lg.dummyData());
    gl.activeTexture(gl.TEXTURE8);
    gl.bindTexture(gl.TEXTURE_2D, lsd.dyn || lsd.dummy);
    gl.activeTexture(gl.TEXTURE9);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, fl.tex);
    gl.activeTexture(gl.TEXTURE10);
    gl.bindTexture(gl.TEXTURE_2D, ds.tex || lsd.dummy);
    gl.activeTexture(gl.TEXTURE11);
    gl.bindTexture(gl.TEXTURE_2D, ds.matTex || lg.dummyData());
    gl.activeTexture(gl.TEXTURE0);
    const pl = lastPlan = plan();
    if (pl.direct) {
      freeTarget();
      gl.viewport(0, 0, canvas.width, canvas.height);
    } else {
      const [w, h] = scaledSize(canvas.width, canvas.height, pl.scale, Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)));
      ensureTarget(w, h, pl.samples);
      gl.bindFramebuffer(gl.FRAMEBUFFER, pl.samples ? tg.msFbo : tg.fbo);
      gl.viewport(0, 0, w, h);
    }
    gl.clearColor(...fogColor(), 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    passEnd();

    // The main pass, as the WebGPU renderer's: one GPU time (sky, world, marks, solids and the
    // viewmodel are CPU sections in it), and the viewmodel lands in front through the depth range
    // (VM_DEPTH: the world's depth in [VM_DEPTH, 1], the viewmodel's in [0, VM_DEPTH]), not a depth
    // clear. On a tile-based GPU (Apple's, under ANGLE/Metal) a mid-frame clear or a timer query
    // ends the render pass: the multisampled colour and depth stored and loaded back (tk_8293f5b9).
    // gfxOptions vmClear: the depth clear as before (the A/B).
    pass("scene");
    const vmRange = !!f.overlay?.length && !opts.vmClear;
    if (vmRange) gl.depthRange(VM_DEPTH, 1);
    prof.begin("sky");
    gl.disable(gl.DEPTH_TEST);
    common(skyProg, f.eye, f.time);
    const b = basis(f.yaw, f.pitch, f.frame);
    u3(gl, skyProg, "uFwd", b.fwd);
    u3(gl, skyProg, "uRight", b.right);
    u3(gl, skyProg, "uUp", b.up);
    const ty = Math.tan(fov / 2);
    gl.uniform2f(loc(gl, skyProg, "uTan"), ty * aspect, ty);
    // f.sky: the sky from where the eye is (a map's sky zones), else the map's
    const fm = f.sky == null ? -1 : (look.skies ?? [""]).indexOf(f.sky);
    gl.uniform1i(loc(gl, skyProg, "uSkyMode"), fm >= 0 ? fm : skyMode);
    gl.bindVertexArray(skyVao);
    if (!underwater && !skip("sky")) gl.drawArrays(gl.TRIANGLES, 0, 3); // under water: only the water's fog
    prof.end();

    prof.begin("world");
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    if (mapVao && mapProg && !skip("world")) {
      common(mapProg, f.eye, f.time);
      gl.uniformMatrix4fv(loc(gl, mapProg, "uVP"), false, vp);
      gl.bindVertexArray(mapVao);
      gl.drawElements(gl.TRIANGLES, drawCount, gl.UNSIGNED_INT, 0);
      drawBelts(f.moverTime ?? f.time);
    }
    prof.end();
    prof.begin("marks");
    if (!skip("marks")) inst.draw(f.marks, litDefs, vp, (p) => common(p, f.eye, f.time), { eye: f.eye, pxAngle: (2 * Math.tan(fov / 2)) / Math.max(1, canvas.height) }, !!casings); // bullet holes, casings: one draw each
    prof.end();
    prof.begin("solids");
    common(solidProg, f.eye, f.time);
    gl.uniformMatrix4fv(loc(gl, solidProg, "uVP"), false, vp);
    gl.bindVertexArray(cubeVao);
    if (!skip("solids")) drawSolids(f.solids || []);
    prof.end();
    if (f.overlay?.length) {
      prof.begin("viewmodel");
      if (vmRange) gl.depthRange(0, VM_DEPTH);
      else gl.clear(gl.DEPTH_BUFFER_BIT);
      if (!skip("viewmodel")) drawSolids(f.overlay);
      prof.end();
    }
    if (vmRange) gl.depthRange(0, 1);
    // Nothing reads the scene's depth after it (the next frame clears it): not stored, as WebGPU's
    // depthStoreOp "discard". A tile-based GPU (ANGLE on Metal) then skips writing it out.
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [pl.direct ? gl.DEPTH : gl.DEPTH_ATTACHMENT]);
    passEnd(); // scene
    if (!pl.direct) { pass("post"); post(pl); passEnd(); }
    gpuFrameEnd();
    pass("submit");
    if (fences.length >= 8) gl.deleteSync(fences.shift().s); // never polled: don't leak
    fences.push({ s: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), latch: f.latch, t: performance.now() });
    gl.flush();
    if (opts.finish) gl.finish();
    passEnd();
  }

  // Resolve the offscreen target onto the canvas: MSAA blit into the texture, then one
  // fullscreen triangle (plain copy or FXAA, linear filtered when upscaling).
  function post(pl) {
    if (pl.samples) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, tg.msFbo);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, tg.fbo);
      gl.blitFramebuffer(0, 0, tg.w, tg.h, 0, 0, tg.w, tg.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0]); // resolved: the multisampled colour is done with
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(postProg);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, tg.tex);
    gl.uniform1i(loc(gl, postProg, "uSrc"), 1);
    gl.uniform2f(loc(gl, postProg, "uTexel"), 1 / tg.w, 1 / tg.h);
    gl.uniform1i(loc(gl, postProg, "uFxaa"), pl.fxaa ? 1 : 0);
    gl.uniform2f(loc(gl, postProg, "uOutTexel"), 1 / canvas.width, 1 / canvas.height);
    gl.uniform1i(loc(gl, postProg, "uDown"), tg.w > canvas.width ? 1 : 0);
    gl.bindVertexArray(skyVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.activeTexture(gl.TEXTURE0);
  }

  // World point -> CSS pixel coordinates, or null if behind the camera.
  function project(p) {
    if (!vp) return null;
    const x = vp[0] * p[0] + vp[4] * p[1] + vp[8] * p[2] + vp[12];
    const y = vp[1] * p[0] + vp[5] * p[1] + vp[9] * p[2] + vp[13];
    const w = vp[3] * p[0] + vp[7] * p[1] + vp[11] * p[2] + vp[15];
    if (w < 0.1) return null;
    return [(x / w * 0.5 + 0.5) * canvas.clientWidth, (1 - (y / w * 0.5 + 0.5)) * canvas.clientHeight, w];
  }

  // Wait for the GPU to finish everything queued (a 1-pixel read back): benchmarks only.
  const px = new Uint8Array(4);
  function sync() { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }

  // A dynamic light (engine/dynlights.js): {pos, color, intensity, range, life, curve} at now
  // (seconds, the clock frame()'s dynNow runs on). Returns its slot, or -1 when dropped.
  const addDynamicLight = (l, now) => fl.add(l, now);

  // Bake every queued lamp shadow in the next frame instead of BAKE_TILES a frame
  // (tests: a settled picture in one frame; under software GL each frame costs seconds).
  const bakeLightShadows = () => lamps.bakeAll();
  // Tests only (a sync point): the canvas pixel at (fx, fy) of its size (0..1, from the bottom
  // left) right after a frame, and whether it is the bare fog colour (nothing drawn there).
  function probe(fx, fy) {
    const px = new Uint8Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.readPixels(Math.floor(canvas.width * fx), Math.floor(canvas.height * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const fog = fogColor().every((c, i) => Math.abs(c * 255 - px[i]) <= 3);
    return { px: [...px.slice(0, 3)], fog };
  }
  // The renderer is replaced (a live renderer switch, docs/webgpu.md): the light grid's worker
  // ends and the context is lost on purpose, which frees every buffer and texture it holds at once.
  let destroyed = false;
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    lg.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
  // destroyed(): destroy() ran and the context / device really has ended (tests: no leak).
  initDone = true;
  return { setMap, setOptions, frame, project, stats, canRender, info, sync, addDynamicLight, bakeLightShadows, loading: () => loading || !!gridStep, loadStep, pollGpu: pollTimers, probe, destroy, destroyed: () => destroyed && gl.isContextLost() };
}

// ---- dynamic lights (engine/lightstate.js createDynLightState) on the GPU ----
// Their cell masks (r_dynflood) in an R8 array texture, MASK texels wide a slot, side
// by side in x (MASK layers: the array-layer limit can be as low as 256).
function createDynLights(gl, lg, enabled, flood) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, k, gl.NEAREST);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, MAX_DYN_LIGHTS * MASK, MASK, MASK);
  const st = createDynLightState(lg, enabled, flood, (slot, data) => {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, slot * MASK, 0, 0, MASK, MASK, MASK, gl.RED, gl.UNSIGNED_BYTE, data);
  });
  function uniforms(p) {
    const v = st.uniformValues();
    gl.uniform1i(loc(gl, p, "uDynN"), v.uDynN);
    if (!v.uDynN) return;
    gl.uniform4fv(loc(gl, p, "uDynPos[0]"), v.uDynPos);
    gl.uniform4fv(loc(gl, p, "uDynCol[0]"), v.uDynCol);
    gl.uniform3iv(loc(gl, p, "uDynOff[0]"), v.uDynOff);
    gl.uniform4fv(loc(gl, p, "uDynSh[0]"), v.uDynSh);
  }
  return { ...st, uniforms, tex };
}

// ---- local lights and sky visibility (engine/lightstate.js createLightGridState) on the GPU ----

// caps, limit, glCheck: the GPU's limits (engine/glcaps.js) and the renderer's reporters. A
// texture that would pass a limit isn't made: past the sky's, the map is lit as open sky; past
// the lights', the lamps don't light (the sun and ambient still do) rather than all black.
function createLightGrid(gl, enabled, caps, limit, glCheck) {
  const tex = (target, setup) => {
    const t = gl.createTexture();
    gl.bindTexture(target, t);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    setup();
    return t;
  };
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  // 1-texel placeholders, so every sampler always has a texture of its own type.
  const empty = {
    cells: tex(gl.TEXTURE_2D_ARRAY, () => gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32UI, 1, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, new Uint32Array(1))),
    list: tex(gl.TEXTURE_2D, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, 1, 1, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, new Uint16Array(1))),
    data: tex(gl.TEXTURE_2D, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(16))),
    sky: tex(gl.TEXTURE_2D_ARRAY, () => gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, 1, 1, 1, 0, gl.RED, gl.UNSIGNED_BYTE, new Uint8Array([255]))),
  };
  let cur = { ...empty };
  const st = createLightGridState({
    free() { for (const k of Object.keys(cur)) if (cur[k] !== empty[k]) gl.deleteTexture(cur[k]); cur = { ...empty }; },
    upload(r, lights) {
      const grid = r.grid, list = r.cells ? listRows(r.list) : null;
      const fit = gridFits(caps, grid, r.cells ? r.cDims : null, LIST_W, list ? list.length / LIST_W : 0, lights.length);
      const off = [fit.sky ? "" : "sky visibility off", fit.lights ? "" : "map lights off"].filter(Boolean).join(", ");
      for (const why of fit.reasons) limit(`${why}: ${off}`);
      let bytes = grid.n;
      if (!fit.sky) bytes = 0;
      else cur.sky = tex(gl.TEXTURE_2D_ARRAY, () => {
        gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R8, grid.nx, grid.nz, grid.ny, 0, gl.RED, gl.UNSIGNED_BYTE, r.sky);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      });
      if (!lights.length || !fit.lights) return (glCheck("light grid"), bytes);
      if (r.cells) {
        const d = r.cDims;
        cur.cells = tex(gl.TEXTURE_2D_ARRAY, () => gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.R32UI, d[0], d[2], d[1], 0, gl.RED_INTEGER, gl.UNSIGNED_INT, r.cells));
        cur.list = tex(gl.TEXTURE_2D, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16UI, LIST_W, list.length / LIST_W, 0, gl.RED_INTEGER, gl.UNSIGNED_SHORT, list));
        bytes += r.cells.byteLength + list.byteLength;
      }
      cur.data = tex(gl.TEXTURE_2D, () => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 4, lights.length, 0, gl.RGBA, gl.FLOAT, r.data));
      glCheck("light grid");
      return bytes + r.data.byteLength;
    },
    updateRow(li, data) {
      if (cur.data === empty.data) return; // the lights didn't fit (upload): nothing to update
      gl.bindTexture(gl.TEXTURE_2D, cur.data);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 3, li, 1, 1, gl.RGBA, gl.FLOAT, data, li * 16 + 12);
    },
  }, enabled);

  function bind() {
    const units = [[2, gl.TEXTURE_2D_ARRAY, cur.cells], [3, gl.TEXTURE_2D, cur.list], [4, gl.TEXTURE_2D, cur.data], [5, gl.TEXTURE_2D_ARRAY, cur.sky]];
    for (const [u, target, t] of units) { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(target, t); }
    gl.activeTexture(gl.TEXTURE0);
  }

  function uniforms(p) {
    const v = st.uniformValues();
    gl.uniform1i(loc(gl, p, "uSkyOn"), v.uSkyOn);
    gl.uniform1i(loc(gl, p, "uLightsOn"), v.uLightsOn);
    if (!v.uSkyOn) return;
    u3(gl, p, "uLGOrigin", v.uLGOrigin);
    gl.uniform1f(loc(gl, p, "uLGCell"), v.uLGCell);
    gl.uniform3i(loc(gl, p, "uLGDims"), ...v.uLGDims);
    gl.uniform3i(loc(gl, p, "uLCOff"), ...v.uLCOff);
    gl.uniform3i(loc(gl, p, "uLCDims"), ...v.uLCDims);
    gl.uniform1f(loc(gl, p, "uIndoor"), v.uIndoor);
  }

  return { ...st, bind, uniforms, dummyData: () => empty.data };
}

// ---- small GL helpers ----

// par: the KHR_parallel_shader_compile extension (or null): the driver compiles
// in the background and the program is checked later (programReady), so a big
// shader never blocks the page; without it, compile and check now.
function program(gl, vs, fs, par = null) {
  const p = gl.createProgram();
  const shaders = [];
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!par && !gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + "\n" + numbered(src));
    gl.attachShader(p, s);
    shaders.push([s, src]);
  }
  gl.linkProgram(p);
  p.locs = {};
  if (par) { p.pending = { par, shaders }; return p; }
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
}

// A program from program(..., par) has finished compiling (checked once, then
// it is ready like any other); a failed one throws as program() would.
function programReady(gl, p) {
  if (!p) return false;
  if (!p.pending) return true;
  if (!gl.getProgramParameter(p, p.pending.par.COMPLETION_STATUS_KHR)) return false;
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    for (const [s, src] of p.pending.shaders) if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + "\n" + numbered(src));
    throw new Error(gl.getProgramInfoLog(p));
  }
  p.pending = null;
  return true;
}

const numbered = (src) => src.split("\n").map((l, i) => `${i + 1}: ${l}`).join("\n");

function loc(gl, p, name) {
  if (!(name in p.locs)) p.locs[name] = gl.getUniformLocation(p, name);
  return p.locs[name];
}

function u3(gl, p, name, v) { gl.uniform3f(loc(gl, p, name), v[0], v[1], v[2]); }

function attrib(gl, i, size, data) {
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(i);
  gl.vertexAttribPointer(i, size, gl.FLOAT, false, 0, 0);
}

function indexBuf(gl, data) {
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
}

function norm(v) { const l = Math.hypot(...v); return v.map((x) => x / l); }
