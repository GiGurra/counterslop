package mapcheck

import (
	"strings"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
)

// A race line next to a drop needs a barrier as high as a car between them
// (EdgeProblems, tk_8ad880cc): a 10 m road over the void, its line down the
// middle, edged with a 0.7 m curb is refused (a car pushed onto the curb at a
// hairpin goes over it), with a 1.6 m rail it passes; a designed jump's gap
// under the line is not an edge; a berm rising beside it is ground.
func TestEdgeProblems(t *testing.T) {
	track := func(rail float64, gap, berm bool) c.Map {
		m := c.Map{Name: "edges", Mode: c.ModeRace}
		deck := func(x0, x1 float64) { m.Boxes = append(m.Boxes, c.B(x0, -1, -5, x1, 0, 5, c.Tarmac)) }
		if gap {
			deck(-100, -10)
			deck(10, 100)
		} else {
			deck(-100, 100)
		}
		if rail > 0 {
			m.Boxes = append(m.Boxes, c.B(-100, 0, -5.4, 100, rail, -5, c.Curb), c.B(-100, 0, 5, 100, rail, 5.4, c.Curb))
		}
		if berm {
			m.Boxes = append(m.Boxes, c.W(-100, 0, 5, 100, 2, 12, c.Tarmac, c.RampPZ))
		}
		m.RaceLine = [][3]float64{{-90, 0, 0}, {-30, 0, 0}, {30, 0, 0}, {90, 0, 0}, {30, 0, 0.1}, {-30, 0, 0.1}}
		return m
	}
	for _, tc := range []struct {
		name string
		m    c.Map
		want bool
	}{
		{"a curb", track(0.7, false, false), true},
		{"nothing", track(0, false, false), true},
		{"a rail as high as a car", track(1.6, false, false), false},
		{"a jump's gap under the line (the rails beside it)", track(1.6, true, false), false},
	} {
		p := EdgeProblems(tc.m)
		if got := len(p) > 0; got != tc.want {
			t.Errorf("%s: problems %v, want some %v", tc.name, p, tc.want)
		}
		if tc.want && len(p) > 0 && !strings.Contains(p[0], "passes") {
			t.Errorf("%s: %q", tc.name, p[0])
		}
	}
	// A berm rising on one side is driven up, not a barrier: open at its top
	// over the void it is refused; a wall a car high on its top edge guards it.
	m := track(0, false, true)
	m.Boxes = append(m.Boxes, c.B(-100, 0, -5.4, 100, 1.6, -5, c.Curb))
	if p := EdgeProblems(m); len(p) == 0 {
		t.Errorf("a berm open at its top: no problem")
	}
	m.Boxes = append(m.Boxes, c.B(-100, 0, 12, 100, 3.6, 12.4, c.Curb))
	if p := EdgeProblems(m); len(p) > 0 {
		t.Errorf("a berm walled at its top: %v", p)
	}
	// Every race track passes.
	for _, all := range []map[string]func() c.Map{maps.All, maps.Labs} {
		for name, build := range all {
			if p := EdgeProblems(build()); len(p) > 0 {
				t.Errorf("%s: %v", name, p)
			}
		}
	}
}
