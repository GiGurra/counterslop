package sim

import (
	"math"
	"slices"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/content/prefabs"
	"github.com/gigurra/counterslop/internal/road"
)

// The seat: a stunt car upright has the classic seat; rolled onto its side,
// the seat swings out sideways with it.
func TestCarSeatStunt(t *testing.T) {
	sp := carSpecs(t)["buggy"]
	c := NewCar(sp, Vec3{0, 0, 0}, 0.7)
	flat := CarSeatWorld(sp, c)
	c.Q = QuatYPR(0.7, 0, 0)
	if s := CarSeatWorld(sp, c); math.Abs(s[0]-flat[0])+math.Abs(s[1]-flat[1])+math.Abs(s[2]-flat[2]) > 1e-9 {
		t.Fatalf("upright: %v, classic %v", s, flat)
	}
	c.Q = QuatYPR(0.7, 0, math.Pi/2)
	if s := CarSeatWorld(sp, c); math.Abs(s[0]-flat[0])+math.Abs(s[1]-flat[1])+math.Abs(s[2]-flat[2]) < 0.3 {
		t.Fatalf("on its side: %v, upright %v", s, flat)
	}
}

// boxDist: outside a box along each axis, inside it, and over a wedge's slope.
func TestBoxDist(t *testing.T) {
	b := content.B(0, 0, 0, 2, 2, 2, content.Concrete)
	for _, c := range []struct {
		p Vec3
		d float64
		n Vec3
	}{{Vec3{-1, 1, 1}, 1, Vec3{-1, 0, 0}}, {Vec3{1, 5, 1}, 3, Vec3{0, 1, 0}}, {Vec3{1, 1, 2.5}, 0.5, Vec3{0, 0, 1}}, {Vec3{1, 1.5, 1}, -0.5, Vec3{0, 1, 0}}} {
		if d, n := boxDist(&b, c.p); math.Abs(d-c.d) > 1e-9 || n != c.n {
			t.Fatalf("%v: %v %v, want %v %v", c.p, d, n, c.d, c.n)
		}
	}
	wd := content.W(0, 0, 0, 2, 2, 2, content.Concrete, content.RampPX) // rises to +x, 45°
	d, n := boxDist(&wd, Vec3{0, 2, 1})                                 // over the low edge, 2 m up: √2 from the slope
	if math.Abs(d-math.Sqrt2) > 1e-9 || math.Abs(n[0]+math.Sqrt2/2) > 1e-9 || math.Abs(n[1]-math.Sqrt2/2) > 1e-9 {
		t.Fatalf("wedge: %v %v", d, n)
	}
}

// A stunt car hits a wall (a box across its lane) hard and another car's disc,
// and stops against both; the impact damps its spin.
func TestStuntBodyWallsAndCars(t *testing.T) {
	m := maps.LabStunt()
	x := maps.StuntRollX
	m.Boxes = append(m.Boxes, content.B(x-10, 0, 90, x+10, 4, 91, content.Concrete))
	w := NewWorld(&m)
	sp := carSpecs(t)["buggy"]
	c := NewCar(sp, Vec3{x, maps.StuntDeck, 140}, 0)
	c.W = Vec3{0, 0.4, 0} // spinning
	for k := range 500 {
		in := CarInput{Throttle: 1}
		if k >= 350 { // into the wall, then let go: it settles against it
			in = CarInput{}
		}
		w.StepCar(sp, c, in, 0.01)
	}
	if c.Pos[2] < 91 || c.Pos[2] > 95 || vLen(c.Vel) > 1 {
		t.Fatalf("into the wall: pos %v speed %v", c.Pos, CarForward(c))
	}
	// A car parked ahead (a disc): stopped by it; one exactly on it: pushed out.
	w = NewWorld(&m)
	w.Cars = []CarDisc{{X: x, Z: 120, R: 1.5, Y0: 0, Y1: 3}}
	c = NewCar(sp, Vec3{x, maps.StuntDeck, 140}, 0)
	for range 300 {
		w.StepCar(sp, c, CarInput{Throttle: 1}, 0.01)
	}
	if c.Pos[2] < 121 {
		t.Fatalf("through the car: %v", c.Pos)
	}
	w.Cars = []CarDisc{{X: c.Pos[0], Z: c.Pos[2], R: 1.5, Y0: 0, Y1: 3}}
	p := c.Pos
	w.StepCar(sp, c, CarInput{}, 0.01)
	if math.Hypot(c.Pos[0]-p[0], c.Pos[2]-p[2]) < 1 {
		t.Fatalf("on a car: not pushed out: %v from %v", c.Pos, p)
	}
}

