// Command sim runs scripted game scenarios against an in-process server with
// headless Chrome clients and writes snapshots (PNG of world + UI, and a JSON
// state dump) so agents without a display can see the game.
//
//	go run ./cmd/sim                    # every scenario in sim/scenarios
//	go run ./cmd/sim two-players-duel   # one scenario
//	go run ./cmd/sim -list
//
// Output: out/snapshots/<scenario>/<NN>-<shot>-<client>.png + .json, and an
// index.html contact sheet per run (out/snapshots/index.html).
package main

import (
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"html"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/gigurra/counterslop/internal/app"
	"github.com/gigurra/counterslop/internal/game"
)

// Scenario is a JSON file in sim/scenarios.
//
// Scenarios run in lockstep (lockstep.go): the server only ticks when the
// harness steps it, so a run plays the same on a loaded CI box. "realtime":
// true runs one on wall time instead (pacing, audio, fake lag, packet faults).
// A failed step writes fail-<client>.png/.json (+ -server.json, -testctl.json).
//
//	{"description": "...", "clients": ["alice", "bob"], "steps": [
//	  {"join": true},                                  every client joins, in order
//	  {"client": "alice", "call": "set", "args": [{"pos": [0,0,0], "yaw": 1}]},
//	  {"client": "*", "call": "time", "args": [12]},   any window.__cs method; "*" = all
//	  {"step": 30},                                    every client simulates 30 frames (1/60 s); the server runs the ticks they cover
//	  {"wait": 200},                                   200 ms of server time (lockstep), then every client has caught up
//	  {"snapshot": "name", "clients": ["alice"]}       PNG + JSON per client (default: all)
//	  {"snapshot": "name", "lum": {"rect": [0.6, 0.7, 0.8, 0.9], "max": 0.3}}
//	                                                   ... and the mean luminance (0..1) of that part of the
//	                                                   picture (fractions x0 y0 x1 y1 of its width/height, from the
//	                                                   top left) must be within min/max; drawn even with -no-shots
//	  {"snapshot": "name", "lums": [{"rect": ..., "min": 0.5}, ...]}  ... several rects
//	  {"snapshot": "name", "lum": {"rect": ..., "name": "far"}}  ... kept as "far" (per client) for a later
//	  {"snapshot": "name", "lum": {"rect": ..., "notAbove": "far", "tol": 0.005}}  ... at most far's + tol
//	  {"viewport": [390, 640]}                         resize the viewport (CSS px) for the rest of the run
//	  {"draw": true}                                   draw one frame on the GPU (lockstep frames don't), before asserting gfx stats
//	  {"draw": true, "bake": true}                     ... after baking the lamp shadows, as a snapshot does
//	  {"keys": ["ctrl+a", "ctrl+c"]}                   trusted key presses (the browser's own copy/paste/select-all run)
//	  {"drag": ".console-log"}                         trusted mouse drag across an element (selects its text)
//	  {"rightClick": ".console-log"}                   trusted right click on an element (fires contextmenu)
//	  {"clickOn": ".console-line input"}               trusted left click in the middle of an element
//	  {"holdNav": 300}                                 the next map load's server nav step lasts 300 ticks
//	], "adminPassword": "pw"}                          optional: admin_login pw makes a client admin (default: everyone is)
//	"renderer": "webgpu"                               optional: the pages draw with r_renderer webgpu (docs/webgpu.md); default WebGL (pinned); "default": the game's own choice
type Scenario struct {
	Description string   `json:"description"`
	Clients     []string `json:"clients"`
	Steps       []Step   `json:"steps"`
	// Realtime: the server ticks on wall time, as in production. Only for
	// scenarios about wall time itself (frame pacing, audio, fake lag, packet
	// faults). Otherwise the run is lockstep: see lockstep.go.
	Realtime bool `json:"realtime,omitempty"`
	// CallTimeout (s): a longer hang guard on each of this scenario's calls than
	// the default 60 s, for calls that are slow, not stuck (renderer benches
	// on gs_megabyte under software GL: seconds a frame on a CI runner). Such a
	// scenario runs alone, not beside other scenarios' browsers, so its
	// timings mean something. CallTimeoutReason says why (required with it).
	CallTimeout       int    `json:"callTimeout,omitempty"`
	CallTimeoutReason string `json:"callTimeoutReason,omitempty"`
	// AdminPassword: the server has one for this scenario (admin_login with
	// it; the others are not admin). Default: none, everyone is admin.
	AdminPassword string `json:"adminPassword,omitempty"`
	// Insecure: the pages load from http://insecure.test:<port> (a name Chrome
	// resolves to the server's loopback address: --host-resolver-rules) instead
	// of 127.0.0.1, so they are not a secure context (isSecureContext false, no
	// navigator.clipboard), as over plain http on a LAN address or a hostname.
	Insecure bool `json:"insecure,omitempty"`
	// Renderer: "webgpu" runs the pages with r_renderer webgpu (engine/gpu,
	// docs/webgpu.md) in a browser launched with WebGPU on SwiftShader Vulkan
	// (gpuFlags; -gpu hw: the machine's GPU); "pathtrace" the same with the ray tracer (docs/raytrace.md).
	// Such scenarios run on their own browser, one at a time; every other
	// scenario keeps the default flags. Default "": WebGL, pinned in the saved
	// settings (the game's own default is WebGPU where it starts: the harness
	// keeps every other scenario on WebGL, the same pixels as before and no
	// WebGPU fallback that depends on the machine). "default": nothing pinned,
	// the page picks as a player's would (WebGPU where it starts, else WebGL with
	// the fallback notice), in the WebGPU browser.
	Renderer string `json:"renderer,omitempty"`
	// RendererClients: only these clients run Renderer; the others run WebGL.
	// For a scenario that draws and asserts on some clients only: every page on
	// the WebGPU browser shares one GPU process, and a page that ray-traces a big
	// map builds its scene and compiles its pipelines there too, for nothing (4
	// pathtrace pages on rc_hotfix_highway: one 30-frame step took 35 s, and over
	// the 60 s call guard on a slower runner; tk: the 12-06 nightly's red).
	// Empty: every client.
	RendererClients []string `json:"rendererClients,omitempty"`
	// Touch: the pages are a phone's: touch emulation on (navigator.maxTouchPoints,
	// the (pointer: coarse) media query, so cl_touch auto turns the touch controls
	// on) and a mobile viewport; "touch" steps put fingers down (touch.go).
	Touch bool `json:"touch,omitempty"`
}

