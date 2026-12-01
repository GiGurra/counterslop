package sim

import (
	"math"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/detmath"
	"github.com/gigurra/counterslop/internal/road"
)

// The stunt car model (docs/stunt-racing.md): on a map with roads (World.Hulls)
// a car is no longer a heightfield car. It has an orientation (Car.Q) and
// drives on any surface: four wheel probes along its own down find the road,
// hull or box; on the ground it turns its up onto the surface, drives in the
// surface's plane (the classic model's engine, brakes, steering and grip:
// carControl, carTurn, carLong) and is held to it by what presses it in
// (Car.Hold: gravity's share into the surface, downforce Downforce·v², the
// road's own curve K·v²): a loop holds at speed and drops a slow car off its
// ceiling, a crest throws a fast one, a wall ride slides down when the grip
// (Mu·Hold) can't carry gravity's pull along it. In the air: full gravity,
// air control (throttle pitches, steering yaws, with the handbrake it rolls)
// and a landing: clean under carScrappy, else it loses half its speed and
// rights itself; on its roof or side Car.Flip counts and the server wrecks it.
// The body is three spheres along its length (from carStepUp over its floor),
// pushed out of hulls and boxes; the other cars as in the classic model.
const (
	carSlopeG    = 0.5   // of gravity along the road's surface (the classic model's slope pull)
	carProbeFace = 0.5   // the least cosine between a wheel's probe and the face it finds
	carProbeUp   = 0.5   // m: the wheel probes start this far over the wheel's travel
	carAlign     = 40.0  // per second: the body's up turns onto the road's
	carRight     = 12.0  // per second: after a scrappy landing
	carScrappy   = 0.819 // cos 35°: landing tilted more than this is scrappy
	carAirPitch  = 3.0   // rad/s: air control's full pitch rate (throttle)
	carAirYaw    = 1.0   // rad/s: yaw (steering)
	carAirRoll   = 3.5   // rad/s: roll (steering with the handbrake)
	carAirK      = 4.0   // per second: the air rates follow the input
	carAirFollow = 2.5   // per second: the nose turns onto the flight path
	CarFlipWreck = 0.4   // s on its roof or side: wrecked
)

// QuatYPR is the orientation of yaw (about the world's up), then pitch (about
// the right, + nose up), then roll (about forward, + right side down).
func QuatYPR(yaw, pitch, roll float64) [4]float64 {
	q := qAxis(Vec3{0, 1, 0}, yaw)
	q = qMul(q, qAxis(Vec3{1, 0, 0}, pitch))
	return qMul(q, qAxis(Vec3{0, 0, -1}, roll))
}

func qAxis(k Vec3, a float64) [4]float64 {
	s, c := sinCos(a / 2)
	return [4]float64{c, float64(k[0] * s), float64(k[1] * s), float64(k[2] * s)}
}

func sinCos(a float64) (float64, float64) {
	return detmath.Sin(a), detmath.Cos(a)
}

func qMul(a, b [4]float64) [4]float64 {
	return [4]float64{
		float64(a[0]*b[0]) - float64(a[1]*b[1]) - float64(a[2]*b[2]) - float64(a[3]*b[3]),
		float64(a[0]*b[1]) + float64(a[1]*b[0]) + float64(a[2]*b[3]) - float64(a[3]*b[2]),
		float64(a[0]*b[2]) - float64(a[1]*b[3]) + float64(a[2]*b[0]) + float64(a[3]*b[1]),
		float64(a[0]*b[3]) + float64(a[1]*b[2]) - float64(a[2]*b[1]) + float64(a[3]*b[0]),
	}
}

func qNorm(q [4]float64) [4]float64 {
	l := math.Sqrt(float64(q[0]*q[0]) + float64(q[1]*q[1]) + float64(q[2]*q[2]) + float64(q[3]*q[3]))
	return [4]float64{q[0] / l, q[1] / l, q[2] / l, q[3] / l}
}

// QRot is v turned by the unit quaternion q.
func QRot(q [4]float64, v Vec3) Vec3 {
	u := Vec3{q[1], q[2], q[3]}
	t := vScale(vCross(u, v), 2)
	ut := vCross(u, t)
	return Vec3{v[0] + float64(q[0]*t[0]) + ut[0], v[1] + float64(q[0]*t[1]) + ut[1], v[2] + float64(q[0]*t[2]) + ut[2]}
}

