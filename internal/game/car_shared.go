//gojs:shared

package game

// Driving a car (docs/racing.md), shared with the client: the driver's
// controls and one command of a driver. The driver sits (crouched) in the
// car's seat (CarSpec.Seat), carried with it, and steers it with the move
// keys (W/S throttle and brake/reverse, A/D steering, jump: the handbrake);
// their client predicts the car with this same code. Getting in is the
// server's (cars.go): the client adopts it from the self-snapshot. Getting
// out (E) is predicted (CarLeave).

import (
	"math"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/detmath"
	"github.com/gigurra/counterslop/internal/sim"
)

// CarBoardReach is how far from a car's footprint centre (feet, in x and z)
// E gets you in.
const CarBoardReach = 3.2

// CarInputOf is the driver's car input from a command's move axes f, r and
// buttons b: the jump button is the handbrake, +boost the boost.
func CarInputOf(f, r float64, b int) sim.CarInput {
	return sim.CarInput{Throttle: f, Steer: r, Handbrake: b&BtnJump != 0, Boost: b&BtnBoost != 0}
}

// DriveStep is one command (move axes f, r, buttons b) of the driver of car c
// (type sp) over dt: the car steps (cars: the other cars' discs), then the
// driver sits in its seat, crouched, moving with it.
func DriveStep(w *sim.World, sp *sim.CarSpec, c *sim.Car, s *sim.Body, f, r float64, b int, cars []sim.CarDisc, dt float64) {
	w.Cars = cars
	w.StepCar(sp, c, CarInputOf(f, r, b), dt)
	w.Cars = nil
	CarSeat(sp, c, s, dt)
}

// CarSeat puts the driver s in car c's seat, crouched, moving with it. The
// body itself is at rest in the seat (Vel zero): the gun's spread counts the
// shooter's own movement, not the car's (ShotSpread), so a driver shoots as
// one standing crouched (getting out takes the car's velocity: CarLeave).
func CarSeat(sp *sim.CarSpec, c *sim.Car, s *sim.Body, dt float64) {
	s.Pos = sim.CarSeatWorld(sp, c)
	s.Vel = sim.Vec3{0, 0, 0}
	s.OnGround = true
	s.Crouched = true
	s.H = sim.HCrouch
	s.EyeH += float64((sim.EyeCrouch - s.EyeH) * (1 - detmath.Exp(-dt*22)))
}

// SeatEye is the eye of body s: in a stunt car's seat (car c: its orientation
// set) its EyeH + EyeOff up the car's up from the seat, upside down in a loop
// too; else its own (sim.EyePos). The shots, the aim's convergence and the
// first-person view all start there (tk_9875cfbf: up the world's y, an
// upside-down driver's eye was under the deck, outside the loop).
func SeatEye(c *sim.Car, s *sim.Body) Vec3 {
	if c == nil || (c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0) {
		return Vec3(sim.EyePos(s))
	}
	_, up, _ := sim.CarAxes(c)
	h := s.EyeH + s.EyeOff
	return Vec3{s.Pos[0] + float64(up[0]*h), s.Pos[1] + float64(up[1]*h), s.Pos[2] + float64(up[2]*h)}
}

// CarLeaves: command buttons b after prevB get the driver out: E pressed,
// unless the car is locked (a race is on: me.cl in the self-snapshot).
func CarLeaves(b, prevB int, locked bool) bool { return !locked && (b&^prevB)&BtnUse != 0 }

// CarToWorld is the world point at l in car c's frame: x to its right, y up
// its up, z back (the seat's axes, CarSpec.Seat) from its floor's middle,
// turned as the car is (CarQ; tk_3102fae6). A level car without q (pitch and
// roll 0) by its yaw alone (the same bits as the yaw-only placements).
func CarToWorld(c *sim.Car, l Vec3) Vec3 {
	if c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0 && c.Pitch == 0 && c.Roll == 0 {
		hx, hz := sim.BoatHeading(c.Yaw)
		return Vec3{c.Pos[0] - float64(hz*l[0]) - float64(hx*l[2]), c.Pos[1] + l[1], c.Pos[2] + float64(hx*l[0]) - float64(hz*l[2])}
	}
	r := sim.QRot(CarQ(c), sim.Vec3(l))
	return Vec3{c.Pos[0] + r[0], c.Pos[1] + r[1], c.Pos[2] + r[2]}
}

