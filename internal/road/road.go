// Package road is the roads of stunt racing (docs/stunt-racing.md):
// content.Road definitions compiled into convex hulls, the same bits on the
// server and on the client (cmd/gojs generates web/gen/road.gen.js from it).
package road

import (
	"math"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/detmath"
)

// Vec3 is a point or a direction.
type Vec3 = [3]float64

// A road's frame moves along its centre line: P on the deck's surface, R its
// right, U the deck's up, F forward (R = F x U). Each piece turns it by body
// angles (pitch about R, yaw about U, roll about F) at trapezoid rates
// (RoadPiece.Ease), integrated in steps of at most roadStep by exact
// axis-angle rotations. Every meshStep (finer where the frame turns faster
// than roadSecAngle) a section is taken; between two sections each part of the
// cross-section (deck, curbs, walls; a rolling piece's deck in strips across
// it) becomes one hull: the convex hull of its
// eight corners. Where the part's faces are planar (straights, turns, loops,
// constant banks) that is a hexahedron; twisted (a bank changing, a helix, a
// roll) its top and bottom split into two triangles each. Neighbouring hulls
// share their section's corners bit for bit: the deck is watertight, and what
// is drawn is what is collided with.
const (
	roadStep     = 0.25 // m: the integration step at most
	roadMeshStep = 1.0  // m between sections at most
	roadSecAngle = 0.1  // rad the frame turns between sections at most
	roadStrip    = 1.5  // m: a rolling piece's deck is cut into strips this wide at most
	hullEps      = 1e-6 // m: points this close to a plane are on it
	hullCell     = 8.0  // m: the hulls' broadphase cells (x, z)
)

// Frame is a point on a road's centre line: position, basis, and the
// distance along the road from its start (S).
type Frame struct {
	P Vec3    `json:"p"`
	R Vec3    `json:"r"`
	U Vec3    `json:"u"`
	F Vec3    `json:"f"`
	S float64 `json:"s"`
}

// Hull is a convex solid compiled from a road: the planes it is inside of
// (n.x <= d: P[i] = nx, ny, nz, d; normals out), its vertices, and per plane
// the face (vertex indices counter-clockwise seen from outside). T is per
// vertex its road coordinates: distance along the road, across it (x, + to
// the right) and over the deck's surface (y): the texture frame.
type Hull struct {
	Min      Vec3         `json:"min"`
	Max      Vec3         `json:"max"`
	V        []Vec3       `json:"v"`
	T        []Vec3       `json:"t"`
	P        [][4]float64 `json:"p"`
	F        [][]int      `json:"f"`
	Part     int          `json:"part"`  // content.RoadDeck, RoadCurbL, ...
	Road     int          `json:"road"`  // the road's index in the map
	Piece    int          `json:"piece"` // the piece's index in its road
	Mat      string       `json:"mat"`   // material
	Kind     string       `json:"kind"`  // the piece's kind
	MinSpeed float64      `json:"minSpeed"`
	Boost    float64      `json:"boost"`              // its piece's boost pad: the speed it pushes a car up to (m/s; 0 none)
	BoostCap bool         `json:"boostCap,omitempty"` // ... and no further (RoadPiece.BoostCap; else up to the car's top + sim.CarPadOver if more)
	K        float64      `json:"k"`                  // the deck's curvature along the road (rad/m; + concave: a loop's inside, a ramp's foot; - a crest)
}

// Grid is a broadphase over hulls: the indices of the hulls whose
// bounds touch each hullCell square (x, z), every list ascending.
type Grid struct {
	Cells map[int][]int `json:"cells"`
	// The cells with hulls lie within Lo..Hi (x, z cell indices; Lo > Hi: none):
	// Near clamps a box to them, so one without an end (a car flung to
	// infinity) is a bounded walk, never a frozen frame (tk_20e0417d).
	Lo [2]int `json:"lo"`
	Hi [2]int `json:"hi"`
	// Buf: NearN's result, reused by every call (no slice per query: in JS each
	// was a new array, a car step's main garbage, tk_e6e1b1f1).
	Buf []int `json:"-"`
}

