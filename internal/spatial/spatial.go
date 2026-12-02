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
	// a ray query's segment (rayStart): origin, direction, its inverse, its bounds, its length
	ro, rd, rinv, rlo, rhi Vec3
	rmax                   float64
	key                    []float64 // sortBy's, while building
	nb, ib                 []float64 // the nodes' and the items' bounds flat (lo x y z, hi x y z: 6 each): the queries read these
	// The near cache (SetNear): the items whose bounds meet the box
	// nearB (lo x y z, hi x y z), ascending; a query inside that box filters
	// them instead of walking the tree. nearOn: the cache is set.
	near   []int
	nearB  [6]float64
	nearN  int
	nearOn bool
}

// SetNear caches the items whose bounds meet the box l..h (within Margin):
// until ClearNear (or the next SetNear), an Overlap, OverlapBox or Ray query
// whose box (a ray: its segment's widened bounds) lies inside l..h takes its
// items from them, the same items in the same order as the walk (an item
// meeting a box inside l..h meets l..h), without the walk. For many small
// queries in one place: a car's sub-steps, each asking for its wheels' rays
// and its body's points (tk_e0f5da32). A query outside walks the tree.
func (t *Tree) SetNear(lx, ly, lz, hx, hy, hz float64) {
	n := t.sorted(t.OverlapBoxAny(lx, ly, lz, hx, hy, hz))
	for len(t.near) < n {
		t.near = append(t.near, 0)
	}
	for k := 0; k < n; k++ {
		t.near[k] = t.Buf[k]
	}
	t.nearN = n
	t.nearB = [6]float64{lx, ly, lz, hx, hy, hz}
	t.nearOn = true
}

// ClearNear drops the near cache: every query walks the tree again.
func (t *Tree) ClearNear() { t.nearOn = false }

// inNear: the box l..h lies inside the near cache's.
func (t *Tree) inNear(lx, ly, lz, hx, hy, hz float64) bool {
	b := &t.nearB
	return t.nearOn && lx >= b[0] && ly >= b[1] && lz >= b[2] && hx <= b[3] && hy <= b[4] && hz <= b[5]
}

