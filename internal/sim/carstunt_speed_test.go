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

// The speeds each car type clears each lab_stunt stunt at, measured: its
// driver comes in at a speed and holds it (the pads off), 1 m/s steps up to
// flat out; the table's entry is [least, most]: every speed between clears
// (most: its top speed when flat out does; [0, 0]: none). Pinned in testdata
// (docs/stunt-racing.md has the table); the physics' own predictions are
// checked against it: the wall's bank (v² ≥ g·r·(tanθ−μ)/(1+μ·tanθ)), the
// corkscrew upside down (v ≥ √(g·r)/sin al).
func TestStuntMinSpeeds(t *testing.T) {
	specs := carSpecs(t)
	lanes := []struct {
		name  string
		roads []string
		s0    float64 // 30 m before its stunt
	}{{"loop", []string{"loop"}, 130}, {"wall", []string{"wall"}, 90}, {"roll", []string{"roll"}, 105}, {"jump", []string{"jump", "landing"}, 90}, {"spiral", []string{"spiral"}, 90}, {"banked", []string{"banked"}, 70}}
	got := map[string]map[string][2]float64{}
	var mu sync.Mutex
	t.Run("lanes", func(t *testing.T) {
		for _, l := range lanes {
			t.Run(l.name, func(t *testing.T) {
				t.Parallel()
				m := maps.LabStunt()
				for i := range m.Roads {
					for j := range m.Roads[i].Pieces {
						m.Roads[i].Pieces[j].Boost = 0
					}
				}
				w := NewWorld(&m)
				fr := laneFrames(m, l.roads...)
				row := map[string][2]float64{}
				for _, typ := range carTypes {
					sp := specs[typ]
					ok := map[float64]bool{}
					most := 0.0
					for v := 4.0; v < sp.TopSpeed; v++ {
						if ok[v] = stuntFrom(t, w, sp, fr, v, l.s0); ok[v] {
							most = v
						}
					}
					if stuntFrom(t, w, sp, fr, 0, l.s0) {
						most = sp.TopSpeed
					}
					least := most
					for v := math.Ceil(most) - 1; v >= 4 && ok[v]; v-- {
						least = v
					}
					row[typ] = [2]float64{least, most}
				}
				mu.Lock()
				got[l.name] = row
				mu.Unlock()
			})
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
	// The physics' predictions: each measured least speed at or a little over them.
	pred := []struct {
		lane, typ string
		v         float64
	}{
		{"wall", "buggy", math.Sqrt(CarGrav * 20 * (math.Tan(1.4) - specs["buggy"].Mu) / (1 + specs["buggy"].Mu*math.Tan(1.4)))},
		{"roll", "buggy", math.Sqrt(CarGrav*8) / math.Sin(1.1)},
	}
	for _, p := range pred {
		if g := got[p.lane][p.typ][0]; g < p.v-0.5 || g > p.v+4 {
			t.Errorf("%s %s: least %v m/s, the physics says %.1f", p.lane, p.typ, g, p.v)
		}
	}
	if os.Getenv("UPDATE") != "" {
		b, _ := json.MarshalIndent(got, "", " ")
		if err := os.WriteFile(stuntMinSpeedFile, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	b, err := os.ReadFile(stuntMinSpeedFile)
	if err != nil {
		t.Fatalf("%v (UPDATE=1 go test ./internal/sim -run TestStuntMinSpeeds writes it)", err)
	}
	var want map[string]map[string][2]float64
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	for lane, row := range want {
		for typ, v := range row {
			if got[lane][typ] != v {
				t.Errorf("%s %s: clears %v m/s, pinned %v (UPDATE=1 if on purpose)", lane, typ, got[lane][typ], v)
			}
		}
	}
}
