package sim

import (
	"encoding/json"
	"github.com/gigurra/counterslop/internal/nodetest"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/road"
)

// stuntWorld is lab_stunt's world.
func stuntWorld(t *testing.T) (*World, content.Map) {
	t.Helper()
	m := maps.LabStunt()
	return NewWorld(&m), m
}

// laneFrames is the centre line of lab_stunt's roads named names, in order.
func laneFrames(m content.Map, names ...string) []road.Frame {
	var out []road.Frame
	for _, n := range names {
		for i := range m.Roads {
			if m.Roads[i].Name == n {
				out = append(out, road.Frames(&m.Roads[i])...)
			}
		}
	}
	return out
}

// stuntDriver keeps a car on a centre line (a Stanley controller in the
// road's frame) and holds its speed at cap (m/s; 0: flat out) until liftS m
// down the road (0: never), where it lifts off and coasts.
type stuntDriver struct {
	fr    []road.Frame
	i     int
	cap   float64
	liftS float64
	sp    *CarSpec
}

func (d *stuntDriver) input(c *Car) CarInput {
	// Its place: the nearest section within a window ahead of the last.
	best, bi := math.Inf(1), d.i
	for j := d.i; j < len(d.fr) && j < d.i+40; j++ {
		p := d.fr[j].P
		dd := math.Hypot(math.Hypot(p[0]-c.Pos[0], p[1]-c.Pos[1]), p[2]-c.Pos[2])
		if dd < best {
			best, bi = dd, j
		}
	}
	d.i = bi
	if c.Q == [4]float64{} {
		c.Q = QuatYPR(c.Yaw, c.Pitch, c.Roll)
	}
	// Stanley: the heading's error against the road here, plus the way back
	// to the centre line, both in the road's own frame.
	f := d.fr[d.i]
	_, _, fw := CarAxes(c)
	head := math.Atan2(vDot(fw, f.R), vDot(fw, f.F))
	lat := vDot(Vec3{c.Pos[0] - f.P[0], c.Pos[1] - f.P[1], c.Pos[2] - f.P[2]}, f.R)
	ang := -(head + math.Atan(0.8*lat/math.Max(5, vLen(c.Vel))))
	// Feed-forward: the road's own turn (left: > 0) over the car's turn rate.
	nx := d.fr[min(len(d.fr)-1, d.i+1)]
	ds := math.Max(0.1, nx.S-f.S)
	turn := -vDot(nx.F, f.R) / ds * vLen(c.Vel)
	rate := d.sp.TurnRate * (1 - 0.4*math.Min(1, vLen(c.Vel)/d.sp.TopSpeed))
	in := CarInput{Throttle: 1, Steer: math.Max(-1, math.Min(1, ang*2-turn/rate))}
	if (d.cap > 0 && vLen(c.Vel) > d.cap) || (d.liftS > 0 && f.S >= d.liftS) {
		in.Throttle = 0
	}
	if c.Contact == 0 && !c.OnGround { // in the air: hands off (the throttle pitches a stunt car: air control)
		in.Throttle = 0
	}
	return in
}

// stuntRun drives car type typ down the lane (names: its roads) from its
// start for secs seconds, to 8 m before its end, or until it has sat still
// for 2 s (fallen off: not out on the run-out) (stuntDriver: cap, liftS),
// calling each after every step; it returns the car.
func stuntRun(t *testing.T, w *World, m content.Map, typ string, cap, liftS, secs float64, each func(c *Car), names ...string) *Car {
	t.Helper()
	sp := carSpecs(t)[typ]
	fr := laneFrames(m, names...)
	c := NewCar(sp, vAdd(fr[0].P, fr[0].F, 2), math.Atan2(-fr[0].F[0], -fr[0].F[2]))
	d := &stuntDriver{fr: fr, cap: cap, liftS: liftS, sp: sp}
	still := 0 // steps it has sat still: off the lane (fallen, on its roof), it is done
	for k := range int(secs * 100) {
		w.StepCar(sp, c, d.input(c), 0.01)
		if each != nil {
			each(c)
		}
		if still = still + 1; vLen(c.Vel) > 0.3 || k < 300 {
			still = 0
		}
		if still > 200 {
			break
		}
		if d.i >= len(fr)-8 { // near the lane's end: done
			break
		}
	}
	return c
}

