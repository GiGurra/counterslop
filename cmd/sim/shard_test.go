package main

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// Shards by duration: every scenario runs in exactly one shard, and the
// slowest shard is no longer than the longest scenario or the even split
// allows (round-robin put two ~2 min scenarios in one shard).
func TestShardOfBalancesByDuration(t *testing.T) {
	names := []string{"a", "big1", "b", "big2", "c", "d", "big3", "e", "f", "unknown"}
	secs := map[string]float64{"a": 10, "b": 10, "c": 20, "d": 20, "e": 5, "f": 5, "big1": 150, "big2": 130, "big3": 120}
	const n = 4
	seen := map[string]int{}
	worst := 0.0
	for i := 1; i <= n; i++ {
		got := shardOf(names, i, n, secs)
		total := 0.0
		for _, s := range got {
			seen[s]++
			if d, ok := secs[s]; ok {
				total += d
			} else {
				total += defaultScenarioSecs
			}
		}
		worst = max(worst, total)
		if !slices.IsSortedFunc(got, func(x, y string) int { return slices.Index(names, x) - slices.Index(names, y) }) {
			t.Errorf("shard %d not in input order: %v", i, got)
		}
	}
	for _, s := range names {
		if seen[s] != 1 {
			t.Errorf("%s ran in %d shards", s, seen[s])
		}
	}
	if worst > 150 {
		t.Errorf("slowest shard %.0f s, want <= 150 (the longest scenario)", worst)
	}
	// Round-robin (the old split) put big1 and big3 together: 270 s.
}

