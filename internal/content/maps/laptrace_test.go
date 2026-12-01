package maps

import (
	"encoding/json"
	"math"
	"os"
	"testing"

	"github.com/gigurra/counterslop/internal/pilot"
	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/sim"
)

// lapTraceFile is a lap of rc_infinite_loop by the pilot (the bots' driver) in
// the buggy: the car's position, orientation and whether a wheel is down, 50
// times a second. web/game/carcam.test.mjs drives the chase camera through it
// (the view's jitter on the flat, cl_carcam_tilt road vs car). UPDATE=1 rewrites it.
const lapTraceFile = "testdata/rc_infinite_loop_lap.json"

type lapSample struct {
	P [3]float64 `json:"p"`
	Q [4]float64 `json:"q"`
	G int        `json:"g"`
}

func TestInfiniteLoopLapTrace(t *testing.T) {
	b, err := os.ReadFile("../../../web/assets/cars.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct{ Cars []*sim.CarSpec }
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	sp := f.Cars[0] // the buggy
	m := RcInfiniteLoop()
	w := sim.NewWorld(&m)
	car := sim.NewCar(sp, sim.Vec3(m.Cars[0].Pos), m.Cars[0].Yaw)
	pl := &pilot.Pilot{L: pilot.FromRoads(m.Roads)}
	r := func(v, k float64) float64 { return math.Round(v*k) / k }
	var out []lapSample
	for tick := range 4000 { // 40 s: a lap
		in, _ := pl.Input(sp, car, 0)
		w.StepCar(sp, car, in, 0.01)
		if tick%2 == 1 {
			s := lapSample{G: 0}
			if car.OnGround {
				s.G = 1
			}
			for i := range 3 {
				s.P[i] = r(car.Pos[i], 1e3)
			}
			for i := range 4 {
				s.Q[i] = r(car.Q[i], 1e5)
			}
			out = append(out, s)
		}
	}
	got, _ := json.Marshal(map[string]any{"dt": 0.02, "car": sp.ID, "samples": out})
	if os.Getenv("UPDATE") != "" {
		if err := os.WriteFile(lapTraceFile, got, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	want, err := os.ReadFile(lapTraceFile)
	if err != nil || string(want) != string(got) {
		t.Fatalf("%s is stale (the map or the cars changed): UPDATE=1 go test ./internal/content/maps -run TestInfiniteLoopLapTrace", lapTraceFile)
	}
}

// The loop stacks its hulls in a few grid cells (the grid is x, z): at its entry
// a point's cell holds hundreds, and a stunt step tests a dozen points and rays
// against each eight times a tick. Each is first checked against the hull's
// bounds (road.InBounds), which leaves a handful: the step stays cheap there
// (it was 5x the lap's mean in the browser; with prediction replays a frame
// could cost more than it advanced: the game froze going up the loop,
// tk_20e0417d).
func TestLoopHullsCulledByBounds(t *testing.T) {
	m := RcInfiniteLoop()
	w := sim.NewWorld(&m)
	worstNear, worstIn := 0, 0
	b, _ := os.ReadFile(lapTraceFile)
	var lap struct{ Samples []lapSample }
	if err := json.Unmarshal(b, &lap); err != nil {
		t.Fatal(err)
	}
	for _, s := range lap.Samples {
		p := road.Vec3(s.P)
		near := w.Grid.Near(p, p)
		in := 0
		for _, i := range near {
			if road.InBounds(&w.Hulls[i], p, p) {
				in++
			}
		}
		worstNear, worstIn = max(worstNear, len(near)), max(worstIn, in)
	}
	t.Logf("a point's cell: up to %d hulls, %d within bounds", worstNear, worstIn)
	if worstNear < 100 || worstIn > 30 {
		t.Fatalf("a point's cell: up to %d hulls, %d within bounds (want the loop's hundreds culled to a few)", worstNear, worstIn)
	}
}
