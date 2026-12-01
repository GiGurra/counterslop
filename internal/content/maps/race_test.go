package maps

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/prefabs"
	"github.com/gigurra/counterslop/internal/pilot"
	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/sim"
)

// raceLines: a line in driving order (x, z) for a race map without its own
// racing line (Map.RaceLine): an autopilot steers along it (TestDriveTheTracks).
var raceLines = map[string][][2]float64{
	"lab_race": {{-50, 12}, {-56, 0}, {-50, -12}, {0, -12}, {50, -12}, {56, 0}, {50, 12}, {0, 12}},
}

// raceMaps: every race map (the rotation's and the labs') by name.
func raceMaps() map[string]c.Map {
	out := map[string]c.Map{}
	for _, all := range []map[string]func() c.Map{All, Labs} {
		for name, build := range all {
			if m := build(); m.Mode == c.ModeRace && !m.OnFoot { // courses on foot: no car line (parkour)
				out[name] = m
			}
		}
	}
	return out
}

// lineOf: the map's racing line (x, z), else its entry in raceLines.
func lineOf(name string, m c.Map) [][2]float64 {
	if len(m.RaceLine) == 0 {
		return raceLines[name]
	}
	out := make([][2]float64, len(m.RaceLine))
	for i, p := range m.RaceLine {
		out[i] = [2]float64{p[0], p[2]}
	}
	return out
}

// Every race track is drivable: a simple autopilot (steer at the next point
// of the centre line, lift in sharp turns) drives a lap in every car type
// with the real car physics, from the first grid slot through every gate in
// order and over the line again, never off the track (into the pit).
func TestDriveTheTracks(t *testing.T) {
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	for name, mp := range raceMaps() {
		line := lineOf(name, mp)
		if All[name] != nil && len(mp.RaceLine) < 3 { // the rotation's tracks: a racing line for the bots
			t.Errorf("%s: no racing line (Map.RaceLine)", name)
		}
		if len(line) < 3 {
			t.Errorf("%s: no line to drive", name)
			continue
		}
		for _, sp := range f.Cars {
			if len(mp.Roads) > 0 { // stunt roads: the pilot (internal/pilot), as the bots drive them
				t.Run(name+"/"+sp.ID, func(t *testing.T) { driveRoadLap(t, &mp, sp) })
				continue
			}
			t.Run(name+"/"+sp.ID, func(t *testing.T) { driveLap(t, &mp, sp, line) })
		}
	}
}

