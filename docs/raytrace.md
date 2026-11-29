# The ray tracer (experimental: `r_renderer pathtrace`)

A third renderer, built on the WebGPU one (docs/webgpu.md): the scene is drawn by a
compute pass that casts rays instead of rasterising. Phase 1: one primary ray per pixel
and direct lighting with shadow rays (the sun, the map's lamps, muzzle lights). Ambient and
sky visibility are not traced: they are the light grid's, exactly as on the raster
renderers (engine/lightstate.js).

| | |
|---|---|
| console | `r_renderer pathtrace`, then reload (latched, as `webgpu`) |
| Options → Video | Renderer: "Ray traced (experimental, WebGPU)" |
| `r_pt_aa` | 1 (default): pattern antialiasing from ray differentials; 0: the ray cone's width |
| Options → Video | the tracer's own settings (`r_pt_*`) show only while `r_renderer` is `pathtrace`: it is an experiment, not a player setting |
| `r_pt_antialias` | the tracer's own AA: `off` (default) or `fxaa`, live; no MSAA (one ray per pixel). `r_aa` stays the raster renderers' setting, so switching back restores it. Options → Video's Anti-aliasing row edits whichever applies to the renderer running |
| render scale | defaults to 50% on this renderer (`r_render_scale`, the player can change it) |

Where WebGPU can't start, the page runs WebGL and says why (the WebGPU fallback chain).
Map previews and the garage are rasterised by the WebGPU backend.

## How it fits

```
 engine/renderer.js  r_renderer pathtrace -> engine/gpu/renderer.js createGpuRenderer({pathtrace})
   engine/gpu/renderer.js   device, light state, uniform arena, post pass, GPU timings: as webgpu;
                            frame: no shadow maps; rtScene instead of the raster scene pass
   engine/gpu/raytrace.js   the tracer: hand-written WGSL (rays, BVH traversal, entry point),
                            the scene on the CPU (static + dynamic records), its uniform block
   engine/bvh.js            BVH build (binned SAH), record packing, JS twins of the ray tests
   engine/shaders.js        rtLibrary: the map's materials, mapSurf/mapLit, solidLit, the sky:
                            the same GLSL functions the raster main()s call
   engine/gpu/wgsl.js       translateProgram's compute option: that GLSL as a WGSL library
```

A frame: the light state as on WebGPU (grid cull, dynamic lights packed; every lit muzzle
light gets a slot, the tracer shadows them all), then

1. **trace** (compute, 8×8 workgroups): per pixel, the viewmodel first (a flat list, only
   inside its screen rectangle; it wins over everything, as the raster's overlay pass), else
   the nearest hit in the static BVH and the dynamic one, shaded; a miss is the sky (the sky
   shader's `sky(d)`), or the fog colour underwater. Writes the colour into the offscreen
   target (a storage texture) and the hit's depth (as the raster's: `vp`, 0..1) into an
   `r32float` one.
2. **marks**: a pass writes that depth into the depth buffer (`DEPTH_COPY_FS`), then the
   raster programs draw decals, casings and see-through solids against it.
3. **post**: as WebGPU (FXAA, render scale up or down).

### Geometry

- **Static** (built once per map, `buildStatic`): the map's boxes and wedges (minus the boxes
  movers stand in for), the water surfaces (the same thin slab the raster draws), and the
  boxes above the map's cut flagged as its lid (skipped while the eye is above the cut). A
  binned-SAH BVH (`bvh.js`, 12 bins, leaves of up to 4), records of 4 vec4: bounds, material,
  ramp, the wedge's slope plane, the mover origin, flags.
- **Dynamic** (every frame, `buildDynamic`): the movers' moving parts (map materials, their
  pattern origin, as `drawnMoverParts`), and the opaque solids (players' parts as posed for the
  raster, cars, props): oriented boxes, stored as their world → unit cube matrix. A BVH over
  their world bounds, rebuilt each frame (a few hundred at most). The viewmodel goes after
  them, outside the BVH.
