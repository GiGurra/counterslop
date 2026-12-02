package sim

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
)

// carOnMovers steps car c (type typ, still, no input) secs seconds on the
// movers' clock from 0, every tick at its time (World.T), calling each after
// every tick.
func carOnMovers(t *testing.T, m *content.Map, c *Car, sp *CarSpec, secs float64, each func(k int)) {
	t.Helper()
	w := NewWorld(m)
	for k := 0; float64(k)*0.01 < secs; k++ {
		w.T = float64(k) * 0.01
		w.StepCar(sp, c, CarInput{}, 0.01)
		if each != nil {
			each(k)
		}
	}
}

// A car parked on a lift goes up with it, as a body does (its wheels'
// contacts on the mover's box carry it; tk_bae47ca7).
func TestCarRidesALift(t *testing.T) {
	sp := carSpecs(t)["buggy"]
	m := &content.Map{Name: "lift", Boxes: []content.Box{{Min: [3]float64{-20, -1, -20}, Max: [3]float64{20, -0.5, 20}}},
		Movers: []content.Mover{{Kind: content.MoverSlide, Min: [3]float64{-4, -0.5, -4}, Max: [3]float64{4, 0, 4}, Move: [3]float64{0, 3, 0}, Period: 6}}}
	c := NewCar(sp, Vec3{0, 0, 0}, 0)
	c.Q = QuatYPR(0, 0, 0)
	carOnMovers(t, m, c, sp, 2.99, nil)
	if math.Abs(c.Pos[1]-3) > 0.1 || math.Abs(c.Pos[0]) > 0.05 || math.Abs(c.Pos[2]) > 0.05 {
		t.Fatalf("at the lift's top: car at %v, want (0, 3, 0)", c.Pos)
	}
}

// A car parked on a sled sliding sideways goes along with it.
func TestCarRidesASled(t *testing.T) {
	sp := carSpecs(t)["buggy"]
	m := &content.Map{Name: "sled", Boxes: []content.Box{{Min: [3]float64{-30, -1, -20}, Max: [3]float64{30, -0.5, 20}}},
		Movers: []content.Mover{{Kind: content.MoverSlide, Min: [3]float64{-4, -0.5, -4}, Max: [3]float64{4, 0, 4}, Move: [3]float64{6, 0, 0}, Period: 12}}}
	c := NewCar(sp, Vec3{0, 0, 0}, 0)
	c.Q = QuatYPR(0, 0, 0)
	carOnMovers(t, m, c, sp, 5.99, nil)
	if math.Abs(c.Pos[0]-6) > 0.15 || math.Abs(c.Pos[2]) > 0.1 {
		t.Fatalf("at the sled's end: car at %v, want x 6", c.Pos)
	}
}

// A block sliding into a parked car pushes it along, and never into a wall:
// the car ends against the wall, outside it.
func TestCarPushedByAMoverNotThroughAWall(t *testing.T) {
	sp := carSpecs(t)["buggy"]
	m := &content.Map{Name: "push", Boxes: []content.Box{
		{Min: [3]float64{-30, -1, -20}, Max: [3]float64{30, 0, 20}}, // the floor
		{Min: [3]float64{6, 0, -5}, Max: [3]float64{7, 3, 5}},       // a wall at x 6
	}, Movers: []content.Mover{{Kind: content.MoverSlide, Min: [3]float64{-6, 0, -3}, Max: [3]float64{-4, 2, 3}, Move: [3]float64{9, 0, 0}, Period: 8}}}
	c := NewCar(sp, Vec3{0, 0, 0}, -math.Pi/2) // across the block's way: its side to it
	c.Q = QuatYPR(-math.Pi/2, 0, 0)
	half := float64(sp.Size[2] / 2)
	moved := false
	carOnMovers(t, m, c, sp, 3.99, func(k int) {
		if c.Pos[0] > 0.5 {
			moved = true
		}
		if c.Pos[0]+half > 6+0.05 {
			t.Fatalf("tick %d: the car's nose at x %.3f: into the wall at x 6", k, c.Pos[0]+half)
		}
	})
	if !moved {
		t.Fatalf("the block didn't push the car: at %v", c.Pos)
	}
}