func driveLap(t *testing.T, m *c.Map, sp *sim.CarSpec, line [][2]float64) {
	w := sim.NewWorld(m)
	g := m.Cars[0]
	car := sim.NewCar(sp, sim.Vec3(g.Pos), g.Yaw)
	cps := m.Checkpoints
	passed, wp := 0, 0
	for i, q := range line { // the first point ahead of the grid slot
		hx, hz := -math.Sin(g.Yaw), -math.Cos(g.Yaw)
		if (q[0]-car.Pos[0])*hx+(q[1]-car.Pos[2])*hz > 2 && math.Hypot(q[0]-car.Pos[0], q[1]-car.Pos[2]) < math.Hypot(line[wp][0]-car.Pos[0], line[wp][1]-car.Pos[2]) {
			wp = i
		}
	}
	const dt = 0.01
	for tick := range 12000 { // 2 minutes
		tx, tz := line[wp][0], line[wp][1]
		dx, dz := tx-car.Pos[0], tz-car.Pos[2]
		hx, hz := -math.Sin(car.Yaw), -math.Cos(car.Yaw)
		if math.Hypot(dx, dz) < 5 || dx*hx+dz*hz < 0 { // reached, or gone by (a jump flies past points)
			wp = (wp + 1) % len(line)
			continue
		}
		for k := 1; k < len(line) && math.Hypot(dx, dz) < 12; k++ { // aim 12 m out at least (a close point over-steers a sliding hovercraft)
			q := line[(wp+k)%len(line)]
			dx, dz = q[0]-car.Pos[0], q[1]-car.Pos[2]
		}
		want := math.Atan2(-dx, -dz) // the yaw looking at it: forward is (-sin yaw, -cos yaw)
		e := math.Remainder(want-car.Yaw, 2*math.Pi)
		in := sim.CarInput{Throttle: 1, Steer: math.Max(-1, math.Min(1, -3*e)), Handbrake: false}
		// Brake for a sharp turn coming up (at the next point), or while still turning hard.
		v := sim.CarSpeed(car)
		slide := math.Abs(float64(car.Vel[0]*math.Cos(car.Yaw)) - float64(car.Vel[2]*math.Sin(car.Yaw))) // sideways (a hovercraft drifts)
		vc := math.Min(cornerSpeed, 3+3*sp.Grip+0.15*sp.Thrust)                                          // the corner's speed: lower for a car that slides (the hovercraft; its side thrusters hold it some)
		stop := (v*v-vc*vc)/(2*sp.Brake) + 8                                                             // how far it takes to slow to it
		corner, d := false, math.Hypot(dx, dz)                                                           // a sharp turn within braking distance along the next points
		turn := 0.0                                                                                      // the turn of the line within braking distance (a corner over several points adds up)
		for k := 0; k < len(line) && d < stop; k++ {
			i := (wp + k) % len(line)
			turn += turnAt(line, i)
			corner = corner || turn > 0.6
			n := line[(i+1)%len(line)]
			d += math.Hypot(n[0]-line[i][0], n[1]-line[i][1])
		}
		if (corner || math.Abs(e) > 0.5 || slide > 3 && corner) && v > vc {
			in.Throttle = -1
		}
		w.StepCar(sp, car, in, dt)
		p := [3]float64(car.Pos)
		for _, z := range m.Pits {
			if z.Contains(p) {
				t.Fatalf("tick %d: off the track at %v (gate %d next, steering at %v)", tick, p, passed%len(cps), line[wp])
			}
		}
		seat := [3]float64(sim.CarSeatWorld(sp, car))
		if cps[passed%len(cps)].In(seat) {
			passed++
			if passed == len(cps)+1 {
				t.Logf("a lap in %.1f s", float64(tick)*dt)
				return
			}
		}
	}
	t.Fatalf("no lap in 2 minutes: %d gates passed, at %v", passed, car.Pos)
}

// driveRoadLap: a lap of a stunt road track with the pilot (internal/pilot:
// the bots' driver), from the first grid slot, every gate in order, never into
// the pit.
func driveRoadLap(t *testing.T, m *c.Map, sp *sim.CarSpec) {
	w := sim.NewWorld(m)
	g := m.Cars[0]
	car := sim.NewCar(sp, sim.Vec3(g.Pos), g.Yaw)
	pl := &pilot.Pilot{L: pilot.FromRoads(m.Roads)}
	cps := m.Checkpoints
	passed := 0
	const dt = 0.01
	for tick := range 18000 { // 3 minutes
		in, _ := pl.Input(sp, car, 0)
		w.StepCar(sp, car, in, dt)
		p := [3]float64(car.Pos)
		for _, z := range m.Pits {
			if z.Contains(p) {
				t.Fatalf("tick %d: off the track at %v (gate %d next, line s %.0f)", tick, p, passed%len(cps), pl.L.F[pl.I].S)
			}
		}
		if car.Flip >= sim.CarFlipWreck {
			t.Fatalf("tick %d: wrecked on its roof at %v (line s %.0f)", tick, p, pl.L.F[pl.I].S)
		}
		seat := [3]float64(sim.CarSeatWorld(sp, car))
		if cps[passed%len(cps)].In(seat) {
			passed++
			if passed == len(cps)+1 {
				t.Logf("a lap in %.1f s", float64(tick)*dt)
				return
			}
		}
	}
	t.Fatalf("no lap in 3 minutes: %d gates passed, at %v (line s %.0f)", passed, car.Pos, pl.L.F[pl.I].S)
}