func TestStuntFlatDrive(t *testing.T) {
	w, m := stuntWorld(t)
	for _, typ := range carTypes {
		lifted := 0 // steps with a wheel off: the soft buggy squats under full power, lifting its front wheels for a moment
		c := stuntRun(t, w, m, typ, 0, 0, 5, func(c *Car) {
			if c.Contact != 15 {
				lifted++
			}
			if _, up, _ := CarAxes(c); c.Contact&12 != 12 || lifted > 5 || up[1] < 0.99 || math.Abs(c.Pos[1]-maps.StuntDeck) > 0.15 { // on its springs: sag and squat
				t.Fatalf("%s left the deck (%d steps a wheel off): %+v", typ, lifted, c)
			}
		}, "roll")
		sp := carSpecs(t)[typ]
		if math.Abs(CarForward(c)-sp.TopSpeed) > 0.5 || c.Contact != 15 || math.Abs(c.Pos[0]-maps.StuntRollX) > 0.05 {
			t.Fatalf("%s after 5 s: speed %v, contact %d, x %v", typ, CarForward(c), c.Contact, c.Pos[0])
		}
	}
}

// stuntOut: the car came out on the lane's run-out, upright on the deck (on
// its springs: within 15 cm).
func stuntOut(c *Car, end road.Frame) bool {
	_, up, _ := CarAxes(c)
	d := math.Hypot(c.Pos[0]-end.P[0], c.Pos[2]-end.P[2])
	return c.OnGround && up[1] >= 0.99 && math.Abs(c.Pos[1]-end.P[1]) <= 0.15 && d <= 60
}

// stuntEnd fails the test unless the car came out on the run-out (stuntOut).
func stuntEnd(t *testing.T, what string, c *Car, end road.Frame) {
	t.Helper()
	if !stuntOut(c, end) {
		_, up, _ := CarAxes(c)
		t.Fatalf("%s: not out on the run-out: pos %v (end %v), up %v, ground %v", what, c.Pos, end.P, up, c.OnGround)
	}
}

func TestStuntLoop(t *testing.T) {
	w, m := stuntWorld(t)
	fr := laneFrames(m, "loop")
	for _, typ := range carTypes {
		top, inv := 0.0, false
		c := stuntRun(t, w, m, typ, 0, 0, 13, func(c *Car) {
			top = math.Max(top, c.Pos[1])
			if _, up, _ := CarAxes(c); up[1] < -0.9 && c.OnGround {
				inv = true
			}
		}, "loop")
		if top < 14 || !inv {
			t.Fatalf("%s: loop top %v, upside down on the road %v", typ, top, inv)
		}
		stuntEnd(t, typ+" loop", c, fr[len(fr)-1])
	}
	// Held at 10 or 12 m/s (the top needs 12: v²/r >= g at its 7.2 m top
	// radius, and the climb's 15 m cost more than the engine puts back), or
	// lifting off at the entry from top speed: it drops off the ceiling.
	for _, k := range []struct{ cap, lift float64 }{{10, 0}, {12, 0}, {0, 160}} {
		fell, top := false, 0.0
		stuntRun(t, w, m, "buggy", k.cap, k.lift, 25, func(c *Car) {
			top = math.Max(top, c.Pos[1])
			if !c.OnGround && c.Pos[1] > 4 {
				fell = true
			}
		}, "loop")
		if !fell || top > 14.5 {
			t.Fatalf("slow loop %+v: fell %v, top %v", k, fell, top)
		}
	}
	// Held at 15: it makes it (13 does, just; in between it is chaos).
	c := stuntRun(t, w, m, "buggy", 15, 0, 30, nil, "loop")
	stuntEnd(t, "loop at 15 m/s", c, fr[len(fr)-1])
}