// CarAxes is car c's right, up and forward (the stunt model; Q set).
func CarAxes(c *Car) (Vec3, Vec3, Vec3) {
	return QRot(c.Q, Vec3{1, 0, 0}), QRot(c.Q, Vec3{0, 1, 0}), QRot(c.Q, Vec3{0, 0, -1})
}

func vDot(a, b Vec3) float64 {
	return float64(a[0]*b[0]) + float64(a[1]*b[1]) + float64(a[2]*b[2])
}

func vCross(a, b Vec3) Vec3 {
	return Vec3{float64(a[1]*b[2]) - float64(a[2]*b[1]), float64(a[2]*b[0]) - float64(a[0]*b[2]), float64(a[0]*b[1]) - float64(a[1]*b[0])}
}

func vScale(a Vec3, k float64) Vec3 {
	return Vec3{float64(a[0] * k), float64(a[1] * k), float64(a[2] * k)}
}

// vAdd is a + b·k.
func vAdd(a, b Vec3, k float64) Vec3 {
	return Vec3{a[0] + float64(b[0]*k), a[1] + float64(b[1]*k), a[2] + float64(b[2]*k)}
}

func vLen(a Vec3) float64 { return math.Sqrt(vDot(a, a)) }

// qTurn is q turned about the world axis ax (any length) by |ax|·dt.
func qTurn(q [4]float64, ax Vec3, dt float64) [4]float64 {
	l := vLen(ax)
	if l < 1e-12 {
		return q
	}
	return qNorm(qMul(qAxis(vScale(ax, 1/l), float64(l*dt)), q))
}

// carAtan2 is atan2(y, x), deterministic (carAtan).
func carAtan2(y, x float64) float64 {
	if x > 0 {
		return carAtan(y / x)
	}
	if x < 0 {
		if y >= 0 {
			return carAtan(y/x) + math.Pi
		}
		return carAtan(y/x) - math.Pi
	}
	if y > 0 {
		return math.Pi / 2
	}
	if y < 0 {
		return -math.Pi / 2
	}
	return 0
}

// stepCarStunt is StepCar on a map with roads.
func (w *World) stepCarStunt(sp *CarSpec, c *Car, in CarInput, dt float64) {
	if c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0 {
		c.Q = QuatYPR(c.Yaw, c.Pitch, c.Roll)
	}
	n := 1 + int(vLen(c.Vel)*dt/0.25) // sub-steps: no more than 25 cm each
	if n > 6 {
		n = 6
	}
	h := dt / float64(n)
	for range n {
		w.stuntDrive(sp, c, in, h)
		w.stuntMove(sp, c, h)
	}
	carAngles(c)
}

// carAngles sets Yaw, Pitch and Roll from Q (the heading's, the nose's over
// the horizon, the roll about the nose; straight up or down the yaw stays).
func carAngles(c *Car) {
	r, _, f := CarAxes(c)
	hz := math.Sqrt(float64(f[0]*f[0]) + float64(f[2]*f[2]))
	if hz > 1e-6 {
		c.Yaw = carAtan2(-f[0], -f[2]) + 0 // (+ 0: never -0, which JSON doesn't keep)
	}
	c.Pitch = carAtan2(f[1], hz) + 0
	hx, hzz := BoatHeading(c.Yaw)
	r0 := Vec3{-hzz, 0, hx} // the heading's right, level
	u0 := vCross(r0, f)
	c.Roll = carAtan2(-vDot(r, u0), vDot(r, r0)) + 0
}

