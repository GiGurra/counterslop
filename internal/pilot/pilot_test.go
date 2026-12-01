package pilot

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/sim"
)

func specs(t *testing.T) map[string]*sim.CarSpec {
	t.Helper()
	b, err := os.ReadFile("../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	out := map[string]*sim.CarSpec{}
	for _, s := range f.Cars {
		out[s.ID] = s
	}
	return out
}

// The line of rc_infinite_loop: one closed lap of both roads, its stunts
// marked with their run-ins (the throttle stays on there), corners curved.
func TestLine(t *testing.T) {
	m := maps.RcInfiniteLoop()
	l := FromRoads(m.Roads)
	if !l.Closed || len(l.F) < 500 || l.Length < 1000 {
		t.Fatalf("closed %v, %d frames, %.0f m", l.Closed, len(l.F), l.Length)
	}
	stunt, runin, bend := 0, 0, 0
	for i := range l.F {
		if l.Stunt[i] {
			stunt++
		} else if l.Floor[i] > 0 {
			runin++
		}
		if l.K[i] > 1.0/40 {
			bend++
		}
		if i > 0 && l.F[i].S < l.F[i-1].S {
			t.Fatalf("S goes back at %d", i)
		}
	}
	if stunt == 0 || runin == 0 || bend == 0 {
		t.Fatalf("stunt %d run-in %d bend %d", stunt, runin, bend)
	}
	// An open lane: not closed; a single straight has no turn.
	lab := maps.LabStunt()
	var roll []c.Road
	for _, r := range lab.Roads {
		if r.Name == "roll" {
			roll = append(roll, r)
		}
	}
	if FromRoads(roll).Closed {
		t.Fatal("a lane is closed")
	}
	if l := FromRoads(nil); len(l.F) != 0 || l.Closed {
		t.Fatal("no roads")
	}
}

// Place: the nearest frame, within a window of the last when known (so the
// road above or below at a crossing is never taken for it), anywhere when not.
func TestPlace(t *testing.T) {
	l := FromRoads(maps.RcInfiniteLoop().Roads)
	for _, i := range []int{0, 10, len(l.F) / 2, len(l.F) - 1} {
		p := l.F[i].P
		if got := l.Place(sim.Vec3(p), 0, false); got != i {
			t.Fatalf("place of frame %d: %d", i, got)
		}
		if got := l.Place(sim.Vec3(p), i, true); got != i {
			t.Fatalf("known place of frame %d: %d", i, got)
		}
	}
	// Known but far (a wreck put it back elsewhere): the whole line.
	far := l.F[len(l.F)/2].P
	if got := l.Place(sim.Vec3(far), 0, true); got != len(l.F)/2 {
		t.Fatalf("far: %d", got)
	}
}

// The pilot keeps a car on the road: from a metre off the line and turned
// away, it comes back; a bend ahead slows it (under the skill's top); on a
// stunt's run-in it is flat out whatever the skill.
func TestPilotInput(t *testing.T) {
	m := maps.RcInfiniteLoop()
	w := sim.NewWorld(&m)
	sp := specs(t)["buggy"]
	l := FromRoads(m.Roads)
	f := l.F[20]
	car := sim.NewCar(sp, sim.Vec3{f.P[0] + 2, f.P[1], f.P[2]}, 0.2)
	p := &Pilot{L: l}
	for range 200 { // 2 s: still on the start straight (3 s at the pad's push is in the loop's lead-in turn)
		in, _ := p.Input(sp, car, 0)
		w.StepCar(sp, car, in, 0.01)
	}
	// Off the line across it (the frame's right): the line bends sideways into the loop.
	if fr := l.F[p.I]; math.Abs(float64((car.Pos[0]-fr.P[0])*fr.R[0])+float64((car.Pos[1]-fr.P[1])*fr.R[1])+float64((car.Pos[2]-fr.P[2])*fr.R[2])) > 0.6 {
		t.Fatalf("not back on the line: %v vs %v", car.Pos, fr.P)
	}
	// Before a flat corner (no stunt near): the target speed drops under top
	// for a car that slides (the hovercraft's grip; a buggy takes these at top speed).
	sp = specs(t)["hovercraft"]
	slow := false
	for i := range l.F {
		if l.K[i] > 1.0/40 && !l.Stunt[i] && l.Floor[i] == 0 {
			j := i
			for j > 0 && l.F[i].S-l.F[j].S < 6 {
				j--
			}
			if l.Stunt[j] || l.Floor[j] > 0 {
				continue
			}
			c := sim.NewCar(sp, sim.Vec3(l.F[j].P), math.Atan2(-l.F[j].F[0], -l.F[j].F[2]))
			c.Vel = sim.Vec3{l.F[j].F[0] * sp.TopSpeed, 0, l.F[j].F[2] * sp.TopSpeed}
			pp := &Pilot{L: l, I: j, Known: true}
			if in, vt := pp.Input(sp, c, 0); vt < sp.TopSpeed-1 && in.Throttle < 0 {
				slow = true
				break
			}
		}
	}
	if !slow {
		t.Fatal("never brakes for a corner")
	}
	// A stunt's run-in: flat out, even at a low skill.
	for i := range l.F {
		if l.Floor[i] > 0 && !l.Stunt[i] {
			c := sim.NewCar(sp, sim.Vec3(l.F[i].P), math.Atan2(-l.F[i].F[0], -l.F[i].F[2]))
			pp := &Pilot{L: l, I: i, Known: true}
			if in, vt := pp.Input(sp, c, 5); in.Throttle != 1 || vt != sp.TopSpeed {
				t.Fatalf("run-in at %d: throttle %v target %v", i, in.Throttle, vt)
			}
			break
		}
	}
	if in, _ := (&Pilot{L: &Line{}}).Input(sp, car, 0); in != (sim.CarInput{}) {
		t.Fatal("no line: no input")
	}
}
