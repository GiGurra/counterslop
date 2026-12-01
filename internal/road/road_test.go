package road

import (
	"encoding/json"
	"math"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/prefabs"
)

func prof() content.RoadProfile {
	return prefabs.RoadProfile(12, 0, 2, "concrete", "metal", "metal")
}

func road(pcs ...[]content.RoadPiece) content.Road {
	return content.Road{Name: "t", Pos: [3]float64{0, 10, 0}, Profiles: []content.RoadProfile{prof()}, Pieces: prefabs.RoadPieces(pcs...)}
}

func near(a, b Vec3, tol float64) bool {
	return math.Abs(a[0]-b[0]) <= tol && math.Abs(a[1]-b[1]) <= tol && math.Abs(a[2]-b[2]) <= tol
}

func TestStartFrame(t *testing.T) {
	rd := content.Road{Yaw: math.Pi / 2}
	f := Start(&rd)
	// Yaw 90 degrees (left of -z): facing -x, right is -z.
	if !near(f.F, Vec3{-1, 0, 0}, 1e-12) || !near(f.R, Vec3{0, 0, -1}, 1e-12) || !near(f.U, Vec3{0, 1, 0}, 1e-12) {
		t.Fatalf("frame %+v", f)
	}
	rd = content.Road{Pitch: 0.3, Roll: 0.2}
	f = Start(&rd)
	if math.Abs(f.F[1]-math.Sin(0.3)) > 1e-12 {
		t.Fatalf("pitch: F %v", f.F)
	}
	if f.R[1] >= 0 { // roll +: right side down
		t.Fatalf("roll: R %v", f.R)
	}
}

func TestEaseExactTotals(t *testing.T) {
	for _, e := range []float64{0, 0.1, 0.25, 0.5} {
		if roadEase(0, e) != 0 || math.Abs(roadEase(1, e)-1) > 1e-15 || math.Abs(roadEase(0.5, e)-0.5) > 1e-15 {
			t.Fatalf("ease %v: %v %v %v", e, roadEase(0, e), roadEase(0.5, e), roadEase(1, e))
		}
		prev := 0.0
		for i := 1; i <= 100; i++ {
			v := roadEase(float64(i)/100, e)
			if v < prev {
				t.Fatalf("ease %v not monotonic at %d", e, i)
			}
			prev = v
		}
	}
}

func TestStraightAndTurn(t *testing.T) {
	rd := road(prefabs.RoadStraight(20))
	if e := End(&rd); !near(e.P, Vec3{0, 10, -20}, 1e-9) || math.Abs(e.S-20) > 1e-9 {
		t.Fatalf("straight end %+v", e)
	}
	// A constant-rate quarter turn left of radius 10: ends at (-10, 10, -10) facing -x.
	rd = road([]content.RoadPiece{{Len: 10 * math.Pi / 2, Yaw: math.Pi / 2}})
	e := End(&rd)
	if !near(e.P, Vec3{-10, 10, -10}, 1e-6) || !near(e.F, Vec3{-1, 0, 0}, 1e-9) {
		t.Fatalf("turn end %+v", e)
	}
	// Eased: the heading is exact, and a turn back the other way undoes it.
	rd = road(prefabs.RoadTurn(15, 0.7), prefabs.RoadStraight(5), prefabs.RoadTurn(15, -0.7))
	e = End(&rd)
	if !near(e.F, Vec3{0, 0, -1}, 1e-9) || math.Abs(e.P[1]-10) > 1e-9 {
		t.Fatalf("eased S end %+v", e)
	}
}

func TestLoopComesBackRound(t *testing.T) {
	rd := road(prefabs.RoadLoop(9, 14, 8))
	e := End(&rd)
	if !near(e.F, Vec3{0, 0, -1}, 1e-9) || !near(e.U, Vec3{0, 1, 0}, 1e-9) {
		t.Fatalf("loop frame %+v", e)
	}
	if math.Abs(e.P[1]-10) > 1e-6 || math.Abs(e.P[0]-14) > 0.2 {
		t.Fatalf("loop end %v: want height 10, 14 m to the right", e.P)
	}
	// The top: about two radii up, upside down.
	var top Frame
	for _, f := range Frames(&rd) {
		if f.P[1] > top.P[1] {
			top = f
		}
	}
	if top.P[1] < 10+15 || top.P[1] > 10+20 || top.U[1] > -0.99 {
		t.Fatalf("loop top %+v", top)
	}
}