// Start is road rd's start frame.
func Start(rd *content.Road) Frame {
	sy, cy := detmath.Sin(rd.Yaw), detmath.Cos(rd.Yaw)
	fr := Frame{P: rd.Pos, R: Vec3{cy, 0, -sy}, U: Vec3{0, 1, 0}, F: Vec3{-sy, 0, -cy}, S: 0}
	fr = roadTurn(fr, rd.Pitch, 0, 0)
	return roadTurn(fr, 0, 0, rd.Roll)
}

// roadEase is the share of a piece's turn done by t (0..1) with ease e: the
// integral of a trapezoid rate rising over [0, e], flat, falling over [1-e, 1].
func roadEase(t, e float64) float64 {
	if e <= 0 {
		return t
	}
	e = math.Min(e, 0.5)
	h := 1 / (1 - e)
	if t <= e {
		return float64(h*t) * t / float64(2*e)
	}
	if t <= 1-e {
		return float64(h * (float64(e/2) + t - e))
	}
	u := 1 - t
	return 1 - float64(float64(h*u)*u/float64(2*e))
}

// roadTurn turns frame fr by the body rotation (pitch about R, yaw about U,
// roll about F; radians): Rodrigues about the world axis they make, then the
// basis made orthonormal again.
func roadTurn(fr Frame, pitch, yaw, roll float64) Frame {
	ax := Vec3{
		float64(pitch*fr.R[0]) + float64(yaw*fr.U[0]) + float64(roll*fr.F[0]),
		float64(pitch*fr.R[1]) + float64(yaw*fr.U[1]) + float64(roll*fr.F[1]),
		float64(pitch*fr.R[2]) + float64(yaw*fr.U[2]) + float64(roll*fr.F[2]),
	}
	th := math.Sqrt(vdot(ax, ax))
	if th < 1e-15 {
		return fr
	}
	k := Vec3{ax[0] / th, ax[1] / th, ax[2] / th}
	s, c := detmath.Sin(th), detmath.Cos(th)
	f := vnorm(rodrigues(fr.F, k, s, c))
	u := rodrigues(fr.U, k, s, c)
	r := vnorm(vcross(f, u))
	u = vcross(r, f)
	return Frame{P: fr.P, R: r, U: u, F: f, S: fr.S}
}

// rodrigues is v turned about the unit axis k by the angle whose sine and
// cosine are s and c.
func rodrigues(v, k Vec3, s, c float64) Vec3 {
	kv := vcross(k, v)
	d := float64(vdot(k, v) * (1 - c))
	return Vec3{
		float64(v[0]*c) + float64(kv[0]*s) + float64(k[0]*d),
		float64(v[1]*c) + float64(kv[1]*s) + float64(k[1]*d),
		float64(v[2]*c) + float64(kv[2]*s) + float64(k[2]*d),
	}
}

func vdot(a, b Vec3) float64 {
	return float64(a[0]*b[0]) + float64(a[1]*b[1]) + float64(a[2]*b[2])
}

func vcross(a, b Vec3) Vec3 {
	return Vec3{float64(a[1]*b[2]) - float64(a[2]*b[1]), float64(a[2]*b[0]) - float64(a[0]*b[2]), float64(a[0]*b[1]) - float64(a[1]*b[0])}
}

func vnorm(a Vec3) Vec3 {
	l := math.Sqrt(vdot(a, a))
	if l < 1e-300 {
		return a
	}
	return Vec3{a[0] / l, a[1] / l, a[2] / l}
}

// roadAdvance moves frame fr along piece pc from t0 to t1 (shares of the
// piece), in steps of at most roadStep: each step turns half its rotation,
// moves along the chord (for a circular arc exactly: ds * sinc(half angle)
// along the half-turned forward), then turns the other half.
func roadAdvance(from Frame, pc *content.RoadPiece, t0, t1 float64) Frame {
	fr := from
	n := int(math.Ceil(float64(pc.Len*(t1-t0)) / roadStep))
	if n < 1 {
		n = 1
	}
	for i := range n {
		a := t0 + float64((t1-t0)*float64(i))/float64(n)
		b := t0 + float64((t1-t0)*float64(i+1))/float64(n)
		if i == n-1 {
			b = t1
		}
		ds := float64(pc.Len * (b - a))
		k := roadEase(b, pc.Ease) - roadEase(a, pc.Ease)
		hp, hy, hr := float64(pc.Pitch*k)/2, float64(pc.Yaw*k)/2, float64(pc.Roll*k)/2
		mid := roadTurn(fr, hp, hy, hr)
		h := math.Sqrt(float64(hp*hp) + float64(hy*hy) + float64(hr*hr))
		sinc := 1.0
		if h > 1e-9 {
			sinc = detmath.Sin(h) / h
		}
		c := float64(ds * sinc)
		mid.P = Vec3{fr.P[0] + float64(mid.F[0]*c), fr.P[1] + float64(mid.F[1]*c), fr.P[2] + float64(mid.F[2]*c)}
		mid.S = fr.S + ds
		fr = roadTurn(mid, hp, hy, hr)
	}
	return fr
}

