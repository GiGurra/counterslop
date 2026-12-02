package game

import (
	"math"
	"math/rand"
	"reflect"
	"slices"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/sim"
)

// The server's map queries over its box tree (mapTree, tk_70f1e58b) answer
// as the scans over every box they replaced (kept here as the reference):
// rays and sight lines, a grenade's first box, a bot's segment and disc, the
// floors and grounds under a point, on every map, at random points, many on
// or next to a box.
func TestMapTreeQueriesAreScans(t *testing.T) {
	for _, name := range maps.Order {
		s := authServer(t)
		s.Map = maps.All[name]()
		m := &s.Map
		r := rand.New(rand.NewSource(5))
		lo, hi := Vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, Vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}
		for _, b := range m.Boxes {
			for a := 0; a < 3; a++ {
				lo[a], hi[a] = math.Min(lo[a], b.Min[a]), math.Max(hi[a], b.Max[a])
			}
		}
		pt := func() Vec3 {
			if r.Intn(2) == 0 { // on or next to a box: its top, a face
				b := &m.Boxes[r.Intn(len(m.Boxes))]
				p := Vec3{b.Min[0] + r.Float64()*(b.Max[0]-b.Min[0]), b.Max[1], b.Min[2] + r.Float64()*(b.Max[2]-b.Min[2])}
				p[1] = sim.TopAt(b, p[0], p[2]) + []float64{0, 0.01, -0.01, 0.3, 1}[r.Intn(5)]
				if r.Intn(3) == 0 {
					p[0] = b.Max[0] + []float64{0, 0.05, 0.2, -0.05}[r.Intn(4)]
				}
				return p
			}
			return Vec3{lo[0] + r.Float64()*(hi[0]-lo[0]), lo[1] + r.Float64()*(hi[1]-lo[1]+2), lo[2] + r.Float64()*(hi[2]-lo[2])}
		}
		for i := 0; i < 3000; i++ {
			o, e := pt(), pt()
			if i%5 == 0 {
				e = Vec3{o[0] + (r.Float64()-0.5)*8, o[1] + (r.Float64()-0.5)*2, o[2] + (r.Float64()-0.5)*8}
			}
			d := Vec3{e[0] - o[0], e[1] - o[1], e[2] - o[2]}
			if i%4 == 0 {
				d[1] = 0
			}
			if l := math.Sqrt(d[0]*d[0] + d[1]*d[1] + d[2]*d[2]); l > 1e-6 {
				u := Vec3{d[0] / l, d[1] / l, d[2] / l}
				if a, b := s.mapDistance(o, u), mapDistance(m, o, u); math.Float64bits(a) != math.Float64bits(b) {
					t.Fatalf("%s mapDistance(%v, %v): tree %v, scan %v", name, o, u, a, b)
				}
				for _, lim := range []float64{l, l * 0.5, 0.3} {
					if a, b := s.boxesClear(o, u, lim), boxesClear(m, o, u, lim); a != b {
						t.Fatalf("%s boxesClear(%v, %v, %v): tree %v, scan %v", name, o, u, lim, a, b)
					}
				}
			}
			if a, b := s.nadeHit(o), scanNadeHit(m, o); a != b {
				t.Fatalf("%s nadeHit(%v): tree %v, scan %v", name, o, a, b)
			}
			rr := []float64{0.2, 0.4, 0.8}[i%3]
			if a, b := s.segmentClear(o, e, rr), scanSegmentClear(m, o, e, rr); a != b {
				t.Fatalf("%s segmentClear(%v, %v, %v): tree %v, scan %v", name, o, e, rr, a, b)
			}
			if a, b := s.pointFree(o, rr), scanPointFree(m, o, rr); a != b {
				t.Fatalf("%s pointFree(%v): tree %v, scan %v", name, o, a, b)
			}
			if a, b := s.floorAlong(o, e), scanFloorAlong(s, o, e); a != b {
				t.Fatalf("%s floorAlong(%v, %v): tree %v, scan %v", name, o, e, a, b)
			}
			if a, b := s.solidNear(o), scanSolidNear(m, o); a != b {
				t.Fatalf("%s solidNear(%v): tree %v, scan %v", name, o, a, b)
			}
			for _, c := range []struct {
				what     string
				got, ref float64
			}{
				{"floorBelow", s.floorBelow(o), scanFloor(m, o, 0.3)},
				{"floorUnder", s.floorUnder(o), scanFloor(m, o, 1.6)},
				{"groundTop", s.groundTop(o[0], o[2]), scanFloor(m, Vec3{o[0], math.Inf(1), o[2]}, 0)},
			} {
				if math.Float64bits(c.got) != math.Float64bits(c.ref) {
					t.Fatalf("%s %s(%v): tree %v, scan %v", name, c.what, o, c.got, c.ref)
				}
			}
		}
	}
}

func scanNadeHit(m *content.Map, p Vec3) int {
	for i := range m.Boxes {
		b := &m.Boxes[i]
		if p[0]+nadeRadius > b.Min[0] && p[0]-nadeRadius < b.Max[0] &&
			p[1]+nadeRadius > b.Min[1] && p[1]-nadeRadius < b.Max[1] &&
			p[2]+nadeRadius > b.Min[2] && p[2]-nadeRadius < b.Max[2] &&
			(!sim.IsWedge(b) || !sim.AboveSlope(b, p[0], p[1]-nadeRadius, p[2], nadeRadius)) {
			return i
		}
	}
	return -1
}