func TestSpiralRises(t *testing.T) {
	rd := road(prefabs.RoadSpiral(16, 2, 12, 0.2, 10))
	e := End(&rd)
	if !near(e.U, Vec3{0, 1, 0}, 1e-6) {
		t.Fatalf("spiral leaves it tilted: %+v", e)
	}
	// The helix itself (the third piece) rises exactly 12 and comes back
	// round over its start.
	h := road(prefabs.RoadSpiral(16, 2, 12, 0.2, 10)[:3])
	f0 := road(prefabs.RoadSpiral(16, 2, 12, 0.2, 10)[:2])
	a, b := End(&f0), End(&h)
	if math.Abs(b.P[1]-a.P[1]-12) > 1e-3 || math.Hypot(b.P[0]-a.P[0], b.P[2]-a.P[2]) > 1e-3 {
		t.Fatalf("helix from %v to %v", a.P, b.P)
	}
	if !near(a.F, b.F, 1e-6) || !near(a.U, b.U, 1e-6) {
		t.Fatalf("helix frame changed: %+v -> %+v", a, b)
	}
}

func TestBarrelRollLevelsOut(t *testing.T) {
	rd := road(prefabs.RoadBarrelRoll(7, 0.35, 12))
	e := End(&rd)
	if !near(e.U, Vec3{0, 1, 0}, 1e-6) || !near(e.F, Vec3{0, 0, -1}, 1e-6) {
		t.Fatalf("barrel roll end %+v", e)
	}
	inv := false
	for _, f := range Frames(&rd) {
		if f.U[1] < -0.99 {
			inv = true
		}
	}
	if !inv {
		t.Fatal("never upside down")
	}
}

func TestBankedAndWallRide(t *testing.T) {
	rd := road(prefabs.RoadBanked(30, math.Pi/2, 0.3, 10))
	e := End(&rd)
	if !near(e.U, Vec3{0, 1, 0}, 1e-6) || !near(e.F, Vec3{-1, 0, 0}, 1e-6) {
		t.Fatalf("banked end %+v", e)
	}
	// Mid-corner the deck leans in (left side down) and stays level ahead.
	fs := Frames(&rd)
	m := fs[len(fs)/2]
	if m.R[1] < 0.2 || math.Abs(m.F[1]) > 1e-6 {
		t.Fatalf("banked middle %+v", m)
	}
	rd = road(prefabs.RoadWallRide(math.Pi/2, 12, 30))
	fs = Frames(&rd)
	m = fs[len(fs)/2]
	if math.Abs(m.U[1]) > 1e-9 || m.R[1] > -0.999 {
		t.Fatalf("wall ride middle %+v", m)
	}
	if e := End(&rd); !near(e.U, Vec3{0, 1, 0}, 1e-9) {
		t.Fatalf("wall ride end %+v", e)
	}
}

func TestRampRises(t *testing.T) {
	rd := road(prefabs.RoadRamp(40, 6))
	e := End(&rd)
	if math.Abs(e.P[1]-16) > 1e-6 || !near(e.F, Vec3{0, 0, -1}, 1e-9) {
		t.Fatalf("ramp end %+v", e)
	}
}

// every test road: a bit of everything.
func testRoads() []content.Road {
	pf2 := prefabs.RoadProfile(10, 3, 3, "concrete", "metal", "metal")
	a := road(prefabs.RoadStraight(10), prefabs.RoadBanked(25, 1.2, 0.25, 8), prefabs.RoadRamp(30, 5), prefabs.RoadLoop(9, 14, 8),
		prefabs.RoadSpiral(14, 1, -8, 0.15, 8), prefabs.RoadBarrelRoll(7, 0.35, 10), prefabs.RoadWallRide(1.4, 10, 15), prefabs.RoadKicker(0.3, 8))
	a.Profiles = append(a.Profiles, pf2)
	a.Pieces[1].Profile = 1
	b := content.Road{Name: "land", Pos: [3]float64{40, 3, -80}, Yaw: 0.6, Pitch: -0.3, Profiles: []content.RoadProfile{pf2}, Pieces: prefabs.RoadPieces(prefabs.RoadLanding(0.3, 10), prefabs.RoadTurn(20, -2))}
	return []content.Road{a, b}
}