// stuntDrive: on the ground, the classic drive in the surface's plane; in
// the air, air control.
func (w *World) stuntDrive(sp *CarSpec, c *Car, in CarInput, dt float64) {
	thr, top, acc, turnRate, tyres, slipping := carControl(sp, c, in, dt)
	hover := sp.Drive == DriveHover
	slide := in.Handbrake && !hover
	rt, up, fw := CarAxes(c)
	if !c.OnGround {
		// In the air the nose follows the flight path by itself (an arrow:
		// it comes down nose first onto a landing's slope), the steering
		// yaws it a little; with the handbrake held the keys fly it: the
		// throttle pitches the nose down (brake: up), the steering rolls.
		tp, ty, tr := 0.0, -float64(c.Steer*carAirYaw), 0.0
		if in.Handbrake {
			tp, ty, tr = -float64(clampAbs(in.Throttle, 1)*carAirPitch), 0, float64(c.Steer*carAirRoll)
		} else if v := vLen(c.Vel); v > 2 {
			// The pitch that turns the nose onto the velocity (about the right).
			vf := vDot(c.Vel, fw)
			vu := vDot(c.Vel, up)
			tp = float64(carAtan2(vu, vf) * carAirFollow)
		}
		k := math.Min(1, carAirK*dt)
		c.W = Vec3{c.W[0] + float64((tp-c.W[0])*k), c.W[1] + float64((ty-c.W[1])*k), c.W[2] + float64((tr-c.W[2])*k)}
		ax := vAdd(vAdd(vScale(rt, c.W[0]), up, c.W[1]), fw, c.W[2])
		c.Q = qTurn(c.Q, ax, dt)
		c.YawVel = c.W[1]
		d := math.Max(0, 1-float64(carAirDrag*dt))
		c.Vel[0] *= d
		c.Vel[2] *= d
		return
	}
	c.W = Vec3{0, 0, 0}
	fwd := vDot(c.Vel, fw)
	turn := carTurn(sp, c, turnRate, fwd, top, true, slide)
	c.YawVel += float64((turn - c.YawVel) * math.Min(1, sp.TurnK*dt))
	c.Q = qTurn(c.Q, up, float64(c.YawVel*dt))
	rt, up, fw = CarAxes(c)
	fwd = vDot(c.Vel, fw)
	lat := vDot(c.Vel, rt)
	vn := vDot(c.Vel, up)
	// The engine pushes only as hard as the tyres hold the road (Mu·Hold: on
	// a loop's ceiling or a wall, little); the brakes are the classic ones.
	f0 := fwd
	fwd = carLong(sp, fwd, thr, top, acc, 1, slide, hover, dt)
	if push := float64(float64(sp.Mu*math.Max(0, c.Hold)) * dt); fwd > f0 && fwd-f0 > push && f0 >= 0 {
		fwd = f0 + push
	}
	// Gravity along the surface (a share: the classic slope pull), into it in full.
	fwd -= float64(float64(CarGrav*carSlopeG*fw[1]) * dt)
	lat -= float64(float64(CarGrav*carSlopeG*rt[1]) * dt)
	g := float64(sp.Grip * float64(1+float64(CarTyreGrip*tyres)))
	if in.Handbrake {
		g = sp.SlideGrip
	}
	if slipping {
		g = float64(g * carSlipGrip)
	}
	nl := float64(lat * math.Max(0, 1-float64(g*dt)))
	if sp.Thrust > 0 && !in.Handbrake {
		nl = towards(nl, 0, float64(sp.Thrust*dt))
	}
	// The grip can't take more than Mu times what holds the car to the road.
	lim := float64(float64(sp.Mu*math.Max(0, c.Hold)) * dt)
	if lat-nl > lim {
		nl = lat - lim
	} else if nl-lat > lim {
		nl = lat + lim
	}
	if !slide && fwd > carCrawl {
		fwd = math.Min(math.Max(fwd, top), math.Sqrt(float64(fwd*fwd)+float64(lat*lat)-float64(nl*nl)))
	}
	lat = nl
	// Into the surface nothing changes: the road holds it there (Hold, judged
	// in stuntMove), or it leaves the road.
	c.Vel = vAdd(vAdd(vScale(fw, fwd), rt, lat), up, vn)
}

