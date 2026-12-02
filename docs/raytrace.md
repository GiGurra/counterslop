# The ray tracer (experimental: `r_renderer pathtrace`)

A third renderer, built on the WebGPU one (docs/webgpu.md): the scene is drawn by a
compute pass that casts rays instead of rasterising. Phase 1: one primary ray per pixel
and direct lighting with shadow rays (the sun, the map's lamps, muzzle lights). Ambient and
sky visibility are not traced: they are the light grid's, exactly as on the raster
renderers (engine/lightstate.js).

| | |
|---|---|
| console | `r_renderer pathtrace`: applies live, as `webgpu` (docs/webgpu.md "Switching live") |
| Options → Video | Renderer: "Ray traced (experimental, WebGPU)" |
| `r_pt_aa` | 1 (default): pattern antialiasing from ray differentials; 0: the ray cone's width |
| Options → Video | the tracer's own settings (`r_pt_*`) show only while `r_renderer` is `pathtrace`: it is an experiment, not a player setting |
| `r_pt_antialias` | the tracer's own AA: `off` (default) or `fxaa`, live; no MSAA (one ray per pixel). `r_aa` stays the raster renderers' setting, so switching back restores it. Options → Video's Anti-aliasing row edits whichever applies to the renderer running |
| `r_pt_shadows` | the shadow variant (below): `hard` (default), `rays`, `contact`, `cone` (the recommended soft one: listed first after hard in Options), `hybrid`, `denoise`; live (a variant's pipeline compiles on first use, the last one draws meanwhile) |
| `r_pt_shadow_rays` | `rays`' rays per light per pixel, 1..64 (default 16); its Options row shows only with `rays` |
| `r_pt_denoise_rays` | `denoise`'s rays per light per pixel before its filter, 2..8 (default 4); its Options row ("rays before denoise") shows only with `denoise` |
| `r_pt_shadow_debug` | `cone`'s debug view: 0 off (default), 1 every light, 2 lamps and muzzle lights, 3 the sun; each pixel tinted by the branch that set those lights' shadows (green: a lit centre's penumbra, red: a blocked centre's, teal: umbra at once, blue: too many boxes near the cone, hard; grey: lit), brightness the shaded colour's. Its own pipeline (`cone-debug`); Options row only with `cone`. On SwiftShader gs_megabyte's lit `cone` doesn't compile, nor its debug view |
| `r_pt_shadow_lights` | the shadow budget: per pixel only the N (1..8) lights that light it most (their unshadowed contribution's luminance; the sun counts as one) cast the variant's shadow; 0 (default) every light. Any variant. The rest per `r_pt_shadow_rest`. Options row (Video) with the tracer. Where two lights' ranks swap, the variant's soft shadow cross-fades into the rest's (both pay there) |
| `r_pt_shadow_rest` | the lights past the budget: `hard` (default) a hard ray each (no light through walls), `off` none (cheapest). Options row only with a budget |
| `r_pt_accel` | the static acceleration structure (the map's boxes): `sah` (default: binned SAH BVH), `median`, `lbvh`, `grid`, `grid2`; live (rebuilt). Below, "Acceleration structures" |
| `r_pt_accel_dyn` | the dynamic one (players, movers' parts, cars, casings; rebuilt every frame): `sah` (default), `grid`; live |
| `r_pt_accel_debug` | the traversal heatmap: 0 off (default), 1 the primary ray's steps, 2 every ray's (shadow rays too), 3 the primary ray in the static structure only, 4 in the dynamic one only. Its own pipelines (`...+heat<N>`); Options → Renderer rows with the tracer |
| render scale | `r_render_scale`, the one setting of every renderer (default 100%): switching renderers keeps it |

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
   raster programs draw decals, casings and see-through solids against it, shadowed by the
   trace ("Overlays" below).
3. **post**: as WebGPU (FXAA, render scale up or down).

### Geometry

- **Static** (built once per map, `buildStatic`): the map's boxes and wedges (minus the boxes
  movers stand in for), the water surfaces (the same thin slab the raster draws), and the
  boxes above the map's cut flagged as its lid (skipped while the eye is above the cut), then
  the roads' faces as triangles (`staticTris`: `roadmesh.js` `roadMesh`, the mesh the raster
  draws; never lid; docs/stunt-racing.md P3b). A binned-SAH BVH (`bvh.js`, 12 bins, leaves of
  up to 4) over their bounds (a triangle's: its corners'), records of `STAT_VEC4` = 8 vec4:
  - a box or wedge (`packStatBox`): `packBox`'s 4 (bounds, material, ramp, the wedge's slope
    plane, the mover origin, flags), then zeros;
  - a triangle (`packTri`): (v0, material), (v1, -1: row 1 .w < 0 tells it from a box, whose
    ramp is >= 0), (v2, n2.z), (origin 0, flags), (uv0, uv1), (uv2, the face's size), (n0,
    n2.x), (n1, n2.y): the corners, the face uv (in the road's frame) and the smoothed normals.

  The dynamic records stay `DYN_VEC4` = 5 (boxes and solids only). The triangles' WGSL (their
  test in `statT`, `shadeTri`, the cone's triangle branches) is only in the pipelines of a
  map that has them (`rtWgsl`'s `tris`, `+tris` in the program's key): with it in every
  pipeline, lab_lights' and de_rackmount's lamps (a copy of the shadow code per call site)
  pushed SwiftShader's compiler over its size and the device was lost.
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
  A triangle: Möller-Trumbore, both sides, its barycentric bounds with `TRI_SLACK` (1e-5) of
  slack so the faces sharing an edge leave no crack in f32 (`rayTri`, pinned against the
  road hulls of internal/sim's `World.RayRoads` on lab_stunt in `raytrace.test.mjs`).
- **A triangle's shading** (`shadeTri`): its barycentrics at the hit by the plane's dual
  basis, the smoothed normal and face uv interpolated (the normal turned to the ray's side,
  as the geometric one), the ray differentials on its plane, the uv's derivatives from the
  barycentrics' gradients along them, then `rtShadeMap` as a box's face. The box path is as
  before.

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
- dynamic (muzzle) lights: a ray each, no cube shadows; a line light (a car's beam) a ray to
  the segment's closest point.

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

## Soft shadows (`r_pt_shadows`)

The default stays `hard` (one ray per light: the cheapest, no noise). For soft shadows
Options suggests `cone` ("Soft: cone (recommended soft)", right after Hard): one cone per
light, no noise, and on a real GPU about as fast as `hard` under many lamps (0.93-0.98x;
docs/profiling.md).

Every light's shadow goes through one WGSL function, `rtShadowL(origin, dir, max, kind)`
(kind 0 sun, 1 lamp, 2 muzzle), which the lighting chunks call under `RT_SHADOWS`
(gen/glsl shadow.js, lights.js). `engine/gpu/rtshadow.js` writes its body per variant; each
variant is its own pipeline (`pathtrace<lit>-<variant>[...]`), so none pays for another's
code.

The budget (`r_pt_shadow_lights` > 0: its own pipelines, `...-<variant>+budget`, compiled with
`RT_BUDGET`; at 0 the pipelines are the plain ones): `light()` (gen/glsl lighting.js) first hands every shadowed
light's weight to `rtShadowWeight` (the sun's, the lamps' via `localLightW`, the muzzle lights'
via `dynLightW`), which keeps the N + 1 largest; `rtShadowL(..., w)` then gives the light a soft
share f = smoothstep((w - the (N+1)-th) / (BUDGET_BAND 0.5 x the N-th)) and returns the variant's
shadow x f + the rest's x (1 - f): the top N are soft where they lead the next light clearly, and
where two lights trade places at the cut both fade to the rest's shadow (a cross-fade, not a
seam). The rest's is 1 (`r_pt_shadow_rest off`) or `rtShadowV` with kind -1, which every variant
answers with its hard ray by its own path; both passes run from one call site in a loop with
runtime bounds (one or two passes, never unrolled): one copy of the variant per call site of `rtShadowL`, so
the shader's size (SwiftShader's compile time) stays close to the plain one's. The twin: `shadowBudget`. In every pipeline (budget or not) a light whose weight at the point is under `SHADOW_CULL` (1/1024: its whole contribution is under a quarter of an 8-bit step, so its penumbra can't show) gets the hard ray (kind -1) instead of the variant's shadow: on de_rackmount most lamps reach most pixels faintly (cone, SwiftShader: trace 6663 -> 5777 ms). Cone's lit side then hands the polar march only the candidates whose own least SDF ratio is < 1 (one at >= 1 stays clear of the cone: its spans start at λ >= k, never counted): 5777 -> 4649 ms.
With the budget the sun's shadow ray is cast only where the sun reaches the face (an if, not a
`?:`: the translator's `select()` evaluates both sides, so back faces trace it too). On
SwiftShader lab_lights' lit `contact` with the budget lost the device while compiling (the
plain pipelines are unchanged); a real GPU is the target. The lights have a size, the same for every variant so they compare:

