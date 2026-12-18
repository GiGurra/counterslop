// One settings store behind both the options menu and the console cvars.
// Persisted to localStorage; every change notifies subscribers immediately.
import { parseLayout, layoutText } from "../engine/touch.js";
import { DEFAULT_BINDS, applyDiff, bindsDiff, bindKey, migrateMouseCodes } from "./binds.js";
import { XHAIR_CVARS } from "./xhair.js";

// touch_layout's value: the layout's normal text ("default" or nothing: ""); undefined if no entry parses.
function layoutCvar(raw) {
  const t = String(raw ?? "").trim();
  if (t === "" || t === "default" || t === '""') return "";
  const l = layoutText(parseLayout(t));
  return l || undefined;
}

// CS-style yaw: degrees per mouse count at sensitivity 1.
export const M_YAW = 0.022;

// Which renderers read a cvar: every r_* cvar carries `renderers` (settings.test.mjs
// checks), the ones not read by all of them a `why` per renderer that ignores it, and
// optionally `when(values, backend)`: it applies there after all (the ray tracer's hybrid
// shadows use the sun's shadow map). The Options menu disables a row whose cvar doesn't
// apply to the running renderer and shows the why (rendererGate); the console still sets
// it and says so. Checked against what each backend reads (game/main.js applyGfx,
// engine/gl.js, engine/gpu/renderer.js; docs/raytrace.md, docs/webgpu.md).
export const RENDERERS = ["webgl", "webgpu", "pathtrace"];
const ALL = { renderers: RENDERERS };
const RASTER = ["webgl", "webgpu"];
const WEBGL = { renderers: ["webgl"], why: {
  webgpu: "WebGL only: WebGPU has no such canvas flag or call",
  pathtrace: "WebGL only: the ray tracer runs on WebGPU, which has no such canvas flag or call",
} };
const notTraced = (what) => ({ pathtrace: `Not used by the ray tracer: ${what}` });
const SUN = { renderers: RASTER, why: notTraced("it traces the sun's shadows itself (only its hybrid shadows, r_pt_shadows hybrid, use the sun's shadow map)"),
  when: (v, b) => b === "pathtrace" && v.r_pt_shadows === "hybrid" };
const LAMPS = { renderers: RASTER, why: notTraced("it traces every lamp's shadow itself, players' included") };
const DYN = { renderers: RASTER, why: notTraced("it traces every muzzle and fire light's shadow itself") };
const RASTER_AA = { renderers: RASTER, why: notTraced("it has its own anti-aliasing (r_pt_antialias)") };
const PT = { renderers: ["pathtrace"], why: { webgl: "Ray tracer only (r_renderer pathtrace)", webgpu: "Ray tracer only (r_renderer pathtrace)" } };

// Why cvar k does nothing on backend (the running renderer) with these values, or null when it applies.
export function rendererGate(k, backend, v = values) {
  const c = CVARS[k];
  if (!c?.renderers || !backend || c.renderers.includes(backend) || c.when?.(v, backend)) return null;
  return c.why?.[backend] ?? `Not used by the ${backend} renderer`;
}

