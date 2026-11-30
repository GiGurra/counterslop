package game

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/sim"
)

// On a map with roads (lab_stunt) the cars run the stunt model: their
// orientation goes out in every snapshot (q), exact in the driver's (cb.q);
// a car on its roof is put back on its wheels, in a race with a driver it is
// a wreck.
func TestStuntCars(t *testing.T) {
	s := authServer(t)
	s.Test = true
	if err := s.ResetWorldOn("lab_stunt"); err != nil {
		t.Fatal(err)
	}
	if len(s.cars) != 6 {
		t.Fatalf("%d cars", len(s.cars))
	}
	p := s.join("10.0.9.1")
	s.mu.Lock()
	p.ready, p.Team = true, content.Vibe
	s.tickCars(0.01)
	c := s.cars[0]
	if len(c.Q) != 4 || c.sim.Q == [4]float64{} || !c.sim.OnGround {
		s.mu.Unlock()
		t.Fatalf("a stunt car: q %v, sim %+v", c.Q, c.sim)
	}
	// On its roof, nobody in it: righted where it lies.
	c.sim.Q = sim.QuatYPR(0, 0, 3.1)
	c.sim.Flip = sim.CarFlipWreck
	at := c.sim.Pos
	s.tickCars(0.01)
	s.tickCars(0.01) // (righted: its orientation from its heading again on the next step)
	if c.sim.HP <= 0 || c.sim.Flip != 0 || math.Abs(c.sim.Pos[0]-at[0]) > 0.5 || math.Abs(c.sim.Pos[2]-at[2]) > 0.5 {
		s.mu.Unlock()
		t.Fatalf("flipped, no race: %+v", c.sim)
	}
	_, up, _ := sim.CarAxes(&c.sim)
	if up[1] < 0.99 {
		s.mu.Unlock()
		t.Fatalf("not upright: up %v", up)
	}
	// The driver's self-snapshot carries the car exact, orientation included.
	s.Map.Mode = content.ModeRace
	s.teleport(p, Vec3(c.sim.Pos), 0, false, 0)
	p.car = c.ID
	if ce := s.carExactOf(p); len(ce.Q) != 4 || ce.Q[0] != c.sim.Q[0] || len(ce.W) != 3 || ce.Hold != c.sim.Hold {
		s.mu.Unlock()
		t.Fatalf("cb: %+v", ce)
	}
	// In a race, with a driver: a wreck, the driver dies.
	c.sim.Flip = sim.CarFlipWreck
	s.tickCars(0.01)
	dead, hp := p.Dead, c.sim.HP
	s.mu.Unlock()
	if !dead || hp > 0 {
		t.Fatalf("flipped in a race: driver dead %v, car hp %d", dead, hp)
	}
}
