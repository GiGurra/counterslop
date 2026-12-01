// The renderer's light state, backend-neutral: both engine/gl.js (WebGL) and
// engine/gpu/renderer.js (WebGPU) run this one copy and only upload what it
// produces (hooks). Moved out of gl.js unchanged in behaviour.
//   createLightGridState: a map's light grid and sky visibility (lights.js
//     computeLightGrid, in a worker when there is one), culling, lamp shadow rows
//   createDynLightState: the dynamic (muzzle) lights: pool, flood masks, shadow
//     planning, the packed uniform arrays
//   createLampShadows: which shadowed lamps bake, and which get live tiles with
//     the players drawn in (the GPU work through dev hooks)
import { computeLightGrid, activeLights, shadowViews, sphereInFrustum, atlasLayout, tileXY, tilesOf, dynamicScore, pickDynamic, allocTiles, fadeToward, LAMP_MODES, insideBox, lampPool, allocLamp, lampPick, importance, faceMask } from "./lights.js";
import { MAX_DYN_LIGHTS, MASK, MAX_SHADOW_SLOTS, LIST_W } from "../gen/glsl/lights.js";
import { indoorAmbient } from "../gen/glsl/lighting.js";
import { createLightPool, createMaskCache, planShadows } from "./dynlights.js";
import { prof } from "./prof.js";

// Cull walk: zones (4 m) within this many open zone boundaries of the camera count.
const CULL_STEPS = 6;

// ---- local lights and sky visibility (engine/lights.js) ----
// hooks: upload(r, lights) -> GPU bytes (the textures of a computeLightGrid result;
// r.grid null: none), updateRow(li, data) (row li of the light data changed: its
// texel 3), free() (back to the placeholders). enabled(): opts.lights.
export function createLightGridState(hooks, enabled) {
  let grid = null, zones = null, lights = [], boxes = [], data = null, indoor = 0, hasCells = false;
  let cOff = [0, 0, 0], cDims = [1, 1, 1], buildMs = 0, entries = 0, gpuBytes = 0, active = [];

  // set: build and upload now. setAsync: build in a worker (lightgrid.worker.js),
  // upload when it is done; onStep(step, frac) on the way, onDone() once uploaded.
  // Until then the map draws without its lights. A newer set or setAsync drops an older one.
  let gen = 0, worker = null, pending = null;
  function clear(map) {
    hooks.free();
    gen++; pending = null;
    lights = map.lights || [];
    boxes = map.boxes || [];
    indoor = map.indoor || 0;
    grid = null; zones = null; data = null; entries = 0; active = []; gpuBytes = 0; cOff = [0, 0, 0]; cDims = [1, 1, 1]; hasCells = false;
  }
  function set(map) {
    clear(map);
    const t0 = performance.now();
    upload(computeLightGrid(map));
    buildMs = performance.now() - t0;
  }
  function setAsync(map, onStep, onDone) {
    clear(map);
    if (!map.boxes.length) { upload(computeLightGrid(map)); onDone(); return; }
    if (!worker) {
      try { worker = new Worker(new URL("./lightgrid.worker.js", import.meta.url), { type: "module" }); } catch { worker = false; }
      if (worker) worker.onmessage = (e) => pending?.(e.data);
      if (worker) worker.onerror = (e) => { console.warn("light grid worker", e.message); worker = false; const p = pending; pending = null; p?.({ failed: true }); };
    }
    const t0 = performance.now(), mine = gen;
    if (!worker) { set(map); onDone(); return; } // no workers here: on the main thread
    pending = (m) => {
      if (m.failed) { if (mine === gen) { set(map); onDone(); } return; }
      if (m.gen !== mine) return;
      if (!m.done) { onStep?.(m.step, m.frac); return; }
      pending = null;
      upload(m.done);
      buildMs = performance.now() - t0;
      onDone();
    };
    worker.postMessage({ gen: mine, map: { boxes: map.boxes, lights: map.lights || [], indoor: map.indoor || 0 } });
  }
  function upload(r) {
    grid = r.grid;
    if (!grid) return;
    if (lights.length) {
      zones = r.zones;
      entries = r.entries;
      if (r.cells) { cOff = r.cOff; cDims = r.cDims; hasCells = true; }
      data = r.data;
    }
    gpuBytes = hooks.upload(r, lights);
  }
  function cull(eye, vp) { active = zones ? activeLights(grid, zones, lights, eye, vp, CULL_STEPS) : []; return active; }
  // The lights whose flood reaches a zone near the camera, in view or not (null: no grid yet, any).
  const reach = (eye) => (zones ? activeLights(grid, zones, lights, eye, null, CULL_STEPS) : null);
  const stats = () => ({ lights: lights.length, lightsActive: active.length, lightEntries: entries, lightBuildMs: buildMs, lightGpuKB: Math.round(gpuBytes / 1024) });

  // A light's shadow tiles: texel 3 = (cos inner, static base tile + its face mask / 64
  // (lights.js faceMask), live base tile, live weight); -1 none.
  function setShadow(li, base, dyn, w) {
    const o = li * 16 + 13;
    if (base >= 0) base += faceMask(lights[li]) / 64;
    if (!data || (data[o] === base && data[o + 1] === dyn && data[o + 2] === w)) return;
    data[o] = base; data[o + 1] = dyn; data[o + 2] = w;
    hooks.updateRow(li, data);
  }
  // The uniforms gen/glsl/lights.js reads (uSkyOn ... uIndoor), for the backend to set.
  const on = () => !!grid && enabled();
  function uniformValues() {
    const o = on();
    if (!o) return { uSkyOn: 0, uLightsOn: 0 };
    return {
      uSkyOn: 1, uLightsOn: hasCells ? 1 : 0, uLGOrigin: grid.origin, uLGCell: grid.cell, uLGDims: [grid.nx, grid.ny, grid.nz],
      uLCOff: cOff, uLCDims: cDims,
      // Maps without lamps keep some sky ambient indoors (their interiors were made for it);
      // a map can say how much (Map.Indoor: cq_moonshot's 12 m terminal, out of its lamps' reach).
      uIndoor: indoorAmbient(indoor, lights.length),
    };
  }
  // The renderer is going away (a live renderer switch): the worker ends, a build under way is dropped.
  function dispose() { gen++; pending = null; if (worker) worker.terminate(); worker = false; hooks.free(); }
  return { set, setAsync, dispose, pending: () => !!pending, cull, stats, setShadow, uniformValues, active: () => active, lights: () => lights, boxes: () => boxes, grid: () => grid, reach };
}

