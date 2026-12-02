package sim

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/prefabs"
)

// One game, different maps (tk_8ad880cc): a car drives the same on a box
// track's ground as on a road's deck. The same inputs on a flat box and on a
// wide flat road at the same height give every car type the same state, bit
// for bit, step for step: no branch on "a map with roads" (the wheels ray the hulls and the
// boxes alike).
func TestCarSameOnBoxAndRoad(t *testing.T) {
	box := content.Map{Boxes: []content.Box{content.B(-300, -1, -700, 300, 0, 100, content.Concrete)}}
	pf := prefabs.RoadProfile(400, 0, 0, content.Concrete, content.Metal, content.Metal)
	rd := content.Map{Roads: []content.Road{{Name: "flat", Pos: [3]float64{0, 0, 100}, Profiles: []content.RoadProfile{pf},
		Pieces: prefabs.RoadPieces(prefabs.RoadStraight(800))}}}
	script := func(k int) CarInput { // 9 s: flat out, a turn each way, the handbrake, the brakes, reverse, coasting
		switch {
		case k < 200:
			return CarInput{Throttle: 1}
		case k < 320:
			return CarInput{Throttle: 1, Steer: 0.6}
		case k < 440:
			return CarInput{Throttle: 1, Steer: -1}
		case k < 500:
			return CarInput{Throttle: 1, Steer: 1, Handbrake: true}
		case k < 600:
			return CarInput{Throttle: -1}
		case k < 750:
			return CarInput{Throttle: -1, Steer: 0.5}
		}
		return CarInput{Steer: -0.3}
	}
	for _, typ := range carTypes {
		sp := carSpecs(t)[typ]
		wb, wr := NewWorld(&box), NewWorld(&rd)
		cb, cr := NewCar(sp, Vec3{0, 0, 0}, 0), NewCar(sp, Vec3{0, 0, 0}, 0)
		worst, at := 0.0, 0
		for k := range 900 {
			in := script(k)
			wb.StepCar(sp, cb, in, 0.01)
			wr.StepCar(sp, cr, in, 0.01)
			for i := range 3 {
				for _, d := range []float64{cb.Pos[i] - cr.Pos[i], cb.Vel[i] - cr.Vel[i], cb.W[i] - cr.W[i]} {
					if math.Abs(d) > worst {
						worst, at = math.Abs(d), k
					}
				}
			}
			if cb.Contact != cr.Contact || cb.OnGround != cr.OnGround {
				t.Fatalf("%s step %d: contact %b on the box, %b on the road", typ, k, cb.Contact, cr.Contact)
			}
		}
		if worst != 0 { // bit for bit
			t.Errorf("%s: box and road differ by up to %g (step %d): box %v, road %v", typ, worst, at, cb.Pos, cr.Pos)
		}
		if CarSpeed(cb) < 0.1 && cb.Pos == (Vec3{0, 0, 0}) {
			t.Fatalf("%s never moved", typ)
		}
	}
}