// cornerSpeed: how fast the autopilot takes a sharp turn (m/s).
const cornerSpeed = 11.0

// turnAt: how sharply the line turns at point i (radians).
func turnAt(line [][2]float64, i int) float64 {
	a, b, n := line[(i+len(line)-1)%len(line)], line[i], line[(i+1)%len(line)]
	h0 := math.Atan2(b[0]-a[0], b[1]-a[1])
	h1 := math.Atan2(n[0]-b[0], n[1]-b[1])
	return math.Abs(math.Remainder(h1-h0, 2*math.Pi))
}

// Every gate's respawn spot holds a car on the track (two seconds standing:
// on the ground, not in the pit), and on rc_ci_pipeline a car respawned at
// the jump's gate clears the gap from a standing start, every type.
func TestRaceRespawnSpots(t *testing.T) {
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	for name, m := range raceMaps() {
		w := sim.NewWorld(&m)
		for i, g := range m.Checkpoints {
			car := sim.NewCar(f.Cars[0], sim.Vec3(g.Spawn), g.Yaw)
			for range 200 {
				w.StepCar(f.Cars[0], car, sim.CarInput{}, 0.01)
			}
			if !car.OnGround || math.Abs(car.Pos[1]-g.Spawn[1]) > 0.05 {
				t.Errorf("%s gate %d (%s): a car at its respawn spot %v ended at %v, on the ground %v", name, i, g.Name, g.Spawn, car.Pos, car.OnGround)
			}
		}
	}
	m := RcCiPipeline()
	w := sim.NewWorld(&m)
	g := m.Checkpoints[1]
	for _, sp := range f.Cars {
		car := sim.NewCar(sp, sim.Vec3(g.Spawn), g.Yaw)
		for range 400 {
			w.StepCar(sp, car, sim.CarInput{Throttle: 1}, 0.01)
		}
		if car.Pos[2] < 60 || car.Pos[1] < -0.1 {
			t.Errorf("%s from %s's respawn spot, 4 s full throttle: at %v, want past the gap (z 52) on the road", sp.ID, g.Name, car.Pos)
		}
	}
}

// rc_ci_pipeline's pit lane is drivable: off the east leg's last corner into
// it, through it, and back onto the start straight, in every car type, never
// into the void, a while inside it.
func TestPitLaneDrivable(t *testing.T) {
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	m := RcCiPipeline()
	pit := m.PitLanes[0]
	line := [][2]float64{{62, -3}, {54, -9.5}, {36, -9.5}, {18, -9.5}, {10, -2}, {-20, 0}}
	for _, sp := range f.Cars {
		w := sim.NewWorld(&m)
		car := sim.NewCar(sp, sim.Vec3{78, 0, 0}, math.Pi/2)
		in, wp := 0, 0
		for tick := range 4000 {
			if wp == len(line) {
				break
			}
			dx, dz := line[wp][0]-car.Pos[0], line[wp][1]-car.Pos[2]
			if math.Hypot(dx, dz) < 3 {
				wp++
				continue
			}
			e := math.Remainder(math.Atan2(-dx, -dz)-car.Yaw, 2*math.Pi)
			thr := 1.0
			if sim.CarSpeed(car) > 12 {
				thr = 0
			}
			w.StepCar(sp, car, sim.CarInput{Throttle: thr, Steer: math.Max(-1, math.Min(1, -3*e))}, 0.01)
			for _, z := range m.Pits {
				if z.Contains([3]float64(car.Pos)) {
					t.Fatalf("%s: off the track at %v (tick %d)", sp.ID, car.Pos, tick)
				}
			}
			if pit.Contains([3]float64(car.Pos)) {
				in++
			}
		}
		if wp < len(line) || in < 100 {
			t.Fatalf("%s: through the pit lane: %d of %d points, %d ticks in it, at %v", sp.ID, wp, len(line), in, car.Pos)
		}
	}
}

