package game

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/pilot"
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

// tk_e7ee5411: the rewound cars carry their velocity as sent (mm), lerped as
// cars.js carAt does (web/game/cars.test.mjs: the same numbers), and the
// discs a command bumps into carry it (contact on relative velocity).
func TestCarsAtCarriesVelocity(t *testing.T) {
	var h History
	h.Record(100, nil)
	h.frames[0].cars = map[int]carPose{1: {Pos: Vec3{0, 0, 0}, Vel: Vec3{10, 0, 0}}}
	h.Record(103, nil)
	h.frames[1].cars = map[int]carPose{1: {Pos: Vec3{0.15, 0, 0}, Vel: Vec3{20, 0, 4}}}
	if v := h.CarsAt(101.5)[1].Vel; v != (Vec3{15, 0, 2}) {
		t.Fatalf("rewound velocity %v, want [15 0 2]", v)
	}
	s := authServer(t)
	s.mu.Lock()
	defer s.mu.Unlock()
	if !s.changeLevelHow("lab_race", false) {
		t.Fatal("no lab_race")
	}
	if len(s.cars) < 2 {
		t.Fatalf("lab_race: %d cars", len(s.cars))
	}
	a, b := s.cars[0], s.cars[1]
	b.sim.Vel = sim.Vec3{12.3456, 0, -1.0004}
	s.tick++
	s.recordHistory()
	got := false
	for _, d := range s.carDiscsAt(a, float64(s.tick)) {
		if d.VX == 12.346 && d.VZ == -1 { // as sent: mm
			got = true
		}
	}
	if !got {
		t.Fatalf("the other car's discs at the view tick carry no velocity: %+v", s.carDiscsAt(a, float64(s.tick)))
	}
}

// tk_3102fae6: getting out and the rear drop are placed in the car's frame:
// through lab_stunt's loop (every type) the driver gets out over the seat
// just past the roof along the car's up (upside down: under the car, inside
// the loop, not through the deck), and a rear item drops behind the real
// tail (half the length + 0.6 back along the car's forward).
func TestLeaveAndDropInCarFrame(t *testing.T) {
	m := maps.Find("lab_stunt")()
	w := sim.NewWorld(&m)
	lane := m.Cars[0]
	for _, sp := range CarTypes {
		c := sim.NewCar(sp, sim.Vec3(lane.Pos), lane.Yaw)
		badL, badD := 0, 0
		for range 1400 {
			w.StepCar(sp, c, sim.CarInput{Throttle: 1}, 0.01)
			rt, up, fw := sim.CarAxes(c)
			var b sim.Body
			CarLeave(sp, c, &b)
			v := Vec3{b.Pos[0] - c.Pos[0], b.Pos[1] - c.Pos[1], b.Pos[2] - c.Pos[2]}
			along := func(a sim.Vec3) float64 { return v[0]*a[0] + v[1]*a[1] + v[2]*a[2] }
			if math.Abs(along(up)-(sp.Size[1]+0.05)) > 1e-6 || math.Abs(along(rt)-sp.Seat[0]) > 1e-6 || math.Abs(along(fw)+sp.Seat[2]) > 1e-6 {
				badL++
			}
			d := CarToWorld(c, Vec3{0, 0, sp.Size[2]/2 + 0.6})
			want := Vec3{c.Pos[0] - fw[0]*(sp.Size[2]/2+0.6), c.Pos[1] - fw[1]*(sp.Size[2]/2+0.6), c.Pos[2] - fw[2]*(sp.Size[2]/2+0.6)}
			if math.Abs(d[0]-want[0])+math.Abs(d[1]-want[1])+math.Abs(d[2]-want[2]) > 1e-6 {
				badD++
			}
		}
		if badL > 0 || badD > 0 {
			t.Errorf("%s: out of the car off its frame %d of 1400 steps, the rear drop %d", sp.ID, badL, badD)
		}
	}
}

// tk_3102fae6: a race bot sees a rival ahead along its car's real nose (and
// behind its real tail) in a loop: the cone and the 3 m band are the car's
// own (its floor plane), not the world's ground plane. The rival is on the
// loop 4 m of path ahead of (behind) the car.
func TestRaceRivalInCarFrame(t *testing.T) {
	s := authServer(t)
	s.Test = true
	if err := s.ResetWorldOn("lab_stunt"); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	a, b := s.cars[0], s.cars[1]
	m := s.Map
	w := sim.NewWorld(&m)
	pa := &Player{ID: 1}
	s.round.Racers = []racerState{{ID: 1, Car: a.ID}, {ID: 2, Car: b.ID}}
	var path []sim.Car
	loopDrive(&m, w, a.spec, &a.sim, 1400, func(c *sim.Car) { path = append(path, *c) })
	checked := 0
	for i := 25; i+25 < len(path); i += 10 {
		_, up, fw := sim.CarAxes(&path[i])
		if up[1] > -0.5 {
			continue
		}
		a.sim = path[i]
		for _, sgn := range []int{1, -1} { // ahead, behind
			k := 0
			for walked := 0.0; walked < 4 && i+k+sgn >= 0 && i+k+sgn < len(path); k += sgn {
				p0, p1 := path[i+k].Pos, path[i+k+sgn].Pos
				walked += math.Sqrt((p1[0]-p0[0])*(p1[0]-p0[0]) + (p1[1]-p0[1])*(p1[1]-p0[1]) + (p1[2]-p0[2])*(p1[2]-p0[2]))
			}
			b.sim = path[i+k]
			dir := Vec3(fw)
			if k < 0 {
				dir = Vec3{-fw[0], -fw[1], -fw[2]}
			}
			if s.raceRival(pa, a, dir, 0.85, 40) != b {
				t.Fatalf("step %d (car up %.2f): the rival %d steps along the loop not seen", i, up[1], k)
			}
			checked++
		}
	}
	if checked == 0 {
		t.Fatal("never upside down")
	}
}

