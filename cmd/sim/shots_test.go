package main

import (
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestVisualScenario(t *testing.T) {
	listed := map[string]bool{"map-de_slop": true}
	for _, c := range []struct {
		name string
		sc   Scenario
		want bool
	}{
		{"console-help", Scenario{Steps: []Step{{Snapshot: "x"}}}, false},
		{"map-de_slop", Scenario{Steps: []Step{{Snapshot: "x"}}}, true},
		{"lum", Scenario{Steps: []Step{{Snapshot: "x", Lum: &lumCheck{}}}}, true},
		{"lums", Scenario{Steps: []Step{{Snapshot: "x", Lums: []lumCheck{{}}}}}, true},
		{"draw", Scenario{Steps: []Step{{Draw: true}}}, true},
		{"webgpu", Scenario{Renderer: "webgpu"}, true},
	} {
		if got := visualScenario(c.name, &c.sc, listed); got != c.want {
			t.Errorf("%s: visual %v, want %v", c.name, got, c.want)
		}
		if got := shotsFor(c.name, &c.sc, "visual", listed); got != c.want {
			t.Errorf("%s: -shots visual draws %v, want %v", c.name, got, c.want)
		}
		if !shotsFor(c.name, &c.sc, "all", listed) {
			t.Errorf("%s: -shots all must draw", c.name)
		}
	}
}

func TestPixelScaleFor(t *testing.T) {
	plain := &Scenario{Steps: []Step{{Snapshot: "x"}}}
	lum := &Scenario{Steps: []Step{{Snapshot: "x", Lum: &lumCheck{}}}}
	if got := pixelScaleFor(plain, 0.5); got != 0.5 {
		t.Errorf("plain at 0.5: %v", got)
	}
	if got := pixelScaleFor(lum, 0.5); got != 0.5 {
		t.Errorf("a lum check scales too, got %v", got)
	}
	if got := pixelScaleFor(plain, 0); got != 1 {
		t.Errorf("scale 0 is 1, got %v", got)
	}
	p := &page{scale: 0.5}
	if got := p.metrics(1280, 720)["deviceScaleFactor"]; got != 0.5 {
		t.Errorf("metrics deviceScaleFactor %v, want 0.5", got)
	}
	if got := (&page{}).metrics(1280, 720)["deviceScaleFactor"]; got != 1.0 {
		t.Errorf("default deviceScaleFactor %v, want 1", got)
	}
}

// TestNightlyShotsList: sim/nightly-shots.json names only scenarios that exist.
func TestNightlyShotsList(t *testing.T) {
	l, err := loadVisualList("../../sim/scenarios")
	if err != nil {
		t.Fatal(err)
	}
	if len(l) == 0 {
		t.Fatal("empty list")
	}
}

// TestPixelDiffSize: a shot at another size than its golden image (the
// nightly's -pixel-scale changed) is errShotSize, not a 100% difference.
func TestPixelDiffSize(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, w, h int) string {
		p := filepath.Join(dir, name)
		f, err := os.Create(p)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := png.Encode(f, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		return p
	}
	a, b, c := write("a.png", 4, 2), write("b.png", 8, 4), write("c.png", 4, 2)
	if _, err := pixelDiff(a, b); !errors.Is(err, errShotSize) {
		t.Errorf("sizes 4x2 vs 8x4: err %v, want errShotSize", err)
	}
	if frac, err := pixelDiff(a, c); err != nil || frac != 0 {
		t.Errorf("same size, same pixels: %v %v", frac, err)
	}
}

// TestNightlySkipList: sim/nightly-skip.json names scenarios that exist, each
// with a reason, and none of them is one the nightly's shots list keeps.
func TestNightlySkipList(t *testing.T) {
	skip, err := loadSkipList("../../sim/nightly-skip.json", "../../sim/scenarios")
	if err != nil {
		t.Fatal(err)
	}
	vis, err := loadVisualList("../../sim/scenarios")
	if err != nil {
		t.Fatal(err)
	}
	for n := range skip {
		if vis[n] {
			t.Errorf("%s is both skipped and listed for shots", n)
		}
	}
	if got := without([]string{"a", "b", "c"}, map[string]string{"b": "why"}); len(got) != 2 || got[0] != "a" || got[1] != "c" {
		t.Errorf("without: %v", got)
	}
}

// TestPerfBench: -perf-lockstep picks the realtime WebGL scenarios that bench
// the renderer, not the other realtime ones or a WebGPU bench.
func TestPerfBench(t *testing.T) {
	for _, c := range []struct {
		sc   Scenario
		want bool
	}{
		{Scenario{Realtime: true, Steps: []Step{{Call: "profile"}}}, true},
		{Scenario{Realtime: true, Steps: []Step{{Call: "flashBench"}}}, true},
		{Scenario{Realtime: true, Steps: []Step{{Call: "bench"}}}, false},                        // wall-clock frame times
		{Scenario{Realtime: true, Steps: []Step{{Call: "profile"}, {Call: "sprayLoad"}}}, false}, // ... in the same scenario
		{Scenario{Realtime: true, Steps: []Step{{Call: "rideDone"}}}, false},
		{Scenario{Steps: []Step{{Call: "profile"}}}, false},
		{Scenario{Realtime: true, Renderer: "webgpu", Steps: []Step{{Call: "profile"}}}, false},
	} {
		if got := perfBench(&c.sc); got != c.want {
			t.Errorf("%+v: perfBench %v, want %v", c.sc, got, c.want)
		}
	}
}

// TestKeepsHalf: keepsHalf names scenarios that exist and have their own renderer.
func TestKeepsHalf(t *testing.T) {
	was := *dir
	defer func() { *dir = was }()
	*dir = "../../sim/scenarios"
	for n := range keepsHalf {
		sc, err := loadScenario(n)
		if err != nil {
			t.Fatalf("%s: %v", n, err)
		}
		if sc.Renderer == "" {
			t.Errorf("%s has no renderer of its own: -gpu-pixel-scale never applies", n)
		}
	}
}