func TestStuntLanes(t *testing.T) {
	t.Parallel() // pure: its own data (tk_8338c680: the CI gate's go job)
	w, m := stuntWorld(t)
	for _, lane := range []struct {
		name  string
		roads []string
		check func(c *Car) bool  // something only the stunt does, seen on the way
		lift  map[string]float64 // the speed a type's driver holds there (flat out otherwise)
	}{
		{"wall", []string{"wall"}, func(c *Car) bool { _, up, _ := CarAxes(c); return c.OnGround && math.Abs(up[1]) < 0.3 }, nil},
		{"roll", []string{"roll"}, func(c *Car) bool { _, up, _ := CarAxes(c); return c.OnGround && up[1] < -0.9 }, nil},
		// The hovercraft lifts to 26 for the spiral (28 m radius, 20° bank): its
		// thrusters hold about 1.25 times its load sideways, short of its 28.5.
		{"spiral", []string{"spiral"}, func(c *Car) bool { return c.OnGround && c.Pos[1] > maps.StuntDeck+9.5 }, map[string]float64{"hovercraft": 26}},
		{"banked", []string{"banked"}, func(c *Car) bool { rt, _, _ := CarAxes(c); return c.OnGround && rt[1] > 0.25 }, nil},
		{"jump", []string{"jump", "landing"}, func(c *Car) bool { return !c.OnGround && c.Pos[1] > 7 }, nil},
	} {
		fr := laneFrames(m, lane.roads...)
		for _, typ := range carTypes {
			seen := false
			c := stuntRun(t, w, m, typ, lane.lift[typ], 0, 20, func(c *Car) {
				if lane.check(c) {
					seen = true
				}
			}, lane.roads...)
			if !seen {
				t.Errorf("%s %s: never did the stunt", lane.name, typ)
			}
			stuntEnd(t, lane.name+" "+typ, c, fr[len(fr)-1])
		}
	}
}

// The corkscrew without its pad (prefabs.RoadCorkscrew: an 8 m tube at 1.1
// rad to its axis, no turn into it): round the tube at v·sin al, upside down it
// needs v ≥ √(g·r)/sin al, 14.2 m/s. Held at 10 the car drops off its top; held
// at 18 it goes round. (The lab's pad puts every car on it at 30.)
func TestStuntCorkscrewSpeed(t *testing.T) {
	m := maps.LabStunt()
	for i := range m.Roads {
		for j := range m.Roads[i].Pieces {
			m.Roads[i].Pieces[j].Boost = 0
		}
	}
	w := NewWorld(&m)
	fr := laneFrames(m, "roll")
	for _, k := range []struct {
		v  float64
		ok bool
	}{{10, false}, {18, true}} {
		inv := false
		c := stuntRun(t, w, m, "buggy", k.v, 0, 40, func(c *Car) {
			if _, up, _ := CarAxes(c); c.OnGround && up[1] < -0.9 {
				inv = true
			}
		}, "roll")
		if out := stuntOut(c, fr[len(fr)-1]); out != k.ok || inv != k.ok {
			t.Fatalf("corkscrew held at %v m/s: out %v, upside down on it %v; want %v", k.v, out, inv, k.ok)
		}
	}
}

