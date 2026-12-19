# Profiling: where a frame (and a server tick) goes

Two profilers, one idea: every frame (client) or tick (server) is split into named
sections, timed, and summarised over a rolling window as mean, p95, p99, max and calls
per frame. Both report wall time, so they never touch gameplay.

## Client: `cl_showprof`, `prof_dump`, `prof_reset`

| | |
|---|---|
| `cl_showprof 1` | the overlay (top left, under `cl_showfps`): **what limits the frame rate**, the GPU, resolution and refresh rate, frame/CPU/idle/GPU ms, and the six sections costing the most (self time, GPU ms in brackets) |
| `cl_showprof 2` | the whole tree: per section CPU mean, self, p95, p99, max, calls per frame, and GPU mean/p95 |
| `prof_dump` | prints the `cl_showprof 2` table into the console (copy it into a bug report) |
| `prof_reset` | starts the window afresh |
| Options → Video | "Frame profiler" next to "Show FPS" |

The profiler only runs while `cl_showprof` or `cl_showfps` is on (or a bench asks). Off,
every `begin`/`end` is one boolean check (~0.6 µs a frame for all of them); on, ~3 µs a
frame for ~30 sections plus one GPU timer query per render pass. The overlay's text is
rebuilt 4 times a second, never per frame.

### The verdict (top line)

`verdict()` in `web/engine/prof.js` (pure, unit tested) reads the window:

- **GPU-bound**: the GPU's time for the frame (timer queries, scaled by the frames that drew
  anything; or a bench's `gpu-wait`) is ≥ 80 % of the frame interval. It names the heaviest GPU pass. Lower `r_render_scale`,
  `r_shadow_quality`, `r_aa`, `r_light_shadows`.
- **CPU-bound**: the main thread's measured work is ≥ 80 % of the frame. It names the
  section with the most self time.
- **Capped by fps_max** / **Holding the display's N Hz (vsync)**: the frame interval is
  the cap or the refresh; the rest is headroom ("x % of the frame used").
  The refresh is the display's, measured from rAF deltas (`refreshFrom` in
  `web/engine/loop.js`): a renderer that can't keep up makes the deltas whole multiples
  of it, which keep the measured refresh, so neither "N Hz" nor a cap derived from it
  (refresh − 3, refresh/n) follows a falling frame rate. The fps overlay's pacing line says
  what applies: `vsync 120 Hz · no cap · rendering 47 fps`, `cap 60 (every 2nd refresh)`,
  `cap 117 (latency limiter, refresh − 3)`, `unlocked (display 120 Hz) · cap 1000`.
- **Throttled by the browser**: frames far slower than the refresh with CPU and GPU idle
  (power saving, the window not focused). **Background tab**: `document.hidden`.
