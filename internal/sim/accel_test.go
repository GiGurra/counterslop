package sim

import (
	"encoding/json"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"sort"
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

// Player movement over the box tree is the scan over every box, bit for bit
// (free, moveH, moveV: each hit that moves the body asks again where it
// went): bodies walking, jumping and crouching from the spawns of the maps
// with the most boxes, one world with the tree, one without.
func TestStepTreeIsScan(t *testing.T) {
	for _, name := range []string{"gs_megabyte", "cq_moonshot", "de_stack", "lab_stunt"} {
		raw, err := os.ReadFile("../content/maps/testdata/" + name + ".json")
		if err != nil {
			t.Fatal(err)
		}
		var m content.Map
		if err := json.Unmarshal(raw, &m); err != nil {
			t.Fatal(err)
		}
		wt := NewWorld(&m)
		ws := NewWorld(&m)
		ws.BoxTree = nil
		r := rand.New(rand.NewSource(9))
		steps := 0
		for i := 0; i < 40; i++ {
			sp := m.Spawns[i%len(m.Spawns)]
			p := Vec3{sp[0] + (r.Float64()-0.5)*6, sp[1] + 0.05, sp[2] + (r.Float64()-0.5)*6}
			a, b := NewBody(p), NewBody(p)
			for k := 0; k < 300; k++ {
				in := Input{F: math.Cos(float64(k)*0.05 + float64(i)), R: math.Sin(float64(k)*0.07 + float64(i)*3), Walk: k%50 > 40, Jump: k%19 == 0, Crouch: k%29 > 22, Speed: 1, JumpHeld: k%19 < 3}
				ea, eb := wt.Step(a, in, 0.01), ws.Step(b, in, 0.01)
				steps++
				if !reflect.DeepEqual(a, b) || ea != eb {
					t.Fatalf("%s run %d step %d: tree %+v, scan %+v", name, i, k, *a, *b)
				}
			}
		}
		t.Logf("%s: %d steps identical", name, steps)
	}
}

// The same in small worlds packed with boxes and steep wedges, where a hit
// moves the body into boxes it didn't reach before (a slope pushes it off
// along its normal, up into a box over its head; a step up; a snap out of a
// wall): those are only met when the walk asks the tree again where the
// body went.
func TestStepTreeIsScanDense(t *testing.T) {
	r := rand.New(rand.NewSource(11))
	steps := 0
	for world := 0; world < 300; world++ {
		var bs []content.Box
		bs = append(bs, content.Box{Min: Vec3{-20, -1, -20}, Max: Vec3{20, 0, 20}, Kind: content.Concrete})
		for range 40 {
			c := Vec3{(r.Float64() - 0.5) * 8, r.Float64() * 4, (r.Float64() - 0.5) * 8}
			e := Vec3{0.1 + r.Float64()*1.5, 0.05 + r.Float64()*1.2, 0.1 + r.Float64()*1.5}
			b := content.Box{Min: Vec3{c[0] - e[0], c[1] - e[1], c[2] - e[2]}, Max: Vec3{c[0] + e[0], c[1] + e[1], c[2] + e[2]}, Kind: content.Concrete}
			if r.Intn(2) == 0 {
				b.Ramp = 1 + r.Intn(4)
			}
			bs = append(bs, b)
		}
		m := content.Map{Boxes: bs}
		wt, ws := NewWorld(&m), NewWorld(&m)
		ws.BoxTree = nil
		for run := 0; run < 4; run++ {
			p := Vec3{(r.Float64() - 0.5) * 8, 1 + r.Float64()*5, (r.Float64() - 0.5) * 8}
			a, b := NewBody(p), NewBody(p)
			for k := 0; k < 120; k++ {
				in := Input{F: math.Cos(float64(k)*0.1 + float64(run)), R: math.Sin(float64(k)*0.13 + float64(world)), Jump: k%13 == 0, Crouch: k%17 > 12, Speed: 1}
				ea, eb := wt.Step(a, in, 0.01), ws.Step(b, in, 0.01)
				steps++
				if !reflect.DeepEqual(a, b) || ea != eb {
					t.Fatalf("world %d run %d step %d: tree %+v, scan %+v", world, run, k, *a, *b)
				}
			}
		}
	}
	t.Logf("%d steps identical", steps)
}

// The read-only queries over the box tree answer as the scan over every box:
// onWedge (a body's feet on a slope), roomFor (a box free of solids) and
// carGround (the highest top under a point), on random points in packed
// worlds of boxes and wedges, many exactly on a top or a slope.
func TestQueriesTreeIsScan(t *testing.T) {
	r := rand.New(rand.NewSource(13))
	hits := [3]int{}
	for world := 0; world < 200; world++ {
		var bs []content.Box
		for range 60 {
			c := Vec3{(r.Float64() - 0.5) * 10, r.Float64() * 4, (r.Float64() - 0.5) * 10}
			e := Vec3{0.1 + r.Float64()*1.5, 0.05 + r.Float64()*1.2, 0.1 + r.Float64()*1.5}
			b := content.Box{Min: Vec3{c[0] - e[0], c[1] - e[1], c[2] - e[2]}, Max: Vec3{c[0] + e[0], c[1] + e[1], c[2] + e[2]}, Kind: content.Concrete}
			if r.Intn(2) == 0 {
				b.Ramp = 1 + r.Intn(4)
			}
			bs = append(bs, b)
		}
		m := content.Map{Boxes: bs}
		wt, ws := NewWorld(&m), NewWorld(&m)
		ws.BoxTree = nil
		for q := 0; q < 200; q++ {
			x, z := (r.Float64()-0.5)*12, (r.Float64()-0.5)*12
			b := &bs[r.Intn(len(bs))]
			y := r.Float64() * 5
			switch r.Intn(3) {
			case 0: // on a top or a slope
				y = TopAt(b, x, z)
			case 1:
				x, z = b.Min[0]+r.Float64()*(b.Max[0]-b.Min[0]), b.Min[2]+r.Float64()*(b.Max[2]-b.Min[2])
				y = wedgeTop(b, x, z, R)
			}
			p := Vec3{x, y, z}
			if a, s := wt.onWedge(p), ws.onWedge(p); a != s {
				t.Fatalf("world %d onWedge(%v): tree %v, scan %v", world, p, a, s)
			} else if a {
				hits[0]++
			}
			h := content.Box{Min: Vec3{x - R, y, z - R}, Max: Vec3{x + R, y + r.Float64()*2, z + R}}
			if a, s := wt.roomFor(&h), ws.roomFor(&h); a != s {
				t.Fatalf("world %d roomFor(%v): tree %v, scan %v", world, h, a, s)
			} else if !a {
				hits[1]++
			}
			hover := r.Intn(2) == 0
			if a, s := wt.carGround(x, z, y, hover), ws.carGround(x, z, y, hover); math.Float64bits(a) != math.Float64bits(s) {
				t.Fatalf("world %d carGround(%v, %v, %v): tree %v, scan %v", world, x, z, y, a, s)
			} else if !math.IsInf(a, -1) {
				hits[2]++
			}
		}
	}
	t.Logf("40000 queries each identical; on a slope %d, no room %d, ground found %d", hits[0], hits[1], hits[2])
}

// Cars and boats over the box tree drive as over every box (carWalls,
// boatDisc: each push asks the tree again where the disc went), in packed
// worlds of boxes and wedges, every car type, throttle and steering
// changing; a world without the tree beside each.
func TestVehiclesTreeIsScan(t *testing.T) {
	specs := carSpecs(t)
	var ids []string
	for id := range specs {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	r := rand.New(rand.NewSource(17))
	pushes := 0
	for world := 0; world < 120; world++ {
		var bs []content.Box
		bs = append(bs, content.Box{Min: Vec3{-40, -1, -40}, Max: Vec3{40, 0, 40}, Kind: content.Concrete})
		for range 80 {
			c := Vec3{(r.Float64() - 0.5) * 30, r.Float64() * 2, (r.Float64() - 0.5) * 30}
			e := Vec3{0.2 + r.Float64()*2, 0.1 + r.Float64()*1.5, 0.2 + r.Float64()*2}
			b := content.Box{Min: Vec3{c[0] - e[0], c[1] - e[1], c[2] - e[2]}, Max: Vec3{c[0] + e[0], c[1] + e[1], c[2] + e[2]}, Kind: content.Concrete}
			if r.Intn(3) == 0 {
				b.Ramp = 1 + r.Intn(4)
			}
			bs = append(bs, b)
		}
		m := content.Map{Boxes: bs, Water: []content.Box{{Min: Vec3{-40, -3, -40}, Max: Vec3{40, 0.4, 40}, Kind: content.Water}}}
		wt, ws := NewWorld(&m), NewWorld(&m)
		ws.BoxTree = nil
		sp := specs[ids[world%len(ids)]]
		p := Vec3{(r.Float64() - 0.5) * 20, 0.5, (r.Float64() - 0.5) * 20}
		yaw := r.Float64() * 6.28
		a, b := NewCar(sp, p, yaw), NewCar(sp, p, yaw)
		ba, bb := &Boat{Pos: p, Yaw: yaw}, &Boat{Pos: p, Yaw: yaw}
		for k := 0; k < 400; k++ {
			in := CarInput{Throttle: math.Cos(float64(k) * 0.01), Steer: math.Sin(float64(k)*0.03 + float64(world)), Handbrake: k%90 > 80, Boost: k%70 > 60}
			v0 := a.Vel
			wt.StepCar(sp, a, in, 0.01)
			ws.StepCar(sp, b, in, 0.01)
			if !reflect.DeepEqual(a, b) {
				t.Fatalf("world %d car %s step %d: tree %+v, scan %+v", world, sp.ID, k, *a, *b)
			}
			if a.Vel[0] != v0[0] && math.Abs(a.Vel[0]-v0[0]) > 1 {
				pushes++
			}
			bi := BoatInput{F: math.Cos(float64(k) * 0.02), R: math.Sin(float64(k) * 0.05)}
			wt.StepBoat(ba, bi, 0.01)
			ws.StepBoat(bb, bi, 0.01)
			if !reflect.DeepEqual(ba, bb) {
				t.Fatalf("world %d boat step %d: tree %+v, scan %+v", world, k, *ba, *bb)
			}
		}
	}
	t.Logf("48000 car and boat steps identical (%d hard stops)", pushes)
}

// A body whose gravity is another way steps in its frame's world (its boxes
// rotated: gravity.go frame), which has its own tree: the same as the scan,
// every gravity, gravity boots on (walking over an edge wraps it), in
// packed worlds of boxes and wedges.
func TestFrameTreeIsScan(t *testing.T) {
	r := rand.New(rand.NewSource(19))
	steps, turned := 0, 0
	for world := 0; world < 150; world++ {
		var bs []content.Box
		for range 40 {
			c := Vec3{(r.Float64() - 0.5) * 8, (r.Float64() - 0.5) * 8, (r.Float64() - 0.5) * 8}
			e := Vec3{0.2 + r.Float64()*2, 0.2 + r.Float64()*2, 0.2 + r.Float64()*2}
			b := content.Box{Min: Vec3{c[0] - e[0], c[1] - e[1], c[2] - e[2]}, Max: Vec3{c[0] + e[0], c[1] + e[1], c[2] + e[2]}, Kind: content.Concrete}
			if r.Intn(4) == 0 {
				b.Ramp = 1 + r.Intn(4)
			}
			bs = append(bs, b)
		}
		m := content.Map{Boxes: bs}
		wt, ws := NewWorld(&m), NewWorld(&m)
		ws.BoxTree = nil
		g := 1 + world%5
		p := Vec3{(r.Float64() - 0.5) * 8, (r.Float64() - 0.5) * 8, (r.Float64() - 0.5) * 8}
		a, b := NewBody(p), NewBody(p)
		a.Grav, b.Grav, a.Boots, b.Boots = g, g, true, true
		for k := 0; k < 200; k++ {
			in := Input{F: math.Cos(float64(k)*0.05 + float64(world)), R: math.Sin(float64(k) * 0.09), Jump: k%23 == 0, Crouch: k%31 > 26, Speed: 1}
			ea, eb := wt.Step(a, in, 0.01), ws.Step(b, in, 0.01)
			steps++
			if !reflect.DeepEqual(a, b) || ea != eb {
				t.Fatalf("world %d gravity %d step %d: tree %+v, scan %+v", world, g, k, *a, *b)
			}
			if a.Grav != g {
				turned++
			}
		}
	}
	t.Logf("%d steps identical (%d after a wrap to another gravity)", steps, turned)
}

// The movers' sweeps kept by NewWorld (sweepMovers) are MoverSweep of every
// mover of every map, bit for bit, and a gravity frame's world shares them.
func TestKeptSweepsAreMoverSweep(t *testing.T) {
	files, _ := filepath.Glob("../content/maps/testdata/*.json")
	maps, movers := 0, 0
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var m content.Map
		if json.Unmarshal(raw, &m) != nil || len(m.Boxes) == 0 {
			continue // not a map (a lap's samples)
		}
		maps++
		w := NewWorld(&m)
		if len(w.sweepLo) != len(m.Movers) {
			t.Fatalf("%s: %d sweeps kept for %d movers", f, len(w.sweepLo), len(m.Movers))
		}
		for i := range m.Movers {
			lo, hi := MoverSweep(&m.Movers[i])
			klo, khi := w.sweep(i)
			for a := range 3 {
				if math.Float64bits(lo[a]) != math.Float64bits(klo[a]) || math.Float64bits(hi[a]) != math.Float64bits(khi[a]) {
					t.Fatalf("%s mover %d: kept %v..%v, MoverSweep %v..%v", f, i, klo, khi, lo, hi)
				}
			}
			movers++
		}
		if f := w.frame(GravNX); len(m.Movers) > 0 && (len(f.sweepLo) != len(m.Movers) || f.sweepLo[0] != w.sweepLo[0]) {
			t.Fatalf("frame world doesn't share the sweeps")
		}
	}
	if movers == 0 {
		t.Fatal("no movers in the maps")
	}
	t.Logf("%d maps, %d movers: kept sweeps == MoverSweep", maps, movers)
}
