package sim

import (
	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/spatial"
)

// The world's static acceleration structures (internal/spatial, tk_70f1e58b):
// a BVH over its static boxes (BoxTree) and one over its road hulls
// (HullTree, 3D: road.Grid's x, z cells put rc_infinite_loop's 166 stacked
// loop hulls in one). A query narrows to the solids whose bounds may touch
// it, ascending, and the caller's own exact test runs over those in that
// order: the same result as the scan over all of them. Nil (a frame world, a
// boat's deck): every solid, as before.

// BoxTree is a BVH over boxes bs (the server's over its map's boxes: its
// shots, sight lines and grenades).
func BoxTree(bs []content.Box) *spatial.Tree { return boxTree(bs) }

func boxTree(bs []content.Box) *spatial.Tree {
	lo, hi := make([]spatial.Vec3, len(bs)), make([]spatial.Vec3, len(bs))
	for i := range bs {
		lo[i], hi[i] = bs[i].Min, bs[i].Max
	}
	return spatial.Build(lo, hi)
}

func hullTree(hs []road.Hull) *spatial.Tree {
	lo, hi := make([]spatial.Vec3, len(hs)), make([]spatial.Vec3, len(hs))
	for i := range hs {
		lo[i], hi[i] = hs[i].Min, hs[i].Max
	}
	return spatial.Build(lo, hi)
}

// rayBoxes is Ray(w.Boxes, o, d, maxT) over the box tree's candidates (the
// same t, box and normal: a box the segment's bounds miss never wins there).
func (w *World) rayBoxes(o, d Vec3, maxT float64) (float64, int, Vec3) {
	if w.BoxTree == nil {
		return Ray(w.Boxes, o, d, maxT)
	}
	n := w.BoxTree.Ray(o, d, maxT)
	best, bi, bf := maxT, -1, -1
	for k := 0; k < n; k++ {
		i := w.BoxTree.Buf[k]
		t0, _, f := RaySolid(o, d, &w.Boxes[i])
		if f >= 0 && t0 <= best && (bi < 0 || t0 < best) {
			best, bi, bf = t0, i, f
		}
	}
	if bi < 0 {
		return maxT, -1, Vec3{0, 0, 0}
	}
	return best, bi, FaceNormal(&w.Boxes[bi], bf, d)
}

// boxWalk walks the static boxes near something that moves as the walk
// goes (a car's disc, a boat's: each box may push it), in index order as the
// scan over them all would: ask (the tree's boxes near where it is now, all
// of them when there is no tree), then next until -1; after a push, ask
// again where it went (only the later boxes come up). Its own list, so the
// checks inside may query the tree too.
type boxWalk struct {
	near       []int
	n, k, last int
	all        bool
}

// start begins a walk with the boxes near lo..hi (all of n without a tree).
func (bw *boxWalk) start(t *spatial.Tree, n int, lx, ly, lz, hx, hy, hz float64) {
	bw.last = -1
	bw.all = t == nil
	if bw.all {
		bw.n, bw.k = n, 0
		return
	}
	bw.ask(t, lx, ly, lz, hx, hy, hz)
}

// ask: the boxes near lo..hi from here on (a no-op without a tree).
func (bw *boxWalk) ask(t *spatial.Tree, lx, ly, lz, hx, hy, hz float64) {
	if bw.all {
		return
	}
	n := t.OverlapBox(lx, ly, lz, hx, hy, hz)
	for len(bw.near) < n {
		bw.near = append(bw.near, 0)
	}
	for k := 0; k < n; k++ {
		bw.near[k] = t.Buf[k]
	}
	bw.n, bw.k = n, 0
}

// next is the next box's index, -1 at the end.
func (bw *boxWalk) next() int {
	for bw.k < bw.n {
		i := bw.k
		if !bw.all {
			i = bw.near[bw.k]
		}
		bw.k++
		if i > bw.last {
			bw.last = i
			return i
		}
	}
	return -1
}
