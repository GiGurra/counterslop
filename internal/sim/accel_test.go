package sim

import (
	"math"
	"math/rand"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
)

// rayBoxes (the box tree's candidates) is Ray over every box, bit for bit:
// boxes and wedges of all sizes, rays from anywhere (inside boxes, along
// faces, axis-parallel, grazing), every range (tk_70f1e58b).
func TestRayBoxesIsRay(t *testing.T) {
	r := rand.New(rand.NewSource(5))
	for _, n := range []int{1, 5, 60, 900} {
		bs := make([]content.Box, n)
		for i := range bs {
			var c, e Vec3
			for x := range 3 {
				c[x] = math.Round(r.Float64()*120-60) / 2 // on a half-metre grid: shared faces
				e[x] = math.Round(math.Pow(10, r.Float64()*2-1)*4) / 4
				if e[x] == 0 {
					e[x] = 0.25
				}
			}
			bs[i] = content.Box{Min: Vec3{c[0] - e[0], c[1] - e[1], c[2] - e[2]}, Max: Vec3{c[0] + e[0], c[1] + e[1], c[2] + e[2]}, Kind: content.Concrete, Ramp: 0}
			if i%4 == 0 {
				bs[i].Ramp = 1 + r.Intn(4)
			}
		}
		w := &World{Boxes: bs, BoxTree: boxTree(bs)}
		for q := 0; q < 4000; q++ {
			var o, d Vec3
			for x := range 3 {
				o[x] = math.Round(r.Float64()*140-70) / 2
				d[x] = r.NormFloat64()
			}
			switch q % 5 {
			case 0:
				d[r.Intn(3)] = 0
			case 1: // along a box's face
				b := &bs[r.Intn(n)]
				o = Vec3{b.Min[0], (b.Min[1] + b.Max[1]) / 2, b.Min[2] - 3}
				d = Vec3{0, 0, 1}
			case 2: // from inside one
				b := &bs[r.Intn(n)]
				o = Vec3{(b.Min[0] + b.Max[0]) / 2, (b.Min[1] + b.Max[1]) / 2, (b.Min[2] + b.Max[2]) / 2}
			}
			maxT := math.Pow(10, r.Float64()*3-1)
			t1, i1, n1 := Ray(bs, o, d, maxT)
			t2, i2, n2 := w.rayBoxes(o, d, maxT)
			if math.Float64bits(t1) != math.Float64bits(t2) || i1 != i2 || n1 != n2 {
				t.Fatalf("n %d ray %v %v %v: scan %v %d %v, tree %v %d %v", n, o, d, maxT, t1, i1, n1, t2, i2, n2)
			}
		}
	}
}
