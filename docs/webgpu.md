# The WebGPU renderer (opt-in, experimental)

WebGL 2 (`web/engine/gl.js`) is the renderer. A player can switch to WebGPU:

| | |
|---|---|
| console | `r_renderer webgpu` (back: `r_renderer webgl`), then reload |
| Options → Video | "Renderer (experimental: WebGPU)", with a RELOAD NOW button |

The cvar is latched: a page keeps the renderer it started with (a canvas can only ever
have one kind of context). Where WebGPU can't start (no `navigator.gpu`, no adapter or
device, a throw while building the renderer) the page runs WebGL and says why, in the
game console and under the Options entry.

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

Everything is drawn into an offscreen target (`rgba8unorm` + `depth24plus`, MSAA 4x when
the AA mode asks for any MSAA: WebGPU has 1 or 4 samples), then the post pass (the GLSL
`POST_FS`: plain copy or FXAA, upscaled for `r_render_scale` below 100, averaged down (4 taps) above it) puts it on the canvas. `r_aa
auto` means MSAA 4x here. The sun shadow is a `depth32float` array (a layer per cascade, `r_shadow_cascades`;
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

## Parity

| | WebGPU |
|---|---|
| map + materials, sky, sun shadow, solids (blended ones too), viewmodel, moving treads, water fog, contact blobs, MSAA / FXAA / render scale | phase 1: done |
| map lights (light grid, sky visibility indoors), lamp shadows (baked + live), dynamic (muzzle) lights with cube shadows and flood masks, decals and casings | phase 2: done |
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
- Case `video-renderer-console`: the cvar from the console.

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