// stuntMove moves the car by its velocity, out of the solids, and finds the
// road under its wheels (on it, following it, leaving it, or landing).
func (w *World) stuntMove(sp *CarSpec, c *Car, dt float64) {
	if !c.OnGround {
		c.Vel[1] -= float64(CarGrav * dt)
	}
	c.Pos = vAdd(c.Pos, c.Vel, dt)
	roof := w.stuntBody(sp, c)
	rt, up, fw := CarAxes(c)
	top := sp.Travel + carProbeUp
	snap := 0.0
	if c.OnGround {
		snap = carSnapDown + float64(vLen(c.Vel)*dt*0.9)
	}
	reach := top + sp.Travel + snap
	fl, fr := float64(sp.Wheelbase/2), float64(sp.Track/2)
	down := vScale(up, -1)
	var e [4]float64
	var nsum Vec3
	ksum, esum, cnt := 0.0, 0.0, 0
	c.Contact = 0
	for i := range 4 {
		a, s := fl, -fr
		if i == 1 || i == 3 {
			s = fr
		}
		if i >= 2 {
			a = -fl
		}
		o := vAdd(vAdd(vAdd(c.Pos, fw, a), rt, s), up, top)
		t, n, k, ok := w.stuntRay(o, down, reach)
		e[i] = t - top // the ground's distance under the car's floor plane
		// A face nearly along the car's up (a road's end, a box's side, seen
		// from a wheel just past an edge: the probe leans with the car) is
		// no ground: driving off a kicker's lip, its end face would turn the
		// car's speed straight down.
		if ok && e[i] <= sp.Travel+snap && -vDot(n, down) >= carProbeFace {
			c.Contact |= 1 << i
			nsum = vAdd(nsum, n, 1)
			ksum += k
			esum += e[i]
			cnt++
		}
	}
	if cnt < 2 {
		c.OnGround = false
		c.Hold = 0
		c.Comp = [4]float64{0, 0, 0, 0}
		if roof < 0.3 {
			c.Flip += dt
		} else {
			c.Flip = 0
		}
		return
	}
	nrm := vScale(nsum, 1/vLen(nsum))
	em := esum / float64(cnt)
	fwd := vDot(c.Vel, fw)
	hold := float64(CarGrav*nrm[1]) + float64(float64(sp.Downforce*vDot(c.Vel, c.Vel))) + float64(float64(ksum/float64(cnt))*float64(fwd*fwd))
	vr := vDot(c.Vel, nrm)
	if c.OnGround && hold < 0 { // the road falls away faster than it is held to it: off
		c.OnGround = false
		c.Hold = 0
		return
	}
	landing := !c.OnGround
	if landing && vr > 0 { // still rising past it
		return
	}
	c.Pos = vAdd(c.Pos, up, -em)
	tilt := vDot(up, nrm)
	k := math.Min(1, carAlign*dt)
	if landing {
		k = 1
		if tilt < carScrappy {
			k = math.Min(1, carRight*dt)
			c.Vel = vScale(c.Vel, 0.5)
		}
		if vr < 0 { // the landing takes the speed into the road
			c.Vel = vAdd(c.Vel, nrm, -vr)
		}
	} else if sp0 := vLen(c.Vel); sp0 > 1e-9 { // following the road: turned into its plane, the speed kept
		vt := vAdd(c.Vel, nrm, -vr)
		if l := vLen(vt); l > 1e-9 {
			c.Vel = vScale(vt, sp0/l)
		}
	}
	c.Q = carTilt2(c.Q, up, nrm, k)
	c.OnGround = true
	c.Hold = hold
	c.Flip = 0
	for i := range 4 {
		c.Comp[i] = 0
		if c.Contact&(1<<i) != 0 {
			c.Comp[i] = math.Max(0, math.Min(1, 0.5+float64((em-e[i])/math.Max(0.01, sp.Travel))))
		}
	}
}

// carTilt2 is q turned by the share k of the turn taking up onto n.
func carTilt2(q [4]float64, up, n Vec3, k float64) [4]float64 {
	ax := vCross(up, n)
	s := vLen(ax)
	co := vDot(up, n)
	if s < 1e-12 {
		return q
	}
	a := carAtan2(s, co)
	return qNorm(qMul(qAxis(vScale(ax, 1/s), float64(a*k)), q))
}

// stuntRay is the nearest road hull, box or wedge the ray o + t·d (d a unit
// direction) meets within maxT: the distance, its surface's normal, the
// road's curve there (K, 0 off a road) and whether it met one.
func (w *World) stuntRay(o, d Vec3, maxT float64) (float64, Vec3, float64, bool) {
	t, bi, n := Ray(w.Boxes, o, d, maxT)
	best, bn, bk, ok := maxT, n, 0.0, bi >= 0
	if ok {
		best = t
	}
	if w.Grid == nil {
		return best, bn, bk, ok
	}
	e := vAdd(o, d, maxT)
	lo := Vec3{math.Min(o[0], e[0]), 0, math.Min(o[2], e[2])}
	hi := Vec3{math.Max(o[0], e[0]), 0, math.Max(o[2], e[2])}
	for _, i := range w.Grid.Near(lo, hi) {
		hl := &w.Hulls[i]
		if th, f, hit := road.RayHull(hl, o, d, best); hit && (!ok || th < best) {
			pl := hl.P[f]
			best, bn, bk, ok = th, Vec3{pl[0], pl[1], pl[2]}, hl.K, true
		}
	}
	return best, bn, bk, ok
}