func TestStuntFailsSlow(t *testing.T) {
	w, m := stuntWorld(t)
	// The jump at 14 m/s: short of the landing, down onto the floor.
	floor := false
	stuntRun(t, w, m, "buggy", 14, 0, 30, func(c *Car) {
		if c.OnGround && c.Pos[1] < 0.01 {
			floor = true
		}
	}, "jump", "landing")
	if !floor {
		t.Fatal("a slow jump made the landing")
	}
	// The wall ride held at 12 m/s (the buggy needs 16: v² ≥ g·r·(tanθ − μ)/(1 + μ·tanθ),
	// 15.9 at its 20 m radius, 80°, μ 1.1): it slides down the wall and off it,
	// onto the floor (whichever way up it lands).
	// The hovercraft too, held at 10 (it needs 14: its side thrusters push off
	// its cushion, holding as much as the cushion's load, little on a wall at a
	// crawl; they once held it up there at any speed).
	fr := laneFrames(m, "wall")
	for _, k := range []struct {
		typ string
		v   float64
	}{{"buggy", 12}, {"hovercraft", 10}} {
		if c := stuntRun(t, w, m, k.typ, k.v, 0, 40, nil, "wall"); stuntOut(c, fr[len(fr)-1]) || c.Pos[1] > 3 {
			t.Fatalf("a slow wall ride held (%s at %v m/s): %v", k.typ, k.v, c.Pos)
		}
	}
}

func TestStuntAirControl(t *testing.T) {
	w, _ := stuntWorld(t)
	sp := carSpecs(t)["buggy"]
	fly := func(in CarInput) *Car {
		c := NewCar(sp, Vec3{-200, 60, 100}, 0)
		c.OnGround = false
		c.Vel = Vec3{0, 0, -20}
		for range 50 {
			w.StepCar(sp, c, in, 0.01)
		}
		return c
	}
	_, _, fw := CarAxes(fly(CarInput{Throttle: 0}))
	_, _, fw1 := CarAxes(fly(CarInput{Throttle: 1}))
	_, _, fw2 := CarAxes(fly(CarInput{Throttle: 1, Handbrake: true}))
	rt3, _, _ := CarAxes(fly(CarInput{Steer: 1, Handbrake: true}))
	_, _, fwb := CarAxes(fly(CarInput{Throttle: -1}))
	rt4, _, fw4 := CarAxes(fly(CarInput{Steer: 1}))
	// Torques, not set rates (docs/stunt-racing.md): free, nothing turns it (no
	// nose-follow); the throttle's wheel spin pitches the nose up, the brake
	// down; steering with the handbrake rolls it, steering alone yaws it, weakly.
	if math.Abs(fw[0])+math.Abs(fw[1])+math.Abs(fw[2]+1) > 1e-9 || fw1[1] < 0.3 || fw2 != fw1 || fwb[1] > -0.3 || rt3[1] > -0.2 ||
		fw4[0] < 0.05 || math.Abs(rt4[1]) > 0.05 {
		t.Fatalf("air control: free %v, throttle %v, handbrake+throttle %v, brake %v, handbrake+steer right %v, steer %v / %v", fw, fw1, fw2, fwb, rt3, fw4, rt4)
	}
	// Capped: held for 2 s it turns no faster than carAirRate.
	c := NewCar(sp, Vec3{-200, 200, 100}, 0)
	c.OnGround = false
	for range 200 {
		w.StepCar(sp, c, CarInput{Throttle: 1, Steer: 1, Handbrake: true}, 0.01)
	}
	b := carRigidOf(sp, c)
	lim := carAirRate * math.Sqrt(math.Max(b.ix, math.Max(b.iy, b.iz))/math.Min(b.ix, math.Min(b.iy, b.iz)))
	if r := vLen(c.W); r > lim*1.01 {
		t.Fatalf("air spin %v over the cap %v", r, lim)
	}
}