// CarFwdSpeed is car c's speed along its forward (m/s; < 0 reversing): a
// stunt car's along its real nose (up a loop's side too: tk_3102fae6), a
// level car's without q along its heading (sim.CarForward, the same bits).
func CarFwdSpeed(c *sim.Car) float64 {
	if c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0 && c.Pitch == 0 && c.Roll == 0 {
		return sim.CarForward(c)
	}
	f := sim.QRot(CarQ(c), sim.Vec3{0, 0, -1})
	return float64(c.Vel[0]*f[0]) + float64(c.Vel[1]*f[1]) + float64(c.Vel[2]*f[2])
}

// CarSpeedOf is car c's speed (m/s): a stunt car's in 3D (up a loop's side
// too), a classic car's on the ground (sim.CarSpeed).
func CarSpeedOf(c *sim.Car) float64 {
	if c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0 {
		return sim.CarSpeed(c)
	}
	return math.Sqrt(float64(c.Vel[0]*c.Vel[0]) + float64(c.Vel[1]*c.Vel[1]) + float64(c.Vel[2]*c.Vel[2]))
}

// CarLeave puts the driver of car c out over its seat, standing on top of
// its roof (along the car's up: CarToWorld; upside down in a loop that is
// under it, in the loop's air), moving with it (cars are solid to bodies on
// foot: you ride the roof until you step off or it drives out from under
// you) and on foot from there on (this same command).
func CarLeave(sp *sim.CarSpec, c *sim.Car, s *sim.Body) {
	s.Pos = sim.Vec3(CarToWorld(c, Vec3{sp.Seat[0], sp.Size[1] + 0.05, sp.Seat[2]}))
	s.Vel = c.Vel
	s.Vel[1] = 0
	s.OnGround = false
	s.Crouched = false // standing up out of the seat (not an unduck in the air: the feet stay on the roof)
	s.H = sim.H
}

// What a garage's upgrades make of a car (internal/game carshop.go, cars.json
// "shop"); the server fits a car with these (fitCar, refillCharges, carTank)
// and the client's garage (web/game/garage.js) shows the same numbers.

// FitMaxHP is the car HP of a type with base HP hp under plating tiers of k
// (cars.json shop.plating) each.
func FitMaxHP(hp int, plating int, k float64) int {
	return int(math.Floor(float64(float64(hp)*float64(1+float64(k*float64(plating)))) + 0.5))
}

// FitCharges is an item's charges a lap (base) with charge packs of k each.
func FitCharges(base int, packs int, k float64) int {
	return int(math.Floor(float64(float64(base)*float64(1+float64(k*float64(packs)))) + 0.5))
}

// FitTank is a full boost tank (s): base plus per a tank tier.
func FitTank(base, per float64, tier int) float64 { return base + float64(per*float64(tier)) }

// FitTopSpeed is a type's top speed (m/s) with engine tiers (= sim StepCar).
func FitTopSpeed(top float64, engine int) float64 {
	return float64(top * float64(1+float64(sim.CarEngineTop*float64(engine))))
}

// CarNose is where car sc's (spec sp) front items come out (the nose, 0.6 of its
// height up) and their way: its heading, pitched (a stunt car: its orientation's
// up and forward, tk_9875cfbf). The server fires along it
// (carcombat.go fireFront); the client draws the front weapon's aim reticle at the
// same ray's hit (web/game/carreticle.js).
func CarNose(sp *sim.CarSpec, sc *sim.Car) (Vec3, Vec3) {
	if sc.Q[0] != 0 || sc.Q[1] != 0 || sc.Q[2] != 0 || sc.Q[3] != 0 { // a stunt car: turned by its orientation (up its up, along its forward: upside down in a loop too)
		_, up, fw := sim.CarAxes(sc)
		l, h := float64(sp.Size[2]/2)+0.3, float64(sp.Size[1]*0.6)
		o := Vec3{sc.Pos[0] + float64(up[0]*h) + float64(fw[0]*l), sc.Pos[1] + float64(up[1]*h) + float64(fw[1]*l), sc.Pos[2] + float64(up[2]*h) + float64(fw[2]*l)}
		return o, Vec3(fw)
	}
	hx, hz := sim.BoatHeading(sc.Yaw)
	sn, cp := detmath.Sin(sc.Pitch), detmath.Cos(sc.Pitch)
	l := float64(sp.Size[2]/2) + 0.3
	o := Vec3{sc.Pos[0] + float64(hx*l), sc.Pos[1] + float64(sp.Size[1]*0.6), sc.Pos[2] + float64(hz*l)}
	return o, Vec3{float64(hx * cp), sn, float64(hz * cp)}
}

