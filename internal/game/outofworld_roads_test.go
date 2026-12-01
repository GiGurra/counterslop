package game

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/sim"
)

// Stunt roads are part of the world: a car on the highest road of
// rc_infinite_loop (the corkscrew's top, over every box of the map) is not
// out of it. The bounds were the boxes' alone: the server sent a bot riding
// the corkscrew home (carHome) every time, mid-stunt.
func TestOutOfWorldCountsRoads(t *testing.T) {
	s := authServer(t)
	s.Map = maps.RcInfiniteLoop()
	top := sim.Vec3{}
	for i, h := range s.simWorld().Hulls {
		if i == 0 || h.Max[1] > top[1] {
			top = sim.Vec3{(h.Min[0] + h.Max[0]) / 2, h.Max[1], (h.Min[2] + h.Max[2]) / 2}
		}
	}
	lo, hi := MapBounds(s.Map.Boxes)
	if top[1] <= hi[1]+outOfWorldMargin {
		t.Fatalf("the highest road (y %.1f) is within the boxes' bounds (%v..%v): no test", top[1], lo, hi)
	}
	if s.outOfWorld(top) {
		t.Errorf("a car on the highest road (%v) is out of the world", top)
	}
	if !s.outOfWorld(sim.Vec3{top[0], top[1] + outOfWorldMargin + 1, top[2]}) {
		t.Errorf("over the highest road by more than the margin: still in the world")
	}
}

// A racer's car hung still off its wheels (two on the ground: on a rail) is a
// wreck after carHungWreck seconds, as one on its roof is; on its wheels, or
// moving, or not racing, or on a map without roads (classic tracks unchanged), it
// is not. The bots' tank came to rest on rc_infinite_loop's rail on two
// wheels in a bump at 26 m/s and sat there the rest of the race.
func TestCarHungIsAWreck(t *testing.T) {
	s := authServer(t)
	s.Map = maps.RcInfiniteLoop()
	s.Seed(1)
	s.round = newRound()
	s.cvars["mp_respawn"] = "0"
	s.cvars["mp_warmup_time"] = "0"
	s.cvars["mp_race_races"] = "1"
	p := s.join("10.0.0.1")
	p.Name, p.ready, p.Team = "alice", true, "vibe"
	s.queueCmds(p, []Cmd{{Seq: 1}})
	for range 4 {
		s.Step(1)
	}
	c := s.carByID(p.car)
	if c == nil {
		t.Fatalf("alice not in a car (phase %q)", s.round.Phase)
	}
	for s.frozen() {
		s.Step(1)
	}
	const dt = 1.0 / SimHz
	hang := func(contact int, v float64) { c.sim.Contact, c.sim.Vel = contact, sim.Vec3{v, 0, 0} }
	for _, tc := range []struct {
		name    string
		contact int
		v       float64
		rigid   bool
		want    bool
	}{
		{"hung on two wheels", 6, 0, true, true},
		{"on its wheels", 15, 0, true, false},
		{"moving", 6, 2, true, false},
		{"a map without roads", 6, 0, false, false},
	} {
		c.hung = 0
		got := false
		for k := 0; k < int(carHungWreck*SimHz)+2 && !got; k++ {
			hang(tc.contact, tc.v)
			if got = s.carHung(c, tc.rigid, dt); got && float64(k+1)*dt < carHungWreck-1e-9 {
				t.Errorf("%s: a wreck after %.2f s", tc.name, float64(k+1)*dt)
			}
		}
		if got != tc.want {
			t.Errorf("%s: wreck %v, want %v", tc.name, got, tc.want)
		}
	}
}

