package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
)

// Sharding the scenarios for parallel CI jobs by how long each takes, so the
// shards finish together (round-robin put name-tags, rounds and teams, ~2 min
// each, wherever they fell). sim/timings.json holds seconds per scenario as
// measured in CI; CI lays the latest main run's measured times over it
// (-timings-cache: the ci job merges every shard's and caches them,
// -timings-merge), so the split keeps itself balanced as scenarios come and
// change. A scenario without a timing counts as defaultScenarioSecs.

const defaultScenarioSecs = 30.0

// gpuShardWeight: a scenario drawn with WebGPU or the ray tracer weighs its
// seconds this many times in the split. SwiftShader draws on every core of
// the runner, so they don't overlap with the shard's other pages as WebGL
// ones do. Fitted over CI's sim shards (16 shard runs on 12-02, json:
// wall ~ 0.30 s per WebGL second + 1.28 s per WebGPU/ray-traced second,
// each within 18 s; tk_da7702b6). Refresh sim/timings.json with a few runs'
// mean: one run's timings swing 30%.
const gpuShardWeight = 4.3

// gpuScenario: scenario name in dir draws with WebGPU or the ray tracer
// (its renderer webgpu or pathtrace).
func gpuScenario(dir, name string) bool {
	var sc struct {
		Renderer string `json:"renderer"`
	}
	b, err := os.ReadFile(filepath.Join(dir, name+".json"))
	return err == nil && json.Unmarshal(b, &sc) == nil && (sc.Renderer == "webgpu" || sc.Renderer == "pathtrace")
}

// weighScenarios is secs for the split: each of names' seconds (the default
// if it has none), times gpuShardWeight for a scenario in dir whose renderer
// is webgpu or pathtrace.
func weighScenarios(dir string, names []string, secs map[string]float64) map[string]float64 {
	return weighScenariosSerial(dir, names, secs, 1, gpuShardWeight)
}

// serialScenario: scenario name in dir runs one at a time (realtime: wall
// time; callTimeout: heavy; runScenarios' phases), not beside the shard's
// other lockstep pages.
func serialScenario(dir, name string) bool {
	var sc Scenario
	b, err := os.ReadFile(filepath.Join(dir, name+".json"))
	if err != nil || json.Unmarshal(b, &sc) != nil {
		return false
	}
	if *perfLockstep && perfBench(&sc) {
		sc.Realtime = false // runs with the lockstep ones (-perf-lockstep)
	}
	return (sc.Realtime || sc.CallTimeout > 0) && !gpuScenario(dir, name)
}

// weighScenariosSerial is weighScenarios with a serial scenario's seconds
// (realtime or heavy, one at a time) weighed serial times (-serial-weight):
// the nightly's shards ran lockstep scenarios 4 at a time (each second ~0.3 s
// of the shard's wall) but its perf benches and realtime rides alone, a
// second of wall each, so a shard that drew several of them ran past the
// others (12-01: 13 to 25 min for the same share; tk_45809c54).
// A WebGPU or ray-traced scenario weighs gpu times (-gpu-weight; gpuShardWeight
// for the gate's timings; the nightly's own, measured alone, weigh as serial).
func weighScenariosSerial(dir string, names []string, secs map[string]float64, serial, gpu float64) map[string]float64 {
	w := map[string]float64{}
	for _, s := range names {
		d, ok := secs[s]
		if !ok || d <= 0 {
			d = defaultScenarioSecs
		}
		if gpuScenario(dir, s) {
			d *= gpu
		} else if serial != 1 && serialScenario(dir, s) {
			d *= serial
		}
		w[s] = d
	}
	return w
}

// loadTimings reads a {scenario: seconds} file; missing or bad = no timings.
func loadTimings(path string) map[string]float64 {
	t := map[string]float64{}
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, &t)
	}
	return t
}

// shardOf returns shard i of n (1-based): longest scenario first, each onto
// the shard with the least total so far (ties: the lower shard). Every name
// lands in exactly one shard, and every shard computes the same split.
// The result keeps the input order (so scenario order within a shard is stable).
func shardOf(names []string, i, n int, secs map[string]float64) []string {
	return shardOfCaps(names, i, n, secs, nil)
}