// Every grid slot of every car race map is behind the start line (gate 0),
// facing it: straight ahead from the slot meets gate 0 within 60 m, before
// any other gate, and the slot is not in it yet. A slot past the line (or
// one whose straight misses it) puts its racer a whole lap behind the rest:
// gates count in order only, so they pass the course for nothing until they
// come round to the line.
func TestRaceGridBehindTheLine(t *testing.T) {
	for name, m := range raceMaps() {
		if len(m.Checkpoints) < 2 || len(m.Cars) == 0 {
			t.Errorf("%s: %d gates, %d grid slots", name, len(m.Checkpoints), len(m.Cars))
			continue
		}
		for i, g := range m.Cars {
			at := [3]float64{g.Pos[0], g.Pos[1] + 0.5, g.Pos[2]} // the driver's feet sit about here
			if m.Checkpoints[0].In(at) {
				t.Errorf("%s: grid slot %d %v is in the start line already", name, i, g.Pos)
				continue
			}
			hx, hz := -math.Sin(g.Yaw), -math.Cos(g.Yaw) // forward (internal/sim)
			first := -1
			for d := 0.0; d <= 60 && first < 0; d += 0.25 {
				p := [3]float64{at[0] + hx*d, at[1], at[2] + hz*d}
				for k, cp := range m.Checkpoints {
					if cp.In(p) {
						first = k
						break
					}
				}
			}
			if first != 0 {
				t.Errorf("%s: grid slot %d %v yaw %.2f: straight ahead meets gate %d first (-1: none within 60 m), want the start line (gate 0)", name, i, g.Pos, g.Yaw, first)
			}
		}
	}
}

// rc_infinite_loop's power-ups keep off the stunts (the lead's rule): none on a
// stunt piece, on its run-in (the pilot's line marks StuntRunIn m before each)
// or within 40 m after it (the exit), and each on the road (within 1 m of the
// centre line's height, 6 m of it across).
func TestInfiniteLoopPickups(t *testing.T) {
	m := RcInfiniteLoop()
	l := pilot.FromRoads(m.Roads)
	if len(m.Pickups) < 6 {
		t.Fatalf("%d pickups", len(m.Pickups))
	}
	for _, pk := range m.Pickups {
		for _, e := range stuntClear(l, pk.Pos) {
			t.Errorf("%s at %v: %s", pk.Kind, pk.Pos, e)
		}
	}
	// The check catches one on a run-in (20 m before the loop) and one on an exit (just past the roll).
	loop, roll := -1, -1
	for i := 1; i < len(l.F); i++ {
		if l.Stunt[i] && !l.Stunt[i-1] && loop < 0 {
			loop = i
		}
		if l.Stunt[i-1] && !l.Stunt[i] && loop >= 0 && i > loop+200 && roll < 0 {
			roll = i
		}
	}
	if len(stuntClear(l, l.F[loop-20].P)) == 0 || len(stuntClear(l, l.F[roll+5].P)) == 0 {
		t.Fatal("the check passes a run-in or an exit")
	}
}

// stuntClear: what is wrong with a power-up at p on line l (none: nothing).
func stuntClear(l *pilot.Line, p [3]float64) []string {
	var bad []string
	i := l.Place(sim.Vec3(p), 0, false)
	f := l.F[i]
	if d := math.Hypot(p[0]-f.P[0], p[2]-f.P[2]); d > 6 || math.Abs(p[1]-f.P[1]) > 1 {
		bad = append(bad, fmt.Sprintf("off the road (%.1f m from the line)", d))
	}
	if l.Stunt[i] || l.Floor[i] > 0 {
		bad = append(bad, fmt.Sprintf("on a stunt or its run-in (s %.0f)", f.S))
	}
	for j := 1; j < len(l.F); j++ {
		if l.Stunt[j-1] && !l.Stunt[j] && f.S >= l.F[j].S && f.S-l.F[j].S < 40 {
			bad = append(bad, fmt.Sprintf("%.0f m after a stunt's end", f.S-l.F[j].S))
		}
	}
	return bad
}

