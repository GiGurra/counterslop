// Package spatial is the static acceleration structure every collision and
// ray query of the shared simulation goes through (tk_70f1e58b): a bounding
// volume hierarchy over a map's solids (boxes, wedges, road hulls), built once
// per map load, the same bits on the server and on the client (cmd/gojs
// translates it to web/gen/spatial.gen.js).
//
// A query only narrows: it returns the items whose bounds may touch the query
// (a box, a point, a ray's segment), ascending by item index, each once, and
// the caller runs its own exact test over them in that order, as it did over
// every item. So a result is bit-identical to the full scan's as long as every
// item the query leaves out would have been a no-op there: the bounds test is
// inclusive with a margin (Margin) over the items' own bounds.
//
// Allocation-free once warm: the results go into the tree's Buf (Overlap and
// Ray return how many), the traversal stack is the tree's too. A loop over Buf
// must not query the same tree again before it is done; one World (one tree)
// is stepped by one goroutine.
package spatial

import "math"

// Vec3 is a point or a direction.
type Vec3 = [3]float64

// Margin widens every bounds test (m): an item touching the query within it
// counts (road.InBounds' margin; the exact tests decide).
const Margin = 1e-6

// leafMax: items per leaf at most.
const leafMax = 4

// Tree is a BVH over items given by their bounds. Nodes are in arrays: node
// k's bounds Lo[k]..Hi[k]; a leaf (Count[k] > 0) holds Items[Start[k] :
// Start[k]+Count[k]]; an inner node's children are L[k] and R[k]. The root is 0.
type Tree struct {
	Lo, Hi       []Vec3 // the nodes' bounds
	L, R         []int
	Start, Count []int
	Items        []int  // item indices, leaf by leaf
	ILo, IHi     []Vec3 // each item's own bounds (by item index)
	Buf          []int  // a query's result: Buf[:n], ascending
	stack        []int
	nb, ib       []float64 // the nodes' and the items' bounds flat (lo x y z, hi x y z: 6 each): the queries read these
}

// Build makes the tree over items with bounds lo[i]..hi[i] (len(lo) items).
// Deterministic: the same bounds give the same tree.
func Build(lo, hi []Vec3) *Tree {
	n := len(lo)
	t := &Tree{Lo: nil, Hi: nil, L: nil, R: nil, Start: nil, Count: nil, Items: make([]int, n), ILo: make([]Vec3, n), IHi: make([]Vec3, n), Buf: nil, stack: nil, nb: nil, ib: nil}
	for i := range n {
		t.Items[i] = i
		t.ILo[i] = lo[i]
		t.IHi[i] = hi[i]
	}
	if n > 0 {
		t.node(0, n)
	}
	t.nb = flat(t.Lo, t.Hi)
	t.ib = flat(t.ILo, t.IHi)
	return t
}

func flat(lo, hi []Vec3) []float64 {
	f := make([]float64, 6*len(lo))
	for k := range lo {
		for x := range 3 {
			f[6*k+x] = lo[k][x]
			f[6*k+3+x] = hi[k][x]
		}
	}
	return f
}

// node builds the node over Items[a:b], its subtree after it, and returns
// its index.
func (t *Tree) node(a, b int) int {
	k := len(t.Lo)
	lo, hi := t.ILo[t.Items[a]], t.IHi[t.Items[a]]
	clo := centre(t.ILo[t.Items[a]], t.IHi[t.Items[a]])
	chi := centre(t.ILo[t.Items[a]], t.IHi[t.Items[a]])
	for j := a + 1; j < b; j++ {
		i := t.Items[j]
		c := centre(t.ILo[i], t.IHi[i])
		for x := range 3 {
			if t.ILo[i][x] < lo[x] {
				lo[x] = t.ILo[i][x]
			}
			if t.IHi[i][x] > hi[x] {
				hi[x] = t.IHi[i][x]
			}
			if c[x] < clo[x] {
				clo[x] = c[x]
			}
			if c[x] > chi[x] {
				chi[x] = c[x]
			}
		}
	}
	t.Lo = append(t.Lo, lo)
	t.Hi = append(t.Hi, hi)
	t.L = append(t.L, -1)
	t.R = append(t.R, -1)
	t.Start = append(t.Start, a)
	t.Count = append(t.Count, b-a)
	if b-a <= leafMax {
		return k
	}
	// Split at the median along the axis the centres spread most.
	ax := 0
	for x := 1; x < 3; x++ {
		if chi[x]-clo[x] > chi[ax]-clo[ax] {
			ax = x
		}
	}
	t.sortBy(a, b, ax)
	m := (a + b) / 2
	t.Count[k] = 0
	l := t.node(a, m)
	r := t.node(m, b)
	t.L[k], t.R[k] = l, r
	return k
}

func centre(lo, hi Vec3) Vec3 {
	return Vec3{float64((lo[0] + hi[0]) / 2), float64((lo[1] + hi[1]) / 2), float64((lo[2] + hi[2]) / 2)}
}

// sortBy orders Items[a:b] by their centres along axis ax, ties by index
// (a merge sort: stable, no recursion limit to speak of, deterministic).
func (t *Tree) sortBy(a, b, ax int) {
	n := b - a
	src := make([]int, n)
	dst := make([]int, n)
	key := make([]float64, len(t.ILo))
	for j := range n {
		i := t.Items[a+j]
		src[j] = i
		key[i] = float64(t.ILo[i][ax] + t.IHi[i][ax])
	}
	for w := 1; w < n; w *= 2 {
		for s := 0; s < n; s += 2 * w {
			m, e := s+w, s+2*w
			if m > n {
				m = n
			}
			if e > n {
				e = n
			}
			p, q, o := s, m, s
			for o < e {
				if q >= e || p < m && (key[src[p]] < key[src[q]] || key[src[p]] == key[src[q]] && src[p] < src[q]) {
					dst[o] = src[p]
					p++
				} else {
					dst[o] = src[q]
					q++
				}
				o++
			}
		}
		src, dst = dst, src
	}
	for j := range n {
		t.Items[a+j] = src[j]
	}
}

