# Working on counterslop

Browser parody shooter: one Go binary (`main.go`, `internal/game`) serves the embedded
client in `web/` (Preact + htm via import map, no JS build step) and the `/ws` game socket.
(`AGENTS.md` is a symlink to this file: one set of instructions for every agent.)

## Architecture at a glance

```
 browser (web/, plain ES modules)                 server (one Go binary)
 ┌─────────────────────────────────────┐          ┌──────────────────────────────────┐
 │ ui/ (Preact HUD, menus, console)     │          │ internal/app   HTTP: page, /ws,  │
 │ game/main.js  glue, input -> cmds    │  /ws     │                /maps.json, /dev  │
 │  ├ localsim.js  predict own cmd ─────┼─ cmds ──>│ internal/game  100 Hz ticks:     │
 │  ├ predict.js   reconcile, replay    │<─ snap ──┤   runCmd (move, weapons, hits),  │
 │  ├ arsenal.js   weapons (presenter)  │          │   rounds, economy, bots, nades   │
 │  └ *.gen.js  ◄── generated from Go ──┼── cmd/gojs ── internal/sim, game/*_shared.go│
 │ engine/ (WebGL renderer, audio, net) │          │ internal/content  maps, prefabs  │
 │ gen/ + assets/ (procedural assets)   │          └──────────────────────────────────┘
 └─────────────────────────────────────┘
```

- **The server is the authority** for every piece of gameplay state. The client predicts
  its own player by running the **same code** (generated from the Go, see below) on its own
  commands and reconciles with every snapshot.
- **The simulation and the model are written once, in Go**: movement (`internal/sim`), the
  command input, weapon rules, recoil, spread, shot angles, the player model's pose (walk
  cycle and idle sway included) and hit test, the seeded PRNG and deterministic math. The client runs JS translated from it.
- **Everything visual and audible is the client's own** (hand-written JS): renderer,
  shaders, materials, sounds, voice, HUD, menus, effects. All procedurally generated.
- **Maps are Go** (`internal/content/maps`, built from prefabs + mapgen), sent to the client
  as data (`/maps.json`); the client draws them, the server collides with them.

## Finding your way

- Start at the entry points: `main.go` (CLI, `Params`) -> `internal/app` (HTTP) ->
  `internal/game/server.go` (connections, ticks) -> `simtick.go` (`runCmd`: one command:
  move, switch, reload, fire, hits). On the client: `web/index.html` -> `web/game/main.js`.
- Gameplay rules: `internal/game/*_shared.go` and `internal/sim` (generated to the client),
  the rest of `internal/game` (rounds, economy, buy, bots `ai*.go`, grenades, GPU Drop) is
  server only and reaches the client as snapshot state.