- **Ray tests**: the slab test for boxes; a wedge is its box clipped by the slope's half space
  (the plane through its low edge, `SlopeNormal`'s normal), so its sides are triangles and its
  low end has no face, as `boxmesh.js` builds it. `bvh.test.mjs` pins the JS twins against
  internal/sim's raycast (`physics.js`) on whole maps and every ramp direction. A ray that
  starts inside a box doesn't hit it (a shadow ray from a face touching another box).

### Shading: one copy

The map's fragment shader is now `mapLit(mapSurf(world, org, normal, face), kind, world)`;
the ray tracer calls the same two functions at its hit (face uv and size as `boxmesh.js` lays
them out: per axis, the slope's stretched along its length). Solids: `solidLit`, which the
solid fragment shader calls too. With `RT_SHADOWS` defined, the lighting chunks call
`rtShadow(origin, dir, max)` (the tracer's WGSL) instead of their shadow maps:

- sun: `shadow()` is a ray towards `uSun` (lid and emissive / see-through solids excepted,
  as the raster's shadow pass);
- lamps: `lightShadow()` is a ray to the lamp, for every lamp not inside a box (a light in
  its fixture would shadow itself whole); `__cs.state().renderer.rt.lampsTraced`;
- dynamic (muzzle) lights: a ray each, no cube shadows.

### fwidth in a compute shader

There are no pixel quads in compute, so `fwidth`/`dFdx`/`dFdy` come from ray differentials.
Pixel p's primary ray is `D = fwd + x·right·tanX + y·up·tanY`; its neighbours' differ by
`dDx = right·tanX·2/W`, `dDy = up·tanY·2/H`. Where D hits a plane (normal n) at t, the hit
moves by `t·(dD − (dD·n / D·n)·D)` (`bvh.js hitDifferential`; `bvh.test.mjs` checks it against
the neighbouring pixels' real hits, which is what a raster quad differences). A material
that reaches fwidth (the translator counts it: `fwidthCounts`) then runs three times:

1. at the +x neighbour's point (world and face uv moved by the differential), each fwidth
   call recording its argument (mode 1),
2. at the +y neighbour's (mode 2),
3. for real (mode 0): `dFdx(x) = x(dx) − x`, `fwidth = |dFdx| + |dFdy|`, GL's own definitions.

The records are per call in order, tagged with the call site; if the two record runs made a
different number or sequence of calls, every call of the real run uses the isotropic ray-cone
width instead (`t·spread/|cos|`, spread = the pixel's angle), and a call past a mismatch or
past the record slots (sized from the map's materials' static maximum, 32 at most: a loop
counts as unbounded) does too. Such pixels are counted (`renderer.rt.derivFallbackPixels`, of
`derivPixels`). `r_pt_aa 0` uses the cone width for every call (cheaper; wrong by each
pattern's scale, as a pattern's coordinate is rarely in metres). The cone (width, spread) is
per-ray state so later bounce phases can grow it. `aaFw` (`r_pattern_sharpness`) applies to
these footprints as on the raster.

## Not in phase 1

- Bounces / GI, temporal accumulation, denoising (later phases, behind options of their own).
- Decals, casings and see-through solids are rastered over the traced image: lit by the light
  grid and lamps but without sun or lamp shadows (no shadow maps are rendered).
- Soft shadows: the shadow rays are hard (one ray to the sun's direction, to a lamp's centre).
- MSAA (one ray per pixel; FXAA and render scale above 100% work).
- The map previews and the garage are WebGPU raster.

## Testing

- `node --test web/engine/bvh.test.mjs`: the build (every box once, bounds nest, deterministic),
  traversal vs internal/sim's raycast, wedges in every direction, ray differentials vs the
  neighbouring pixels' hits, the cone's width.
- `node --test web/engine/gpu/raytrace.test.mjs`: the static and dynamic records, the
  viewmodel's rectangle, the uniform block's offsets, the materials that run the record passes.
- `node --test web/engine/gpu/wgsl.test.mjs`: the library translates (every material, lit and
  not), the compute option's fwidth state, prototypes, refusals, `fwidthCounts`.
- Scenarios `renderer-pathtrace` and `renderer-pathtrace-lights`: renderer-webgpu's and
  renderer-webgpu-lights' views at 100% render scale (compare the PNGs), backend `pathtrace`,
  no GPU or shader errors. `perf-profile-pathtrace`: the frame-time table below.
- Case `video-renderer-console`: `r_renderer pathtrace`, `r_pt_aa`.

## Frame time (SwiftShader: for comparison on real hardware)

`perf-profile-pathtrace` (perf-profile's maps and views, 6 frames each in the scenario (the table: a run with 12), waited for on the GPU),
960×540 canvas at the default 50% render scale (480×270 rays), `r_pt_aa 1`. Headless means
SwiftShader's Vulkan on the CPU: this says nothing about a real GPU.

| map | frame ms | trace (GPU) ms |
|---|---:|---:|
| de_slop | 654 | 629 |
| de_monorepo | 683 | 661 |
| de_standup | 714 | 692 |
| de_stack | 1319 | 1294 |
| de_pipeline | 798 | 775 |
| de_legacy | 765 | 741 |
| de_hackathon | 832 | 809 |
| de_cloudfarm | 919 | 892 |
| de_runway | 840 | 816 |
| de_rackmount | 2040 | 2013 |
| de_hostile_takeover | 918 | 883 |

About 1–1.5 fps on SwiftShader (WebGPU raster at 100% and MSAA: 160–430 ms, docs/webgpu.md).
What it is not: `r_pt_aa 0` changes nothing measurable there (de_slop 624 ms), and turning the
shadow rays off saves about a third. SwiftShader charges a large fixed cost per invocation of
a module this size: the same dispatch returning at once costs 550–650 ms, so these numbers
are SwiftShader's compute overhead far more than the tracing (fewer invocations, each doing
2×2 pixels, was slower). Rerun on a GPU: `go run ./cmd/sim perf-profile-pathtrace` in a
Chrome with one, or `cl_showprof 1` with each `r_renderer` in the same spot.
