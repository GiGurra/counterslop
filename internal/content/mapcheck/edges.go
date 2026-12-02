package mapcheck

import (
	"fmt"
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/pilot"
	"github.com/gigurra/counterslop/internal/sim"
)

// The race line's edges (tk_8ad880cc): where the line the cars (and the
// bots: internal/pilot) drive passes within edgeReach of a drop, a barrier
// at least edgeWall over the ground beside it stands between them. A curb is
// not one (a car pushed onto it at a hairpin goes over it into the void), nor
// a berm (a slope: cars drive up it, and the walk goes on up it, to its end).
const (
	edgeReach = 6.0 // m from the line: a car length and half its width
	edgeWall  = 1.6 // m over the ground: the tallest car (the tank)
	edgeDrop  = 3.0 // m down: a drop (less: a step down, driven off)
	edgeRise  = 0.3 // m up: rising ground (a berm), walked on past edgeReach
	edgeStep  = 0.25
)

// edgeDirs: the ways looked from the line, (right, forward): square to it
// each side, and 45° ahead and behind (a berm's open end).
var edgeDirs = [][2]float64{{1, 0}, {-1, 0}, {1, 1}, {1, -1}, {-1, 1}, {-1, -1}}

// EdgeProblems is a race map's (built of boxes: its roads carry their own
// rails) unguarded edges along its line: one per run of frames, where it
// starts.
func EdgeProblems(m c.Map) []string {
	if m.Mode != c.ModeRace || m.OnFoot || len(m.Roads) > 0 {
		return nil
	}
	l := pilot.FromRaceLine(&m)
	n := len(l.F)
	var out []string
	open := false
	for i, f := range l.F {
		y := f.P[1]
		bad := ""
		// A drop under the line itself, here or along it, is a jump's gap: flown over.
		gap := func(along float64) bool {
			for a := along - 1.5; a <= along+1.5; a++ {
				j := (i + int(math.Round(a)) + 2*n) % n
				if !onDeck(m.Boxes, l.F[j].P[0], l.F[j].P[2], l.F[j].P[1]) {
					return true
				}
			}
			return false
		}
		if !gap(0) {
			for _, dir := range edgeDirs {
				k := math.Hypot(dir[0], dir[1])
				dx, dz := (dir[0]*f.R[0]+dir[1]*f.F[0])/k, (dir[0]*f.R[2]+dir[1]*f.F[2])/k
				if d, ok := unguarded(m.Boxes, f.P[0], f.P[2], y, dx, dz); ok && (dir[1] == 0 || !gap(dir[1]/k*d)) {
					bad = fmt.Sprintf("the race line at %.0f %.0f %.0f (s %.0f) passes %.1f m from a drop with no barrier %.1f m high between", f.P[0], f.P[1], f.P[2], f.S, d, edgeWall)
					break
				}
			}
		}
		if bad != "" && !open {
			out = append(out, bad)
		}
		open = bad != ""
	}
	return out
}

// unguarded: walking from x, z (the deck at y) along dx, dz (horizontal,
// unit) within edgeReach (further while on rising ground: a berm, up to
// twice that), the first drop before any barrier: how far. At each step:
// a top edgeWall over the ground before it is a barrier; else the highest
// top at about the ground's level or up (a bridge overhead is not ground) is
// the ground, under edgeDrop down from it before; lower or nothing is a drop.
func unguarded(boxes []c.Box, x, z, y, dx, dz float64) (float64, bool) {
	g := y
	for d := edgeStep; d <= 2*edgeReach+1e-9; d += edgeStep {
		px, pz := x+dx*d, z+dz*d
		if wall(boxes, px, pz, g) {
			return 0, false
		}
		top, ok := ground(boxes, px, pz, g)
		if !ok || top < g-edgeDrop {
			return d, true
		}
		g = top
		if d >= edgeReach && g < y+edgeRise {
			return 0, false
		}
	}
	return 0, false
}

// wall: at x, z something stands at a car's bumper over the ground's level
// (g), and what stands there (boxes stacked: a rail on its base) reaches
// edgeWall over it: a rail, beside a ramp too (its top a rail over the
// slope); never a berm, walked up a step at a time.
func wall(boxes []c.Box, x, z, g float64) bool {
	bumper, top := false, math.Inf(-1)
	for i := range boxes {
		b := &boxes[i]
		if x < b.Min[0] || x > b.Max[0] || z < b.Min[2] || z > b.Max[2] || b.Min[1] > g+edgeWall {
			continue
		}
		t := sim.TopAt(b, x, z)
		if b.Min[1] <= g+0.6 && t >= g+0.6 {
			bumper = true
		}
		top = math.Max(top, t)
	}
	return bumper && top >= g+edgeWall-0.05
}

// ground: the highest top at x, z of the boxes reaching from under the
// ground's level (g) up past it, their bottom at most a car's step over it,
// and no higher than a step up (a curb, a berm's next metre).
func ground(boxes []c.Box, x, z, g float64) (float64, bool) {
	best, ok := math.Inf(-1), false
	for i := range boxes {
		b := &boxes[i]
		if x < b.Min[0] || x > b.Max[0] || z < b.Min[2] || z > b.Max[2] || b.Min[1] > g+0.6 {
			continue
		}
		if t := sim.TopAt(b, x, z); t < g+edgeWall-0.05 && t > best {
			best, ok = t, true
		}
	}
	return best, ok
}

// onDeck: ground at x, z within edgeDrop under the deck (y).
func onDeck(boxes []c.Box, x, z, y float64) bool {
	g, ok := ground(boxes, x, z, y)
	return ok && g > y-edgeDrop
}
