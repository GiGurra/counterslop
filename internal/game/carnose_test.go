package game

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/sim"
)

// tk_9875cfbf: a stunt car's front weapon fires from its nose as its
// orientation turns it: through lab_stunt's loop and corkscrew (every lane,
// every car type) the shot's origin is 0.6 of the car's height up its up and
// half its length + 0.3 down its forward, its way the car's forward. (The
// origin was taken up the world's y and along the flat heading: inside the
// deck upside down, metres off the nose.)
func TestCarNoseTurnsWithStuntCar(t *testing.T) {
	if len(CarTypes) == 0 {
		t.Skip("no cars.json")
	}
	m := maps.Find("lab_stunt")()
	w := sim.NewWorld(&m)
	for _, lane := range m.Cars {
		for _, sp := range CarTypes {
			c := sim.NewCar(sp, sim.Vec3(lane.Pos), lane.Yaw)
			worst, minUp := 0.0, 1.0
			for range 1500 {
				w.StepCar(sp, c, sim.CarInput{Throttle: 1}, 0.01)
				o, d := CarNose(sp, c)
				_, up, fw := sim.CarAxes(c)
				l, h := sp.Size[2]/2+0.3, sp.Size[1]*0.6
				for k := range 3 {
					worst = math.Max(worst, math.Abs(o[k]-(c.Pos[k]+up[k]*h+fw[k]*l)))
					worst = math.Max(worst, math.Abs(d[k]-fw[k]))
				}
				minUp = math.Min(minUp, up[1])
			}
			if worst > 1e-9 {
				t.Errorf("%s on the %s lane (car up down to %.2f): the nose %.2f m off the car's", sp.ID, lane.Type, minUp, worst)
			}
		}
	}
}

// tk_9875cfbf: a driver's eye (the shots', the aim's) is up the stunt car's
// up from the seat: through lab_stunt's loop, every car type (the low
// racecar first), it is above the car's floor and not far over its roof
// along the car's up, and over the car (not off it). Up the world's y it was
// under the deck upside down, outside the loop.
func TestSeatedEyeTurnsWithStuntCar(t *testing.T) {
	s := authServer(t)
	s.Test = true
	if err := s.ResetWorldOn("lab_stunt"); err != nil {
		t.Fatal(err)
	}
	p := s.join("10.0.9.2")
	s.mu.Lock()
	defer s.mu.Unlock()
	p.ready, p.Team = true, content.Vibe
	start := s.cars[0] // the loop lane's buggy
	s.teleport(p, Vec3(start.sim.Pos), 0, false, 0)
	if p.body == nil {
		t.Fatal("no body")
	}
	m := s.Map
	w := sim.NewWorld(&m)
	for _, id := range []string{"racecar", "buggy", "tank", "hovercraft"} {
		var sp *sim.CarSpec
		for _, c := range CarTypes {
			if c.ID == id {
				sp = c
			}
		}
		c := sim.NewCar(sp, start.sim.Pos, start.sim.Yaw)
		start.sim, start.spec = *c, sp
		p.car = start.ID
		b := p.body
		minUp, worstAlong, worstSide := 1.0, 0.0, 0.0
		for range 1400 {
			w.StepCar(sp, &start.sim, sim.CarInput{Throttle: 1}, 0.01)
			CarSeat(sp, &start.sim, b, 0.01)
			e := s.eyeOf(p)
			_, up, _ := sim.CarAxes(&start.sim)
			v := [3]float64{e[0] - start.sim.Pos[0], e[1] - start.sim.Pos[1], e[2] - start.sim.Pos[2]}
			along := v[0]*up[0] + v[1]*up[1] + v[2]*up[2]
			side := math.Sqrt(math.Max(0, v[0]*v[0]+v[1]*v[1]+v[2]*v[2]-along*along))
			minUp = math.Min(minUp, up[1])
			if along < 0 || along > sp.Size[1]+1.5 {
				worstAlong = math.Max(worstAlong, math.Abs(along))
			}
			worstSide = math.Max(worstSide, side)
		}
		if minUp > -0.9 {
			t.Fatalf("%s didn't go round the loop (car up down to %.2f)", id, minUp)
		}
		if worstAlong > 0 || worstSide > sp.Size[2]/2 {
			t.Errorf("%s: the eye off the car: %.2f m along its up (out of 0..%.1f), %.2f m off its up axis", id, worstAlong, sp.Size[1]+1.5, worstSide)
		}
	}
}