// ---- dynamic lights (engine/dynlights.js) ----

// A pool of MAX_DYN_LIGHTS point lights (muzzle flashes, later explosions and the like).
// Without the flood (flood() false, the default) a light is lit only through its cube
// shadow (planShadows, rendered by the renderer's dyn shadow pass): no CPU work per shot
// but the pool's, and a light that got no shadow slot isn't drawn. With it each new one
// floods the light grid from its cell (cached per cell) and uploads its MASK^3 cell mask
// into its slot's layers (uploadMask(slot, data): layers slot*MASK.. of the mask texture);
// then a light without a shadow is still drawn, within its mask.
export function createDynLightState(lg, enabled, flood, uploadMask) {
  const pool = createLightPool(MAX_DYN_LIGHTS), offs = Array.from({ length: MAX_DYN_LIGHTS }, () => [0, 0, 0]);
  const pos = new Float32Array(MAX_DYN_LIGHTS * 4), col = new Float32Array(MAX_DYN_LIGHTS * 4), off = new Int32Array(MAX_DYN_LIGHTS * 3);
  const shs = new Float32Array(MAX_DYN_LIGHTS * 4);
  // hasMask[slot]: the slot's light was added with its mask (flood on), so it may light
  // without a shadow while the flood stays on.
  const hasMask = new Uint8Array(MAX_DYN_LIGHTS);
  // Per frame at most MAX_DYN_LIGHTS adds (more would only evict each other) and the
  // mask cache's flood budget (createMaskCache): the worst frame's cost is bounded
  // however many shooters there are. A slot already holding a mask skips its upload.
  const slotKey = new Float64Array(MAX_DYN_LIGHTS).fill(-1);
  let masks = null, masksOf = null, n = 0, eye = null, added = 0, dropped = 0, unshadowed = 0, addMs = 0, peak = 0, live = [];
  let addsLeft = MAX_DYN_LIGHTS, frameMs = 0, frameMsMax = 0, uploads = 0, refreshed = 0;
  // A moving light (f.key) already lit: updated in place; its mask follows it to a new
  // cell within the flood budget (until then the last one stays).
  function refresh(slot, f, now, g) {
    if (g && !f.seg) {
      if (masksOf !== g) { masks = createMaskCache(g); masksOf = g; }
      const m = masks.get(f.pos, Math.min(f.range, MASK / 2 * g.cell - g.cell), !!f.own);
      if (m) { hasMask[slot] = 1; offs[slot] = m.off; if (slotKey[slot] !== m.key) { slotKey[slot] = m.key; uploadMask(slot, m.data); uploads++; } }
    }
    pool.add(f, now, eye);
    refreshed++;
    return slot;
  }
  function add(f, now) {
    if (!enabled() || !(f.range > 0)) return -1;
    const g = flood() ? lg.grid() : null;
    if (flood() && !g) return -1;
    if (f.key != null) { const s = pool.slotOf(f.key); if (s >= 0) return refresh(s, f, now, g); }
    if (addsLeft <= 0 && !f.own) { dropped++; return -1; }
    const t0 = performance.now();
    let m = null;
    if (g && !f.seg) { // a line light has no mask (its occlusion: open, or the tracer's rays)
      if (masksOf !== g) { masks = createMaskCache(g); masksOf = g; }
      prof.begin("mask"); // flood + mask (cached per cell, a budget of new ones per frame)
      m = masks.get(f.pos, Math.min(f.range, MASK / 2 * g.cell - g.cell), !!f.own);
      prof.end();
      if (!m) { dropped++; frameMs += performance.now() - t0; return -1; }
    }
    const slot = pool.add(f, now, eye);
    if (slot < 0) { dropped++; frameMs += performance.now() - t0; return -1; }
    addsLeft--;
    hasMask[slot] = m ? 1 : 0;
    if (m) {
      offs[slot] = m.off;
      if (slotKey[slot] !== m.key) {
        slotKey[slot] = m.key;
        prof.begin("upload");
        uploadMask(slot, m.data);
        prof.end();
        uploads++;
      }
    }
    added++;
    const ms = performance.now() - t0;
    addMs = addMs ? addMs * 0.9 + ms * 0.1 : ms;
    peak = Math.max(peak, ms);
    frameMs += ms;
    return slot;
  }
  // The lights lit at now (then plan(): their shadows; pack(): the uniform arrays).
  function update(now, e) {
    eye = e;
    addsLeft = MAX_DYN_LIGHTS; frameMsMax = Math.max(frameMsMax, frameMs); frameMs = 0;
    masks?.frame();
    live = now == null || !enabled() || (flood() && !lg.grid()) ? [] : pool.live(now);
  }
  // Shadow slots (budget of them) for the lit lights: the entries to render now.
  const plan = (budget, onScreen) => planShadows(live, budget, eye || [0, 0, 0], onScreen);
  // A new shadow atlas: every lit light is planned (and rendered) again.
  const replan = () => { for (const { light } of live) delete light.sh; };
  function pack() {
    n = 0;
    const fl = flood();
    for (const { slot, light, strength } of live) {
      const mask = fl && hasMask[slot], sh = light.sh >= 0 && !light.seg ? light.sh : -1;
      // No mask: the shadow is the only occlusion, so a light without one isn't drawn
      // (it would light through walls), unless it may (open: short, in open air).
      if (!mask && sh < 0 && !light.open) {
        if (!light.unlit) { light.unlit = true; unshadowed++; }
        continue;
      }
      // A line light: a negative range, its segment in uDynSh.yzw (gen/glsl/lights.js dynLight).
      pos.set([light.pos[0], light.pos[1], light.pos[2], light.seg ? -light.range : light.range], n * 4);
      const c = light.color || [1, 1, 1];
      col.set([c[0] * strength, c[1] * strength, c[2] * strength, mask && !light.seg ? slot : -1], n * 4);
      off.set(offs[slot], n * 3);
      shs[n * 4] = sh;
      const d = light.seg || light.dir || [0, 0, 0]; // yzw: a forward direction (0: all round), or the segment
      shs[n * 4 + 1] = d[0]; shs[n * 4 + 2] = d[1]; shs[n * 4 + 3] = d[2];
      n++;
    }
  }
  // The uniform arrays (uDynN, uDynPos, uDynCol, uDynOff, uDynSh) after pack().
  const uniformValues = () => ({ uDynN: n, uDynPos: pos, uDynCol: col, uDynOff: off, uDynSh: shs });
  // A new map: the flood's scratch (a few bytes per grid cell) is allocated now, not on the first shot.
  function reset() {
    pool.clear(); n = 0; live = []; slotKey.fill(-1); hasMask.fill(0);
    const g = lg.grid();
    masks = g && flood() ? createMaskCache(g) : null; masksOf = masks ? g : null;
  }
  // Perf overlay / benches: lit now, added / dropped (over the frame's budget, or weaker
  // than all lit), not drawn for want of a shadow slot (no flood), the add cost (mask +
  // upload; EMA and peak), the worst frame's total, floods / cache hits / skipped misses,
  // mask uploads.
  const stats = () => ({
    dynLights: n, dynLightsAdded: added, dynLightsDropped: dropped, dynLightsUnshadowed: unshadowed, dynLightAddMs: addMs, dynLightAddPeakMs: peak,
    dynLightFrameMsMax: Math.max(frameMsMax, frameMs), dynLightUploads: uploads, dynLightsRefreshed: refreshed,
    ...(masks ? { dynLightFloods: masks.stats().floods, dynLightMaskHits: masks.stats().hits, dynLightMaskSkips: masks.stats().skipped } : {}),
  });
  return { add, update, plan, replan, pack, uniformValues, reset, stats, lit: () => live.length, shadowed: () => live.filter((e) => e.light.sh >= 0).length };
}