func TestStuntRoofLanding(t *testing.T) {
	w, _ := stuntWorld(t)
	sp := carSpecs(t)["buggy"]
	c := NewCar(sp, Vec3{-200, 4, 100}, 0)
	c.Q = QuatYPR(0, 0, math.Pi) // upside down
	c.OnGround = false
	wrecked, high := false, 0.0
	for k := range 300 {
		w.StepCar(sp, c, CarInput{}, 0.01)
		if c.Flip >= CarFlipWreck {
			wrecked = true
		}
		if k > 100 {
			high = math.Max(high, c.Pos[1])
		}
	}
	// It lies flat on its roof (its body box: the wheels' contact ride + height
	// over the floor), still: it neither rolls off a round body nor gains energy
	// in the contacts (it was launched 5 m up off three wide spheres).
	_, up, _ := CarAxes(c)
	if !wrecked || c.OnGround || up[1] > -0.99 || math.Abs(c.Pos[1]-(sp.Ride+sp.Size[1])) > 0.05 || high > sp.Ride+sp.Size[1]+0.05 || vLen(c.W) > 0.1 {
		t.Fatalf("on its roof: flip %v, ground %v, pos %v, up %v, highest %v, spin %v", c.Flip, c.OnGround, c.Pos, up, high, vLen(c.W))
	}
	// Dropped on its wheels it lands clean, Flip stays 0.
	c = NewCar(sp, Vec3{-200, 4, 100}, 0)
	c.OnGround = false
	for range 300 {
		w.StepCar(sp, c, CarInput{}, 0.01)
		if c.Flip > 0 {
			t.Fatal("upright landing counted as a flip")
		}
	}
	if !c.OnGround || math.Abs(c.Pos[1]) > 1e-3 || vLen(c.Vel) > 0.01 {
		t.Fatalf("upright drop: %+v", c)
	}
}

// stuntState is every field of a stunt car the parity compares.
func stuntState(c *Car) []float64 {
	g := 0.0
	if c.OnGround {
		g = 1
	}
	out := []float64{c.Pos[0], c.Pos[1], c.Pos[2], c.Vel[0], c.Vel[1], c.Vel[2], c.Q[0], c.Q[1], c.Q[2], c.Q[3], c.W[0], c.W[1], c.W[2], c.Yaw, c.Pitch, c.Roll, c.YawVel, c.Steer, float64(c.Contact)}
	out = append(out, c.Comp[:]...)
	return append(out, g, c.Hold, c.Flip)
}

func TestCarStuntParityWithJS(t *testing.T) {
	node := nodetest.Node(t)
	w, m := stuntWorld(t)
	specs := carSpecs(t)
	type step struct {
		T, S float64
		H, B bool
	}
	type srun struct {
		Type   string     `json:"type"`
		Pos    Vec3       `json:"pos"`
		Yaw    float64    `json:"yaw"`
		Q      [4]float64 `json:"q"`
		Ground bool       `json:"ground"`
		Vel    Vec3       `json:"vel"`
		Steps  []step     `json:"steps"`
		want   [][]float64
	}
	var runs []srun
	lanes := [][]string{{"loop"}, {"wall"}, {"roll"}, {"jump", "landing"}, {"spiral"}, {"banked"}}
	for li, lane := range lanes {
		typ := carTypes[li%4]
		sp := specs[typ]
		fr := laneFrames(m, lane...)
		c := NewCar(sp, vAdd(fr[0].P, fr[0].F, 2), math.Atan2(-fr[0].F[0], -fr[0].F[2]))
		rn := srun{Type: typ, Pos: c.Pos, Yaw: c.Yaw, Ground: true}
		d := &stuntDriver{fr: fr, sp: sp}
		for k := range 1500 {
			in := d.input(c)
			if k%97 < 9 { // now and then the handbrake (in the air: air control) and boost
				in.Handbrake = true
			}
			in.Boost = k%200 < 30
			rn.Steps = append(rn.Steps, step{T: in.Throttle, S: in.Steer, H: in.Handbrake, B: in.Boost})
			w.StepCar(sp, c, in, 0.01)
			rn.want = append(rn.want, stuntState(c))
		}
		runs = append(runs, rn)
	}
	// A drop on its roof.
	sp := specs["tank"]
	c := NewCar(sp, Vec3{-200, 4, 100}, 0.3)
	c.Q = QuatYPR(0.3, 0.2, 2.8)
	c.OnGround = false
	c.Vel = Vec3{3, 0, -5}
	rn := srun{Type: "tank", Pos: c.Pos, Yaw: 0.3, Q: c.Q, Vel: c.Vel}
	for range 300 {
		rn.Steps = append(rn.Steps, step{T: 1})
		w.StepCar(sp, c, CarInput{Throttle: 1}, 0.01)
		rn.want = append(rn.want, stuntState(c))
	}
	runs = append(runs, rn)
	cj, _ := json.Marshal(map[string]any{"map": m, "runs": runs, "specs": specs})
	f := filepath.Join(t.TempDir(), "runs.json")
	_ = os.WriteFile(f, cj, 0o644)
	cmd := exec.Command(node, "testdata/stuntparity.mjs", f)
	cmd.Stderr = os.Stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatal(err)
	}
	var js [][][]float64
	if err := json.Unmarshal(out, &js); err != nil {
		t.Fatal(err)
	}
	for ri, rn := range runs {
		for k, g := range rn.want {
			if !slices.Equal(g, js[ri][k]) {
				t.Fatalf("run %d (%s) step %d:\ngo %v\njs %v", ri, rn.Type, k, g, js[ri][k])
			}
		}
	}
}