// touches: bounds lo..hi meet the box qlo..qhi (within Margin).
func touches(lo, hi, qlo, qhi Vec3) bool {
	return qlo[0] <= hi[0]+Margin && qhi[0] >= lo[0]-Margin && qlo[1] <= hi[1]+Margin && qhi[1] >= lo[1]-Margin && qlo[2] <= hi[2]+Margin && qhi[2] >= lo[2]-Margin
}

// Overlap puts the items whose bounds meet the box lo..hi (within Margin)
// into Buf, ascending, and returns how many.
func (t *Tree) Overlap(lo, hi Vec3) int {
	return t.OverlapBox(lo[0], lo[1], lo[2], hi[0], hi[1], hi[2])
}

// touchesBox: the bounds b[6k : 6k+6] meet the box l..h (within Margin).
func touchesBox(b []float64, k int, lx, ly, lz, hx, hy, hz float64) bool {
	j := 6 * k
	return lx <= b[j+3]+Margin && hx >= b[j]-Margin && ly <= b[j+4]+Margin && hy >= b[j+1]-Margin && lz <= b[j+5]+Margin && hz >= b[j+2]-Margin
}

// OverlapBox is Overlap with the box's corners as numbers (no arrays: none
// made in the generated JS per query).
func (t *Tree) OverlapBox(lx, ly, lz, hx, hy, hz float64) int {
	n := 0
	if len(t.Lo) == 0 || !touchesBox(t.nb, 0, lx, ly, lz, hx, hy, hz) {
		return 0
	}
	sp := t.push(0, 0)
	for sp > 0 {
		sp--
		k := t.stack[sp]
		if t.Count[k] == 0 { // the children it touches (tested before they are stacked)
			if l := t.L[k]; touchesBox(t.nb, l, lx, ly, lz, hx, hy, hz) {
				sp = t.push(sp, l)
			}
			if r := t.R[k]; touchesBox(t.nb, r, lx, ly, lz, hx, hy, hz) {
				sp = t.push(sp, r)
			}
			continue
		}
		for j := t.Start[k]; j < t.Start[k]+t.Count[k]; j++ {
			if i := t.Items[j]; touchesBox(t.ib, i, lx, ly, lz, hx, hy, hz) {
				n = t.take(n, i)
			}
		}
	}
	return n
}

// Ray puts the items whose bounds the segment o + s·d, s in [0, maxT], meets
// (bounds widened by Margin) into Buf, ascending, and returns how many.
func (t *Tree) Ray(o, d Vec3, maxT float64) int {
	n := 0
	if len(t.Lo) == 0 {
		return 0
	}
	if !slabAt(t.nb, 0, &o, &d, maxT) {
		return 0
	}
	sp := t.push(0, 0)
	for sp > 0 {
		sp--
		k := t.stack[sp]
		if t.Count[k] == 0 {
			if l := t.L[k]; slabAt(t.nb, l, &o, &d, maxT) {
				sp = t.push(sp, l)
			}
			if r := t.R[k]; slabAt(t.nb, r, &o, &d, maxT) {
				sp = t.push(sp, r)
			}
			continue
		}
		for j := t.Start[k]; j < t.Start[k]+t.Count[k]; j++ {
			if i := t.Items[j]; slabAt(t.ib, i, &o, &d, maxT) {
				n = t.take(n, i)
			}
		}
	}
	return n
}

// slabAt: the segment meets the bounds b[6k : 6k+6] widened by Margin
// (conservative: a ray the exact tests find inside a box always passes; a
// grazing one may too).
func slabAt(bs []float64, k int, o, d *Vec3, maxT float64) bool {
	t0, t1 := 0.0, maxT
	for x := range 3 {
		a, b := bs[6*k+x]-Margin, bs[6*k+3+x]+Margin
		if d[x] == 0 {
			if o[x] < a || o[x] > b {
				return false
			}
			continue
		}
		u, v := (a-o[x])/d[x], (b-o[x])/d[x]
		if u > v {
			u, v = v, u
		}
		// widen by a relative hair: the division rounds
		u -= float64(1e-9 * (1 + math.Abs(u)))
		v += float64(1e-9 * (1 + math.Abs(v)))
		if u > t0 {
			t0 = u
		}
		if v < t1 {
			t1 = v
		}
		if t0 > t1 {
			return false
		}
	}
	return true
}

func (t *Tree) push(sp, k int) int {
	if sp == len(t.stack) {
		t.stack = append(t.stack, 0)
	}
	t.stack[sp] = k
	return sp + 1
}

// take adds item i to Buf[:n] in order (once) and returns the new count.
func (t *Tree) take(n, i int) int {
	j := n
	for j > 0 && t.Buf[j-1] > i {
		j--
	}
	if j > 0 && t.Buf[j-1] == i {
		return n
	}
	if n == len(t.Buf) {
		t.Buf = append(t.Buf, 0)
	}
	for m := n; m > j; m-- {
		t.Buf[m] = t.Buf[m-1]
	}
	t.Buf[j] = i
	return n + 1
}
