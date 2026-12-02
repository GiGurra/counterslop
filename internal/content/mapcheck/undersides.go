package mapcheck

import (
	"math"
	"slices"

	c "github.com/gigurra/counterslop/internal/content"
)

// topKey: box tops within 0.1 mm are one height (web/engine/boxmesh.js TOP_KEY).
func topKey(y float64) int64 { return int64(math.Round(y * 1e4)) }

// UndersideHidden reports, per box, whether its underside rests on the tops of
// other boxes at exactly its height covering all of its footprint (a crate on
// the floor): the renderer doesn't build it (web/engine/boxmesh.js
// undersideHidden, the same rule; testdata/undersides_cases.json pins both).
// Every other underside is drawn: a platform over open space, a ledge, a
// basement's ceiling, the ground slab itself. A wedge's top is a slope: it
// covers nothing.
func UndersideHidden(boxes []c.Box) []bool {
	tops := map[int64][]int{}
	for i, b := range boxes {
		if b.Ramp <= 0 { // a wedge (Ramp > 0) has a slope for a top
			k := topKey(b.Max[1])
			tops[k] = append(tops[k], i)
		}
	}
	out := make([]bool, len(boxes))
	for i, b := range boxes {
		var on []c.Box
		for _, j := range tops[topKey(b.Min[1])] {
			o := boxes[j]
			if j != i && o.Max[0] > b.Min[0] && o.Min[0] < b.Max[0] && o.Max[2] > b.Min[2] && o.Min[2] < b.Max[2] {
				on = append(on, o)
			}
		}
		out[i] = len(on) > 0 && covers(on, b.Min[0], b.Min[2], b.Max[0], b.Max[2])
	}
	return out
}

// covers: the union of the boxes' xz footprints holds the rectangle: every cell
// of the grid their edges cut it into is inside one of them.
func covers(on []c.Box, x0, z0, x1, z1 float64) bool {
	cut := func(lo, hi float64, a int) []float64 {
		v := []float64{lo, hi}
		for _, o := range on {
			for _, e := range []float64{o.Min[a], o.Max[a]} {
				if e > lo && e < hi {
					v = append(v, e)
				}
			}
		}
		slices.Sort(v)
		return slices.Compact(v)
	}
	xs, zs := cut(x0, x1, 0), cut(z0, z1, 2)
	for i := 0; i+1 < len(xs); i++ {
		for j := 0; j+1 < len(zs); j++ {
			x, z := (xs[i]+xs[i+1])/2, (zs[j]+zs[j+1])/2
			if !slices.ContainsFunc(on, func(o c.Box) bool { return o.Min[0] < x && x < o.Max[0] && o.Min[2] < z && z < o.Max[2] }) {
				return false
			}
		}
	}
	return true
}