- Design notes: `docs/` (`shared-logic.md`: the Go -> JS generator and why; `gpu-drop.md`:
  the GPU Drop mode; `starslop.md`: Star Slop, the tickets (conquest) mode and its phases; `replication.md`: the `net` struct tags on wire state; `physics.md`: map
  Rules (a map pins server cvars), the movement models, wedges/slopes, launch/jump/accelerator pads (de_serverless), movers and frames of reference (riders of a mover replicated, drawn and rewound in its frame), movers push and crush (swept, any direction, never through a wall; lab_crusher), movers' shadows in raster (never baked; live in the on-screen lamps they reach); `replays.md`: round recordings; `racing.md`: the race mode, its cars (internal/sim car.go) and driving; `stunt-racing.md`: stunt roads (internal/road: pieces compiled to convex hulls), the stunt car model and the stunt map; `custom-maps.md`: maps from files (`--maps-dir`, hot reload, `counterslop map export|check`); `map-editor.md`: the live edit session (`map_edit`, edit ops as map deltas, noclip, playtest, `map_save`); `mcp.md`: the server MCP, admin + debugger tools for agents; `navgen.md`: bot nav graphs built from a map's geometry; `profiling.md`: the frame profiler (`cl_showprof`, `prof_dump`) and the server's `sv_prof`; `touch.md`: phones and tablets: the touch controls (`cl_touch`), gyro aiming, phone menus and defaults, touch scenarios; `webgpu.md`: the WebGPU renderer, the default (`r_renderer`; WebGL 2 the legacy fallback), its GLSL -> WGSL translator and parity; `raytrace.md`: the experimental ray tracer on it (`r_renderer pathtrace`): BVHs, shadow rays, fwidth from ray differentials). Testing: `TESTING.md`.
  Player-facing: `README.md`.
- Every field of a type in a state message (snapshot, welcome, inv) needs a `net:"..."` tag
  (`hot`/`cold`/`-`, scope `self`/`team`, precision `exact`/`mm`/`angle`/`gait`; `docs/replication.md`);
  `netschema_test.go` fails on an untagged field or an unregistered nested type.
- Data the client and server share as files: `web/assets/weapons/weapons.json`,
  `web/assets/economy.json`, `web/assets/models/player.json`, `web/assets/cars.json` (both sides load them).
- `rg '//gojs:shared'` lists the Go files that become client code; `rg -l 'gojs:extern'`
  the hand-written halves.

## Standing rule: sim and model code is written in Go, never hand-written in JS

The client's simulation and model code is **generated** from Go by `cmd/gojs` (a
translator for a deterministic subset of Go; `docs/shared-logic.md`). Generated files end
in `.gen.js` and start with `// Code generated by cmd/gojs ... DO NOT EDIT.`

| Go source (the one copy)                          | generated JS              | JS adapter (API, presentation) |
|---------------------------------------------------|---------------------------|--------------------------------|
| `internal/sim` (movement, collision)              | `web/engine/sim.gen.js`   | `web/engine/physics.js`        |
| `internal/detmath` (sin/cos/exp/hypot, same bits) | `web/gen/detmath.gen.js`  |                                |
| `internal/content/rng` (mulberry32)               | `web/gen/rng.gen.js`      | `web/gen/rng.js`               |
| `internal/road` (stunt roads -> convex hulls)     | `web/gen/road.gen.js`     | (sim.gen.js; P3: the road mesh) |
| `internal/game/*_shared.go`: command input, weapon rules, recoil, spread, shot angles, move speed, player model pose + gait (walk cycle, sway) + ray test | `web/game/shared.gen.js` | `web/engine/cmd.js`, `web/game/arsenal.js`, `web/gen/boxmodel.js`, `web/gen/gait.js`, `web/game/tags.js` |

- **Never write or edit simulation/model logic in JS.** Change the Go, then
  `go generate ./internal/gojs` and commit the `.gen.js` with it. CI fails a commit whose
  generated JS is stale (step "generated JS up to date": `go run ./cmd/gojs -all -check`).
- New shared logic: put it in a `//gojs:shared` file (the directive above `package`) of
  `internal/game`, or a package listed in `internal/gojs/targets.go` `Targets`. Call the
  generated function from a thin JS adapter; keep the adapters' public APIs stable so
  callers and tests don't change.
- The subset (gojs package doc): no goroutines, defer, interfaces, embedding, generics,
  named results. Value params and range values are read-only (copy to a local first).
  The translator says what is wrong and where.
- **Determinism**: products next to a `+`/`-` need a `float64(...)` rounding barrier (Go
  fuses `a*b+c` into an FMA on arm64; JS never does); the translator rejects unwrapped
  ones and `TestNoFusedMultiplyAdd` checks the arm64 assembly. Use `detmath` instead of
  `math.Sin/Cos/Exp/Hypot`; sum map entries in sorted key order (Go map order is random).
- Opting out, for a hand-optimised or browser-only piece: `//gojs:skip` on a declaration
  (not translated; shared code may not call it), `//gojs:extern ./file.js` on a function
  (imported from a hand-written module, e.g. `web/game/hitbox.extern.js`). Each needs a
  reason in a comment and a test pinning the JS to the Go.