// tk_3102fae6: a car's hit box turns with it: through lab_stunt's loop (every
// car type), a shot straight down the car's up from 5 m over it hits its box
// at its roof (5 m less its height), and one sideways through the box's middle
// (along the car's right) hits it; inCarBox holds the box's centre and not
// a point a metre past its roof. Yaw only (the old box), the shots missed the
// upside-down car or hit air where it wasn't.
func TestCarBoxTurnsWithStuntCar(t *testing.T) {
	m := maps.Find("lab_stunt")()
	w := sim.NewWorld(&m)
	lane := m.Cars[0]
	for _, sp := range CarTypes {
		car := &Car{ID: 1, spec: sp, sim: *sim.NewCar(sp, sim.Vec3(lane.Pos), lane.Yaw)}
		bad, minUp := 0, 1.0
		for range 1400 {
			w.StepCar(sp, &car.sim, sim.CarInput{Throttle: 1}, 0.01)
			rt, up, _ := sim.CarAxes(&car.sim)
			minUp = math.Min(minUp, up[1])
			h := sp.Size[1]
			mid := Vec3{car.sim.Pos[0] + up[0]*h/2, car.sim.Pos[1] + up[1]*h/2, car.sim.Pos[2] + up[2]*h/2}
			top := Vec3{mid[0] + up[0]*(5+h/2), mid[1] + up[1]*(5+h/2), mid[2] + up[2]*(5+h/2)}
			down := Vec3{-up[0], -up[1], -up[2]}
			side := Vec3{mid[0] - rt[0]*5, mid[1] - rt[1]*5, mid[2] - rt[2]*5}
			past := Vec3{mid[0] + up[0]*(h/2+1), mid[1] + up[1]*(h/2+1), mid[2] + up[2]*(h/2+1)}
			if t1 := carRayT(car, top, down); math.Abs(t1-5) > 1e-6 {
				bad++
			} else if t2 := carRayT(car, side, Vec3(rt)); math.Abs(t2-(5-sp.Size[0]/2)) > 1e-6 {
				bad++
			} else if !inCarBox(car, mid, 0) || inCarBox(car, past, 0) {
				bad++
			}
		}
		if minUp > -0.9 {
			t.Fatalf("%s didn't go round the loop (up down to %.2f)", sp.ID, minUp)
		}
		if bad > 0 {
			t.Errorf("%s: %d of 1400 steps the box isn't where the car is", sp.ID, bad)
		}
	}
}

// tk_3102fae6: the rewound cars (lag compensation) carry their orientation as
// the client draws it: pitch and roll lerped like the yaw, a stunt car's q the
// later snapshot's (cars.js carAt), so a rewound shot meets the box where it
// was drawn.
func TestCarsAtCarriesOrientation(t *testing.T) {
	var h History
	q1, q2 := sim.QuatYPR(0, 0.2, 0), sim.QuatYPR(0, 0, 3)
	h.Record(10, nil)
	h.frames[0].cars = map[int]carPose{1: {Pos: Vec3{0, 0, 0}, Yaw: 0, Pitch: 0.1, Roll: 0.2, Q: q1}}
	h.Record(11, nil)
	h.frames[1].cars = map[int]carPose{1: {Pos: Vec3{0.1, 0, 0}, Yaw: 0, Pitch: 0.3, Roll: 0.4, Q: q2}}
	p := h.CarsAt(10.5)[1]
	if math.Abs(p.Pitch-0.2) > 1e-9 || math.Abs(p.Roll-0.3) > 1e-9 || p.Q != q2 {
		t.Fatalf("rewound pose %+v", p)
	}
}
