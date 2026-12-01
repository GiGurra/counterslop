package sim

import (
	"math"

	"github.com/gigurra/counterslop/internal/road"
)

// Bodies on foot against the roads (docs/stunt-racing.md): after a sub-step's
// moves against the boxes, the body's hull (an axis-aligned box) is pushed
// out of the road hulls it overlaps, along the separating axis it overlaps
// least (the hull's face normals and the three axes: exact for a box against
// a convex hull but the edge-edge axes, which only make it a hair
// conservative at edges). A walkable face (normal y >= MinGroundNY) lifts it
// straight up onto it (it stands there, as on a wedge's slope); a step of up
// to stepUp onto one is taken from the ground (a curb); anything steeper
// pushes it off along the normal and takes the speed into it (it slides).
// Walking down a road it stays on it, as down a ramp (the snap).

// roadOverlap is how far the box lo..hi is into hull h along the axis it is
// least into (> 0: overlapping), the outward direction to push it along,
// and, separately, how far it would have to rise straight up to stand on the
// hull's most upward walkable face (top: < 0 none).
func roadOverlap(h *road.Hull, lo, hi Vec3) (float64, Vec3, float64) {
	best, bn := math.Inf(1), Vec3{0, 0, 0}
	for a := range 3 {
		d1, d2 := hi[a]-h.Min[a], h.Max[a]-lo[a]
		if d1 <= 0 || d2 <= 0 {
			return 0, bn, -1
		}
		if d1 < best {
			best, bn = d1, Vec3{0, 0, 0}
			bn[a] = -1
		}
		if d2 < best {
			best, bn = d2, Vec3{0, 0, 0}
			bn[a] = 1
		}
	}
	c := Vec3{float64((lo[0] + hi[0]) / 2), float64((lo[1] + hi[1]) / 2), float64((lo[2] + hi[2]) / 2)}
	e := Vec3{float64((hi[0] - lo[0]) / 2), float64((hi[1] - lo[1]) / 2), float64((hi[2] - lo[2]) / 2)}
	top, ny := -1.0, 0.0
	for q := range h.P {
		pl := h.P[q]
		r := float64(math.Abs(pl[0])*e[0]) + float64(math.Abs(pl[1])*e[1]) + float64(math.Abs(pl[2])*e[2])
		d := pl[3] - (float64(pl[0]*c[0]) + float64(pl[1]*c[1]) + float64(pl[2]*c[2]) - r) // how far the box's deepest corner is under the plane
		if d <= 0 {
			return 0, bn, -1
		}
		if d < best {
			best, bn = d, Vec3{pl[0], pl[1], pl[2]}
		}
		if pl[1] >= MinGroundNY && pl[1] > ny {
			top, ny = d/pl[1], pl[1]
		}
	}
	return best, bn, top
}

// hullsOut pushes body s out of the road hulls (one pass, then a second for
// what the first pushed it into); stepping: it was on the ground as the
// sub-step began (a step up is taken). It is whether it stood on one.
func (w *World) hullsOut(s *Body, stepping bool) bool {
	stood := false
	for range 2 {
		lo := Vec3{s.Pos[0] - R, s.Pos[1], s.Pos[2] - R}
		hi := Vec3{s.Pos[0] + R, s.Pos[1] + s.H, s.Pos[2] + R}
		hit := false
		nn := w.Grid.NearN(lo, hi)
		for k := 0; k < nn; k++ {
			h := &w.Hulls[w.Grid.Buf[k]]
			lo = Vec3{s.Pos[0] - R, s.Pos[1], s.Pos[2] - R}
			hi = Vec3{s.Pos[0] + R, s.Pos[1] + s.H, s.Pos[2] + R}
			depth, n, top := roadOverlap(h, lo, hi)
			if depth <= 0 {
				continue
			}
			hit = true
			if top >= 0 && (n[1] >= MinGroundNY || stepping && top <= stepUp) {
				s.Pos[1] += top // onto it
				if s.Vel[1] < 0 {
					s.Vel[1] = 0
				}
				s.OnGround = true
				stood = true
				continue
			}
			s.Pos = Vec3{s.Pos[0] + float64(n[0]*depth), s.Pos[1] + float64(n[1]*depth), s.Pos[2] + float64(n[2]*depth)}
			if vn := float64(s.Vel[0]*n[0]) + float64(s.Vel[1]*n[1]) + float64(s.Vel[2]*n[2]); vn < 0 {
				s.Vel = Vec3{s.Vel[0] - float64(vn*n[0]), s.Vel[1] - float64(vn*n[1]), s.Vel[2] - float64(vn*n[2])}
			}
		}
		if !hit {
			break
		}
	}
	return stood
}

// hullsStep is the sub-step's end against the roads: out of them, and
// walking off a road's surface downhill it stays on it (within snap below).
func (w *World) hullsStep(s *Body, wasGround bool, snap float64) {
	if w.Grid == nil || len(w.Hulls) == 0 {
		return
	}
	w.hullsOut(s, wasGround)
	if !wasGround || s.OnGround || s.Vel[1] > 0 {
		return
	}
	p := s.Pos
	s.Pos[1] -= snap
	if !w.hullsOut(s, false) {
		s.Pos = p
		return
	}
	s.OnGround = true
}

// RayRoads is where the ray o + t·d first meets a road within maxT: t
// (maxT: none), the hull's index and the face it enters (-1, -1: none).
// Bullets, sight lines and grenades' lines stop there (roads are solid,
// never shot through).
func (w *World) RayRoads(o, d Vec3, maxT float64) (float64, int, int) {
	if w.Grid == nil || len(w.Hulls) == 0 {
		return maxT, -1, -1
	}
	return w.Grid.Ray(w.Hulls, road.Vec3(o), road.Vec3(d), maxT)
}
