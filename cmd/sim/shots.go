package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

// The nightly's shots (-shots visual, -pixel-scale): under SwiftShader on a
// 4-core runner one frame of a map costs ~1-5 s, and a snapshot is a frame,
// so drawing every scenario's shots at full size was ~80% of the nightly's
// sim time (tk_45809c54). The scenarios whose subject is how something looks
// keep their shots (the golden diff covers them); the ones that assert state
// only write the JSON, as the gate does. Lum checks draw either way.

// visualList: sim/nightly-shots.json, the scenarios that look at something
// without a lum check, draw step or renderer of their own (maps, shadows, HUD
// layouts): they keep their shots under -shots visual.
type visualList struct {
	Why       string   `json:"why"`
	Scenarios []string `json:"scenarios"`
}

func loadVisualList(dir string) (map[string]bool, error) {
	b, err := os.ReadFile(filepath.Join(filepath.Dir(dir), "nightly-shots.json"))
	if err != nil {
		return nil, err
	}
	var l visualList
	if err := json.Unmarshal(b, &l); err != nil {
		return nil, fmt.Errorf("nightly-shots.json: %w", err)
	}
	m := map[string]bool{}
	for _, n := range l.Scenarios {
		if _, err := os.Stat(filepath.Join(dir, n+".json")); err != nil {
			return nil, fmt.Errorf("nightly-shots.json lists %s: no such scenario", n)
		}
		m[n] = true
	}
	return m, nil
}

// hasLum: a snapshot of the scenario checks the picture's brightness.
func hasLum(sc *Scenario) bool {
	for _, st := range sc.Steps {
		if st.Lum != nil || len(st.Lums) > 0 {
			return true
		}
	}
	return false
}

// visualScenario: the scenario asserts or looks at pictures: a lum check, a
// drawn frame's gfx stats, a renderer of its own (WebGPU, the ray tracer, the
// default), or listed in sim/nightly-shots.json.
func visualScenario(name string, sc *Scenario, listed map[string]bool) bool {
	if listed[name] || sc.Renderer != "" || hasLum(sc) {
		return true
	}
	for _, st := range sc.Steps {
		if st.Draw {
			return true
		}
	}
	return false
}

// shotsFor: whether the scenario's snapshots draw and write a PNG (-no-shots,
// -shots).
func shotsFor(name string, sc *Scenario, mode string, listed map[string]bool) bool {
	if *noShots {
		return false
	}
	return mode != "visual" || visualScenario(name, sc, listed)
}

// pixelScaleFor: the device pixel ratio the scenario's pages get. -pixel-scale
// below 1 draws fewer pixels (SwiftShader's cost goes with them), lum checks
// included: a mean over a rect given as fractions of the picture moves by
// thousandths at half the pixels (tk_45809c54: every lum scenario measured at
// both). At 1, a ray-traced lum shot of 1280x720 on a CI runner took 16-46 s
// and some went past the 60 s CDP guard (Page.captureScreenshot waits for the
// GPU to finish the frame that draw only queued).
func pixelScaleFor(sc *Scenario, scale float64) float64 {
	if scale <= 0 {
		return 1
	}
	return scale
}

// loadSkipList: a -skip file, {"scenario": "why it is left out", ...}. Every
// name must be a scenario and every reason given.
func loadSkipList(path, dir string) (map[string]string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m map[string]string
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	for n, why := range m {
		if _, err := os.Stat(filepath.Join(dir, n+".json")); err != nil {
			return nil, fmt.Errorf("%s lists %s: no such scenario", path, n)
		}
		if why == "" {
			return nil, fmt.Errorf("%s: %s needs a reason", path, n)
		}
	}
	return m, nil
}

// without: names minus the skipped ones, in order.
func without(names []string, skip map[string]string) []string {
	var out []string
	for _, n := range names {
		if _, ok := skip[n]; !ok {
			out = append(out, n)
		}
	}
	return out
}

// perfBench: a realtime WebGL scenario that profiles the renderer (profile,
// flashBench) and doesn't bench it on the wall clock (bench, sprayLoad: their
// frame times, asserted > 0, are 0 on game time). -perf-lockstep runs it in
// lockstep: no profile assert is about time (counts, labels, maps, frames),
// and on game time it skips the wall-clock waits and pacing (tk_45809c54).
func perfBench(sc *Scenario) bool {
	if !sc.Realtime || sc.Renderer != "" {
		return false
	}
	profiles := false
	for _, st := range sc.Steps {
		switch st.Call {
		case "bench", "sprayLoad":
			return false
		case "profile", "flashBench":
			profiles = true
		}
	}
	return profiles
}

// keepsHalf: scenarios with a renderer of their own whose lum checks don't
// hold at -gpu-pixel-scale 0.25; they keep -pixel-scale. Measured over the 9
// such nightly scenarios (tk_45809c54): every value moved by ~0.002 (median)
// except overlay-shadows-pathtrace's, by up to 0.23. Its decals and casings
// are a few pixels at 320x180, so its checks would pass without measuring them.
var keepsHalf = map[string]bool{"overlay-shadows-pathtrace": true}