// The rigid model in the water (tk_8ad880cc: one car model, the classic
// car's water rules): a wheeled car or the tank driven off a quay into a
// basin is wet, slows, and sinks no faster than carWaterSink; the hover
// floats over the same water, dry, at the quay's height, and drives on.
func TestRigidCarInWater(t *testing.T) {
	m := content.Map{
		Boxes: []content.Box{
			{Min: Vec3{-40, -1, -20}, Max: Vec3{0, 0, 20}, Kind: content.Concrete},  // the quay
			{Min: Vec3{0, -6, -20}, Max: Vec3{60, -5, 20}, Kind: content.Concrete},  // the basin's floor
			{Min: Vec3{60, -6, -20}, Max: Vec3{400, 0, 20}, Kind: content.Concrete}, // the far quay
		},
		Water: []content.Box{{Min: Vec3{0, -5, -20}, Max: Vec3{60, -0.2, 20}, Kind: content.Water}},
	}
	w := NewWorld(&m)
	specs := carSpecs(t)
	for _, typ := range []string{"buggy", "tank", "hovercraft"} {
		sp := specs[typ]
		c := NewCar(sp, Vec3{-20, 0, 0}, east)
		in := CarInput{Throttle: 1}
		wet, sunk, lowOver := false, false, 1.0 // lowOver: the lowest it was over the water
		for k := 0; k < 600; k++ {
			v0 := c.Vel[1]
			w.stepCarStunt(sp, c, in, 0.01)
			if c.Wet {
				wet = true
				if c.Vel[1] < -carWaterSink-1e-9 {
					t.Fatalf("%s sinks at %.2f m/s (from %.2f)", typ, c.Vel[1], v0)
				}
			}
			if c.Pos[1] < -1.5 {
				sunk = true
			}
			if c.Pos[0] > 5 && c.Pos[0] < 55 {
				lowOver = math.Min(lowOver, c.Pos[1])
			}
		}
		t.Logf("%s after 6 s: x %.1f, y %.2f, wet %v; lowest over the water %.2f", typ, c.Pos[0], c.Pos[1], c.Wet, lowOver)
		if sp.Drive == DriveHover {
			if wet || sunk || lowOver < -0.6 || c.Pos[0] < 60 {
				t.Fatalf("the hover went into the water (wet %v, sunk %v, lowest %.2f, x %.1f): it should float over it", wet, sunk, lowOver, c.Pos[0])
			}
			continue
		}
		if !wet || !sunk {
			t.Fatalf("%s: wet %v, sunk %v: it should go into the water", typ, wet, sunk)
		}
		if c.Pos[0] > 40 {
			t.Fatalf("%s crossed the water to x %.1f: the water should hold it back", typ, c.Pos[0])
		}
	}
}

