# Testing counterslop

| command | what | time |
|---|---|---|
| `make test-fast` | `go vet` + `go test ./...`: Go unit tests, JS unit tests (`web/**/*.test.mjs`, run from Go), sim/cases at the go and js levels, server↔client trace agreement, weapon golden vectors, physics parity | ~2.5 min (4 cores, `nice`) |
| `make coverage` | the coverage ratchet: Go per package and JS lines vs `coverage-floors.txt` (raise a floor when you raise coverage, never lower one) | ~15 s |
| `make cases` | sim/cases end to end in lockstep (real server + headless Chrome, real input) + the action registry check | ~25 s |
| `make sim-sanity` | the CI gate's browser sanity scenarios (`SANITY`) | ~30 s |
| `make sim-smoke` | a wider set of sim scenarios (assertions; `SHOTS=` for the screenshots too), 4 at a time (`J=4`), on the delta codec (`NET_CODEC=json` for the other). A full run: `SHARD=1/4` .. `4/4` run a quarter each, balanced on `sim/timings.json` | ~10 min; a quarter ~2.5 min |
| `make test` | all of the above (more than the CI gate runs; the nightly runs every scenario) | |
| `make netbw` | snapshot bandwidth per client, json vs delta codec, on scripted bot matches (race, cq_moonshot 8v8, de_slop 5v5), delta bytes by field (`docs/replication.md`) | ~1 min |
| `make simdiff` | what your change does to gameplay, per case and tick, vs HEAD~1 (`BASE=main make simdiff`) | ~10 s |
| `make snapshots` | every scenario, contact sheet at `out/snapshots/index.html` | minutes |

CI (`.github/workflows/ci.yml`, gate check `ci`) runs on every push as the deploy gate: 4 jobs in under 3 min
(tk_8338c680), about correctness, with little Chrome. go: gofmt, vet, govulncheck and every package's tests but
internal/game's, once with coverage (the JS unit tests, the Go<->JS parity tests and the generated-JS check
included; `COVERAGE_PART=core`), and the balance table. game: internal/game without its bot tests
(`$bots` in scripts/coverage.sh: whole bot matches, the rocket rides, the per-map and per-track bot walks, drives
and races), in two processes at once (the tests that fan out into parallel subtests beside the serial rest), so every sim/case through the server and the client predictor and their
agreement (`TestCases`, `TestCasesAgree`, `TestCasesDelta`: no browser), against the gate floor
`internal/game:gate` (`COVERAGE_PART=game`; the bots cover the rest of the full floor). browser: the sanity
scenarios (`make sim-sanity`: the page loads, join and play, prediction, a reload, WebGL drawing, WebGPU, a phone)
and the behaviour diff (simdiff vs the previous commit, in the summary). ci: every job passed. Locally
`make coverage` runs every test against every floor.

The nightly workflow (`nightly.yml`) is the same workflow with input `scope: full` (also
`gh workflow run ci.yml -f scope=full`): every browser test the gate leaves out. game-full: every internal/game
test, the bot tests too, against the full floor (`COVERAGE_PART=gamefull`). cases: the lockstep e2e on both
codecs (3 jobs, delta then json, `-cases -shard i/n` balanced by `sim/case-timings.json`, each writing its part
with `-case-results`), and the ci job checks the **action registry** over every part (`-cases-merge`): a new
command, bind or cvar without a case fails the nightly, not the push. sim: every scenario but the perf benches
(`-except`) once on the json codec, in eight shards balanced by the last nightly's measured times, a realtime,
heavy or WebGPU scenario weighed 3.7x as it runs alone (`-serial-weight`, `-gpu-weight`), a profile call's short
profile (`-perf-frames 2`: every call and expectation, 2 drawn frames a call, a car-weapon storm 28, a flashBench
rep one lit frame), each shard's part of `SMOKE_DELTA` on delta, the timing-sensitive scenarios at 6x CPU in the
eighth shard (`make sim-throttled sim-throttled-nightly`), plus a golden-image diff against the previous
nightly's snapshots. That diff is advisory and goes in the summary. Screenshots cost: under SwiftShader on a
4-core runner a frame of a map is 1-5 s, so the nightly draws its pages at half the pixels (`-pixel-scale 0.5`;
lum checks too: their means move by thousandths), WebGPU and the ray tracer at a quarter (`-gpu-pixel-scale 0.25`;
overlay-shadows-pathtrace at a half: its decals are a few pixels at a quarter), and takes PNGs only of the
scenarios about looks (`-shots visual`: a lum check, a draw step, a renderer of its own, or listed in
`sim/nightly-shots.json`); the rest write the JSON state alone. A shot at another size than its
golden image is a baseline reset, not a diff. The ray tracer's scenarios that check the same scene and asserts as
a WebGPU one are left out of the nightly (`sim/nightly-skip.json`, `-skip`, a reason each); run them by name.

