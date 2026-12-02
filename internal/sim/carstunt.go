package sim

import (
	"math"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/detmath"
	"github.com/gigurra/counterslop/internal/road"
)

// The car model (docs/stunt-racing.md "The rigid-body car"; on every map since
// tk_8ad880cc, docs/racing.md): a car is a rigid body: position, velocity,
// orientation (Car.Q) and angular velocity (Car.W, world frame), its mass and
// a box's inertia (cars.json). Four wheels are rays along the car's own down:
// each a spring and damper (freq, damping per type) whose force, along the
// car's up at the contact, is that wheel's normal load. The tyres push in the
// contact's plane (the engine and brakes along the wheel, the grip across
// it), together never more than Mu times that load (a friction circle): in a
// loop the load is centripetal and the car holds; slow on a wall the load
// fades and it slides. Full gravity always, aero drag and (the racecar) a
// little downforce. The body touches roads and boxes by twelve points and
// the other cars by three discs (on their relative velocity), by impulses. Nothing puts the car onto the
// road: it stays on because the springs and the tyres push it there. In the
// air, capped torques (a game rule in a physical form): the throttle and the
// brake spin the wheels (a reaction pitch), the steering yaws, with the
// handbrake it rolls. Lying on its roof or side, stopped, Car.Flip counts and
// the server wrecks it. 8 fixed sub-steps a step (semi-implicit Euler).
const (
	carSub       = 8    // sub-steps per step (fixed: Go and JS always take the same path)
	carProbeFace = 0.5  // the least cosine between a wheel's probe and the face it finds
	carProbeUp   = 0.5  // m: the wheel probes start this far over the wheel's travel
	carNearSlack = 1.0  // m: carNear's box past the car's reach and its speed's travel in a step
	carComY      = 0.4  // of the car's height: its centre of mass over its floor point (Pos)
	carBump      = 10.0 // the bump stop past the travel: this many times the spring
	carBoostA    = 70.0 // m/s²: a boost pad's push (Car.Pad: it lasts carPadTime after the pad)
	carBoostFade = 2.0  // m/s: ... fading out over the last of these under its speed
	CarPadTime   = 2.5  // s: a pad's boost lasts this long after the last wheel left it
	carPadFade   = 0.5  // s: ... its push fading out over the last of these
	CarPadOver   = 8.0  // m/s: a pad pushes a car up to this over its top speed (or the pad's speed, if more)
	carApproach  = 0.5  // the body's floor past the axles rises this much per m (a 27° approach angle)
	carRestit    = 0.15 // the body bouncing off a road, a box, a car
	carBodyMu    = 0.5  // the body scraping along one
	carSlideMu   = 0.35 // the rear tyres' grip with the handbrake on (of their Mu)
	carHandLock  = 0.6  // the handbrake's braking (of the brakes)
	carCoast     = 0.5  // m/s²: rolling resistance
	carPivotV    = 2.0  // m/s: under this, a tank steered off the throttle pivots on its tracks
	carFade      = 0.2  // of the top speed: the engine's push fades out over the last of it (its power)
	// carLongGrip: a tyre's grip along it over its grip across (the friction
	// ellipse, stuntStep): the least that puts cars.json's Accel, Brake and
	// boost down on the flat (racecar and tank within 2 %; 1.5 left the
	// racecar's boost at 85 %). The buggy stays 7 % short whatever it is: its
	// soft springs squat it nose-up under power and push back along its up
	// (tk_8ad880cc).
	carLongGrip  = 1.75
	carAirPitchA = 6.0 // rad/s²: air control (the wheels' spin: throttle nose up, brake down)
	carAirYawA   = 2.0 // rad/s²: the steering in the air
	carAirRollA  = 5.0 // rad/s²: the steering with the handbrake held
	carAirRate   = 2.5 // rad/s: air control pushes no faster than this
	carHoverYaw  = 6.0 // per second: the hover's (and an airborne car's) yaw follows the steering
	carFlipUp    = 0.3 // up's height: under it the car lies on its roof or side
	carFlipSpeed = 3.0 // m/s: ... and stopped (a car on a loop's ceiling at speed isn't)
	CarFlipWreck = 1.5 // s on its roof or side, stopped: wrecked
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
// t = 2 (u x v), the result v + w t + u x t (u = q's vector part, w its
// scalar), written out in scalars: the same operations in the same order as
// with vCross/vScale, without four arrays a call in JS (tk_e6e1b1f1).
func QRot(q [4]float64, v Vec3) Vec3 {
	t0 := float64((float64(q[2]*v[2]) - float64(q[3]*v[1])) * 2)
	t1 := float64((float64(q[3]*v[0]) - float64(q[1]*v[2])) * 2)
	t2 := float64((float64(q[1]*v[1]) - float64(q[2]*v[0])) * 2)
	ut0 := float64(q[2]*t2) - float64(q[3]*t1)
	ut1 := float64(q[3]*t0) - float64(q[1]*t2)
	ut2 := float64(q[1]*t1) - float64(q[2]*t0)
	return Vec3{v[0] + float64(q[0]*t0) + ut0, v[1] + float64(q[0]*t1) + ut1, v[2] + float64(q[0]*t2) + ut2}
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

// stepCarStunt is StepCar (every map): carSub sub-steps of the rigid body.
func (w *World) stepCarStunt(sp *CarSpec, c *Car, in CarInput, dt float64) {
	if c.Q[0] == 0 && c.Q[1] == 0 && c.Q[2] == 0 && c.Q[3] == 0 {
		c.Q = QuatYPR(c.Yaw, c.Pitch, c.Roll)
	}
	h := dt / carSub
	w.carNear(sp, c, dt)
	for i := range carSub {
		w.st = w.T + float64(float64(i+1)*h) // the movers' clock at the sub-step's end (carried zones), as a body's step
		if len(w.Movers) > 0 {
			w.carMovers(sp, c, w.T+float64(float64(i)*h), w.st) // standing on one: carried (carmovers.go)
		}
		w.carH = h
		w.stuntStep(sp, c, in, h)
	}
	w.dyn, w.cur = w.dyn[:0], w.cur[:0]
	w.clearNear()
	carAngles(c)
	_, up, _ := CarAxes(c)
	c.YawVel = vDot(c.W, up)
	if up[1] < carFlipUp && vLen(c.Vel) < carFlipSpeed {
		c.Flip += dt
	} else {
		c.Flip = 0
	}
}

// carNear sets the trees' near caches (spatial.SetNear) to a box round the
// car that holds what its sub-steps ask for (its wheels' rays, its body's
// points) unless it moves farther than at its speed plus carNearSlack in
// the step: one walk of each tree a step, not one per ray and point
// (tk_e0f5da32). Exact either way: a query outside the box walks the tree.
func (w *World) carNear(sp *CarSpec, c *Car, dt float64) {
	if w.BoxTree == nil && w.HullTree == nil {
		return
	}
	// Every point a query reaches, from c.Pos in any orientation: within the
	// sum of its offsets along the car's axes (each axis a unit vector).
	lift := float64(math.Max(0, float64(sp.Size[2]/2)-float64(sp.Wheelbase/2)) * carApproach)
	r := float64(sp.Size[0]/2) + float64(sp.Size[2]/2) + float64(sp.Wheelbase/2) + float64(sp.Track/2) + sp.Ride + sp.Size[1] + lift + sp.Travel + carProbeUp + carSag(sp, w.carGrav())
	r += float64(vLen(c.Vel)*dt) + carNearSlack
	p := c.Pos
	if w.BoxTree != nil {
		w.BoxTree.SetNear(p[0]-r, p[1]-r, p[2]-r, p[0]+r, p[1]+r, p[2]+r)
	}
	if w.HullTree != nil {
		w.HullTree.SetNear(p[0]-r, p[1]-r, p[2]-r, p[0]+r, p[1]+r, p[2]+r)
	}
}

// clearNear drops the trees' near caches (carNear's).
func (w *World) clearNear() {
	if w.BoxTree != nil {
		w.BoxTree.ClearNear()
	}
	if w.HullTree != nil {
		w.HullTree.ClearNear()
	}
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

// carRigid is a car's mass and inertia (a box of its size: about its right,
// up and aft axes) and its orientation for the step.
type carRigid struct {
	m          float64
	ix, iy, iz float64
	q          [4]float64
	// Scratch for the in-place helpers (tk_6f02814a: no new arrays per
	// contact in the client's JS): t1, t2 inv/meff/impulse/gyro's; up, r,
	// vp, j stuntHitWith's.
	t1, t2, up, r, vp, j Vec3
}

func carRigidOf(sp *CarSpec, c *Car) carRigid {
	m := sp.Mass
	k := float64(m / 12)
	if sp.Inertia > 0 {
		k = float64(k * sp.Inertia)
	}
	w, h, l := sp.Size[0], sp.Size[1], sp.Size[2]
	return carRigid{m: m, ix: float64(k * float64(float64(h*h)+float64(l*l))), iy: float64(k * float64(float64(w*w)+float64(l*l))), iz: float64(k * float64(float64(w*w)+float64(h*h))), q: c.Q}
}

// rigidOf is carRigidOf into the World's one (its scratch kept: no new
// arrays per sub-step in the client's JS; tk_6f02814a).
func (w *World) rigidOf(sp *CarSpec, c *Car) *carRigid {
	b := &w.rig
	m := sp.Mass
	k := float64(m / 12)
	if sp.Inertia > 0 {
		k = float64(k * sp.Inertia)
	}
	wd, h, l := sp.Size[0], sp.Size[1], sp.Size[2]
	b.m, b.ix, b.iy, b.iz = m, float64(k*float64(float64(h*h)+float64(l*l))), float64(k*float64(float64(wd*wd)+float64(l*l))), float64(k*float64(float64(wd*wd)+float64(h*h)))
	b.q[0], b.q[1], b.q[2], b.q[3] = c.Q[0], c.Q[1], c.Q[2], c.Q[3]
	return b
}

// inv is the inverse inertia applied to a world vector (a torque or an
// angular impulse): into the body's axes, divided, back.
func (b *carRigid) inv(v Vec3) Vec3 {
	var out Vec3
	b.invTo(&out, v)
	return out
}

// invTo sets dst to inv(v) (dst may be v).
func (b *carRigid) invTo(dst *Vec3, v Vec3) {
	qRotS(dst, b.q[0], -b.q[1], -b.q[2], -b.q[3], v[0], v[1], v[2])
	lx, ly, lz := dst[0]/b.ix, dst[1]/b.iy, dst[2]/b.iz
	qRotS(dst, b.q[0], b.q[1], b.q[2], b.q[3], lx, ly, lz)
}

// gyro is W x (I W): the torque-free turn of a spinning body (world).
func (b *carRigid) gyro(wv Vec3) Vec3 {
	var out Vec3
	b.gyroTo(&out, wv)
	return out
}

// gyroTo sets dst to gyro(wv) (dst may not be wv).
func (b *carRigid) gyroTo(dst *Vec3, wv Vec3) {
	qRotS(dst, b.q[0], -b.q[1], -b.q[2], -b.q[3], wv[0], wv[1], wv[2])
	lx, ly, lz := float64(dst[0]*b.ix), float64(dst[1]*b.iy), float64(dst[2]*b.iz)
	qRotS(dst, b.q[0], b.q[1], b.q[2], b.q[3], lx, ly, lz)
	vCrossTo(dst, wv, *dst)
}

// impulse applies impulse j at r (from the centre of mass) to car c.
func (b *carRigid) impulse(c *Car, r, j Vec3) {
	vAddTo(&c.Vel, c.Vel, j, 1/b.m)
	vCrossTo(&b.t1, r, j)
	b.invTo(&b.t1, b.t1)
	vAddTo(&c.W, c.W, b.t1, 1)
}

// meff is the car's mass as felt at r along unit d (an impulse along d at r
// changes the speed there along d by impulse / meff).
func (b *carRigid) meff(r, d Vec3) float64 {
	vCrossTo(&b.t1, r, d)
	b.invTo(&b.t2, b.t1)
	return 1 / (1/b.m + vDot(b.t1, b.t2))
}

// carWheel is one wheel's contact this sub-step.
type carWheel struct {
	on   bool
	p, n Vec3    // the contact point and the surface's normal
	r    Vec3    // p from the centre of mass
	load float64 // N: the spring's push (the normal load)
}

// carSpring is the wheels' spring rate (N/m each) and their damping (N·s/m).
func carSpring(sp *CarSpec) (float64, float64) {
	om := float64(2 * math.Pi * sp.Freq)
	k := float64(float64(sp.Mass/4) * float64(om*om))
	return k, float64(float64(2*sp.Damping) * math.Sqrt(float64(k*float64(sp.Mass/4))))
}

// carSag is how far the springs are compressed standing under gravity g
// (m/s²: World.carGrav): the wheels hang this far under Pos fully out, so a
// standing car's Pos is on the ground.
func carSag(sp *CarSpec, g float64) float64 {
	om := float64(2 * math.Pi * sp.Freq)
	return g / float64(om*om)
}

// carGrav is the gravity a car falls by: its own CarGrav (a bit lighter than
// a player's: longer jumps) scaled with the environment's (GravK).
func (w *World) carGrav() float64 { return float64(CarGrav * w.GravK()) }

// carZoneG is the gravity zone's scale at car c's centre of mass (com; 1
// outside every zone): the Moon's, a ship's cabin's, space's 0, as a body's
// (zoneAt). tk_bae47ca7.
func (w *World) carZoneG(com Vec3) float64 {
	if len(w.Zones) == 0 {
		return 1
	}
	i := w.zoneAt(com[0], com[1], com[2])
	if i < 0 {
		return 1
	}
	return w.Zones[i].G
}

// stuntStep is one sub-step: the wheels' springs, gravity, aero and air
// control as forces; then the tyres as impulses; the move; the body's
// contacts as impulses.
// carProbe is where one wheel's (or the cushion corner's) probe met the
// ground this sub-step (stuntStep): its start, how far down, the normal and
// the boost of what it met.
type carProbe struct {
	on  bool
	o   Vec3
	t   float64
	n   Vec3
	bst float64
}

func (w *World) stuntStep(sp *CarSpec, c *Car, in CarInput, h float64) {
	thr, top, acc, turnRate, tyres, slipping := carControl(sp, c, in, h)
	hover, tracks := sp.Drive == DriveHover, sp.Drive == DriveTracks
	b := w.rigidOf(sp, c)
	cs := &w.cs
	carAxesTo(c, &cs.srt, &cs.sup, &cs.sfw)
	comY := float64(sp.Size[1] * carComY)
	vAddTo(&cs.com, c.Pos, cs.sup, comY)
	k, damp := carSpring(sp)
	cg := w.carGrav()
	sag := carSag(sp, cg)
	top0 := sp.Travel + carProbeUp
	reach := top0 + sag
	vScaleTo(&cs.down, cs.sup, -1)
	fl, fr := float64(sp.Wheelbase/2), float64(sp.Track/2)
	// In the water (the rules the heightfield car had, kept: tk_8ad880cc): the wheels or tracks
	// in it drive at a share of the engine and drag, it sinks slowly (its
	// gravity a share); the hover floats on it (its cushion over the surface).
	wt := w.waterTop(c.Pos[0], c.Pos[1]+0.05, c.Pos[2])
	wet := !hover && wt > -1e300 && wt > c.Pos[1]
	c.Wet = wet
	if wet {
		acc = float64(acc * carWaterEngine)
	}
	// Gravity, aero drag and downforce.
	// The gravity: the environment's, times the zone's at its centre of mass
	// (the springs' sag stays the environment's: no jump in ride height at a
	// zone's edge).
	zg := float64(cg * w.carZoneG(cs.com))
	grav := zg
	if wet {
		grav = float64(zg * carWaterGrav)
	}
	cs.force[0], cs.force[1], cs.force[2] = 0, -float64(grav*b.m), 0
	v2 := vDot(c.Vel, c.Vel)
	vAddTo(&cs.force, cs.force, cs.sup, -float64(float64(b.m*sp.Downforce)*v2))
	cs.torque[0], cs.torque[1], cs.torque[2] = 0, 0, 0
	// The springs.
	wh := &cs.wh
	for i := range 4 {
		wh[i].on = false
	}
	cnt := 0
	load, boost := 0.0, 0.0
	cs.bn[0], cs.bn[1], cs.bn[2] = 0, 0, 0 // the wheels' ground normals, summed
	c.Contact = 0
	// The probes first (where each wheel, or the cushion's corner, meets the
	// ground), then the springs: a hovercraft's cushion is one plenum, and
	// where the skirt is off the ground it leaks, so each corner holds the
	// share of the cushion over ground (all four: as a wheel's spring). Off a
	// kicker's lip its rear no longer kicks its tail up as the nose goes over
	// (it dived; tk_e452fc90).
	probe := &cs.probe
	for i := range 4 {
		probe[i].on = false
	}
	over := 0
	for i := range 4 {
		a, s := fl, -fr
		if i == 1 || i == 3 {
			s = fr
		}
		if i >= 2 {
			a = -fl
		}
		vAddTo(&cs.o, c.Pos, cs.sfw, a)
		vAddTo(&cs.o, cs.o, cs.srt, s)
		vAddTo(&cs.o, cs.o, cs.sup, top0)
		c.Comp[i] = 0
		t, n, _, bst, ok := w.stuntRay(cs.o, cs.down, reach)
		if hover && len(w.Water) > 0 { // the cushion holds over water as over ground
			if tw, on := w.waterRay(cs.o, cs.down, reach); on && (!ok || tw < t) {
				t, n, bst, ok = tw, Vec3{0, 1, 0}, 0, true
			}
		}
		// A face nearly along the car's up (a road's end, a box's side, seen
		// from a wheel just past an edge) is no ground.
		if !ok || vDot(n, cs.sup) < carProbeFace {
			continue
		}
		pr := &probe[i]
		pr.on, pr.t, pr.bst = true, t, bst
		vSet(&pr.o, cs.o)
		vSet(&pr.n, n)
		over++
	}
	plenum := 1.0
	if hover && over < 4 {
		plenum = float64(over) / 4
	}
	for i := range 4 {
		if !probe[i].on {
			continue
		}
		pr := &probe[i]
		t, bst := pr.t, pr.bst
		x := reach - t // compressed from fully out
		vAddTo(&cs.p, pr.o, cs.down, t)
		cs.r[0], cs.r[1], cs.r[2] = cs.p[0]-cs.com[0], cs.p[1]-cs.com[1], cs.p[2]-cs.com[2]
		vCrossTo(&cs.vp, c.W, cs.r)
		vAddTo(&cs.vp, c.Vel, cs.vp, 1)
		f := float64(k*x) - float64(damp*vDot(cs.vp, cs.sup))
		if x > sp.Travel {
			f += float64(float64(carBump*k) * float64(x-sp.Travel))
		}
		f = math.Max(0, float64(f*plenum))
		wh[i].on, wh[i].load = true, f
		vSet(&wh[i].p, cs.p)
		vSet(&wh[i].n, pr.n)
		vSet(&wh[i].r, cs.r)
		c.Contact |= 1 << i
		c.Comp[i] = math.Min(1, x/sp.Travel)
		vAddTo(&cs.force, cs.force, cs.sup, f)
		vScaleTo(&cs.tmp, cs.sup, f)
		vCrossTo(&cs.tmp, cs.r, cs.tmp)
		vAddTo(&cs.torque, cs.torque, cs.tmp, 1)
		cnt++
		load += f
		if bst < 0 { // a capped pad: its own speed
			boost = math.Max(boost, -bst)
		} else if bst > 0 {
			boost = math.Max(boost, math.Max(bst, top+CarPadOver))
		}
		vAddTo(&cs.bn, cs.bn, pr.n, 1)
	}
	c.OnGround = cnt > 0
	// A boost pad under a wheel sets the pad's boost going (Car.Pad, PadV: the
	// pad's speed or the car's top + CarPadOver if more; a capped pad's own):
	// for CarPadTime, refreshed while on it and by the next pad, the car is
	// pushed along its way over the ground (the surface's plane; wheels down
	// only: in the air the clock runs on) up to PadV, fading over the last
	// carBoostFade under it and over the boost's last carPadFade.
	if boost > 0 {
		c.Pad, c.PadV = CarPadTime, boost
	}
	if c.Pad > 0 {
		if cnt > 0 {
			vScaleTo(&cs.nn, cs.bn, 1/vLen(cs.bn))
			vAddTo(&cs.ff, cs.sfw, cs.nn, -vDot(cs.sfw, cs.nn))
			if l := vLen(cs.ff); l > 1e-6 {
				vScaleTo(&cs.ff, cs.ff, 1/l)
				if vf := vDot(c.Vel, cs.ff); vf < c.PadV {
					a := float64(float64(carBoostA*clamp01((c.PadV-vf)/carBoostFade)) * clamp01(c.Pad/carPadFade))
					vAddTo(&cs.force, cs.force, cs.ff, float64(b.m*a))
				}
			}
		}
		c.Pad = math.Max(0, c.Pad-h)
		if c.Pad == 0 {
			c.PadV = 0
		}
	}
	c.Hold = load / b.m
	// Air control: torques, capped: no faster than carAirRate about each axis,
	// and none while the spin's energy is past that about the hardest axis (an
	// odd box precesses: spin moves between axes, so per-axis caps alone leak).
	wp, wy, wr := vDot(c.W, cs.srt), vDot(c.W, cs.sup), vDot(c.W, cs.sfw)
	spin := float64(float64(b.ix*wp)*wp) + float64(float64(b.iy*wy)*wy) + float64(float64(b.iz*wr)*wr)
	if cnt == 0 && spin < float64(float64(math.Max(b.ix, math.Max(b.iy, b.iz))*carAirRate)*carAirRate) {
		ap, ay, ar := float64(carAirPitchA*thr), -float64(carAirYawA*c.Steer), 0.0
		if in.Handbrake {
			ay, ar = 0, float64(carAirRollA*c.Steer)
		}
		vAddTo(&cs.torque, cs.torque, cs.srt, float64(b.ix*carAirCap(ap, wp)))
		vAddTo(&cs.torque, cs.torque, cs.sup, float64(b.iy*carAirCap(ay, wy)))
		vAddTo(&cs.torque, cs.torque, cs.sfw, float64(b.iz*carAirCap(ar, wr)))
	}
	// The forces: semi-implicit Euler (the speeds first, the move with them).
	vAddTo(&c.Vel, c.Vel, cs.force, h/b.m)
	b.gyroTo(&cs.tmp, c.W)
	vAddTo(&cs.tmp, cs.torque, cs.tmp, -1)
	b.invTo(&cs.tmp, cs.tmp)
	vAddTo(&c.W, c.W, cs.tmp, h)
	// The tyres, wheel by wheel: the engine or brakes along each, the grip
	// across, inside the friction circle of its load.
	vf := vDot(c.Vel, cs.sfw)
	mu := float64(sp.Mu * float64(1+float64(CarTyreGrip*tyres)))
	if slipping {
		mu = float64(mu * carSlipGrip)
	}
	delta := 0.0
	if !hover {
		delta = float64(c.Steer * carAtan(float64(turnRate*sp.Wheelbase)/math.Max(math.Abs(vf), sp.TurnFull)))
		if tracks { // four-wheel steering: the tracks' skid, the rear half the other way
			delta = float64(delta * 0.5)
		}
	}
	sd, cd := sinCos(delta)
	// The engine shared by the driven wheels on the ground, the brakes and the
	// rolling by the wheels on the ground (the handbrake by the rear ones),
	// each by its load (as a brake balance does: a wheel lifting under a bump
	// or unloading under braking doesn't keep a share it can't put down):
	// together what cars.json says, however many touch.
	dLoad, rLoad := 0.0, 0.0
	for i := range 4 {
		if wh[i].on && (i >= 2 || tracks) {
			dLoad += wh[i].load
		}
		if wh[i].on && i >= 2 {
			rLoad += wh[i].load
		}
	}
	// An axle at a time: both its wheels work out their push from the same
	// state, then both apply (one after the other, the right wheel would
	// react to the left's: a pull to one side under power). Each takes its
	// part of the slip to cancel (both on the ground: half each).
	imp := &cs.imp
	for i := range 4 {
		imp[i][0], imp[i][1], imp[i][2] = 0, 0, 0
	}
	for i := range 4 {
		if i == 2 { // the front axle's pushes, before the rear works out its own
			for j := range 2 {
				if wh[j].on && !hover {
					b.impulse(c, wh[j].r, imp[j])
				}
			}
		}
		if !wh[i].on || hover {
			continue
		}
		pair := 1.0
		if wh[i^1].on {
			pair = 2
		}
		rear := i >= 2
		pivot := tracks && thr == 0 && c.Steer != 0 && math.Abs(vf) < carPivotV // the tracks driven opposite ways, skidding sideways
		d := &cs.d
		vSet(d, cs.sfw)
		if pivot {
		} else if !rear {
			vScaleTo(d, cs.sfw, cd)
			vAddTo(d, *d, cs.srt, sd)
		} else if tracks {
			vScaleTo(d, cs.sfw, cd)
			vAddTo(d, *d, cs.srt, -sd)
		}
		n := &wh[i].n
		ft, st := &cs.ft, &cs.st
		vAddTo(ft, *d, *n, -vDot(*n, *d))
		if l := vLen(*ft); l > 1e-9 {
			vScaleTo(ft, *ft, 1/l)
		} else {
			continue
		}
		vCrossTo(st, *ft, *n)
		vCrossTo(&cs.vp, c.W, wh[i].r)
		vAddTo(&cs.vp, c.Vel, cs.vp, 1)
		vl, vs := vDot(cs.vp, *ft), vDot(cs.vp, *st)
		ml, ms := b.meff(wh[i].r, *ft)/pair, b.meff(wh[i].r, *st)/pair
		js := -float64(vs * ms)
		jl := 0.0
		pushes := rear || tracks
		lim := 0.0 // the most the brakes or the rolling take (both ways, never past a stop)
		switch {
		case pivot: // towards a yaw at its turn rate
			wt := vDot(vCross(vScale(cs.sup, -float64(c.Steer*turnRate)), wh[i].r), *ft)
			piv := float64(float64(float64(mu*wh[i].load)*carLongGrip) * h) // up to the track's grip (the ellipse below)
			jl = math.Max(-piv, math.Min(piv, float64((wt-vl)*ml)))
		case in.Handbrake && rear:
			lim = float64(float64(float64(b.m*sp.Brake)*carHandLock)*h) * share(wh[i].load, rLoad)
		case thr > 0 && vf < -carCrawl, thr < 0 && vf > carCrawl:
			lim = float64(float64(float64(b.m*sp.Brake)*math.Abs(thr))*h) * share(wh[i].load, load)
		case thr > 0 && vl < top && pushes: // the engine, fading out as the wheel rolls at the top speed
			jl = float64(float64(float64(b.m*acc)*thr)*float64(clamp01((top-vl)/float64(top*carFade))*h)) * share(wh[i].load, dLoad)
		case thr < 0 && -vl < sp.Reverse && pushes:
			jl = -float64(float64(float64(b.m*acc)*-thr)*float64(clamp01((sp.Reverse+vl)/float64(sp.Reverse*carFade))*h)) * share(wh[i].load, dLoad)
		case thr == 0, thr > 0 && vl >= top, thr < 0 && -vl >= sp.Reverse: // rolling (and the drag past the top speed)
			lim = float64(float64(b.m*float64(float64(sp.Drag*math.Abs(vf))+carCoast))*h) * share(wh[i].load, load)
		}
		if lim > 0 {
			jl = math.Max(-lim, math.Min(lim, -float64(vl*ml)))
		}
		cap := float64(float64(mu*wh[i].load) * h)
		if in.Handbrake && rear {
			cap = float64(cap * carSlideMu)
		}
		// The friction ellipse: along the wheel it grips carLongGrip times as
		// hard as across it (the engine, the brakes and a boost get through as
		// cars.json says on the flat; cornering is the grip's own).
		capL, capS := float64(cap*carLongGrip), cap
		if pivot { // the tracks skid sideways
			capS = float64(cap * carSlideMu)
		}
		if pivot { // a skid: the sideways rub and the drive along each to its own
			jl, js = math.Max(-capL, math.Min(capL, jl)), math.Max(-capS, math.Min(capS, js))
		} else if e := float64(float64(jl/capL)*float64(jl/capL)) + float64(float64(js/capS)*float64(js/capS)); e > 1 && cap > 0 {
			r := math.Sqrt(e)
			jl, js = jl/r, js/r
		}
		vScaleTo(&imp[i], *ft, jl)
		vAddTo(&imp[i], imp[i], *st, js)
	}
	for j := 2; j < 4; j++ { // the rear axle's
		if wh[j].on && !hover {
			b.impulse(c, wh[j].r, imp[j])
		}
	}
	if hover && cnt > 0 { // the fans push it along, the side thrusters against the slide, the rudder turns it
		vAddTo(&cs.hv, cs.sfw, cs.sup, -vDot(cs.sup, cs.sfw))
		var ja float64
		switch {
		case thr > 0 && vf < top:
			ja = float64(float64(float64(b.m*acc)*thr) * float64(clamp01((top-vf)/float64(top*carFade))*h))
		case thr < 0 && vf > carCrawl:
			ja = -float64(float64(float64(b.m*sp.Brake)*-thr) * h)
		case thr < 0 && -vf < sp.Reverse:
			ja = -float64(float64(float64(b.m*acc)*-thr) * float64(clamp01((sp.Reverse+vf)/float64(sp.Reverse*carFade))*h))
		default: // the drag and the skirt's rub (as the wheels' rolling: to a stop, never past it)
			rub := carCoast
			if vf < 0 {
				rub = -carCoast
			}
			ja = -math.Max(-math.Abs(float64(vf*b.m)), math.Min(math.Abs(float64(vf*b.m)), float64(float64(b.m*float64(float64(sp.Drag*vf)+rub))*h)))
		}
		vAddTo(&c.Vel, c.Vel, cs.hv, ja/b.m)
		vs := vDot(c.Vel, cs.srt)
		// The skirt's little friction, and the side thrusters: they push off the
		// cushion (ground effect), so they hold as much as the cushion's load
		// (Thrust on the flat, where the load is g; little on a wall at a crawl).
		lat := float64(float64(mu*c.Hold) * h)
		if !in.Handbrake {
			lat += float64(float64(sp.Thrust*float64(c.Hold/math.Max(zg, 1e-9))) * h)
		}
		vAddTo(&c.Vel, c.Vel, cs.srt, -math.Max(-lat, math.Min(lat, vs)))
		wy := vDot(c.W, cs.sup)
		vAddTo(&c.W, c.W, cs.sup, float64(float64(-float64(c.Steer*turnRate)-wy)*math.Min(1, carHoverYaw*h)))
	}
	if wet { // the water's drag (across the ground, as the heightfield car had it), a slow sink
		kw := math.Max(0, 1-float64(carWaterDrag*h))
		c.Vel[0], c.Vel[2] = float64(c.Vel[0]*kw), float64(c.Vel[2]*kw)
		c.Vel[1] = math.Max(c.Vel[1], -carWaterSink)
	}
	// The move.
	vAddTo(&cs.com, cs.com, c.Vel, h)
	c.Q = qTurn(c.Q, c.W, h)
	qRot3(&cs.tmp, c.Q, 0, 1, 0) // CarAxes's up
	vAddTo(&c.Pos, cs.com, cs.tmp, -comY)
	w.stuntBody(sp, c)
}

// share is a wheel's part (its load l of the total) of what its axles
// share; none when none carries any load (no grip to put it down either).
func share(l, total float64) float64 {
	if total <= 0 {
		return 0
	}
	return l / total
}

// carAirCap is air control's angular acceleration a while the turn rate w
// about its axis is short of carAirRate that way (0 past it).
func carAirCap(a, w float64) float64 {
	if (a > 0 && w >= carAirRate) || (a < 0 && w <= -carAirRate) {
		return 0
	}
	return a
}

func clamp01(x float64) float64 { return math.Max(0, math.Min(1, x)) }

// stuntRay is the nearest road hull, box or wedge the ray o + t·d (d a unit
// direction) meets within maxT: the distance, its surface's normal, the
// road's curve there (K, 0 off a road), its boost pad (Hull.Boost, 0 none;
// negative: a capped pad's, Hull.BoostCap) and whether it met one.
func (w *World) stuntRay(o, d Vec3, maxT float64) (float64, Vec3, float64, float64, bool) {
	t, n, k, bst, ok := w.stuntRayMap(o, d, maxT)
	if len(w.cur) > 0 { // the movers' boxes (carmovers.go): ground too
		if tm, nm, hit := w.rayMovers(o, d, t); hit {
			return tm, nm, 0, 0, true
		}
	}
	return t, n, k, bst, ok
}

// stuntRayMap is stuntRay against the map alone (its boxes and hulls).
func (w *World) stuntRayMap(o, d Vec3, maxT float64) (float64, Vec3, float64, float64, bool) {
	t, bi, n := w.rayBoxes(o, d, maxT)
	best, bn, bk, bb, ok := maxT, n, 0.0, 0.0, bi >= 0
	if ok {
		best = t
	}
	if w.HullTree == nil {
		return best, bn, bk, bb, ok
	}
	e := vAdd(o, d, maxT)
	slo := road.Vec3{math.Min(o[0], e[0]), math.Min(o[1], e[1]), math.Min(o[2], e[2])}
	shi := road.Vec3{math.Max(o[0], e[0]), math.Max(o[1], e[1]), math.Max(o[2], e[2])}
	// The hulls the road grid offered for the segment's x, z (its cells), in
	// 3D: the tree's candidates, each checked against those cells (exact).
	x0, x1, z0, z1 := w.Grid.CellSpan(slo, shi)
	nn := w.HullTree.Overlap(slo, shi)
	for k := 0; k < nn; k++ {
		hl := &w.Hulls[w.HullTree.Buf[k]]
		if !road.InCells(hl, x0, x1, z0, z1) {
			continue
		}
		if !road.InBounds(hl, slo, shi) { // the ray's segment misses its bounds: no hit (the loop's stacked hulls, tk_20e0417d)
			continue
		}
		if th, f, hit := road.RayHull(hl, o, d, best); hit && (!ok || th < best) {
			pl := hl.P[f]
			best, bn, bk, bb, ok = th, Vec3{pl[0], pl[1], pl[2]}, hl.K, hl.Boost, true
			if hl.BoostCap {
				bb = -hl.Boost
			}
		}
	}
	return best, bn, bk, bb, ok
}

// stuntBody bounces the car's body off the hulls, the boxes and the other
// cars: the body is its box (sp.Size, its floor sp.Ride over the wheels'
// contact; past the axles the floor's ends rise at carApproach: a low car's
// overhangs clear a loop's curve), touching by twelve points (the corners and
// the long edges' middles: it lies flat on its roof or side, it rocks on a
// crest). Each point
// inside a solid is pushed out of it and an impulse there takes its speed
// into it away (a little bounce, some friction along it).
func (w *World) stuntBody(sp *CarSpec, c *Car) {
	b := w.rigidOf(sp, c)
	hw, hl := float64(sp.Size[0]/2), float64(sp.Size[2]/2)
	comY := float64(sp.Size[1] * carComY)
	lift := float64(math.Max(0, hl-float64(sp.Wheelbase/2)) * carApproach) // the floor's ends over its middle
	// The movers' boxes first, all twelve points, then the map's: a mover
	// shoves the car up to a wall, never into it (carmovers.go).
	passes := 1
	if len(w.cur) > 0 {
		passes = 2
	}
	for pass := range passes {
		w.carMv = passes == 2 && pass == 0
		w.bodyPairs(sp, c, b, hw, hl, lift, comY)
	}
	w.carMv = false
	w.stuntCars(sp, c, b, comY)
}

// bodyPairs pushes car c's twelve body points out of what they are in
// (bodyPoint), a mirrored pair at a time.
func (w *World) bodyPairs(sp *CarSpec, c *Car, b *carRigid, hw, hl, lift, comY float64) {
	cs := &w.cs
	for k0 := 0; k0 < 12; k0 += 2 {
		vSet(&cs.p0, c.Pos)
		vSet(&cs.v0, c.Vel)
		vSet(&cs.w0, c.W)
		hit0, hit1 := false, false
		for s := range 2 {
			vSet(&c.Pos, cs.p0)
			vSet(&c.Vel, cs.v0)
			vSet(&c.W, cs.w0)
			w.bodyPoint(sp, c, b, k0+s, hw, hl, lift, comY)
			dp, dv, dw := &cs.dp0, &cs.dv0, &cs.dw0
			if s == 1 {
				dp, dv, dw = &cs.dp1, &cs.dv1, &cs.dw1
			}
			vAddTo(dp, c.Pos, cs.p0, -1)
			vAddTo(dv, c.Vel, cs.v0, -1)
			vAddTo(dw, c.W, cs.w0, -1)
			hit := dp[0] != 0 || dp[1] != 0 || dp[2] != 0 // a push moved it
			if s == 0 {
				hit0 = hit
			} else {
				hit1 = hit
			}
		}
		// Both: the mean of the two (each worked out alone as if it took the
		// whole contact; the two share it, as an axle's wheels share their
		// slip). One: its own.
		k := 1.0
		if hit0 && hit1 {
			k = 0.5
		}
		vAddTo(&cs.dp0, cs.dp0, cs.dp1, 1)
		vAddTo(&c.Pos, cs.p0, cs.dp0, k)
		vAddTo(&cs.dv0, cs.dv0, cs.dv1, 1)
		vAddTo(&c.Vel, cs.v0, cs.dv0, k)
		vAddTo(&cs.dw0, cs.dw0, cs.dw1, 1)
		vAddTo(&c.W, cs.w0, cs.dw0, k)
	}
}

// bodyPoint pushes the car out of the hulls and boxes its body's point k
// (stuntBody's twelve) is in.
func (w *World) bodyPoint(sp *CarSpec, c *Car, b *carRigid, k int, hw, hl, lift, comY float64) {
	cs := &w.cs
	carAxesTo(c, &cs.rt, &cs.up, &cs.fw)
	sx, sy, sz := hw, float64(sp.Ride+lift), hl
	if k&1 == 1 {
		sx = -hw
	}
	if k&2 == 2 {
		sy = float64(sp.Ride + sp.Size[1])
	}
	switch k >> 2 {
	case 1:
		sz = -hl
	case 2:
		sz = 0
	}
	if k&2 == 0 && k>>2 == 2 {
		sy = sp.Ride
	}
	pt := &cs.pt
	vAddTo(pt, c.Pos, cs.rt, sx)
	vAddTo(pt, *pt, cs.up, sy)
	vAddTo(pt, *pt, cs.fw, sz)
	if w.carMv {
		w.bodyMovers(c, b, pt, comY, w.carH)
		return
	}
	w.bodyHulls(c, b, pt, comY)
	w.bodyBoxes(c, b, pt, comY)
}

// stuntCars bounces car c off the other cars (World.Cars, their discs): its
// own three discs (CarDiscs: the nose and tail too, which the body's points
// would slip past between two round discs) against theirs, as the classic
// car did. Pushed out and the speed into them taken away with a little
// bounce, no rub: the discs carry no speed (two cars leaning on each other
// at speed would brake each other as if one stood still; tk_e7ee5411).
func (w *World) stuntCars(sp *CarSpec, c *Car, b *carRigid, comY float64) {
	if len(w.Cars) == 0 {
		return
	}
	_, _, fw := CarAxes(c)
	fl := math.Sqrt(float64(fw[0]*fw[0]) + float64(fw[2]*fw[2]))
	if fl < 1e-6 { // nose straight up or down: no length on the ground
		return
	}
	hx, hz := fw[0]/fl, fw[2]/fl
	r := float64(sp.Size[0] / 2)
	off := math.Max(0, float64(sp.Size[2]/2)-r)
	for k := -1; k <= 1; k++ {
		o := float64(k) * off
		for i := range w.Cars {
			q := &w.Cars[i]
			y0, y1 := c.Pos[1], c.Pos[1]+sp.Size[1]
			if y1 <= q.Y0 || y0 >= q.Y1 {
				continue
			}
			cx, cz := c.Pos[0]+float64(hx*o), c.Pos[2]+float64(hz*o)
			dx, dz := cx-q.X, cz-q.Z
			d := math.Sqrt(float64(dx*dx) + float64(dz*dz))
			if d >= r+q.R {
				continue
			}
			n := Vec3{1, 0, 0}
			if d > 1e-9 {
				n = Vec3{dx / d, 0, dz / d}
			}
			// At our disc's edge towards theirs, at our centre of mass's
			// height: a push from the side, not a lever that rolls the car
			// up onto the other.
			pt := Vec3{cx - float64(n[0]*r), c.Pos[1] + comY, cz - float64(n[2]*r)}
			c.stuntHitWith(b, &pt, n, r+q.R-d, comY, carRestit, 0, Vec3{q.VX, 0, q.VZ}) // on their relative velocity: alongside at speed, a lean, no braking
		}
	}
}

// bodyHulls pushes body point pt out of the road hulls it is in, in hull
// order; it is the moved point. Each push moves the point, so the hulls are
// asked for again where it went: the later ones only, of the road grid's
// cell it began in (the hulls and the order of the scan over that cell).
func (w *World) bodyHulls(c *Car, b *carRigid, pt *Vec3, comY float64) {
	if w.HullTree == nil {
		return
	}
	x0, x1, z0, z1 := w.Grid.CellSpan(*pt, *pt) // the road grid's cell the point began in: its hulls only (exact)
	last := -1
	for {
		moved := false
		nn := w.HullTree.Overlap(*pt, *pt)
		for k := 0; k < nn; k++ {
			i := w.HullTree.Buf[k]
			if i <= last || !road.InCells(&w.Hulls[i], x0, x1, z0, z1) {
				continue
			}
			last = i
			if c.bodyHull(b, &w.Hulls[i], pt, comY) {
				moved = true
				break
			}
		}
		if !moved {
			return
		}
	}
}

// bodyHull pushes pt out of hull hh if it is inside (through the face it is
// least deep under): the point, and whether it was inside.
func (c *Car) bodyHull(b *carRigid, hh *road.Hull, pt *Vec3, comY float64) bool {
	if !road.InBounds(hh, *pt, *pt) { // inside a hull is inside its bounds: the loop's stacked hulls skipped cheaply (tk_20e0417d)
		return false
	}
	best, bq := math.Inf(-1), -1
	for q := range hh.P {
		pl := &hh.P[q] // read in place: no copy per plane (tk_e6e1b1f1)
		if dd := float64(pl[0]*pt[0]) + float64(pl[1]*pt[1]) + float64(pl[2]*pt[2]) - pl[3]; dd > best {
			best, bq = dd, q
		}
	}
	if best >= 0 {
		return false
	}
	bn := Vec3{0, 0, 0}
	if bq >= 0 {
		pl := &hh.P[bq]
		bn = Vec3{pl[0], pl[1], pl[2]}
	}
	c.stuntHit(b, pt, bn, -best, comY)
	return true
}

// bodyBoxes is bodyHulls for the static boxes (each one pt is inside, by
// its nearest face: boxDist). *pt is moved in place.
func (w *World) bodyBoxes(c *Car, b *carRigid, pt *Vec3, comY float64) {
	if w.BoxTree == nil {
		for i := range w.Boxes {
			c.bodyBox(b, &w.Boxes[i], pt, comY)
		}
		return
	}
	last := -1
	for {
		moved := false
		nn := w.BoxTree.Overlap(*pt, *pt)
		for k := 0; k < nn; k++ {
			i := w.BoxTree.Buf[k]
			if i <= last {
				continue
			}
			last = i
			if c.bodyBox(b, &w.Boxes[i], pt, comY) {
				moved = true
				break
			}
		}
		if !moved {
			return
		}
	}
}

func (c *Car) bodyBox(b *carRigid, bx *content.Box, pt *Vec3, comY float64) bool {
	if pt[0] < bx.Min[0] || pt[0] > bx.Max[0] || pt[1] < bx.Min[1] || pt[1] > bx.Max[1] || pt[2] < bx.Min[2] || pt[2] > bx.Max[2] {
		return false
	}
	if best, bn := boxDist(bx, *pt); best < 0 {
		c.stuntHit(b, pt, bn, -best, comY)
		return true
	}
	return false
}

// stuntHit moves the car (and its body point p0 with it) out by push along n
// and, where that point moves into n, gives it the impulse that stops that
// (carRestit bounces) with friction along the surface (carBodyMu); it is
// the moved point.
func (c *Car) stuntHit(b *carRigid, pt *Vec3, n Vec3, push, comY float64) {
	c.stuntHitWith(b, pt, n, push, comY, carRestit, carBodyMu, Vec3{})
}

// stuntHitWith is stuntHit with its bounce (restit), its rub (mu) and the
// velocity of what it hit (ov: another car's; zero: the map), the contact
// taken on the relative velocity.
func (c *Car) stuntHitWith(b *carRigid, pt *Vec3, n Vec3, push, comY, restit, mu float64, ov Vec3) {
	vAddTo(&c.Pos, c.Pos, n, push)
	vAddTo(pt, *pt, n, push)
	qRot3(&b.up, c.Q, 0, 1, 0)      // CarAxes's up
	vAddTo(&b.r, c.Pos, b.up, comY) // the centre of mass
	b.r[0], b.r[1], b.r[2] = pt[0]-b.r[0], pt[1]-b.r[1], pt[2]-b.r[2]
	// vp: relative to what it hit (ov: a car's velocity; the map: still)
	vCrossTo(&b.vp, c.W, b.r)
	vAddTo(&b.vp, c.Vel, b.vp, 1)
	vAddTo(&b.vp, b.vp, ov, -1)
	vn := vDot(b.vp, n)
	if vn >= 0 {
		return
	}
	j := -float64(float64(1+restit)*vn) * b.meff(b.r, n)
	vScaleTo(&b.j, n, j)
	b.impulse(c, b.r, b.j)
	vCrossTo(&b.vp, c.W, b.r)
	vAddTo(&b.vp, c.Vel, b.vp, 1)
	vAddTo(&b.vp, b.vp, ov, -1)
	vAddTo(&b.vp, b.vp, n, -vDot(b.vp, n)) // along the surface
	if l := vLen(b.vp); l > 1e-9 && mu > 0 {
		vScaleTo(&b.vp, b.vp, 1/l)
		jt := math.Min(float64(mu*j), float64(l*b.meff(b.r, b.vp)))
		vScaleTo(&b.j, b.vp, -jt)
		b.impulse(c, b.r, b.j)
	}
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

// carSeatStunt is CarSeatWorld for a car with an orientation.
func carSeatStunt(sp *CarSpec, c *Car) Vec3 {
	rt, up, fw := CarAxes(c)
	return vAdd(vAdd(vAdd(c.Pos, rt, sp.Seat[0]), up, sp.Seat[1]), fw, -sp.Seat[2])
}

// In place (tk_6f02814a): the vector helpers writing into dst, the same
// operations in the same order as vAdd, vCross, QRot (the same bits), for the
// car step's hot paths: no new array per call in the client's JS.

// vAddTo sets dst to a + b·k (vAdd); dst may be a or b.
func vAddTo(dst *Vec3, a, b Vec3, k float64) {
	x, y, z := a[0]+float64(b[0]*k), a[1]+float64(b[1]*k), a[2]+float64(b[2]*k)
	dst[0], dst[1], dst[2] = x, y, z
}

// vSet sets dst to a.
func vSet(dst *Vec3, a Vec3) {
	x, y, z := a[0], a[1], a[2]
	dst[0], dst[1], dst[2] = x, y, z
}

// vCrossTo sets dst to a × b (vCross); dst may be a or b.
func vCrossTo(dst *Vec3, a, b Vec3) {
	x, y, z := float64(a[1]*b[2])-float64(a[2]*b[1]), float64(a[2]*b[0])-float64(a[0]*b[2]), float64(a[0]*b[1])-float64(a[1]*b[0])
	dst[0], dst[1], dst[2] = x, y, z
}

// qRotTo sets dst to v rotated by q (QRot); dst may be v.
func qRotTo(dst *Vec3, q [4]float64, v Vec3) {
	qRot3(dst, q, v[0], v[1], v[2])
}

// qRot3 sets dst to (vx, vy, vz) rotated by q (QRot, the vector in scalars).
func qRot3(dst *Vec3, q [4]float64, vx, vy, vz float64) {
	qRotS(dst, q[0], q[1], q[2], q[3], vx, vy, vz)
}

// qRotS sets dst to (vx, vy, vz) rotated by the quaternion (q0, q1, q2, q3)
// (QRot, all in scalars).
func qRotS(dst *Vec3, q0, q1, q2, q3, vx, vy, vz float64) {
	t0 := float64((float64(q2*vz) - float64(q3*vy)) * 2)
	t1 := float64((float64(q3*vx) - float64(q1*vz)) * 2)
	t2 := float64((float64(q1*vy) - float64(q2*vx)) * 2)
	ut0 := float64(q2*t2) - float64(q3*t1)
	ut1 := float64(q3*t0) - float64(q1*t2)
	ut2 := float64(q1*t1) - float64(q2*t0)
	x, y, z := vx+float64(q0*t0)+ut0, vy+float64(q0*t1)+ut1, vz+float64(q0*t2)+ut2
	dst[0], dst[1], dst[2] = x, y, z
}

// vScaleTo sets dst to a·k (vScale); dst may be a.
func vScaleTo(dst *Vec3, a Vec3, k float64) {
	x, y, z := float64(a[0]*k), float64(a[1]*k), float64(a[2]*k)
	dst[0], dst[1], dst[2] = x, y, z
}

// carAxesTo sets rt, up, fw to car c's right, up and forward (CarAxes).
func carAxesTo(c *Car, rt, up, fw *Vec3) {
	qRot3(rt, c.Q, 1, 0, 0)
	qRot3(up, c.Q, 0, 1, 0)
	qRot3(fw, c.Q, 0, 0, -1)
}

// carScratch is the car step's scratch vectors (World.cs): written in place
// (vAddTo, qRotTo...), never a new array per call in the client's JS
// (tk_6f02814a). One World steps one car at a time.
type carScratch struct {
	p0, v0, w0, dp0, dv0, dw0, dp1, dv1, dw1 Vec3 // bodyPairs
	rt, up, fw, pt                           Vec3 // bodyPoint
	// stuntStep's
	srt, sup, sfw, com, down, force, torque, bn, o, p, r, vp, tmp, nn, ff, d, ft, st, hv Vec3
	wh                                                                                   [4]carWheel
	probe                                                                                [4]carProbe
	imp                                                                                  [4]Vec3
}