// A WebGPU or ray-traced scenario's seconds weigh gpuShardWeight in the
// split: SwiftShader draws on every core, so a shard's wall time grows
// ~4.3x faster with them than with WebGL ones (fitted over CI's sim
// shards, tk_da7702b6). Two GPU and two WebGL scenarios of the same length
// go one of each to each of two shards; a missing timing is the default,
// weighed the same.
func TestShardWeighsGPUScenarios(t *testing.T) {
	dir := t.TempDir()
	write := func(name, renderer string) {
		b := `{"steps": []}`
		if renderer != "" {
			b = `{"renderer": "` + renderer + `", "steps": []}`
		}
		if err := os.WriteFile(filepath.Join(dir, name+".json"), []byte(b), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("gl1", "")
	write("gl2", "webgl")
	write("gpu1", "webgpu")
	write("pt1", "pathtrace")
	write("new", "webgpu")
	names := []string{"gl1", "gl2", "gpu1", "pt1"}
	secs := map[string]float64{"gl1": 40, "gl2": 40, "gpu1": 40, "pt1": 40}
	w := weighScenarios(dir, append(names, "new"), secs)
	if w["gpu1"] != 40*gpuShardWeight || w["pt1"] != 40*gpuShardWeight || w["gl1"] != 40 || w["gl2"] != 40 || w["new"] != defaultScenarioSecs*gpuShardWeight {
		t.Fatalf("weights %v", w)
	}
	for i := 1; i <= 2; i++ {
		gpu := 0
		for _, s := range shardOf(names, i, 2, w) {
			if s == "gpu1" || s == "pt1" {
				gpu++
			}
		}
		if gpu != 1 {
			t.Errorf("shard %d has %d of the GPU scenarios, want 1", i, gpu)
		}
	}
}

// The split's timings maintain themselves (tk_da7702b6): a run's shards
// read the latest main run's measured times (CI's cache) over the committed
// sim/timings.json; no cache file: the committed ones alone.
func TestTimingsForCacheOverCommitted(t *testing.T) {
	dir := t.TempDir()
	committed, cache := filepath.Join(dir, "timings.json"), filepath.Join(dir, "cache.json")
	if err := os.WriteFile(committed, []byte(`{"a": 10, "b": 20}`), 0o644); err != nil {
		t.Fatal(err)
	}
	secs, src := timingsFor(committed, cache)
	if secs["a"] != 10 || secs["b"] != 20 || src != committed {
		t.Fatalf("no cache: %v from %s", secs, src)
	}
	if err := os.WriteFile(cache, []byte(`{"b": 35, "c": 5}`), 0o644); err != nil {
		t.Fatal(err)
	}
	secs, src = timingsFor(committed, cache)
	if secs["a"] != 10 || secs["b"] != 35 || secs["c"] != 5 || src != cache+" over "+committed {
		t.Fatalf("cache: %v from %s", secs, src)
	}
}

// The ci job's merge: each scenario this run timed is the mean of the last
// timings and this run's (one run's swing ~30%), a new one this run's alone,
// one this run didn't time (nightly only) kept. A scenario in two shards'
// parts, or an expected one in none, is a problem (a split that wasn't the
// same in every shard).
func TestMergeTimings(t *testing.T) {
	prev := map[string]float64{"a": 10, "b": 20, "night": 100}
	parts := []map[string]float64{{"a": 20}, {"b": 10, "new": 7}}
	got, problems := mergeTimings(prev, parts, []string{"a", "b", "new"})
	if len(problems) != 0 || got["a"] != 15 || got["b"] != 15 || got["new"] != 7 || got["night"] != 100 || len(got) != 4 {
		t.Fatalf("merge: %v %v", got, problems)
	}
	_, problems = mergeTimings(prev, []map[string]float64{{"a": 1}, {"a": 2}}, []string{"a", "b"})
	if len(problems) != 2 {
		t.Fatalf("a twice and b in none: %v", problems)
	}
}

// Capacities: a shard of cap 0.3 gets about 0.3 of a full shard's seconds
// (CI's fifth sim shard runs the throttled set beside its share); every
// scenario still in exactly one shard; caps of 1 are shardOf's split.
func TestShardOfCaps(t *testing.T) {
	var names []string
	secs := map[string]float64{}
	for k := range 60 {
		n := string(rune('a'+k%26)) + string(rune('a'+k/26))
		names = append(names, n)
		secs[n] = float64(5 + (k*37)%40)
	}
	caps := []float64{1, 1, 1, 1, 0.3}
	load, seen := make([]float64, 5), map[string]int{}
	for i := 1; i <= 5; i++ {
		for _, s := range shardOfCaps(names, i, 5, secs, caps) {
			seen[s]++
			load[i-1] += secs[s]
		}
	}
	if len(seen) != len(names) {
		t.Fatalf("%d of %d scenarios placed", len(seen), len(names))
	}
	for s, c := range seen {
		if c != 1 {
			t.Fatalf("%s in %d shards", s, c)
		}
	}
	full := (load[0] + load[1] + load[2] + load[3]) / 4
	if r := load[4] / full; r < 0.2 || r > 0.4 {
		t.Fatalf("the 0.3 shard has %.2f of a full one's seconds: %v", r, load)
	}
	for i := 1; i <= 4; i++ {
		if !slices.Equal(shardOfCaps(names, i, 4, secs, []float64{1, 1, 1, 1}), shardOf(names, i, 4, secs)) {
			t.Fatalf("caps of 1: shard %d differs from shardOf", i)
		}
	}
}

// -serial-weight: a realtime or heavy scenario weighs that many times its
// seconds (it runs alone); a lockstep or WebGPU one as before; 1 changes nothing.
func TestSerialWeight(t *testing.T) {
	dir := t.TempDir()
	for n, body := range map[string]string{"rt": `{"realtime":true}`, "heavy": `{"callTimeout":200,"callTimeoutReason":"x"}`, "gl": `{}`, "gpu": `{"renderer":"webgpu","realtime":true}`} {
		if err := os.WriteFile(filepath.Join(dir, n+".json"), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	names := []string{"rt", "heavy", "gl", "gpu"}
	secs := map[string]float64{"rt": 10, "heavy": 10, "gl": 10, "gpu": 10}
	w := weighScenariosSerial(dir, names, secs, 3, gpuShardWeight)
	if w["rt"] != 30 || w["heavy"] != 30 || w["gl"] != 10 || w["gpu"] != 10*gpuShardWeight {
		t.Fatalf("weights %v", w)
	}
	if w1 := weighScenariosSerial(dir, names, secs, 1, gpuShardWeight); w1["rt"] != 10 || w1["heavy"] != 10 {
		t.Fatalf("serial 1: %v", w1)
	}
	// The nightly, on its own timings: a WebGPU scenario weighs as a serial one.
	if wn := weighScenariosSerial(dir, names, secs, 3.7, 3.7); wn["gpu"] != 37 || wn["rt"] != 37 || wn["gl"] != 10 {
		t.Fatalf("nightly weights %v", wn)
	}
}