// rc_infinite_loop's pinned closure (ilSolution) is the layout's: solved again,
// the same numbers, and with them the lap closes (its end on its start, facing
// the same way) and the crossing is on the underpass's line.
func TestInfiniteLoopClosure(t *testing.T) {
	ilSolving = true
	keep := ilSolution
	_, _ = InfiniteLoopRoads()
	ilSolving = false
	got := ilSolution
	ilSolution = keep
	for i := range got {
		if math.IsNaN(got[i]) {
			t.Fatalf("the closure diverged: %v (from %v)", got, keep)
		}
		if math.Abs(got[i]-keep[i]) > 1e-9 {
			s := ""
			for _, v := range got {
				s += strconv.FormatFloat(v, 'g', -1, 64) + ", "
			}
			t.Fatalf("the layout changed: ilSolution = []float64{%s}", strings.TrimSuffix(s, ", "))
		}
	}
	up, down := InfiniteLoopRoads()
	e := road.End(&down)
	if d := math.Hypot(math.Hypot(e.P[0]-up.Pos[0], e.P[1]-up.Pos[1]), e.P[2]-up.Pos[2]); d > 1e-6 || e.F[2] > -0.999999 {
		t.Fatalf("the lap doesn't close: end %v facing %v", e.P, e.F)
	}
}

// rc_infinite_loop has no long dead straights (the operator: flat, up and down
// flowing): no run of straight pieces over 120 m, the lap's join included (the
// last straight runs on into the start straight).
func TestInfiniteLoopStraights(t *testing.T) {
	up, down := InfiniteLoopRoads()
	ps := append(append([]c.RoadPiece(nil), up.Pieces...), down.Pieces...)
	n := len(ps)
	ps = append(ps, ps...) // round the join
	run, from := 0.0, 0
	for i, p := range ps {
		if p.Kind != prefabs.KindStraight || p.Boost > 0 {
			run = 0
			continue
		}
		if run == 0 {
			from = i % n
		}
		if run += p.Len; run > 120 {
			t.Fatalf("a straight run of %.0f m from piece %d", run, from)
		}
	}
}

// rc_infinite_loop's jump: every type, on the pilot (its air control on the
// rigid cars), clears the gap and comes down on the landing's knoll nearly along
// it: every touch on it (a skip or two: the first on two wheels) under 7 m/s into
// the deck (a straight slope under their arcs met the buggy 0.32 rad steeper;
// the old glued cars on a 0.3 kicker onto a short landing: 9-14 m/s on the flat).
func TestInfiniteLoopLandings(t *testing.T) {
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	m := RcInfiniteLoop()
	_, down := InfiniteLoopRoads()
	fs := road.Frames(&down)
	for _, sp := range f.Cars {
		w := sim.NewWorld(&m)
		car := sim.NewCar(sp, sim.Vec3(m.Cars[0].Pos), m.Cars[0].Yaw)
		pl := &pilot.Pilot{L: pilot.FromRoads(m.Roads)}
		flights, jumps, airFrom, wasGround := 0, 0, 0, true
		for tick := range 6000 {
			in, _ := pl.Input(sp, car, 0)
			v := car.Vel
			w.StepCar(sp, car, in, 0.01)
			if !car.OnGround && wasGround {
				airFrom = tick
			}
			if car.OnGround && !wasGround && tick-airFrom > 20 {
				flights++
				bi, bd := 0, math.Inf(1)
				for i, fr := range fs {
					if d := math.Hypot(fr.P[0]-car.Pos[0], fr.P[2]-car.Pos[2]); d < bd {
						bi, bd = i, d
					}
				}
				fr := fs[bi]
				slope := math.Asin(-fr.F[1])
				fall := math.Atan2(-v[1], math.Hypot(v[0], v[2]))
				into := math.Sqrt(v[0]*v[0]+v[1]*v[1]+v[2]*v[2]) * math.Sin(fall-slope)
				f0 := fs[0]
				before := (car.Pos[0]-f0.P[0])*f0.F[0]+(car.Pos[1]-f0.P[1])*f0.F[1]+(car.Pos[2]-f0.P[2])*f0.F[2] < 0
				if bd <= 8 && fr.S <= 60 && !before { // on the jump's landing (not a hop on the kicker, a crest, the corkscrew)
					jumps++
					t.Logf("%s: down %.0f m onto the landing road, %.1f m/s into the deck", sp.ID, fr.S, into)
				}
				if bd <= 8 && fr.S <= 60 && !before && into > 7 {
					t.Errorf("%s: came down at %v (%.0f m onto the landing, %.1f m off its line), %.1f m/s into the deck", sp.ID, car.Pos, fr.S, bd, into)
				}
			}
			wasGround = car.OnGround
		}
		if jumps < 1 || jumps > 3 {
			t.Errorf("%s: came down on the jump's landing %d times in a minute (%d flights in all)", sp.ID, jumps, flights)
		}
	}
}