// stuntBody pushes the car's body (three spheres along its length) out of
// the hulls, the boxes and the other cars, taking the speed into them away.
// It is the lowest dot of the car's up with the normals it was pushed along
// (2: nothing touched): under 0.3 it lies on its roof or side.
func (w *World) stuntBody(sp *CarSpec, c *Car) float64 {
	_, up, fw := CarAxes(c)
	r := float64(sp.Size[0] / 2) // (a barrier: /2 is a product)
	off := math.Max(0, float64(sp.Size[2]/2)-r)
	low := 2.0
	for j := -1; j <= 1; j++ {
		ctr := vAdd(vAdd(c.Pos, fw, float64(float64(j)*off)), up, carStepUp+r)
		lo := Vec3{ctr[0] - r, ctr[1] - r, ctr[2] - r}
		hi := Vec3{ctr[0] + r, ctr[1] + r, ctr[2] + r}
		if w.Grid != nil {
			for _, i := range w.Grid.Near(lo, hi) {
				hl := &w.Hulls[i]
				if hl.Max[1] < lo[1] || hl.Min[1] > hi[1] {
					continue
				}
				best, bn := math.Inf(-1), Vec3{0, 0, 0}
				for q := range hl.P {
					pl := hl.P[q]
					if dd := float64(pl[0]*ctr[0]) + float64(pl[1]*ctr[1]) + float64(pl[2]*ctr[2]) - pl[3]; dd > best {
						best, bn = dd, Vec3{pl[0], pl[1], pl[2]}
					}
				}
				if best < r {
					ctr = c.stuntPush(ctr, bn, r-best)
					low = math.Min(low, vDot(up, bn))
				}
			}
		}
		for i := range w.Boxes {
			b := &w.Boxes[i]
			if b.Max[0] < lo[0] || b.Min[0] > hi[0] || b.Max[1] < lo[1] || b.Min[1] > hi[1] || b.Max[2] < lo[2] || b.Min[2] > hi[2] {
				continue
			}
			best, bn := boxDist(b, ctr)
			if best < r {
				ctr = c.stuntPush(ctr, bn, r-best)
				low = math.Min(low, vDot(up, bn))
			}
		}
		for i := range w.Cars {
			q := &w.Cars[i]
			if q.Y1 <= ctr[1]-r || q.Y0 >= ctr[1]+r {
				continue
			}
			dx, dz := ctr[0]-q.X, ctr[2]-q.Z
			d := math.Sqrt(float64(dx*dx) + float64(dz*dz))
			if d >= r+q.R {
				continue
			}
			if d > 1e-9 {
				ctr = c.stuntPush(ctr, Vec3{dx / d, 0, dz / d}, r+q.R-d)
			} else {
				ctr = c.stuntPush(ctr, Vec3{1, 0, 0}, r+q.R)
			}
		}
	}
	return low
}

// boxDist is the signed distance from p to box (or wedge) b's nearest face
// plane (< 0 inside; outside near an edge or corner, the largest plane's:
// conservative) and that plane's outward normal.
func boxDist(b *content.Box, p Vec3) (float64, Vec3) {
	best, bn := math.Inf(-1), Vec3{0, 0, 0}
	for a := range 3 {
		if d := b.Min[a] - p[a]; d > best {
			best, bn = d, Vec3{0, 0, 0}
			bn[a] = -1
		}
		if d := p[a] - b.Max[a]; d > best {
			best, bn = d, Vec3{0, 0, 0}
			bn[a] = 1
		}
	}
	if IsWedge(b) {
		n := SlopeNormal(b)
		ax, sg := rampAxis(b)
		hh, l := b.Max[1]-b.Min[1], b.Max[ax]-b.Min[ax]
		g := float64((p[1]-b.Min[1])*l) - float64(rampRun(b, ax, sg, p[ax])*hh)
		if d := g / math.Sqrt(float64(l*l)+float64(hh*hh)); d > best {
			best, bn = d, n
		}
	}
	return best, bn
}

// stuntPush moves the car (and the sphere's centre ctr with it) by push along
// n and takes its speed into n away; it is the moved centre.
func (c *Car) stuntPush(ctr, n Vec3, push float64) Vec3 {
	c.Pos = vAdd(c.Pos, n, push)
	if vn := vDot(c.Vel, n); vn < 0 {
		c.Vel = vAdd(c.Vel, n, -vn)
		if vn < -carImpact {
			c.YawVel *= 0.5
		}
	}
	return vAdd(ctr, n, push)
}

// carSeatStunt is CarSeatWorld for a car with an orientation.
func carSeatStunt(sp *CarSpec, c *Car) Vec3 {
	rt, up, fw := CarAxes(c)
	return vAdd(vAdd(vAdd(c.Pos, rt, sp.Seat[0]), up, sp.Seat[1]), fw, -sp.Seat[2])
}