type Step struct {
	Join     bool       `json:"join,omitempty"`
	Client   string     `json:"client,omitempty"`
	Call     string     `json:"call,omitempty"`
	Args     []any      `json:"args,omitempty"`
	Step     int        `json:"step,omitempty"`
	Wait     int        `json:"wait,omitempty"`
	Snapshot string     `json:"snapshot,omitempty"`
	Lum      *lumCheck  `json:"lum,omitempty"`  // with snapshot: a picture's brightness in a rect (lum.go)
	Lums     []lumCheck `json:"lums,omitempty"` // ... in several rects
	Clients  []string   `json:"clients,omitempty"`
	// Click [x, y] (viewport px) with a real (trusted) mouse click via CDP:
	// unlike a synthetic DOM event it counts as a user gesture (audio, lock).
	Click []float64 `json:"click,omitempty"`
	// Reload the page (as a version update or renderer restart does) and wait
	// for the test API to come back.
	Reload bool `json:"reload,omitempty"`
	// HeapProfile "start" | "stop": V8's sampling heap profiler on the
	// clients' pages (collected objects included: every allocation, not only
	// what lives). stop writes heap-<client>.txt next to the snapshots: the
	// bytes allocated by function (self) and by call path's top frames, the
	// biggest first (docs/profiling.md; tk_6f02814a).
	HeapProfile string `json:"heapProfile,omitempty"`
	// CPUProfile "start" | "stop": V8's sampling CPU profiler (100 us) on the
	// clients' pages; stop writes cpu-<client>.cpuprofile next to the
	// snapshots (DevTools' Performance panel opens it; tk_ddfe6309).
	CPUProfile string `json:"cpuProfile,omitempty"`
	// Viewport [w, h] resizes the clients' viewports (CSS px), e.g. to see a
	// layout at phone width. It stays for the rest of the scenario. A phone's
	// (Touch) [w, h, angle] also turns its screen to that screen.orientation.angle
	// (0, 90, 180, 270; default: 90 wider than tall, else 0): the other landscape
	// is [844, 390, 270], and a step to it mid-run is the phone turned round.
	Viewport []int `json:"viewport,omitempty"`
	// Replay n: the clients play the server's newest n recorded rounds (its
	// replay dir, docs/replays.md) as files dropped on the page would.
	Replay int `json:"replay,omitempty"`
	// Draw renders one frame on the GPU (dt 0, after the map and its lamp
	// shadows are ready) for a step that asserts what the renderer did (gfx
	// stats, marks drawn). Lockstep frames otherwise never touch the GPU, and a
	// snapshot under -no-shots draws nothing.
	Draw bool `json:"draw,omitempty"`
	// Bake (with draw): first render frozen frames until the lamp shadows
	// are baked, as a snapshot does (for asserting their counts).
	Bake bool `json:"bake,omitempty"`
	// Redeploy: the server switches to this client build and drops every
	// connection, as a deploy does; then wait until every client has reloaded
	// itself onto that build (its page's cs-build meta says so). The startup
	// build is back for the next scenario.
	Redeploy string `json:"redeploy,omitempty"`
	// Keys: trusted key presses, one combo after another ("ctrl+c",
	// "shift+insert", "enter", "a"): trustedinput.go.
	Keys []string `json:"keys,omitempty"`
	// Drag: a trusted left-button drag across the element matching this CSS selector.
	Drag string `json:"drag,omitempty"`
	// RightClick: a trusted right click on the element matching this CSS selector.
	RightClick string `json:"rightClick,omitempty"`
	// ClickOn: a trusted left click in the middle of the element matching this CSS selector.
	ClickOn string `json:"clickOn,omitempty"`
	// Touch: fingers down or moved, each {"id": n, "at": [x, y]} (viewport px) or
	// {"id": n, "on": "<selector>"} (the element's middle; a new id lands, a known one moves); TouchUp lifts these ids; TouchOn taps the middle
	// of the element a CSS selector finds (down and up). Trusted touch events (CDP
	// Input.dispatchTouchEvent): the page sees touch and pointer events as from a finger.
	Touch   []finger `json:"touch,omitempty"`
	TouchUp []int    `json:"touchUp,omitempty"`
	TouchOn string   `json:"touchOn,omitempty"`
	// HoldNav n: the next map load's nav step lasts n server ticks (Server.HoldNav),
	// so a scenario sees the loading screen wait for the server.
	HoldNav int64 `json:"holdNav,omitempty"`
}

// noGLJS: a lockstep page's frames do no GPU work; it draws only when a step
// asks (snapshot, draw, a failed step): __cs.draw (web/game/testapi.js).
const noGLJS = "window.__csNoGL = true;"

// vclockJS is the virtual clock a lockstep page runs on (vclock.js).
//
//go:embed vclock.js
var vclockJS string

// visualShots: sim/nightly-shots.json's scenarios, under -shots visual (shots.go).
var visualShots map[string]bool

