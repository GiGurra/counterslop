package main

import (
	"regexp"
	"strconv"
)

// The perf benches' short profile (-perf-frames n; the nightly, tk_45809c54):
// a perf scenario's bench and profile calls each draw frames under software GL,
// seconds a frame on a CI runner, so the full nightly couldn't finish in its
// time. The short profile draws at most n frames a call; everything else runs
// as written (every map, setting and storm, every call, every expectation), so
// a scenario still fails on what its long run checks: a call that throws, a
// renderer or shader error, lights, shadows or marks that are not there, a
// count of calls. A profile's frame count is expected as the frames drawn.
// A car-weapon storm (profile's opts.storm) draws at least stormFrames: car k
// fires when (frame + 3k) % 27 is 0, so by frame 27 every car has fired once
// and its shot is still in the air (1.2 s), as perf-fx-lights' light counts
// need; the fire pools (opts.fires) burn from frame 1.

// noWarmUp: a bench/profile call without its warm-up (opts.warm 0: bench still draws its one
// untimed frame, profile none, as before the warm-up; web/game/benchrun.js). The warm-up is
// for a real GPU's clocks (DVFS), and costs WARM_FRAMES software-GL frames a call on a runner.
// st.Args[0], the frame count, is set already (shortProfile caps it first).
func noWarmUp(st *Step) {
	if len(st.Args) == 1 {
		st.Args = append(st.Args, map[string]any{})
	}
	if o, ok := st.Args[1].(map[string]any); ok {
		o["warm"] = float64(0)
	}
}

// stormFrames: the frames a gearStorm call needs for every car to have fired.
const stormFrames = 28

var profFramesKey = regexp.MustCompile(`^prof\.log\.(\d+)\.frames$`)

// gearStorm: a profile call's options ask for testapi's gearStorm (opts.storm).
func gearStorm(args []any) bool {
	if len(args) < 2 {
		return false
	}
	o, ok := args[1].(map[string]any)
	return ok && o["storm"] != nil
}

// shortProfile caps sc's bench/profile/sprayLoad calls at n frames (their
// first argument; the default when it has none: testapi's 30, 60 and 10), a
// flashBench at one rep (of 3) averaging one lit frame (of 3), and its
// expectations of a profile's frames to match.
func shortProfile(sc *Scenario, n int) {
	var profCaps []float64 // each profile call's cap, in prof.log order
	for i := range sc.Steps {
		st := &sc.Steps[i]
		switch st.Call {
		case "bench", "profile":
			c := float64(n)
			if gearStorm(st.Args) {
				c = max(c, stormFrames) // the car-weapon storm builds over its frames (a shot every 27 a car)
			}
			if len(st.Args) == 0 {
				st.Args = []any{c}
			} else if v, ok := st.Args[0].(float64); ok && v > c {
				st.Args[0] = c
			}
			if st.Call == "profile" {
				profCaps = append(profCaps, c)
			}
			noWarmUp(st)
		case "flashBench": // (n flashes, reps = 3, weapon, litFrames = 3): 2 + litFrames drawn frames a rep; one rep, one lit frame
			defaults := []any{float64(1), float64(3), "prompt", float64(3)}
			for len(st.Args) < len(defaults) {
				st.Args = append(st.Args, defaults[len(st.Args)])
			}
			for _, k := range []int{1, 3} {
				if v, ok := st.Args[k].(float64); ok && v > 1 {
					st.Args[k] = float64(1)
				}
			}
		case "sprayLoad": // (n frames, opts): the shooters' shots come every 6 frames each
			if len(st.Args) == 0 {
				st.Args = []any{float64(n)}
			} else if v, ok := st.Args[0].(float64); ok && v > float64(n) {
				st.Args[0] = float64(n)
			}
		case "expectState":
			if len(st.Args) == 0 {
				continue
			}
			m, ok := st.Args[0].(map[string]any)
			if !ok {
				continue
			}
			for k, v := range m {
				f, ok := v.(float64)
				sm := profFramesKey.FindStringSubmatch(k)
				if !ok || sm == nil {
					continue
				}
				c := float64(n)
				if j, err := strconv.Atoi(sm[1]); err == nil && j < len(profCaps) {
					c = profCaps[j] // the profile call that wrote prof.log[j] (one earlier in the script)
				}
				if f > c {
					m[k] = c
				}
			}
		}
	}
}
