package maps

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"github.com/gigurra/counterslop/internal/sim"
)

// A car driven slowly off a road's edge falls: none comes to rest past the
// deck's edge (its curb's) at its height. Every type off rc_infinite_loop's
// rail-less start straight (12 m wide and its curbs, at y 30), at angles from
// shallow to full lock, slow and slower (tk_a6d6de6b: the rigid model tips a car
// whose centre of mass is past the edge; one left on its roof on the curb is
// righted by the server, Car.Flip, and one hung there by carHung).
func TestCarsFallOffEdges(t *testing.T) {
	t.Parallel() // pure: its own data (tk_8338c680: the CI gate's go job)
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	m := RcInfiniteLoop()
	for _, sp := range f.Cars {
		for _, steer := range []float64{0.15, 0.4, 1} {
			for _, thr := range []float64{0.2, 0.5} {
				w := sim.NewWorld(&m)
				car := sim.NewCar(sp, sim.Vec3{0, InfiniteLoopY + 0.6, -5}, 0)
				for tick := range 1500 { // 3 s driving, 12 s left alone
					in := sim.CarInput{}
					if tick < 300 {
						in = sim.CarInput{Throttle: thr, Steer: -steer}
					}
					w.StepCar(sp, car, in, 0.01)
				}
				edge := ilWidth/2 + 0.8                                                  // the deck and its curb (prefabs.RoadProfile)
				off := math.Abs(car.Pos[0]) > edge && car.Pos[2] > -60 && car.Pos[2] < 5 // past the start straight's side
				if off && car.Pos[1] > InfiniteLoopY-3 && sim.CarSpeed(car) < 0.5 {
					t.Errorf("%s steer %.2f throttle %.1f: hung on the edge at %.2f (deck at y %v, its side at x ±%v)", sp.ID, steer, thr, car.Pos, InfiniteLoopY, edge)
				}
			}
		}
	}
}