// roadSections is how many sections piece pc is cut into.
func roadSections(pc *content.RoadPiece) int {
	n := int(math.Ceil(pc.Len / roadMeshStep))
	turn := math.Sqrt(float64(pc.Pitch*pc.Pitch) + float64(pc.Yaw*pc.Yaw) + float64(pc.Roll*pc.Roll))
	n = max(n, int(math.Ceil(turn/roadSecAngle)))
	return max(n, 1)
}

// Frames is road rd's sections: the start, then per piece its sections'
// ends (pieces of no length are skipped). The last is the road's end.
func Frames(rd *content.Road) []Frame {
	fr := Start(rd)
	out := []Frame{fr}
	for pi := range rd.Pieces {
		pc := &rd.Pieces[pi]
		if pc.Len <= 0 {
			continue
		}
		n := roadSections(pc)
		for i := range n {
			fr = roadAdvance(fr, pc, float64(i)/float64(n), float64(i+1)/float64(n))
			out = append(out, fr)
		}
	}
	return out
}

// End is road rd's end frame.
func End(rd *content.Road) Frame {
	f := Frames(rd)
	return f[len(f)-1]
}

// roadPart is part p of profile pf as a rectangle across the road (x0..x1,
// + right) and over the deck's surface (y0..y1); ok false: the profile has no
// such part.
func roadPart(pf *content.RoadProfile, p int) (float64, float64, float64, float64, bool) {
	hw := float64(pf.Width / 2) // (a barrier: /2 is a product)
	y0 := -pf.Thick
	curb := pf.CurbW > 0 && pf.CurbH > 0
	cw := 0.0
	if curb {
		cw = pf.CurbW
	}
	switch p {
	case content.RoadDeck:
		return -hw, hw, y0, 0, pf.Width > 0 && pf.Thick > 0
	case content.RoadCurbL:
		return -hw - cw, -hw, y0, pf.CurbH, curb
	case content.RoadCurbR:
		return hw, hw + cw, y0, pf.CurbH, curb
	case content.RoadWallL:
		return -hw - cw - pf.WallT, -hw - cw, y0, pf.WallL, pf.WallL > 0 && pf.WallT > 0
	case content.RoadWallR:
		return hw + cw, hw + cw + pf.WallT, y0, pf.WallR, pf.WallR > 0 && pf.WallT > 0
	}
	return 0, 0, 0, 0, false
}

// roadMat is the material of part p.
func roadMat(pf *content.RoadProfile, p int) string {
	switch p {
	case content.RoadDeck:
		return pf.Deck
	case content.RoadCurbL, content.RoadCurbR:
		return pf.Curb
	}
	return pf.Wall
}

// roadAt is the point x across and y over the deck at frame fr.
func roadAt(fr *Frame, x, y float64) Vec3 {
	return Vec3{
		fr.P[0] + float64(fr.R[0]*x) + float64(fr.U[0]*y),
		fr.P[1] + float64(fr.R[1]*x) + float64(fr.U[1]*y),
		fr.P[2] + float64(fr.R[2]*x) + float64(fr.U[2]*y),
	}
}