// Odd corners: a car with wheelspin (Slip) loses grip, a very fast one steps
// in at most 6 sub-steps (4 classic) and stays sane, a world without roads has
// no road rays, carAtan2 straight down.
func TestStuntCorners(t *testing.T) {
	w, _ := stuntWorld(t)
	sp := carSpecs(t)["buggy"]
	c := NewCar(sp, Vec3{maps.StuntRollX, maps.StuntDeck, 140}, 0)
	c.Slip = 1
	c.Vel = Vec3{3, 0, -10}
	w.StepCar(sp, c, CarInput{Throttle: 1, Steer: 1}, 0.01)
	if math.IsNaN(c.Pos[0]) {
		t.Fatal("slip: NaN")
	}
	c = NewCar(sp, Vec3{maps.StuntRollX, maps.StuntDeck, 140}, 0)
	c.Vel = Vec3{0, 0, -400}
	w.StepCar(sp, c, CarInput{}, 0.01)
	if c.Pos[2] > 140-3.9 || math.IsNaN(c.Pos[1]) {
		t.Fatalf("fast: %v", c.Pos)
	}
	m := content.Map{Boxes: []content.Box{content.B(-50, -1, -50, 50, 0, 50, content.Concrete)}}
	flat := NewWorld(&m)
	c = NewCar(sp, Vec3{0, 0, 0}, 0)
	c.Vel = Vec3{0, 0, -400}
	flat.StepCar(sp, c, CarInput{}, 0.01)
	if c.Pos[2] > -3.9 {
		t.Fatalf("classic fast: %v", c.Pos)
	}
	if tt, _, _, _, ok := flat.stuntRay(Vec3{0, 1, 0}, Vec3{0, -1, 0}, 5); !ok || math.Abs(tt-1) > 1e-9 {
		t.Fatalf("stuntRay without roads: %v %v", tt, ok)
	}
	if tt, i, f := flat.RayRoads(Vec3{0, 1, 0}, Vec3{0, -1, 0}, 5); tt != 5 || i != -1 || f != -1 {
		t.Fatal("RayRoads without roads")
	}
	if tt, i, _ := w.RayRoads(Vec3{maps.StuntRollX, 5, 100}, Vec3{0, -1, 0}, 50); i < 0 || math.Abs(tt-(5-maps.StuntDeck)) > 1e-6 {
		t.Fatalf("RayRoads onto a deck: %v %d", tt, i)
	}
	b := NewBody(Vec3{0, 0, 0})
	flat.hullsStep(b, true, 0.1) // (no roads: nothing)
	if carAtan2(-1, 0) != -math.Pi/2 || carAtan2(0, 0) != 0 {
		t.Fatal("carAtan2")
	}
}

// Off a kicker's lip from any phase of the step: a front wheel's probe just
// past the edge (the car pitched up: the probe leans back) finds the road's
// vertical end face; that is no ground, so the car leaves the lip still
// climbing, never turned straight down (rc_infinite_loop's racecar: off the
// lip at -12 m/s down, into the gap).
func TestStuntLipEndFace(t *testing.T) {
	t.Parallel() // pure: its own data (tk_8338c680: the CI gate's go job)
	w, m := stuntWorld(t)
	for _, typ := range carTypes {
		sp := carSpecs(t)[typ]
		fr := laneFrames(m, "jump")
		for k := range 40 {
			c := NewCar(sp, vAdd(fr[0].P, fr[0].F, 2+float64(k)*0.031), 0)
			d := &stuntDriver{fr: fr, sp: sp}
			for range 1200 {
				w.StepCar(sp, c, d.input(c), 0.01)
				if !c.OnGround && c.Pos[1] > 5 {
					break
				}
			}
			if c.OnGround || c.Vel[1] < 2 {
				t.Fatalf("%s, offset %d: off the lip at %v going %v (ground %v)", typ, k, c.Pos, c.Vel, c.OnGround)
			}
		}
	}
}

