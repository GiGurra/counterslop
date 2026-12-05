package main

import (
	"encoding/json"
	"errors"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"regexp"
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

// TestDrawnNeedsADraw: a scenario that expects gfx.drawn (frames drawn on the
// GPU) draws one itself (a draw step, or a lum check's snapshot) before it.
// Under -no-shots or the nightly's -shots visual a plain snapshot draws
// nothing, so the expectation would see 0 (stunt-roads, tk_45809c54).
func TestDrawnNeedsADraw(t *testing.T) {
	files, _ := filepath.Glob("../../sim/scenarios/*.json")
	for _, f := range files {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var sc Scenario
		if err := json.Unmarshal(b, &sc); err != nil {
			t.Fatal(err)
		}
		drawn := sc.Renderer != "" // WebGPU / the ray tracer draw every frame
		for i, st := range sc.Steps {
			if st.Draw || st.Lum != nil || len(st.Lums) > 0 {
				drawn = true
			}
			if st.Call != "expectState" || drawn {
				continue
			}
			for _, a := range st.Args {
				if m, ok := a.(map[string]any); ok {
					if v, ok := m["gfx.drawn"]; ok && v != float64(0) { // 0: nothing drawn yet, asserted on purpose (anti-aliasing)
						t.Errorf("%s step %d expects gfx.drawn with no draw step before it", filepath.Base(f), i)
					}
				}
			}
		}
	}
}

// TestDescriptionsNoGoMatcher: no scenario description holds "<file>.go: ".
// cmd/sim logs "== name: description", and setup-go's problem matcher reads
// such a line as a Go error, so CI annotated a passing scenario as ##[error]
// (pk-bots, tk_45809c54).
func TestDescriptionsNoGoMatcher(t *testing.T) {
	re := regexp.MustCompile(`\S\.go: `)
	files, _ := filepath.Glob("../../sim/scenarios/*.json")
	for _, f := range files {
		var sc Scenario
		b, _ := os.ReadFile(f)
		if err := json.Unmarshal(b, &sc); err != nil {
			t.Fatal(err)
		}
		if m := re.FindString(sc.Description); m != "" {
			t.Errorf("%s: description has %q (write \".go, \" or \".go (\")", filepath.Base(f), m)
		}
	}
}
