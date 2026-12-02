# Stunt racing: roads in any direction, cars on any surface

Design note (P0) for the stunt track epic (board task tk_84e2b124): a race map with
flat parts, climbs and descents, diagonal roads, banked turns, a spiral, a loop, a
barrel roll, a long jump and a wall ride. Today's world is axis-aligned boxes plus
wedges and the car is a 2.5D heightfield car (docs/racing.md, internal/sim car.go):
it can't be upside down, can't drive on a wall and can't follow a road that isn't
over its own footprint. This note is the plan for the engine work and the map.

**Status (tk_8ad880cc):** one car model now, the rigid body of section 2, on every
map: box tracks and road maps alike (a box floor drives exactly like a road's deck:
`TestCarSameOnBoxAndRoad`). The heightfield car is deleted. Where this note speaks of
"the classic car" or "two models" it is history: what was planned and built on the
way.

**Original design.** Inspired by the arcade stunt-racer genre in general, nothing
more: the track, the piece set, its names and its look are ours (the motherboard /
dev-parody world of the other rc_ maps). No recreation of any existing game's
tracks, block catalogue, names or visuals.

Phases (each pushed green on its own): **P1** geometry, **P2** the car on it,
**P3** drawing it (raster, tracer, radar), **P4** the map and its bots, **P5** tuning.

## 1. The road primitive

### A road is a chain of pieces along a moving frame

A `content.Road` is a start frame and a list of pieces. The frame is the road's
centre line at the deck's surface: position `P`, and an orthonormal basis `F`
(forward), `U` (the deck's up), `R` (right). Every piece is a length plus
**body-frame turn rates**, constant along the piece or ramped linearly from the
previous piece's (`Ease`):

| field | meaning |
|---|---|
| `Len` | m of centre line |
| `Yaw` | total turn about the deck's up (rad; + left), the classic flat corner |
| `Pitch` | total turn about the deck's right (+ nose up): climbs, crests, loops |
| `Roll` | total twist about forward (+ right side down): banking, barrel rolls, wall rides |
| `Ease` | the rates ramp in from the previous piece's over this share of the piece (0: a step) |
| `Profile` | the cross-section from here on (below); omitted: the previous one |

Rates in the body frame compose everything with one rule: a constant body angular
rate is a rotation about a fixed axis, so a flat turn (yaw), a banked turn (roll in,
then yaw), a loop (a helix about a level axis across the road), a vertical-axis helix (a rate vector equal
to world up in the body frame: yaw plus a little roll because the deck is pitched), a
barrel roll / corkscrew (roll 2π, see 1.4) and an easing transition (ramped rates)
are all the same integrator. Diagonal roads are just a yaw that isn't a multiple of
90°.

**Integration** (shared Go, `internal/road`, generated to `web/gen/road.gen.js`; its own package so the map code can place things along a road without importing internal/sim): the
frame steps every `roadStep` (0.25 m, the last step shortened to land on `Len`
exactly) by the step's rotation (axis-angle with `detmath.Sin/Cos`, applied to the
basis, re-orthonormalised with `math.Sqrt`, which is exact in both languages) and
the position by the mid-step forward plus the shift. Every product next to a `+`/`-`
gets its `float64(...)` barrier. The frames are sampled every `meshStep` (1 m, or
finer where the twist across the deck would sag: below) for the geometry.

**Authoring helpers** (prefabs, `internal/content/prefabs/road.go`) compute the rates
from the shapes a map author thinks in: `Straight(len)`, `Turn(radius, angle)`,
`Banked(radius, angle, bank)` (bank in, turn, bank out, eased), `Ramp(len, rise)`
(an S of two eased pitch arcs), `Crest`, `Dip`, `Loop(radius, shift)` (eased entry,
the circle, eased exit), `Spiral(radius, turns, rise, bank)` (vertical axis),
`BarrelRoll(len, radius)` (corkscrew), `Kicker(angle)` + `Gap(len)` + `Landing(angle)`
(a jump), `WallRide(len)` (roll to 80-90°, hold, roll back). A track closes when the
last piece's end frame meets the first's start: `CheckClosed` (≤ 1 cm, ≤ 0.1°) is a
map test, not a runtime fix-up: the author adjusts the pieces (a helper can solve one
final `Turn` + `Straight` to close a planar gap).

### Cross-section (`Profile`)

Deck width, deck thickness (0.6 m: it is a solid, bullets and shadows stop on it),
per side a curb (height, width) and a wall (height; 0 none), and materials (deck,
curb, wall, underside). A wall ride piece has a tall wall on one side; a tube section
(the barrel roll) has walls on both sides. Width may change between pieces (blended
over the next piece).

### Compiled into convex hulls (collision) and their faces (drawing)

`road.Compile(roads) []Hull`, run by the server **and** the client (the same
generated code: the map JSON carries only the road definitions, kilobytes, never the
compiled geometry). A `Hull` is a convex polyhedron: up to 8 planes (`n·x ≤ d`), its
vertices, its AABB, a material, and per face the texture frame (u along the road's
arc length, v across) so the drawing lines up with the road.

Per mesh step and per cross-section part (deck, each curb, each wall) the compiler
emits either

- one **hexahedron** (two end caps, top, bottom, two sides: 6 planes) when the top
  quad is planar within 1 mm. That is every flat turn, loop, constant-bank turn
  (an isosceles trapezoid) and straight: most of a track; or