// Compile is the hulls of every road, in order: road by road, piece by
// piece, section by section, part by part.
func Compile(roads []content.Road) []Hull {
	var out []Hull
	for ri := range roads {
		rd := &roads[ri]
		if len(rd.Profiles) == 0 {
			continue
		}
		fr := Start(rd)
		for pi := range rd.Pieces {
			pc := &rd.Pieces[pi]
			if pc.Len <= 0 {
				continue
			}
			pf := &rd.Profiles[0]
			if pc.Profile > 0 && pc.Profile < len(rd.Profiles) {
				pf = &rd.Profiles[pc.Profile]
			}
			n := roadSections(pc)
			for i := range n {
				t0, t1 := float64(i)/float64(n), float64(i+1)/float64(n)
				nx := roadAdvance(fr, pc, t0, t1)
				k := float64(pc.Pitch*(roadEase(t1, pc.Ease)-roadEase(t0, pc.Ease))) / float64(pc.Len*(t1-t0))
				for p := content.RoadDeck; p <= content.RoadWallR; p++ {
					x0, x1, y0, y1, ok := roadPart(pf, p)
					if !ok {
						continue
					}
					// A rolling piece twists the deck: each hull's top is two
					// triangles tilted along the road by the roll rate times
					// their width, so the deck is cut into strips across it.
					strips := 1
					if p == content.RoadDeck && pc.Roll != 0 {
						strips = int(math.Ceil((x1 - x0) / roadStrip))
					}
					for st := range strips {
						a := x0 + float64((x1-x0)*float64(st))/float64(strips)
						b := x0 + float64((x1-x0)*float64(st+1))/float64(strips)
						if st == strips-1 {
							b = x1
						}
						// The corners: at this section, then the next one.
						xs := [4]float64{a, b, b, a}
						ys := [4]float64{y1, y1, y0, y0}
						var pts, tex []Vec3
						for e := range 2 {
							f := &fr
							if e == 1 {
								f = &nx
							}
							for c := range 4 {
								pts = append(pts, roadAt(f, xs[c], ys[c]))
								tex = append(tex, Vec3{f.S, xs[c], ys[c]})
							}
						}
						h, ok := convexHull(pts, tex)
						if !ok {
							continue
						}
						h.Part, h.Road, h.Piece = p, ri, pi
						h.Mat, h.Kind, h.MinSpeed, h.K = roadMat(pf, p), pc.Kind, pc.MinSpeed, k
						if pc.Boost > 0 && p == content.RoadDeck { // a boost pad: its deck (sides too) drawn as one
							h.Mat, h.Boost, h.BoostCap = content.BoostPad, pc.Boost, pc.BoostCap
						}
						out = append(out, h)
					}
				}
				fr = nx
			}
		}
	}
	return out
}

// convexHull is the convex hull of pts (tex: each point's texture frame): its
// planes from every triple of points with no point outside (duplicates within
// hullEps merged), its faces, its bounds. ok false: degenerate (flat).
func convexHull(pts, tex []Vec3) (Hull, bool) {
	h := Hull{Min: Vec3{math.Inf(1), math.Inf(1), math.Inf(1)}, Max: Vec3{math.Inf(-1), math.Inf(-1), math.Inf(-1)}, V: nil, T: nil, P: nil, F: nil, Part: 0, Road: 0, Piece: 0, Mat: "", Kind: "", MinSpeed: 0, Boost: 0, BoostCap: false, K: 0}
	// Distinct points only.
	for i := range pts {
		dup := false
		for j := range h.V {
			d := Vec3{pts[i][0] - h.V[j][0], pts[i][1] - h.V[j][1], pts[i][2] - h.V[j][2]}
			if vdot(d, d) < float64(hullEps*hullEps) {
				dup = true
				break
			}
		}
		if !dup {
			h.V = append(h.V, pts[i])
			h.T = append(h.T, tex[i])
			for a := range 3 {
				h.Min[a] = math.Min(h.Min[a], pts[i][a])
				h.Max[a] = math.Max(h.Max[a], pts[i][a])
			}
		}
	}
	nv := len(h.V)
	if nv < 4 {
		return h, false
	}
	for i := 0; i < nv; i++ {
		for j := i + 1; j < nv; j++ {
			for k := j + 1; k < nv; k++ {
				a, b, c := h.V[i], h.V[j], h.V[k]
				n := vcross(Vec3{b[0] - a[0], b[1] - a[1], b[2] - a[2]}, Vec3{c[0] - a[0], c[1] - a[1], c[2] - a[2]})
				l := math.Sqrt(vdot(n, n))
				if l < 1e-9 {
					continue
				}
				n = Vec3{n[0] / l, n[1] / l, n[2] / l}
				d := vdot(n, a)
				above, below := 0, 0
				for m := range nv {
					e := vdot(n, h.V[m]) - d
					if e > hullEps {
						above++
					} else if e < -hullEps {
						below++
					}
				}
				if (above > 0 && below > 0) || (above == 0 && below == 0) {
					continue
				}
				if above > 0 {
					n, d = Vec3{-n[0], -n[1], -n[2]}, -d
				}
				dup := false
				for q := range h.P {
					pq := h.P[q]
					if math.Abs(pq[0]-n[0]) < hullEps && math.Abs(pq[1]-n[1]) < hullEps && math.Abs(pq[2]-n[2]) < hullEps && math.Abs(pq[3]-d) < hullEps {
						dup = true
						break
					}
				}
				if !dup {
					h.P = append(h.P, [4]float64{n[0], n[1], n[2], d})
				}
			}
		}
	}
	if len(h.P) < 4 {
		return h, false
	}
	for q := range h.P {
		h.F = append(h.F, hullFace(&h, q))
	}
	return h, true
}