// A boost pad (RoadPiece.Boost) sets a timed push going (Car.Pad): a car
// that crosses even a short pad is pushed hard (carBoostA) for CarPadTime
// after it, up to the pad's speed or its own top + CarPadOver if more, the
// hovercraft too, and then coasts; the push fades out over its last carPadFade.
func TestStuntBoostPad(t *testing.T) {
	pf := prefabs.RoadProfile(12, 0, 0, content.Concrete, content.Metal, content.Metal)
	pad := func(l, v float64) content.Map {
		return content.Map{Boxes: []content.Box{content.B(-50, -1, -400, 50, 0, 50, content.Concrete)},
			Roads: []content.Road{{Name: "pad", Pos: [3]float64{0, 0.6, 20}, Profiles: []content.RoadProfile{pf},
				Pieces: prefabs.RoadPieces(prefabs.RoadStraight(20), prefabs.RoadBoost(l, v), prefabs.RoadStraight(300))}}}
	}
	if hs := road.Compile(pad(30, 40).Roads); !slices.ContainsFunc(hs, func(h road.Hull) bool { return h.Boost == 40 && h.Mat == content.BoostPad }) {
		t.Fatal("no boost pad hull")
	}
	for _, padV := range []float64{40, 20} { // over every type's top + CarPadOver; under it
		m := pad(4, padV) // a short pad: z 0 to -4, crossed in a tenth of a second
		w := NewWorld(&m)
		for _, typ := range carTypes {
			sp := carSpecs(t)[typ]
			want := math.Max(padV, sp.TopSpeed+CarPadOver)
			c := NewCar(sp, Vec3{0, 0.6, 15}, 0)
			c.Vel = Vec3{0, 0, -10}
			for c.Pos[2] > 0 {
				w.StepCar(sp, c, CarInput{}, 0.01)
			}
			v0, n := CarForward(c), 0
			for c.Pos[2] > -4 { // over the pad
				w.StepCar(sp, c, CarInput{}, 0.01)
				n++
			}
			if c.Pad < CarPadTime-0.02 || c.PadV != want {
				t.Fatalf("pad %v, %s: off the pad with Pad %v PadV %v, want %v and %v", padV, typ, c.Pad, c.PadV, CarPadTime, want)
			}
			// Hard: 70 m/s² is 0.7 m/s a step at 10 m/s under the target.
			if gain := CarForward(c) - v0; gain < float64(n)*0.6 {
				t.Fatalf("pad %v, %s: gained %v m/s over %d steps on the pad", padV, typ, gain, n)
			}
			// It goes on after the pad: up to the target in the boost's time, no further.
			top := 0.0
			for range int(CarPadTime*100) + 5 {
				w.StepCar(sp, c, CarInput{}, 0.01)
				top = math.Max(top, CarForward(c))
			}
			if top < want-1.5 || top > want+0.5 {
				t.Fatalf("pad %v, %s: %v m/s at most in the boost after the pad, want ~%v", padV, typ, top, want)
			}
			if c.Pad != 0 || c.PadV != 0 {
				t.Fatalf("pad %v, %s: still boosting (%v s, %v m/s) after %v s", padV, typ, c.Pad, c.PadV, CarPadTime)
			}
			// Then it coasts: slower, but keeping most of it.
			for range 100 {
				w.StepCar(sp, c, CarInput{}, 0.01)
			}
			if v := CarForward(c); v < want*0.6 || v > top {
				t.Fatalf("pad %v, %s: a second after the boost at %v m/s", padV, typ, v)
			}
		}
	}
}