export const CVARS = {
  sensitivity: { def: 2.0, min: 0.05, max: 20, help: "mouse sensitivity, CS scale (0.022°/count × value)" },
  zoom_mode: { def: "toggle", enum: ["toggle", "hold"], help: "scope: toggle = right click zooms in/out (default); hold = zoom while the right button is held" },
  zoom_sensitivity_ratio: { def: 1, min: 0.1, max: 5, help: "scoped sensitivity multiplier; 1 = same on-screen speed as unzoomed" },
  m_rawinput: { def: 1, bool: true, help: "raw mouse counts (no OS acceleration) when the browser supports it" },
  m_invert_y: { def: 0, bool: true, help: "invert vertical mouse" },
  cl_touch: { def: "auto", enum: ["auto", "on", "off"], help: "touch controls (phones, tablets): a stick to move, drag to look, buttons to fire, jump, crouch...; auto = on where the main pointer is a finger (pointer: coarse), on, off" },
  touch_sensitivity: { def: 0.3, min: 0.02, max: 2, help: "touch look: degrees of turn per px dragged (zoom sensitivity and Invert Y apply as for the mouse)" },
  touch_fire_mode: { def: "tap", enum: ["tap", "button", "auto"], help: "touch controls: how to fire without the FIRE button: tap = tap anywhere on the look side, then touch again within a quarter second and hold: it fires while held and still aims (a plain drag only looks, so looking never shoots); button = only the FIRE button fires; auto = it fires by itself while the crosshair is on an enemy within touch_autofire_range (after touch_autofire_delay; no aim help: you still aim), FIRE too" },
  touch_autofire_range: { def: 40, min: 5, max: 200, step: 1, help: "touch auto-fire (touch_fire_mode auto): metres: an enemy further than this isn't fired at (nor beyond the gun's own range)" },
  touch_autofire_delay: { def: 100, min: 0, max: 500, step: 10, help: "touch auto-fire (touch_fire_mode auto): milliseconds the crosshair rests on an enemy before it fires" },
  touch_fire_left: { def: 0, bool: true, help: "touch controls: a second FIRE button on the left edge, under the radar: the left thumb fires while the right one aims (hold and drag aims too)" },
  touch_layout: { def: "", text: layoutCvar, help: "touch controls: where you moved the buttons (Options → Controls → Touch → Edit layout), per orientation: L.fire:0.520,0.640 is FIRE's centre in landscape at 52% of the width, 64% of the height (L landscape, P portrait; fire, fireleft, jump, duck, zoom, reload, use); touch_layout default puts them all back" },
  touch_gyro: { def: 0, bool: true, help: "touch controls: aim by turning the phone (its gyroscope; iOS asks for motion access when you turn it on)" },
  touch_steer: { def: "arrows", enum: ["arrows", "slider", "tilt"], help: "touch controls in a car: how the right thumb steers: arrows (left/right buttons, as A/D), slider (drag sideways from where the thumb lands: analog, back to straight on release), tilt (turn the phone like a wheel: full lock at 25°, calibrated as you get in; Android locks the screen's rotation while you drive in fullscreen, iOS Safari can't: keep it under its auto-rotate tilt or lock rotation in Control Centre)" },
  touch_gyro_sensitivity: { def: 1, min: 0.1, max: 5, help: "gyro aiming: degrees of view turn per degree the phone turns" },
  fps_limiter: { def: "even", enum: ["even", "latency"], help: "vsync-mode limiter: even = caps at refresh/n only (smooth), latency = any cap by skipping frames (may micro-stutter)" },
  fps_limit: { def: "off", enum: ["off", "custom", "auto"], help: "off = every refresh, custom = fps_max, auto = refresh − 3 (latency limiter only; the even limiter treats it as off)" },
  fps_max: { def: 72, min: 1, max: 1000, help: "vsync-mode cap when fps_limit is custom; the even limiter snaps it to refresh/n (fps_max 0 turns the cap off)" },
  fps_max_unlocked: { def: 1000, min: 0, max: 100000, int: true, help: "unlocked-mode tick cap, evenly paced (0 = uncapped; Options → Frame pacing when the loop is unlocked)" },
  r_gpu_fence: { ...ALL, def: 0, min: 0, max: 2, int: true, help: "experimental: max frames in flight on the GPU (fence-limited, Reflex-like); 0 = the default: 1 on WebGL on a desktop; off (the driver decides) on phones and tablets, and on WebGPU and the ray tracer except 1 with r_late_input there" },
  r_late_input: { ...ALL, def: 0, bool: true, help: "experimental: vsync mode renders as late as possible before the display deadline (later input latch); on WebGPU and the ray tracer it also limits the GPU queue to 1 frame unless r_gpu_fence says otherwise" },
  r_debug_skip: { renderers: ["webgl", "webgpu"], why: { pathtrace: "Not used by the ray tracer: its passes are traced, not rasterised" }, def: "off", enum: ["off", "sky", "world", "marks", "solids", "viewmodel", "shadow", "lamps", "dynshadow", "lights"], help: "debug: leave one render pass out of every frame (WebGL and WebGPU) to see what it costs by the fps where the GPU can't time passes (WebGL on a Mac): sky, world (the map), marks (decals, casings), solids (players, cars, props), viewmodel, shadow (the sun's), lamps (lamp shadow maps), dynshadow (muzzle and fire lights' shadows), lights (the map's local lights: the shaders without them, sky light everywhere); what it drew goes missing or stale" },
  r_finish: { ...WEBGL, def: 0, bool: true, help: "experimental: gl.finish() after every frame" },
  r_desynchronized: { ...WEBGL, def: 0, bool: true, help: "experimental: desynchronized (low-latency) WebGL canvas; applies live (a new renderer)" },
  r_renderer: { ...ALL, def: "webgpu", enum: ["webgl", "webgpu", "pathtrace"], help: "the renderer: webgpu (default), webgl (legacy: WebGL 2, for browsers without WebGPU), or pathtrace (experimental: a ray tracer on WebGPU, shadow rays for sun, lamps and muzzle lights); where WebGPU can't start (no navigator.gpu, no adapter or device) the game runs WebGL and says why (console, Options); applies live (a new renderer on a fresh canvas: the match, the connection and your player carry on)" },
  r_pt_antialias: { ...PT, def: "off", enum: ["off", "fxaa"], help: "ray tracer (r_renderer pathtrace): its anti-aliasing, kept apart from r_aa (the raster renderers' own, remembered for them): off, fxaa (post pass); render scale above 100% supersamples on top. Applies live" },
  r_pt_aa: { ...PT, def: 1, min: 0, max: 1, int: true, help: "ray tracer (r_renderer pathtrace): how its materials antialias their lines: 1 = derivatives from ray differentials (the material runs at both neighbouring pixels' points too, ~3x shading where it draws lines), 0 = the ray cone's width only (cheaper, wrong by each pattern's scale)" },
  r_pt_shadows: { ...PT, def: "hard", enum: ["hard", "rays", "contact", "cone", "hybrid", "denoise"], help: "ray tracer (r_renderer pathtrace): its shadows (sun, lamps, muzzle lights; docs/raytrace.md): hard = one ray per light, rays = the reference: r_pt_shadow_rays rays over each light's disc (soft, noisy at few), contact = one ray, the sun's penumbra from its blocker distance, blurred on screen, cone = one cone per light against the boxes' distance fields (soft), hybrid = the sun from the raster's shadow map (r_shadow_quality), lamps and muzzle lights by hard rays, denoise = r_pt_denoise_rays rays per light, the shadows then filtered on screen (edge-aware, sized by the penumbra). Default hard; cone is the recommended soft one (one cone per light, no noise)" },
  r_pt_shadow_debug: { ...PT, def: 0, min: 0, max: 3, int: true, help: "ray tracer, r_pt_shadows cone: debug view (0 off, 1 every light, 2 lamps and muzzle lights, 3 the sun): each pixel tinted by the branch that set its shadow (green: a lit centre's penumbra, red: a blocked centre's, teal: umbra at once, blue: too many boxes near the cone: hard; grey: lit)" },
  r_pt_shadow_rays: { ...PT, def: 16, min: 1, max: 64, int: true, help: "ray tracer: r_pt_shadows rays: the rays per light per pixel (1..64; cost grows with it)" },
  r_pt_denoise_rays: { ...PT, def: 4, min: 2, max: 8, int: true, help: "ray tracer: r_pt_shadows denoise: the rays per light per pixel before the filter (2..8; cost grows with it, noise falls)" },
  r_pt_shadow_lights: { ...PT, def: 0, min: 0, max: 8, int: true, help: "ray tracer: the shadow budget: per pixel only the N lights that light it most (the sun counts as one) cast the r_pt_shadows variant's shadow (0: every light; 1..8); the rest per r_pt_shadow_rest. Fewer is faster where many lamps overlap" },
  r_pt_shadow_rest: { ...PT, def: "hard", enum: ["hard", "off"], help: "ray tracer: the lights past r_pt_shadow_lights: hard = a hard shadow ray each (cheap, no light through walls), off = unshadowed (cheapest)" },
  r_pt_accel: { ...PT, def: "sah", enum: ["sah", "median", "lbvh", "grid", "grid2"], help: "ray tracer: the static acceleration structure (the map's boxes), to compare build time, memory and trace time (docs/raytrace.md): sah = a BVH by binned SAH (default), median = a BVH split at the median (cheaper build, worse tree), lbvh = a BVH from Morton codes (cheapest build, loosest tree), grid = a uniform grid (3D-DDA), grid2 = a two-level grid (crowded cells hold a grid of their own). With r_pt_shadows cone a grid is built as sah (the cone walks BVH nodes). Applies live (rebuilt; a grid's own pipeline compiles on first use)" },
  r_pt_accel_dyn: { ...PT, def: "sah", enum: ["sah", "grid"], help: "ray tracer: the dynamic acceleration structure (players, movers' parts, cars, casings: rebuilt every frame): sah = a BVH by binned SAH (default), grid = a uniform grid. With r_pt_shadows cone: sah. Applies live" },
  r_pt_accel_debug: { ...PT, def: 0, min: 0, max: 4, int: true, help: "ray tracer: the traversal heatmap: per pixel the steps (node box tests + primitive tests) its rays took through the acceleration structures, blue (few) to red and white (127+; every ray: 1023+): 0 off, 1 the primary ray, 2 every ray (shadow rays too), 3 the primary ray in the static structure, 4 in the dynamic one. Steps per pixel in the FPS overlay (cl_showfps)" },
  r_power_preference: { ...ALL, def: "default", enum: ["default", "high-performance", "low-power"], help: "experimental: the GPU power preference (WebGL's powerPreference, WebGPU's adapter); applies live (a new renderer)" },
  cl_loop: { def: "raf", enum: ["raf", "unlocked"], help: "raf = one frame per vsync, unlocked = experimental low-latency loop off vsync (fps_max_unlocked)" },
  cl_showfps: { def: 0, bool: true, help: "fps / frame-time / ping overlay" },
  cl_showprof: { def: 0, min: 0, max: 2, int: true, help: "frame-time profiler overlay: 0 off, 1 what limits the frame rate + the top sections, 2 the whole tree with p95/p99/max and GPU times (prof_dump prints it)" },
  r_shadow_quality: { ...SUN, def: 2, min: 0, max: 3, int: true, help: "sun shadows: 0 off, 1 hard, 2 soft, 3 softest (the kernel: r_shadow_filter)" },
  r_aa: { ...RASTER_AA, def: "auto", enum: ["auto", "off", "msaa2", "msaa4", "msaa8", "fxaa", "msaa4_fxaa"], help: "anti-aliasing: auto = the browser's MSAA, off, msaa2/4/8 (capped at what the GPU can do), fxaa (post pass), msaa4_fxaa; applies live (to or from auto on WebGL: a new renderer, the canvas's own MSAA flag)" },
  r_pattern_sharpness: { ...ALL, def: 0, min: 0, max: 100, int: true, help: "sharpness of the surface patterns (bricks, tiles, stripes) in the distance, like a texture LOD bias: 0 = filtered over the whole pixel (default, no shimmer), 100 = sharpest (more shimmer and moire)" },
  r_render_scale: { ...ALL, def: 100, min: 50, max: 200, int: true, help: "render resolution in % of the window: below 100 upscaled (faster on weak GPUs), above 100 supersampled (sharper, smoother, costs GPU)" },
  r_lamp_shadows: { ...LAMPS, def: "near", enum: ["flagged", "near", "all"], help: "which map lamps cast shadows (WebGL and WebGPU; the ray tracer traces every lamp): flagged = only the lamps the map asks for, near = those plus the r_lamp_shadow_count most important other lamps near you (baked as they come into reach), all = every lamp (baked once per map; most memory and bake time). Default flagged on a software renderer (SwiftShader, llvmpipe)" },
  r_lamp_shadow_filter: { ...LAMPS, def: "tent", enum: ["fast", "tent"], help: "how lamp shadow edges are softened: fast = 4 bilinear taps (an edge in small steps), tent = a smooth 5x5 tent from 9 bilinear taps (default; ~1 ms more on an integrated GPU at 720p in lamp-lit rooms; fast on phones)" },
  r_lamp_shadow_count: { ...LAMPS, def: 16, min: 4, max: 32, int: true, help: "with r_lamp_shadows near: how many other lamps near you get a shadow map (4-32; 6 tiles a lamp in the shadow atlas, up to 32 MB)" },
  r_light_shadows: { ...LAMPS, def: 4, min: 0, max: 8, int: true, help: "lamp shadows of players: the 0-8 shadow-casting map lights with players nearest the camera draw them in (drawn into the lamps that have a shadow map: r_lamp_shadows)" },
  r_decals: { ...ALL, def: 1, bool: true, help: "bullet holes where shots hit the map (they stay for the round)" },
  r_casings: { ...ALL, def: 1, bool: true, help: "ejected casings (they stay for the round)" },
  r_casing_shadows: { ...ALL, def: 1, bool: true, help: "with r_casings 1: casings cast shadows, into every shadow (the sun's cascades, the lamps', the muzzle and fire lights', the ray tracer's): an instanced depth draw per shadow map; see docs/profiling.md for its cost" },
  r_casing_shadow_dist: { ...ALL, def: 0, min: 0, max: 100, int: true, step: 5, help: "with r_casing_shadows: only casings within this many metres of the camera cast shadows (0: any distance); with r_casing_shadow_max the nearest first. Drawing keeps them all" },
  r_casing_shadow_max: { ...ALL, def: 0, min: 0, max: 512, int: true, step: 8, help: "with r_casing_shadows: at most this many casings cast shadows, the nearest the camera (0: every one, up to r_casings' 512). Drawing keeps them all" },
  r_muzzle_light: { ...ALL, def: 1, bool: true, help: "muzzle flashes light the room for a few frames (each through its own cube shadow: walls and crates stop it); 0: no dynamic lights at all. Default off on a software renderer (SwiftShader, llvmpipe...)" },
  r_fx_lights: { ...ALL, def: 1, bool: true, help: "effects light the scene (with r_muzzle_light): fires burn (fire grenade pools, burning cars and wrecks), HE and Stack Trace blasts flash, the cars' weapons flash when fired, rockets burn and orbs glow in flight, beams light along their length, car blasts and wrecks flash; past the 8 dynamic light slots the least important (dim, far) go unlit" },
  r_dynflood: { ...ALL, def: 0, bool: true, help: "experimental: muzzle lights flood the light grid from their cell (a per-shot mask, CPU on the main thread) instead of relying on shadow maps alone; then r_dynlight_shadows of them get a shadow, the rest light by the mask alone" },
  r_dynlight_shadows: { ...DYN, def: 2, min: 0, max: 4, int: true, help: "with r_dynflood 1: cube shadows for the 0-4 most important muzzle lights (your own shots first); the rest light by their flood mask. (r_dynflood 0: the 8 most important each get one, the rest aren't drawn)" },
  r_shadowmap_size: { ...SUN, def: 2048, min: 512, max: 4096, int: true, help: "sun shadow map resolution (rounded to a power of two), per cascade (r_shadow_cascades): GPU memory is cascades x size² x 4 bytes (4 x 4096² = 256 MB)" },
  r_shadow_cascades: { ...SUN, def: 2, min: 1, max: 4, int: true, help: "sun shadow cascades: 1 = one map over the whole map; 2 (default) - 4 = maps fitted to the view near the camera (2: to 8 m, 3: 5 / 16 m, 4: 3 / 8 / 20 m; sharp shadows of small things close by) + the whole map's for the rest; each costs a depth pass" },
  r_shadow_aa: { renderers: RASTER, why: notTraced("its shadows are traced (r_shadow_aa is the raster renderers' sun)"), def: "off", enum: ["off", "moments", "pcss"], help: "sun shadow anti-aliasing (r_shadow_quality 2, 3; docs/webgpu.md): off = the filter (r_shadow_filter), moments = exponential variance shadow maps (EVSM): each cascade's depth as blurred moments, sampled filtered: smooth edges with no PCF steps at any distance; some light bleeding where shadows overlap; pcss = percentage-closer soft shadows: the penumbra sized per pixel from the blockers' distance (sharp where a thing touches the ground, wide under a wall's top, also on the near cascades). Both a float pass over the shadow maps (EXT_color_buffer_float on WebGL)" },
  r_shadow_filter: { ...SUN, def: "tent", enum: ["grid", "tent", "disc"], help: "sun shadow softening (r_shadow_quality 2, 3): grid = 3x3 / 5x5 taps on a grid (the old look: a stepped edge shows as offset copies), tent = a smooth 5x5 / 7x7 tent from 9 / 16 bilinear taps (optimized PCF; default, same cost), disc = 8 / 16 taps on a disc turned per pixel (steps become fine noise)" },
  net_fakeloss: { def: 0, min: 0, max: 0.9, help: "testing: drop this fraction of command and snapshot packets" },
  net_fakedup: { def: 0, min: 0, max: 0.9, help: "testing: duplicate this fraction of command and snapshot packets" },
  net_fakejitter: { def: 0, min: 0, max: 500, int: true, help: "testing: delay everything by a varying 0..this many ms, in order (a TCP link with jitter)" },
  net_fakereorder: { def: 0, min: 0, max: 500, int: true, help: "testing: delay each command and snapshot packet by 0..this many ms on its own, so they overtake each other (datagrams)" },
  net_fakelag: { def: 0, min: 0, max: 1000, int: true, help: "testing: add this many ms of round-trip latency to the connection (half each way)" },
  cl_interp: { def: 0, min: 0, max: 0.25, help: "interpolation delay floor in seconds (CS cl_interp): other players are drawn at least this far in the past; 0 = adaptive only" },
  cl_debug_shots: { def: 0, bool: true, help: "print every shot to the console: the client's predicted hit vs the server's result" },
  cl_netdebug: { def: 0, bool: true, help: "net debug readout: commands sent/acked, backlog, server queue, tick drift, ping, prediction, last shot" },
  cl_radar: { def: 1, bool: true, help: "radar (top left): teammates, enemies your team sees, the Big Diff, the sites; the whole map shows with the scoreboard" },
  cl_radar_rotate: { def: 1, bool: true, help: "radar turns with your view (0: north up)" },
  cl_radar_scale: { def: 30, min: 10, max: 120, help: "radar range: metres from the centre to the edge" },
  cl_damage_numbers: { def: 0, bool: true, help: "floating damage numbers at your confirmed hits" },
  cl_ghost: { def: 1, bool: true, help: "race maps: a see-through ghost of your best run on the map (kept in this browser) races alongside you" },
  cl_carcam: { def: 1, bool: true, help: "driving a car: 1 chase camera behind it, 0 first person from the seat (V toggles)" },
  cl_reduce_flash: { def: 0, bool: true, help: "tone down bright flashes: a boost pad's hit (no screen flash, dim lights), its screen glow faint" },
  cl_carcam_tilt: { def: "road", enum: ["road", "car"], help: "driving a stunt car, what the chase camera tilts with: road = the road under the car (level on flat and gently banked or sloped roads, turning with loops, walls and corkscrews; the car pitches and rolls inside a steady view), car = the car's body (every bump and suspension move)" },
  cl_carcam_follow: { def: "auto", enum: ["auto", "on", "off"], help: "driving a car: the view (and the aim) turns to the car's heading; a look (drag, mouse) holds it, a second after the last it springs back; auto = on with the touch controls, off with the mouse (it aims)" },
  cl_showhitboxes: { def: 0, bool: true, help: "draw every player's server hitboxes (head/body/legs) as wireframes" },
  volume: { def: 0.5, min: 0, max: 1, help: "master volume" },
  snd_cache: { def: 1, bool: true, help: "1: a sound effect is synthesised as it plays the first time and rendered once in the background, later plays use that (less work per sound); 0: synthesise every play" },
  snd_hrtf: { def: 1, bool: true, help: "3D sound (HRTF): hear whether a sound is in front, behind, above or below you (0: plain stereo left/right); walls muffle either way" },
  cl_announcer: { def: 1, bool: true, help: "SlopVox kill-streak announcer on/off" },
  cl_captions: { def: 1, bool: true, help: "show announcer lines as centre text and taunts as subtitles" },
  announcer_volume: { def: 0.8, min: 0, max: 1, help: "announcer volume (on top of master volume)" },
  cl_buy_close: { def: 0, bool: true, help: "close the buy menu after a purchase (CS 1.6); 0 = it stays open on the categories so buys chain (B 4 2 6 1)" },
  cl_autorecord: { def: 0, bool: true, help: "off by default; 1 records the rounds you play as replays (what this client received; Replays in the menu: watch or save them; the last 30 rounds kept in memory)" },
  cl_music: { def: 1, bool: true, help: "music on/off: buy-time, warmup, match-end and MVP loops (never during live rounds) and short stingers" },
  music_volume: { def: 0.5, min: 0, max: 1, help: "music volume (on top of master volume)" },
  ...XHAIR_CVARS, // cl_crosshair*: Options -> Crosshair (xhair.js)
  cl_fullscreen: { def: 1, bool: true, help: "play in fullscreen with keyboard lock (Chromium), so Ctrl+W crouch-walks instead of closing the tab" },
};

