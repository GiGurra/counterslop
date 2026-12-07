# The WebGPU renderer (the default)

WebGPU (`web/engine/gpu/renderer.js`) is the renderer, on every device: `r_renderer`
defaults to `webgpu`. WebGL 2 (`web/engine/gl.js`) is the legacy renderer: the automatic
fallback, and a player's choice for browsers without WebGPU. The ray tracer on WebGPU
(`r_renderer pathtrace`, docs/raytrace.md) stays experimental.

| | |
|---|---|
| console | `r_renderer webgpu` (default), `r_renderer webgl` (legacy), `r_renderer pathtrace` |
| Options → Renderer | "WebGPU", "WebGL 2 (legacy)" (hint: for browsers without WebGPU), "Ray traced (experimental, WebGPU)" |

Where WebGPU can't start (no `navigator.gpu`, no adapter or device, a throw while building
the renderer) the page runs WebGL and says why, in the game console ("...; running WebGL
(legacy)") and under the Options entry. A choice the player made is kept: settings store only
values that differ from the default, so a saved `webgl` stays WebGL. (Before WebGPU became the
default, WebGL was the default and so never saved: those players now start on WebGPU too.)
The switch is live: the match, the connection and the player carry on (below).

Plain http on a LAN address or a hostname (friends playing at `http://<lan-ip>:<port>`) is not a
secure context, and browsers expose `navigator.gpu` only in one: there the page runs WebGL 2 even in
a browser with WebGPU. The reason says so and what helps: "WebGPU needs HTTPS or localhost (this
page is plain http on <host>)" (`noWebGpuReason`, `engine/renderer.js`), not "this browser has no
WebGPU", which is kept for a secure page whose browser lacks it. `r_renderer` is not rewritten: only
what runs falls back, so the same browser gets WebGPU again over https or on localhost.
Scenarios `renderer-insecure-fallback` (saved webgpu: the player joins, moves, wins a round on WebGL)
and `renderer-insecure-fallback-pathtrace` (saved pathtrace) run on cmd/sim's `"insecure"` origin.

