.PHONY: balance netbw snapshots readme-shots test test-fast cases sim-sanity sim-smoke sim-smoke-delta smoke-list perf-list sim-throttled sim-throttled-nightly simdiff coverage

# The CI gate's browser sanity check (ci.yml job browser, tk_8338c680): the page loads, join and
# play, prediction, a reload, WebGL drawing, WebGPU, a phone (touch, the default renderer). The
# gate is about correctness (Go and JS unit tests, the cases through server and predictor); every
# other scenario and the cases e2e run nightly.
SANITY = shoot-the-bot prediction deploy-reload anti-aliasing renderer-webgpu renderer-default-touch

sim-sanity:
	go run ./cmd/sim $(SHOTS) -j $(J) $(SANITY)

# A wider local check (scenarios that were the CI gate's before tk_8338c680); the nightly runs every scenario.
# Nightly only, for CI time (tk_da7702b6), each with its quick check here: lamp-shadows-rackmount
# and -webgpu (17 draws each, ~2 min; lamp-shadows-contact and -webgpu set the same Options fields
# and bake a near pool of 4, web/engine/lightstate.test.mjs the modes and the push-out); renderer-pathtrace
# (the ray-traced views at full scale, ~2 min; its Options checks are pathtrace-options);
# latency-knobs (realtime: wall-clock frame pacing, ~1 min; web/engine/loop.test.mjs the pacing
# and status line, sim/registry-exempt.json already named it nightly).
SMOKE = deploy-reload gravity-boots map-de_rackmount map-cq_moonshot map-he_merge_hell map-de_hostile_takeover custom-map map-edit map-editor-ui replay-player replay-client-recording prediction hitboxes weapons scope pickup-swap teams team-cap shoot-the-bot admin jump-hold audio-peak \
	jump-crouched sim-rate console-open console-clipboard console-clipboard-insecure spawn-overview aim weapon-keys \
	weapon-keys-migrated reload-indicator resync-faults maps-vote maps-menu maps-previews spawn-marks spawn-marks-shadow buy-menu ai-match ai-melee lag-compensation damage-direction weapons-roster grenades radar gear kill-feed chat-radio name-tags buy-edges buy-badge rounds match gpu-drop tickets-hud tickets-spawn-click moon-flight mvp1-boarding mvp1-frames options-controls touch-controls touch-menus touch-gyro touch-gyro-turn spray-pattern music corpses anti-aliasing buy-keys-keep-weapon escalator map-loading map-load-phase crosshair wysiwyg-own lockstep-link hit-feedback hud-grenade-row \
	buy-chain bigdiff-no-countdown crosshair-options buy-details grenade-kinds sound-occlusion observer-audio server-settings movement-lab slopes-lab map-surf_scope_creep harbor-swim harbor-boat harbor-deck race-pitstop net-loss renderer-webgpu renderer-webgpu-lights mover-shadows mover-shadows-webgpu lamp-shadows-contact lamp-shadows-contact-webgpu renderer-webgpu-muzzle renderer-webgpu-previews renderer-webgpu-garage pathtrace-options pathtrace-viewmodel-wall renderer-default-touch renderer-context-loss

# Timing-sensitive scenarios, run again with every page's CPU 6x slower (the nightly's last sim shard):
# lockstep runs on game time only, so a slow machine must not change a result. The short ones
# (~85 s of scenario time) and the long ones (each 45-160 s at 6x: whole matches, rounds, map
# loads; make sim-throttled-nightly).
SMOKE_THROTTLED = kill-feed options-controls resync-faults shoot-the-bot weapon-keys-migrated weapons stunt-loop-replays
SMOKE_THROTTLED_NIGHTLY = buy-menu deathcam escalator gpu-drop maps-vote match name-tags rounds

# Unit tests, sim/cases at the go + js levels, golden vectors, parity (seconds).
# The long bot tests (AI_TESTS, as scripts/coverage.sh; CI runs them nightly, job game-full)
# run on their own with a longer timeout, so a loaded machine can't time the
# whole internal/game package out at go test's default 10 minutes.
AI_TESTS = ^(TestAI|TestRideLink|TestBotRuns)
test-fast:
	go vet ./... && go test -timeout 20m -skip '$(AI_TESTS)' ./... && go test -timeout 30m -run '$(AI_TESTS)' ./internal/game

# Go per-package + JS coverage against the floors in coverage-floors.txt.
coverage:
	./scripts/coverage.sh

# Everything CI runs: test-fast, lockstep e2e cases + action registry, sim smoke.
test: test-fast coverage cases sim-smoke

