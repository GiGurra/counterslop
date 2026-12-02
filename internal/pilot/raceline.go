package pilot

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/sim"
)

// lineStep: metres between the frames of a line built from a race line.
const lineStep = 1.0

// gapDrop: a drop under a race line deeper than this is a gap it jumps;
// maxDescent: the steepest a line comes down (m a metre).
const (
	gapDrop    = 3.0
	maxDescent = 0.5
	kWindow    = 3 // frames each side the turn per metre is taken over
)

// FromRaceLine is the line of a track built from boxes (no roads): the
// closed Catmull-Rom spline through its racing line (Map.RaceLine; none: the
// gates' middles), a frame about every lineStep, on the ground under it (the
// highest box top over the point not far over the ground before it: up a
// ramp, not onto a bridge over the track), its forward along the line, its
// up the world's (tilted with a slope), its right forward x up as on a road.
// The pilot drives it as it drives roads (tk_8ad880cc: one driver).
func FromRaceLine(m *c.Map) *Line {
	var ctrl []road.Vec3
	for _, p := range m.RaceLine {
		ctrl = append(ctrl, road.Vec3(p))
	}
	if len(ctrl) == 0 {
		for _, g := range m.Checkpoints {
			ctrl = append(ctrl, road.Vec3{(g.Min[0] + g.Max[0]) / 2, g.Min[1], (g.Min[2] + g.Max[2]) / 2})
		}
	}
	l := &Line{Closed: true}
	n := len(ctrl)
	if n < 3 {
		return l
	}
	var pts []road.Vec3
	for i := range n {
		p0, p1, p2, p3 := ctrl[(i+n-1)%n], ctrl[i], ctrl[(i+1)%n], ctrl[(i+2)%n]
		seg := math.Hypot(p2[0]-p1[0], p2[2]-p1[2])
		steps := max(1, int(math.Ceil(seg/lineStep)))
		for k := range steps {
			pts = append(pts, catmull(p0, p1, p2, p3, float64(k)/float64(steps)))
		}
	}
	// The ground under each point, following it round (a ramp's top is within
	// a step or two of the last; a bridge over the track is far above it);
	// a drop of more than gapDrop is a gap the car flies over (a jump over a
	// pit): the line keeps its height over it.
	// Off a ramp's end the line comes down no steeper than maxDescent (the car
	// flies off the edge: a path down to the ground, not a cliff).
	y := ctrl[0][1]
	for i := range pts {
		step := lineStep
		if i > 0 {
			step = math.Hypot(pts[i][0]-pts[i-1][0], pts[i][2]-pts[i-1][2])
		}
		if g := groundAt(m.Boxes, pts[i][0], pts[i][2], y+3, math.Inf(-1)); g >= y-gapDrop {
			y = math.Max(g, y-maxDescent*step)
		}
		pts[i][1] = y
	}
	np := len(pts)
	s := 0.0
	for i := range pts {
		a, b := pts[i], pts[(i+1)%np]
		f := road.Vec3{b[0] - a[0], b[1] - a[1], b[2] - a[2]}
		fl := math.Sqrt(dot(f, f))
		if fl < 1e-9 {
			continue
		}
		f = road.Vec3{f[0] / fl, f[1] / fl, f[2] / fl}
		u := road.Vec3{-f[0] * f[1], 1 - f[1]*f[1], -f[2] * f[1]} // the world's up, square to the line
		ul := math.Sqrt(dot(u, u))
		u = road.Vec3{u[0] / ul, u[1] / ul, u[2] / ul}
		r := road.Vec3{f[1]*u[2] - f[2]*u[1], f[2]*u[0] - f[0]*u[2], f[0]*u[1] - f[1]*u[0]} // f x u
		l.F = append(l.F, road.Frame{P: a, R: r, U: u, F: f, S: s})
		l.Floor = append(l.Floor, 0)
		l.Stunt = append(l.Stunt, false)
		s += fl
	}
	l.Length = s
	// The turn per metre, over kWindow frames each side (a gate-to-gate line
	// kinks: a car cuts the kink, it doesn't stop for it).
	nf := len(l.F)
	l.K = make([]float64, nf)
	for i := range nf {
		a, b := l.F[(i+nf-kWindow)%nf], l.F[(i+kWindow)%nf]
		ds := b.S - a.S
		if ds < 0 {
			ds += l.Length
		}
		if ds > 1e-6 {
			l.K[i] = math.Abs(math.Atan2(a.F[0]*b.F[2]-a.F[2]*b.F[0], a.F[0]*b.F[0]+a.F[2]*b.F[2])) / ds
		}
	}
	return l
}

// FromMap is map m's line: along its roads (FromRoads), or on a map built of
// boxes, its racing line (FromRaceLine).
func FromMap(m *c.Map) *Line {
	if len(m.Roads) > 0 {
		return FromRoads(m.Roads)
	}
	return FromRaceLine(m)
}

// groundAt is the highest box top over x, z no higher than ceil (fallback:
// none under it).
func groundAt(boxes []c.Box, x, z, ceil, fallback float64) float64 {
	best := math.Inf(-1)
	for i := range boxes {
		b := &boxes[i]
		if x < b.Min[0] || x > b.Max[0] || z < b.Min[2] || z > b.Max[2] {
			continue
		}
		if t := sim.TopAt(b, x, z); t <= ceil && t > best {
			best = t
		}
	}
	if math.IsInf(best, -1) {
		return fallback
	}
	return best
}

// catmull is the Catmull-Rom spline through p1 (t 0) and p2 (t 1).
func catmull(p0, p1, p2, p3 road.Vec3, t float64) road.Vec3 {
	t2, t3 := t*t, t*t*t
	var out road.Vec3
	for a := range 3 {
		out[a] = 0.5 * (2*p1[a] + (-p0[a]+p2[a])*t + (2*p0[a]-5*p1[a]+4*p2[a]-p3[a])*t2 + (-p0[a]+3*p1[a]-3*p2[a]+p3[a])*t3)
	}
	return out
}