**The perf benches and the realtime scenarios** (`make perf-list`: `sim/scenarios/perf-*`, `*-perf` and every `"realtime": true` one) run in their own workflow,
`perf.yml`, by hand from the Actions tab (inputs: the scenarios, default all; `frames`, cmd/sim `-perf-frames`,
default 0: as written). Their asserts are structural (counts, labels, maps, frames: none is about time), and
on a CI runner they time SwiftShader; numbers worth comparing come from `go run ./cmd/sim -gpu hw <bench>` on a
machine with a GPU.

**What CI draws:** nothing, unless a step asks. Only a snapshot's `lum` reads pixels, and software GL
(SwiftShader) costs seconds a frame, so a lockstep page's frames do all but the GPU work (the
camera for `gfx.project`, HUD, tags, radar; `noGL` in `engine/gl.js`). A `snapshot` draws one frame
(`__cs.draw`, once the map is ready; `settleLights` first for baked lamp shadows) and saves the PNG; under `-no-shots` (the CI targets)
it writes only the JSON. A step that asserts what the renderer did (`gfx.*`, `marks.*` stats) puts
`{"draw": true}` (`"bake": true` for lamp-shadow counts) before it. A failed step always writes
its `fail-<client>.png`. A snapshot with `"lum": {"rect": [x0, y0, x1, y1], "min"/"max": v}` asserts the mean
luminance of that part of its picture (what only the pixels show, e.g. the ray tracer's shading:
`pathtrace-viewmodel-wall`); it is drawn and saved even under `-no-shots` (cmd/sim lum.go).

## Verification runs: 2-3 minutes, 10 the cap

The machines that run these are shared (the operator's, with other projects' timing runs on them), so
every verification run is short and polite:

- **2-3 min of wall time** for a normal run: what a change touches, not the whole suite. A pixel-parity
  check is the one or two scenarios that show the changed code (a small viewport for the ray tracer),
  before and after, not every scenario of a renderer.
