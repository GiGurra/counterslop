package game

import (
	"encoding/json"
	"math"
	"strings"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/sim"
)

// On lab_stunt (as on every map: tk_8ad880cc) the cars are rigid bodies: their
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
	// On its roof, nobody in it: once it has lain there stopped for
	// CarFlipWreck, righted where it lies.
	roof := func() {
		c.sim.Q = sim.QuatYPR(c.sim.Yaw, 0, 3.1)
		c.sim.Pos[1] += 1.5
		c.sim.Vel, c.sim.W = sim.Vec3{}, sim.Vec3{}
	}
	roof()
	at := c.sim.Pos
	righted := 0
	for k := 1; k <= 400 && righted == 0; k++ {
		s.tickCars(0.01)
		if _, up, _ := sim.CarAxes(&c.sim); up[1] > 0.99 && k > 10 {
			righted = k
		}
	}
	if righted < 100*sim.CarFlipWreck || c.sim.HP <= 0 || math.Abs(c.sim.Pos[0]-at[0]) > 1.5 || math.Abs(c.sim.Pos[2]-at[2]) > 1.5 {
		s.mu.Unlock()
		t.Fatalf("flipped, no race: righted at tick %d, %+v", righted, c.sim)
	}
	s.tickCars(0.01) // (its orientation from its heading again on the step after)
	// The driver's self-snapshot carries the car exact, orientation included.
	s.Map.Mode = content.ModeRace
	s.teleport(p, Vec3(c.sim.Pos), 0, false, 0)
	p.car = c.ID
	if ce := s.carExactOf(p); len(ce.Q) != 4 || ce.Q[0] != c.sim.Q[0] || len(ce.W) != 3 || ce.Hold != c.sim.Hold {
		s.mu.Unlock()
		t.Fatalf("cb: %+v", ce)
	}
	// In a race, with a driver: a wreck, the driver dies.
	roof()
	w := s.simWorld()
	for k := 0; k < 400 && !p.Dead; k++ {
		w.StepCar(c.spec, &c.sim, sim.CarInput{}, 0.01) // (a driven car steps by its driver's commands)
		s.tickCars(0.01)
	}
	dead, hp := p.Dead, c.sim.HP
	s.mu.Unlock()
	if !dead || hp > 0 {
		t.Fatalf("flipped in a race: driver dead %v, car hp %d", dead, hp)
	}
}

// Roads are solid to lines: sight and grenades' lines (clearLine), and a
// wallbang trace stops at one (WallRoad).
func TestRoadsStopLines(t *testing.T) {
	s := authServer(t)
	if err := s.ResetWorldOn("lab_stunt"); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	// Across the roll lane's run-up (its deck 0.6 m thick, z 100), low: blocked;
	// over it: clear.
	x := 110.0
	if s.lineClear(Vec3{x - 10, 0.3, 100}, Vec3{x + 10, 0.3, 100}) {
		t.Fatal("a line through a road is clear")
	}
	if !s.lineClear(Vec3{x - 10, 2, 100}, Vec3{x + 10, 2, 100}) {
		t.Fatal("a line over a road is blocked")
	}
	// Down onto it from above.
	w := s.simWorld()
	if rt, i, f := w.RayRoads(sim.Vec3{x, 10, 100}, sim.Vec3{0, -1, 0}, 50); i < 0 || f < 0 || math.Abs(rt-(10-0.6)) > 1e-6 || w.Hulls[i].P[f][1] < 0.99 {
		t.Fatalf("down onto the deck: t %v hull %d face %d", rt, i, f)
	}
	// WallRoad: walls before the road stay, then it stops there.
	ws := []WallPass{{In: 1, Out: 1.2, Keep: 0.8}, {In: 5, Out: 5.3, Keep: 0.7}, {In: 9, Out: 9, Keep: 0}}
	if got := WallRoad(ws, 4); len(got) != 2 || got[0] != ws[0] || got[1] != (WallPass{In: 4, Out: 4, Keep: 0}) || WallStop(got, 100) != 4 {
		t.Fatalf("WallRoad: %+v", got)
	}
	if got := WallRoad(ws[2:], 20); len(got) != 1 || WallStop(got, 100) != 9 {
		t.Fatalf("WallRoad past the stop: %+v", got)
	}
}

// A car's case state never says -0 (a tiny negative yaw, rounded): Go's JSON
// keeps the sign, JS's drops it, and the lockstep run compares their JSON (the
// hovercraft's jump flies at yaw 0 exactly: "client 0, server -0").
func TestCarCaseStateNoNegativeZero(t *testing.T) {
	s := authServer(t)
	if err := s.ResetWorldOn("lab_stunt"); err != nil {
		t.Fatal(err)
	}
	p := s.join("10.0.9.2")
	s.mu.Lock()
	defer s.mu.Unlock()
	p.ready, p.Team = true, content.Vibe
	sp := s.Map.Cars[0]
	s.teleport(p, Vec3(sp.Pos), sp.Yaw, false, 0)
	if err := s.seatInCar(p, s.cars[0].ID); err != nil {
		t.Fatal(err)
	}
	c := s.carByID(p.car)
	c.sim.Yaw, c.sim.Vel = -1e-7, sim.Vec3{-1e-7, 0, 0}
	m := map[string]any{}
	s.carCaseState(p, m)
	b, _ := json.Marshal([]any{m["carYaw"], m["carVel"]})
	if strings.Contains(string(b), "-0") {
		t.Fatalf("case state %s", b)
	}
}