// Build makes the tree over items with bounds lo[i]..hi[i] (len(lo) items).
// Deterministic: the same bounds give the same tree.
func Build(lo, hi []Vec3) *Tree {
	n := len(lo)
	t := &Tree{Lo: nil, Hi: nil, L: nil, R: nil, Start: nil, Count: nil, Items: make([]int, n), ILo: make([]Vec3, n), IHi: make([]Vec3, n), Buf: nil, stack: nil, ro: Vec3{0, 0, 0}, rd: Vec3{0, 0, 0}, rinv: Vec3{0, 0, 0}, rlo: Vec3{0, 0, 0}, rhi: Vec3{0, 0, 0}, rmax: 0, key: nil, nb: nil, ib: nil, near: nil, nearB: [6]float64{0, 0, 0, 0, 0, 0}, nearN: 0, nearOn: false}
	for i := range n {
		t.Items[i] = i
		t.ILo[i] = lo[i]
		t.IHi[i] = hi[i]
	}
	if n > 0 {
		t.key = make([]float64, n) // sortBy's keys by item (the build's only)
		t.node(0, n)
		t.key = nil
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
	for j := a + 1; j < b; j++ {
		i := t.Items[j]
		grow(&lo, &hi, t.ILo[i], t.IHi[i])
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
	// Split where the surface area heuristic says (the cost of a ray through
	// it: each side's area times its items), over every split of the items
	// sorted along each axis: big floors and walls apart from the small boxes
	// round them, so a ray meets few nodes. (A median split put a floor's
	// bounds over half the map in every node it was in.)
	ax, m := t.bestSplit(a, b)
	t.sortBy(a, b, ax)
	t.Count[k] = 0
	l := t.node(a, m)
	r := t.node(m, b)
	t.L[k], t.R[k] = l, r
	return k
}

// sortBy orders Items[a:b] by their centres along axis ax, ties by index
// (a merge sort: stable, no recursion limit to speak of, deterministic).
// halfArea is half the surface area of the box lo..hi.
func halfArea(lo, hi Vec3) float64 {
	dx, dy, dz := hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2]
	return float64(float64(dx*dy)+float64(dy*dz)) + float64(dz*dx)
}

// bestSplit is the axis and the index (a < m < b, in the items sorted along
// that axis) with the least surface area cost: area(left)·count(left) +
// area(right)·count(right). Ties: the lower axis, the first index.
func (t *Tree) bestSplit(a, b int) (int, int) {
	n := b - a
	best, bax, bm := math.Inf(1), 0, (a+b)/2
	right := make([]float64, n) // right[j]: the area of the items a+j .. b-1
	for ax := range 3 {
		t.sortBy(a, b, ax)
		lo, hi := t.ILo[t.Items[b-1]], t.IHi[t.Items[b-1]]
		for j := n - 1; j >= 1; j-- {
			i := t.Items[a+j]
			grow(&lo, &hi, t.ILo[i], t.IHi[i])
			right[j] = halfArea(lo, hi)
		}
		lo, hi = t.ILo[t.Items[a]], t.IHi[t.Items[a]]
		for j := 1; j < n; j++ { // the left: a .. a+j-1, the right: a+j .. b-1
			if j > 1 {
				i := t.Items[a+j-1]
				grow(&lo, &hi, t.ILo[i], t.IHi[i])
			}
			c := float64(halfArea(lo, hi)*float64(j)) + float64(right[j]*float64(n-j))
			if c < best {
				best, bax, bm = c, ax, a+j
			}
		}
	}
	return bax, bm
}

// grow widens lo..hi to take in ilo..ihi.
func grow(lo, hi *Vec3, ilo, ihi Vec3) {
	for x := range 3 {
		if ilo[x] < lo[x] {
			lo[x] = ilo[x]
		}
		if ihi[x] > hi[x] {
			hi[x] = ihi[x]
		}
	}
}

func (t *Tree) sortBy(a, b, ax int) {
	n := b - a
	src := make([]int, n)
	dst := make([]int, n)
	key := t.key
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
	if t.inNear(lx, ly, lz, hx, hy, hz) { // the near cache's items, already ascending
		n := 0
		for k := 0; k < t.nearN; k++ {
			if i := t.near[k]; touchesBox(t.ib, i, lx, ly, lz, hx, hy, hz) {
				n = t.take(n, i)
			}
		}
		return n
	}
	return t.sorted(t.OverlapBoxAny(lx, ly, lz, hx, hy, hz))
}

// OverlapBoxAny is OverlapBox in no particular order (a query whose answer
// doesn't depend on the order: any of them, the nearest, the highest).
func (t *Tree) OverlapBoxAny(lx, ly, lz, hx, hy, hz float64) int {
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
	if t.nearOn && len(t.Lo) > 0 {
		t.rayStart(&o, &d, maxT)
		if t.inNear(t.rlo[0], t.rlo[1], t.rlo[2], t.rhi[0], t.rhi[1], t.rhi[2]) { // slab needs the segment's bounds to meet an item's: inside the cache's box
			n := 0
			for k := 0; k < t.nearN; k++ {
				if i := t.near[k]; t.slab(t.ib, i) {
					n = t.take(n, i)
				}
			}
			return n
		}
	}
	return t.sorted(t.RayAny(o, d, maxT))
}

// RayAny is Ray in no particular order (as OverlapBoxAny).
func (t *Tree) RayAny(o, d Vec3, maxT float64) int {
	n := 0
	if len(t.Lo) == 0 {
		return 0
	}
	t.rayStart(&o, &d, maxT)
	if !t.slab(t.nb, 0) {
		return 0
	}
	sp := t.push(0, 0)
	for sp > 0 {
		sp--
		k := t.stack[sp]
		if t.Count[k] == 0 {
			if l := t.L[k]; t.slab(t.nb, l) {
				sp = t.push(sp, l)
			}
			if r := t.R[k]; t.slab(t.nb, r) {
				sp = t.push(sp, r)
			}
			continue
		}
		for j := t.Start[k]; j < t.Start[k]+t.Count[k]; j++ {
			if i := t.Items[j]; t.slab(t.ib, i) {
				n = t.take(n, i)
			}
		}
	}
	return n
}

// RayVisit calls hit(i) for the items whose bounds the segment o + s·d, s
// in [0, maxT], meets, nearer nodes first, until hit returns true (then it
// returns true; false when none did). For a question any one item answers
// (a sight line: is anything in the way?), it stops at the first: the
// nearer boxes come first, where a line is most often blocked. The order of
// the calls is not the items' order. hit may not query the tree.
func (t *Tree) RayVisit(o, d Vec3, maxT float64, hit func(i int) bool) bool {
	if len(t.Lo) == 0 {
		return false
	}
	t.rayStart(&o, &d, maxT)
	if t.slabT(t.nb, 0) < 0 {
		return false
	}
	sp := t.push(0, 0)
	for sp > 0 {
		sp--
		k := t.stack[sp]
		if t.Count[k] == 0 {
			l, r := t.L[k], t.R[k]
			tl, tr := t.slabT(t.nb, l), t.slabT(t.nb, r)
			if tl >= 0 && tr >= 0 && tl < tr { // the nearer one on top of the stack
				sp = t.push(sp, r)
				sp = t.push(sp, l)
				continue
			}
			if tl >= 0 {
				sp = t.push(sp, l)
			}
			if tr >= 0 {
				sp = t.push(sp, r)
			}
			continue
		}
		for j := t.Start[k]; j < t.Start[k]+t.Count[k]; j++ {
			if i := t.Items[j]; t.slab(t.ib, i) && hit(i) {
				return true
			}
		}
	}
	return false
}

// rayStart keeps a ray query's segment for slab: its origin, its
// direction's inverse (a product per slab, not a division) and its own
// bounds, widened (a box clear of them is rejected before the slabs).
func (t *Tree) rayStart(o, d *Vec3, maxT float64) {
	for x := range 3 {
		t.ro[x], t.rd[x] = o[x], d[x]
		t.rinv[x] = 0
		if d[x] != 0 {
			t.rinv[x] = 1 / d[x]
		}
		lo, hi := o[x], o[x]
		if d[x] != 0 {
			e := o[x] + float64(d[x]*maxT) // +-Inf for an endless ray
			if math.IsNaN(e) {
				e = math.Inf(1)
				if d[x] < 0 {
					e = math.Inf(-1)
				}
			}
			lo, hi = math.Min(lo, e), math.Max(hi, e)
		}
		t.rlo[x] = lo - Margin - float64(1e-9*(1+math.Abs(lo)))
		t.rhi[x] = hi + Margin + float64(1e-9*(1+math.Abs(hi)))
	}
	t.rmax = maxT
}

// slab: the segment of rayStart meets the bounds b[6k : 6k+6] (widened by
// Margin): the bounds touch the segment's own, and its slabs overlap.
func (t *Tree) slab(bs []float64, k int) bool { return t.slabT(bs, k) >= 0 }

// slabT is where the segment of rayStart enters the bounds b[6k : 6k+6]
// (widened: at most the true entry), -1 when it misses them.
func (t *Tree) slabT(bs []float64, k int) float64 {
	j := 6 * k
	if t.rlo[0] > bs[j+3]+Margin || t.rhi[0] < bs[j]-Margin || t.rlo[1] > bs[j+4]+Margin || t.rhi[1] < bs[j+1]-Margin || t.rlo[2] > bs[j+5]+Margin || t.rhi[2] < bs[j+2]-Margin {
		return -1
	}
	t0, t1 := 0.0, t.rmax
	for x := range 3 {
		a, b := bs[j+x]-Margin, bs[j+3+x]+Margin
		if t.rd[x] == 0 {
			if t.ro[x] < a || t.ro[x] > b {
				return -1
			}
			continue
		}
		u, v := float64((a-t.ro[x])*t.rinv[x]), float64((b-t.ro[x])*t.rinv[x])
		if u > v {
			u, v = v, u
		}
		// widen by a relative hair: the products round
		u -= float64(1e-9 * (1 + math.Abs(u)))
		v += float64(1e-9 * (1 + math.Abs(v)))
		if u > t0 {
			t0 = u
		}
		if v < t1 {
			t1 = v
		}
		if t0 > t1 {
			return -1
		}
	}
	return t0
}

func (t *Tree) push(sp, k int) int {
	if sp == len(t.stack) {
		t.stack = append(t.stack, 0)
	}
	t.stack[sp] = k
	return sp + 1
}

// take adds item i to Buf[:n] and returns the new count (each item is in one
// leaf: met once; ordered by sorted, at the query's end).
func (t *Tree) take(n, i int) int {
	if n == len(t.Buf) {
		t.Buf = append(t.Buf, 0)
	}
	t.Buf[n] = i
	return n + 1
}

// sorted puts Buf[:n] in ascending order and returns n: an insertion sort
// for a few, a heapsort for many (a long bot path's hundreds of boxes: in
// place, no allocation, O(n log n)).
func (t *Tree) sorted(n int) int {
	b := t.Buf
	if n <= 24 {
		for i := 1; i < n; i++ {
			v := b[i]
			j := i
			for j > 0 && b[j-1] > v {
				b[j] = b[j-1]
				j--
			}
			b[j] = v
		}
		return n
	}
	for i := n/2 - 1; i >= 0; i-- {
		siftDown(b, i, n)
	}
	for end := n - 1; end > 0; end-- {
		b[0], b[end] = b[end], b[0]
		siftDown(b, 0, end)
	}
	return n
}

// siftDown moves b[i] down the max-heap b[:n] to its place.
func siftDown(b []int, i, n int) {
	for {
		c := 2*i + 1
		if c >= n {
			return
		}
		if c+1 < n && b[c+1] > b[c] {
			c++
		}
		if b[i] >= b[c] {
			return
		}
		b[i], b[c] = b[c], b[i]
		i = c
	}
}