- Still hand-written on the client, on purpose: `localsim.js` (orchestrates one predicted
  command over the generated pieces), `predict.js` (reconciliation), and everything
  presentational.

## Standing rule: every asset is generated by us

Every texture, model, sound and other asset is our own and generated procedurally or
algorithmically, either at runtime (GLSL shaders, WebAudio synthesis, code-built geometry)
or at build time by a generator script checked into this repo.

- No downloaded or third-party art, audio, fonts-as-assets, or models.
- No binary assets (png/jpg/wav/ogg/mp3/glb/…) committed by hand. If a generator emits
  one, commit the generator; prefer generating at runtime.
- No `texImage2D` from image files; procedural textures rendered by our own code are fine.
- Vendored *code* (e.g. `web/third_party/preact`; not `vendor/`: `go install` drops every directory named vendor from the module) is allowed, with its license next to it.

## Standing rule: the server owns all gameplay state; the network may lose anything

- Every piece of gameplay state (body, HP/dead, team, weapons: inventory, current slot,
  ammo, reload/bolt/fire timers; later money, round state) is decided by the server and
  carried in **every** self-snapshot (`me` in `snap`). The client predicts it by running
  the same rules (the code generated from internal/sim and internal/game/*_shared.go) on its own
  commands, compares at the acked command and, on any difference, adopts the server's
  state and replays the unacknowledged commands (web/game/predict.js, reconcileWeapons
  in main.js). Correctness never depends on an event message arriving.
- Design every message as if the transport were unreliable datagrams (lost, duplicated,
  reordered), even on websockets: each command packet repeats the last unacked commands
  (the server dedupes by seq); snapshots carry the server tick, are full self-state, and
  an older one than the newest seen is dropped. Events (kill feed, sounds, effects) are
  optional. Anything that must arrive goes through state, or a small reliable channel
  (seq + ack + resend) on top.
- Changing gameplay rules means changing the Go (the client's copy is generated) and the
  shared tests (golden vectors, sim/cases). Sim `resync-faults` (net_fakeloss/dup/reorder + exactly lost
  commands) must converge.

## Shipping

- Small working commits straight to `main`. Where a deployment runs counterslop, its test
  environment follows main's newest green commit and prod is deployed by hand by its operator;
  agents never deploy prod. Hosting details (URLs, ports, deploy commands) are not part of this
  repo: they come with the operator's agent setup, not CLAUDE.md.
- CI (`.github/workflows/ci.yml`, workflow `ci`) is the deploy gate: 4 jobs: `go` (vet, govulncheck, every
  package's tests but internal/game's: JS unit tests, parity, the generated-JS check, coverage floors), `game`
  (internal/game without the bot tests: every sim/case through server and predictor, no browser; floor
  `internal/game:gate`), `browser` (`make sim-sanity`: a handful of headless-Chrome scenarios, and the behaviour
  diff) and `ci` (every job passed). Keep it at 3-5 jobs and under 3 min wall: correctness in Go and JS, a browser
  only for sanity. Deploy only commits whose `ci` check run is green. If main goes red, fixing it comes first.
  The nightly (`nightly.yml`) calls the same workflow with `scope: full`: every scenario with screenshots +
  golden diff, the throttled sets, the lockstep cases e2e on both codecs with the action registry check, and the
  bot tests against internal/game's full floor. A red nightly is main red too: fix it first.
- Releases are automatic: every green `ci` run on a push to main triggers `.github/workflows/release.yml`
  (`workflow_run`), which tags that commit with the next patch version (latest `v*` + 1), builds
  linux/darwin amd64/arm64 binaries, makes a GitHub release and updates the Homebrew formula in
  GiGurra/homebrew-tap. It does not re-run the tests. For a minor/major bump, push a higher `v*` tag
  on a green commit by hand; the next release counts on from it. `v*` tags never deploy. Keep the
  workflow name `ci` (release.yml listens for it).
- A newer push cancels the running gate on main too: only the newest commit of a burst gets a
  verdict. A commit whose CI run was cancelled won't deploy or release; if it really must go out,
  re-run its CI in GitHub first.
- Build: `go build -ldflags "-X main.version=$(git rev-parse --short HEAD)" -o counterslop .`
- Dev: `go run . --addr 127.0.0.1:8080 --dev web` serves `web/` from disk for live edits.
  The CLI is a boa struct (`Params` in main.go): long flags take two dashes, there are no
  one-letter flags, and `--help` lists each flag's env var (`COUNTERSLOP_ADDR`, ...).
- Check `go vet ./...` and load the page in a browser before pushing.

## Standing rule: one game, different maps

- Physics, vehicles, weapons and rendering are shared engine code: no branch on a map's name,
  a map kind or "a map with roads" in them. A car, a player or a weapon behaves the same on
  every map; a map only supplies data (geometry, pads, spawns, which car types it allows).
- A map may change physics only through named environment parameters it declares on purpose
  (gravity, air density/drag, surface traction for weather), applied to everything by the same model.
- Vehicle code works in the vehicle's own frame (its quaternion: right/up/forward), never the
  world's up plus a yaw: eyes, seats, weapons, hit boxes, drops and effects included.

## Standing rule: new systems are opt-in until tested

- A new system or a replacement engine (a renderer, a sound engine, a netcode/prediction path, an
  input scheme, a physics model) ships behind a setting that defaults to the old behaviour. It
  becomes the default only after the operator has tried it on real devices (phones included) and
  said so; the old path stays until then.
- Tests and scenarios cover both paths while both exist. "Fixes" to a symptom (crackle, a frame
  drop) are not a reason to swap a system by default: find the cause first.

## Where things go

Keep **algorithms** (reusable, pure, seeded, no game state) apart from **definitions**
(what this game looks and sounds like), so new maps and features reuse instead of rewrite.

```
web/
  engine/     game-agnostic runtime: gl.js renderer (takes palette/materials/sky, draws
              map + generic solids; shaders.js its GLSL programs; gpu/ the WebGPU
              renderer (the default; gl.js is the legacy fallback) + GLSL->WGSL translator, gpu/raytrace.js + bvh.js the ray tracer on it,
              renderer.js picks one: docs/webgpu.md, docs/raytrace.md), math, loop (frame pacing), input, net, physics.js
              (adapter over sim.gen.js), cmd.js (command bits, over shared.gen.js),
              movers.js (the map's moving solids to draw, over the generated sim)
  ui/         hud (Preact), console, settings (one store: options menu = console cvars)
  game/       main.js glue: gameplay, networking, wiring assets into the engine;
              shared.gen.js (generated game rules), arsenal.js (weapons: generated
              rules + sounds/HUD/viewmodel), localsim.js + predict.js (prediction)
  gen/        ALGORITHMS
    glsl/     noise (hash, noise, fbm), patterns (tiles, bricks, edgeDist, stripes,
              gridLine), lighting (light, fog), shadow (sun shadow-map PCF);
              index.js assembles chunks + palette consts
    synth/    WebAudio primitives: env, osc, noise, filter, vibrato, dest (pan/gain);
              fx.js: seeded reverb impulse response, sample playback with reverb send
    voice/    SlopVox formant speech synth (pure, seeded, runs in Node): ARPAbet phoneme
              table, Klatt-style renderer, sample FX (stutter, drive, bitcrush, mix)
    rng.js    seeded mulberry32 (adapter over rng.gen.js, from internal/content/rng)
    boxmodel.js  box-built model pose for drawing; parts, gait frames + ray test from shared.gen.js
    gait.js   the walk cycle (gait_shared.go): replicated per player ("g" in full snapshots),
              part of the hit pose; drawn, outlined (cl_showhitboxes) and traced alike
    detmath.gen.js  deterministic math (from internal/detmath)
    color.js  colour helpers
  assets/     DEFINITIONS built on gen/
    palette.js        the one shared palette; GLSL sees it as PAL_<NAME> constants
    materials/        one file per material: GLSL `vec3 mat_<name>(Surf s)`; list it in index.js
    sounds/           recipes on gen/synth; add to CATALOG in index.js
    voice/            announcer voices + lines as phoneme strings (lines.js), playback queue
    models/           box-built models returning render parts (player, toy gun)
    sky.js            sky shader + sun direction
  dev/assets.html     gallery at /dev/assets: every material, model and sound
internal/
  app/                HTTP wiring: the page, /ws, /maps.json, dev routes
  game/               websocket game server; *_shared.go are also the client's rules
  sim/                movement and collision (the client runs it as sim.gen.js)
  detmath/            deterministic sin/cos/exp/hypot for shared code
  gojs/               the Go -> JS translator (cmd/gojs; Targets in targets.go)
  content/            Box/Map types + material names (must match web/assets/materials)
    prefabs/          reusable props (Crate, CratePyramid, Wall, Pillar, Building, Stairs...)
    mapgen/           layout helpers (Builder, Enclosure, ...)
    maps/             map definitions from prefabs + mapgen; a golden file pins each map
    rng/              seeded PRNG; the client runs it as web/gen/rng.gen.js
cmd/
  gojs/               regenerate the client code: go generate ./internal/gojs (-check in CI)
  sim/                headless-Chrome scenarios and lockstep sim/cases
  simdiff/            what a change did to every sim/case trace
  balance/            time-to-kill tables
sim/                  cases/ (lockstep cases), scenarios/ (snapshots), registry-exempt.json
docs/                 design notes (shared-logic.md, gpu-drop.md, physics.md, replays.md)
```

- New material: `web/assets/materials/<name>.js` + register in `index.js` + add the name in
  `internal/content/content.go`. Use palette colours and gen/glsl patterns; add a new pattern
  to gen/glsl/patterns.js if it is reusable. Draw lines, stripes, trims and glyph strokes with
  `aaStep`/`aaBand`/`aaLine`/`aaPulse` (patterns.js), never a bare `step()` on a surface
  coordinate: MSAA smooths only triangle edges, so a hard edge drawn inside a face stays jagged. A material that
  filters over its own `fwidth` passes it through `aaFw()` (the Options' pattern sharpness, `r_pattern_sharpness`).
- New weapon or a stat change: data in `web/assets/weapons/weapons.json` (CS2 archetype values:
  damage, `armorPen`, `falloff` per 12.7 m, RPM via `interval`, mag/reserve, reload, price, and the
  `recoil` spray pattern: keyframes [shot, up, right] + `recoveryTime` / `recoveryTimeCrouch`, CS2 seconds to 10%, internal/game/recoil_shared.go), plus
  its target bands in `internal/game/testdata/balance_bands.json` (`TestBalanceBands` fails
  without them). `make balance` prints the time-to-kill tables (also in the CI summary).
- New sound: a recipe in `web/assets/sounds/`, listed in `CATALOG` (the gallery plays the recipe) and, a one-shot,
  wrapped in `W` in its index.js (`oneShot`: the game plays it from a buffer rendered when audio starts, never
  synthesised at play time; key the arguments that shape it, `warm` every key; gen/synth/oneshot.js). Loops are handles.
- New announcer line: add it to `LINES` in `web/assets/voice/lines.js` (hand-written ARPAbet,
  tune it in the gallery's SlopVox panel); it shows up in the gallery and `say_announcer`.
  Kill triggers live in `web/game/announcer.js` (`onKill({headshot})`, `onDeath`, `onRoundStart`).
- Text on a map: `content.Sign` (`b.Sign`: our 5x7 dot font, web/assets/font.js; still signs go in the map's
  mesh, live ones like `{backlog:vibe}` are drawn per frame; docs/starslop.md phase 4). Drawn only: no collision.
- New prop: a prefab in `internal/content/prefabs` (and a model in `web/assets/models` if it
  is not map geometry).
- Moving solids: `Map.Movers` (`content.Mover`: escalator treads via `prefabs.EscalatorMover`
  next to `prefabs.Escalator`, a `slide` box for lifts/doors, or a `path` (eased keyframes, hide windows: Star Slop's MVP-1, `prefabs.Rocket`, which carries its cabin's gravity zone and drop-pod launcher; docs/starslop.md)). Their boxes are a pure
  function of time (internal/sim movers.go); each command runs at its player's command time
  `CmdTime(tickBase, seq)` (`me.tb` in every self-snapshot and the spawn message), so the
  server and the prediction (replays too) agree bit for bit. Bodies standing on one are
  carried, lifted and shoved; the client draws them at its own predicted command time.
  The static treads stay in `Boxes` for bullets and sight lines only.
- New map: `internal/content/maps/<name>.go` built with mapgen + prefabs, registered in `All`
  and `Order` (the rotation and selector order). It needs sites A and B, team spawns inside buy
  zones (`BuyAroundSpawns`), a nav graph from each team's node (`vibe`, `artisan`) to both sites
  (`TestWalkToSites` walks it with the real movement code), `Meta` text, a golden file
  (`UPDATE=1 go test ./internal/content/maps`) and a `sim/scenarios/map-<name>.json`. Previews
  for the Maps screen and the vote are rendered on the client from `/maps.json`; there are no images.
- Anything random takes a seed (gen/rng.js / content/rng) so every client sees the same thing.
- Check new assets in the gallery (`/dev/assets`) before shipping.
- Changing de_slop on purpose: `UPDATE=1 go test ./internal/content/maps` rewrites the golden file.

## Tests (see TESTING.md)

- `make test-fast` (seconds) before every push; `make test` for what CI runs.
- **Every bug fix lands with a test that failed before the fix.** Every feature lands with unit
  tests, plus a scenario assertion or sim/case if it is user-visible. A new command, bind or cvar
  needs a sim/case that exercises it (the action-registry check in the nightly enforces this).
  A player-facing option (every renderer/video cvar included) also gets its control in the right tab of
  the Options menu (web/ui/hud.js; tabs and the section -> tab table in web/ui/optiontabs.js), checked by a
  `uiField` step in a scenario (it opens the field's tab first): never a console-only setting.
  The ray tracer's own settings (`r_pt_*`) show there only while `r_renderer pathtrace` is selected.
- **Verification runs take 2-3 min; 10 min is the hard cap** (TESTING.md): check what a change touches,
  not the whole suite; a full run is a declared exception (say why first), in shards under the cap. Every
  local sim/browser run under `timeout 600 nice -n 19 taskset -c 0-3` (the machine is shared); `cmd/sim
  -wall` (default 10m) fails a run past it.
- **Tests never depend on real-time clocks; every clock is scriptable.** The server runs on game
  time stepped by the harness (lockstep), every page on the virtual clock (`cmd/sim/vclock.js`).
  CI (the gate and the nightly) tests on simulated time only, so it fast-forwards: real time only
  for hang guards (polls on the browser's own work: navigation, a socket, a shader compile; never a
  wait between simulated steps) and reports. Scenarios about wall time itself (`"realtime": true`:
  pacing, audio, the server's real command budget, benches) run only in the manual perf workflow
  (`perf.yml`, Makefile `PERF`), never in CI; each real-time use in `cmd/sim` / `testapi.js` carries a `wall:`
  reason on its line (`TestWallClockOnlyWhereMarked`), and the server's wall clock is limited to
  socket deadlines and the production ticker (`TestWallNowOnlyWhereAllowed`). Details: TESTING.md.

## What a change does to gameplay: sim/cases and simdiff

After any gameplay change (movement, weapons, items, damage, commands), first run

    go run ./cmd/simdiff            # vs HEAD~1; `go run ./cmd/simdiff main` vs main

It runs every `sim/cases/*.json` case on the base and on your tree, on the server
(go) and in the client predictor (js), and lists per case which state fields
changed, from which tick, by how much. Confirm it shows exactly the intended
effect ("the Prompt's fire rate changed in auto-fire-rate and reload; nothing else
moved") before pushing. CI posts the same report against the previous commit.

- A case is players + a per-tick command script + expectations (format at the top
  of `web/game/cases.js`). `go test ./...` runs every case through the server
  (`internal/game/cases_test.go`), the client predictor (`web/game/cases.test.mjs`)
  and `TestCasesAgree`, which fails on the first tick where server and client
  disagree on any shared field.
- `go run ./cmd/sim -cases [name...]` runs the cases end to end in **lockstep**: the real
  server (its ticker paused, stepped one tick at a time) and a headless client per player,
  each command going in through the client's real key/mouse/wheel events on its binds.
  Every tick the client's prediction and the server must agree; expectations are checked
  on both. `act` (lastinv, invnext, ...), `hold` (+showscores) and `exec` (a console line)
  inputs reach UI actions and console/admin commands. ~25 s for all cases (`-j 4`).
- **Action registry:** a full `-cases` run reads every bindable action, command button,
  console command, client cvar and admin/rcon command from the live client and server, and fails if
  one has no passing case exercising it (coverage comes from the cases' inputs). A new
  action, command or cvar needs a case (or an entry with a reason in `sim/registry-exempt.json`);
  a case covers a cvar by setting it with `exec` (and restores it at the end).
  The matrix is in the nightly's job summary.
- Weapon rules also have shared golden vectors (`internal/game/testdata/weapons_golden.json`,
  `UPDATE=1 go test ./internal/game -run TestWeaponGolden` regenerates them on purpose).

## Seeing the game without a display

`go run ./cmd/sim [scenario...]` (or `make snapshots`) starts the real server in-process in test
mode, drives headless Chrome clients through scripted scenarios and writes
`out/snapshots/<scenario>/<NN>-<shot>-<client>.png` plus a `.json` state dump (client state,
server `/debug/state`, page errors) for each snapshot, and a contact sheet at
`out/snapshots/index.html`. Open the PNGs with your image viewer / Read tool.

- Scenarios are JSON in `sim/scenarios/` (format documented at the top of `cmd/sim/main.go`):
  join (players start spectating; `join` picks `auto` unless given a team, `team` switches),
  teleport/turn/crouch (`set`), hold keys / fire (`hold`), step N frames at a fixed 1/60 s,
  wait for the network (both in lockstep: the server only ticks when the run steps it, so a
  scenario plays the same under load; `"realtime": true` only for wall-time subjects like
  pacing or audio, and those run only in perf.yml; a failed step dumps `fail-<client>.*`), force UI states (`ui`: play, menu, options, controls, maps, console, scoreboard, teammenu),
  run console commands (`exec`), free camera (`camera`: overview, orbit, explicit), pin the
  shader clock (`time`), hide the HUD (`hud`), trusted browser input (`keys`, `drag`, `clickOn`,
  `rightClick`: real copy/paste/selection) and a non-secure origin (`"insecure": true`), then `snapshot`.
- The test API is `window.__cs` (`web/game/testapi.js`). It only exists when the server runs
  with `--test` AND the page URL has `?test=1`; prod never passes `--test`. Test mode also turns
  off the server's speed checks so scenarios can teleport.
- `-dev web` (the default) serves the client from disk, so client edits show up without
  rebuilding. Chrome is found on PATH or via `$CHROME`.
- Golden images (advisory): `go run ./cmd/sim -update-golden` stores the current shots in
  `sim/golden/`; `-diff` compares against them with a pixel tolerance.
- Add a scenario whenever you build something visual, and look at the snapshots before pushing.
- Native browser dialogs (e.g. the beforeunload "Leave site?") can't be captured headless; ask
  the operator to check those by hand.
