package sim

import (
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
)

// stuntWorld is lab_stunt's world.
func glueWorld(t *testing.T) (*World, content.Map) {
	t.Helper()
	m := maps.LabStunt()
	m.CarModel = "" // the glued model (carglue.go)
	return NewWorld(&m), m
}

// laneFrames is the centre line of lab_stunt's roads named names, in order.
// stuntDriver keeps a car on a centre line (a Stanley controller in the
// road's frame) and holds its speed at cap (m/s; 0: flat out) until liftS m
// down the road (0: never), where it lifts off and coasts.
// stuntRun drives car type typ down the lane (names: its roads) from its
// start for secs seconds or to 20 m before its end (stuntDriver: cap, liftS), calling each after every
// step; it returns the car.
func TestGlueFlatDrive(t *testing.T) {
	w, m := glueWorld(t)
	for _, typ := range carTypes {
		c := stuntRun(t, w, m, typ, 0, 0, 5, func(c *Car) {
			if !c.OnGround || math.Abs(c.Pos[1]-maps.StuntDeck) > 1e-6 {
				t.Fatalf("%s left the deck: %+v", typ, c)
			}
		}, "roll")
		sp := carSpecs(t)[typ]
		if math.Abs(CarForward(c)-sp.TopSpeed) > 0.5 || c.Contact != 15 || math.Abs(c.Pos[0]-maps.StuntRollX) > 0.05 {
			t.Fatalf("%s after 5 s: speed %v, contact %d, x %v", typ, CarForward(c), c.Contact, c.Pos[0])
		}
	}
}

// stuntEnd: the car came out on the lane's run-out, upright on the deck.
func TestGlueLoop(t *testing.T) {
	w, m := glueWorld(t)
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
	// Held at 10 m/s (the top needs about 11: v²(1/r + Downforce) >= g at its
	// 7.2 m top radius), or lifting off at the entry from top speed: it drops
	// off the ceiling.
	for _, k := range []struct{ cap, lift float64 }{{10, 0}, {0, 160}} {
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
	// Held at 12: it makes it.
	c := stuntRun(t, w, m, "buggy", 12, 0, 30, nil, "loop")
	stuntEnd(t, "loop at 12 m/s", c, fr[len(fr)-1])
}

func TestGlueLanes(t *testing.T) {
	w, m := glueWorld(t)
	for _, lane := range []struct {
		name  string
		roads []string
		check func(c *Car) bool // something only the stunt does, seen on the way
	}{
		{"wall", []string{"wall"}, func(c *Car) bool { _, up, _ := CarAxes(c); return c.OnGround && math.Abs(up[1]) < 0.3 }},
		{"roll", []string{"roll"}, func(c *Car) bool { _, up, _ := CarAxes(c); return c.OnGround && up[1] < -0.9 }},
		{"spiral", []string{"spiral"}, func(c *Car) bool { return c.OnGround && c.Pos[1] > maps.StuntDeck+9.5 }},
		{"banked", []string{"banked"}, func(c *Car) bool { rt, _, _ := CarAxes(c); return c.OnGround && rt[1] > 0.25 }},
		{"jump", []string{"jump", "landing"}, func(c *Car) bool { return !c.OnGround && c.Pos[1] > 7 }},
	} {
		fr := laneFrames(m, lane.roads...)
		for _, typ := range carTypes {
			seen := false
			c := stuntRun(t, w, m, typ, 0, 0, 20, func(c *Car) {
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

func TestGlueFailsSlow(t *testing.T) {
	w, m := glueWorld(t)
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
	// The wall ride at 12 m/s: it slides down the wall and off it.
	off := false
	stuntRun(t, w, m, "buggy", 12, 0, 40, func(c *Car) {
		if c.Pos[1] < 0.3 {
			off = true
		}
	}, "wall")
	if !off {
		t.Fatal("a slow wall ride held")
	}
}

func TestGlueAirControl(t *testing.T) {
	w, _ := glueWorld(t)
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
	// Free: the nose follows the path down; the throttle alone changes nothing;
	// with the handbrake it pitches the nose down faster, and the steering rolls.
	if fw[1] > -0.05 || fw1 != fw || fw2[1] > fw[1]-0.3 || rt3[1] > -0.3 {
		t.Fatalf("air control: free %v, throttle %v, handbrake+throttle %v, handbrake+steer right %v", fw, fw1, fw2, rt3)
	}
}

func TestGlueRoofLanding(t *testing.T) {
	w, _ := glueWorld(t)
	sp := carSpecs(t)["buggy"]
	c := NewCar(sp, Vec3{-200, 4, 100}, 0)
	c.Q = QuatYPR(0, 0, math.Pi) // upside down
	c.OnGround = false
	wrecked := false
	for range 300 {
		w.StepCar(sp, c, CarInput{}, 0.01)
		if c.Flip >= CarFlipWreck {
			wrecked = true
		}
	}
	if !wrecked || c.OnGround {
		t.Fatalf("on its roof: flip %v, ground %v, pos %v", c.Flip, c.OnGround, c.Pos)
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
	if !c.OnGround || math.Abs(c.Pos[1]) > 1e-9 {
		t.Fatalf("upright drop: %+v", c)
	}
}

// stuntState is every field of a stunt car the parity compares.
func TestGlueCarParityWithJS(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not on PATH")
	}
	w, m := glueWorld(t)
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
