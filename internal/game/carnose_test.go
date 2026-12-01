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