// shardOfCaps is shardOf with each shard's capacity (caps[k], 1 if caps is
// short): a scenario goes to the shard it leaves least loaded for its size
// ((load+dur)/cap), so a shard of cap 0.3 gets ~0.3 of a full one's share (CI:
// the fifth sim shard, which also runs the throttled set and the behaviour
// diff; tk_da7702b6). All 1: shardOf's split.
func shardOfCaps(names []string, i, n int, secs map[string]float64, caps []float64) []string {
	capOf := func(k int) float64 {
		if k < len(caps) && caps[k] > 0 {
			return caps[k]
		}
		return 1
	}
	dur := func(s string) float64 {
		if d, ok := secs[s]; ok && d > 0 {
			return d
		}
		return defaultScenarioSecs
	}
	order := append([]string(nil), names...)
	sort.SliceStable(order, func(a, b int) bool {
		if da, db := dur(order[a]), dur(order[b]); da != db {
			return da > db
		}
		return order[a] < order[b]
	})
	load := make([]float64, n)
	owner := map[string]int{}
	for _, s := range order {
		best, d := 0, dur(s)
		for k := 1; k < n; k++ {
			if (load[k]+d)/capOf(k) < (load[best]+d)/capOf(best) {
				best = k
			}
		}
		load[best] += d
		owner[s] = best
	}
	var mine []string
	for _, s := range names {
		if owner[s] == i-1 {
			mine = append(mine, s)
		}
	}
	return mine
}

// timingsFor is the split's seconds per scenario: the committed file's, with
// cache's over them (CI: the latest main run's measured times, which the ci
// job merges and caches: the split keeps itself balanced as scenarios are
// added and change; tk_da7702b6), and where they came from (for the log).
// No cache file: the committed ones alone.
func timingsFor(committed, cache string) (map[string]float64, string) {
	secs := loadTimings(committed)
	if cache == "" {
		return secs, committed
	}
	if _, err := os.Stat(cache); err != nil {
		return secs, committed
	}
	for k, v := range loadTimings(cache) {
		secs[k] = v
	}
	return secs, cache + " over " + committed
}

// mergeTimings is the next run's timings: prev with this run's shards'
// parts over it, each scenario they timed the mean of its last time and
// this run's (one run's swing ~30%: a mean keeps the split from chasing it),
// a new one this run's alone; one they didn't time is kept. problems: a
// scenario in two parts or an expected one in none (the shards' splits
// differed).
func mergeTimings(prev map[string]float64, parts []map[string]float64, expect []string) (map[string]float64, []string) {
	out := map[string]float64{}
	for k, v := range prev {
		out[k] = v
	}
	seen := map[string]int{}
	for _, p := range parts {
		for k, v := range p {
			seen[k]++
			if old, ok := prev[k]; ok && old > 0 {
				v = (old + v) / 2
			}
			out[k] = float64(int(v*10+0.5)) / 10
		}
	}
	var problems []string
	for _, k := range sortedKeys(seen) {
		if seen[k] > 1 {
			problems = append(problems, fmt.Sprintf("%s ran in %d shards", k, seen[k]))
		}
	}
	for _, k := range expect {
		if seen[k] == 0 {
			problems = append(problems, k+" ran in no shard")
		}
	}
	return out, problems
}

func sortedKeys(m map[string]int) []string {
	ks := make([]string, 0, len(m))
	for k := range m {
		ks = append(ks, k)
	}
	sort.Strings(ks)
	return ks
}

// writeTimings saves this run's seconds per scenario (merged into what the
// file already holds) for refreshing sim/timings.json.
func writeTimings(path string, secs map[string]float64) {
	all := loadTimings(path)
	for k, v := range secs {
		all[k] = float64(int(v*10+0.5)) / 10
	}
	if b, err := json.MarshalIndent(all, "", "  "); err == nil {
		_ = os.WriteFile(path, append(b, '\n'), 0o644)
	}
}