// ---- shadowed lamps ----
// Which lamps get shadow maps (r_lamp_shadows, lights.js LAMP_MODES): "flagged" the
// map's Shadow lamps; "near" those plus the r_lamp_shadow_count most important others
// near the view; "all" every lamp (not in a box). Static: each fixed lamp gets its tiles
// in one atlas (lights.js atlasLayout), the map's depth rendered once after load,
// BAKE_TILES a frame, so walls and shelves always cast. "near" with more other lamps
// than its pool holds: the pool's tiles at the atlas's end (lampPool: 6 per lamp),
// the lamps picked each frame (lampPick) baked as they come in; it holds at most n
// lamps, the least important not picked pushed out to make room (a pushed-out lamp
// draws unshadowed until it is picked again). Live: the lights with players near (dynamicScore, the top
// r_light_shadows) copy their tiles into a small pool and draw the players on top,
// fading in and out over FADE_S. Only visibility is cached: the lights themselves
// stay live (on/off, flicker, colour).
// Movers (Map.Movers) never bake (the map's mesh has none): a baked lamp on screen with
// one in range is live every frame, its movers drawn on its copied tiles (moverLamps).
// Casings (r_casing_shadows) lie still for the round, so they go into the static tiles: a
// lamp whose casings in reach changed (one landed, one flew through, the option toggled)
// bakes again that frame, outside the bake budget (casingSig decides).
// dev (the backend's GPU work):
//   alloc(lay): the static atlas (lay.width x lay.height) and its matrix rows (lay.tiles)
//   allocPool(cols, rows, tile): the live pool (0 x 0: none); free(): both
//   begin(): before a frame's tile renders; end(): after
//   bake(vp, x, y, size, casings, cull, texel): the map's depth into a static tile (cleared first),
//     and the casings (r_casing_shadows: the marks' bits, null: off) within cull [x, y, z, range]
//     (texel: the view's, metres per metre: the casings' pull, instanced.js pointPull)
//   copy(sx, sy, dx, dy, size): a static tile into a live one
//   casters(vp, x, y, size, solids): solids drawn into a live tile (on what was copied in)
//   mats(mats, base, count): rows base.. of the matrices changed (20 floats a row)
export const BAKE_TILES = 6, FADE_S = 0.3;
// A bound on a unit-cube solid's reach from its centre (the sum of its axes' lengths).
// Its bounding sphere's (half the diagonal: the unit cube is centred).
const boundRadius = ({ m }) => 0.5 * Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2] + m[4] * m[4] + m[5] * m[5] + m[6] * m[6] + m[8] * m[8] + m[9] * m[9] + m[10] * m[10]);
const casterRadius = ({ m }) => Math.hypot(m[0], m[1], m[2]) + Math.hypot(m[4], m[5], m[6]) + Math.hypot(m[8], m[9], m[10]);
// The live tiles the lamps with a mover in range may take: 4 M texels (8 MB; 64 tiles of 256²).
export const MOVER_TEXELS = 4096 * 1024;
const selKey = (sel) => `${LAMP_MODES.includes(sel?.mode) ? sel.mode : "flagged"}:${sel?.mode === "near" ? sel.n | 0 : 0}`;
export function createLampShadows(dev, lg) {
  const ls = {
    lay: null, mats: null, queue: [], baked: 0, bakeAll: false,
    slot: null, base: null, // per light: its tiles in the atlas / baked there (-1: none)
    pool: null, pq: [], framed: false, // "near": {start, used, want, n, count}; its lamps to bake; a frame has picked
    sel: "flagged:0", setupSel: null, filter: 0, lamps: 0, bakes: 0, evictions: 0,
    dynUsed: null, dynCols: 1, dynCap: 0, live: new Map(), // light -> {base, n, w, target, had, mv}
    moverPeak: 0, moverLamps: 0, moverRenders: 0, // the pool's tiles for lamps with a mover in range (most this map), those lamps now, their redraws
    t: null, bakeMs: 0, mapRenders: 0, solidRenders: 0, tileRenders: 0, bytes: 0,
    sig: null, casingVer: -1, casingOn: false, casingRebakes: 0, // per light: the casings baked into it (casingSig)
  };
  function free() {
    dev.free();
    Object.assign(ls, { lay: null, mats: null, queue: [], baked: 0, slot: null, base: null, pool: null, pq: [], framed: false, lamps: 0, dynUsed: null, dynCap: 0, live: new Map(), bytes: 0, bakeMs: 0, t: null, sig: null, casingVer: -1, casingOn: false, moverPeak: 0, moverLamps: 0 });
  }
  // A new map (or a new r_lamp_shadows): lay out the static atlas and queue its lamps for baking.
  function setup(lights) {
    free();
    ls.setupSel = ls.sel;
    const [mode, nStr] = ls.sel.split(":"), boxes = lg.boxes?.() ?? [];
    const open = lights.map((l) => !insideBox(boxes, l.pos));
    let fixed = (l) => !!l.shadow, poolWant = null, extra = 0;
    if (mode === "all") fixed = (l, i) => !!l.shadow || open[i];
    if (mode === "near") {
      const rest = lights.map((l, i) => !l.shadow && open[i]);
      const restTiles = lights.reduce((t, l, i) => t + (rest[i] ? tilesOf(l) : 0), 0);
      extra = Math.min(lampPool(+nStr), Math.ceil(restTiles / 6) * 6);
      if (restTiles <= extra) { fixed = (l, i) => !!l.shadow || rest[i]; extra = 0; } // they all fit: baked once, never pushed out
      else poolWant = Uint8Array.from(rest, Number);
    }
    const lay = atlasLayout(lights, Math.min(4096, dev.maxSize || 4096), [512, 256, 128], fixed, extra); // dev.maxSize: the GPU's texture limit
    ls.lamps = lights.filter((l, i) => lay.base[i] >= 0).length + (poolWant ? poolWant.reduce((a, b) => a + b, 0) : 0);
    if (!lay.tiles) return;
    ls.lay = lay;
    ls.mats = new Float32Array(lay.tiles * 20);
    ls.sig = new Float64Array(lights.length);
    ls.slot = Int32Array.from(lay.base);
    ls.base = new Int32Array(lights.length).fill(-1);
    if (poolWant) ls.pool = { start: lay.fixed, used: new Uint8Array(extra), want: poolWant, n: extra / 6 };
    dev.alloc(lay);
    ls.queue = lights.map((l, i) => i).filter((i) => lay.base[i] >= 0);
    ls.bytes = lay.width * lay.height * 2 + lay.tiles * 80;
  }
  // The live pool: room for r_light_shadows lights of up to 6 tiles, plus one fading out,
  // plus the most tiles the lamps with a mover at once had (moverTiles: they never fade).
  function ensurePool(n, moverTiles = 0) {
    const cap = (n ? (n + 1) * 6 : 0) + moverTiles;
    if (ls.dynCap === cap) return;
    for (const [li] of ls.live) lg.setShadow(li, ls.base[li], -1, 0);
    ls.live = new Map();
    ls.dynCap = cap;
    ls.dynUsed = new Uint8Array(cap);
    const T = ls.lay.tile;
    ls.dynCols = cap ? Math.min(cap, Math.floor(4096 / T)) : 1;
    dev.allocPool(cap ? ls.dynCols : 0, cap ? Math.ceil(cap / ls.dynCols) : 0, T);
  }
  // Solids that cast into a light's shadow: not glowing, their centre within range
  // (plus their own size).
  function castersFor(l, solids) {
    const out = [];
    for (const sd of solids) {
      if (sd.emit >= 1 || sd.alpha < 1) continue;
      const m = sd.m, r = casterRadius(sd);
      const dx = m[12] - l.pos[0], dy = m[13] - l.pos[1], dz = m[14] - l.pos[2];
      if (dx * dx + dy * dy + dz * dz < (l.range + r) ** 2) out.push(sd);
    }
    return out;
  }
  // The lamps a mover's shadow is drawn into this frame (frame): light -> its movers in range.
  function moverLamps(eye, vp, movers, T) {
    const mv = new Map();
    if (!movers?.length) return mv;
    const lights = lg.lights(), cand = [];
    for (let li = 0; li < lights.length; li++) {
      const l = lights[li];
      if (ls.base[li] < 0 || (vp && !sphereInFrustum(vp, l.pos, l.range))) continue;
      const c = castersFor(l, movers);
      if (c.length) cand.push([li, c, (l.pos[0] - eye[0]) ** 2 + (l.pos[1] - eye[1]) ** 2 + (l.pos[2] - eye[2]) ** 2]);
    }
    cand.sort((a, b) => a[2] - b[2] || a[0] - b[0]);
    let left = Math.max(6, Math.floor(MOVER_TEXELS / (T * T)));
    for (const [li, c] of cand) {
      const k = tilesOf(lights[li]);
      if (k > left) continue;
      left -= k;
      mv.set(li, c);
    }
    return mv;
  }
  // A light's static tiles: its views baked (map + casings) at its slot, its matrices uploaded.
  function bakeLight(li, casings) {
    const lights = lg.lights(), lay = ls.lay, T = lay.tile, base = ls.slot[li], l = lights[li];
    const views = shadowViews(l, T), cull = casings ? [l.pos[0], l.pos[1], l.pos[2], l.range] : null;
    views.forEach((v, f) => {
      const [tx, ty] = tileXY(base + f, lay.cols);
      ls.mats.set(v.vp, (base + f) * 20);
      ls.mats[(base + f) * 20 + 16] = v.texel;
      dev.bake(v.vp, tx * T, ty * T, T, casings, cull, v.texel);
    });
    dev.mats(ls.mats, base, views.length);
    ls.sig[li] = casings ? casingSig(l, casings.bits) : 0;
    if (ls.base[li] < 0) ls.baked++;
    ls.base[li] = base;
    ls.bakes++;
    const e = ls.live.get(li);
    if (e) e.had = -1; // its live copy is stale: copy again
    ls.mapRenders += views.length;
    return views.length;
  }
  // A "near" pool lamp pushed out: its tiles free, it draws unshadowed (its live tiles go too).
  function evict(li) {
    const p = ls.pool, s = ls.slot[li] - p.start;
    p.used.fill(0, s, s + tilesOf(lg.lights()[li]));
    ls.slot[li] = -1;
    if (ls.base[li] >= 0) ls.baked--;
    ls.base[li] = -1;
    const e = ls.live.get(li);
    if (e) { ls.dynUsed.fill(0, e.base, e.base + e.n); ls.live.delete(li); }
    lg.setShadow(li, -1, -1, 0);
    ls.evictions++;
  }
  // "near": pick this frame's pool lamps; those not in yet queue (ls.pq, most important first).
  function pickPool(eye) {
    const p = ls.pool, lights = lg.lights();
    const picks = lampPick(lights, p.want, lg.reach?.(eye) ?? null, eye, p.n, (i) => ls.slot[i] >= 0);
    p.picked = new Set(picks);
    ls.pq = picks.filter((i) => ls.slot[i] < 0);
    ls.framed = true;
  }
  // Room in the pool for light li: its tiles. The pool holds at most n lamps (the budget
  // is lamps with a shadow, not tiles): the least important not picked go first.
  function poolSlot(li, eye) {
    const p = ls.pool, lights = lg.lights(), k = tilesOf(lights[li]);
    const out = [];
    for (let i = 0; i < lights.length; i++) if (p.want[i] && ls.slot[i] >= 0 && !p.picked.has(i)) out.push([i, importance(lights[i], eye)]);
    out.sort((a, b) => a[1] - b[1] || b[0] - a[0]);
    let held = lights.reduce((c, l, i) => c + (p.want[i] && ls.slot[i] >= 0 ? 1 : 0), 0), s = -1;
    for (const [i] of out) { if (held < p.n) break; evict(i); held--; }
    s = allocLamp(p.used, k);
    for (let j = 0; s < 0 && j < out.length; j++) if (ls.slot[out[j][0]] >= 0) { evict(out[j][0]); s = allocLamp(p.used, k); }
    return s < 0 ? -1 : p.start + s;
  }
  // r_lamp_shadows {mode, n, filter} (lights.js LAMP_MODES; filter: r_lamp_shadow_filter tent, uLSFilter), from the renderer's setOptions: a
  // change lays the atlas out again now (the old lamps unshadowed first), so what is
  // queued reflects it before the next frame.
  function select(sel) {
    ls.filter = sel?.filter ? 1 : 0; // the shader's PCF (uLSFilter): no layout change
    const k = selKey(sel);
    if (k === ls.sel) return;
    ls.sel = k;
    if (ls.setupSel == null) return; // no map yet: its setup takes it
    if (ls.base) ls.base.forEach((b, li) => { if (b >= 0) lg.setShadow(li, -1, -1, 0); });
    for (const [li] of ls.live) lg.setShadow(li, -1, -1, 0);
    setup(lg.lights());
  }
  // count: r_light_shadows; vp: the camera's (null: none yet), for which players are on screen.
  // casings: the marks ({bits, kinds}) with r_casing_shadows on, else null.
  // movers: the map's moving solids as drawn now (movers.js moverCasters). The baked
  // tiles never hold them (the map's mesh has none), so every baked lamp with one in
  // range is live each frame, the r_light_shadows budget aside, its movers drawn in
  // (only those within its range; the lamps without one are not touched).
  function frame(eye, solids, players, vp, count, casings = null, movers = null) {
    const lights = lg.lights(), lay = ls.lay;
    if (!lay) return;
    const now = performance.now(), dt = ls.t == null ? 0 : Math.min(0.1, (now - ls.t) / 1000);
    ls.t = now;
    const t0 = now, T = lay.tile;
    dev.begin();
    // Bake: the map's depth into the next queued lights' static tiles (all of
    // them this frame after bakeAll()), then the "near" pool's newly picked.
    let budget = ls.bakeAll ? Infinity : BAKE_TILES;
    ls.bakeAll = false;
    const bakedNow = [];
    while (ls.queue.length && budget > 0) {
      const li = ls.queue.shift();
      budget -= bakeLight(li, casings);
      bakedNow.push(li);
    }
    if (ls.pool) {
      pickPool(eye);
      while (ls.pq.length && budget > 0) {
        const li = ls.pq.shift();
        if ((ls.slot[li] = poolSlot(li, eye)) < 0) continue;
        budget -= bakeLight(li, casings);
        bakedNow.push(li);
      }
    }
    for (const li of bakedNow) lg.setShadow(li, ls.base[li], -1, 0);
    // Casings: the baked lights whose casings in reach changed bake again (none while
    // the ring and the option stay as they were).
    const ver = casings?.bits ? casings.bits.version : -1;
    if (ver !== ls.casingVer || !!casings !== ls.casingOn) {
      ls.casingVer = ver; ls.casingOn = !!casings;
      lights.forEach((l, li) => {
        if (ls.base[li] < 0 || bakedNow.includes(li)) return;
        if ((casings ? casingSig(l, casings.bits) : 0) === ls.sig[li]) return;
        bakeLight(li, casings);
        ls.casingRebakes++;
      });
    }
    if (bakedNow.length) ls.bakeMs += performance.now() - t0;
    // Movers: the baked lamps on screen (a lamp's shadow falls within its range: one
    // off screen changes nothing seen) with one in range, and those in range of each;
    // nearest the eye first, up to MOVER_TEXELS of tiles.
    const mv = moverLamps(eye, vp, movers, T);
    ls.moverLamps = mv.size;
    let mt = 0;
    for (const li of mv.keys()) mt += tilesOf(lights[li]);
    ls.moverPeak = Math.max(ls.moverPeak, Math.ceil(mt / 6) * 6); // in whole lamps' worth: fewer pool regrowths
    // Live: score the baked lights by the players near them, keep the top n.
    const n = Math.min(MAX_SHADOW_SLOTS, count | 0);
    ensurePool(n, ls.moverPeak);
    if (n || ls.moverPeak) {
      const onScreen = (p) => !vp || sphereInFrustum(vp, [p[0], p[1] + 0.9, p[2]], 1);
      const scores = lights.map((l, i) => (ls.base[i] >= 0 ? dynamicScore(l, players, eye, onScreen) : 0));
      const picks = new Set(pickDynamic(scores, n, new Set([...ls.live].filter(([, e]) => e.target && !e.mv).map(([i]) => i))));
      for (const [li, e] of ls.live) {
        e.target = picks.has(li) || mv.has(li) ? 1 : 0;
        if (e.mv && !mv.has(li) && !picks.has(li)) e.w = 0; // its mover went out of range: no fade (its slot is for the next one)
        e.mv = mv.has(li);
      }
      for (const li of [...mv.keys(), ...picks]) {
        if (ls.live.has(li)) continue;
        const k = tilesOf(lights[li]), base = allocTiles(ls.dynUsed, k);
        if (base < 0) continue; // the pool is full of fading lights: next frame
        // A mover's shadow is there at once (it came into range, nothing to fade from); players' fade in.
        ls.live.set(li, { base, n: k, w: mv.has(li) ? 1 : 0, target: 1, had: -1, mv: mv.has(li), faces: new Uint8Array(k) });
      }
      for (const [li, e] of ls.live) {
        e.w = e.mv ? 1 : fadeToward(e.w, e.target, dt, FADE_S);
        if (!e.w && !e.target) { ls.dynUsed.fill(0, e.base, e.base + e.n); ls.live.delete(li); lg.setShadow(li, ls.base[li], -1, 0); continue; }
        const casters = castersFor(lights[li], solids), mc = mv.get(li);
        if (mc) { for (const c of mc) casters.push(c); ls.moverRenders++; }
        if (e.had === 0 && !casters.length) { lg.setShadow(li, ls.base[li], e.base, e.w); continue; } // still clean
        // Per tile (a point lamp's cube face): copy the static tile in and draw the casters
        // in its view on top, where one is now or was drawn last time (to clear it); a
        // tile clean then and now keeps its copy. A fresh entry copies every tile.
        const fresh = e.had < 0;
        let drew = false;
        for (let f = 0; f < e.n; f++) {
          const vpf = ls.mats.subarray((ls.base[li] + f) * 20, (ls.base[li] + f) * 20 + 16);
          const inView = casters.filter((c) => sphereInFrustum(vpf, [c.m[12], c.m[13], c.m[14]], boundRadius(c)));
          if (!fresh && !inView.length && !e.faces[f]) continue;
          const [sx, sy] = tileXY(ls.base[li] + f, lay.cols), [dx, dy] = tileXY(e.base + f, ls.dynCols);
          dev.copy(sx * T, sy * T, dx * T, dy * T, T);
          if (inView.length) { dev.casters(vpf, dx * T, dy * T, T, inView); drew = true; }
          e.faces[f] = inView.length ? 1 : 0;
          ls.tileRenders++;
        }
        if (drew) ls.solidRenders++;
        e.had = casters.length;
        lg.setShadow(li, ls.base[li], e.base, e.w);
      }
    }
    dev.end();
  }
  // The uniforms of gen/glsl/lights.js's lamp shadows (uLSOn ... uLDCols).
  function uniformValues() {
    const lay = ls.lay;
    if (!lay) return { uLSOn: 0 };
    return {
      uLSOn: ls.baked ? 1 : 0, uLSFilter: ls.filter, uLSTile: lay.tile, uLSAtlas: [lay.width, lay.height], uLSCols: lay.cols,
      uLDAtlas: [ls.dynCols * lay.tile, Math.max(1, Math.ceil(ls.dynCap / ls.dynCols)) * lay.tile], uLDCols: ls.dynCols,
    };
  }
  // Queued: the fixed lamps still to bake, and the pool's picked ones not in yet (before
  // the first frame has picked: at least 1, so a caller baking "until none queued" frames on).
  const queued = () => ls.queue.length + (ls.pool ? (ls.framed ? ls.pq.length : Math.max(1, ls.pq.length)) : 0);
  const stats = (cpuMs, gpuMs) => ({
    lightShadowTiles: ls.lay?.tiles ?? 0, lightShadowBaked: ls.baked, lightShadowQueued: queued(), lightShadowSize: ls.lay?.tile ?? 0,
    lightShadowMode: ls.sel.split(":")[0], lightShadowLamps: ls.lamps, lightShadowPool: ls.pool?.n ?? 0, lightShadowBakes: ls.bakes, lightShadowEvictions: ls.evictions,
    lightShadowBakeMs: ls.bakeMs, lightShadowKB: Math.round((ls.bytes + (ls.dynCap ? ls.dynCols * ls.lay.tile * Math.ceil(ls.dynCap / ls.dynCols) * ls.lay.tile * 2 : 0)) / 1024),
    lightShadows: [...ls.live.values()].filter((e) => e.target && !e.mv).length, lightShadowBudget: ls.dynCap > ls.moverPeak ? (ls.dynCap - ls.moverPeak) / 6 - 1 : 0,
    lightShadowCpuMs: ls.lay ? cpuMs : 0, lightShadowGpuMs: ls.lay ? gpuMs : null,
    lightShadowMapRenders: ls.mapRenders, lightShadowSolidRenders: ls.solidRenders, lightShadowCasingRebakes: ls.casingRebakes,
    lightShadowMoverLamps: ls.moverLamps, lightShadowMoverRenders: ls.moverRenders, lightShadowTileRenders: ls.tileRenders,
  });
  return {
    setup, free, frame, select, uniformValues, stats,
    bakeAll: () => { ls.bakeAll = true; return queued(); },
    baked: () => ls.baked, has: () => !!ls.lay,
  };
}