var (
	dir      = flag.String("scenarios", "sim/scenarios", "scenario directory")
	outDir   = flag.String("out", "out/snapshots", "output directory")
	webDir   = flag.String("dev", "web", "serve the client from this directory (empty = embedded copy)")
	mapsDir  = flag.String("maps-dir", "sim/maps", "custom maps for the server (--maps-dir): de_hello_world, the example")
	netCodec = flag.String("net-codec", "delta", "the server's snapshot codec (--net-codec: delta, the binary's default, or json)")
	golden   = flag.String("golden", "sim/golden", "golden image directory for -diff / -update-golden")
	diff     = flag.Bool("diff", false, "compare snapshots with golden images and report differences")
	realtime = flag.Bool("realtime", false, "run every scenario on wall time (no lockstep), as before")
	// A lockstep run must play the same on a slow machine: -cpu-throttle 6 proves it (CI runs the smoke set so).
	cpuThrottle  = flag.Float64("cpu-throttle", 1, "slow every page's CPU down this many times (Chrome Emulation.setCPUThrottlingRate)")
	advisory     = flag.Bool("diff-advisory", false, "with -diff: list differing scenarios (job summary) without failing them")
	update       = flag.Bool("update-golden", false, "copy this run's snapshots into the golden directory")
	list         = flag.Bool("list", false, "list scenarios and exit")
	width        = flag.Int("width", 1280, "viewport width")
	height       = flag.Int("height", 720, "viewport height")
	tolerant     = flag.Float64("tolerance", 0.01, "max fraction of differing pixels for -diff")
	cases        = flag.Bool("cases", false, "run sim/cases in lockstep end to end instead of the scenarios (args: case names)")
	casesDir     = flag.String("cases-dir", "sim/cases", "case directory for -cases")
	shard        = flag.String("shard", "", "run only shard i/n of the scenarios (e.g. 1/2)")
	jobs         = flag.Int("j", 4, "parallel workers (each: its own server and browser); realtime scenarios still run one at a time")
	slowStep     = flag.Duration("slow-step", 2*time.Second, "log every scenario step that takes longer than this (wall time)")
	noShots      = flag.Bool("no-shots", false, "snapshot steps write only the JSON state (no GPU draw, no PNG); a failed step still gets its fail-<client>.png (CI)")
	traceDir     = flag.String("trace", "", "with -cases: write each case's per-tick server state to DIR/<case>.jsonl (compare runs: lockstep must repeat bit for bit)")
	matrixOut    = flag.String("matrix", "", "with -cases: also write the registry coverage matrix (markdown) here")
	caseOut      = flag.String("case-results", "", "with -cases: write this run's results and the live registry (JSON) here, for -cases-merge (a CI shard's part)")
	gpuMode      = flag.String("gpu", "swiftshader", "the browsers' GPU: swiftshader (software, deterministic: CI, golden images) or hw (this machine's GPU via ANGLE/Vulkan; a page that gets a software adapter fails; run -j 1)")
	perfFrames   = flag.Int("perf-frames", 0, "the perf benches' short profile (the nightly): every bench/profile call draws at most this many frames, and an expectation of a profile's frame count expects that many (perf.go); 0: as written")
	shotsMode    = flag.String("shots", "all", "which scenarios' snapshots draw a PNG: all, or visual (the nightly: those with a lum check, a draw step, a renderer of their own or listed in sim/nightly-shots.json; the rest write only the JSON, as -no-shots; shots.go)")
	wallCap      = flag.Duration("wall", 10*time.Minute, "the whole run's wall-time cap: past it every browser is closed and the run fails (exit 124). A verification run aims at 2-3 min; 10 is the hard cap (TESTING.md): split a suite that needs more, don't raise it. 0: none")
	except       = flag.String("except", "", "leave out these scenarios (space-separated), when none are given as args (the nightly: the gate's smoke set, which every commit runs)")
	gpuScale     = flag.Float64("gpu-pixel-scale", 0, "-pixel-scale for the scenarios with a renderer of their own (WebGPU, the ray tracer; the nightly: 0.25); 0: -pixel-scale")
	skipFile     = flag.String("skip", "", "leave out the scenarios this JSON file names (name: reason), when none are given as args (the nightly: sim/nightly-skip.json; shots.go)")
	pixelScale   = flag.Float64("pixel-scale", 1, "the pages' device pixel ratio (the nightly: 0.5, a quarter of the pixels for SwiftShader to draw); a scenario with a lum check keeps 1 (shots.go)")
	gpuWeight    = flag.Float64("gpu-weight", gpuShardWeight, "with -shard: a WebGPU or ray-traced scenario's seconds weigh this many times in the split (default: fitted to the gate's WebGL timings; the nightly, on its own timings measured alone: as -serial-weight)")
	serialWeight = flag.Float64("serial-weight", 1, "with -shard: a realtime or heavy (callTimeout) scenario's seconds weigh this many times in the split: they run one at a time, the lockstep ones -j at a time (the nightly: 3.3, as a WebGPU one's 4.3 over WebGL's)")
	shardCaps    = flag.String("shard-caps", "", "with -shard i/n: each shard's capacity, comma-separated (default 1 each): a shard of 0.3 gets ~0.3 of a full one's share (CI: the fifth sim shard also runs the throttled set)")
	timingsCache = flag.String("timings-cache", "", "with -shard: seconds per scenario over sim/timings.json for the split (CI: the latest main run's, from the cache the ci job saves); and the previous timings for -timings-merge")
	timingsMerge = flag.String("timings-merge", "", "write the next run's timings here: -timings-cache's (if any) merged with the shards' timings.json files given as args (each scenario's mean); fails if a scenario ran in two shards or one of -expect in none")
	expectNames  = flag.String("expect", "", "with -timings-merge: the scenarios the shards were to run (space-separated)")
	casesMerge   = flag.Bool("cases-merge", false, "check the action registry over the -case-results files given as args (every e2e case must be in exactly one), as a whole -cases run does at its end")
)