| light | size | cone seen from the receiver |
|---|---|---|
| sun | 1° angular radius (the real one: 0.27°; 1.7 cm of penumbra per metre from the blocker) | tan 1° |
| lamp | a 10 cm sphere | 0.1 / distance |
| muzzle light | a 4 cm sphere | 0.04 / distance |

| variant | sun | lamps | muzzle lights | how |
|---|---|---|---|---|
| `hard` | ray | ray | ray | phase 1's: one ray to the sun's direction / the light's centre |
| `rays` | N rays | N rays | N rays | the reference: N (`r_pt_shadow_rays`) rays over the light's disc, averaged |
| `contact` | ray + filter | ray | ray | one ray; the sun's blocker distance sets a screen-space blur of its shadow |
| `cone` | cone | cone | cone | one cone per light against the boxes' distance fields, through the BVH |
| `hybrid` | shadow map | ray | ray | the raster's sun shadow map with its PCF (`r_shadow_quality`) |
| `denoise` | N rays + filter | N rays + filter | N rays + filter | 2..8 (`r_pt_denoise_rays`) jittered rays per light, then an edge-aware screen filter of the shadow terms only, sized by the penumbra |

- **rays** (reference): the disc samples are a Vogel (golden-angle) spiral, area-uniform and
  stratified at any N, rotated per pixel by interleaved gradient noise (so the noise is fine
  grain, not blobs); each is a hard ray. No history: at small N the penumbra is grainy; at 64
  it is the ground truth the others are judged by. Cost: N × lights shadow rays per pixel.
- **contact** (PCSS on ray data): the sun's ray finds the nearest blocker (static BVH: the
  nearest; dynamic: any). The trace writes the colour with that hard shadow and, per pixel,
  the sun's unshadowed contribution as it reaches the pixel (`gSun`: `light()` records it,
  the emissive mix and fog scale it, `RT_CONTACT`), the hard visibility, the normal
  (octahedral), the distance, and the penumbra width: `2 · tan(sun) · blocker distance / n·L`
  metres, in pixels at that distance (capped at 48). A filter pass then takes, per pixel, the
  widest penumbra of the blocked pixels around it (12 taps within 24 px) whose penumbra
  reaches it, and blurs the visibility over half that radius (16 taps, weighted by normal
  agreement and relative distance), adding `sun term × (blurred − hard)`. No extra rays.
  Limits: the sun only (each lamp would need its own term and width per pixel); a blocker
  seen past the screen edge or behind something can't widen a penumbra; the penumbra grows
  both ways from the hard edge, so inner shadow corners lighten a little; one blocker
  distance per pixel (the nearest), so overlapping blockers at different heights get one width.
