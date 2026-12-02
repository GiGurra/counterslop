package sim

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
)

// Gravity is one environment parameter (MoveRules.Gravity: sv_gravity, or a
// map's Rules pin): every kind keeps its own tuned g as a share of it, so
// halving it halves a falling player's and a falling car's acceleration (and
// 0 is the default, the same bits as ever; negative: none) (tk_befe0674).
func TestEnvironmentGravityScalesEveryKind(t *testing.T) {
	fall := func(g float64) (player, car float64) {
		w := NewWorld(&content.Map{Name: "void"})
		w.Move.Gravity = g
		b := NewBody(Vec3{0, 100, 0})
		w.Step(b, Input{}, 0.01)
		sp := carSpecs(t)["buggy"]
		c := NewCar(sp, Vec3{0, 100, 0}, 0)
		c.Q = QuatYPR(0, 0, 0)
		w.StepCar(sp, c, CarInput{}, 0.01)
		return -b.Vel[1] / 0.01, -c.Vel[1] / 0.01
	}
	p0, c0 := fall(0)
	if math.Abs(p0-Grav) > 1e-9 || math.Abs(c0-CarGrav) > 1e-6 {
		t.Fatalf("default: a player falls at %.6f m/s², a car at %.6f (want %v, %v)", p0, c0, Grav, CarGrav)
	}
	if p, c := fall(Grav); p != p0 || c != c0 {
		t.Fatalf("sv_gravity at its default (%v): player %v car %v, want the same bits %v %v", Grav, p, c, p0, c0)
	}
	if p, c := fall(Grav / 2); math.Abs(p-p0/2) > 1e-9 || math.Abs(c-c0/2) > 1e-6 {
		t.Fatalf("half gravity: a player falls at %.6f m/s², a car at %.6f (want %.6f, %.6f)", p, c, p0/2, c0/2)
	}
	if p, c := fall(-1); p != 0 || math.Abs(c) > 1e-9 {
		t.Fatalf("no gravity: a player falls at %v m/s², a car at %v", p, c)
	}
}

// A car falls by the gravity zone holding its centre of mass, as a body does
// (the Moon, a ship's cabin, space): in a half-gravity zone at half its g,
// outside it at its own (tk_bae47ca7).
func TestCarsFeelGravityZones(t *testing.T) {
	m := content.Map{Name: "moon", GravZones: []content.GravZone{{Name: "moon", Min: [3]float64{-50, 0, -50}, Max: [3]float64{50, 200, 50}, G: 0.5}}}
	w := NewWorld(&m)
	sp := carSpecs(t)["buggy"]
	fall := func(x float64) float64 {
		c := NewCar(sp, Vec3{x, 100, 0}, 0)
		c.Q = QuatYPR(0, 0, 0)
		w.StepCar(sp, c, CarInput{}, 0.01)
		return -c.Vel[1] / 0.01
	}
	if in, out := fall(0), fall(80); math.Abs(in-CarGrav/2) > 1e-6 || math.Abs(out-CarGrav) > 1e-6 {
		t.Fatalf("a car falls at %.6f m/s² in the half-g zone, %.6f outside (want %v, %v)", in, out, CarGrav/2, CarGrav)
	}
}