// hullFace is the vertices on plane q of h, counter-clockwise seen from
// outside (sorted by a pseudo-angle round their centroid).
func hullFace(h *Hull, q int) []int {
	pl := h.P[q]
	n := Vec3{pl[0], pl[1], pl[2]}
	var idx []int
	var c Vec3
	for i := range h.V {
		if math.Abs(vdot(n, h.V[i])-pl[3]) <= 10*hullEps {
			idx = append(idx, i)
			c = Vec3{c[0] + h.V[i][0], c[1] + h.V[i][1], c[2] + h.V[i][2]}
		}
	}
	m := float64(len(idx))
	c = Vec3{c[0] / m, c[1] / m, c[2] / m}
	v0 := h.V[idx[0]]
	u := vnorm(Vec3{v0[0] - c[0], v0[1] - c[1], v0[2] - c[2]})
	w := vcross(n, u)
	key := make([]float64, len(idx))
	for i := range idx {
		v := h.V[idx[i]]
		dv := Vec3{v[0] - c[0], v[1] - c[1], v[2] - c[2]}
		key[i] = pseudoAngle(vdot(dv, u), vdot(dv, w))
	}
	for i := 1; i < len(idx); i++ { // insertion sort by key
		for j := i; j > 0 && key[j] < key[j-1]; j-- {
			key[j], key[j-1] = key[j-1], key[j]
			idx[j], idx[j-1] = idx[j-1], idx[j]
		}
	}
	return idx
}

// pseudoAngle orders directions (x, y) by their angle from +x towards +y,
// 0..4 (a diamond angle: monotonic in the true one, no trigonometry).
func pseudoAngle(x, y float64) float64 {
	ax, ay := math.Abs(x), math.Abs(y)
	if ax+ay < 1e-300 {
		return 0
	}
	p := y / (ax + ay)
	if x < 0 {
		return 2 - p
	}
	if y < 0 {
		return 4 + p
	}
	return p
}

// RayHull is where the ray from o along d (any length; t in its units) enters
// hull h within tmax: t and the plane it enters through. A ray starting
// inside doesn't hit it (as RaySolid: a shadow ray from a face touching it).
func RayHull(h *Hull, o, d Vec3, tmax float64) (float64, int, bool) {
	t0, t1, face := 0.0, tmax, -1
	for i := range h.P {
		pl := &h.P[i] // read in place (a copy and a normal per plane were most of a car step's garbage in JS: tk_e6e1b1f1)
		dn := float64(pl[0]*d[0]) + float64(pl[1]*d[1]) + float64(pl[2]*d[2])
		dist := pl[3] - (float64(pl[0]*o[0]) + float64(pl[1]*o[1]) + float64(pl[2]*o[2])) // > 0: o is inside this plane
		if math.Abs(dn) < 1e-12 {
			if dist < 0 {
				return 0, -1, false
			}
			continue
		}
		t := dist / dn
		if dn < 0 { // entering
			if t > t0 || face < 0 && t >= t0 {
				t0, face = t, i
			}
		} else if t < t1 {
			t1 = t
		}
		if t0 > t1 {
			return 0, -1, false
		}
	}
	if face < 0 {
		return 0, -1, false
	}
	return t0, face, true
}