func scanSegmentClear(m *content.Map, a, b Vec3, r float64) bool {
	lo, hi := math.Min(a[1], b[1])+0.45, math.Max(a[1], b[1])+1.7
	for _, bx := range m.Boxes {
		if bx.Max[1] <= lo || bx.Min[1] >= hi {
			continue
		}
		if sim.IsWedge(&bx) && sim.Walkable(&bx) {
			if !rampClear(&bx, a, b, r) {
				return false
			}
			continue
		}
		mn := Vec3{bx.Min[0] - r, -1, bx.Min[2] - r}
		mx := Vec3{bx.Max[0] + r, 1, bx.Max[2] + r}
		d := Vec3{b[0] - a[0], 0, b[2] - a[2]}
		o := Vec3{a[0], 0, a[2]}
		if t := rayAABB(o, d, mn, mx); t >= 0 && t <= 1 {
			return false
		}
	}
	for _, wx := range m.Water { // as segmentClear (no boxes in it)
		if wx.Max[1] < lo-0.45-4 || wx.Min[1] >= hi || inWaterXZ(&wx, a) {
			continue
		}
		mn, mx := Vec3{wx.Min[0] - r, -1, wx.Min[2] - r}, Vec3{wx.Max[0] + r, 1, wx.Max[2] + r}
		if t := rayAABB(Vec3{a[0], 0, a[2]}, Vec3{b[0] - a[0], 0, b[2] - a[2]}, mn, mx); t >= 0 && t <= 1 {
			return false
		}
	}
	return true
}

func scanPointFree(m *content.Map, q Vec3, r float64) bool {
	lo, hi := q[1]+0.45, q[1]+1.7
	for i := range m.Boxes {
		b := &m.Boxes[i]
		if b.Max[1] > lo && b.Min[1] < hi && q[0] > b.Min[0]-r && q[0] < b.Max[0]+r && q[2] > b.Min[2]-r && q[2] < b.Max[2]+r {
			return false
		}
	}
	return true
}

func scanSolidNear(m *content.Map, q Vec3) bool {
	for i := range m.Boxes {
		b := &m.Boxes[i]
		if q[0]+deathDropClear > b.Min[0] && q[0]-deathDropClear < b.Max[0] &&
			q[2]+deathDropClear > b.Min[2] && q[2]-deathDropClear < b.Max[2] &&
			q[1]+1.6 > b.Min[1] && q[1]+0.3 < b.Max[1] {
			return true
		}
	}
	return false
}

// scanFloor: the highest top over q's x, z at most up over q[1] (q[1] when
// none, but -Inf for groundTop: q[1] +Inf).
func scanFloor(m *content.Map, q Vec3, up float64) float64 {
	top := math.Inf(-1)
	for i := range m.Boxes {
		b := &m.Boxes[i]
		if q[0] >= b.Min[0] && q[0] <= b.Max[0] && q[2] >= b.Min[2] && q[2] <= b.Max[2] && sim.TopAt(b, q[0], q[2]) <= q[1]+up && sim.TopAt(b, q[0], q[2]) > top {
			top = sim.TopAt(b, q[0], q[2])
		}
	}
	if math.IsInf(top, -1) && !math.IsInf(q[1], 1) {
		return q[1]
	}
	return top
}

func scanFloorAlong(s *Server, a, b Vec3) bool {
	l := math.Hypot(b[0]-a[0], b[2]-a[2])
	n := int(l/0.5) + 1
	boxes := s.Map.Boxes
	if len(s.Map.Movers) > 0 {
		boxes = append(slices.Clip(boxes), sim.MoverBoxes(s.Map.Movers, s.moverClock())...)
	}
	y := a[1]
	for i := 0; i <= n; i++ {
		f := float64(i) / float64(n)
		x, z := a[0]+(b[0]-a[0])*f, a[2]+(b[2]-a[2])*f
		best := math.Inf(-1)
		for j := range boxes {
			bx := &boxes[j]
			if x < bx.Min[0] || x > bx.Max[0] || z < bx.Min[2] || z > bx.Max[2] {
				continue
			}
			if t := sim.TopAt(bx, x, z); t <= y+aiStepUp && t > best {
				best = t
			}
		}
		if best < y-aiDropMax {
			return false
		}
		y = best
	}
	return true
}

// A shot's walls over the map tree (WallTraceIn: the server's ray and the
// client's tracer) are WallTrace's over every box: the same passes, bit for
// bit, on every map, with and without the power to go through walls.
func TestWallTraceTreeIsScan(t *testing.T) {
	walls := 0
	for _, name := range maps.Order {
		m := maps.All[name]()
		tree := sim.BoxTree(m.Boxes)
		lo, hi := MapBounds(m.Boxes)
		r := rand.New(rand.NewSource(23))
		for i := 0; i < 3000; i++ {
			o := Vec3{lo[0] + r.Float64()*(hi[0]-lo[0]), lo[1] + r.Float64()*(hi[1]-lo[1]+2), lo[2] + r.Float64()*(hi[2]-lo[2])}
			d := Vec3{r.Float64() - 0.5, (r.Float64() - 0.5) * 0.4, r.Float64() - 0.5}
			if i%5 == 0 {
				d[1] = 0
			}
			if i%7 == 0 {
				d[i/7%2*2] = 0
			}
			l := math.Sqrt(d[0]*d[0] + d[1]*d[1] + d[2]*d[2])
			if l < 1e-6 {
				continue
			}
			d = Vec3{d[0] / l, d[1] / l, d[2] / l}
			for _, power := range []float64{0, 1.4, 4} {
				a := WallTraceIn(tree, m.Boxes, lo, hi, o, d, 120, power)
				b := WallTrace(m.Boxes, lo, hi, o, d, 120, power)
				if !reflect.DeepEqual(a, b) {
					t.Fatalf("%s WallTrace(%v, %v, power %v): tree %v, scan %v", name, o, d, power, a, b)
				}
				walls += len(a)
			}
		}
	}
	t.Logf("%d walls, the same", walls)
}