// Out of a race a driven car hung still off its wheels (rolled off an edge, wedged on it)
// is put back on its wheels where it lies after carHungWreck seconds (carUnstick), as one
// on its roof is; before, only a racer's was dealt with and it sat there (tk_a6d6de6b).
func TestCarHungOutOfARaceIsRighted(t *testing.T) {
	s := authServer(t)
	s.Map = maps.LabStunt()
	s.resetCars()
	s.Seed(1)
	p := s.join("10.0.0.1")
	p.Name, p.ready, p.Team = "alice", true, "vibe"
	s.queueCmds(p, []Cmd{{Seq: 1}})
	for range 4 {
		s.Step(1)
	}
	if s.raceMode() {
		t.Fatal("lab_stunt races")
	}
	c := s.cars[0]
	if err := s.seatInCar(p, c.ID); err != nil {
		t.Fatal(err)
	}
	const dt = 1.0 / SimHz
	for _, trying := range []bool{false, true} {
		c.hung, c.trying = 0, trying
		got := false
		for k := 0; k < int(carHungWreck*SimHz)+2 && !got; k++ {
			c.sim.Contact, c.sim.Vel = 6, sim.Vec3{}
			got = s.carHung(c, true, dt)
		}
		if got != trying {
			t.Fatalf("hung out of a race, its driver trying to drive %v: dealt with %v", trying, got)
		}
	}
	c.sim.Q = [4]float64{0.5, 0.5, 0.5, 0.5}
	y := c.sim.Pos[1]
	s.carUnstick(c)
	if c.sim.Q != [4]float64{} || c.sim.Pos[1] != y+1 || c.sim.HP <= 0 || p.car != c.ID {
		t.Fatalf("not righted where it lay: q %v, y %.2f (was %.2f), hp %v, driver in %d", c.sim.Q, c.sim.Pos[1], y, c.sim.HP, p.car)
	}
	// Hung beside a road's deck (off its edge, wedged on its side): back on the road, on
	// its centre line, facing along it.
	if len(s.Map.Roads) == 0 {
		t.Fatal("lab_stunt has no roads")
	}
	frs := road.Frames(&s.Map.Roads[0])
	fr := frs[len(frs)/3]
	half := s.Map.Roads[0].Profiles[0].Width/2 + s.Map.Roads[0].Profiles[0].CurbW
	c.sim.Pos = sim.Vec3{fr.P[0] + fr.R[0]*(half+1) - fr.U[0], fr.P[1] + fr.R[1]*(half+1) - fr.U[1], fr.P[2] + fr.R[2]*(half+1) - fr.U[2]}
	s.carUnstick(c)
	got, want := c.sim.Pos, sim.Vec3{fr.P[0] + fr.U[0], fr.P[1] + fr.U[1], fr.P[2] + fr.U[2]}
	if math.Hypot(math.Hypot(got[0]-want[0], got[1]-want[1]), got[2]-want[2]) > 1.5 {
		t.Fatalf("hung beside the road: righted at %.2f, not on it (%.2f)", got, want)
	}
	if d := math.Abs(math.Remainder(c.sim.Yaw-math.Atan2(-fr.F[0], -fr.F[2]), 2*math.Pi)); d > 0.2 && math.Abs(d-math.Pi) > 0.2 {
		t.Fatalf("righted beside the road facing %.2f, the road %.2f", c.sim.Yaw, math.Atan2(-fr.F[0], -fr.F[2]))
	}
}

// carreset (the driver's reset: Backspace while driving, the touch RESET): out of a race
// the car is righted, beside a road back on it; again inside carResetCooldown, refused;
// after it, done again. In a race it is a wreck (the driver back on the last gate, the
// time a wreck costs): no free teleport. A car nobody drives: nothing.
func TestCarReset(t *testing.T) {
	s := authServer(t)
	s.Map = maps.LabStunt()
	s.resetCars()
	p := s.join("10.0.0.1")
	p.Name, p.ready, p.Team = "alice", true, "vibe"
	s.queueCmds(p, []Cmd{{Seq: 1}})
	for range 4 {
		s.Step(1)
	}
	c := s.cars[1] // the wall lane's racecar, on the road at x 50 heading -z
	if s.carReset(p) {
		t.Fatal("reset a car alice doesn't drive")
	}
	if err := s.seatInCar(p, c.ID); err != nil {
		t.Fatal(err)
	}
	s.Step(1)
	c.sim.Pos, c.sim.Q = sim.Vec3{maps.StuntWallX + 10, 0, 130}, [4]float64{0, 1, 0, 0} // on its roof on the floor beside the road
	if !s.carReset(p) {
		t.Fatal("carreset refused")
	}
	if math.Abs(c.sim.Pos[0]-maps.StuntWallX) > 0.5 || c.sim.Q != [4]float64{} {
		t.Fatalf("not back on the road: %.2f q %v", c.sim.Pos, c.sim.Q)
	}
	if s.carReset(p) {
		t.Fatal("a second carreset at once: not refused")
	}
	for range int(carResetCooldown.Seconds()*SimHz) + 2 {
		s.Step(1)
	}
	if !s.carReset(p) {
		t.Fatal("carreset after the cooldown: refused")
	}
}

func TestCarResetInARaceIsAWreck(t *testing.T) {
	s := authServer(t)
	s.Map = maps.RcInfiniteLoop()
	s.Seed(1)
	s.round = newRound()
	s.cvars["mp_respawn"] = "0"
	s.cvars["mp_warmup_time"] = "0"
	s.cvars["mp_race_races"] = "1"
	p := s.join("10.0.0.1")
	p.Name, p.ready, p.Team = "alice", true, "vibe"
	s.queueCmds(p, []Cmd{{Seq: 1}})
	for range 4 {
		s.Step(1)
	}
	c := s.carByID(p.car)
	if c == nil {
		t.Fatalf("alice not in a car (phase %q)", s.round.Phase)
	}
	for s.frozen() {
		s.Step(1)
	}
	s.Step(1)
	if !s.carReset(p) || c.sim.HP > 0 {
		t.Fatalf("carreset in a race: not a wreck (hp %d)", c.sim.HP)
	}
}