func main() {
	flag.Parse()
	log.SetFlags(0)
	// Ctrl-C or a CI cancel's SIGTERM: end every browser (its whole process
	// group and its user-data-dir) before exiting; Chrome never outlives the
	// harness (tk_680ac905; a SIGKILL is chromeproc_linux.go's watchdog).
	sigs := make(chan os.Signal, 1)
	signal.Notify(sigs, os.Interrupt, syscall.SIGTERM)
	go func() {
		s := <-sigs
		log.Printf("%v: closing every browser", s)
		endAllBrowsers()
		os.Exit(128 + int(s.(syscall.Signal)))
	}()
	if *wallCap > 0 {
		cap := *wallCap
		time.AfterFunc(cap, func() { // wall: the run's hang/runaway cap (-wall), never a game-time step
			log.Printf("FAIL: the run passed -wall %v: closing every browser (a verification run aims at 2-3 min, 10 the cap: split it; TESTING.md)", cap)
			endAllBrowsers()
			os.Exit(124)
		})
	}
	if *gpuMode != "swiftshader" && *gpuMode != "hw" {
		log.Fatalf("-gpu %q: want swiftshader or hw", *gpuMode)
	}
	switch *shotsMode {
	case "all":
	case "visual":
		l, err := loadVisualList(*dir)
		if err != nil {
			log.Fatalf("-shots visual: %v", err)
		}
		visualShots = l
	default:
		log.Fatalf("-shots %q: want all or visual", *shotsMode)
	}
	names, err := scenarioNames()
	if err != nil {
		log.Fatal(err)
	}
	if *list {
		for _, n := range names {
			sc, _ := loadScenario(n)
			fmt.Printf("%-24s %s\n", n, sc.Description)
		}
		return
	}
	if flag.NArg() > 0 {
		names = flag.Args()
	} else if *skipFile != "" {
		skip, err := loadSkipList(*skipFile, *dir)
		if err != nil {
			log.Fatalf("-skip: %v", err)
		}
		names = without(names, skip)
		log.Printf("skipped (%s): %d scenarios", *skipFile, len(skip))
	}
	if flag.NArg() == 0 && *except != "" {
		ex := map[string]string{}
		for _, n := range strings.Fields(*except) {
			ex[n] = "-except"
		}
		names = without(names, ex)
		log.Printf("left out (-except): %d scenarios", len(ex))
	}
	if *shard != "" { // "i/n": shard i of n (1-based) by sim/timings.json, for parallel CI jobs (shard.go)
		var i, n int
		if _, err := fmt.Sscanf(*shard, "%d/%d", &i, &n); err != nil || i < 1 || i > n {
			log.Fatalf("-shard %q: want i/n with 1 <= i <= n", *shard)
		}
		if *cases { // the cases by sim/case-timings.json (seconds per case, the same balancing)
			all, _ := e2eCases(flag.Args())
			names = shardOf(all, i, n, loadTimings(filepath.Join(filepath.Dir(*casesDir), "case-timings.json")))
			log.Printf("cases shard %d/%d: %s", i, n, strings.Join(names, " "))
		} else {
			secs, src := timingsFor(filepath.Join(filepath.Dir(*dir), "timings.json"), *timingsCache)
			var caps []float64
			for _, f := range strings.Split(*shardCaps, ",") {
				if v, err := strconv.ParseFloat(strings.TrimSpace(f), 64); err == nil {
					caps = append(caps, v)
				} else if strings.TrimSpace(f) != "" {
					log.Fatalf("-shard-caps %q: want numbers, comma-separated", *shardCaps)
				}
			}
			names = shardOfCaps(names, i, n, weighScenariosSerial(*dir, names, secs, *serialWeight, *gpuWeight), caps)
			log.Printf("shard %d/%d (timings: %s): %s", i, n, src, strings.Join(names, " "))
		}
	}

	if *timingsMerge != "" {
		prev := map[string]float64{}
		if *timingsCache != "" {
			prev = loadTimings(*timingsCache)
		}
		var parts []map[string]float64
		for _, f := range flag.Args() {
			parts = append(parts, loadTimings(f))
		}
		merged, problems := mergeTimings(prev, parts, strings.Fields(*expectNames))
		for _, p := range problems {
			log.Printf("FAIL timings merge: %s", p)
		}
		if b, err := json.MarshalIndent(merged, "", "  "); err == nil {
			_ = os.WriteFile(*timingsMerge, append(b, '\n'), 0o644)
		}
		log.Printf("timings merge: %d scenarios from %d parts over %d previous -> %s", len(merged), len(parts), len(prev), *timingsMerge)
		if len(problems) > 0 {
			os.Exit(1)
		}
		return
	}
	if *casesMerge {
		res, reg, byName, problems := mergeCaseResults(flag.Args())
		failed := len(problems) > 0
		for _, p := range problems {
			log.Printf("FAIL merge: %s", p)
		}
		for _, r := range res {
			failed = failed || len(r.Fails) > 0
		}
		matrix, missing := registryMatrix(reg, res, byName)
		if len(missing) > 0 {
			log.Printf("FAIL registry: %d entries have no passing lockstep case (and no exemption in sim/registry-exempt.json): %s", len(missing), strings.Join(missing, " "))
			failed = true
		}
		writeCaseSummary(res, matrix)
		if *matrixOut != "" {
			_ = os.WriteFile(*matrixOut, []byte(matrix), 0o644)
		}
		if r := failRecap(res); r != "" {
			log.Print(r)
		}
		log.Printf("cases merge: %d cases from %d parts, %d registry entries", len(res), flag.NArg(), len(reg.entries()))
		if failed {
			os.Exit(1)
		}
		return
	}

	if *cases {
		sel := flag.Args()
		if *shard != "" {
			sel = names
		}
		res, reg, byName := runCases(sel, *jobs)
		failed := false
		took := map[string]float64{}
		for _, r := range res {
			failed = failed || len(r.Fails) > 0
			took[r.Name] = r.Took.Seconds()
		}
		_ = os.MkdirAll(*outDir, 0o755)
		writeTimings(filepath.Join(*outDir, "case-timings.json"), took) // refreshes sim/case-timings.json (the shards' balance)
		if *caseOut != "" {
			writeCaseResults(*caseOut, reg, res)
		}
		matrix := ""
		if flag.NArg() == 0 && *shard == "" { // the registry check needs every case (a shard's part: -cases-merge)
			var missing []string
			matrix, missing = registryMatrix(reg, res, byName)
			if len(missing) > 0 {
				log.Printf("FAIL registry: %d entries have no passing lockstep case (and no exemption in sim/registry-exempt.json): %s", len(missing), strings.Join(missing, " "))
				failed = true
			}
		}
		writeCaseSummary(res, matrix)
		if *matrixOut != "" {
			_ = os.WriteFile(*matrixOut, []byte(matrix), 0o644)
		}
		if r := failRecap(res); r != "" {
			log.Print(r) // last, so a run's tail says which case failed and why
		}
		if failed {
			os.Exit(1)
		}
		return
	}
	failed, took := runScenarios(names, *jobs)
	writeTimings(filepath.Join(*outDir, "timings.json"), took) // refreshes sim/timings.json (see shard.go)
	writeIndex()
	log.Printf("snapshots: %s", filepath.Join(*outDir, "index.html"))
	if *diff && *advisory {
		md := "### Golden image diff (vs the previous nightly)\n\n"
		sort.Strings(goldenDiffs)
		if len(goldenDiffs) == 0 {
			md += "No scenario's snapshots differ beyond the tolerance.\n"
		}
		for _, d := range goldenDiffs {
			md += "- " + d + "\n"
			log.Printf("golden differs: %s", d)
		}
		if f := os.Getenv("GITHUB_STEP_SUMMARY"); f != "" {
			if fh, err := os.OpenFile(f, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o644); err == nil {
				fh.WriteString(md)
				fh.Close()
			}
		}
	}
	if failed > 0 {
		os.Exit(1)
	}
}

func scenarioNames() ([]string, error) {
	files, err := filepath.Glob(filepath.Join(*dir, "*.json"))
	if err != nil {
		return nil, err
	}
	var names []string
	for _, f := range files {
		names = append(names, strings.TrimSuffix(filepath.Base(f), ".json"))
	}
	sort.Strings(names)
	return names, nil
}

func loadScenario(name string) (*Scenario, error) {
	b, err := os.ReadFile(filepath.Join(*dir, name+".json"))
	if err != nil {
		return nil, err
	}
	var sc Scenario
	if err := json.Unmarshal(b, &sc); err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	if sc.CallTimeout > 0 && sc.CallTimeoutReason == "" {
		return nil, fmt.Errorf("%s: callTimeout needs a callTimeoutReason", name)
	}
	return &sc, nil
}