func TestHullsConvexAndWatertight(t *testing.T) {
	rs := testRoads()
	hs := Compile(rs)
	if len(hs) < 500 {
		t.Fatalf("only %d hulls", len(hs))
	}
	hexa, split := 0, 0
	for i := range hs {
		h := &hs[i]
		for _, v := range h.V {
			if !InHull(h, v, 1e-6) {
				t.Fatalf("hull %d: vertex %v outside", i, v)
			}
		}
		for q, f := range h.F {
			if len(f) < 3 {
				t.Fatalf("hull %d face %d: %v", i, q, f)
			}
			// Counter-clockwise from outside: the face's winding normal is the plane's.
			a, b, c := h.V[f[0]], h.V[f[1]], h.V[f[2]]
			n := vcross(Vec3{b[0] - a[0], b[1] - a[1], b[2] - a[2]}, Vec3{c[0] - a[0], c[1] - a[1], c[2] - a[2]})
			if vdot(n, Vec3{h.P[q][0], h.P[q][1], h.P[q][2]}) <= 0 {
				t.Fatalf("hull %d face %d wound inwards", i, q)
			}
		}
		if len(h.P) == 6 {
			hexa++
		} else {
			split++
		}
	}
	if hexa == 0 || split == 0 {
		t.Fatalf("hexahedra %d, split %d: want both", hexa, split)
	}
	// Watertight deck: every deck corner inside a piece (not at its two ends,
	// where the profile may change) is a corner of another deck hull too, bit
	// for bit (the next section's, the strip beside it).
	type pk struct{ r, p int }
	lo, hi := map[pk]float64{}, map[pk]float64{}
	for i := range hs {
		k := pk{hs[i].Road, hs[i].Piece}
		for _, tv := range hs[i].T {
			if v, ok := lo[k]; !ok || tv[0] < v {
				lo[k] = tv[0]
			}
			if v, ok := hi[k]; !ok || tv[0] > v {
				hi[k] = tv[0]
			}
		}
	}
	uses := map[Vec3]int{}
	for i := range hs {
		if hs[i].Part == content.RoadDeck {
			for _, v := range hs[i].V {
				uses[v]++
			}
		}
	}
	for i := range hs {
		h := &hs[i]
		if h.Part != content.RoadDeck {
			continue
		}
		for k, v := range h.V {
			if k2 := (pk{h.Road, h.Piece}); uses[v] < 2 && h.T[k][0] != lo[k2] && h.T[k][0] != hi[k2] {
				t.Fatalf("deck hull %d: corner %v (road coords %v) in no other hull", i, v, h.T[k])
			}
		}
	}
}