// loopDrive drives car c round lab_stunt's loop lane (its first road) n
// steps flat out, steered along the road by the pilot (the loop is a helix:
// it comes out beside its entry, so a car must steer to stay on it), calling
// each after every step.
func loopDrive(m *content.Map, w *sim.World, sp *sim.CarSpec, c *sim.Car, n int, each func(c *sim.Car)) {
	pl := &pilot.Pilot{L: pilot.FromRoads(m.Roads[:1])}
	for range n {
		in, _ := pl.Input(sp, c, 0)
		w.StepCar(sp, c, sim.CarInput{Throttle: 1, Steer: in.Steer}, 0.01)
		each(c)
	}
}

// tk_3102fae6: a stunt car's speed and its speed along its nose are the
// car's own through a loop (every type): up a loop's side the ground-plane
// speed is near 0 while the car goes on at speed (the speedo, the wheels'
// spin, a bot's stuck check, the hung check read it).
func TestCarSpeedInCarFrame(t *testing.T) {
	m := maps.Find("lab_stunt")()
	w := sim.NewWorld(&m)
	lane := m.Cars[0]
	for _, sp := range CarTypes {
		c := sim.NewCar(sp, sim.Vec3(lane.Pos), lane.Yaw)
		bad, flatMin, ownMin := 0, math.Inf(1), math.Inf(1)
		loopDrive(&m, w, sp, c, 1400, func(c *sim.Car) {
			_, up, fw := sim.CarAxes(c)
			if up[1] < 0.3 && up[1] > -0.3 { // up a loop's side
				flatMin, ownMin = math.Min(flatMin, sim.CarSpeed(c)), math.Min(ownMin, CarSpeedOf(c))
			}
			v := math.Sqrt(c.Vel[0]*c.Vel[0] + c.Vel[1]*c.Vel[1] + c.Vel[2]*c.Vel[2])
			along := c.Vel[0]*fw[0] + c.Vel[1]*fw[1] + c.Vel[2]*fw[2]
			if math.Abs(CarSpeedOf(c)-v) > 1e-9 || math.Abs(CarFwdSpeed(c)-along) > 1e-9 {
				bad++
			}
		})
		if bad > 0 {
			t.Errorf("%s: the speed off the car's own %d of 1400 steps", sp.ID, bad)
		}
		if !(ownMin > 2*flatMin) { // what the speedo and the stuck check read before
			t.Errorf("%s: up the loop's side the ground-plane speed %.1f, the car's %.1f", sp.ID, flatMin, ownMin)
		}
	}
}

// tk_3102fae6: a rocket fired from a stunt car leaves with the car's speed
// along its nose (up a loop's side too: the car's speed in the ground plane
// is near 0 there, and only that was added).
func TestRocketCarriesCarSpeedInLoop(t *testing.T) {
	s := authServer(t)
	s.Test = true
	if err := s.ResetWorldOn("lab_stunt"); err != nil {
		t.Fatal(err)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	car := s.cars[0]
	it := CarItemOf("hotfix_missiles")
	p := &Player{ID: 1}
	m := s.Map
	w := sim.NewWorld(&m)
	checked := 0
	for i := range 1400 {
		w.StepCar(car.spec, &car.sim, sim.CarInput{Throttle: 1}, 0.01)
		_, up, fw := sim.CarAxes(&car.sim)
		if math.Abs(up[1]) > 0.3 || i%5 != 0 { // up (or down) a loop's side
			continue
		}
		s.fireFront(p, car, it, Cmd{})
		g := s.gear[len(s.gear)-1]
		along := g.Vel[0]*fw[0] + g.Vel[1]*fw[1] + g.Vel[2]*fw[2]
		cv := car.sim.Vel[0]*fw[0] + car.sim.Vel[1]*fw[1] + car.sim.Vel[2]*fw[2]
		if math.Abs(along-(it.Speed+math.Max(0, cv))) > 1e-6 {
			t.Fatalf("step %d: the rocket %.1f m/s along the nose, want %.1f + the car's %.1f", i, along, it.Speed, cv)
		}
		checked++
	}
	if checked == 0 {
		t.Fatal("never up a loop's side")
	}
}