// startServer runs the real game server in-process, in test mode, on a free port.
func startServer() (string, *app.App, func(), error) {
	// Every round recorded, as in prod (internal/game tv.go), into a directory
	// of its own, deleted with the server.
	replays, err := os.MkdirTemp("", "counterslop-sim-replays-")
	if err != nil {
		return "", nil, nil, err
	}
	// The custom maps: a copy of -maps-dir, so a case's map_save writes there, not into the repo.
	mapsCopy, err := os.MkdirTemp("", "counterslop-sim-maps-")
	if err != nil {
		return "", nil, nil, err
	}
	if files, _ := filepath.Glob(filepath.Join(*mapsDir, "*.json")); len(files) > 0 {
		for _, f := range files {
			b, err := os.ReadFile(f)
			if err != nil {
				return "", nil, nil, err
			}
			if err := os.WriteFile(filepath.Join(mapsCopy, filepath.Base(f)), b, 0o644); err != nil {
				return "", nil, nil, err
			}
		}
	}
	a, err := app.New(app.Options{Version: "sim", Dev: *webDir, Test: true, Bots: 0, NetCodec: *netCodec, ReplayDir: replays, ReplayMaxMB: 64, MapsDir: mapsCopy,
		// A realtime page under software GL can block for seconds a frame (perf-lights on
		// gs_megabyte: ~8 s on a loaded runner) and send nothing: past the default 15 s the
		// server dropped it and a changelevel sent meanwhile was lost. A hang guard, not a pass.
		IdleTimeout: 2 * time.Minute})
	if err != nil {
		return "", nil, nil, err
	}
	stopSim := make(chan struct{})
	go a.Server.Run(stopSim)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", nil, nil, err
	}
	srv := &http.Server{Handler: a.Handler}
	go func() { _ = srv.Serve(ln) }()
	return "http://" + ln.Addr().String(), a, func() { close(stopSim); _ = srv.Close(); _ = os.RemoveAll(replays); _ = os.RemoveAll(mapsCopy) }, nil
}

// runScenarios runs the scenarios on j workers, each with its own server and
// browser (reused from one scenario to the next: a fresh browser context per
// page, the world reset in between). Realtime scenarios (wall time: pacing,
// audio, fake lag) run last, one at a time, so no other scenario loads the
// machine under them. A scenario's log is printed in one piece when it ends.
// Returns how many failed and each one's wall time.
func runScenarios(names []string, j int) (failed int, took map[string]float64) {
	lock, alone, real, gpu := phases(names, *realtime)
	took = map[string]float64{}
	var mu sync.Mutex
	work := func(list []string, j int, soft bool, flags ...string) {
		next := make(chan string)
		var wg sync.WaitGroup
		for range max(1, min(j, len(list))) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				base, a, stop, err := startServer()
				if err != nil {
					log.Fatal(err)
				}
				defer stop()
				srv := a.Server
				var b *browser
				defer func() {
					if b != nil {
						b.close()
					}
				}()
				for n := range next {
					var buf strings.Builder
					lg := log.New(&buf, "", 0)
					t0 := time.Now() // wall: reports how long a scenario took
					if b == nil {
						if b, err = launchBrowser(*width, *height, soft, flags...); err != nil {
							log.Fatal(err)
						}
					}
					// The last scenario's pages are closed, but their sockets close on
					// their own time: its alice could still be leaving when this one's
					// alice joins (name-tags failed so in CI, after team-cap).
					err := waitServerEmpty(srv, 10*time.Second)
					if err == nil {
						resetWorld(srv, lockstepFor(n)) // no state leaks from the scenario before (map, bots, cvars, items)
						err = run(base, a, b, n, lg)
					}
					if err != nil {
						lg.Printf("FAIL %s: %v", n, err)
						b.close() // a failed scenario may leave the browser in any state: the next one gets a new one
						b = nil
					}
					mu.Lock()
					took[n] = time.Since(t0).Seconds() // wall: report
					// Each as it ends: a shard its job's timeout cuts short still
					// reports what it ran (the nightly's split learns from it).
					_ = os.MkdirAll(*outDir, 0o755)
					writeTimings(filepath.Join(*outDir, "timings.json"), map[string]float64{n: took[n]})
					if err != nil {
						failed++
					}
					log.Print(strings.TrimSuffix(buf.String(), "\n"))
					mu.Unlock()
				}
			}()
		}
		for _, n := range list {
			next <- n
		}
		close(next)
		wg.Wait()
	}
	work(lock, j, true, gpuFlags(*gpuMode, false)...)  // nothing drawn unless asked: software compositing (launchBrowser)
	work(alone, 1, true, gpuFlags(*gpuMode, false)...) // heavy (callTimeout): one at a time
	work(real, 1, false, gpuFlags(*gpuMode, false)...) // drawing every frame: GPU compositing
	work(gpu, 1, false, gpuFlags(*gpuMode, true)...)   // renderer "webgpu": a browser of their own, GPU compositing (software compositing shows no WebGPU canvas)
	return failed, took
}

// phases splits the scenarios by how they run: lock (lockstep, j at a time),
// alone (lockstep, heavy: "callTimeout", one at a time) and real (wall time,
// one at a time). A scenario that doesn't load runs in lock and fails there.
func phases(names []string, allRealtime bool) (lock, alone, real, gpu []string) {
	for _, n := range names {
		sc, err := loadScenario(n)
		switch {
		case err == nil && (sc.Renderer == "webgpu" || sc.Renderer == "pathtrace" || sc.Renderer == "default"):
			gpu = append(gpu, n)
		case err == nil && (sc.Realtime || allRealtime):
			real = append(real, n)
		case err == nil && sc.CallTimeout > 0:
			alone = append(alone, n)
		default:
			lock = append(lock, n)
		}
	}
	return lock, alone, real, gpu
}

// waitServerEmpty waits until no client is connected to srv (bots aside).
// resetWorld resets the server for the next scenario (srv.ResetWorld: tick 0, the
// map, bots, cvars, items), lockstep: the scenario runs in lockstep. Lockstep goes
// on first: the movers run on the server's tick (moverClock), and Run's ticker
// ticking in wall time while the scenario boots (its output dir, browser context,
// pages) put them ahead by however long that took (10-27 ticks on a CI runner).
// run's newLockstep finds it on and leaves it so; its stop turns it off again.
func resetWorld(srv *game.Server, lockstep bool) {
	if lockstep {
		srv.SetLockstep(true)
	}
	srv.ResetWorld()
}

// lockstepFor: whether scenario name runs in lockstep (not realtime; true if it can't be read:
// run reports that).
func lockstepFor(name string) bool {
	sc, err := loadScenario(name)
	return (err != nil || !sc.Realtime) && !*realtime
}

func waitServerEmpty(srv *game.Server, timeout time.Duration) error {
	deadline := time.Now().Add(timeout) // wall: hang guard
	for srv.Connected() > 0 {
		if time.Now().After(deadline) { // wall: hang guard
			return fmt.Errorf("%d clients never left the server", srv.Connected())
		}
		time.Sleep(5 * time.Millisecond) // wall: polls (sockets close on their own time)
	}
	return nil
}

