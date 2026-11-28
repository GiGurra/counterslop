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
`POST_FS`: plain copy or FXAA, upscaled for `r_render_scale`) puts it on the canvas. `r_aa
auto` means MSAA 4x here. The sun shadow is a `depth32float` map rendered first in the
same command buffer, then (when the map has them) the lamp-shadow tiles and the muzzle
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
| map previews / thumbnails, GPU timings (timestamp queries), the garage scene and `/dev/assets` on WebGPU | phase 3 (they use WebGL meanwhile) |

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
- Case `video-renderer-console`: the cvar from the console.