// A straight drive off a ledge keeps the heading exactly (tk_d67a5c31):
// the body's mirrored points (left and right) are resolved from the same
// state, as the axles' wheels are. One after the other, the floor's two back
// corners scraping the ledge's edge as the nose tipped over it pushed
// unequally (the first lifted the car, the second had less to do) and the car
// flew off yawing (car-racecar-jump on lab_kart: ~0.08 rad by its landing).
// Every car type, square to the edge of a ledge symmetric about it, creeping
// over it (its floor scrapes the edge as it tips): no yaw, no roll, no
// sideways drift, to the bit, through the drop and the landing.
func TestCarOffALedgeKeepsHeading(t *testing.T) {
	m := content.Map{Name: "ledge", Boxes: []content.Box{
		{Min: [3]float64{-60, -2, -80}, Max: [3]float64{60, -1.2, 80}}, // the floor below
		{Min: [3]float64{-60, -1.2, 0}, Max: [3]float64{60, 0, 80}},    // the ledge, its edge at z 0
	}}
	w := NewWorld(&m)
	for _, typ := range carTypes {
		sp := carSpecs(t)[typ]
		for _, z0 := range []float64{2.5, 4} { // creeping over the edge (a third throttle): it tips onto its floor
			c := NewCar(sp, Vec3{0, 0, z0}, 0)
			c.Q = QuatYPR(0, 0, 0)
			if _, _, fw := CarAxes(c); fw != (Vec3{0, 0, -1}) {
				t.Fatalf("heading 0 faces %v, not -z", fw)
			}
			yaw0 := c.Yaw
			for range 400 {
				w.StepCar(sp, c, CarInput{Throttle: 0.3}, 0.01)
				if c.Yaw != yaw0 || c.Roll != 0 || c.W[1] != 0 || c.W[2] != 0 || c.Pos[0] != 0 || c.Vel[0] != 0 {
					t.Fatalf("%s from %v m: turned going straight over a ledge at z %.2f: yaw %v roll %v spin %v pos %v vel %v", typ, z0, c.Pos[2], c.Yaw-yaw0, c.Roll, c.W, c.Pos, c.Vel)
				}
			}
			if c.Pos[2] > z0-1.5 { // to the edge and over it (down, or a low one high-centred on it)
				t.Fatalf("%s from %v m: never reached the edge: %v", typ, z0, c.Pos)
			}
		}
	}
}

// Off lab_stunt's kicker every car type lands nose down about as the landing
// ramp slopes (-0.3 rad), within 0.25 rad, not on its nose. The hovercraft
// dived (-0.78 rad, a bounce off its nose): its rear cushion, last on the
// ramp, pushed its tail up as the nose went over the lip. A hovercraft's
// cushion is one plenum: where the skirt is off the ground it leaks, so its
// lift is the share of the cushion over ground (tk_e452fc90).
func TestCarsLandOffTheKicker(t *testing.T) {
	specs := carSpecs(t)
	m := maps.LabStunt()
	w := NewWorld(&m)
	fr := laneFrames(m, "jump", "landing")
	for _, typ := range carTypes {
		sp := specs[typ]
		i0 := 0
		for i0 < len(fr)-1 && fr[i0].S < 60 {
			i0++
		}
		f := fr[i0]
		c := NewCar(sp, f.P, math.Atan2(-f.F[0], -f.F[2]))
		c.Vel = vScale(f.F, sp.TopSpeed)
		for range 50 {
			w.StepCar(sp, c, CarInput{Throttle: 1}, 0.01)
		}
		d := &stuntDriver{fr: fr, i: i0, sp: sp}
		air, landed := 0, math.NaN()
		for range 1500 {
			w.StepCar(sp, c, d.input(c), 0.01)
			if c.Contact == 0 && !c.OnGround {
				air++
				continue
			}
			if air > 30 { // down after the jump: its pitch as it touched
				_, _, fw := CarAxes(c)
				landed = math.Asin(math.Max(-1, math.Min(1, fw[1])))
				break
			}
			air = 0
		}
		if math.IsNaN(landed) || math.Abs(landed+0.3) > 0.25 {
			t.Errorf("%s landed pitched %.3f rad, want the ramp's -0.3 ±0.25", typ, landed)
		}
	}
}