// What the lamps' shadows really are on this renderer: the tracer's shadow rays, or the
// raster's shadow maps (r_lamp_shadows: which lamps, baked so far, the "near" pool).
export function lampShadowText(r, ms) {
  const rt = r.rt;
  if (rt) return rt.lampsTraced ? `lamp shadows: traced, ${rt.lampsTraced} lamps (${rt.shadows ?? "hard"}${rt.shadowLights ? `, the ${rt.shadowLights} strongest per pixel, the rest ${rt.shadowRest}` : ""})` : "no lamp shadows (every lamp in a fixture)";
  const mode = r.lightShadowMode === "near" ? `near: flagged + ${r.lightShadowPool ? `the ${r.lightShadowPool} nearest of the others` : "every other"}` : r.lightShadowMode;
  if (!r.lightShadowTiles) return `no lamp shadows (${mode}: ${r.lightShadowMode === "flagged" ? "this map flags none" : "no lamp out of a fixture"})`;
  return `lamp shadows (${mode}): ${r.lightShadowBaked}/${r.lightShadowLamps} lamps baked${r.lightShadowQueued ? ` (${r.lightShadowQueued} to go)` : ""}${r.lightShadowPool ? `, ${r.lightShadowEvictions} pushed out` : ""}, ${r.lightShadowTiles} tiles ${r.lightShadowSize}², ${r.lightShadowKB} KB, bake ${r.lightShadowBakeMs.toFixed(0)} ms · live ${r.lightShadows}/${r.lightShadowBudget} cpu ${ms(r.lightShadowCpuMs)} gpu ${ms(r.lightShadowGpuMs)} · player redraws ${r.lightShadowSolidRenders}${r.lightShadowMoverLamps ? ` · movers: ${r.lightShadowMoverLamps} lamps live` : ""}`;
}