// The defaults on a phone or a tablet (main.js: a finger is the main pointer): a
// mobile GPU's budget. Render at 75 % (upscaled; the canvas is already at most
// 1.5 x CSS px), hard sun shadows at 1024², shadow maps only for the lamps a map
// flags, no lamp shadows of players, one sun cascade (the second cost +0.7..1.3 GPU
// ms a frame, +40..65 %, on a Vega iGPU: docs/profiling.md) and no casing shadows (too
// small for one 1024² map over the whole map to show; +~1 ms on each muzzle light's
// cube). Only what the player hasn't set (settings.setDefaults); Options shows and changes each.
export const PHONE_DEFAULTS = { r_render_scale: 75, r_shadow_quality: 1, r_shadowmap_size: 1024, r_shadow_cascades: 1, r_casing_shadows: 0, r_lamp_shadows: "flagged", r_lamp_shadow_filter: "fast", r_light_shadows: 0 };

const KEY = "cs.settings";
const stored = new Set(); // the cvars the player's saved settings set (a changed default doesn't touch them)
let values = load();
const subs = new Set();

function load() {
  const v = Object.fromEntries(Object.entries(CVARS).map(([k, c]) => [k, c.def]));
  let binds = { ...DEFAULT_BINDS };
  try {
    const s = JSON.parse(localStorage.getItem(KEY) || "{}");
    if (!s._v) { // v1 saved every value, defaults included: drop the old defaults so new ones apply
      if (s.key_crouch === "KeyC") delete s.key_crouch;
      if (s.cl_fullscreen === 0) delete s.cl_fullscreen;
    }
    for (const k of Object.keys(CVARS)) if (k in s) { v[k] = coerce(k, s[k]) ?? v[k]; stored.add(k); }
    if ((s._v || 0) >= 4) binds = applyDiff(s.binds);
    else if (s._v === 3) binds = applyDiff(migrateMouseCodes(s.binds));
    else {
      // v1/v2: binds held only custom console binds, crouch had a key + an alt key.
      // Keep the player's primary crouch key, drop the alt.
      if (s.binds && typeof s.binds === "object") for (const [code, cmd] of Object.entries(s.binds)) if (typeof cmd === "string") binds[code] = cmd;
      if (typeof s.key_crouch === "string" && s.key_crouch) binds = bindKey(binds, s.key_crouch, "+duck").binds;
    }
  } catch {}
  v.binds = binds;
  return v;
}

