package sim

import "math"

// The glued stunt model (P2a, docs/stunt-racing.md "Before the rigid body"):
// the car held onto the road by Hold, its up turned onto the surface, its
// speed turned into the road's plane. rc_infinite_loop still drives it until
// its stunts are rebuilt for the rigid body (carstunt.go, Map.CarModel
// "rigid"); then it goes.
const (
	glueMu        = 1.0  // the share of Hold the tyres take along the road (the old cars.json "mu")
	glueDownforce = 0.03 // Hold per (m/s)^2 (the old cars.json "downforce")

	carSlopeG     = 0.5   // of gravity along the road's surface (the classic model's slope pull)
	carAlign      = 40.0  // per second: the body's up turns onto the road's
	carRight      = 12.0  // per second: after a scrappy landing
	carScrappy    = 0.819 // cos 35°: landing tilted more than this is scrappy
	carAirPitch   = 3.0   // rad/s: air control's full pitch rate (throttle)
	carAirYaw     = 1.0   // rad/s: yaw (steering)
	carAirRoll    = 3.5   // rad/s: roll (steering with the handbrake)
	carAirK       = 4.0   // per second: the air rates follow the input
	carAirFollow  = 2.5   // per second: the nose turns onto the flight path
	glueFlipWreck = 0.4   // s on its roof or side: wrecked
)

// stepCarGlue is StepCar on a map with roads.
func (w *World) stepCarGlue(sp *CarSpec, c *Car, in CarInput, dt float64) {
	if c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0 {
		c.Q = QuatYPR(c.Yaw, c.Pitch, c.Roll)
	}
	n := 1 + int(vLen(c.Vel)*dt/0.25) // sub-steps: no more than 25 cm each
	if n > 6 {
		n = 6
	}
	h := dt / float64(n)
	for range n {
		w.glueDrive(sp, c, in, h)
		w.glueMove(sp, c, h)
	}
	carAngles(c)
}

// glueDrive: on the ground, the classic drive in the surface's plane; in
// the air, air control.
func (w *World) glueDrive(sp *CarSpec, c *Car, in CarInput, dt float64) {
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
	if push := float64(float64(glueMu*math.Max(0, c.Hold)) * dt); fwd > f0 && fwd-f0 > push && f0 >= 0 {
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
	lim := float64(float64(glueMu*math.Max(0, c.Hold)) * dt)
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
	// in glueMove), or it leaves the road.
	c.Vel = vAdd(vAdd(vScale(fw, fwd), rt, lat), up, vn)
}

// glueMove moves the car by its velocity, out of the solids, and finds the
// road under its wheels (on it, following it, leaving it, or landing).
func (w *World) glueMove(sp *CarSpec, c *Car, dt float64) {
	if !c.OnGround {
		c.Vel[1] -= float64(CarGrav * dt)
	}
	c.Pos = vAdd(c.Pos, c.Vel, dt)
	roof := w.glueBody(sp, c)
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
		t, n, k, _, ok := w.stuntRay(o, down, reach)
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
	hold := float64(CarGrav*nrm[1]) + float64(float64(glueDownforce*vDot(c.Vel, c.Vel))) + float64(float64(ksum/float64(cnt))*float64(fwd*fwd))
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

// glueBody pushes the car's body (three spheres along its length) out of
// the hulls, the boxes and the other cars, taking the speed into them away.
// It is the lowest dot of the car's up with the normals it was pushed along
// (2: nothing touched): under 0.3 it lies on its roof or side.
func (w *World) glueBody(sp *CarSpec, c *Car) float64 {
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
					ctr = c.gluePush(ctr, bn, r-best)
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
				ctr = c.gluePush(ctr, bn, r-best)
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
				ctr = c.gluePush(ctr, Vec3{dx / d, 0, dz / d}, r+q.R-d)
			} else {
				ctr = c.gluePush(ctr, Vec3{1, 0, 0}, r+q.R)
			}
		}
	}
	return low
}

// gluePush moves the car (and the sphere's centre ctr with it) by push along
// n and takes its speed into n away; it is the moved centre.
func (c *Car) gluePush(ctr, n Vec3, push float64) Vec3 {
	c.Pos = vAdd(c.Pos, n, push)
	if vn := vDot(c.Vel, n); vn < 0 {
		c.Vel = vAdd(c.Vel, n, -vn)
		if vn < -carImpact {
			c.YawVel *= 0.5
		}
	}
	return vAdd(ctr, n, push)
}