// InHull: point x is inside h (within eps of its faces counts).
func InHull(h *Hull, x Vec3, eps float64) bool {
	for i := range h.P {
		pl := h.P[i]
		if float64(pl[0]*x[0])+float64(pl[1]*x[1])+float64(pl[2]*x[2])-pl[3] > eps {
			return false
		}
	}
	return true
}

func hullCellOf(v float64) int { return int(math.Floor(v / hullCell)) }

func hullKey(ix, iz int) int { return (ix+32768)*65536 + iz + 32768 }

// InBounds is whether the box lo..hi touches hull h's bounds (with a µm's
// margin): a point inside h, or a segment meeting it, is within them, so a
// hull it misses can be skipped exactly. A vertical loop stacks hundreds of
// hulls in each grid cell (the grid is x, z): this keeps a step there cheap.
func InBounds(h *Hull, lo, hi Vec3) bool {
	const m = 1e-6
	return lo[0] <= h.Max[0]+m && hi[0] >= h.Min[0]-m && lo[1] <= h.Max[1]+m && hi[1] >= h.Min[1]-m && lo[2] <= h.Max[2]+m && hi[2] >= h.Min[2]-m
}

// span is the cells lo..hi (m) covers, clamped to mn..mx (cells) before
// they are made ints (an infinite or huge bound is the grid's edge); NaN or
// lo > hi: none (1, 0).
func (g *Grid) span(lo, hi float64, mn, mx int) (int, int) {
	if !(lo <= hi) {
		return 1, 0
	}
	a, b := math.Floor(lo/hullCell), math.Floor(hi/hullCell)
	if a < float64(mn) {
		a = float64(mn)
	}
	if b > float64(mx) {
		b = float64(mx)
	}
	if a > b {
		return 1, 0
	}
	return int(a), int(b)
}

// CellSpan is the cells Near(lo, hi) walks: x0..x1, z0..z1 (x0 > x1: none).
func (g *Grid) CellSpan(lo, hi Vec3) (int, int, int, int) {
	x0, x1 := g.span(lo[0], hi[0], g.Lo[0], g.Hi[0])
	z0, z1 := g.span(lo[2], hi[2], g.Lo[1], g.Hi[1])
	return x0, x1, z0, z1
}

// InCells: hull h is in one of the cells x0..x1, z0..z1 (as NewGrid files it:
// Near(lo, hi) offers it for those cells' query).
func InCells(h *Hull, x0, x1, z0, z1 int) bool {
	return x0 <= x1 && z0 <= z1 && hullCellOf(h.Min[0]) <= x1 && hullCellOf(h.Max[0]) >= x0 && hullCellOf(h.Min[2]) <= z1 && hullCellOf(h.Max[2]) >= z0
}

// NewGrid is the broadphase over hs.
func NewGrid(hs []Hull) *Grid {
	g := &Grid{Cells: map[int][]int{}, Lo: [2]int{1, 1}, Hi: [2]int{0, 0}}
	for i := range hs {
		h := &hs[i]
		if i == 0 || hullCellOf(h.Min[0]) < g.Lo[0] {
			g.Lo[0] = hullCellOf(h.Min[0])
		}
		if i == 0 || hullCellOf(h.Min[2]) < g.Lo[1] {
			g.Lo[1] = hullCellOf(h.Min[2])
		}
		if i == 0 || hullCellOf(h.Max[0]) > g.Hi[0] {
			g.Hi[0] = hullCellOf(h.Max[0])
		}
		if i == 0 || hullCellOf(h.Max[2]) > g.Hi[1] {
			g.Hi[1] = hullCellOf(h.Max[2])
		}
		for ix := hullCellOf(h.Min[0]); ix <= hullCellOf(h.Max[0]); ix++ {
			for iz := hullCellOf(h.Min[2]); iz <= hullCellOf(h.Max[2]); iz++ {
				k := hullKey(ix, iz)
				g.Cells[k] = append(g.Cells[k], i)
			}
		}
	}
	return g
}