// rc_infinite_loop's loop under load (the rigid cars, Car.Hold: the summed
// normal load per mass): every type, on the pilot from the grid, comes over
// the top held on by at least 0.5 g (v²/r − g at the top's 7.2 m radius, the
// centre of mass a little inside it), and nothing spikes past 10 g (the peak
// is on the way down, faster, the radius still tight: 7-9 g).
func TestInfiniteLoopLoopLoad(t *testing.T) {
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	m := RcInfiniteLoop()
	up, _ := InfiniteLoopRoads()
	s0, s1 := 0.0, 0.0
	for _, p := range up.Pieces {
		if p.Kind == prefabs.KindLoop && p.Pitch != 0 { // the helix (not its lead-in turns)
			s1 = s0 + p.Len
			break
		}
		s0 += p.Len
	}
	w := sim.NewWorld(&m)
	for _, sp := range f.Cars {
		car := sim.NewCar(sp, sim.Vec3(m.Cars[0].Pos), m.Cars[0].Yaw)
		pl := &pilot.Pilot{L: pilot.FromRoads(m.Roads)}
		speed := func() float64 {
			return math.Sqrt(car.Vel[0]*car.Vel[0] + car.Vel[1]*car.Vel[1] + car.Vel[2]*car.Vel[2])
		}
		peak, topY, topHold, topV, vIn := 0.0, math.Inf(-1), 0.0, 0.0, 0.0
		for range 3000 {
			in, _ := pl.Input(sp, car, 0)
			w.StepCar(sp, car, in, 0.01)
			s := pl.L.F[pl.I].S
			if s < s0 {
				vIn = speed()
				continue
			}
			if s > s1 {
				break
			}
			peak = math.Max(peak, car.Hold)
			if car.Pos[1] > topY {
				topY, topHold, topV = car.Pos[1], car.Hold, speed()
			}
		}
		t.Logf("%-10s in at %.1f m/s, over the top at %.1f m/s held by %.2f g, peak %.1f g", sp.ID, vIn, topV, topHold/sim.CarGrav, peak/sim.CarGrav)
		if topY-InfiniteLoopY < 12 {
			t.Errorf("%s: never reached the loop's top (%.1f m up)", sp.ID, topY-InfiniteLoopY)
		}
		if topHold < 0.5*sim.CarGrav {
			t.Errorf("%s: held on by %.2f g over the top (want 0.5 or more)", sp.ID, topHold/sim.CarGrav)
		}
		if peak > 10*sim.CarGrav {
			t.Errorf("%s: %.1f g in the loop", sp.ID, peak/sim.CarGrav)
		}
	}
}
