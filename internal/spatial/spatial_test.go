package spatial

import (
	"math"
	"math/rand"
	"testing"
)

// randItems: boxes of many sizes, some stacked at one spot (rc_infinite_loop's
// loop puts 166 hulls over one x, z), some flat, some touching exactly.
func randItems(r *rand.Rand, n int) ([]Vec3, []Vec3) {
	lo, hi := make([]Vec3, n), make([]Vec3, n)
	for i := range n {
		var c, e Vec3
		for x := range 3 {
			c[x] = r.Float64()*200 - 100
			e[x] = math.Pow(10, r.Float64()*3-2)
		}
		switch i % 7 {
		case 0: // stacked: the same x, z, up a column
			c[0], c[2] = 5, 5
		case 1: // flat
			e[1] = 0
		case 2: // touching the previous one exactly
			if i > 0 {
				c[0] = hi[i-1][0] + e[0]
			}
		}
		for x := range 3 {
			lo[i][x], hi[i][x] = c[x]-e[x], c[x]+e[x]
		}
	}
	return lo, hi
}

func TestOverlapIsTheScan(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	for _, n := range []int{0, 1, 3, 4, 5, 17, 300, 2000} {
		lo, hi := randItems(r, n)
		tr := Build(lo, hi)
		for q := 0; q < 400; q++ {
			var a, b Vec3
			for x := range 3 {
				c, e := r.Float64()*240-120, math.Pow(10, r.Float64()*3-2)
				if q%5 == 0 {
					e = 0 // a point
				}
				a[x], b[x] = c-e, c+e
			}
			if q%11 == 0 && n > 0 { // a query exactly at an item's corner
				i := r.Intn(n)
				a, b = hi[i], Vec3{hi[i][0] + 1, hi[i][1] + 1, hi[i][2] + 1}
			}
			var want []int
			for i := range n {
				if touches(lo[i], hi[i], a, b) {
					want = append(want, i)
				}
			}
			k := tr.Overlap(a, b)
			if k != len(want) {
				t.Fatalf("n %d query %v..%v: %d items, the scan %d", n, a, b, k, len(want))
			}
			for j := range k {
				if tr.Buf[j] != want[j] {
					t.Fatalf("n %d: item %d is %d, the scan's %d", n, j, tr.Buf[j], want[j])
				}
			}
		}
	}
}

// Every item is in exactly one leaf, and every node bounds its subtree.
func TestTreeShape(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	lo, hi := randItems(r, 1000)
	tr := Build(lo, hi)
	seen := make([]int, 1000)
	var walk func(k int, plo, phi Vec3)
	walk = func(k int, plo, phi Vec3) {
		for x := range 3 {
			if tr.Lo[k][x] < plo[x] || tr.Hi[k][x] > phi[x] {
				t.Fatalf("node %d outside its parent", k)
			}
		}
		if tr.Count[k] > 0 {
			for j := tr.Start[k]; j < tr.Start[k]+tr.Count[k]; j++ {
				i := tr.Items[j]
				seen[i]++
				for x := range 3 {
					if lo[i][x] < tr.Lo[k][x] || hi[i][x] > tr.Hi[k][x] {
						t.Fatalf("item %d outside its leaf", i)
					}
				}
			}
			return
		}
		walk(tr.L[k], tr.Lo[k], tr.Hi[k])
		walk(tr.R[k], tr.Lo[k], tr.Hi[k])
	}
	walk(0, tr.Lo[0], tr.Hi[0])
	for i, c := range seen {
		if c != 1 {
			t.Fatalf("item %d in %d leaves", i, c)
		}
	}
}

// Ray's candidates hold every item the segment's exact slab test enters (a
// conservative superset), ascending.
func TestRayHoldsEveryHit(t *testing.T) {
	r := rand.New(rand.NewSource(3))
	lo, hi := randItems(r, 1500)
	tr := Build(lo, hi)
	for q := 0; q < 3000; q++ {
		var o, d Vec3
		for x := range 3 {
			o[x] = r.Float64()*240 - 120
			d[x] = r.NormFloat64()
		}
		if q%4 == 0 {
			d[r.Intn(3)] = 0 // axis-parallel in one axis
		}
		if q%9 == 0 { // from an item's face, along it
			i := r.Intn(len(lo))
			o = Vec3{lo[i][0], (lo[i][1] + hi[i][1]) / 2, lo[i][2]}
			d = Vec3{0, 0, 1}
		}
		maxT := math.Pow(10, r.Float64()*3)
		k := tr.Ray(o, d, maxT)
		in := map[int]bool{}
		for j := range k {
			in[tr.Buf[j]] = true
			if j > 0 && tr.Buf[j] <= tr.Buf[j-1] {
				t.Fatal("not ascending")
			}
		}
		for i := range lo {
			if exactSlab(lo[i], hi[i], o, d, maxT) && !in[i] {
				t.Fatalf("ray %v %v %v enters item %d, not a candidate", o, d, maxT, i)
			}
		}
	}
}