# sim/cases end to end in lockstep (headless Chrome) + the action registry check.
cases:
	go run ./cmd/sim -cases -j $(J)

# How the CI targets run: no PNGs (pass/fail never reads pixels; a failed step still
# writes fail-<client>.png), so nothing is drawn on the GPU, and J scenarios at once.
# `make sim-smoke SHOTS=` takes the pictures too.
SHOTS ?= -no-shots
J ?= 4
# The server's snapshot codec (--net-codec): CI runs the smoke set on each.
NET_CODEC ?= delta
# TIMINGS=file: seconds per scenario over sim/timings.json for -shard's split (CI: the latest main run's).
TIMINGS ?=
# SHARD_CAPS=1,1,1,1,0.3: each shard's capacity for SHARD's split (CI: the fifth also runs the throttled set).
SHARD_CAPS ?=

# The CI subset of sim scenarios (headless Chrome). SHARD=1/4 runs a quarter of them.
sim-smoke:
	go run ./cmd/sim $(SHOTS) -j $(J) -net-codec $(NET_CODEC) $(if $(TIMINGS),-timings-cache $(TIMINGS)) $(if $(SHARD),-shard $(SHARD)) $(if $(SHARD_CAPS),-shard-caps $(SHARD_CAPS)) $(SMOKE)

# The smoke list (scripts and local runs).
smoke-list:
	@echo $(SMOKE)

# The perf workflow's (perf.yml, by hand), never the gate's or the nightly's: the perf benches
# (perf-*, *-perf) and every scenario about wall time ("realtime": true: frame pacing, audio, the
# server's real command budget; tk_8338c680: CI tests run on game time only).
REALTIME = $(basename $(notdir $(shell grep -l '"realtime": *true' sim/scenarios/*.json)))
PERF = $(sort $(basename $(notdir $(wildcard sim/scenarios/perf-*.json sim/scenarios/*-perf.json))) $(REALTIME))
perf-list:
	@echo $(PERF)

# The nightly's delta-codec check (each sim shard runs every scenario on json, then its part of this
# on delta, -out out/delta): one scenario of each kind of state the snapshots carry (net faults,
# prediction, grenades, frames and movers, boats, cars, rounds and the Big Diff, items, spawns,
# tickets). The cases e2e run on both codecs nightly; the gate's sanity set on delta (the default).
SMOKE_DELTA = resync-faults prediction grenades mvp1-frames harbor-boat race-pitstop bigdiff-no-countdown \
	gpu-drop spawn-overview net-loss tickets-hud

sim-smoke-delta:
	go run ./cmd/sim $(SHOTS) -j $(J) -net-codec delta -out out/delta $(if $(TIMINGS),-timings-cache $(TIMINGS)) $(if $(SHARD),-shard $(SHARD)) $(if $(SHARD_CAPS),-shard-caps $(SHARD_CAPS)) $(SMOKE_DELTA)

sim-throttled:
	go run ./cmd/sim $(SHOTS) -j $(J) -cpu-throttle 6 -out out/throttled $(if $(SHARD),-shard $(SHARD)) $(SMOKE_THROTTLED)

sim-throttled-nightly:
	go run ./cmd/sim $(SHOTS) -j $(J) -cpu-throttle 6 -out out/throttled $(SMOKE_THROTTLED_NIGHTLY)

# Per-case behaviour diff of the working tree vs HEAD~1 (BASE=main to compare with main).
simdiff:
	go run ./cmd/simdiff $(or $(BASE),HEAD~1)

# Snapshot bandwidth per client, json vs delta codec, on scripted busy matches
# (race, cq_moonshot 8v8, de_slop 5v5), and where the delta bytes go by field.
# NETBW=race,moonshot picks matches, NETBW_SECS the measured time.
netbw:
	NETBW=$(or $(NETBW),1) go test ./internal/game -run '^TestNetBandwidthReport$$' -v -count=1

# Hits and time to kill per weapon / armor / part / distance (from weapons.json).
balance:
	go run ./cmd/balance

# The README's screenshots (docs/screenshots/*.jpg), on this machine's GPU (GPU=swiftshader without one).
# Lockstep with the shader clock pinned: a rerun gives the same frames on the same GPU.
GPU ?= hw
readme-shots:
	timeout 600 nice -n 19 taskset -c 0-3 go run ./cmd/sim -gpu $(GPU) -j 2 -out out/readme readme-shots readme-shots-surf readme-shots-race readme-shots-gpudrop readme-shots-phone
	go run ./cmd/readmeshots -in out/readme -out docs/screenshots

# Run every sim scenario and write out/snapshots/index.html.
snapshots:
	go run ./cmd/sim