// Near is the indices of the hulls whose bounds may touch the
// box lo..hi (x, z; every hull in a cell it touches), ascending, each once: a
// new slice (NearN for the hot paths).
func (g *Grid) Near(lo, hi Vec3) []int {
	n := g.NearN(lo, hi)
	out := make([]int, n)
	for k := range n {
		out[k] = g.Buf[k]
	}
	return out
}

// NearN is Near into g.Buf[:n], returning n: no allocation once Buf has
// grown. Buf is g's one buffer, so a loop over it must not query g again
// before it is done (the sim's three callers test hulls only; one World
// is stepped by one goroutine).
func (g *Grid) NearN(lo, hi Vec3) int {
	n := 0
	x0, x1 := g.span(lo[0], hi[0], g.Lo[0], g.Hi[0])
	z0, z1 := g.span(lo[2], hi[2], g.Lo[1], g.Hi[1])
	for ix := x0; ix <= x1; ix++ {
		for iz := z0; iz <= z1; iz++ {
			c := g.Cells[hullKey(ix, iz)]
			for _, i := range c {
				// insert sorted, once
				j := n
				for j > 0 && g.Buf[j-1] > i {
					j--
				}
				if j > 0 && g.Buf[j-1] == i {
					continue
				}
				if n == len(g.Buf) {
					g.Buf = append(g.Buf, 0)
				}
				for m := n; m > j; m-- {
					g.Buf[m] = g.Buf[m-1]
				}
				g.Buf[j] = i
				n++
			}
		}
	}
	return n
}

// Ray is the nearest of hulls hs (g's) that the ray o + t·d meets within
// maxT: t, the hull's index and the plane it enters through (index -1:
// none, t = maxT). It walks g's cells along the ray's x, z (a 2D DDA) and
// stops after the cell that holds a hit nearer than the next cell's entry.
func (g *Grid) Ray(hs []Hull, o, d Vec3, maxT float64) (float64, int, int) {
	best, bi, bf := maxT, -1, -1
	ix, iz := hullCellOf(o[0]), hullCellOf(o[2])
	sx, sz := 0, 0
	tx, tz := math.Inf(1), math.Inf(1) // the ray's t at the next x, z cell boundary
	dx, dz := math.Inf(1), math.Inf(1) // t across one cell
	if d[0] > 1e-12 {
		sx, tx, dx = 1, (float64(float64(ix+1)*hullCell)-o[0])/d[0], hullCell/d[0]
	} else if d[0] < -1e-12 {
		sx, tx, dx = -1, (float64(float64(ix)*hullCell)-o[0])/d[0], -hullCell/d[0]
	}
	if d[2] > 1e-12 {
		sz, tz, dz = 1, (float64(float64(iz+1)*hullCell)-o[2])/d[2], hullCell/d[2]
	} else if d[2] < -1e-12 {
		sz, tz, dz = -1, (float64(float64(iz)*hullCell)-o[2])/d[2], -hullCell/d[2]
	}
	t := 0.0
	for range 4096 {
		// The segment up to the nearest hit so far (finite best): a hull whose bounds it
		// misses has no nearer hit (the loop's stacked hulls skipped cheaply).
		fin := best < math.Inf(1)
		e := Vec3{o[0] + float64(d[0]*best), o[1] + float64(d[1]*best), o[2] + float64(d[2]*best)}
		slo := Vec3{math.Min(o[0], e[0]), math.Min(o[1], e[1]), math.Min(o[2], e[2])}
		shi := Vec3{math.Max(o[0], e[0]), math.Max(o[1], e[1]), math.Max(o[2], e[2])}
		for _, i := range g.Cells[hullKey(ix, iz)] {
			if fin && !InBounds(&hs[i], slo, shi) {
				continue
			}
			if th, f, ok := RayHull(&hs[i], o, d, best); ok && (bi < 0 || th < best || th == best && i < bi) {
				best, bi, bf = th, i, f
			}
		}
		t = math.Min(tx, tz)
		if t >= best || t >= maxT || (sx == 0 && sz == 0) {
			break
		}
		if tx < tz {
			ix += sx
			tx += dx
		} else {
			iz += sz
			tz += dz
		}
	}
	return best, bi, bf
}