- **Probably GPU-bound (this browser can't time the GPU)**: no
  `EXT_disjoint_timer_query_webgl2` (Firefox, Safari), slow frames, idle CPU.

### Sections

Time between two frame boundaries that no top-level section covers is **idle**: waiting
for vsync or the cap, the browser's own work (compositing, input, GC).

| section | what |
|---|---|
| `frame` | the loop's tick (`main.js frame`); its self time is the glue between the steps |
| `frame/link` | the link status, a replay's clock |
| `frame/input` | mouse look, observer camera |
| `frame/predict` | our commands: built, sent and predicted (`simTick`), the reconciliation offset's decay |
| `frame/world` | cosmetics: puffs, bursts, rounds, hums, boats, editor, grenades, debris, damage numbers |
| `frame/mapload` | handing a new map to the renderer (the light grid and meshes are built here) |
| `frame/render/view` | camera, viewmodel, crosshair, damage HUD |
| `frame/render/remotes` | other players interpolated (`remotes.sample`) |
| `frame/render/scene` | every solid to draw: player models, corpses, items, grenades, effects |
| `frame/render/gfx` | the renderer (`engine/gl.js frame`); its GPU column is the whole frame's GPU time |
| `.../gfx/shadow` | the sun's shadow maps (map + solids into the depth map, once per cascade: `r_shadow_cascades`; the overlay's `shadows` line names the cascades' texel sizes in cm) |
| `.../gfx/pcss` | `r_shadow_aa pcss`: each sun cascade's depth copied at half size (the nearest of 2x2) for the blocker search (`engine/shadowpcss.js`) |
| `.../gfx/moments` | `r_shadow_aa moments`: each sun cascade's depth into blurred exponential moments (two passes a cascade, `engine/shadowmoments.js`) |
| `.../gfx/lights` | light culling, dynamic light updates (CPU only) |
| `.../gfx/lamps` | lamp shadows: baking static tiles, players drawn into live ones, and the movers into the on-screen lamps they are in range of (docs/physics.md, movers' shadows) |
| `.../gfx/dynshadow` | cube shadows of dynamic lights (muzzle flashes): rendered once when a flash starts, the map's columns within its range only (`engine/meshchunks.js`). With `r_dynflood 0` (the default) they are the flashes' only occlusion; a flash's main-thread cost is the pool add, no flood. With `r_dynflood 1` the add floods the light grid (`net/shot/light/add/mask`, `upload` for a remote shot) |
| `.../gfx/setup` | packing lights, contact blobs, programs, binding textures, the render target, clear |
| `.../gfx/sky`, `world`, `marks`, `solids`, `viewmodel`, `post` | the main passes: sky, the map (and escalator treads), bullet holes and casings (instanced), solids, the viewmodel, the AA/upscale resolve. On WebGPU (`r_renderer webgpu`) sky to solids are one render pass, under `.../gfx/scene`, which has their GPU time |
| `.../gfx/submit` | the frame's fence, `flush` (and `finish` with `r_finish`) |
| `frame/render/hud` | radar, screen effects, name tags |
| `net` | socket messages between frames: `decode` (JSON / delta snapshots), then one section per message type (`snap`: `remotes` ingest, `reconcile`) |
| `ui` | Preact re-rendering the HUD and menus (batched, after the frame) |
| `audio` | building WebAudio graphs for sounds (top level, or inside the section that played them) |
| `gpu-wait` | benches only: waiting for the GPU to finish the frame (`gl.readPixels`; WebGPU: `onSubmittedWorkDone`) |

GPU times come from `EXT_disjoint_timer_query_webgl2`: one `TIME_ELAPSED` query per pass,
back to back (queries can't nest), so the passes add up to the frame. Results arrive a
few frames later (WebGL hands them out only between tasks); at most 6 frames are in
flight, a disjoint event throws them away. Without the extension the GPU column says `n/a`.
On WebGPU they come from `timestamp-query`: a begin/end pair per render pass, the pass's
time going to the section open when it began, read back through a small ring of map
buffers (`engine/gpu/renderer.js`).

**ANGLE on Metal (Chrome on a Mac) times a frame, not its passes** (`engine/gputimer.js`,
tk_8293f5b9). There each timer query ends Metal's command buffer, so a query per pass split the frame
into a buffer per pass and the profiler cost the frame it measured: de_legacy's WebGL frame on an M4
read 14.8 ms with it, 8.3 with it off (WebGPU 8.9). So on ANGLE-Metal the profiler and the benches
get one `TIME_ELAPSED` query round the whole frame (the GPU frame time, no per-pass GPU column; the
verdict says so), and `cl_showfps` alone gets none: the fps overlay costs nothing there
(`gpu frame n/a`). Every other GPU keeps a query per pass. `gfx.stats().gpuTimerMode` says which.

**Apple GPUs ramp their clocks up under load (DVFS).** After idle, the first 20-80 frames ran at about
twice the warm frame time on both APIs (rc_infinite_loop on an M4: ~10 ms, then ~4.7), so a short
run, or alternating runs, read bimodal. `bench` and `profile` draw `WARM_FRAMES` (120) untimed,
synced frames first (`opts.warm`, reported as `warm`; `web/game/benchrun.js`); the short nightly
profile (`-perf-frames`) drops them. Compare warm numbers only.

## Headless: test API and `cmd/sim`

- `__cs.prof()`: the current window (`table()` rows, verdict, the `cl_showprof 2` text).
- `__cs.profile(n, {dt, label, warm})`: n drawn frames, each waited for on the GPU, over every
  frame (not the 1.5 s window), after `warm` untimed ones (default 120: DVFS above); pushed to
  `state().prof.log`. `__cs.bench(n, {lights, dt, warm})` the same for the renderer's own counters.
  Both lift the frames-in-flight fence (`r_gpu_fence`; desktop WebGL keeps 1): WebGL updates a fence
  only between tasks, and under it a bench drew one frame of its n (tk_8293f5b9).
  A benched profile's verdict judges the frame's work, not the wall between frames: CPU (busy minus
  `gpu-wait`) plus GPU (the timer's, else the wait), one after the other as the bench runs them, with
  the fps they allow (`benched` in the log). The wall between benched frames also holds the sync's
  own cost (its readback: ~2 ms of a 7.5 ms `gpu-wait` on ANGLE-Metal) and the idle task the bench
  yields between frames: de_legacy on an M4 read "78 fps" from it at ~160 real (tk_a87ce602).
  `profile.md` labels that number "between frames". The in-game verdict (`cl_showprof`) has no
  `gpu-wait`: it judges the loop's real frame interval.
  `{live: true}`: the game's own loop draws the n frames instead (requestAnimationFrame, its
  pacing, nothing waiting on the GPU): `frameMs` is the presented frame interval, what a player
  gets. Waiting on the GPU after every frame overstates a frame, on WebGPU most
  (`onSubmittedWorkDone` resolves late): read the benched run for where the time goes, the live
  one for the frame rate (tk_9cc620db). `state().prof` also has the
  overlay's text and the sections measured.
- `go run ./cmd/sim perf-profile` (realtime, nightly): profiles every competitive map from
  vibe's spawn and writes `out/snapshots/perf-profile/profile.md`, also printed to the log
  and the CI job summary, plus snapshots of the overlay at `cl_showprof 2` and `1` on de_slop.
  Headless Chrome renders with SwiftShader (software GL): the GPU is the CPU, so compare
  sections within a run, never across machines.
- `go run ./cmd/sim -gpu hw -j 1 perf-profile` profiles on the machine's real GPU instead
  (ANGLE on Vulkan / the WebGPU hardware adapter; TESTING.md): GPU timer queries measure the
  GPU, not a CPU rasteriser, so the `gfx/*` GPU columns mean what they say. The log names the
  adapter per client, and the run fails if it came up on SwiftShader.

## On a real GPU: an AMD Vega iGPU (`cmd/sim -gpu hw`)

The questions SwiftShader's numbers left open, on real hardware: an AMD Radeon Vega iGPU
(Ryzen 5000 "Renoir", Mesa RADV; WebGL through ANGLE on Vulkan, WebGPU's hardware adapter),
headless Chrome, 960×540 unless said, GPU ms from the timer / timestamp queries (real on
hardware), medians of 5 interleaved A/B rounds of 30 frames each (`profile`), on an otherwise
idle machine. An iGPU sits well under a desktop card: read the ratios.

What carries over from SwiftShader and what doesn't:

- **Speed**: 100–200× SwiftShader for the tracer (de_rackmount's spawn `hard`, 480×270 rays:
  1799 -> 17.9 ms; lab_lights 1075 -> 5.0 ms). The raster renderers draw the competitive maps in
  1.2–2.8 GPU ms. The renderer + perf-profile* scenarios: 98 s -> 12 s for renderer-webgpu +
  renderer-pathtrace.
- **Ray tracer shadows** (docs/raytrace.md "Soft shadows"): cone ≈ `hard` under many lamps
  (0.93–0.98×) and 1.55× under lab_lights' spots; `denoise 2` 1.56–1.77×, `denoise 4` 2.3–3.2×.
  SwiftShader had it the other way round (cone 2.2–2.6×, denoise 4 1.4–2.2×).
- **`r_pt_accel`** (docs/raytrace.md "Acceleration structures"): grid / grid2 0.40–0.50× SAH
  (SwiftShader 0.80–0.90×); SAH, median and LBVH within 4% of each other.
- **Lit tracer on gs_megabyte / cq_moonshot**: compiles and draws in every variant (SwiftShader's
  GPU process dies compiling it).
- **`r_lamp_shadows` flagged vs near (16)**, whole-frame GPU ms:

  | map | WebGL flagged | WebGL near | WebGPU flagged | WebGPU near |
  |---|---:|---:|---:|---:|
  | de_rackmount | 1.80 | 2.46 (+0.66) | 1.91 | 2.68 (+0.77) |
  | cq_moonshot | 2.25 | 2.53 (+0.28) | 2.57 | 2.82 (+0.25) |
  | de_stack | 1.89 | 2.05 (+0.16) | 2.01 | 2.23 (+0.22) |
  | he_merge_hell | 1.23 | 1.29 (+0.06) | 1.39 | 1.50 (+0.11) |
  | gs_megabyte | 1.61 | 1.63 (+0.02) | – | – |

  SwiftShader's +22–150% a frame (why software renderers default to `flagged`) is at most
  +0.8 ms on the Vega, inside any frame budget: `near` stays the hardware default.
  (WebGPU gs_megabyte: its lamp bake stalls after switching from `near` on another map to
  `flagged`, on SwiftShader too; a bug of its own, not a cost.)
- **Frames in flight** (`r_gpu_fence`, engine/inflight.js). Desktop WebGL 2 keeps 1 frame in flight by
  default (tk_8293f5b9: on the operator's Mac, ANGLE on Metal, the driver's queue was 4 frames deep,
  ~120 ms input to photon; fence 1 cut it with the frame rate unchanged). Phones and tablets
  (`pointer: coarse`) never get a fence by default: limiting their queue broke things. Otherwise the
  default is the driver's own queue (no fence), `cl_loop unlocked` included; the one exception is `r_late_input` on
  WebGPU and the ray tracer, which keeps 1 (late latch submits off rAF's pacing, and that is where
  the tracer's queue once ran away on de_rackmount until the page stalled: tk_e3d15604). An
  explicit `r_gpu_fence` 1 or 2 always wins.

  Earlier, the live loop on de_rackmount's spawn, 1280×720, 5 rounds of 3 s each (headless vsync: 60 Hz):

  | renderer | fence | presented fps | GPU ms a frame | latch -> GPU done ms |
  |---|---:|---:|---:|---:|
  | webgpu | 1 | 60 | 4.8 | 7.4 |
  | webgpu | 2 | 60 | 4.8 | 7.4 |
  | pathtrace | 1 | 7.9 | 114.5 | 120 |
  | pathtrace | 2 | 8.7 | 115.0 | 217 |

  GPU-bound for 60 s with no fence (`-gpu hw`, a Vega iGPU, de_rackmount, `r_pt_shadows cone`,
  1920×1080, sampled every 10 s): the queue settles a few frames deep and **stays flat**, with or
  without late latch and unlocked; it never grew on this machine:

  | renderer, scale | mode | in flight | latch -> GPU done ms | presented fps |
  |---|---|---:|---:|---:|
  | pathtrace 100% (223 ms a frame) | no fence | 6–7 | 1134–1439 | 4–6 |
  | pathtrace 100% | no fence, late latch | 6–8 | 1152–1513 | 3–4.5 |
  | pathtrace 100% | fence 1 | 1 | 227 | 4.3 |
  | pathtrace 100% | no fence, unlocked | 2 | 1342–1739 | 0.6–0.8 |
  | pathtrace 200% (880 ms) | no fence | 3 | 3336–4592 | 0.3–0.6 |
  | pathtrace 200% | no fence, late latch | 2–7 | 3675–5377 | 0.2–1.4 |
  | webgpu 200% (52 ms) | no fence | 4–7 | 252–275 | 18–21 |
  | webgpu 200% | no fence, late latch | 6–8 | 265–311 | 17–20 |
  | webgpu 200% | fence 1 | 1 | 56 | 15 |
  | webgpu 200% | no fence, unlocked | 2 | 240–302 | 8–10 |
  | webgl 200% (46 ms) | no fence, unlocked | 2 | 210–275 | 9–11 |

  When the GPU keeps up, every setting gives the same frames. When it can't, the driver's queue
  costs about 5 frames of input-to-photon latency (4–5× fence 1's) for up to 20% more fps on
  raster and none on the tracer: a GPU-bound player is better off at `r_gpu_fence 1`, which
  stays a choice in Options (Performance: GPU queue limit).
- **Precision**: the GLSL hash (`gen/glsl/noise.js`: `fract(sin(dot(p, k)) * 43758.5453)`, the
  sky's stars too) gives different values on RADV than on SwiftShader (each GPU's `sin` rounds
  its own way), so wall damage, sand mottle and slime puddles land in other places per GPU. The
  pattern is just as random, only placed elsewhere: cosmetic, but no two GPUs draw a map quite
  alike, and luminance checks tuned on SwiftShader's pattern can sit at the edge (overlay-shadows).
- **Defaults that follow the GPU class** (`isSoftwareGpu`: `r_lamp_shadows`, `r_muzzle_light`)
  differ under `-gpu hw`: a scenario that counts lamp tiles pins `r_lamp_shadows`.

## Default graphics: what they cost (`perf-defaults`, `perf-defaults-webgpu`)

The defaults since 2026-11: 2 sun cascades (`r_shadow_cascades`, was 1), soft (`r_shadow_quality
2`) 2048² maps, casing shadows on (`r_casing_shadows`, was off), muzzle and effect lights on
(`r_muzzle_light`, `r_fx_lights`; off only on a software renderer). Phones keep 1 cascade and
no casing shadows (`PHONE_DEFAULTS`, docs/touch.md). `go run ./cmd/sim -gpu hw -j 1
perf-defaults perf-defaults-webgpu` on the Vega iGPU above (960×540): 512 casings lying around
the player (de_slop in the sun, de_rackmount's spawn under its lamps), medians of 5 interleaved
rounds of 30 frames each, GPU ms a frame (whole frame / its `gfx/shadow`):

| map | renderer | c1, casings off | c2, casings off | c2, casings on |
|---|---|---:|---:|---:|
| de_slop | WebGL | 1.51 / 0.25 | 2.24 / 0.71 | 2.28 / 0.76 |
| de_slop | WebGPU | 1.53 / 0.14 | 2.51 / 0.52 | 2.55 / 0.58 |
| de_rackmount | WebGL | 2.34 / 0.40 | 3.27 / 0.79 | 3.25 / 0.78 |
| de_rackmount | WebGPU | 2.43 / 0.22 | 3.70 / 0.59 | 3.70 / 0.63 |

- The second cascade: +0.7-1.3 ms a frame (+40-65 %), about half in its depth pass and half
  in the shading (picking and filtering a cascade per pixel). Still under 4 ms a frame on an iGPU.
- Casing shadows in the sun: +0.00-0.06 ms (one instanced draw per cascade).
- A firefight (`flashBench`: 4 muzzle lights starting at once, each rendering its cube shadow,
  wall ms with a GPU sync, 2 rounds of 3): the frame they start in +~1 ms with casing shadows
  (WebGL de_slop 3.9-4.0 -> 4.7-5.6, de_rackmount 5.1-5.4 -> 6.0-6.6; WebGPU de_slop 5.7-6.3 ->
  6.8-6.9, de_rackmount 7.3-7.4 -> 8.5-8.8); lit frames after it and frames without a flash the same.

## Casing shadows (`r_casing_shadows`): what they cost

On by default (off on phones). With it on, the casings (an instanced batch, `engine/instanced.js`) go into
every shadow: one instanced depth draw per sun cascade (`gfx/shadow`), into a lamp's static
tiles when the casings in its reach change (`gfx/lamps`: none while they lie still; a spray
under a lamp bakes its tiles again each frame a casing moves), into each face of a muzzle or
fire light's cube when it renders (`gfx/dynshadow`), and into the ray tracer's dynamic BVH
as oriented boxes only shadow rays hit (`rt.casingPrims`, built per frame:
`rt.dynamicBuildMs`). `gfx.casingDepthDraws` / `casingDepthCasings` count a frame's depth
draws, `lightShadowCasingRebakes` the lamps baked again.

A lying casing (~2 cm) is less than the normal offset each shadow lookup lifts its receiver
by, so the depth pass pulls the casings toward the light by that much (`sunPull`,
`pointPull`; along the light's rays: the footprint stays put) and the casings shade from a
point lifted off themselves. Whether a shadow shows at all is the map's texel: the sun's
nearest cascade (`r_shadow_cascades 3`: ~0.8 cm) and a narrow spot lamp (gs_megabyte's at
(0, 4.3, -6): ~2 cm on the floor) show them; gs_megabyte's wide ceiling panels (~40 cm a
texel on the floor) and a 128² muzzle cube (~4 cm at 2-3 m) are too coarse for a casing
lying still (one in the air near the flash does cast). The tracer's are exact.

`perf-casing-shadows` and `perf-casing-shadows-webgpu` (realtime) profile 512 lying casings
off then on. SwiftShader (headless, 960×540), the `gfx/shadow` GPU time, 3 cascades:

| | WebGL off | WebGL on | WebGPU off | WebGPU on |
|---|---|---|---|---|
| de_slop | 21.3 ms | 28.9 ms | 12.1 ms | 23.9 ms |
| gs_megabyte | 56.5 ms | 79.7 ms | 25.0 ms | 30.5 ms |

Lamps cost nothing while the casings lie still; the CPU side is under 0.1 ms. SwiftShader
rasterises in software, so 512 × 32 triangles per cascade show up; compare off and on on a
real GPU (`cl_showprof 2`, the same views) before reading anything into these.

## A pack of cars: `perf-race-grid`, `perf-race-grid-webgl` (tk_9cc620db)

rc_infinite_loop with a full grid (alice and 7 bots, 8 cars), 1280×720: 120-frame profiles on
the grid in the countdown, just off it (the pack together over the start straight's boost
pad), the same with one draw per shadow caster (`gfxOptions({instancedCasters: false})`: the
per-draw cost, `dynShadowCpuMs / dynShadowFrameDraws`, with a V8 `cpuProfile`) and 20 s into the
race; `rcon sv_prof` after each (the snapshot's `consoleText`). Manual: `go run ./cmd/sim -gpu hw
-j 1 perf-race-grid perf-race-grid-webgl` (or the perf workflow), never in the gate.

What it found (the Vega iGPU, WebGPU): the boost pads' lights move, so up to 8 cube shadows
were drawn again every frame, and each solid went into each cube face as a draw of its own:
~26,000 draws a frame off the grid, `gfx/dynshadow` 22.8 ms of CPU against 2.9 ms of GPU, a
62.7 ms frame. The shadow casters now go into every depth pass (the sun's cascades, lamps'
tiles, the lights' cube faces) as one instanced draw over a frame's buffer of their model
matrices (`depthSolids`, `DEPTH_INST_VS`; `casterDraws` in the stats, asserted by
race-fx-lights-webgpu): 1,245 draws, `dynshadow` 1.0 ms, an 18.2 ms frame (vsync). The server
stayed at 0.7 ms of its 10 ms tick.

A WebGPU draw's own CPU cost (the per-solid run: `dynshadow` ms over `dynShadowDrawsTotal`): it
was 2.73 µs (our JS 1.91, the API calls 0.68) against WebGL's 0.21. The pipeline's key string was
built every draw, `writeUniform` parsed its type string every call, the pipeline, index and vertex
buffers were set again every draw and each `setBindGroup` got a new offsets array. Now the pipeline
is cached per (program, state), `writeUniform` keeps a writer per field (a mat4 is one `set`),
`draw` sets only what changed in the pass (one reused `Uint32Array` of offsets; D copied and group
0 bound again only when it changed): 0.38 µs (JS 0.17, API 0.14). The rest is `setBindGroup` with
dynamic offsets on every draw whose per-draw uniforms change (WebGL: `uniformMatrix4fv`, 0.09);
per-draw data in a storage buffer indexed by `instance_index` would remove it (not done: at ~1.2k
draws a frame it is ~0.2 ms).

WebGL 2 draws the casters the same way (`gl.js depthCasters`: the matrices into an instanced
attribute buffer once a frame, `drawElementsInstanced`): off the grid 25.8 -> 18.8 ms a frame,
`dynshadow` 3.0 ms CPU + 5.8 ms GPU -> 1.3 + 1.4 (medians of three runs; race-fx-lights asserts
`casterDraws`).

**Where the GPU can't time passes** (WebGL 2 on ANGLE/Metal: every pass reads ~the same, the whole
command buffer; tk_8293f5b9): `r_debug_skip <pass>` leaves one pass out of every frame on either raster
renderer, so its cost reads off the fps; `/dev/matprobe.html?renderer=webgl|webgpu` (and the benches
`perf-matprobe`, `perf-matprobe-webgpu`) puts each material on a wall filling the screen, drawn 16 frames a
refresh, and lists ms a frame per material and over the sky alone: the two renderers side by side show
a material that costs more per pixel on one. On the Vega at 1280×720 they are within ±0.3 ms of each
other for every material (24 frames a refresh).

Live (`profile` `live`), after these: both renderers hold the display's 60 Hz on the grid, off it and
mid-race (WebGPU 54-71 % of the frame used, WebGL 47-70 %), where the benched runs said 18-25 ms.

## Server: `sv_prof`

`rcon sv_prof` (admin; the MCP's `server_profile` tool returns the same as JSON) prints the
100 Hz tick over the last 200 ticks (2 s): the whole tick against its 10 ms budget, then each
section largest first. `sv_prof reset` measures afresh.

| section | what |
|---|---|
| `vote` | the map vote (a finished one changes the map) |
| `nades` | grenades in flight, refills |
| `editors` | map-editor sessions |
| `ai` | playing bots think and queue their command |
| `puppets` | MCP puppets' scripted commands |
| `cmds` | every queued command run (`simTick` → `runCmd`: movement, weapons, hits) |
| `boats`, `round`, `bots`, `items` | boats, the round state machine, target bots, item respawns |
| `history` | lag-compensation history |
| `snapshot` | build, encode and queue every player's snapshot (the net codec) |
| `tv` | the replay recorder's frame |
| `mcp` | the MCP's observer snapshot |

The server reads the wall clock only in `profClock` (allowed in `TestWallNowOnlyWhereAllowed`:
a report of how long work took); tests inject a scripted clock (`Server.prof.now`).

## Shader compiles mid-game: `lateCompiles`

Both renderers list the programs (WebGL) or pipelines (WebGPU, those created
synchronously) made while no map was loading, in `gfx.stats().lateCompiles` (and the test
state's `lateCompiles`): a variant first needed mid-game (the first dynamic light, a
render state not seen before) is a frame that waits on the driver, a spike on a phone
(tk_e6e1b1f1). race-pickups and stunt-boostpad assert none on the way through power-ups and
boost pads; a settings change that needs a new variant (race-fx-lights-webgpu) lists its own.


## The car step's garbage: `web/engine/cargarbage.mjs`

`node web/engine/cargarbage.mjs [steps] [map] [x y z yaw]` drives the buggy at full
throttle with the client's physics (sim.gen.js) and prints the bytes each `StepCar`
allocates, by function (V8's sampling heap profiler, collected objects included). The
default is lab_stunt's loop lane; `1500 rc_infinite_loop -3 30 -2 0` is the loop's
start. The car step writes its vectors in place (`vAddTo`, `qRotS`, the World's
`carScratch` and `rig`: no new array per call; tk_6f02814a): 282 -> 39 KB per step on
lab_stunt, 251 -> 33 KB on rc_infinite_loop, the same bits (simdiff, TestCasesAgree,
the car's end position). The page (stunt-loop-phone at `-cpu-throttle 2`, its
`allocKB`/`gcs` per half second) allocates ~520 KB per sim tick besides: the next
lever is not the car step.

## Where a page's CPU goes: the `cpuProfile` scenario step

`{"client": "alice", "cpuProfile": "start"}` ... `{"client": "alice", "cpuProfile": "stop"}`
runs V8's sampling CPU profiler (100 us) on the page between the two steps and writes
`cpu-<client>.cpuprofile` next to the snapshots (DevTools' Performance panel opens it).
tk_ddfe6309 found with it, around perf-stunt-pack's replayAll profile, that a replay is
~92% the car step and that the page's step was ~5x node's (docs/shared-logic.md:
fixed float arrays are Float64Arrays).

## What a page allocates: the `heapProfile` scenario step

`{"client": "alice", "heapProfile": "start"}` ... `{"client": "alice", "heapProfile": "stop"}`
in a scenario runs V8's sampling heap profiler on the page between the two steps
(collected objects included: everything allocated, not only what lives) and writes
`heap-<client>.txt` next to its snapshots: the total, the top functions by the bytes they
allocated themselves, and the top call paths. stunt-loop-phone profiles its 30 s drive
(`go run ./cmd/sim -cpu-throttle 2 stunt-loop-phone`). tk_6f02814a, from that profile:
613 -> ~200-230 MB a drive (the probe's `allocKB`: ~13.6 -> ~7 MB/s while driving, GCs
0.78 -> ~0.35/s; the throttled page runs ~2x the sim ticks): net.js `delayTicks` sorted a
fresh copy of 3 s of arrival lateness with a JS comparator several times a frame (30%:
now a typed array's own sort), the delta codec's per-snapshot checksum and `toJSON`
(closures per node, a TextEncoder buffer per string: plain loops, an ASCII fast path),
the car model's ~5 matrices per part per frame (`trs`: one, the same bits), predict.js's
adopted records (`Object.entries`/`fromEntries`: loops, and the skip check compares
without a copy), carcam's `roadUpAt` (two arrays per road section per frame: scalars).
What is left: the decoder's value tree (`decNV`, `exact`'s BigInts, `toJSON`'s snapshot
object), the predictor's records, `CarDiscs`.