func run(base string, a *app.App, b *browser, name string, log *log.Logger) (err error) {
	srv := a.Server
	sc, err := loadScenario(name)
	if err != nil {
		return err
	}
	if *perfFrames > 0 {
		shortProfile(sc, *perfFrames)
	}
	shots := shotsFor(name, sc, *shotsMode, visualShots)
	if sc.CallTimeout > 0 {
		b.callTimeout = time.Duration(sc.CallTimeout) * time.Second // wall: hang guard (callTimeoutReason)
		defer func() { b.callTimeout = 0 }()
	}
	out := filepath.Join(*outDir, name)
	_ = os.RemoveAll(out)
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	log.Printf("== %s: %s", name, sc.Description)

	if sc.AdminPassword != "" {
		srv.SetAdminPassword(sc.AdminPassword)
		defer srv.SetAdminPassword("")
	}
	lockstepOn := !sc.Realtime && !*realtime
	init := pageInitFor(lockstepOn, *cpuThrottle)
	init.touch = sc.Touch
	init.scale = pixelScaleFor(sc, *pixelScale)
	if sc.Renderer != "" && *gpuScale > 0 && !keepsHalf[name] {
		init.scale = *gpuScale
	}
	if err := checkRendererClients(*sc); err != nil {
		return err
	}
	pages := map[string]*page{}
	// Lockstep from before the first page boots: a lockstep page's keepalive
	// runs on its virtual clock, stopped while the others boot, and outside
	// lockstep the server drops a client silent for 15 s of wall time (on a
	// loaded machine the first page was dropped before the last one booted).
	ls := newLockstep(srv, pages, sc.Clients, lockstepOn)
	defer ls.stop()
	// One at a time, in client order: a page connects as it boots, and the
	// server's IDs (which decide ties: the latest joiner moved to spectators,
	// push-outs) follow connect order. Booted at once, they varied run to run.
	pageBase := base
	if sc.Insecure {
		pageBase = strings.Replace(base, "127.0.0.1", insecureHost, 1)
	}
	for _, c := range sc.Clients {
		ci := init
		ci.scripts = append(append([]string(nil), init.scripts...), pinRenderer(rendererFor(*sc, c))...)
		p, err := b.newPage(pageBase+"/?test=1", *width, *height, ci)
		if err != nil {
			return err
		}
		pages[c] = p
		defer p.dispose()
		if err := waitFor(p, "!!window.__cs && !!window.cs && window.cs.net?.open"); err != nil {
			return fmt.Errorf("%s: client didn't start: %w (logs: %v)", c, err, b.takeLogs(p.session))
		}
		var gi gpuInfo
		if err := p.eval("__cs.gpuInfo()", &gi); err != nil {
			return fmt.Errorf("%s: gpuInfo: %w", c, err)
		}
		line, err := checkGPU(*gpuMode, gi)
		log.Printf("   %s: %s", c, line)
		if err != nil {
			return fmt.Errorf("%s: %w", c, err)
		}
	}
	targets := func(who string, list []string) []string {
		if len(list) > 0 {
			return list
		}
		if who == "" || who == "*" {
			return sc.Clients
		}
		return []string{who}
	}

	shot := 0
	// per client: named luminances (lumCheck.Name)
	lumSeen := map[string]map[string]float64{}
	defer func() { // a failed step: every client's state at that moment, as fail-<client>.png/.json
		if err != nil {
			for _, c := range sc.Clients {
				if id := ls.id[c]; id != "" { // the server's view of that player (CaseState)
					b, _ := json.MarshalIndent(srv.CaseState(id), "", " ")
					_ = os.WriteFile(filepath.Join(out, "fail-"+c+"-server.json"), b, 0o644)
				}
				var ctl json.RawMessage
				if pages[c].eval("JSON.stringify(__cs.shotDebug())", &ctl) == nil {
					_ = os.WriteFile(filepath.Join(out, "fail-"+c+"-testctl.json"), ctl, 0o644)
				}
				if e := snapshot(pages[c], filepath.Join(out, "fail-"+c), base, true); e != nil {
					log.Printf("   fail-%s: %v", c, e)
				}
			}
		}
	}()
	for i, st := range sc.Steps {
		t0 := time.Now() // wall: reports slow steps (-slow-step)
		switch {
		case st.Join:
			for _, c := range sc.Clients {
				if err := ls.call(c, "join", []byte(fmt.Sprintf("[%q]", c))); err != nil {
					return fmt.Errorf("step %d join %s: %w", i, c, err)
				}
			}
		case st.Call != "":
			if st.Args == nil {
				st.Args = []any{}
			}
			args, _ := json.Marshal(st.Args)
			for _, c := range targets(st.Client, nil) {
				if err := ls.call(c, st.Call, args); err != nil {
					return fmt.Errorf("step %d %s %s: %w", i, c, st.Call, err)
				}
			}
		case st.Step > 0:
			if err := ls.step(st.Step); err != nil {
				return fmt.Errorf("step %d: %w", i, err)
			}
		case st.Wait > 0:
			if err := ls.wait(st.Wait); err != nil {
				return fmt.Errorf("step %d (wait): %w", i, err)
			}
		case len(st.Click) == 2:
			for _, c := range targets(st.Client, nil) {
				if err := pages[c].click(st.Click[0], st.Click[1]); err != nil {
					return fmt.Errorf("step %d click %s: %w", i, c, err)
				}
			}
		case len(st.Touch) > 0 || len(st.TouchUp) > 0 || st.TouchOn != "":
			for _, c := range targets(st.Client, nil) {
				var err error
				switch {
				case st.TouchOn != "":
					err = pages[c].touchOn(st.TouchOn)
				case len(st.Touch) > 0:
					err = pages[c].touch(st.Touch)
				default:
					err = pages[c].touchUp(st.TouchUp)
				}
				if err != nil {
					return fmt.Errorf("step %d touch %s: %w", i, c, err)
				}
			}
		case len(st.Keys) > 0 || st.Drag != "" || st.RightClick != "" || st.ClickOn != "":
			for _, c := range targets(st.Client, nil) {
				var err error
				switch {
				case len(st.Keys) > 0:
					err = pages[c].keys(st.Keys)
				case st.Drag != "":
					err = pages[c].drag(st.Drag)
				case st.ClickOn != "":
					err = pages[c].clickOn(st.ClickOn)
				default:
					err = pages[c].rightClick(st.RightClick)
				}
				if err != nil {
					return fmt.Errorf("step %d input %s: %w", i, c, err)
				}
			}
		case st.Reload:
			for _, c := range targets(st.Client, nil) {
				if err := pages[c].reload(); err != nil {
					return fmt.Errorf("step %d reload %s: %w", i, c, err)
				}
			}
		case st.Replay > 0:
			files, err := newestReplays(srv.ReplayDir(), st.Replay)
			if err != nil {
				return fmt.Errorf("step %d replay: %w", i, err)
			}
			args, _ := json.Marshal([]any{files})
			for _, c := range targets(st.Client, nil) {
				if err := ls.call(c, "playReplay", args); err != nil {
					return fmt.Errorf("step %d replay %s: %w", i, c, err)
				}
			}
		case st.HeapProfile != "":
			for _, c := range targets(st.Client, nil) {
				if err := pages[c].heapProfile(st.HeapProfile, filepath.Join(out, "heap-"+c+".txt")); err != nil {
					return fmt.Errorf("step %d heapProfile %s: %w", i, c, err)
				}
			}
		case st.CPUProfile != "":
			for _, c := range targets(st.Client, nil) {
				if err := pages[c].cpuProfile(st.CPUProfile, filepath.Join(out, "cpu-"+c+".cpuprofile")); err != nil {
					return fmt.Errorf("step %d cpuProfile %s: %w", i, c, err)
				}
			}
		case len(st.Viewport) == 2 || len(st.Viewport) == 3:
			for _, c := range targets(st.Client, nil) {
				pages[c].angle = -1
				if len(st.Viewport) == 3 {
					pages[c].angle = st.Viewport[2]
				}
				if err := pages[c].resize(st.Viewport[0], st.Viewport[1]); err != nil {
					return fmt.Errorf("step %d viewport %s: %w", i, c, err)
				}
			}
		case st.Draw:
			if err := ls.each(func(_ int, c string) error {
				if !slices.Contains(targets(st.Client, st.Clients), c) {
					return nil
				}
				return pages[c].eval(fmt.Sprintf("__cs.draw({ bake: %v }).then(() => true)", st.Bake), nil)
			}); err != nil {
				return fmt.Errorf("step %d draw: %w", i, err)
			}
		case st.Redeploy != "":
			defer a.Redeploy(a.Build)
			a.Redeploy(st.Redeploy)
			cond := fmt.Sprintf(`!!window.__cs && !!window.cs && document.querySelector('meta[name="cs-build"]')?.content === %q`, st.Redeploy)
			for _, c := range targets(st.Client, nil) {
				if err := waitAdvancing(pages[c], cond); err != nil {
					return fmt.Errorf("step %d redeploy %s: no reload onto %s: %w", i, c, st.Redeploy, err)
				}
			}
		case st.HoldNav > 0:
			srv.HoldNav(st.HoldNav)
		case st.Snapshot != "":
			shot++
			for _, c := range targets(st.Client, st.Clients) {
				file := fmt.Sprintf("%02d-%s-%s", shot, st.Snapshot, c)
				lums := st.Lums
				if st.Lum != nil {
					lums = append([]lumCheck{*st.Lum}, lums...)
				}
				if err := snapshot(pages[c], filepath.Join(out, file), base, shots || len(lums) > 0); err != nil {
					return fmt.Errorf("snapshot %s: %w", file, err)
				}
				if shots || len(lums) > 0 {
					log.Printf("   %s.png", file)
				}
				for _, l := range lums {
					v, err := l.check(filepath.Join(out, file) + ".png")
					log.Printf("   %s: mean luminance %.3f in %v", file, v, l.Rect)
					if err == nil {
						if lumSeen[c] == nil {
							lumSeen[c] = map[string]float64{}
						}
						err = l.relate(v, lumSeen[c])
					}
					if err != nil {
						return fmt.Errorf("step %d snapshot %s: %w", i, file, err)
					}
				}
			}
		default:
			return fmt.Errorf("step %d does nothing: %+v", i, st)
		}
		if st.Call != "" || st.Join || len(st.Click) == 2 || len(st.Viewport) >= 2 || st.HeapProfile != "" || st.CPUProfile != "" || st.Replay > 0 || len(st.Keys) > 0 || st.Drag != "" || st.RightClick != "" || st.ClickOn != "" || len(st.Touch) > 0 || len(st.TouchUp) > 0 || st.TouchOn != "" {
			if err := ls.settle(); err != nil {
				return fmt.Errorf("step %d: %w", i, err)
			}
		}
		if d := time.Since(t0); d > *slowStep { // wall: report
			js, _ := json.Marshal(st)
			log.Printf("   slow step %d (%.1f s): %s", i, d.Seconds(), js)
		}
	}
	if fails := codecFails(pages, sc.Clients); len(fails) > 0 {
		return fmt.Errorf("snapshot codec: %s", strings.Join(fails, "; "))
	}
	writeProfiles(name, out, sc.Clients, pages, log)
	if *update || *diff {
		return goldenCheck(name, out, log)
	}
	return nil
}