- **cone** (one cone per light, analytic on boxes): the map is boxes and wedges and the
  solids are oriented boxes. One walk of each BVH, every node grown by the cone's radius at
  `min(max, 48 m)`, collects the primitives whose grown box the ray passes (up to 48, in a list
  every light shares; more: that light's shadow is hard there): and, node and box alike, that the cone itself can reach
  (`coneHull`: the box grown by k·t per axis holds o + t·d for some t, two linear bounds on t per
  axis; near the receiver the cone is thin, so its own box and the ones beside it drop out; the
  same image; the constant-radius slab only past CONE_FAR, where the cone outgrows it: lab_lights' cone 2–5% faster; de_rackmount's within its noise, cone/hard 2.67x -> 2.52x on medians). Everything after runs on the
  list, analytically: the centre ray's test, then:
  - **gate**: a blocked centre whose box alone is deeper than the disc (its outline at its far
    end) is umbra at once; a lit centre is lit if the least `sd(o + t·d) / (t · k)` over the
    listed primitives is ≥ 1 (nothing inside the cone). `sd` is the box's exact signed distance
    (a wedge: its right triangle's 2D distance extruded; `max(box, slope plane)` was only a
    lower bound off the slope's edges), convex, so the ratio is quasiconvex in t and a
    10-step golden-section search finds it.
  - **penumbra, both halves alike, polar**: in 16 directions m across d (rotated per pixel),
    each primitive's exact span of λ over which the rays `d + λm` meet it: the fan of those
    rays is a plane through o, which cuts the convex primitive in a convex polygon whose
    corners (where its 12 edges cross the plane: a wedge is its box with the low top corners
    dropped, a solid its oriented corners; and where it crosses t = tmin, tmax) give the least
    and greatest `s/t`. The blocked run that matters (lit centre: the first; blocked: the one
    from λ = 0) is merged through the spans touching it (a wall of several boxes, a lintel on
    its jamb: no light through seams, the old "knife cuts"); free share per direction
    `1 − (min(λ1, k)² − λ0²)/k²` (`½∫(1 − λ²)dθ`): exact for a straight edge, at corners, past a
    thin blocker the disc sees beyond.
  - **edge correction** (a control variate): 16 directions alone leave a grain (±0.05 by the
    rotation). A straight edge seen across d is a line, `1/λ(θ) = A cos θ + B sin θ`, which the
    nearest direction and its nearer neighbour give exactly; the result is that edge's exact
    share (the disc's segment, `1 − (acos h − h√(1−h²))/π`) plus the directions' share less
    theirs of that edge: a straight edge is exact and grain-free, both halves meeting at 0.5;
    corners and unions get the directions' correction.
  - **road triangles** (stunt-racing.md P3b) go through the same steps: their bounds for the
    walks and `coneHull`, the unsigned distance to the triangle (`sdTriangle`, Quilez's
    udTriangle) for `sd`, enter = leave at the hit t, their three corners as the "box" corners
    (c's low two bits: a, b, c, b; the 12 edges then hold its 3), the line test at t = tmin,
    tmax a point. The umbra gate's outline depth uses the edges' directions: the least of the
    distances to an edge's line and to its parallel through the opposite corner, a lower bound
    of the true depth (so a triangle is umbra only where it surely is). A deck is many
    triangles: where more than 48 reach the cone the light's shadow there is hard.

  The first lit half took the segment past the union's nearest point (the SDF alone): too dark
  by up to 0.2 at a convex corner of the outline or a thin part of a blocker, while the
  blocked half (a polar march then) was right: a hard step where they met, the operator's
  "lines inside the penumbra" (a long ramp's top corner; `r_pt_shadow_debug` showed lit green
  against blocked red there). Now the worst over the scans in rtshadow.test.mjs' geometry is
  0.046 against the rays (was 0.22).

  No BVH traversal but the two collecting walks: every call site of a traversal (of
  `rtShadowL`: sun, lamps, muzzle lights) is a copy in the compiled shader, and SwiftShader's
  compiler segfaults past a size. So `rtShadowL` calls the polar half and its correction once
  each, the golden-section search evaluates `sd` at one place, and the lamp material's glow
  tint uses `localLightLit` (the lights' sum without shadows) under the tracer: it was a
  fourth copy of the lamp shadow on every map with lamps. gs_megabyte's lit `cone` still
  doesn't compile on SwiftShader (two materials call `light()`), as before. Limits: a
  direction takes the disc as free past its run (a second blocker beyond a gap is missed).
  Blockers further than 48 m along the ray shadow with the penumbra they would have at 48 m.
  `rtshadow.test.mjs` pins it against the reference rays across a box's edge (sun and lamp,
  near and far: within 0.04), a wedge's slope (0.04), a long ramp under a low sun across its
  silhouette (0.05), a wall of two boxes (equal to one box), an opening's corner (jamb +
  lintel) and at a crease, a seam and a vertex; the wedge SDF against a brute-force distance.
- **denoise** (few rays + a spatial denoiser, no ML, no history): per light N rays over its disc
  (the Vogel spiral; per pixel turned by Roberts' R2 mask and its radii shifted within their rings
  by interleaved gradient noise: a fixed seed, no clock), each an any-hit ray keeping its
  blocker's distance (the traversal goes near child first: mostly the nearest; nearest-hit cost 5%
  more on de_rackmount for the same image); their mean blocker distance gives the penumbra's width
  there (`penumbraWidth`, as PCSS sizes its kernel). The trace writes the colour and, per light
  group (the sun; the local lights: lamps and muzzle lights together), its unshadowed term as it
  reaches the pixel (`RT_DENOISE`: `light()` records it, the emissive mix and fog scale it) and its
  noisy visibility (one channel; the local group's is its shadowed sum's luminance over its
  unshadowed's), plus the normal, the distance and each group's penumbra width in pixels (the
  local group's: the lights' widths weighted by their weight), packed into two `rgba32uint`
  targets (WebGPU's four storage textures per stage: colour, depth, these two). Three filter
  passes (`denoiseFilterWgsl`, twin `denoiseFilter`): the first finds per pixel and group the
  kernel's radius (0.3 × the widest penumbra among its own and its neighbours' whose kernel reaches
  it: a 12-tap spiral out to 24 px plus the 12 nearest pixels; at least 2 px where a ray was
  blocked, 24 at most) and runs the first à-trous step; each pass is the 5×5 B3 spline at a step
  of radius × 2^i / 14 (under half a pixel: the pass leaves the pixel), each tap weighted by the
  normals' agreement (cos^32) and the depth's along the plane (the pixel's own depth gradient: a
  floor at a grazing angle still blurs, a depth step never); the last adds each group's
  term × (filtered − noisy visibility) to the colour. Limits: the group's colour is one ratio (two
  lamps of different colours overlapping in one penumbra share it); a penumbra past the screen's
  edge or behind a foreground object isn't seen by the search (as `contact`); pixels with no hit
  or the viewmodel are kept as traced.
- **hybrid**: the sun's term is the raster's `shadow()` (shadow map + PCF, `r_shadow_quality`;
  0: unshadowed, as on the raster), so the tracer renders the sun's shadow map again in this
  variant only; lamps and muzzle lights keep their hard rays. It is as soft as the raster
  (the PCF kernel's width, the same everywhere, not growing with the blocker's distance) and
  as blocky as its texels on large maps.

Seen side by side (renderer-pathtrace-shadows): `cone` agrees with `rays` closely, near
and far, sun and lamps (thin limbs under a lamp cast faint, mostly-penumbra shadows in both);
where the lit penumbras of two boxes meet at a corner of an opening (de_legacy's long-doors,
lower left: jamb and lintel) it shows a soft crease the rays round off (the lit half takes the
nearer edge only). The first version cut sharp light lines into shadows there and along every
seam of boxes ("knife cuts"), fixed by the blocked half's march (above). `contact` hardens towards the
contact point as `rays` does; its blur is on screen, so a penumbra stops at the screen's edge
and at a foreground object.
`hybrid` is uniformly soft.

All of them softening lamps as well show the bulbs' housings: a 10 cm bulb half under its
fixture lights the wall around it that the hard ray (from its centre) leaves in the
housing's shadow (lab_lights).

## Acceleration structures (`r_pt_accel`)

The map's static structure is chosen by `r_pt_accel`, the frame's dynamic one by
`r_pt_accel_dyn` (Options → Renderer, pathtrace only), to compare build time, memory and trace
time. The BVHs share one node layout (`bvh.js`: 2 vec4 a node, children in pairs), so they
share one traversal (WGSL and its JS twin `trace`) and differ only in the build; the grids
(`grid.js`) share one walk (`gridTraversal`, twin `gridTrace`). A walk is part of the
pipeline (`...+grid`, `...+dgrid`: compiled on first use; until then the last pipeline draws,
over a structure of its own kind):

| `r_pt_accel` | build | the tree |
|---|---|---|
| `sah` (default) | binned SAH: 12 bins on each axis, the cheapest split by surface area × count (or a leaf) | the tightest; unchanged by this option (its bytes are pinned by a hash in bvh.test.mjs) |
| `median` | the median centroid on the widest centroid axis (a sort per node) | balanced (shallowest) but blind to empty space: more node tests per ray |
| `lbvh` | 30-bit Morton codes of the centroids, sorted once; a node splits where its range's highest differing bit turns on | the cheapest build (one sort, no box sweeps), loosest boxes, deepest |
| `grid` | a uniform grid over the boxes' bounds, about 4 cells a box (`gridRes`: per axis by its extent, at most 128); each box listed in every cell its bounds touch | a 3D-DDA walk (Amanatides-Woo): a cell visited is a step; it stops after the cell holding the nearest hit. Big boxes (floors) are listed in many cells |
| `grid2` | a coarse grid (½ cell a box) whose cells with more than 6 boxes hold a grid of their own (4 cells a box, at most 8 an axis) | the same walk, descending into a sub-grid from where the ray enters its cell to where it leaves |

The BVHs: leaves of up to 4, deterministic, every box once (bvh.test.mjs, each build traced
against internal/sim's raycast on whole maps). The grids (grid.js layout: a header, two cells a
vec4 as (first, count) into an index list, count < 0 a sub-grid's header; the records stay in
map order): grid.test.mjs checks every box is in exactly the cells it touches and traces them
against the raycast and the BVH (rays from outside the grid too, axis-aligned rays). The cone
shadow (`r_pt_shadows cone`) collects its boxes by walking BVH nodes (rtshadow.js `coneWalk`),
so under it a grid choice is built as `sah` (`accelFor`; `renderer.rt.accel.static` says
which). `r_pt_accel_dyn grid`: the frame's solids in a uniform grid instead of the SAH BVH.

**Seeing it** (`r_pt_accel_debug`): a heatmap of the steps per pixel, node box tests (a grid:
its box and each cell visited) plus primitive tests, as the traversal counts them (the twins'
`steps` count the same). A grid's cells show as tiles of heat (scenario shot
`orbit-grid-heat1`).
Colour: dark blue (0) → blue → cyan → green → yellow → red → white at 127+ (mode 2: 1023+), on a log scale
(`HEAT_RAMP`, `heatColor`), shaded by the hit's brightness so the scene still reads. Mode 2
counts the shadow rays of the variant drawing (contact and denoise run as `hard` there: their
output passes would overwrite the heat; the cone's debug view as `cone`). The counters exist
only in the heatmap's pipelines (`rtWgsl(mode, budget, heat)`; at 0 the WGSL is byte for byte
what it was, raytrace.test.mjs). The frame's sums go to `rtStats[2..3]`:
`__cs.state().renderer.rt.accel` has `stepsPerPixel`, `nodeTestsPerPixel`, `primTestsPerPixel`
(of the last heatmap frame read back, `heatOf` its mode, `heatAccel` its static structure,
`heatFresh` whether its view is the last frame's) beside the static structure's
`static`, `staticNodes`, `staticBytes`, `staticBuildMs` and the dynamic one's; the FPS
overlay (`cl_showfps`) prints them as an `accel` line. Scenario
`renderer-pathtrace-accel`: each structure's heatmaps at de_legacy's long doors and from above,
and the dynamic structures' (mode 4). On lockstep pages a heatmap's numbers move only with
frames drawn on the GPU: the scenario waits with `drawUntil(want, ms, {gpu: true})`.

### Per map

`node web/engine/accel.bench.mjs -md` (the CPU: build ms of `buildStatic`, its nodes and
bytes, and per primary ray, through the JS twin, the node and primitive tests and the twin's
time; 160×90 rays from four eyes: each team's spawn towards the other's, two from above;
medians of 5 interleaved rounds; a shared, noisy machine: read the ratios):

| map | structure | prims | build ms | nodes | KB | depth | node tests / ray | prim tests / ray | steps / ray | JS trace ns / ray |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| de_slop | sah | 25 | 0.5 | 17 | 2 | 5 | 6.8 | 3.3 | 10.1 | 266 |
| de_slop | median | 25 | 0.2 | 15 | 2 | 4 | 8.6 | 5.8 | 14.4 | 378 |
| de_slop | lbvh | 25 | 0.2 | 19 | 2 | 5 | 10.1 | 7.0 | 17.1 | 428 |
| de_slop | grid | 25 | 0.2 | 64 | 3 | 1 | 3.0 | 3.7 | 6.6 | 444 |
| de_slop | grid2 | 25 | 0.2 | 34 | 2 | 2 | 2.3 | 3.4 | 5.7 | 443 |
| de_legacy | sah | 88 | 0.8 | 61 | 7 | 9 | 12.1 | 4.9 | 17.1 | 449 |
| de_legacy | median | 88 | 0.2 | 63 | 7 | 6 | 16.0 | 5.6 | 21.6 | 537 |
| de_legacy | lbvh | 88 | 0.2 | 59 | 7 | 9 | 16.0 | 6.2 | 22.2 | 533 |
| de_legacy | grid | 88 | 0.2 | 392 | 11 | 1 | 3.3 | 4.4 | 7.7 | 459 |
| de_legacy | grid2 | 88 | 0.3 | 253 | 9 | 2 | 2.8 | 4.9 | 7.7 | 499 |
| de_stack | sah | 217 | 0.6 | 149 | 18 | 10 | 16.3 | 4.1 | 20.4 | 518 |
| de_stack | median | 217 | 0.6 | 127 | 18 | 7 | 19.1 | 6.4 | 25.5 | 603 |
| de_stack | lbvh | 217 | 0.2 | 175 | 19 | 12 | 18.0 | 5.0 | 23.0 | 548 |
| de_stack | grid | 217 | 0.3 | 784 | 26 | 1 | 2.7 | 3.9 | 6.6 | 404 |
| de_stack | grid2 | 217 | 0.8 | 1728 | 38 | 2 | 3.3 | 3.6 | 6.9 | 564 |
| de_rackmount | sah | 68 | 0.3 | 45 | 6 | 7 | 11.9 | 6.3 | 18.2 | 443 |
| de_rackmount | median | 68 | 0.2 | 39 | 5 | 6 | 11.9 | 8.8 | 20.7 | 475 |
| de_rackmount | lbvh | 68 | 0.2 | 51 | 6 | 11 | 17.6 | 6.5 | 24.2 | 555 |
| de_rackmount | grid | 68 | 0.1 | 273 | 8 | 1 | 4.2 | 4.4 | 8.6 | 486 |
| de_rackmount | grid2 | 68 | 0.2 | 240 | 8 | 2 | 3.0 | 5.2 | 8.1 | 435 |
| de_cloudfarm | sah | 89 | 0.2 | 53 | 7 | 8 | 11.7 | 6.0 | 17.7 | 436 |
| de_cloudfarm | median | 89 | 0.2 | 63 | 8 | 6 | 17.3 | 5.7 | 23.0 | 555 |
| de_cloudfarm | lbvh | 89 | 0.1 | 61 | 7 | 8 | 18.0 | 10.4 | 28.4 | 661 |
| de_cloudfarm | grid | 89 | 0.1 | 252 | 10 | 1 | 2.9 | 3.6 | 6.5 | 452 |
| de_cloudfarm | grid2 | 89 | 0.2 | 291 | 10 | 2 | 2.4 | 4.3 | 6.6 | 421 |
| gs_megabyte | sah | 1868 | 5.4 | 1225 | 155 | 16 | 25.8 | 3.3 | 29.1 | 701 |
| gs_megabyte | median | 1868 | 3.9 | 1023 | 149 | 10 | 43.2 | 8.2 | 51.4 | 1170 |
| gs_megabyte | lbvh | 1868 | 2.7 | 1351 | 159 | 18 | 41.1 | 3.9 | 45.0 | 1050 |
| gs_megabyte | grid | 1868 | 3.5 | 7700 | 229 | 1 | 5.2 | 3.4 | 8.7 | 515 |
| gs_megabyte | grid2 | 1868 | 5.3 | 13840 | 305 | 2 | 3.9 | 5.3 | 9.2 | 578 |
| cq_moonshot | sah | 532 | 1.1 | 357 | 44 | 12 | 14.2 | 3.8 | 18.0 | 436 |
| cq_moonshot | median | 532 | 0.8 | 295 | 42 | 9 | 21.4 | 8.3 | 29.6 | 659 |
| cq_moonshot | lbvh | 532 | 0.7 | 411 | 46 | 17 | 23.7 | 3.5 | 27.2 | 608 |
| cq_moonshot | grid | 532 | 0.5 | 2079 | 55 | 1 | 3.8 | 12.6 | 16.5 | 626 |
| cq_moonshot | grid2 | 532 | 1.2 | 2945 | 68 | 2 | 5.0 | 4.3 | 9.3 | 720 |
| rc_hotfix_highway | sah | 161 | 0.4 | 109 | 13 | 10 | 14.6 | 2.2 | 16.8 | 417 |
| rc_hotfix_highway | median | 161 | 0.3 | 127 | 14 | 7 | 22.1 | 6.6 | 28.7 | 628 |
| rc_hotfix_highway | lbvh | 161 | 0.2 | 125 | 14 | 12 | 12.7 | 3.6 | 16.3 | 411 |
| rc_hotfix_highway | grid | 161 | 0.2 | 648 | 18 | 1 | 4.6 | 9.5 | 14.1 | 590 |
| rc_hotfix_highway | grid2 | 161 | 0.3 | 945 | 21 | 2 | 5.1 | 5.2 | 10.4 | 694 |

A grid's "node tests" are its box and the cells it visits, each dearer than a BVH node's slab
test (a DDA step plus a cell read), so read the steps within a family and the times across.

What it says: the maps are small (25–1868 boxes, a few big ones), so every build takes a few
ms at most and every structure fits in about 300 KB. Among the BVHs SAH takes the fewest steps
on nearly every map (median and LBVH 20–75% more; gs_megabyte, the largest, 1.5–1.8×); LBVH
draws level with it on rc_hotfix_highway (a long road of similar boxes, where the Morton order
is the road's). The grids walk few cells (3–5 a ray) and test about as many boxes as SAH's
leaves, at 4–7× SAH's memory in cells (the big floors are listed in many cells); the two-level
grid pays off where boxes cluster (cq_moonshot, rc_hotfix_highway: 40% fewer box tests than one
level) and costs memory where they don't (de_stack, gs_megabyte). On the CPU twin the times
are within ±25% of SAH's (a DDA step costs about two node tests).

On the GPU (`perf-profile-pathtrace-accel`: the spawn view, 960×540 at 50%, trace (GPU) ms,
medians of 3 interleaved rounds of 6 frames, measured when the scenario ran 3 rounds; it now runs
one, for the nightly's time (tk_45809c54); SwiftShader on a shared machine, load ~8–15: read
the ratios; the operator's RTX 5080 numbers belong here too):

| map | sah | median | lbvh | grid | grid2 |
|---|---:|---:|---:|---:|---:|
| de_legacy | 818 | 837 (1.02×) | 821 (1.00×) | 711 (0.87×) | 737 (0.90×) |
| de_rackmount | 1737 | 1943 (1.12×) | 2098 (1.21×) | 1398 (0.80×) | 1403 (0.81×) |
| de_stack | 1149 | 1274 (1.11×) | 1263 (1.10×) | 973 (0.85×) | 1025 (0.89×) |

The BVHs order as their steps (SAH < median < LBVH). The uniform grid is the fastest here,
10–20% under SAH, with the two-level one close behind: on SwiftShader (a CPU running the
shader per lane, no divergence cost to speak of) a short DDA with a few box tests beats a
dozen-deep stack walk; a real GPU, where divergent loops and the cells' memory reads cost
more, may well order them differently: the RTX 5080 run decides. Heatmap (`renderer-pathtrace-accel`,
de_legacy's long doors, steps per pixel, primary / every ray): SAH 24.5 / 40.6, median
29.9 / 53.8, LBVH 47.5 / 79.2, grid 10.8 / 17.9, grid2 14.1 / 21.5. The dynamic part (mode 4)
there holds only the viewer's own body: about one test a pixel with either structure; a
crowded round is where `r_pt_accel_dyn grid` would show.

On a real GPU (the AMD Vega iGPU, `-gpu hw`: the same spawns at 480×270 rays, `hard`, trace
GPU ms from timestamp queries, medians of 5 interleaved rounds of 30 frames) the grids win by
far more than on SwiftShader, and the BVHs tie:

| map | sah | median | lbvh | grid | grid2 |
|---|---:|---:|---:|---:|---:|
| de_legacy | 4.66 | 4.77 (1.02×) | 4.69 (1.01×) | 2.29 (0.49×) | 2.35 (0.50×) |
| de_rackmount | 17.89 | 18.04 (1.01×) | 18.14 (1.01×) | 7.74 (0.43×) | 7.69 (0.43×) |
| de_stack | 6.91 | 7.06 (1.02×) | 7.22 (1.04×) | 2.81 (0.41×) | 2.78 (0.40×) |

SwiftShader's 0.80–0.90× becomes 0.40–0.50×: on a GPU the BVH's divergent, stack-deep walk
costs about twice the grid's short DDA, and SAH's fewer steps buy nothing over median or LBVH.
`grid` and `grid2` tie on these maps. So on hardware `grid` (or `grid2`) is the better default for
the static part; the cone shadow still walks a BVH (`accelFor`), the one variant this doesn't
speed up (cone on de_rackmount 17.5 ms vs `hard` + grid 7.7).

What is not done (P3, if the RTX numbers ask for it): a kd-tree (SAH), an octree, tighter
bounds for the dynamic part (OBBs, spheres, k-DOPs); the grids for the cone shadow's walk.

## Overlays: decals, casings and see-through solids in the trace's shadows

The marks pass rasters decals, casings and see-through solids (alpha < 1: replay ghosts, a
car's smoke) over the traced image. They are lit by the same light grid, lamps and sun as the
raster's, but no shadow maps exist under the tracer, so they used to be unshadowed: a bullet
hole's pale chips glowed in a shadowed corner, a casing on a shaded floor looked sunlit, and
under lab_lights' lamps every chip was lit by the lamps behind the walls. Their shadows now
come from the trace (`engine/gpu/rtoverlay.js`, gen/glsl shadow.js `RT_OVERLAY`):

- **On a traced surface (decals, casings): the trace's visibility at the pixel.** `light()`
  records, at each hit, the sun's visibility (`gRtSunV`: the variant's shadow, 0 on a face
  turned from the sun) and the local lights' (lamps and muzzle lights together: the shadowed
  sum's luminance over the unshadowed's, `gRtLocS`/`gRtLocU`). The trace writes them
  beside its depth (the depth target is `rg32float` now: `.g` = sun·255·256 + local·255, exact
  in an f32; `rtVisCode`, twin `visCode`). The overlay programs (the tracer's variants compile
  with `RT_OVERLAY`) read it at their fragment's pixel (`rtOvBegin`, uniform `uRtOv` 1) and
  take it as the sun's shadow and a factor on the local lights. A decal reads its own pixel
  (the face it lies on); a casing the brightest of its pixel and four taps 5 cm away on
  screen (`CASING_TAP_M`): the pixel behind a lying casing can be in its own shadow
  (`r_casing_shadows`), the taps around it are not, while a real shadow covers them all.
  Whatever the variant drew is what they get: `hard`, `rays`, `cone`, `hybrid`'s shadow map;
  `contact` and `denoise` their visibility before the filter (hard, resp. the N rays' noisy
  mean: a decal in a `denoise` penumbra is grainier than the floor around it).
- **Floating (see-through solids): rays per solid.** The surface behind a ghost is somewhere
  else, so the renderer casts hard rays on the CPU from each see-through solid's centre
  (`solidVis`): to the sun, and to each lamp in reach that the tracer traces, weighted by its
  unshadowed light there (falloff, spot cone; no N·L: a solid faces every way), through the
  map's static boxes (the JS twin `bvh.js trace` over a SAH BVH of the tracer's static boxes,
  `shadowScene`, built when the first one shows; the lid above the cut skipped as the tracer
  does). One value per solid (a ghost's part), handed to its draw (`uRtOvVis`, `uRtOv` 2).
  Limits: players, cars and movers don't shadow them (the dynamic structure is the GPU's);
  muzzle lights neither; nor do roads (`shadowScene` takes `staticBoxes`, not the road
  triangles: a ghost under a deck is lit as if the deck weren't there).

The options menu has no row for it: it costs nothing measurable (below). `gfxOptions({
ptOverlayShadows: false })` (test API) turns it off for A/B shots and timing.

Cost (`perf-profile-pathtrace-overlay`: 1024 decals and 512 casings in view, 960×540 at 50%,
SwiftShader, interleaved off/on, medians of 3 rounds of 6 frames, GPU ms):

| view | trace: main (r32float) | trace: this (rg32float + the record) | marks: main | marks: off | marks: on |
|---|---:|---:|---:|---:|---:|
| de_slop, decals + casings in the sun and a wall's shadow | 699 | 706 | 23.3 | 24.3 | 24.8 |
| lab_lights, under the spot and its crate's shadow | 1168 | 1155 | 37.7 | 37.5 | 37.4 |

The trace's extra channel and the sums are within the run-to-run noise (±3%), as are the
overlays' taps (a casing's five reads). The see-through solids' rays cost about 10 µs a solid on
the CPU (node, de_rackmount's 21 lamps and gs_megabyte's 175: 8–10 µs; de_slop, sun only:
0.5 µs), a ghost's 15 parts 0.15 ms; their scene's build at map load 0.2 ms (de_slop) to 22 ms
(gs_megabyte). `renderer.rt.overlaySolids` / `overlaySolidMs` / `overlaySceneMs` say what a
frame paid.

Scenario `overlay-shadows-pathtrace`: de_slop's decals and casings across a wall's sun shadow
and two see-through boxes (one in it, one in the sun), before (off) and after, `cone` and
`denoise`, `r_casing_shadows 1`; then lab_lights' spot and its crate's shadow, before and
after; the shadowed decals' luminance is asserted (`lums`).

## Not in phase 1

- Bounces / GI, temporal accumulation (later phases, behind options of their own); `denoise` (above) filters only the shadow terms, spatially.
- Decals, casings and see-through solids are rastered over the traced image, shadowed by
  the trace ("Overlays" above). With `r_casing_shadows 1` the casings also cast: each is an oriented box in the frame's
  dynamic BVH (`engine/instanced.js` `bitMatrix`: the prism's length by its octagon's mean
  width) that only shadow rays hit (`bvh.js` `FLAG_SHADOW_ONLY`; primary rays pass through
  to the raster's prism). Shadow rays need no normal offset, so a lying casing's shadow is
  as crisp as the sun's on anything else (scenario `casing-shadows-pathtrace`).
- MSAA (one ray per pixel; FXAA and render scale above 100% work).
- The map previews and the garage are WebGPU raster.
- SwiftShader (headless) can't compile the lit tracer for maps with many materials
  (gs_megabyte: 20, cq_moonshot: 19), whatever the shadow variant (`hard` included): its
  GPU process dies in the compile. de_* maps (up to 9) compile; the bigger soft variants take
  ~2–3× `hard`'s compile time there.
  It is SwiftShader's limit only: on a real GPU (the Vega, `-gpu hw`) every variant compiles and
  draws on both (960×540 rays, trace GPU ms, 30 frames): gs_megabyte hard 18.8, contact 20.2,
  cone 21.4, denoise 4 37.1, rays 16 101.9, hybrid 12.1 (+ its raster sun map); cq_moonshot
  hard 37.1, contact 41.1, cone 44.5, denoise 4 91.9, rays 16 284.6, hybrid 32.4.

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
- `node --test web/engine/gpu/rtshadow.test.mjs`: the shadow variants' pure parts: light
  sizes, the disc samples (in the disc, area-uniform, stratified, rotated), the cone rays,
  the penumbra width (vs the light's edges through the blocker's), the box and wedge SDF (vs a
  dense surface), the disc-past-an-edge share (Monte Carlo), the golden-section minimum (vs a
  dense scan), the cone shadow vs the reference rays, the silhouette depth (vs the smallest
  shift that misses the box; a solid's the same box's), octahedral normals, each variant's WGSL
  and defines.
- Scenario `renderer-pathtrace-shadows`: every variant at the same views (de_legacy in the
  sun, lab_lights' lamps): `<view>-<variant>.png` side by side; the Options rows (shown only on
  pathtrace; the ray count only with `rays`). `renderer-pathtrace` (in the smoke set) checks the
  rows too; `pattern-sharpness` checks they're absent on WebGL. `perf-profile-pathtrace-shadows`:
  the per-variant frame-time table below.
- `rtshadow.test.mjs`, denoise: the pixel's samples (fixed, spread, one per ring), the à-trous steps, the
  filter's twin: no penumbra no change, a 4-ray straight-edge penumbra filtered to the exact one (RMS
  0.088 -> 0.016, no bias), no bleed over a depth step or a crease, a grazing floor still blurred, the
  near ring; its WGSL (own defines, one call site per traversal, the passes' bindings), and no
  other variant's WGSL changed.
- `grid.test.mjs`: `gridRes`, each box in exactly its cells (both grids), traces vs internal/sim's
  raycast and the BVH, axis-aligned rays, the walk's counts; `raytrace.test.mjs`: the grids'
  WGSL walk per part (the BVH's untouched), the cone keeps BVHs, `buildDynamic` with a grid.
- `bvh.test.mjs` (r_pt_accel): every build holds every box once, nests, is deterministic and
  traces what internal/sim's raycast does; SAH's bytes pinned; Morton codes; SAH's steps the
  fewest on de_legacy / de_rackmount; `raytrace.test.mjs`: each build's records trace the same
  hits, the heatmap's WGSL (its counters, none without it), its ramp.
- `node --test web/engine/gpu/rtoverlay.test.mjs`: the visibility code (exact in an f32, decoded
  as written), the local ratio, the see-through solids' rays (sun, lamps weighted, untraced lamps,
  spots, the lid), the trace's store in every variant (`rg32float`, one `rtDepthOut`), the overlay
  programs' `RT_OVERLAY` (the raster's unchanged).
- Case `video-renderer-console`: `r_pt_accel`, `r_pt_accel_dyn`, `r_pt_accel_debug`, `r_renderer pathtrace`, `r_pt_aa`, `r_pt_shadows`, `r_pt_shadow_rays`, `r_pt_denoise_rays`, `r_pt_shadow_debug`, `r_pt_shadow_lights`, `r_pt_shadow_rest`.

## Frame time (SwiftShader: for comparison on real hardware)

`perf-profile-pathtrace` (perf-profile's maps and views, 6 frames each in the scenario (the table: a run with 12), waited for on the GPU),
960×540 canvas at 50% render scale (the scenario sets it) (480×270 rays), `r_pt_aa 1`. Headless means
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

### Per shadow variant

`perf-profile-pathtrace-shadows` (one run, 6 frames per variant and view, waited for on the
GPU; 960×540 at 50%: 480×270 rays): frame ms / trace (GPU) ms, the trace pass including
contact's filter; hybrid's sun shadow map pass is 4–9 ms more GPU. SwiftShader again: the
module's fixed cost per invocation dominates and differs per variant's code size, so read
the order, not the ratios (on an RTX 5080 the tracer holds a vsync-capped 120 fps above
100% render scale in `hard`).

| view | hard | rays 4 | rays 16 | contact | cone | hybrid |
|---|---:|---:|---:|---:|---:|---:|
| de_slop spawn (sun) | 666 / 635 | 867 / 839 | 1370 / 1344 | 672 / 645 | 1094 / 1068 | 429 / 399 |
| de_legacy spawn (sun) | 751 / 725 | 987 / 961 | 1739 / 1712 | 779 / 754 | 1292 / 1267 | 505 / 476 |
| lab_lights spots (lamps) | 1156 / 1129 | 1634 / 1607 | 3274 / 3248 | 1127 / 1101 | 2353 / 2329 | 930 / 901 |

- `rays` grows with N × lights (16 rays: about 2–3× `hard`): the reference, not a setting.
- `contact` costs what `hard` does (the filter is a few ms).
- `cone` was 1.5–2× `hard`, 0.7–0.8× `rays 16` (the table). With the polar lit half and the
  exact spans (the hard lines in the penumbra fixed) a trimmed run gave 1.75× `hard` in the sun
  (de_slop 685 / 1197 ms) and 2.8× under lamps (lab_lights 1094 / 3099 ms: lamp penumbras are
  wide, every pixel in them runs the 16 directions over the list), still under `rays 16`'s 3×. Its first version (no seam handling: the
  knife cuts) was `hard` + 3–15% in the sun; the blocked half's march and the shared list
  of the boxes near each cone (private memory, slow on SwiftShader) cost the rest. Knobs, if
  it matters on real GPUs: `CONE_DIRS`, `CONE_MERGE`, `CONE_LIST` in rtshadow.js.
- `hybrid` is the cheapest in the sun: no sun rays at all, the shadow map is a raster pass.
- `denoise` (trace ms including its three filter passes; interleaved A/B, 3 rounds x 6 frames,
  medians, a shared machine: read the ratios):

  | view | hard | cone | denoise 2 | denoise 4 | denoise 8 |
  |---|---:|---:|---:|---:|---:|
  | de_rackmount spawn (sun + many lamps) | 1799 | 4682 (2.6x) | 2629 (1.46x) | 3968 (2.2x) | 6047 (3.4x) |
  | lab_lights spots (lamps) | 1075 | 2320 (2.2x) | 1340 (1.25x) | 1552 (1.44x) | 2024 (1.9x) |

  Its cost is N any-hit rays per light (the filter: a few ms), so it grows with the lights a pixel
  sees: the budget (`r_pt_shadow_lights`) bounds it on lamp-dense maps. 4 rays: under cone on both,
  and at the audit spots as close to `rays 64` as cone (mean |diff| /255 at long-doors' corner 0.38
  vs cone 0.21, lab_lights spot-crate 0.20 vs 0.09; no crease at the opening's corner).
- **On a real GPU** (an AMD Vega iGPU, Ryzen 5000 "Renoir" (RADV); `go run ./cmd/sim -gpu hw`;
  the same views, trace GPU ms from timestamp queries, medians of 5 interleaved rounds of 30
  frames; docs/profiling.md "On a real GPU"), the order changes:

  | view (rays) | hard | cone | denoise 2 | denoise 4 |
  |---|---:|---:|---:|---:|
  | de_rackmount spawn, 480×270 | 17.9 | 17.5 (0.98x) | 31.7 (1.77x) | 56.9 (3.2x) |
  | lab_lights spots, 480×270 | 5.0 | 7.8 (1.56x) | 7.8 (1.57x) | 11.4 (2.3x) |
  | de_rackmount spawn, 960×540 | 65.4 | 60.8 (0.93x) | 115.1 (1.76x) | 209.2 (3.2x) |
  | lab_lights spots, 960×540 | 18.9 | 29.4 (1.55x) | 29.5 (1.56x) | 43.7 (2.3x) |

  SwiftShader had cone at 2.2–2.6× `hard` and `denoise 4` under it; on the Vega cone costs what
  `hard` does under many lamps (de_rackmount: the culled, budgeted lamps leave few cones to
  march) and 1.55× under lab_lights' wide spots, while `denoise` costs its N rays a light
  (2 rays ≈ cone, 4 rays 2.3–3.2× `hard`). On real hardware cone is the cheaper soft shadow,
  4 rays never. (The tracer is ~100–200× SwiftShader: de_rackmount hard 1799 -> 17.9 ms.)