- two **triangular prisms** (5 planes each) splitting the quad along a diagonal, when
  it is twisted (a bank transition, a helix's screw, a barrel roll). A triangle is
  always planar, so the deck's top surface is exactly the triangles, watertight:
  adjacent pieces share their vertices bit for bit.

Collision and drawing use the same faces, so the car never floats over or sinks into
what you see. Each hull's top face is "the road" (flagged), its sides and bottom are
walls/underside. A wedge is already a convex hull (a box cut by one plane): wedges
stay as they are (`Box.Ramp`), hulls are a new list.

**Why not boxes in `Map.Boxes`** (the wedge trick: "everything that walks the boxes
treats a new solid as its bounding box, conservatively"): a diagonal or looping road's
bounding box is a huge block of air; treating it as solid breaks movement, bullets and
sight. Hulls are a separate list, `World.Hulls`, and every consumer is taught them
explicitly (the table in 6).

**Broadphase**: a track is a few thousand hulls (a 2 km lap at 1 m steps with deck,
two curbs and walls), too many for the linear scans the box code does. `World` gets a
uniform grid (4 m cells, xz plus y bands) of hull indices built once at load in shared
code; queries walk cells in a fixed order and dedupe by index, so the result order is
deterministic on both sides.

Wire and storage: `Map.Roads []Road` (json `roads`, omitempty), pieces as small
structs; the golden file of each map pins the road definitions plus a hash of the
compiled hulls (the map's golden), and `TestRoadParityWithJS` compiles every
map's roads in Go and through the generated JS and compares the bits.

## 2. The car on any surface (P2)

### Two car models, chosen by the map (history: now one)

(Built first: a map with roads ran the stunt model, the rigid body of P6a; one
without, the classic car. Since tk_8ad880cc every map runs the rigid body and the
classic car is gone. The plan below, as written before it:)

The stunt model is a new step function, `World.StepCarStunt`, selected by a map rule
(`Map.Rules["car_model"] = "stunt"`, set by any map with roads). The existing tracks
keep `StepCar` untouched, so every existing trace and case is bit-identical (simdiff
shows only the new cases). Once the stunt model is tuned it can be offered to the old
tracks as a separate decision.

### State

`sim.Car` gains an orientation quaternion `Q` (body: x right, y up, z aft, the seat's
frame) and an angular velocity `W` (rad/s, body frame, air control). `Yaw`, `Pitch`,
`Roll` stay as derived values (heading on the horizontal plane, etc.) for the HUD,
bots, the classic code paths and the wire; the stunt pose itself is `Q`. Wire: `q` on
`CarState` (`hot,angle` per component; the self copy `exact`), sent only for cars
with a non-identity orientation model (omitempty), so the old maps' snapshots are
unchanged. `Pos` stays the footprint centre at the wheels' contact (in the car's own
up), so every placement helper keeps its meaning on flat ground.

### One step (sub-steps of ≤ 0.25 m, up to 6 at stunt speeds)

1. **Wheel probes.** Four rays from the hubs (wheelbase × track in the body frame,
   `Ride + Travel` up the car's own up) along the car's down, length
   `Ride + Travel + snap`, against hulls, boxes and wedges (one `RayWorld` over
   `RaySolid` and the hulls' plane clipping). Each hit gives a point, a normal and the
   suspension's compression (drawn: `Comp`, `Contact`).
2. **On the ground** (two or more wheels hit): the surface normal `N` is the mean of
   the hit normals (normalised). The body's up turns onto `N` (the minimal rotation,
   stiff: most of the way per step, like today's tilt), the body sits at the hits'
   mean plus `Ride` along `N`. The velocity's component into the surface is removed
   (the road pushes back); a component away from it that the surface can't follow is
   kept (see 3: crests and ramp ends launch it).
3. **Gravity and adhesion.** Gravity is always world down, 20 m/s² (`CarGrav`). On
   the ground it splits into the part along the surface, scaled by `SlopeG` (0.5, as
   today's `CarGrav*0.5*sin(pitch)`: an arcade car climbs better than physics says),
   and the part into or out of it, full. **Downforce** presses the car into the
   surface with `Kd·v²` (m/s², `downforce` per car in cars.json). The car stays
   attached while the free path under gravity plus downforce would meet the surface
   again within the probes' reach; otherwise it is airborne. No curvature has to be
   known: the probe after the move decides. This is what makes a loop hold at speed
   (the road curves into the car faster than it falls away) and fail slow (it falls
   off the ceiling), and a crest launch the car when it is faster than the crest is
   round.
4. **Drive in the surface's plane.** The same drive as today (throttle up to
   `TopSpeed`, brakes, coasting, boost, slip, upgrades), with "ahead" the body's
   forward projected onto the surface and "sideways" its right. Steering turns the
   body about `N`. **Grip is limited by the normal load**: the sideways speed removed
   per second is `Grip`, but at most `Mu·(g·N_y + Kd·v²)` m/s² (`grip` limited by
   `mu`, a new per-car value). On a floor that is never the limit at today's grip
   values (so the stunt model drives the flat like the classic one); on a wall
   (`N_y = 0`) only downforce holds the car up: below the threshold it slides down
   the wall and off.
5. **Body collision.** The body is three spheres along its length (radius half the
   width, centred at mid-height in the body frame). Against a hull: the signed
   distance to its planes (the largest `n·c − d`, conservative near edges), pushed out
   along that plane's normal and the velocity into it removed, as the classic car's
   disc push did; a hull top face under the wheels is ground, not wall (the spheres sit
   above it by the ride height). Against boxes the same with the box's six planes;
   other cars are spheres against spheres in 3D. The classic car's wall-scrape turn
   works in the surface's plane. (Built differently: the body touches the map by
   twelve points, other cars by discs on their relative velocity; docs/racing.md.)
6. **Air.** No adhesion, full gravity, light drag. **Air control**: throttle/brake
   pitch the nose (`AirPitch` rad/s²), steering yaws, steering with the handbrake
   held rolls (`AirRoll`); `W` is damped so a released key settles. Enough to level
   out for a landing or to add a flip, not to fly.
7. **Landing.** When the wheels find ground again: the angle between the car's up and
   `N`. Under 35°: a clean landing, the body snaps to the surface, the velocity's
   normal part is removed (a hard landing above 12 m/s into the surface costs speed
   and, later, a little car HP). 35-90°: a scrappy landing, it rights itself onto the
   wheels over 0.3 s and loses half its speed. Over 90° (on its roof or side): it
   **wrecks**.
8. **Wrecks and resets.** A wreck (roof landing, a car on its roof or side for 1.5 s,
   or falling below the map's pit) goes through the race's existing wreck path: back on
   the last gate passed after the countdown, upright, at the gate's spawn and yaw.
   A manual reset (a new bind, `+carreset`, held 1 s: back on the last gate; costs the
   same time as a wreck minus the explosion) for a car stuck somewhere odd. Checkpoints
   stay AABB volumes and are placed on flat, straight road (their respawn is upright).

### Speed thresholds (the design targets; the cases pin them)

With `g = 20`, `SlopeG = 0.5`, initial `Kd = 0.03 /m` and `Mu = 1.0` (P5 tunes them
per car; the formulas are what the cases check):

| piece | holds when | e.g. |
|---|---|---|
| loop, radius R (inside the circle), at the top | `v_top² (1/R + Kd) ≥ g` | R = 9: v_top ≥ 11.9 m/s |
| loop entry (bottom) | `v_bot² ≥ v_top² + 2·SlopeG·g·2R` (the engine helps on the way up) | R = 9: v_bot ≥ 22.4 m/s (81 km/h) |
| wall ride (vertical) | `Mu·Kd·v² ≥ SlopeG·g` (doesn't slide down) | v ≥ 18.3 m/s |
| barrel roll / corkscrew, tube radius R, pitch angle α | inverted: `(v cos α)²/R + Kd v² ≥ g` | R = 7, α = 20°: v ≥ 11.3 m/s |
| inverted straight (no curvature) | `Kd v² ≥ g` | v ≥ 25.8: never designed in on purpose |
| crest of radius R | stays down while `v² (1/R − Kd) ≤ g` | any speed when R ≥ 1/Kd (33 m); R = 15: up to 23.3 m/s (a kicker's end launches regardless: the road stops) |
| jump, kicker θ, gap D (level) | `v² sin 2θ / g ≥ D` | θ = 20°, D = 25 m: v ≥ 27.9: needs the boost pad |

Top speeds are 24-28.5 m/s (the four tiers), so every stunt is in reach of every car
on the racing line, and missing a booster or lifting in a loop has a visible
consequence. Each stunt piece gets a **booster strip** before it where its entry speed
needs one (an accelerator zone for cars: adds speed along the deck up to `CarBoostTop`
× top; the existing `Launcher` / accelerator zone generalised to cars).

The compiler records, per hull, the piece kind and its **minimum entry speed** from
these formulas, so the bots and the HUD (a "SPEED!" chevron colour) know it.

## 3. Determinism (shared Go only)

- All of it (road integration, compile, broadphase, probes, the car step) is
  `internal/sim`, translated to `web/engine/sim.gen.js`. No JS physics.
- `detmath.Sin/Cos/Hypot` for every rotation and length; `carAtan` for angles; no
  `math.Atan2/Acos` (an `atan2` from `carAtan` goes into detmath if needed).
  Quaternions use only `+ - * /` and `math.Sqrt` (exact); renormalised each step.
- `float64(...)` barriers on every product next to a `+`/`-` (the translator rejects
  the rest; `TestNoFusedMultiplyAdd`).
- Fixed iteration orders: hulls by index, broadphase cells by index, probes in wheel
  order, sums in that order.
- Tests: `TestCarStuntParityWithJS` (seeded runs of every car type on lab_stunt and the
  map, Go vs the generated JS, every bit), `TestRoadParityWithJS`, simdiff empty on all
  existing cases, `TestCasesAgree` on the new cases.

## 4. Drawing it (P3)

- **Raster (WebGL and WebGPU)**: the client compiles the roads (the generated code)
  and appends the hulls' faces to the map mesh as triangles (a `hullMesh` next to
  `boxMesh`): per face its normal, uv from the compiler's texture frame (u = arc length,
  v = across, so lane lines and chevrons run along the road through loops and rolls),
  the material per face kind (deck, curb, wall, underside). Shadow maps render the same
  mesh, so the road casts and receives sun and lamp shadows with no extra work.
  Supports: plain boxes (pillars) the prefab adds under the road where it is high, in
  `Map.Boxes`.
- **Materials**: a new road deck material (ours: dark deck, a glowing centre
  "trace" line and edge chevrons, `aaBand`/`aaLine` for every stripe), a curb and a
  translucent-looking wall panel; the stunt pieces get their own accent colour per
  kind (loop, roll, wall ride, jump) so the player reads what is coming.
- **Light grid** (`lights.js`): hulls voxelised into solid cells (a cell is solid if
  its centre is inside the hull; blocked faces as for wedges), so lamps don't leak
  through decks.
- **Ray tracer** (`bvh.js`, `gpu/raytrace.js`, `grid.js`): a new static record kind,
  the hull (bounds + up to 8 planes: a record of 10 vec4, in a second record array the
  leaves index with a kind bit). The ray test is plane clipping (Kay-Kajiya over the
  planes), the same as the JS twin in `bvh.js` and pinned against `RayWorld` on the map
  (as `bvh.test.mjs` pins boxes and wedges against internal/sim's raycast). Shading
  takes the face's uv frame like the raster. The SAH BVH and the grids take hulls by
  their bounds; the cone shadow's walk too.
- **Radar / minimap**: the deck faces projected to xz (filled), shaded by height;
  the layer of the local car (within 4 m of its height) drawn on top, the others dimmed,
  so a spiral or a crossover reads.
- **Camera**: the chase camera follows the car's up through loops and rolls (slerped,
  as the gravity roll does) with `cl_carcam_horizon 1` to keep the horizon level for
  those who get sick. The driver's body, gun and the viewmodel follow the car's frame.
  Spectators' chase camera on a driver (web/game/observer.js chaseCar) is the same camera
  (carcam.js chaseEye) on the followed car as drawn, in the frame stuntFrame makes from its
  replicated orientation (q), smoothed on the frames' time, the orbit turning with the car
  and pulled in front of a road or wall behind it: never inside the deck over a loop's top
  or in a corkscrew (scenario spectate-stunt).

## 5. The map and its bots (P4)

- **Map**: `rc_infinite_loop` (working title): a closed lap, ramping up: a flat start
  straight and grid, a climb onto a deck, two diagonal banked turns, a descent, a
  spiral down (two turns round a server-rack tower), a booster and the loop, a barrel
  roll through a cable tunnel, a long jump over a gap, a wall ride on a long left-hand
  wall, a crest, and the finish. Checkpoints on flat stretches between stunts (a wreck
  in a stunt puts you just before it). A pit below everything; supports under the high
  parts; `Meta` text, the golden file, `sim/scenarios/map-rc_infinite_loop.json`.
- **A test map** `lab_stunt`: each stunt piece on its own straight (loop, wall ride,
  corkscrew, jump, spiral, banked turn), for the cases and for tuning.
- **Racing line**: generated from the roads, the deck centre every 1.5 m in 3D (with
  the frame's up), replacing the hand-placed `RaceLine` for road maps.
- **Bots** (`ai_race.go`): placement on the line becomes 3D (nearest point within the
  forward search window, so a spiral's layers and a loop's top don't confuse it; the
  window already exists); steering aims at the point ahead **in the car's own surface
  frame** (the target projected onto the tangent plane); the speed plan adds each
  stunt's minimum entry speed as a floor (full throttle and boost before a loop, a
  wall ride, a jump: the compiler's per-hull thresholds) besides the corner limits;
  in the air it uses air control to match its up to the landing surface's normal
  (predicted by stepping the ballistic path against the hulls). `TestDriveTheTracks`
  (the autopilot lap with the real physics) runs on the new map for every car type.
- **Navgen**: none (a race map is driven, as today).

## 6. Who has to know about hulls

| what | where | P | how |
|---|---|---|---|
| definitions, compile, broadphase | `internal/content` (Road), `internal/road`, `World.Hulls`/`World.Grid` | 1 | above |
| map JSON, golden, editor | `/maps.json`, `maps_test.go`, custom maps | 1 | `roads` field; custom maps can carry it (the editor stays box-only for now) |
| the car | `internal/sim/carstunt.go` | 2 | above |
| players on foot | `internal/sim/physics.go` | 2 | the hull's planes against the AABB hull (separating axes: the hull's face normals and the box's three; edge-edge axes skipped, conservative): a walkable top face (n_y ≥ 0.7) is ground like a wedge's slope, anything steeper `pushOff` along its normal |
| bullets, wallbang | `wallbang_shared.go` `WallTrace` | 2 | ray vs hull (plane clip): depth paid through the deck |
| sight (bots, HE, flashes) | `hitbox.go mapClear` | 2 | the same ray test |
| grenades | `grenades.go` | 2 | overlap, bounce off the face's plane |
| ground under a point (death drops, nades) | `floorBelow`, `groundTop` | 2 | ray down |
| client rays (chase cam, sparks, sound occlusion) | `physics.js` | 2 | the generated ray |
| the driver's hit box | `toPartFrame`, `CarSeatWorld`, `PoseState.Q` | 2 | the seat turned by `Q`, and the body with it: the pose carries the car's `Q` (`Server.poseOf`, lag-comp history; the client: `cars.js seat`, the chase camera's own body) and turns into its frame, the aim (world yaw/pitch, as ever) taken in it (`PoseAim`); drawn the same way (`gen/boxmodel.js`), so the driver is hit where drawn, upside down included (scenario `stunt-seat`) |
| the driver's eye, the chase aim | `SeatEye`, `carcam.js chaseAim`, `CarNose` | 2 | the seated eye (shots, grenades, item aim, the aim's convergence) is up the car's up, not the world's (upside down it was under the deck); the chase aim converges from the camera as drawn (pulled out of the roads) and takes the camera's own direction for a point less than 4 m ahead of the eye (never backwards: the head drawn with it); the front weapon fires from the nose turned by `Q` (tk_9875cfbf) |
| everything placed on a car | `CarQOf`/`CarQ`, `CarToWorld`, `CarBoxRay`, `CarFwdSpeed`, `CarSpeedOf` (car_shared.go) | 2 | one frame for every car on every map: its `q`, or, without one, built from yaw, pitch and roll (as drawn: rotY rotX rotZ(-roll)); a level car without `q` keeps the yaw-only bits. Users: the hit box (shots, rams, gear, lag-comp `carPose` with pitch/roll/q), getting out (`CarLeave`), the rear drop, the race bots' sights and stuck check, the rocket's launch speed, the speedo and wheel spin, and the client's shield rings, pad lights/sparks and fire light (tk_3102fae6) |
| raster, shadows, light grid | `boxmesh.js` + `hullmesh.js`, `lights.js` | 3 | above |
| tracer | `bvh.js`, `grid.js`, `gpu/raytrace.js` | 3 | hull records |
| radar | `web/ui` radar | 3 | deck footprints by height |
| bots | `ai_race.go` | 4 | above |
| not taught (fine: nobody walks there) | spawn validity, `solidNear`, the bot walk grid, casings | - | race maps have no on-foot bots or spawns on roads |

## 7. Tests per phase

- **P1**: integration (a turn of radius R and angle a ends where the circle says, a
  loop returns to its height, a helix rises by its rise), closure, watertight decks
  (adjacent hulls share top-face vertices exactly), convexity and planarity of every
  hull, ray tests against brute force, Go/JS parity, the golden hash; a scenario with
  the pieces drawn as plain boxes is P3's.
- **P2**: Go tests per stunt with the threshold formulas (loop R 9 held at 24 m/s,
  falls at 17; wall ride held at 21, slides off at 15; the jump lands at its design
  speed and falls short below; crest launches above its speed), air control,
  landings (clean, scrappy, roof = wreck), resets; sim/cases (`car-stunt-loop`,
  `car-stunt-loop-slow`, `car-stunt-wallride`, `car-stunt-jump`, `car-stunt-aircontrol`,
  `car-stunt-reset` for the bind), go + js + e2e; simdiff: nothing else moves.
- **P3**: scenarios on lab_stunt (each piece from the chase cam and from outside, both
  backends and the tracer, `-gpu hw -j 1` locally), `bvh.test.mjs` hull rays,
  `lights.test.mjs`, radar.
- **P4**: the map's golden + scenario + Meta, `TestDriveTheTracks` per car type,
  `TestRaceRespawnSpots`, a bot race to the finish (test-ai).

## 8. Open questions for the lead / operator

1. **Two models** (classic for the existing tracks, stunt for road maps) vs moving
   every track to the stunt model now. Proposed: two, migrate later on purpose.
   Decided later: one, every map on the rigid body (tk_8ad880cc).
2. **Thresholds**: the table's numbers are starting points; is "every tier can do every
   stunt on the line" the rule, or should the tank (heavy) struggle in the wall ride?
3. **Wreck on a roof landing** vs auto-righting always. Proposed: wreck (it's a stunt
   race; the checkpoint is right before the stunt).
4. **Combat on the stunt map**: front/rear items as on the other tracks, or a "clean"
   time-trial-ish variant first. Proposed: as on the other tracks, bots too.

# Built

## P1: the geometry (internal/content road.go, internal/road, prefabs road.go)

- `content.Road` (start `Pos`, `Yaw`, `Pitch`, `Roll`; `Profiles`; `Pieces`; `Closed`),
  `RoadProfile` (deck width and thickness, curbs, walls, materials), `RoadPiece` (`Kind`,
  `Len`, `Yaw`/`Pitch`/`Roll`, `Shift`, `Ease`, `Profile`, `MinSpeed`); `Map.Roads`
  (json `roads`). No omitempty inside a road: the client feeds the JSON to generated code.
- `internal/road` (generated: `web/gen/road.gen.js`): `Start`, `Frames` (the sections),
  `End`, `Compile` (hulls: road, piece, section, part order), `RayHull`, `InHull`,
  `NewGrid` / `Grid.Near` (8 m x/z cells, indices ascending). A hull is the convex hull of
  its part's eight section corners (planes from every triple with no corner outside,
  merged within 1e-6 m; faces counter-clockwise from outside; per vertex its road
  coordinates `T` = along, across, over the deck).
- `sim.World` carries `Hulls` and `Grid` (compiled in `NewWorld`; nothing collides with
  them yet: P2).
- `prefabs.Road*`: `RoadProfile`, `RoadStraight`, `RoadTurn` (eased), `RoadBank`,
  `RoadBanked` (bank in, turn about the vertical, bank out), `RoadRamp` (an S of two arcs
  rising exactly), `RoadLoop` (eased, with a shift), `RoadSpiral` (vertical-axis helix:
  pitch and bank in, the helix's body rates, out), `RoadBarrelRoll` (corkscrew round an
  axis, deck facing it), `RoadWallRide`, `RoadKicker`, `RoadLanding`, `RoadPieces`,
  `RoadWithMinSpeed`.
- Tests (`internal/road/road_test.go`): frames and ease totals, a turn on its circle, a
  loop back at its height and heading with its shift, a helix rising exactly over its
  start, the barrel roll, banked corner and wall ride levelling out, the ramp's rise;
  every hull convex with outward faces, hexahedra and split hulls both present,
  consecutive deck hulls sharing their corners bit for bit; `RayHull` against marching;
  the grid against brute force; `TestRoadParityWithJS` (hulls and frames, Go vs the
  generated JS, equal values).

### Changes to the note from P1/P2

- No `Shift` on a piece: a centre line moved sideways without turning the deck sends a car
  straight off it. A loop that comes out beside its entry is a helix about a level axis
  across the road (`RoadLoop`: body pitch and roll rates, a short wind-in turn either
  side, or none with the lane already at `RoadLoopAngle`).
- A rolling piece's deck is cut into 1.5 m strips across (`roadStrip`): a twisted
  section's top is two triangles tilted along the road by the roll rate times their
  width; full width that was a 39° step the body hit.
- `Hull.K`: the deck's curvature along the road per hull, for `Car.Hold`.
- The stunt model was chosen by the map having roads (`len(World.Hulls) > 0`), no
  rule; since tk_8ad880cc it runs on every map.

## P2a: the car on roads (internal/sim carstunt.go)

- `Car` gains `Q` (orientation), `W` (air turn rates), `Hold`, `Flip`; `CarSpec` gains
  `downforce` (0.03 /m) and `mu` (1) in cars.json. The classic drive was split into
  `carControl` (the input, top speed, turn rate) and the classic car's own turn and
  speed steps, which went with it (tk_8ad880cc); the stunt model drives from
  `carControl` in the surface's plane.
- Probes, `Hold = g·N_y + Downforce·v² + K·v²` (attached while ≥ 0), the velocity turned
  into the road's plane keeping its speed while attached, the normal part taken on a
  landing; grip and the engine's push both capped by `Mu·Hold` (the engine can't push
  a car up a loop's ceiling or a wall it barely holds).
- In the air the nose follows the flight path (an arrow: nose-first onto a landing's
  slope); steering yaws a little; handbrake + throttle pitches, handbrake + steering
  rolls. Holding W through a jump changes nothing.
- Body: three spheres vs hull planes, box/wedge planes (`boxDist`), the other cars'
  discs. `Flip` counts while it lies on its roof or side; the server
  (`carFlipped`, cars.go) wrecks it in a race with a driver (back on the last gate) and
  rights it in place otherwise.
- Wire: `q` (angle precision) on every car of a stunt map; the driver's `cb` carries
  `q`, `w`, `ho`, `fl` exact (cars.js `simCar`).
- Measured thresholds (lab_stunt, all four cars flat out on every lane): the 9 m loop
  (7.2 m top radius) holds at about 11 m/s through its top under throttle; held at
  10 m/s, or lifting off at its entry, the car drops off the ceiling. The 14 m jump: the
  hovercraft lands it at 28.5 m/s, a buggy at 14 m/s falls short. The wall ride at 12 m/s
  slides off. A 16 m radius spiral is a hairpin at 24 m/s (the lab uses 28 m).
- `lab_stunt` (changelevel lab_stunt): lanes for the loop (at its angle: hold W), wall
  ride, barrel roll, jump, spiral and banked corner, one car each.
- Tests: `internal/sim/carstunt_test.go` (flat drive, the loop per type and its slow
  failures, every lane per type with a Stanley driver in the road's frame, slow jump and
  wall ride, air control, roof landing, `TestCarStuntParityWithJS` bit for bit),
  `internal/game/carstunt_test.go` (q on the wire, cb exact, flipped: righted / wrecked
  in a race), sim/cases `car-stunt-loop`, `car-stunt-jump` (go, js, e2e).
- Learned for the bots (P4): steer with the road's frame (heading error + lateral offset,
  plus the road's own turn as feed-forward), not at a point ahead: on a curved surface a
  chord to a point ahead points sideways.

## P6a: the rigid-body car (internal/sim carstunt.go)

P2a's glued model (above) held the car on by `Hold` and turned its speed into the
road's plane: on a wall ride or a steep bank it either stuck or fell off as a wreck, a
bank change snapped its up, and nothing about a stunt was physics. The rigid body
replaced it map by map (a `Map.CarModel` switch while the stunts were rebuilt for it:
lab_stunt, then rc_infinite_loop, rc_merge_train and rc_hotfix_highway); with every map
on it the glued model (`carglue.go`) and the switch are gone: every map with roads runs
the rigid body, every map without the classic car (untouched), until tk_8ad880cc put
those on the rigid body too and deleted the classic car.

- State (sim `Car`, replicated exact in the driver's self-snapshot and predicted from
  the same generated code): position, velocity, orientation `Q` (a quaternion: it can
  be upside down), angular velocity `W` (world frame), the wheels' contacts (`Contact`
  bits) and compression (`Comp`), `Hold` (what holds it to the road: the summed normal
  load per mass, m/s²), `Flip`, plus HP, boost and the upgrades.
- A box-inertia body (`inertia` scale in cars.json) stepped in 8 fixed sub-steps per
  tick (semi-implicit Euler, gyroscopic term). Gravity is 20 m/s² straight down,
  everywhere: no sticking.
- Four raycast wheels along the car's own down, each a spring-damper (`freq` Hz,
  `damping` ratio per car type in cars.json) with a bump stop past `travel`; a face more
  than 60° off the car's up is not a wheel contact (a wall is the body's).
- Tyres per wheel in the contact plane: the grip across and the engine, brakes and
  rolling resistance along, all inside the friction circle `mu · load · h`
  (`mu` is now a friction coefficient; `downforce` a real aero term, racecar only).
  The engine fades out as the *wheel* nears the top speed (not the body: pushing on
  the body speed fed energy into a climb).
- Air control is a game rule in physical form: capped torques. Throttle and brake
  pitch the car (the wheels' spin reaction), steering yaws it weakly, steering with the
  handbrake rolls it; none past `carAirRate` about an axis, none while the spin's
  energy is past that rate about the hardest axis. No nose-follow: a car flies as it
  left the lip.
- Body contacts: the car's own box (its floor `ride` over the wheels' contact, the
  ends past the axles rising at a 27° approach angle so a low car's overhangs clear a
  loop), touching by twelve points (corners, long edges' middles) against hulls, boxes
  and the other cars' discs, with restitution and friction impulses. It lies flat on
  its roof. (Three wide spheres first: the car rolled on them like a ball, sank its
  wheel probes under the floor and the bump stops launched it 5 m up.)
- `Flip` counts only while the car is stopped on its roof or side; at `CarFlipWreck`
  (1.5 s) the server wrecks it. A car still for 3 s with a wheel off the ground (hung on
  a rail) is a wreck too in a race (`carHung`, P6d); out of a race, while its driver tries
  to drive it, it is righted (`carUnstick`: beside a road's deck, back on its centre line;
  tk_a6d6de6b); the world's bounds count the roads'
  hulls (`outOfWorld`, P6d).
- Boost pads (P6b, timed since tk_959e7aa7): a wheel on a pad's deck starts the pad's
  boost (`Car.Pad`, `PadV`): for `CarPadTime` (2.5 s) after the pad the car is pushed along
  the ground's plane at 70 m/s² up to the pad's speed or its top + `CarPadOver` (8 m/s).
- Measured on lab_stunt: coasting conserves ½v² + g·y through the loop; a coasting
  buggy leaves the loop's ceiling at 11 m. Held at a speed by the throttle, the buggy
  clears the loop from 13 m/s (15 pinned; 12 falls: the top needs v²/r ≥ g, 12 m/s at
  its 7.2 m radius, and the 15 m climb costs more than the engine puts back). The
  speeds each type clears each stunt at: P6c. (Before the stunts were rebuilt for it
  none cleared the straight 80° wall plank or the 7 m barrel roll: P6b replaced both.)

## P6b: boost pads and the curved wall ride

- **Boost pads**: `RoadPiece.Boost` (m/s; `prefabs.RoadBoost(l, v)`) makes a piece's deck a
  pad (`Hull.Boost`, the material `boostpad`: lime chevrons racing the road's way, drawn by
  every renderer from the shared materials). A car with a wheel on it starts the pad's
  boost (`sim.Car.Pad`: `CarPadTime` 2.5 s, refreshed while on it and by the next pad):
  pushed along its way over the surface (wheels down; in the air the clock runs on) at
  70 m/s² up to `PadV`, fading over the last 2 m/s under it and over the boost's last
  0.5 s; every type, the hovercraft too. `PadV` is the pad's speed or the car's top +
  `CarPadOver` (8 m/s) if more; a capped pad (`RoadBoostCap`, `RoadPiece.BoostCap`: the
  corkscrews', tuned for 30 m/s) pushes to its own speed only, as long. Measured off a
  20 m pad of 30 m/s, flat out from ~18 m/s: buggy 31.8, racecar 33.3, tank 34.7,
  hovercraft 36.4 m/s (+13.5 to +18), reached on the pad and held for the boost's
  75-92 m; capped: 29.8 for all. Past its top speed a car sheds speed at its `drag`
  (0.2/s: 5–7 m/s² at 30 m/s) once the boost ends. The faster flights off
  rc_infinite_loop's jump re-sized its knoll (19.3 m to 45 m: `ilKnollLen`).
- **Feeling a pad** (tk_94e55c64; web/game/padfx.js, all presentation off the fx bit
  `FX_PAD`, so the same for the driver and everyone watching): the car glows lime for the
  whole push and carries a light (`carpad:<id>`, lighting the road and walls around it);
  the push's first frame flashes a light over the pad (`padhit:<id>`) and throws sparks;
  the zap (`carPadOn`) is the Shift boost's whump layered with a zap, an impact and a
  rising whoosh, and the engine hums under it; long lime flames and side streaks (kept
  short of the chase camera: they once ran 9 m back, through it); for the driver the
  speedo flashes, the FOV kicks and the screen's edges glow lime with speed lines
  (`.padfx`, `padScreen`). `cl_reduce_flash` (Options, Video) drops the screen flash and
  dims the lights. Scenario race-boostpad drives it with real keys on rc_infinite_loop.
- **The curved wall ride** (`prefabs.RoadWallCurve(r, a, bank, in)`): a corner banked from
  flat toward vertical over `in` m, holding, and back, turning about the world's vertical
  (the road stays level). In the transitions the curvature follows sin of the bank: no
  corner where the deck is flat (only the tyres would hold it there: the first try, a
  constant radius, slid every car off its exit). A car stays on by the corner and its
  tyres: on a bank θ, v² ≥ g·r·(tanθ − μ)/(1 + μ·tanθ). The lab's (r 20 m, 180°, 80°,
  up a 7 m ramp: rolled about its centre line, a 12 m deck's low edge would be under the
  floor) needs 15.9 m/s for μ 1.1; measured, held: buggy and racecar 16, tank 17,
  hovercraft 14. Every type clears it from its least speed up to 30 m/s (its way down is
  a 60 m ramp: a 40 m one's crest threw a car going 29 m/s off the road).
- **The hovercraft's side thrusters push off its cushion** (ground effect): they hold
  `thrust × load/g` sideways (a friction coefficient of thrust/g on top of the skirt's),
  exactly their old force on the flat. A flat 22 m/s² held it on the 80° wall at 8 m/s
  (more than g·sin 80°): a trick, not physics. Now it needs speed there like the
  others, and on the spiral (28 m radius) it lifts to 26 m/s: its grip, about 1.25
  times its load, is short of its 28.5 (the classic model, since deleted, was untouched).
- **The hovercraft's cushion is one plenum** (tk_e452fc90): its four corner probes are
  springs as a car's wheels, but where the skirt is off the ground the cushion leaks,
  so each corner on the ground holds the share of the cushion over ground (2 of 4: half
  each). Off lab_stunt's kicker its rear corners, last on the ramp, kicked its tail up
  as its nose went over the lip: it left pitching down at 0.98 rad/s and landed nose
  first (-0.78 rad on a -0.3 ramp, a bounce off its nose); now 0.74 rad/s like the
  wheeled cars and -0.51 (`TestCarsLandOffTheKicker`: every type within 0.25 rad of
  the ramp). All four over ground: the same bits as before.
- **Bank transitions**: the spiral's bank (now 20°) and climb ease in and out over
  25 m: over 10 m, at 25 m/s the deck rolled out from under the tank and threw it.
- **The barrel roll, rebuilt** (`prefabs.RoadCorkscrew(r, al, e)`): the old corkscrew's
  centre line at α to its axis goes round the tube at only v·sin α (the note had cos), so
  inverted it needs v ≥ √(g·R)/sin α: 35 m/s for R 7, α 0.35; and its flat yaw-in (a
  left turn, then up the left wall: no bank fits both) slid cars off at a pad's speed.
  The new one has no turn into it: the tube's axis lies at α to the entry's heading,
  one eased helix piece (its rates ramp in and out; still one exact turn about the same
  axis), leaving on the entry's heading, upright, beside it. Its twist (torsion
  sin α·cos α/r) is what a car's suspension takes across its wheelbase: at r 7, α 0.8
  (0.071 rad/m, 11° over the racecar's 2.8 m, more than its 0.15 m of travel) the
  racecar lifted its diagonal wheel and slid off. The lab's: r 8, α 1.1 (0.054 rad/m),
  needing 14.2 m/s upside down; a pad before it puts every car on it at 30 m/s, and
  every type goes round flat out (pad-less, held at 10 a buggy drops off its top, at
  18 it goes round: `TestStuntCorkscrewSpeed`).

## P6c: the speeds each stunt takes, measured

`TestStuntMinSpeeds` (internal/sim) pins the speeds each car type clears each lab_stunt
stunt at, held (the pads off): [least, most] per stunt and type
(`internal/sim/testdata/stunt_minspeed.json`). It checks the table, not measures it: a
few runs per entry (the least clears, 1 m/s under it does not, the most or flat out
clears; 72 runs, ~4 s), and the physics' predictions against it (the wall's bank, the
corkscrew upside down). `UPDATE=1` measures it again (every speed in 1 m/s steps, ~550
runs, ~3.5 CPU-min) and rewrites it. (The operator: measuring what a track needs is the
map maker's tool more than the game's gate; maps loaded from outside should not gate the
game's CI.)

| stunt  | buggy (top 24) | racecar (25.5) | tank (27) | hovercraft (28.5) |
|--------|----------------|----------------|-----------|-------------------|
| loop   | 15–24          | 15–25.5        | 17–27     | 10–28.5           |
| wall   | 16–24          | 16–25.5        | 17–27     | 14–28.5           |
| roll   | 17–24          | 19–25.5        | 20–27     | 14–28.5           |
| jump   | 23–24          | 25–25.5        | 26–27     | 23–28.5           |
| spiral | 10–24          | 10–25.5        | 10–27     | 9–27              |
| banked | 4–24           | 4–25.5         | 4–27      | 4–28.5            |

What it says for a track: the jump wants its run-in pad (racecar and tank clear it only
within 1 m/s of their top speed); the corkscrew and the loop want the car near its top
speed (a pad a few seconds before them); the hovercraft lifts for the spiral.

## P6d: rc_infinite_loop on the rigid cars

rc_infinite_loop runs the rigid model; its stunts rebuilt for it from
the table above:

- **The loop's pad** (tk_94e55c64): the start straight is 25 m, a 20 m pad capped at
  25 m/s, 15 m (60 m as before: the closure is unchanged). Capped because the stunt car
  holds its speed over the loop's top: entered at 32-35 m/s (an uncapped pad's top + 8)
  it pulls 11-14 g; at 25 the peak is 7.6-9.2 g (TestInfiniteLoopLoopLoad: under 10).
  Lap 1 off the grid every type enters at 24.9-28.2 m/s (buggy 23.7 before), over the
  top at 23.7-25.5. At 26 two bots of four fell off the loop's exit in the race
  (TestBotsRaceEveryTrack). A capped pad gives the full push's effects and duration.
- **The corkscrew** (`RoadCorkscrew(8, 1.1, 0.3)`) replaces the barrel roll on the bridge,
  a 30 m/s pad 20 m before it (it needs ~14 m/s upside down).
- **The wall ride** is the west lobe's south-east corner: `RoadWallCurve(20, π/2, 1.4, 20)`,
  banked to 80° over the void (16-17 m/s on it; no dip).
- **The jump**: a 30 m/s pad 10 m before the kicker; the landing sized from the cars'
  measured flights off it (with the pilot's air control): 9 m on, 0.4 m under the lip,
  level, then a knoll (`prefabs.RoadKnoll`: bending down at a constant 0.024 rad/m to a
  1:2 slope), held 8 m, levelled over 24 m. The slowest flights (tank, racecar) clear its
  edge by 0.6 m and come down 14 m past the lip, the hovercraft 32 m on; each meets the
  hill at most 0.17 rad steeper than it (a straight slope under their arcs: 0.32), 3-4 m/s
  into the deck (TestInfiniteLoopLandings: under 7).
- **No straight over 120 m** (TestInfiniteLoopStraights): the closure's free lengths are
  split round rolls in the vertical: a crest on the bridge past the crossing (5 m), the
  underpass climbing 3 m out past the crossing, the west leg dipping 5 m under the deck
  and over a crest. The lap is ~2.3 km, 90-99 s on the pilot.
- **The pilot's air control** (`pilot.Pilot.Rigid`): in the air on a rigid map, throttle
  and brake pitch the car (as a player's would); the pilot brings its nose to the slope of
  the road 0.4 s ahead, damped by its pitch rate. Held flat out through a flight, the
  throttle pitched the buggy 40° nose up onto the landing (a bounce and a roll).
- **The world's bounds count the roads** (server `outOfWorld`): they were the boxes'
  alone, and the corkscrew's top (y 63) is over every box: the server sent every bot
  riding it home mid-stunt (TestOutOfWorldCountsRoads).
- **A car hung still off its wheels is a wreck** (`carHung`, rigid maps, in a race): 3 s
  still with a wheel off the ground (a tank bumped onto a rail at 26 m/s sat there on two
  wheels; neither the bots' back-off nor a player frees that) puts its driver back on
  the last gate, as a car on its roof does (TestCarHungIsAWreck).
- **Out of a race a stuck car is righted** (tk_a6d6de6b: "drive off the track, it hangs
  on the edge, stuck"): the same 3 s, but only while its driver presses throttle or
  steering (a car parked against a curb stays put), it is put back on its wheels where it
  lies, or, beside a road's deck (within 6 m of its curb or under it), on the road's
  nearest centre-line point facing along it (`carUnstick`, `roadBeside`;
  TestCarHungOutOfARaceIsRighted). Before, only a racer's was dealt with. The rigid model
  itself tips a car whose centre of mass is past an edge: every type driven slowly off
  rc_infinite_loop's rail-less start straight falls (TestCarsFallOffEdges); a sweep over
  rc_infinite_loop's and lab_stunt's roads found cars resting hung only on the railed
  corners' curbs and rails, which this now frees.
- **`carreset`** (Backspace while driving, the car's bind layer; the touch drive layer's
  RESET over R): the driver's own way out, `{t: "carreset"}` to the server (`carReset`):
  as `carUnstick` (out of a race righted, beside a road onto its centre line; in a race a
  wreck: the driver back on the last gate, the time a wreck costs, so no shortcut), at most
  once per `carResetCooldown` (5 s), never while frozen (TestCarReset,
  TestCarResetInARaceIsAWreck; sim/case `car-reset` through the real key).
- **The loop under load** (TestInfiniteLoopLoopLoad, `Car.Hold` in g, on the pilot from
  the grid): over the top every type is held on by 1.4-3.2 g, near v²/r − g at the top's
  7.2 m radius (the centre of mass rides inside it: the tall tank more), and the peak is
  on the way down (faster, the radius still tight), 7-9 g:

  | type | in | over the top | held on by | peak |
  |------|----|--------------|------------|------|
  | buggy | 23.7 m/s | 18.9 m/s | 1.40 g | 6.8 g |
  | racecar | 25.2 m/s | 18.0 m/s | 1.53 g (downforce) | 6.9 g |
  | tank | 26.3 m/s | 19.1 m/s | 2.08 g | 7.5 g |
  | hovercraft | 28.1 m/s | 24.3 m/s | 3.24 g | 8.9 g |
- Scenario `stunt-lap`: a bot races rc_infinite_loop on the rigid model; a shot of each
  stunt as its car gets there (waitState on where the followed car is drawn): upside down
  over the loop's top, turned on the corkscrew, in the air over the gap, down on the
  knoll, on the 80° wall corner. (The spectators' chase camera does not yet turn with a
  car over a loop's top as the driver's does, carcam.js stuntFrame: it ends up in the
  deck; the shots use cameras beside the stunts.)
- The closure solver starts from the pinned solution (from zero it ran to NaN on the new
  layout; TestInfiniteLoopClosure fails on a NaN now).

## P2b: roads are solid to everything else

- On foot (internal/sim hulls.go, after each sub-step's box moves): the body's box is
  pushed out of the hulls it overlaps along the axis it is least into (the hull's planes
  and x, y, z). A walkable face (n_y ≥ 0.7) lifts it straight onto it (ground, as a
  wedge's slope); a rise up to a step is taken from the ground; anything steeper pushes
  it off along the normal (a loop's climb stops you where it passes 45°). Walking down a
  road it is kept on it (the ramp snap). A road's side is 0.6 m (+ curb): jump onto it.
  A world without roads never looks (maps without roads: same bits; simdiff).
- Lines: `World.RayRoads` (a 2D DDA over the hull grid, `road.Grid.Ray`, so a long ray
  tests only the cells it crosses). Shots stop at a road (`WallRoad` cuts the wallbang
  trace there: never shot through; the client's predicted shot the same), car items'
  beams too, bots' sight and grenades' lines (`Server.clearLine`); the client's
  `raycast` (impacts, sparks) hits them with the face's normal.
- Case `foot-stunt-road` (go, js, e2e): into a road's side, jump on, along it, up a ramp.
- Not yet: grenades bouncing off roads (they fly through the hulls; P4, with the items
  kept off the stunt runs).

## P3a: roads drawn (raster, WebGL 2 and WebGPU)

- `web/engine/roadmesh.js`: the client compiles the map's roads (`roadHulls`: road.gen.js,
  the hulls the physics uses, once per map) and `roadMesh` turns every hull face into a
  triangle fan in boxMesh's vertex layout, joined into the map mesh before a cut's lid
  (both renderers' `setMap`). So the map programs, materials, sun shadows and the
  chunked shadow/lamp draws take roads with no change.
- Face uv in the road's frame (along, across, up: hull.t), from the least over the whole
  road part, sized by the part: material edges sit on the road's edges, not every hull's.
- Normals smoothed at corners shared by faces of one road part within 30° (a loop shades
  round; deck edges and curbs stay sharp).
- lab_stunt: 8.5k hulls, 102k triangles, ~250 ms to build in the page.
- Scenarios `stunt-roads` (WebGL: overview and every lane) and `stunt-roads-webgpu`.
- Not yet: the ray tracer (its BVH holds boxes and wedges: roads need a hull primitive,
  P3b), the radar's road outlines (P3c), the light grid's occlusion of lamps by roads.

## P3b: roads in the ray tracer (r_renderer pathtrace)

- Triangles, not the hull records §4 planned: the tracer takes the very faces the raster
  draws (`roadMesh`, so the same uv and smoothed normals), as a second record kind in the
  static structure (`raytrace.js` `staticTris` + `buildStatic`; bvh.js `packTri`: 8 vec4 a
  record, boxes padded to the same stride, a triangle marked by row 1 .w < 0;
  docs/raytrace.md "Geometry"). Every build (SAH, median, LBVH, both grids) takes them by
  their bounds; the box path is unchanged.
- WGSL: `triHit` (Möller-Trumbore, both sides, a 1e-5 barycentric slack against cracks) in
  `statT`, so primary rays, hard shadow rays and every variant on them (rays, contact,
  denoise, the heatmap) see roads; `shadeTri` interpolates the normal and uv and gets the uv's
  ray differentials from the barycentrics' gradients; the cone (soft) shadow takes triangles
  in its list (bounds, `sdTriangle`, corners for the polar spans; docs/raytrace.md "cone").
  All of it only in the pipelines of a map with roads (`+tris`): the others compile the
  boxes-only WGSL as before (SwiftShader lost the device on lamp-heavy maps otherwise).
- JS twins: `rayTri`, `primHit`, `unpackStatic` (bvh.js; grid.js's walk too) and
  `sdTriangle` (rtshadow.js); tests: rayTri's sides, edges and slack, the records' layout, a
  BVH over boxes and triangles vs testing every record, lab_stunt's traced roads vs
  internal/sim's `World.RayRoads` (t and face normal), the triangle distance vs a dense
  sampling.
- lab_stunt: 102,420 road triangles + 1 box; the SAH build in the page ~0.5 s once
  (`roadMesh` ~0.25 s of it, kept per map for an `r_pt_accel` rebuild), 15 MB of records and
  nodes; primary rays in node's twin ~8 node + 0.7 primitive tests (accel.bench.mjs).
- Scenario `stunt-roads-pathtrace`: stunt-roads-webgpu's views traced, hard and cone shadows.
- Not traced: the see-through solids' CPU shadow rays (`rtoverlay.js` `shadowScene`) skip roads.

  P3b), the light grid's occlusion of lamps by roads.

## P3c: roads on the radar

- `radarRoads` (web/game/radar.js): every hull's outline from above (the convex hull of
  its corners in x, z), shaded by its top like a box, curbs and walls darker, painted low
  to high over the floor plan (a loop's top over its entry, a road over the one under
  it); the roads grow the radar's footprint. Shots `radar`, `radar-full` in stunt-roads.

## P4: rc_infinite_loop and the pilot

- `rc_infinite_loop` (internal/content/maps rc_infinite_loop.go, in the rotation): one
  closed lap of stunt roads 30 m over the data sea, clockwise: the start straight north
  into the loop and the barrel roll; a banked corner; east over the kicker and a 14 m gap
  onto the landing; a corner; south up onto the wall ride; a corner; west round a full
  turn of the spiral, climbing, and down the long ramp; the last corner onto the start
  straight. Two roads (the lap to the kicker's lip, the landing round to the start); the
  lap's closure is solved in the map code (the last corner's angle, the west leg's and
  the last straight's lengths, the last ramp's drop). ~1.9 km, a lap 71-80 s on the
  pilot. Rails (1.2 m: over a wheel probe's reach) on the corners and the spiral. Nine
  gates (one after each stunt and each corner: a wreck costs at most one
  stretch), an 8-slot grid, a paddock platform for the spawns, the void a pit.
- `internal/pilot`: the line is the roads' own centre line in the map's road order
  (`FromRoads`: frames, their flat curvature, the stunt pieces and their 80 m run-ins);
  `Place` searches a window round the last place (never the road above or below);
  `Input` steers with a Stanley controller in the road's frame (the heading's error and
  the way back to the centre, plus the road's turn as feed-forward), brakes for the flat
  corners ahead as the bots do on other tracks, and is flat out on a stunt and its
  run-in whatever the skill (speed is what holds a car in a loop or over a gap).
- Bots (`aiRoad`, ai_race.go) drive road maps with it; the on-foot edge guard no longer
  touches a driver's keys (it zeroed them over road hulls it couldn't see).
- `TestDriveTheTracks` drives road maps with the pilot: every tier laps rc_infinite_loop.
  `TestBotsDriveEveryCar` / `TestBotsRaceEveryTrack` include it.
- Races end 30 s after the winner, or 2/3 of the winner's average lap where that is
  longer (`raceFinishWait`; docs/racing.md).
- Fixed on the way: a wheel probe that found a face along the car's up (a kicker's end,
  from a wheel just past the lip) counted as ground and sent the car down into the gap.
- The spectators' overview camera frames roads too. Scenario `map-rc_infinite_loop`.
- Not yet: pickups and hazards on the track (to keep off the stunts' run-ins), a look
  of its own (it borrows the floating-road tracks' tarmac, curbs and data sea), P5 tuning.

## P5: the figure of eight (rc_infinite_loop's layout)

- The lap is a figure of eight on the diagonals (P4's was an axis-aligned rectangle): the
  north-east diagonal climbs 14 m (`InfiniteLoopHigh`) onto a bridge, crosses over the
  north-west diagonal's underpass and carries on, high, into the barrel roll; the east lobe
  turns right round to the south-west diagonal, the kicker and the gap, and descends back
  to the deck; under the bridge; the west lobe turns left: the wall ride in a 5 m dip
  (`ilDip`; the pit is 8 m under the deck), the spiral climbing 12 m and the descent off
  it, onto the start straight and the loop. ~2.2 km, a lap 88-94 s on the pilot.
- The closure is solved by Newton's method on five unknowns (`ilClose`, a
  finite-difference Jacobian): the last corner's angle, the west lobe's two legs, the
  last descent and the bridge's length past the crossing, against the end's heading,
  place and height and the crossing (the bridge's point `ilCross` m along its level deck
  on the underpass's centre line, seen from above). The underpass runs `ilPast` m past
  that point; the descent after the landing is measured from where the landing ends.
- Ten gates: after each stunt and each corner run that ends a leg; the wall's gate sits
  on the dip's flat (its spawn must hold a standing car: TestRaceRespawnSpots).
- Its own look: the deck `loopdeck` (graphite panels, cyan edge lines, amber chevrons down
  the middle pointing the way on, a light running forwards through them: upside down in
  the loop the deck still says which way is on), the curbs `loopcurb` (teal and graphite
  blocks, glowing tops), the rails `looprail` (gunmetal, an amber strip with arrows
  running forwards); a sky of its own, `loop` (content.SkyLoop: the blue hour, teal to
  deep blue, the first stars, a vast figure of eight high in the north with a light
  running round it: a lemniscate drawn from its implicit function), and a thin teal haze
  (Map.Fog 0.0016) so the lap reads across the sea. Road materials tell a deck's top
  from its sides by the face's size across (`s.sz.y`: the road's width vs its
  thickness), not by `s.top`: in the loop the deck faces down.
- Power-ups as on the other tracks (seven: the climb, the south-east leg, after the
  jump's descent, the underpass, the wall ride's leg before and after the dip, the
  north-east straight), none on a stunt, its run-in or within 40 m after it
  (TestInfiniteLoopPickups, on the pilot's line). No pit lane: the road has no room
  for one beside it (a zone across it would repair every car every lap); the Hotfix
  Patch is the lap's repair.
- The closure's solution is pinned (`ilSolution`): solving it is some 70 builds of the
  lap (0.4 s) and maps are built on demand (the map list, the vote); TestInfiniteLoopClosure
  solves it again and fails, printing the new numbers, when the layout changes.
- Seen from above: the deck glows faintly of itself (`loopdeck`) and the curbs' tops are
  lit; an overview of a map past the renderer's 400 m (the spectators' overview, the
  Maps screen's preview) looks through less of the haze (`OVERVIEW_HAZE`, frame.haze in
  both renderers). Previews draw stunt roads too (they skipped them before: a stunt
  track's card showed only its sea); maps-previews asserts it (thumbs.roadMaps).
- The chase camera in a stunt car (web/game/carcam.js `stuntFrame`): the view's frame
  (engine/math.js fpsView's, as a gravity zone's) is the world's up turned onto the
  car's, followed smoothly (`STUNT_CAM_RATE`), about the horizontal axis across the two
  ups, and over an inversion about the last one (the loop's turn goes on over its top,
  the barrel roll's over its own), so the road stays under the screen's bottom; the car's
  heading for the view's follow is taken in that frame (`frameHeading`: the world heading
  flips over a loop's top), and the command's aim converges along the frame's centre ray
  (convergeAim). Level (and every other car): the plain chase camera. Scenario
  stunt-chasecam (the run-in, up the side, over the top, down, out), carcam.test.mjs.
- Since tk_4b641950 (`cl_carcam_tilt road`, the default; `car` is the above): the
  reference up is the ROAD's, never the body's: the centre line's up at the car's nearest
  point on its road (`roadUpAt` over `roadFramesOf`: road.gen.js Frames, the shared
  compile; off every road, level). Horizon-locked (`tiltTarget`): within 25° of the
  world's up the view stays level (flat, gently banked and sloped roads: no roll and no
  pitch, the default down-look), past 40° the road's up in full, smoothstep between.
  Followed critically damped (`damp`, `TILT_TAU` 0.25 s, exact at any frame rate; no
  overshoot) with the road's own turn fed forward (a loop's steady turn would lag 2τω
  behind: 1.5 rad), so only steps (the lock letting go, the air, another road) are
  smoothed. In the air the last road up holds and eases to the world's over `TILT_AIR`
  (0.5 s). The car pitches and rolls inside a steady view. Same for the spectators'
  chase camera (observer.js `tilt`). Measured on a lap of rc_infinite_loop by the pilot
  (internal/content/maps `TestInfiniteLoopLapTrace` records it; carcam.test.mjs replays
  it): the view's turn rate on settled flat road, 20.2 deg/s RMS with the body's up,
  0.27 with the road's; its single worst step outside the stunts (a second either side
  of the road's up past 40°), 4.96 deg a frame at 60 fps with the body's up (bumps,
  landings), 0.39 with the road's (the test's bound: under 2). Inside a loop's or
  corkscrew's entry the view turns with the road (the road's own turn, 3+ rad/s), and
  what it adds on top is capped (`TILT_EXCESS`, 105 deg/s: 1.75 deg a frame; the test's
  bound 2; it was 5.4): the lock taking hold, the damping catching up and the held axis
  over an inversion spread over frames. The turn's axis over an inversion is the last one
  blended into the exact one as the up leaves the vertical (`AXIS_HOLD`..`AXIS_EXACT`),
  not snapped (the corkscrew's way out of upside down: a 7 deg step).
  The eye is pulled in front of whatever hides the car from it (carcam.js `unoccluded`,
  a ray from a metre up in the car; eased back out at 6 m/s: no snap): looking up swung
  it under the loop's deck (a pilot lap looking up 0.2-0.4 rad: hidden in 165-640 of
  2000 samples before, 0 after; carcam.test.mjs). Spectators' chase camera alike. On a
  new car or one put elsewhere (boarding, a respawn at the last gate, a reset, put home:
  more than 8 m in a frame) the camera starts over, lined up with the car's heading at
  the default down-look (scenario stunt-cam-reset).
- First person in a stunt car (`cl_carcam 0`, tk_4b641950): the view's frame is the car's
  own orientation (carcam.js `carFrame`, smoothed at 25/s against suspension jiggle only):
  our yaw/pitch are a look off the car's forward, the eye over the seat along the car's
  up, so it pitches and rolls with the car and is upside down over a loop's top, inside
  the tube; the command's aim is that look's world yaw/pitch. Switching camera modes
  restarts the view like a car jump (me.yaw changes frame). Scenario stunt-firstperson.
- Race length: the map pins `mp_race_laps 2` (a map Rule, docs/physics.md "Rules"): a lap
  is ~90 s, so two laps run about as long as four of a short track's; its Meta says so.
- The jump's landing (rc_infinite_loop, TestInfiniteLoopLandings): a 0.2 kicker over a
  14 m gap onto a landing 0.3 m under the lip that slopes down 0.32 rad for 6 m before
  it levels out over 24 m. Every type comes down on the slope nearly along it (0-10 m/s
  into the deck; the first cut, a 0.3 kicker onto a short landing, put them all down on
  the flat at 9-14 m/s, a slam).

## The client's prediction cost in a pack, measured (tk_89cc540e)

`perf-stunt-pack` (realtime; run it with `-gpu hw`, and `-cpu-throttle 4` for a slow
phone): rc_infinite_loop's race, alice and three bots off the grid together, alice flat out
into the pile-up at the start (a wrecked tank, a stuck hovercraft: car-on-car contacts all
along), profiled at no lag, 50 ms and 150 ms (`net_fakelag`), then at 150 ms with every
snapshot replayed (`profile` `replayAll`: predict.js's skip off, the cost of a correction
on each). CPU ms per frame on the Vega iGPU page (WebGPU), mean / p95:

| | predict (our commands, the car's 8 sub-steps) | reconcile (snapshots) | replays in the window |
|---|---:|---:|---:|
| lag 0 | 1.07 / 1.6 | 0.15 / 0.3 | 0 |
| lag 50 ms | 0.18 / 0.4 | 0.09 / 0.2 | 0 |
| lag 150 ms | 0.88 / 1.2 | 0.13 / 0.3 | 0 |
| lag 150 ms, every snapshot replayed | 0.88 / 1.3 | **5.79 / 9.9** (max 18.3) | 3199 |
| 4x throttled, lag 150 ms | 3.40 / 5.1 | 1.00 / 2.0 | 7 |
| 4x throttled, every snapshot replayed | 2.19 / 4.5 | **12.95 / 42.9** | 4243 |

Read: in play, prediction agrees exactly with the server even in the pack (no replays
unthrottled; a few a second at 4x throttle), and its cost is the car's own step, ~1 ms. A
correction is the cost: replaying ~12 pending commands (150 ms) through the 8 sub-steps is
~2.8 ms per corrected snapshot on the Vega, ~13 ms on a 4x slower CPU: over a 2 ms budget,
a hitch when one comes. The levers are in internal/sim (fewer sub-steps in a replay, the
hull candidates reused per command), not taken here.
