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