func TestRayHull(t *testing.T) {
	hs := Compile(testRoads())
	r := rand.New(rand.NewPCG(3, 5))
	hits := 0
	for n := 0; n < 4000; n++ {
		h := &hs[r.IntN(len(hs))]
		c := Vec3{(h.Min[0] + h.Max[0]) / 2, (h.Min[1] + h.Max[1]) / 2, (h.Min[2] + h.Max[2]) / 2}
		o := Vec3{c[0] + (r.Float64()-0.5)*12, c[1] + (r.Float64()-0.5)*12, c[2] + (r.Float64()-0.5)*12}
		tgt := Vec3{c[0] + (r.Float64()-0.5)*2, c[1] + (r.Float64()-0.5)*2, c[2] + (r.Float64()-0.5)*2}
		d := Vec3{tgt[0] - o[0], tgt[1] - o[1], tgt[2] - o[2]}
		tt, face, ok := RayHull(h, o, d, 2)
		// Brute force: march.
		first := -1.0
		if !InHull(h, o, 0) {
			for k := 0; k <= 20000; k++ {
				s := 2 * float64(k) / 20000
				if InHull(h, Vec3{o[0] + d[0]*s, o[1] + d[1]*s, o[2] + d[2]*s}, 0) {
					first = s
					break
				}
			}
		}
		if !ok && first >= 0 {
			t.Fatalf("ray %d: missed, marching found it at %v", n, first)
		}
		if ok {
			hits++
			if first >= 0 && math.Abs(tt-first) > 2e-4 {
				t.Fatalf("ray %d: t %v, marching %v", n, tt, first)
			}
			p := Vec3{o[0] + d[0]*tt, o[1] + d[1]*tt, o[2] + d[2]*tt}
			if !InHull(h, p, 1e-6) { // (a graze too thin for the march is fine: on the hull)
				t.Fatalf("ray %d: hit point %v not on the hull", n, p)
			}
			pl := h.P[face]
			if math.Abs(pl[0]*p[0]+pl[1]*p[1]+pl[2]*p[2]-pl[3]) > 1e-6 {
				t.Fatalf("ray %d: hit point off its face", n)
			}
		}
	}
	if hits < 1000 {
		t.Fatalf("only %d hits", hits)
	}
	// From inside: no hit.
	h := &hs[0]
	c := Vec3{(h.Min[0] + h.Max[0]) / 2, (h.Min[1] + h.Max[1]) / 2, (h.Min[2] + h.Max[2]) / 2}
	if InHull(h, c, 0) {
		if _, _, ok := RayHull(h, c, Vec3{0, 1, 0}, 100); ok {
			t.Fatal("a ray from inside hit")
		}
	}
}

func TestGridNear(t *testing.T) {
	hs := Compile(testRoads())
	g := NewGrid(hs)
	r := rand.New(rand.NewPCG(7, 9))
	for n := 0; n < 300; n++ {
		lo := Vec3{(r.Float64() - 0.5) * 200, 0, (r.Float64() - 0.7) * 200}
		hi := Vec3{lo[0] + r.Float64()*10, 0, lo[2] + r.Float64()*10}
		got := g.Near(lo, hi)
		for i := 1; i < len(got); i++ {
			if got[i] <= got[i-1] {
				t.Fatalf("not ascending once: %v", got)
			}
		}
		in := map[int]bool{}
		for _, i := range got {
			in[i] = true
		}
		for i := range hs {
			h := &hs[i]
			if h.Max[0] >= lo[0] && h.Min[0] <= hi[0] && h.Max[2] >= lo[2] && h.Min[2] <= hi[2] && !in[i] {
				t.Fatalf("hull %d overlaps %v..%v but is not near", i, lo, hi)
			}
		}
	}
}

func TestRoadParityWithJS(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not on PATH")
	}
	rs := testRoads()
	j, _ := json.Marshal(rs)
	f := filepath.Join(t.TempDir(), "roads.json")
	_ = os.WriteFile(f, j, 0o644)
	cmd := exec.Command(node, "testdata/roadparity.mjs", f)
	cmd.Stderr = os.Stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	var js struct {
		Hulls  []Hull    `json:"hulls"`
		Frames [][]Frame `json:"frames"`
	}
	if err := json.Unmarshal(out, &js); err != nil {
		t.Fatal(err)
	}
	hs := Compile(rs)
	if len(js.Hulls) != len(hs) {
		t.Fatalf("js %d hulls, go %d", len(js.Hulls), len(hs))
	}
	for i := range hs {
		if !reflect.DeepEqual(hs[i], js.Hulls[i]) {
			a, _ := json.Marshal(hs[i])
			b, _ := json.Marshal(js.Hulls[i])
			t.Fatalf("hull %d differs:\ngo %s\njs %s", i, a, b)
		}
	}
	for ri := range rs {
		if !reflect.DeepEqual(Frames(&rs[ri]), js.Frames[ri]) {
			t.Fatalf("road %d frames differ", ri)
		}
	}
}

