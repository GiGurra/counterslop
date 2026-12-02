package pilot

import (
	"math"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
)

// A box track's line (FromRaceLine) for every race map without roads: a
// closed run of frames about lineStep apart, each on the ground under it or
// over a jump's gap at the height it took off (never down into a pit), its
// forward along the line, up and right square to it, right = forward x up
// (as on a road), every gate passed.
func TestFromRaceLine(t *testing.T) {
	n := 0
	for _, all := range []map[string]func() c.Map{maps.All, maps.Labs} {
		for name, build := range all {
			m := build()
			if len(m.Roads) > 0 || m.Mode != c.ModeRace || m.OnFoot { // the box race tracks (on foot: no car line)
				continue
			}
			n++
			l := FromRaceLine(&m)
			if len(l.F) < 20 || !l.Closed || l.Length <= 0 || len(l.K) != len(l.F) || len(l.Floor) != len(l.F) || len(l.Stunt) != len(l.F) {
				t.Fatalf("%s: %d frames, closed %v, length %v", name, len(l.F), l.Closed, l.Length)
			}
			for i, f := range l.F {
				nx := l.F[(i+1)%len(l.F)]
				step := math.Sqrt(sq(nx.P[0]-f.P[0]) + sq(nx.P[1]-f.P[1]) + sq(nx.P[2]-f.P[2]))
				if step > 3*lineStep+gapDrop {
					t.Fatalf("%s frame %d: %.1f m to the next", name, i, step)
				}
				if math.Abs(dot(f.F, f.F)-1) > 1e-9 || math.Abs(dot(f.U, f.U)-1) > 1e-9 || math.Abs(dot(f.F, f.U)) > 1e-9 || math.Abs(dot(f.R, f.F)) > 1e-9 || f.U[1] < 0.5 {
					t.Fatalf("%s frame %d: not a frame: f %v u %v r %v", name, i, f.F, f.U, f.R)
				}
				// right = forward x up: facing -z, +x
				r := [3]float64{f.F[1]*f.U[2] - f.F[2]*f.U[1], f.F[2]*f.U[0] - f.F[0]*f.U[2], f.F[0]*f.U[1] - f.F[1]*f.U[0]}
				if math.Abs(r[0]-f.R[0])+math.Abs(r[1]-f.R[1])+math.Abs(r[2]-f.R[2]) > 1e-9 {
					t.Fatalf("%s frame %d: right %v, forward x up %v", name, i, f.R, r)
				}
				if nx.P[1] < f.P[1]-maxDescent*3*lineStep-1e-9 { // never down into a pit (a jump's gap: flown over)
					t.Fatalf("%s frame %d: drops %.1f m to the next (at %v)", name, i, f.P[1]-nx.P[1], f.P)
				}
			}
			// Every gate is passed by a frame (within 4 m of its middle across).
			for gi, g := range m.Checkpoints {
				mid := [3]float64{(g.Min[0] + g.Max[0]) / 2, 0, (g.Min[2] + g.Max[2]) / 2}
				best := math.Inf(1)
				for _, f := range l.F {
					best = math.Min(best, math.Hypot(f.P[0]-mid[0], f.P[2]-mid[2]))
				}
				w := math.Max(g.Max[0]-g.Min[0], g.Max[2]-g.Min[2])/2 + 4
				if best > w {
					t.Fatalf("%s gate %d: the line passes %.1f m from its middle", name, gi, best)
				}
			}
		}
	}
	if n < 3 {
		t.Fatalf("%d box tracks", n)
	}
}
