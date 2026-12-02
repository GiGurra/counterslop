package game

import (
	"encoding/json"
	"math"
	"slices"
	"strings"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/sim"
)

// A fall into a pit is the segfault: dead, and the body gone in a blast where
// it fell (Burst, Vanish: no corpse), carried in the snapshot state; a shot
// death is not. The next life starts clean.
func TestPitDeathBursts(t *testing.T) {
	s, v, _, now := ticketServer(t)
	s.Map.Pits = []c.Zone{{Name: "the void", Min: [3]float64{-58.1, 0, -2}, Max: [3]float64{-58, 2, 2}}}
	fling(v, Vec3{-55, 0.8, 0}, Vec3{-30, 0, 0})
	burst(s, v, 40, Cmd{}, now)
	if !v.Dead || !v.Burst || !v.Vanish {
		t.Fatalf("into the pit: dead %v burst %v vanish %v", v.Dead, v.Burst, v.Vanish)
	}
	if b, _ := json.Marshal(v); !strings.Contains(string(b), `"db":true`) {
		t.Fatalf("the snapshot's player has no burst: %s", b)
	}
	s.respawn(v)
	if v.Burst || v.Vanish || v.Dead {
		t.Fatalf("respawned: burst %v vanish %v dead %v", v.Burst, v.Vanish, v.Dead)
	}
	s.killBy(nil, v, "prompt", false)
	if v.Burst {
		t.Fatal("a shot death burst")
	}
}

// A car driven off the track into the void goes up with its driver: out of
// the world (not sent, not hit, not collided with) until the racer is back on
// the last gate in it, repaired.
func TestFallOffTrackBlowsTheCar(t *testing.T) {
	s, v, _, now := raceServer(t, "2")
	goRace(t, s, now)
	c := s.carByID(v.car)
	c.sim = *sim.NewCar(c.spec, sim.Vec3{-55, 0, 27}, math.Pi) // past the north barrier, over the void
	c.sync()
	for range 300 {
		ticks(s, 1, now, map[*Player]Cmd{v: {F: 1}})
		if v.Dead {
			break
		}
	}
	if !v.Dead || !v.Burst {
		t.Fatalf("over the edge: dead %v burst %v", v.Dead, v.Burst)
	}
	if slices.Contains(s.carsSent(), c) || !c.out() || c.HP > 0 {
		t.Fatalf("the car after its driver's fall: sent %v out %v hp %d", slices.Contains(s.carsSent(), c), c.out(), c.HP)
	}
	if d := s.carDiscs(nil); len(d) != countDiscs(s, c) {
		t.Fatalf("a blown car still collides: %d discs", len(d))
	}
	ticks(s, int((raceRespawnSecs+0.2)*SimHz), now, nil)
	c = s.carByID(s.racer(v).Car)
	if v.Dead || v.Burst || c.out() || !slices.Contains(s.carsSent(), c) || c.HP != c.MaxHP {
		t.Fatalf("back: dead %v burst %v out %v sent %v hp %d", v.Dead, v.Burst, c.out(), slices.Contains(s.carsSent(), c), c.HP)
	}
}

// countDiscs: the discs of every car but blown.
func countDiscs(s *Server, blown *Car) int {
	n := 0
	for _, o := range s.cars {
		if o != blown {
			n += len(sim.CarDiscs(o.spec, &o.sim, nil))
		}
	}
	return n
}