func TestGridRay(t *testing.T) {
	hs := Compile(testRoads())
	g := NewGrid(hs)
	r := rand.New(rand.NewPCG(11, 17))
	hits := 0
	for n := 0; n < 3000; n++ {
		h := &hs[r.IntN(len(hs))]
		tg := Vec3{(h.Min[0] + h.Max[0]) / 2, (h.Min[1] + h.Max[1]) / 2, (h.Min[2] + h.Max[2]) / 2}
		o := Vec3{tg[0] + (r.Float64()-0.5)*120, tg[1] + (r.Float64()-0.5)*40, tg[2] + (r.Float64()-0.5)*120}
		if n%10 == 0 { // straight down, along an axis
			o = Vec3{tg[0], tg[1] + 30, tg[2]}
		}
		d := vnorm(Vec3{tg[0] - o[0], tg[1] - o[1], tg[2] - o[2]})
		tt, i, f := g.Ray(hs, o, d, 200)
		// Brute force over every hull.
		bt, bi := 200.0, -1
		for j := range hs {
			if th, _, ok := RayHull(&hs[j], o, d, bt); ok && (bi < 0 || th < bt) {
				bt, bi = th, j
			}
		}
		if (i < 0) != (bi < 0) || math.Abs(tt-bt) > 1e-9 {
			t.Fatalf("ray %d: grid %v (hull %d), brute %v (hull %d)", n, tt, i, bt, bi)
		}
		if i >= 0 {
			hits++
			if f < 0 {
				t.Fatal("hit without a face")
			}
		}
	}
	if hits < 2000 {
		t.Fatalf("%d hits", hits)
	}
}

// A curved wall ride turns about the vertical (its centre line level) through
// its angle, banked to its bank where it holds, flat at both ends, the bank
// eased (no step between frames: a car's up never jumps).
func TestWallCurve(t *testing.T) {
	for _, a := range []float64{math.Pi, -math.Pi / 2} {
		rd := road(prefabs.RoadWallCurve(20, a, 1.4, 20))
		fr := Frames(&rd)
		e := fr[len(fr)-1]
		want := Vec3{-math.Sin(a), 0, -math.Cos(a)} // forward -z turned left by a
		// (each segment turns at its mean bank: within 5 mrad)
		if !near(e.U, Vec3{0, 1, 0}, 5e-3) || !near(e.F, want, 5e-3) {
			t.Fatalf("a %v: end %+v, want forward %v", a, e, want)
		}
		steep, step := 1.0, 0.0
		for i, f := range fr {
			if math.Abs(f.P[1]-fr[0].P[1]) > 0.05 {
				t.Fatalf("a %v: centre line off level at %+v", a, f)
			}
			steep = math.Min(steep, f.U[1])
			if i > 0 {
				step = math.Max(step, math.Acos(math.Min(1, f.U[0]*fr[i-1].U[0]+f.U[1]*fr[i-1].U[1]+f.U[2]*fr[i-1].U[2])))
			}
		}
		if math.Abs(steep-math.Cos(1.4)) > 1e-3 || step > 0.1 {
			t.Fatalf("a %v: steepest up %v (want %v), largest step %v rad", a, steep, math.Cos(1.4), step)
		}
	}
}

// Near over a box with no end (a car flung to infinity, NaN) or a huge one returns at once:
// its cells are clamped to the grid's (the client's loop over -Inf cells never ended:
// tk_20e0417d, the game frozen in a loop); NaN touches nothing.
func TestGridNearUnbounded(t *testing.T) {
	g := NewGrid(Compile(testRoads()))
	all := g.Near(Vec3{-1e300, 0, -1e300}, Vec3{1e300, 0, 1e300})
	if len(all) == 0 {
		t.Fatal("a huge box touches nothing")
	}
	inf := g.Near(Vec3{math.Inf(-1), 0, math.Inf(-1)}, Vec3{math.Inf(1), 0, math.Inf(1)})
	if len(inf) != len(all) {
		t.Fatalf("an infinite box: %d hulls, the huge one %d", len(inf), len(all))
	}
	if n := g.Near(Vec3{math.NaN(), 0, 0}, Vec3{math.NaN(), 0, 0}); len(n) != 0 {
		t.Fatalf("NaN touches %d", len(n))
	}
	if n := g.Near(Vec3{1e300, 0, 1e300}, Vec3{1e300, 0, 1e300}); len(n) != 0 {
		t.Fatalf("far away touches %d", len(n))
	}
}