// CarShotWorld is how far a front shot from o along d (a unit vector) gets within
// max through the map: its boxes (lo, hi: MapBounds(boxes)) and its roads (w's hulls).
// The cars and the bodies on the way are the caller's (CarBoxRayT; the server's carRay).
func CarShotWorld(w *sim.World, boxes []content.Box, lo, hi [3]float64, o, d Vec3, max float64) float64 {
	best := WallStop(WallTrace(boxes, lo, hi, o, d, max, 0), max)
	if len(w.Hulls) > 0 {
		best, _, _ = w.RayRoads(sim.Vec3(o), sim.Vec3(d), best)
	}
	return best
}

// CarQOf is a car's orientation from its state as sent: q (a stunt car's), or,
// without one (zero), built from its yaw, pitch and roll (a classic car's): every
// car's frame from one quaternion (tk_3102fae6).
func CarQOf(q [4]float64, yaw, pitch, roll float64) [4]float64 {
	if q[0] != 0 || q[1] != 0 || q[2] != 0 || q[3] != 0 {
		return q
	}
	return sim.QuatYPR(yaw, pitch, roll)
}

// CarQ is car c's orientation (CarQOf).
func CarQ(c *sim.Car) [4]float64 { return CarQOf(c.Q, c.Yaw, c.Pitch, c.Roll) }

// CarBoxRay is where the ray o + t*d (d a unit vector) enters the box of a car of
// size (width, height, length) at pos (its floor's middle) turned as CarQOf(q, yaw,
// pitch, roll) says, or +Inf: the box is the car's as drawn, upside down in a loop
// too. A level car without q (pitch and roll 0) is traced by its yaw (the same
// bits as ever: CarBoxRayT).
func CarBoxRay(size [3]float64, pos sim.Vec3, yaw, pitch, roll float64, q [4]float64, o, d Vec3) float64 {
	if q[0] == 0 && q[1] == 0 && q[2] == 0 && q[3] == 0 && pitch == 0 && roll == 0 {
		return CarBoxRayT(size, pos, yaw, o, d)
	}
	r := CarQOf(q, yaw, pitch, roll)
	ri := [4]float64{r[0], -r[1], -r[2], -r[3]}
	half := [3]float64{size[0] / 2, size[1] / 2, size[2] / 2}
	lr := sim.QRot(ri, sim.Vec3{o[0] - pos[0], o[1] - pos[1], o[2] - pos[2]})
	lo := [3]float64{lr[0], lr[1] - half[1], lr[2]}
	ld := sim.QRot(ri, sim.Vec3(d))
	return boxSlab(half, lo, ld)
}

// boxSlab is where the ray lo + t*ld enters the box -half..half (+Inf: never).
func boxSlab(half, lo, ld [3]float64) float64 {
	t0, t1 := 0.0, math.Inf(1)
	for a := range 3 {
		if math.Abs(ld[a]) < 1e-12 {
			if lo[a] < -half[a] || lo[a] > half[a] {
				return math.Inf(1)
			}
			continue
		}
		ta, tb := (-half[a]-lo[a])/ld[a], (half[a]-lo[a])/ld[a]
		if ta > tb {
			ta, tb = tb, ta
		}
		t0, t1 = math.Max(t0, ta), math.Min(t1, tb)
		if t0 > t1 {
			return math.Inf(1)
		}
	}
	return t0
}

// CarBoxRayT is where the ray o + t*d (d a unit vector) enters the box of a car of
// size (width, height, length) standing at pos heading yaw, or +Inf (yaw only: a
// level car's box; CarBoxRay turns it with the car).
func CarBoxRayT(size [3]float64, pos sim.Vec3, yaw float64, o, d Vec3) float64 {
	hx, hz := sim.BoatHeading(yaw)
	half := [3]float64{size[0] / 2, size[1] / 2, size[2] / 2}
	rel := Vec3{o[0] - pos[0], o[1] - (pos[1] + half[1]), o[2] - pos[2]}
	lo := [3]float64{float64(rel[0]*-hz) + float64(rel[2]*hx), rel[1], float64(rel[0]*hx) + float64(rel[2]*hz)}
	ld := [3]float64{float64(d[0]*-hz) + float64(d[2]*hx), d[1], float64(d[0]*hx) + float64(d[2]*hz)}
	t0, t1 := 0.0, math.Inf(1)
	for a := range 3 {
		if math.Abs(ld[a]) < 1e-12 {
			if lo[a] < -half[a] || lo[a] > half[a] {
				return math.Inf(1)
			}
			continue
		}
		ta, tb := (-half[a]-lo[a])/ld[a], (half[a]-lo[a])/ld[a]
		if ta > tb {
			ta, tb = tb, ta
		}
		t0, t1 = math.Max(t0, ta), math.Min(t1, tb)
		if t0 > t1 {
			return math.Inf(1)
		}
	}
	return t0
}