// Only non-default values are stored, so changing a default reaches existing players.
function save() {
  const out = { _v: 4, binds: bindsDiff(values.binds) };
  stored.clear();
  for (const [k, c] of Object.entries(CVARS)) if (values[k] !== c.def) { out[k] = values[k]; stored.add(k); }
  try { localStorage.setItem(KEY, JSON.stringify(out)); } catch {}
}

// Parse a raw value for cvar k; returns undefined if invalid.
export function coerce(k, raw) {
  const c = CVARS[k];
  if (!c) return undefined;
  if (c.enum) return c.enum.includes(String(raw)) ? String(raw) : undefined;
  if (c.key) return typeof raw === "string" && raw ? raw : undefined;
  if (c.text) return c.text(raw); // its own parser: the normal form, or undefined
  if (c.color) { // #rrggbb (also rrggbb, #rgb)
    let m = /^#?([0-9a-f]{6})$/i.exec(String(raw).trim())?.[1];
    if (!m) m = /^#?([0-9a-f]{3})$/i.exec(String(raw).trim())?.[1]?.replace(/./g, "$&$&");
    return m ? `#${m.toLowerCase()}` : undefined;
  }
  let n = typeof raw === "boolean" ? +raw : parseFloat(raw);
  if (!Number.isFinite(n)) return undefined;
  if (c.bool) return n ? 1 : 0;
  if (c.int) n = Math.round(n);
  if (c.step) n = Math.round(n / c.step) * c.step;
  return Math.min(c.max, Math.max(c.min, n));
}

export const settings = {
  get: () => values,
  set(patch) {
    values = { ...values, ...patch };
    save();
    subs.forEach((f) => f(values));
  },
  subscribe(f) { subs.add(f); return () => subs.delete(f); },
  // Defaults that depend on the machine (main.js: muzzle lights off on a software
  // renderer): a cvar the player never set takes the new default; one they set keeps
  // their value, and from now on is saved only when it differs from the new default.
  setDefaults(patch) {
    const next = {};
    for (const [k, raw] of Object.entries(patch)) {
      const v = coerce(k, raw);
      if (v === undefined) continue;
      CVARS[k].def = v;
      if (!stored.has(k)) next[k] = v;
    }
    values = { ...values, ...next };
    subs.forEach((f) => f(values));
  },
  resetBinds() { settings.set({ binds: { ...DEFAULT_BINDS } }); },
  reset() { settings.set(Object.fromEntries(Object.entries(CVARS).map(([k, c]) => [k, c.def]))); }, // keeps binds
};

// Radians of view rotation per mouse count.
export const radPerCount = () => values.sensitivity * M_YAW * Math.PI / 180;