// exactSlab: the textbook test without any widening.
func exactSlab(lo, hi, o, d Vec3, maxT float64) bool {
	t0, t1 := 0.0, maxT
	for x := range 3 {
		if d[x] == 0 {
			if o[x] < lo[x] || o[x] > hi[x] {
				return false
			}
			continue
		}
		u, v := (lo[x]-o[x])/d[x], (hi[x]-o[x])/d[x]
		if u > v {
			u, v = v, u
		}
		t0, t1 = math.Max(t0, u), math.Min(t1, v)
		if t0 > t1 {
			return false
		}
	}
	return true
}

func BenchmarkOverlap(b *testing.B) {
	r := rand.New(rand.NewSource(4))
	lo, hi := randItems(r, 2000)
	tr := Build(lo, hi)
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		c := Vec3{float64(i%200) - 100, 0, 5}
		tr.Overlap(c, Vec3{c[0] + 1, c[1] + 2, c[2] + 1})
	}
}

// The near cache changes no result: every Overlap and Ray query, inside its
// box or out, gives the items (and their order) the walk gives without it
// (tk_e0f5da32); a query inside actually takes the cached path.
func TestNearIsTheWalk(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	got := func(tr *Tree, n int) []int { return append([]int(nil), tr.Buf[:n]...) }
	same := func(a, b []int) bool {
		if len(a) != len(b) {
			return false
		}
		for i := range a {
			if a[i] != b[i] {
				return false
			}
		}
		return true
	}
	for _, n := range []int{0, 1, 5, 300, 2000} {
		lo, hi := randItems(r, n)
		plain, cached := Build(lo, hi), Build(lo, hi)
		inside := 0
		for round := 0; round < 40; round++ {
			var c Vec3
			for x := range 3 {
				c[x] = r.Float64()*200 - 100
			}
			if round%4 == 0 {
				c = Vec3{5, c[1], 5} // the stacked column
			}
			e := 2 + r.Float64()*15
			cached.SetNear(c[0]-e, c[1]-e, c[2]-e, c[0]+e, c[1]+e, c[2]+e)
			for q := 0; q < 60; q++ {
				var a, b, o, d Vec3
				s := e * 1.3 // some inside the cache's box, some across its edge
				for x := range 3 {
					m, h := c[x]+(r.Float64()*2-1)*s, r.Float64()*e*0.3
					if q%5 == 0 {
						h = 0
					}
					a[x], b[x] = m-h, m+h
					o[x], d[x] = c[x]+(r.Float64()*2-1)*s, r.Float64()*2-1
				}
				if q%7 == 0 {
					d = Vec3{0, -1, 0} // a wheel's ray, straight down
				}
				l := math.Sqrt(d[0]*d[0] + d[1]*d[1] + d[2]*d[2])
				d = Vec3{d[0] / l, d[1] / l, d[2] / l}
				maxT := r.Float64() * e
				if cached.inNear(a[0], a[1], a[2], b[0], b[1], b[2]) {
					inside++
				}
				if w, g := got(plain, plain.Overlap(a, b)), got(cached, cached.Overlap(a, b)); !same(w, g) {
					t.Fatalf("n %d: Overlap %v..%v near %v: %v, the walk %v", n, a, b, cached.nearB, g, w)
				}
				if w, g := got(plain, plain.Ray(o, d, maxT)), got(cached, cached.Ray(o, d, maxT)); !same(w, g) {
					t.Fatalf("n %d: Ray %v %v %v near %v: %v, the walk %v", n, o, d, maxT, cached.nearB, g, w)
				}
			}
		}
		cached.ClearNear()
		if cached.inNear(0, 0, 0, 0, 0, 0) {
			t.Fatal("ClearNear left the cache on")
		}
		if inside < 500 {
			t.Fatalf("n %d: only %d queries inside the near box: the cached path untested", n, inside)
		}
	}
}