// The casings a lamp's static tiles hold: a sum over the records within its reach (its
// range plus a casing's length) of their slot, place and turn, 0 for none. Any casing
// landing, moving or recycled in reach changes it (bits: a casings ring, CASING_STRIDE
// floats a record: pos.xyz, kind, yaw, tilt, roll).
export function casingSig(l, bits) {
  if (!bits?.count) return 0;
  const d = bits.data, st = bits.stride, r2 = (l.range + 0.1) ** 2;
  let h = 0;
  for (let i = 0; i < bits.count; i++) {
    const o = i * st, dx = d[o] - l.pos[0], dy = d[o + 1] - l.pos[1], dz = d[o + 2] - l.pos[2];
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    h += 1 + (i + 1) * 1e-3 + d[o] * 12.9898 + d[o + 1] * 78.233 + d[o + 2] * 37.719 + d[o + 4] * 3.1 + d[o + 5] * 1.7 + d[o + 6] * 2.3 + d[o + 3] * 0.37;
  }
  return h;
}

// ---- cube shadows for dynamic lights: which solids cast ----
// Solids near a light that cast (not glowing, not see-through), and not those the
// light sits in (the shooter's own gun: they'd shadow everything).
export function dynCasters(l, solids) {
  const out = [];
  for (const sd of solids) {
    if (sd.emit >= 1 || sd.alpha < 1) continue;
    const m = sd.m, sx = Math.hypot(m[0], m[1], m[2]), sy = Math.hypot(m[4], m[5], m[6]), sz = Math.hypot(m[8], m[9], m[10]);
    const dx = m[12] - l.pos[0], dy = m[13] - l.pos[1], dz = m[14] - l.pos[2], d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= (l.range + sx + sy + sz) ** 2) continue;
    if (Math.sqrt(d2) <= 0.5 * Math.max(sx, sy, sz) + 0.15) continue;
    out.push(sd);
  }
  return out;
}
export { shadowViews };

// A light list padded to whole rows of LIST_W (the list texture's width).
export function listRows(l) {
  const rows = Math.max(1, Math.ceil(l.length / LIST_W));
  const list = new Uint16Array(rows * LIST_W);
  list.set(l);
  return list;
}
