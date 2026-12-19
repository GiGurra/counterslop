package sim

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/road"
)

// stuntMinSpeedFile pins TestStuntMinSpeeds' table (UPDATE=1 rewrites it).
const stuntMinSpeedFile = "testdata/stunt_minspeed.json"

// stuntFrom drives car type typ down a lane from s0 m along it, already at
// speed v (held there: 0 flat out), until it comes out on the run-out, falls
// off (sits still 2 s) or 30 s pass; it says whether it came out.
func stuntFrom(t *testing.T, w *World, sp *CarSpec, fr []road.Frame, v, s0 float64) bool {
	i0 := 0
	for i0 < len(fr)-1 && fr[i0].S < s0 {
		i0++
	}
	f := fr[i0]
	c := NewCar(sp, f.P, math.Atan2(-f.F[0], -f.F[2]))
	sv := v
	if sv == 0 {
		sv = sp.TopSpeed
	}
	c.Vel = vScale(f.F, sv)
	for range 50 { // settled on its springs (the start is a car dropped in at speed)
		w.StepCar(sp, c, CarInput{Throttle: 1}, 0.01)
	}
	d := &stuntDriver{fr: fr, i: i0, cap: v, sp: sp}
	still := 0
	for range 3000 {
		w.StepCar(sp, c, d.input(c), 0.01)
		if still++; vLen(c.Vel) > 0.3 {
			still = 0
		}
		if still > 200 || d.i >= len(fr)-8 {
			break
		}
	}
	return stuntOut(c, fr[len(fr)-1])
}

// The speeds each car type clears each lab_stunt stunt at: its driver comes
// in at a speed and holds it (the pads off). The table's entry is [least,
// most] (most: its top speed when flat out clears; [0, 0]: none), pinned in
// testdata (docs/stunt-racing.md has it). The test checks it with a few runs
// each (stuntSpeedChecks: the least clears, 1 m/s under it does not, the most
// clears and flat out past it does not), not by measuring it again; UPDATE=1
// measures it (every speed in 1 m/s steps, ~3.5 CPU-min) and rewrites it. The
// physics' own predictions are checked against it: the wall's bank (v² ≥
// g·r·(tanθ−μ)/(1+μ·tanθ)), the corkscrew upside down (v ≥ √(g·r)/sin al).
func TestStuntMinSpeeds(t *testing.T) {
	t.Parallel() // pure: its own data (tk_8338c680: the CI gate's go job)
	specs := carSpecs(t)
	update := os.Getenv("UPDATE") != ""
	var pinned map[string]map[string][2]float64
	if !update {
		b, err := os.ReadFile(stuntMinSpeedFile)
		if err != nil {
			t.Fatalf("%v (UPDATE=1 go test ./internal/sim -run TestStuntMinSpeeds measures it)", err)
		}
		if err := json.Unmarshal(b, &pinned); err != nil {
			t.Fatal(err)
		}
	}
	lanes := []struct {
		name  string
		roads []string
		s0    float64 // 30 m before its stunt
	}{{"loop", []string{"loop"}, 130}, {"wall", []string{"wall"}, 90}, {"roll", []string{"roll"}, 105}, {"jump", []string{"jump", "landing"}, 90}, {"spiral", []string{"spiral"}, 90}, {"banked", []string{"banked"}, 70}}
	got := map[string]map[string][2]float64{}
	var mu sync.Mutex
	t.Run("lanes", func(t *testing.T) {
		for _, l := range lanes {
			for _, typ := range carTypes {
				t.Run(l.name+"/"+typ, func(t *testing.T) {
					t.Parallel()
					m := maps.LabStunt()
					for i := range m.Roads {
						for j := range m.Roads[i].Pieces {
							m.Roads[i].Pieces[j].Boost = 0
						}
					}
					w := NewWorld(&m)
					fr := laneFrames(m, l.roads...)
					sp := specs[typ]
					run := func(v float64) bool { return stuntFrom(t, w, sp, fr, v, l.s0) }
					entry := [2]float64{}
					if !update {
						entry = pinned[l.name][typ]
						for _, c := range stuntSpeedChecks(entry, sp.TopSpeed) {
							if ok := run(c.v); ok != c.clears {
								t.Errorf("held at %v m/s (0: flat out): clears %v, want %v (the pinned %v; UPDATE=1 measures it again)", c.v, ok, c.clears, entry)
							}
						}
					} else {
						ok := map[float64]bool{}
						most := 0.0
						for v := 4.0; v < sp.TopSpeed; v++ {
							if ok[v] = run(v); ok[v] {
								most = v
							}
						}
						if run(0) {
							most = sp.TopSpeed
						}
						least := most
						for v := math.Ceil(most) - 1; v >= 4 && ok[v]; v-- {
							least = v
						}
						entry = [2]float64{least, most}
					}
					mu.Lock()
					if got[l.name] == nil {
						got[l.name] = map[string][2]float64{}
					}
					got[l.name][typ] = entry
					mu.Unlock()
				})
			}
		}
	})
	var rows []string
	for _, l := range lanes {
		r := fmt.Sprintf("%-7s", l.name)
		for _, typ := range carTypes {
			r += fmt.Sprintf(" %s %4.1f..%4.1f", typ, got[l.name][typ][0], got[l.name][typ][1])
		}
		rows = append(rows, r)
	}
	t.Logf("speeds cleared (m/s), pads off:\n%s", strings.Join(rows, "\n"))
	// The physics' predictions: each least speed at or a little over them.
	pred := []struct {
		lane, typ string
		v         float64
	}{
		{"wall", "buggy", math.Sqrt(CarGrav * 20 * (math.Tan(1.4) - specs["buggy"].Mu) / (1 + specs["buggy"].Mu*math.Tan(1.4)))},
		{"roll", "buggy", math.Sqrt(CarGrav*8) / math.Sin(1.1)},
	}
	for _, p := range pred {
		e, ran := got[p.lane][p.typ]
		if g := e[0]; ran && (g < p.v-0.5 || g > p.v+4) {
			t.Errorf("%s %s: least %v m/s, the physics says %.1f", p.lane, p.typ, g, p.v)
		}
	}
	if update {
		b, _ := json.MarshalIndent(got, "", " ")
		if err := os.WriteFile(stuntMinSpeedFile, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// stuntSpeedCheck: a held speed (0: flat out) and whether the car clears.
type stuntSpeedCheck struct {
	v      float64
	clears bool
}

// stuntSpeedChecks are the runs that check a pinned [least, most] (top: the
// car's top speed): the least clears, 1 m/s under it not (above the 4 m/s
// the table starts at); the most clears (flat out when it is the top speed),
// and flat out past a lower most not. [0, 0]: flat out does not clear.
func stuntSpeedChecks(want [2]float64, top float64) []stuntSpeedCheck {
	least, most := want[0], want[1]
	if most == 0 {
		return []stuntSpeedCheck{{0, false}}
	}
	cs := []stuntSpeedCheck{{least, true}}
	if least > 4 {
		cs = append(cs, stuntSpeedCheck{least - 1, false})
	}
	if most >= top {
		return append(cs, stuntSpeedCheck{0, true})
	}
	return append(cs, stuntSpeedCheck{most, true}, stuntSpeedCheck{0, false})
}
