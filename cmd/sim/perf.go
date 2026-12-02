package main

import "regexp"

// The perf benches' short profile (-perf-frames n; the nightly, tk_45809c54):
// a perf scenario's bench and profile calls each draw frames under software GL,
// seconds a frame on a CI runner, so the full nightly couldn't finish in its
// time. The short profile draws at most n frames a call; everything else runs
// as written (every map, setting and storm, every call, every expectation), so
// a scenario still fails on what its long run checks: a call that throws, a
// renderer or shader error, lights, shadows or marks that are not there, a
// count of calls. A profile's frame count is expected as the frames drawn.
// A car-weapon storm (profile's opts.storm) runs as written: its shots come
// every 27 frames a car, so 4 frames would be no storm (perf-fx-lights' lights
// would not be there to check); the fire pools (opts.fires) burn from frame 1.

var profFramesKey = regexp.MustCompile(`^prof\.log\.\d+\.frames$`)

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
// flashBench at one rep (of 3) and its expectations of a profile's frames to
// match.
func shortProfile(sc *Scenario, n int) {
	for i := range sc.Steps {
		st := &sc.Steps[i]
		switch st.Call {
		case "bench", "profile":
			if gearStorm(st.Args) {
				continue // the car-weapon storm builds over its frames (a shot every 27 a car): as written
			}
			if len(st.Args) == 0 {
				st.Args = []any{float64(n)}
			} else if v, ok := st.Args[0].(float64); ok && v > float64(n) {
				st.Args[0] = float64(n)
			}
		case "flashBench": // (n flashes, reps = 3, weapon): 5 drawn frames a rep; one rep
			for len(st.Args) < 2 {
				if len(st.Args) == 0 {
					st.Args = append(st.Args, float64(1))
				} else {
					st.Args = append(st.Args, float64(3))
				}
			}
			if v, ok := st.Args[1].(float64); ok && v > 1 {
				st.Args[1] = float64(1)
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
				if f, ok := v.(float64); ok && profFramesKey.MatchString(k) && f > float64(n) {
					m[k] = float64(n)
				}
			}
		}
	}
}