- **10 min is the hard cap**, for any one run: a local run, a CI job's step, a nightly shard. A *full*
  verification (`make sim-smoke`, every case end to end, a whole renderer's scenarios) is a declared
  exception: say why (an agent: to its lead) before starting it, run it in parallel shards under the cap,
  and keep it rare. If full runs become routine, the suite gets split, not the cap raised.
- **The nightly is exempt from the 2-3 min target** (the operator's call): its jobs run up to ~8 min each, still
  under the 10 min cap.
- **Real perf runs happen on a GPU**: `cmd/sim -gpu hw` here (under the caps above) or on the Mac. A CI
  runner draws with SwiftShader on 4 vCPUs: a bench or profile scenario takes 250-600 s there and
  most pass the 10 min cap even at `-perf-frames 30`. perf.yml (by hand) runs only the realtime set that
  means something on a runner (mvp1-*, lamp bakes, audio restarts) in 2 shards; any other list by name.
- `cmd/sim -wall` (default 10m) enforces the cap: past it every browser is closed and the run fails
  (exit 124). Wrap other runs yourself: `timeout 600`.
- Locally, start every sim/browser run (background ones included) under `nice -n 19` and
  `taskset -c 0-3` (4 cores): headless Chrome's software GL takes every core it can get.

    timeout 600 nice -n 19 taskset -c 0-3 go run ./cmd/sim <scenario...>

## The layers

1. **Unit tests** next to the code: `*_test.go`, `web/**/*.test.mjs` (node `--test`, no browser).
   Keep client logic in pure modules (controls.js, arsenal.js, localsim.js, ...) so it can be tested here.
2. **sim/cases** (`sim/cases/*.json`, format at the top of `web/game/cases.js`): players, a per-tick
   command script, expectations. One file, three levels:
   - `go`: the server's command path (`internal/game/cases_test.go`);
   - `js`: the client predictor (`web/game/cases.test.mjs`);
   - `e2e`: lockstep (`go run ./cmd/sim -cases`). The harness steps the server one tick at a time and the
     client one fixed frame at a time, and drives input through real key, mouse and wheel events.
     Client and server must agree every tick. Nothing in a case reads the wall clock: the server is
     in lockstep from the world reset on (tick 0, player IDs from 1), setup goes through the gate,
     the pages run on the virtual clock (vclock.js, 10 ms per tick), and every tick the server first
     reads everything each page sent (a ping barrier) and each page takes in everything the tick sent
     (a sync marker). Fake link faults (net_fakelag, jitter, reorder) hold packets back on the page's
     clock: the harness moves that clock on while one is held, and resends a lost command as the next
     packet would. A command the page has sent is waited for with a barrier on its socket, however
     long the server takes to read it (case `slowRead` makes it read late; `lockstep-slow-read`), never
     a wall-clock timeout. So a case plays the same bit for bit on any machine, at any `-j`, in any order:
     `-trace DIR` writes each case's per-tick server state (players, bots, command seqs) to compare
     runs. A case's `wallMs` step stalls in real time on purpose: it checks that nothing moves then.
   `TestCasesAgree` fails on the first tick where the go and js levels disagree.
3. **Action registry:** a full `-cases` run fails if any bindable action, command button, console
   command, client cvar (web/ui/settings.js CVARS) or admin/rcon command (read live from the client
   and the server) has no passing e2e case. A case covers a cvar by setting it (`"exec": "<cvar> <value>"`);
   restore the default at the end of the case (settings persist across case pages).
   Exempt one only with a reason, in `sim/registry-exempt.json`.
4. **Sim scenarios** (`sim/scenarios/*.json`, `cmd/sim`): scripted headless sessions with screenshots.
   Every scenario must assert something (`expect*` steps) and not just take pictures. They run in
   **lockstep** like the cases: `step` runs the client frames and exactly the server ticks they cover
   (each frame's commands reach the server first), `wait` runs server time, and a call only gets
   game time when a helper waits for the server (testapi's gate: one tick per request, so
   `waitState` takes exactly the ticks its state needs). The page's clocks and timers run on game
   time too (`cmd/sim/vclock.js`, injected into lockstep pages only). Nothing reads the wall clock,
   so a run plays the same on a loaded machine: `-cpu-throttle 6` (the nightly's last sim shard) checks
   that. Gameplay code on the server reads `s.clock()`, never `time.Now()` (`TestGameClockOnly`);
   helpers wait on state, never on a fixed time. Every tick's snapshot reaches the pages 10 ms
   after the last on their clocks (calls, waits and frames alike), so a page sees a clean link
   (`lockstep-link`); fake link faults (lag, jitter, loss, reorder) and the live loop
   (`__cs.live`, the probes) run on the virtual clock too, so lag compensation, what-you-see
   checks and bad-link probes are lockstep. Only scenarios about wall time itself set
   `"realtime": true`: frame pacing and the loop (pacing, frame-pacing, latency-knobs), audio
   (audio-resume) and render cost (perf-*). They run only in the perf workflow (`perf.yml`, by hand;
   Makefile `PERF`), never in the gate or the nightly: CI tests on game time only. A failed step writes
   `fail-<client>.png/.json`, the server's view (`-server.json`) and the last shot (`-testctl.json`).
   Precise gameplay rules still belong in sim/cases.
   **The browser's own behaviour** (copy, paste, text selection, the context menu) needs trusted
   input, not synthetic DOM events: steps `keys` (`["ctrl+a", "ctrl+c", "shift+insert", "enter"]`),
   `drag` / `clickOn` / `rightClick` (a CSS selector) go through CDP `Input.*`, so Ctrl+C copies the
   selection and Ctrl+V fires a real paste (the headless browser's own clipboard). `"insecure": true`
   loads the pages from `http://insecure.test:<port>` (Chrome maps the name to the server's
   loopback with `--host-resolver-rules`), which is not a secure context: no `navigator.clipboard`,
   as over plain http on a LAN address. `console-clipboard` / `console-clipboard-insecure` use both.
   `"renderer": "webgpu"` draws with the WebGPU renderer, in a Chrome of its own launched with
   WebGPU on SwiftShader's Vulkan and GPU compositing (`renderer-webgpu`; docs/webgpu.md);
   `"renderer": "pathtrace"` the same with the ray tracer (`renderer-pathtrace`; docs/raytrace.md); every
   other scenario keeps the default flags and runs **WebGL, pinned** (the game's own default is
   WebGPU where it starts; the harness writes `r_renderer webgl` into each page's saved settings, as
   for the lockstep cases' pages, so those scenarios and their goldens draw as before and never
   depend on whether the machine's Chrome has a WebGPU adapter). `"renderer": "default"` pins
   nothing: the page picks as a player's would, in the WebGPU browser (`renderer-default-touch`).
   **Real GPU (`-gpu hw`):** every browser renders on SwiftShader by default (CI, golden images:
   the same pixels on every machine). `go run ./cmd/sim -gpu hw -j 1 <scenario...>` launches Chrome
   on the machine's own GPU instead (ANGLE on Vulkan, `--ignore-gpu-blocklist`; WebGPU scenarios
   the hardware adapter): it needs a render node (`/dev/dri/renderD*` the user can open). Each
   client logs what it got (`alice: webgl on ANGLE (AMD, ... RADV RENOIR ...) (timer queries:
   true)`), and a page that comes up on a software adapter fails the scenario, so a "hardware"
   number is never SwiftShader's. Use it for perf numbers (docs/profiling.md) and for what a real
   driver does differently (compile limits, precision); not for goldens (`-update-golden`/`-diff`
   are SwiftShader's). One GPU: `-j 1`, and not while someone else benchmarks on it.

## Rules

- **A bug fix lands with a test that fails without the fix.** Prefer a sim/case (it pins both sims
  and the e2e path at once); otherwise a unit test.
- **A feature lands with unit tests**, plus a scenario assertion or case if it is user-visible.
- A new command, bind or cvar needs a sim/case exercising it (the nightly's action registry check enforces this).
- After a gameplay change run `make simdiff` and check that it shows only the intended effect.
- **A Go test that runs node gets it from `nodetest.Node(t)`** (internal/nodetest): it opens every
  .js/.mjs and the JSON under web/ and sim/cases/ first, so go test's cache sees the JS node will
  read (node's own reads are invisible to it: a stale cached `ok` once hid a red parity test).
  `TestEveryNodeTestUsesNode` fails on a test that looks node up or runs it by name itself.
- **Tests never depend on real-time clocks; every clock is scriptable.** The server ticks when the
  harness steps it (lockstep) and reads game time (`s.clock()`); every page runs on the virtual clock
  (`cmd/sim/vclock.js`: `performance.now`, `Date.now`, timers, animation frames), moved by the
  harness 10 ms per server tick; fake link faults and the live loop run on it too. So a case or
  scenario plays the same, bit for bit, on any machine, at any `-j`, in any order. Real time is
  left only for:
  - hang guards (a stuck page fails the run, never hangs it: CDP calls, the per-case deadline,
    waits for the browser's own work such as a shader compile or a reload);
  - reports of how long something took;
  - scenarios whose subject is wall time itself (`"realtime": true`: frame pacing, the latency
    readout, audio, render benches; only in the manual perf workflow, never in CI,
    `TestRealtimeOnlyForWallTime`).
  Checks: `TestWallClockOnlyWhereMarked` (every real-time use in `cmd/sim` and `web/game/testapi.js`
  carries a `wall:` reason on its line), `TestWallNowOnlyWhereAllowed` and `TestGameClockOnly`
  (the server's wall clock only for socket deadlines, the production ticker and the harness's
  waits). A test helper waits on state in game time (`until`, `gameSleep`), never on a fixed wall
  time. `go run ./cmd/sim -cases -trace DIR` writes per-tick server state to compare two runs.
- **Headless Chrome never outlives the harness** (cmd/sim/chromeproc_linux.go). Each browser runs
  in its own process group, and closing, killing or a failed launch ends the whole group and
  removes its `cs-sim-chrome-*` user-data-dir. SIGINT/SIGTERM close every browser first. A SIGKILLed
  harness (a go test timeout, a CI cancel) can't clean up, so a watchdog `sh` holds a pipe only the
  harness writes to: on EOF it kills Chrome's group and removes the dir. Pdeathsig is not used
  because Chrome clears its own. Every launch also sweeps dirs no harness holds (a free lock). On
  Linux only: elsewhere the main process is killed and the dir removed on close.
  `TestChromeDiesWithTheHarness` SIGKILLs a harness with a browser open.