// waitAdvancing is waitFor for something the page does on its own timers (a
// reconnect, a version check and reload after a redeploy): on a virtual clock
// (lockstep) it moves the page's clock straight to its next due timer, but
// only once the page is quiet (no socket connecting: that is real network
// work, waited for in real time as a hang guard). So the page's clock reaches
// the same time on every run, however fast the machine. Errors in between are
// the page navigating away.
func waitAdvancing(p *page, cond string) error {
	const next = `(() => { if (!window.__vclock) return -1; if (window.cs?.net?.connecting?.()) return -2;
		const d = __vclock.nextDue(); return d === Infinity ? -3 : d; })()`
	for range 2000 {
		var ok bool
		if err := p.eval(cond, &ok); err == nil && ok {
			return nil
		}
		var d float64
		if err := p.eval(next, &d); err != nil || d < 0 {
			time.Sleep(10 * time.Millisecond) // wall: polls browser work (navigation, a socket connecting); hang guard 20 s
			continue
		}
		_ = p.eval(advanceJS(max(d, 0.1))+".then(() => true)", nil)
	}
	return fmt.Errorf("timed out waiting for %s", cond)
}

func waitFor(p *page, cond string) error {
	for range 200 {
		var ok bool
		if err := p.eval(cond, &ok); err == nil && ok {
			return nil
		}
		time.Sleep(50 * time.Millisecond) // wall: polls; hang guard 10 s
	}
	return fmt.Errorf("timed out waiting for %s", cond)
}