What hinges on the backend, with WebGPU the default: `r_aa auto` means our MSAA 4x target +
the post pass (WebGL: the canvas's own MSAA); frames in flight default to 2
(`engine/inflight.js`, WebGL's context blocks instead); the phone defaults
(`PHONE_DEFAULTS`) and the software-GPU defaults apply the same on both (they read the
adapter's name either way). The map previews and the garage draw with the backend the
page started with.

The test harness keeps WebGL for every scenario and case that doesn't name a renderer
(`cmd/sim` pins `r_renderer webgl` in each page's saved settings: their pixels and goldens
stay as they were and never depend on the machine's Chrome having a WebGPU adapter);
`"renderer": "default"` leaves the choice to the page (`renderer-default-touch`).

## How it fits

```
 game/main.js ─ engine/renderer.js createRendererFor(canvas, look, ctx, r_renderer)
                 ├─ engine/gl.js          createRenderer      (WebGL 2)
                 └─ engine/gpu/renderer.js createGpuRenderer  (WebGPU)
                       ├─ engine/shaders.js   the GLSL programs (one copy, gl.js compiles the same;
                       │                      decals and casings: engine/instanced.js)
                       ├─ engine/lightstate.js the light state both backends run (light grid +
                       │                      worker, dynamic lights, lamp-shadow scheduling)
                       └─ engine/gpu/wgsl.js  GLSL -> WGSL translator
```

Both backends return the same object (`RENDERER_API` in `engine/renderer.js`:
`setMap`, `frame`, `project`, `stats`, ...), so callers don't care which one runs;
`renderer.test.mjs` checks both return all of it.

### One copy of every shader: the translator

Materials (`web/assets/materials`), the `web/gen/glsl` chunks, the sky and the
renderer's programs stay GLSL. `engine/gpu/wgsl.js` translates the subset of GLSL ES
3.00 we write into one WGSL module per program (both stages, only what `main` reaches),
in the spirit of `cmd/gojs`: it parses and type-checks our code and fails loudly, with
the material's file and line, on anything outside the subset (the list is at the top of
`wgsl.js`). Builders mark each chunk with a `//@file <name>` comment line (a comment to
GL) so errors point at the right file.

What changes on the way:

- Loose uniforms become one uniform struct (`U`), plus a per-draw struct (`D`: the names
  a program passes as `draw`, e.g. a solid's `uModel`, `uColor`). Both live in one
  per-frame arena buffer at dynamic offsets, written once before the frame's submit.
  Scalar and `vec2` uniform arrays are widened to `vec4` elements (WGSL's uniform rules);
  `writeUniform` packs values as `gl.uniform*` would.
- Each sampler uniform becomes a texture (+ a sampler if it is sampled, not only fetched).
  Sampling uses the explicit-level forms (`textureSampleLevel`, `textureSampleCompareLevel`):
  our textures have no mips and those have no uniformity rule. `fwidth` under per-pixel
  branches (materials call `aaStep` under `s.top`) is allowed with
  `diagnostic(off, derivative_uniformity)`, as GLSL allows it.
- `?:` becomes `select()`, which evaluates both arms: fine for our code (a branch calling a
  function that writes a global is refused); `mod` becomes a helper with GLSL's floor
  semantics; overloads (`aaStep(float)`, `aaStep(vec2)`) get distinct names; assigned
  parameters become local copies; sampler parameters become texture + sampler pairs.
- Clip space: the vertex wrapper maps z from -w..w to 0..w and, for every offscreen pass,
  negates y. Rows in memory, viewports and texture coordinates then mean what they mean in
  GL, so the GL maths in the shaders (shadow lookups, the post pass's uv) stays as is. The
  last pass, onto the canvas, runs without the flip.

### Frame

Everything is drawn into an offscreen target (the canvas's format, `rgba8unorm` for the ray
tracer, + `depth24plus`, MSAA 4x when the AA mode asks for any MSAA: WebGPU has 1 or 4
samples), then the post pass (the GLSL `POST_FS`: FXAA, upscaled for `r_render_scale` below
100, averaged down (4 taps) above it) puts it on the canvas. A frame with nothing for it to
do (no FXAA, render scale 100: `r_aa auto` among them) skips it: the main pass resolves its
MSAA straight into the canvas (without MSAA, draws into it), as WebGL's canvas MSAA does.
The offscreen passes store rows flipped (the translator's `flipY`, so GL's texture maths
holds) and the post pass flips them back; a direct frame flips its view-projection's y (and
the sky's up) instead, so the same pipelines draw upright. The viewmodel is drawn in the
main pass too, in the depth range [0, 1/64] with the world's in [1/64, 1] (`VM_DEPTH`): in
front with no depth clear, no second pass loading and storing the 4x MSAA target.
`r_aa auto` means MSAA 4x here. The sun shadow is a `depth32float` array (a layer per cascade, `r_shadow_cascades`;
`engine/shadowfit.js` fits them for both renderers; GLSL's `sampler2DArrayShadow` becomes
`texture_depth_2d_array`) rendered first in the same command buffer, then (when the map has them) the lamp-shadow tiles and the muzzle
lights' cube shadows. Lights are decided once, in `engine/lightstate.js`, which gl.js
runs too; each backend only uploads and draws through its hooks. WebGPU clears and copies
depth textures only whole, so a lamp or cube-shadow tile is cleared by a quad at depth 1
(`DEPTH_FILL_VS`) and a static lamp tile copied into the live pool by a pass that writes
the depth it reads (`DEPTH_COPY_FS`, `gl_FragDepth`). The device asks for the adapter's
texture limits (array layers, size): a tall map's light grid has more than the default
256 layers. The map's pipeline compiles in the background
(`createRenderPipelineAsync`, as `KHR_parallel_shader_compile` on GL); a lockstep test
page (`ctx.syncLoad`) creates it at once.

## Switching live

`r_renderer`, and the context-creation flags (`r_aa` auto ↔ any other mode: the canvas's own
MSAA; `r_desynchronized`; `r_power_preference`), apply without a reload: `swapRenderer` in
`game/main.js` (it used to reload the page and rejoin, which made a new player).

1. A canvas keeps the first kind of context it gave out, so the new renderer gets a fresh one
   (`cloneNode`: the same id and class), put next to the old one. `createRendererFor` makes the
   renderer on it with the new flags (a WebGPU that can't start falls back to WebGL as at load,
   with its message). Meanwhile the old renderer keeps drawing: the game loop never waits.
   The fresh canvas stays hidden until the handover.
2. Swap when ready: the new renderer gets the options and the map (one frame after the
   indicator says "building the map": the mesh, the ray tracer's BVH and the light grid block
   or run in a worker) and is framed without drawing every frame (`noGL`, the last frame's
   camera: its compiles for this view start) until `loading()` ends (`stepSwap`). A change asked
   for meanwhile drops it for the newer one. A lockstep page (syncLoad) does these steps at once.
3. Then the handover, in one go: `gfx`, `canvas` and what was asked for change; the input's
   click-to-aim and pointer lock move to the new canvas (`input.setCanvas`; the old canvas
   leaving drops the lock, which does not open the menu; the lock is asked of the new canvas at once, and a browser that wants a gesture for it gets the next click or key);
   the old canvas leaves the page and the old renderer is destroyed (`destroy()`, in
   `RENDERER_API`: the light grid's worker ends (`lightstate.js dispose`); WebGL loses its
   context on purpose (`WEBGL_lose_context`), WebGPU unconfigures the canvas and destroys the
   device, which frees every buffer and texture at once (its `lost` is then not an error)).
   Decals, casings, solids and dynamic lights are handed to `frame()` every frame anyway (a map
   that came during the build is set on it now). Lamp shadow maps bake over the first frames
   on it, as after any map load (`noGL` frames bake nothing).

The loading indicator (`game/rendererload.js`, the HUD's `RendererLoad`, top centre over the
running game): the renderer's name, what it does ("asking for a WebGPU device", "building the
map and its BVH", "building the lights 42%", "compiling shaders 3/7": `loadStep()`'s `done` /
`total`, the background pipelines / programs since `setMap`; "drawing the first frame") and why
("switching from WebGL 2 (legacy)", "WebGPU didn't start: ...", "WebGPU device lost (...):
restarting", "WebGL context lost: restarting", "starting" on the first load). It hides on the
new renderer's first real frame; a map's loading screen, while up, says it instead.

Nothing else is touched: the socket, prediction, the HUD and all game state run on. Flags that
only mean something to WebGL (`antialias`, `desynchronized`) swap nothing while WebGPU runs.
A change during a swap is picked up when it ends; a renderer that can't be made at all
(not even WebGL) keeps the old one (the console says so). The map previews and the garage
have renderers of their own and keep the backend the page loaded with.

Scenario `renderer-hotswap`: alice buys, walks and sprays, then switches webgl → webgpu →
pathtrace → webgl (Options and console) and back the other way, then the canvas flags on WebGL;
after each switch the same socket and player id, team, weapons, ammo, money, HP and position
(`markState` / `expectMarked`), the backend asked for, one game canvas, no GPU or shader
errors and a drawn frame (`renderer.swaps`, `renderer.swap`, `renderer.canvases` in `__cs.state()`).
The switch to pathtrace is held before its map (`holdSwap`): the WebGPU renderer still draws,
two canvases with one shown, the indicator up (`renderer.load`, `renderer.loadShown`; shot
`pathtrace-loading`); released: the handover, "drawing the first frame", then no indicator.

## A lost device

A WebGPU device can be lost under the page: a driver reset or timeout, the GPU process crashing,
a phone reclaiming a backgrounded tab's GPU. Its `lost` promise resolves and the canvas would
stay dead. The renderer tells its owner (`ctx.onLost(device, reason)`, `engine/gpu/renderer.js`)
unless the loss is its own `destroy()` (a live switch retiring it: not a loss); `game/main.js`
(`onGpuLost`) then makes the renderer anew as a live switch (`swapRenderer`): a fresh canvas, a
new adapter and device, the options and the map rebuilt; the socket, prediction and the player
carry on. The console says so and why. A renderer lost while it was still being made is made
once more, and that loss counts like any other: in a real browser the new renderer takes frames to
make, so its device's loss comes before the handover (`onGpuLost` passes over a device not in play
yet) and the handover counts it (`countGpuLoss`). Uncounted, a GPU that resets as it starts would
restart forever and never reach the WebGL fallback below. A recovery that finds no adapter
(`requestAdapter()` null) is a WebGPU that can't start: WebGL, with that reason.

A GPU that keeps losing it: the third loss within a minute (`GPU_LOSS_MAX`, `GPU_LOSS_WINDOW_MS`)
falls back to WebGL instead, with the same notice as a WebGPU that can't start (console, Options,
the overlay's "WebGPU didn't start: WebGPU device lost 3x in 60 s ..."); `r_renderer` keeps what
was asked for. Asking again (changing `r_renderer`) gives WebGPU another chance. The overlay's
renderer lines count the losses: "WebGPU device lost Nx (last: ...), recovered Mx".

Scenario `renderer-device-lost-fail`: recoveries that fail (testapi `gpuFaults`: the next
requestAdapter() finds none, or the next devices are lost as they are made): no adapter -> WebGL
with "requestAdapter() found no GPU adapter" and the same player; a device lost while its renderer
is still being made (held: real time's order) counts, and the third loss within the minute ends on
WebGL, "now WebGL: lost too often", `r_renderer` unchanged.

Scenario `renderer-device-lost`: alice plays on WebGPU; `loseDevice` (testapi: `destroy()` on the
live device outside a swap, as a crash would end it) -> a new renderer on WebGPU, the same player
(`markState` / `expectMarked`), one canvas, the lost renderer ended, no GPU or shader errors,
frames drawn; the same on `pathtrace`; the third loss -> WebGL with the notice; `r_renderer webgpu`
-> WebGPU again.

## WebGL (legacy) on phones: precision, limits, a lost context

What made WebGL dark on de_rackmount and crash now and then on an Android phone (a Pixel 10,
PowerVR), while WebGPU ran fine there:

- **Precision.** A GLSL ES 3.00 fragment shader's `int`/`uint` default to mediump: 32 bits on
  desktop GPUs, 16 on mobile ones. The light lookup decodes a cell's offset into the light
  list as `int(e >> 8)`, past 65535 on de_rackmount (560 rows of 4096), so every lamp read a
  wrong entry. Every fragment shader now says `precision highp int` (`shaders.test.mjs`
  fails on one that doesn't). WGSL's `i32` is always 32 bits.
- **Limits** (`engine/glcaps.js`): `readCaps` reads the context's limits once (texture size,
  array layers, renderbuffer, samples, float render targets, highp float, the ints' range).
  A texture past a limit fails to allocate and samples black, so the renderer stays inside
  them: the sun shadow map shrinks to `MAX_TEXTURE_SIZE`, the lamp-shadow atlas is laid out
  within it, and a light grid that doesn't fit (`gridFits`) turns its sky visibility off (lit
  as open sky) or its map lights off (sun and ambient still light) instead. Each limit worked
  around and each GL error seen after an allocation goes to the console and the overlay.
- **Readout.** The overlay's renderer lines (`cl_showfps 1`; Options → Performance) name the
  backend and the GPU, the limits (`webgl max tex ... · int range highp 2^30 / mediump 2^15`),
  the limits worked around, GL errors and context losses: one screenshot from a phone says it all.
- **A lost context** (the GPU process crashed or reset, a driver timeout, memory reclaimed)
  used to leave a dead canvas. Now `game/main.js watchContext` asks the browser to restore it
  (`preventDefault` on `webglcontextlost`) and, on `webglcontextrestored`, makes the renderer
  anew on a fresh canvas through the live switch (`swapRenderer`): the match and the player
  carry on. A renderer swapped out loses its context on purpose; its canvas is out of play,
  so that loss is ignored. Scenario `renderer-context-loss` forces one (`WEBGL_lose_context`:
  `__cs.loseContext()` / `restoreContext()`) and checks the player, one canvas, no GL errors,
  a drawn frame and the readout.

## Options per renderer

Each render cvar (`r_*`) says which renderers read it (`renderers` in web/ui/settings.js,
with a `why` for each one that ignores it; `settings.test.mjs` fails on an untagged one).
`rendererGate(k, backend, values)` is the one answer: the Options menu disables a row whose
cvar the running renderer ignores (on every tab) and shows the why on hover (its title) and
on a tap (below the row); the console still sets it and prints a note. Today: the sun's
shadow map, cascades and filter, lamp shadows, players' lamp shadows, the flood's shadowed
flashes and `r_aa` are raster only (the ray tracer traces its own shadows; its hybrid
shadows use the sun's map, so those rows come back with `r_pt_shadows hybrid`; `r_aa`'s row
shows `r_pt_antialias` there); `r_desynchronized` and `r_finish` are WebGL only; `r_pt_*`
are the tracer's (their rows stay hidden on raster). Scenarios `options-renderer-webgl`,
`-webgpu` (touch, a tap opens the why) and `-pathtrace` check every row (`uiRendererGates`).

## Sun shadow anti-aliasing (`r_shadow_aa`)

Options → Video "Shadow anti-aliasing", raster only (WebGL and WebGPU alike; the tracer traces
its shadows), with sun shadows soft or softest (`r_shadow_quality` 2, 3). Default `off`: today's
look, the filter `r_shadow_filter` picks. Scenarios `shadow-aa`, `shadow-aa-webgpu` pick each
in the Options dropdown and check it renders (no shader or GPU errors, its mode reported, the
shadow dark and the sunlit sand bright, near and at 30 m).

| method | state |
|---|---|
| wide PCF from bilinear compare taps (Castaño) | already the default: `r_shadow_filter tent` (5x5 / 7x7 tents from 9 / 16 hardware-compared taps; near cascades widen it, `shTentWide`); lamps: `r_lamp_shadow_filter tent`. No new option |
| fitting: texel-snapped, stable cascades | already in: `engine/shadowfit.js` sizes a cascade's square by its slice's bounding sphere (only fov and aspect change it, not where you look) and snaps its centre to whole texels, so edges don't swim. No option |
| `moments`: EVSM | **an option.** After the sun's depth pass each cascade becomes four exponential moments (`exp(c x)`, its square, `-exp(-c x)`, its square; `x` the depth in [-1, 1], `c` 5.54: what fp16 holds squared), blurred by a separable Gaussian (3 texels each side on the whole map's layer, wider on the near ones like the tent, up to 8) into an RGBA16F array (`engine/shadowmoments.js`: WebGL fragment passes reading the depth through a sampler with compare off; WebGPU compute). `shMoments` (gen/glsl/shadow.js) samples them filtered, one tap, and takes the smaller Chebyshev bound, its low 30 % cut (light bleeding). Smooth edges at any sub-texel position. Costs a cascade-sized float target plus two full passes per cascade (2048², 3 cascades: 2 x 32 MB + 8 MB scratch). WebGL needs `EXT_color_buffer_float` (else the filter, a renderer limit notice). Weak spots: shadows over shadows can lighten a little where depths differ a lot (the cut hides most); the depth range is the whole map's (cascades share it), so contact shadows soften a few cm more than the tent's. Sun only: the lamp atlas keeps its filter (tiles would need their own blur and linear depth) |
| screen-space blur of a shadow mask | not done: both renderers shade forward with no depth pre-pass or G-buffer, so a screen mask needs a pre-pass of every draw path (map, belts, roads, solids, instanced marks, the viewmodel) on both backends, then the visibility and blur passes and the lighting reading them: days, not hours |
| rotated Poisson + temporal accumulation | not done: it needs the same screen-space shadow term (a history to accumulate needs one), plus reprojection; without the history a per-frame rotation only flickers |

| `pcss`: percentage-closer soft shadows (contact hardening) | **an option.** After the sun's depth pass each cascade's depth is copied at half size, the nearest of each 2x2 (blockers never missed), into an RGBA16F array the lit shader reads as numbers (`engine/shadowpcss.js`: a WebGL fragment pass through the no-compare sampler, WebGPU compute). `shPcss` (gen/glsl/shadow.js): 16 taps on a turned disc search for blockers within 8 m above the point; the penumbra is 5 cm per metre between their mean depth and the point (`uShadowRange`: the depth range in metres); a tent that wide (`shTentWide`) on the finest cascade whose texels hold it in 6, never narrower than the filter's own tent there. So a 5 m wall's edge is wide and soft on the near cascades too (`shadow-aa` asserts it: just inside the edge half lit, where the filter's is dark) while a rifle on the floor stays as sharp as with the filter (`shadow-cascades` c3-pcss). Where the search finds no blocker (a thin thing a few cm up, under its bias) it falls back to the filter. Costs a half-size float copy per cascade (2048², 3 cascades: 24 MB) and 16 more taps a pixel. Weak spots: the 16-tap search is noisy where blockers are partial (the penumbra's width wobbles a little along an edge, under the minimum kernel it isn't seen); the copy's 16-bit depths quantize the penumbra over the whole map's depth range |

Combinations: none (moments and pcss both replace the filter; the screen-space ones that would combine aren't there).

## Parity

| | WebGPU |
|---|---|
| map + materials, sky, sun shadow, solids (blended ones too), viewmodel, moving treads, water fog, contact blobs, MSAA / FXAA / render scale | phase 1: done |
| map lights (light grid, sky visibility indoors), lamp shadows (baked + live; which lamps: `r_lamp_shadows`, one copy in engine/lightstate.js, parity: `lamp-shadows-rackmount` / `-webgpu`), dynamic (muzzle) lights with cube shadows and flood masks, decals and casings | phase 2: done |
| map previews (in the preview worker, on an OffscreenCanvas), GPU timings (`timestamp-query`, `cl_showprof`), the garage scene, `/dev/assets` (`?renderer=webgpu`, else the saved `r_renderer`), the AA menu offering only the sample counts the GPU has | phase 3: done |

Everything that draws follows `r_renderer`: the previews (a WebGPU that can't start in the
worker falls back to WebGL there; they are cached per renderer), the garage (its own
renderer, as before, made asynchronously on WebGPU: it draws once the device is up).
WebGPU has 1 or 4 samples, so the options menu offers MSAA 4x and not 2x or 8x (before,
2x quietly meant none on such a GPU, SwiftShader's GL included).

`gfx.sync()` (benchmarks) returns a promise on WebGPU (it can't block).

## Testing

- `node --test web/engine/gpu/wgsl.test.mjs`: every material, alone and all together, in
  every lighting variant, and every program translates; idioms, layout, errors with file:line.
- Scenario `renderer-webgpu` (`sim/scenarios/renderer-webgpu.json`): map-de_legacy's views on
  WebGPU; compare its PNGs with `map-de_legacy`'s. A scenario with `"renderer": "webgpu"`
  runs in a Chrome of its own with WebGPU on SwiftShader's Vulkan (`webgpuFlags` in
  cmd/sim/cdp.go) and GPU compositing (software compositing shows no WebGPU canvas, and
  without the Vulkan pair the GPU process can't present one headless); every other
  scenario keeps the default flags. `renderer-webgpu-lights` and `renderer-webgpu-muzzle`
  do the same for `lights-lab` and `muzzle-light-modes` (lamps, lamp shadows, muzzle
  lights, the flood, bullet holes). `__cs.state().renderer` says which backend runs and
  lists WebGPU validation errors, WGSL compile errors and device loss.
- `renderer-webgpu-previews` and `renderer-webgpu-garage`: maps-previews' and race-garage's
  first views on WebGPU (`thumbs.backend`, `garageGfx.backend` in `__cs.state()`).
- `perf-profile-webgpu`: perf-profile on WebGPU, for the frame-time table below.
- Case `video-renderer-console`: the cvar from the console (each change switches live).
- `renderer.test.mjs`: the default (`webgpu`) and `createRendererFor`'s choice: WebGPU where it
  starts, else WebGL with the reason (a canvas the attempt claimed replaced).
- Scenario `renderer-default-touch`: a phone, nothing pinned: WebGPU by itself, the phone
  defaults on top; Options → WebGL 2 (legacy) shows its hint and switches live, and back.
- Scenario `renderer-hotswap`: live switches keep the player (above).

## Frame time on a real GPU: WebGPU vs WebGL, per pass (tk_eda34579)

`perf-defaults` / `perf-defaults-webgpu` on `-gpu hw` (AMD Renoir, Vega iGPU: WebGL through
ANGLE/Vulkan, WebGPU through Dawn; 960×540, `r_aa auto`, 512 casings, 2048 shadow map),
GPU ms per frame, the mean of 5 rounds × 2 runs. Each column reads **WebGL / WebGPU before
(f104bd6^) / WebGPU after**; scene is WebGL's sky + world + marks + solids against WebGPU's
one main pass (after: the viewmodel included). Runs alternated after/before on a quiet
machine (the two runs of each agree within ~0.05 ms).

| config | shadow | lamps | scene | viewmodel | post | GPU total |
|---|---:|---:|---:|---:|---:|---:|
| de_slop c1 | 0.30 / 0.15 / 0.12 | - | 2.51 / 1.56 / 1.68 | 0.06 / 0.16 / (in scene) | - / 0.15 / - | **2.88 / 2.02 / 1.80** |
| de_slop c2 | 0.71 / 0.56 / 0.53 | - | 2.15 / 1.97 / 2.17 | 0.10 / 0.25 / (in scene) | - / 0.15 / - | **2.96 / 2.93 / 2.70** |
| de_slop c2, casing shadows | 0.86 / 0.60 / 0.57 | - | 2.42 / 2.35 / 2.32 | 0.11 / 0.25 / (in scene) | - / 0.15 / - | **3.39 / 3.36 / 2.89** |
| de_rackmount c1 | 0.53 / 0.29 / 0.26 | 0.49 / 0.54 / 0.53 | 2.42 / 2.44 / 2.55 | 0.28 / 0.35 / (in scene) | - / 0.15 / - | **3.72 / 3.67 / 3.23** |
| de_rackmount c2 | 0.95 / 0.71 / 0.72 | 0.37 / 0.41 / 0.41 | 2.94 / 2.85 / 3.24 | 0.32 / 0.41 / (in scene) | - / 0.15 / - | **4.59 / 4.45 / 4.29** |
| de_rackmount c2, casing shadows | 1.02 / 0.75 / 0.76 | 0.38 / 0.44 / 0.44 | 2.95 / 2.73 / 2.99 | 0.32 / 0.41 / (in scene) | - / 0.15 / - | **4.68 / 4.38 / 4.09** |

Read:
- WebGPU's sun shadow pass is 25-50 % cheaper than WebGL's, and its main pass about level.
  What it had over WebGL was two passes: the viewmodel's own (loading and storing the 4x
  MSAA target) and the copy to the canvas. Both are gone (f104bd6): the viewmodel is drawn in
  the main pass (`VM_DEPTH`), a plain frame resolves into the canvas. WebGPU is now 6-15 % under WebGL in GPU time here
  (37 % on de_slop c1, where one of the two WebGL runs drifted: 2.22 and 3.54).
- WebGL's totals leave out its MSAA resolve and present: `r_aa auto` is the canvas's own
  MSAA there, which the browser resolves outside the page's timers. WebGPU's include them
  (in the main pass). Compare like for like with `r_aa msaa4_fxaa` or `fxaa` on both.
- Left: the lamps (WebGPU +0.04-0.06 ms; likely the static tiles copied into the live pool
  by a draw, `DEPTH_COPY_FS`, where GL blits: not measured apart). Not worth a change on its own.
- Measuring on an APU: the GPU shares its power and memory bus with the CPU; under a
  loaded CPU (load ~30) the main pass drifted 1.5 -> 11 ms within one run while the shadow
  pass held. Bench on a quiet machine, alternate the builds, and keep each scenario's
  configs rotated per round (perf-defaults does: a drift lands on every config alike).

## Frame time: WebGPU vs WebGL (SwiftShader, for comparison on real hardware)

`perf-profile` and `perf-profile-webgpu` (the same maps, the same view from vibe's spawn,
12 frames each, each waited for on the GPU; `cl_showprof 2` tables in each run's
`profile.md`), one run of each on the same machine, 960×540, `r_aa auto` (WebGL: the
canvas's own MSAA; WebGPU: our MSAA 4x target plus the post pass to the canvas, ~9 ms of
the WebGPU column here). Headless means SwiftShader on the CPU for both (WebGL through
ANGLE, WebGPU through Dawn, both on SwiftShader's Vulkan), so this says nothing about a real
GPU: it is a baseline to rerun there (`go run ./cmd/sim perf-profile perf-profile-webgpu`
in a Chrome with a GPU, or `cl_showprof 1` in the same spot with each `r_renderer`).

| map | WebGL frame / GPU ms | WebGPU frame / GPU ms | renderer CPU (`gfx`) WebGL / WebGPU ms |
|---|---:|---:|---:|
| de_slop | 198 / 152 | 162 / 143 | 0.82 / 0.94 |
| de_monorepo | 137 / 134 | 184 / 170 | 0.46 / 0.58 |
| de_standup | 138 / 134 | 163 / 150 | 0.63 / 0.61 |
| de_stack | 346 / 339 | 430 / 411 | 1.01 / 3.05 |
| de_pipeline | 164 / 159 | 209 / 196 | 0.58 / 0.61 |
| de_legacy | 153 / 151 | 197 / 183 | 0.44 / 0.60 |
| de_hackathon | 175 / 174 | 217 / 204 | 0.65 / 0.94 |
| de_cloudfarm | 206 / 203 | 264 / 251 | 0.43 / 0.60 |
| de_runway | 229 / 222 | 265 / 251 | 0.69 / 0.57 |
| de_rackmount | 314 / 312 | 348 / 334 | 1.09 / 1.12 |
| de_hostile_takeover | 331 / 345 | 193 / 179 | 1.03 / 0.99 |

Read: on SwiftShader WebGPU is mostly 10-35 % slower per frame (software rasterising the
same shaders, plus the extra post pass), with two maps the other way. The renderer's own
CPU work is about the same (under 1 ms but on de_stack): what matters on a real GPU is that
column and the GPU column there. The WebGPU tree has one GPU time for the main pass
(`gfx/scene`: sky, world, marks, solids) where WebGL times each.
