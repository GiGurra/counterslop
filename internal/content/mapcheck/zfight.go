package mapcheck

import (
	"fmt"
	"math"

	c "github.com/gigurra/counterslop/internal/content"
)

// ZFights lists pairs of boxes with a coplanar face pointing the same way that
// overlap with real area: the renderer draws both at the same depth, and they
// flicker (z-fighting) as the camera moves. A "3D lint" for map geometry: the
// built-in maps may have none (internal/content/maps TestNoZFighting), and
// `counterslop map check` warns about them in a custom map (they are a look, not a
// reason to refuse it). A marking on a floor is lifted off it (a box of its own
// at least a few mm proud, as the spawn pads are) or drawn by the floor's material.
func ZFights(m c.Map) []string {
	const eps = 1e-6
	var out []string
	floor := 0.0 // the lowest box top: undersides at or below it are never drawn (boxMesh, lowestFloor)
	for _, b := range m.Boxes {
		floor = math.Min(floor, b.Max[1])
	}
	if m.Undersides {
		floor = math.Inf(-1)
	}
	for i, a := range m.Boxes {
		for j := i + 1; j < len(m.Boxes); j++ {
			b := m.Boxes[j]
			for ax := range 3 {
				u, v := (ax+1)%3, (ax+2)%3
				ou := math.Min(a.Max[u], b.Max[u]) - math.Max(a.Min[u], b.Min[u])
				ov := math.Min(a.Max[v], b.Max[v]) - math.Max(a.Min[v], b.Min[v])
				if ou <= 0.01 || ov <= 0.01 {
					continue // the faces don't overlap (or only along an edge)
				}
				for _, hi := range []bool{false, true} {
					pa, pb := a.Min[ax], b.Min[ax]
					if hi {
						pa, pb = a.Max[ax], b.Max[ax]
					}
					if math.Abs(pa-pb) > eps {
						continue
					}
					if ax == 1 && !hi && pa <= floor {
						continue // undersides at the floor are never drawn (boxMesh)
					}
					side := map[bool]string{false: "min", true: "max"}[hi]
					out = append(out, fmt.Sprintf("boxes %d %v-%v (%s) and %d %v-%v (%s): both %s %c faces at %g overlap %.2f x %.2f m",
						i, a.Min, a.Max, a.Kind, j, b.Min, b.Max, b.Kind, side, "xyz"[ax], pa, ou, ov))
				}
			}
		}
	}
	return out
}