// snapshot runs one frame (no time passes), then writes a JSON with the
// client's state, the server's state and any page errors, and with png the
// frame drawn on the GPU as a PNG. Without png (-no-shots) nothing is drawn:
// the frame does all but the GPU work, as a lockstep step's frames do.
func snapshot(p *page, path, base string, png bool) error {
	var client any
	// A map still loading (its shader compiling in the background) is drawn first.
	js := "__cs.mapReady().then(() => __cs.step(1, 0))"
	if png {
		js = "window.__csNoGL ? __cs.draw() : " + js // lockstep pages draw only here
	}
	if err := p.eval(js, &client); err != nil {
		return err
	}
	var img []byte
	if png {
		var err error
		if img, err = p.screenshot(); err != nil {
			return err
		}
	}
	var server any
	if resp, err := http.Get(base + "/debug/state"); err == nil {
		_ = json.NewDecoder(resp.Body).Decode(&server)
		resp.Body.Close()
	}
	logs := p.b.takeLogs(p.session)
	state, _ := json.MarshalIndent(map[string]any{"client": client, "server": server, "errors": logs}, "", "  ")
	if png {
		if err := os.WriteFile(path+".png", img, 0o644); err != nil {
			return err
		}
	}
	if err := os.WriteFile(path+".json", state, 0o644); err != nil {
		return err
	}
	// An uncaught page exception fails the scenario (CI gates deploys on this).
	for _, l := range logs {
		if strings.HasPrefix(l, "exception:") {
			return fmt.Errorf("page exception: %s", l)
		}
	}
	return nil
}

// writeIndex makes a contact sheet of every scenario's latest snapshots.
func writeIndex() {
	dirs, _ := os.ReadDir(*outDir)
	var sb strings.Builder
	sb.WriteString(`<!doctype html><meta charset="utf-8"><title>Sim Snapshots</title>
<style>body{background:#111;color:#eee;font:14px system-ui;margin:16px}h2{color:#8bff4f;margin:24px 0 8px}
.g{display:flex;flex-wrap:wrap;gap:12px}figure{margin:0;max-width:min(640px,100%)}img{width:100%;border:1px solid #333}
figcaption{font:12px ui-monospace,monospace;opacity:.8}a{color:#7cc4ff}</style><h1>counterslop sim snapshots</h1>`)
	for _, d := range dirs {
		if !d.IsDir() {
			continue
		}
		pngs, _ := filepath.Glob(filepath.Join(*outDir, d.Name(), "*.png"))
		sort.Strings(pngs)
		fmt.Fprintf(&sb, "<h2>%s</h2><div class=g>", html.EscapeString(d.Name()))
		for _, p := range pngs {
			rel := filepath.Join(d.Name(), filepath.Base(p))
			js := strings.TrimSuffix(rel, ".png") + ".json"
			fmt.Fprintf(&sb, `<figure><img src="%s" loading="lazy"><figcaption>%s · <a href="%s">state</a></figcaption></figure>`,
				html.EscapeString(rel), html.EscapeString(filepath.Base(p)), html.EscapeString(js))
		}
		sb.WriteString("</div>")
	}
	_ = os.WriteFile(filepath.Join(*outDir, "index.html"), []byte(sb.String()), 0o644)
}

// failRecap is one line naming every failed case with its first failure
// (cut to 300 characters), or "" when none failed. A FAIL registry line only
// lists the uncovered commands; this says which case didn't pass and why.
func failRecap(res []caseResult) string {
	var parts []string
	for _, r := range res {
		if len(r.Fails) == 0 {
			continue
		}
		first := r.Fails[0]
		if len(first) > 300 {
			first = first[:300] + "..."
		}
		parts = append(parts, fmt.Sprintf("%s (%s): %s", r.Name, r.Took.Round(time.Millisecond), first))
	}
	if len(parts) == 0 {
		return ""
	}
	return fmt.Sprintf("FAILED %d case(s): %s", len(parts), strings.Join(parts, " | "))
}

// pageInitFor: a lockstep page runs its clocks and timers on game time
// (vclock.js); a realtime one never does.
// rendererJS: a page script that sets r_renderer in the saved settings before the
// game reads them (the cvar applies on load).
func rendererJS(r string) string {
	return fmt.Sprintf(`try { const k = "cs.settings", s = JSON.parse(localStorage.getItem(k) || "{}"); s.r_renderer = %q; localStorage.setItem(k, JSON.stringify(s)); } catch {}`, r)
}

// rendererFor: the renderer client c runs in scenario sc (RendererClients: the
// others run WebGL).
func rendererFor(sc Scenario, c string) string {
	if len(sc.RendererClients) == 0 || slices.Contains(sc.RendererClients, c) {
		return sc.Renderer
	}
	return ""
}

// checkRendererClients: RendererClients names clients of the scenario, and only
// with a Renderer to run.
func checkRendererClients(sc Scenario) error {
	if len(sc.RendererClients) > 0 && sc.Renderer == "" {
		return errors.New("rendererClients without a renderer")
	}
	for _, c := range sc.RendererClients {
		if !slices.Contains(sc.Clients, c) {
			return fmt.Errorf("rendererClients: %q is not one of the clients %v", c, sc.Clients)
		}
	}
	return nil
}

// pinRenderer: the page scripts that pin r_renderer for a scenario's renderer
// (Scenario.Renderer): "" WebGL, "default" none (the game decides), else that one.
func pinRenderer(r string) []string {
	switch r {
	case "default":
		return nil
	case "":
		r = "webgl"
	}
	return []string{rendererJS(r)}
}

func pageInitFor(lockstep bool, throttle float64) pageInit {
	in := pageInit{throttle: throttle}
	if lockstep {
		in.scripts = []string{vclockJS, noGLJS}
	}
	// window.__csGpu: how this browser renders (-gpu: swiftshader or hw), for benches that size
	// themselves to it (testapi matProbe's soft). The page can't tell reliably: a realtime page's
	// WebGL reports no renderer name.
	in.scripts = append(in.scripts, fmt.Sprintf("window.__csGpu = %q;", *gpuMode))
	return in
}

// newestReplays: the newest n round files under dir (match directories and
// round numbers sort by name), oldest first, as [{name, b64}] for the page.
func newestReplays(dir string, n int) ([]map[string]string, error) {
	if dir == "" {
		return nil, fmt.Errorf("the server records no replays")
	}
	var paths []string
	err := filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(p, ".cstv.gz") {
			paths = append(paths, p)
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	sort.Strings(paths)
	if len(paths) == 0 {
		return nil, fmt.Errorf("no recorded rounds in %s yet (warmup isn't recorded)", dir)
	}
	paths = paths[max(0, len(paths)-n):]
	var out []map[string]string
	for _, p := range paths {
		b, err := os.ReadFile(p)
		if err != nil {
			return nil, err
		}
		out = append(out, map[string]string{"name": filepath.Base(p), "b64": base64.StdEncoding.EncodeToString(b)})
	}
	return out, nil
}
