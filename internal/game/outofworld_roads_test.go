package game

import (
	"testing"

	"github.com/gigurra/counterslop/internal/content/maps"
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
