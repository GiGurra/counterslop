package sim

import (
	"math"

	"github.com/gigurra/counterslop/internal/detmath"
)

// Cars (docs/racing.md): the vehicles of Slop n Roll Racing, stepped by their
// driver's commands (the driver's prediction runs this same code) or, with
// nobody at the wheel, with no input: they roll to a stop.
//
// A car is arcade physics, not a rigid body: Pos is the centre of its
// footprint where its wheels (or its air cushion) meet the ground, Yaw its
// heading (as a player's: 0 faces -z), Vel its velocity. On the ground it
// follows the ground's height under its four corners (Pitch and Roll are the
// tilt that gives); driving up a ramp gives it the slope's climb rate, so off
// the ramp's end it flies with it, under gravity, until it lands. The type's
// CarSpec (web/assets/cars.json) decides the rest:
//
//   - Drive "wheels": the throttle pushes along the heading up to TopSpeed
//     (reverse slower), pressing against the motion brakes; the steering turns
//     it at TurnRate, less at a crawl (a car can't turn standing); the tyres'
//     Grip takes the sideways speed away (it carves), the handbrake swaps it
//     for SlideGrip and brakes (it slides: drift).
//   - Drive "tracks": as wheels, but steering turns it at any speed, also on
//     the spot (a pivot by differential), and it grips hard.
//   - Drive "hover": no wheels: thrust along the heading, little Grip (it
//     drifts), the turn rate follows slowly (TurnK), and water is ground to it
//     (it floats over it). Wheels and tracks in water bog down instead.
//
// Walls: three discs (Width/2 radius) along its length, from StepUp over its
// ground to its Height, against the map's boxes: pushed out, the speed into
// the box taken away (like the boat's hull). A box or wedge top no higher than
// StepUp over it is ground, not wall (curbs, ramps). The other cars are the
// same discs (World.Cars, set per stepped car): pushed out of them.
const (
	CarGrav        = 20.0 // m/s²: a car falls (a bit lighter than a player's 22: longer jumps)
	carStepUp      = 0.6  // m: a box or wedge top this far over the car's ground is driven onto
	carSnapDown    = 0.08 // m: on the ground it follows the ground down this far per step, plus the speed's share
	carCrawl       = 0.5  // m/s: slower than this counts as stopped (brake vs reverse)
	carAirTurn     = 0.25 // of the turn rate in the air
	carAirDrag     = 0.02 // per second, in the air
	carTilt        = 8.0  // per second: the drawn tilt follows the ground
	carWaterDrag   = 2.5  // per second: wheels or tracks in water
	carWaterGrav   = 0.3  // of gravity, sinking in water
	carWaterEngine = 0.3  // of the engine, wheels or tracks in water
	carWaterSink   = 2.0  // m/s: the fastest it sinks
	carSteerK      = 8.0  // per second: the steering follows the input
	// A wall scrape: nosed into a wall the car turns along it at this rate
	// (rad/s), towards the side it steers (else the side it points), so it
	// slides off instead of sticking; only an impact faster than carImpact
	// (m/s into the wall) damps its turn (a scrape keeps the steering).
	carWallAlign = 3.0
	carImpact    = 3.0
	// Boost (Shift, phase 3): full throttle with this much more acceleration
	// and top speed while the tank (Car.Boost, seconds) lasts.
	CarBoostAccel = 1.8
	CarBoostTop   = 1.25
	// Slip (spikes, an oil slick: Car.Slip seconds left): the tyres keep this
	// share of their grip and the steering wobbles (carSlipWobble rad/s, by
	// carSlipSteer). The hover never slips.
	carSlipGrip   = 0.12
	carSlipSteer  = 0.7
	carSlipWobble = 11.0
	// Upgrades (the race shop, per tier; Car.Engine, Car.Tyres): the engine
	// adds acceleration and a little top speed, the tyres grip and turn rate
	// (not the hover's: it has none).
	CarEngineAccel = 0.12
	CarEngineTop   = 0.02
	CarTyreGrip    = 0.15
	CarTyreTurn    = 0.05
)

// Drive types (CarSpec.Drive).
const (
	DriveWheels = "wheels"
	DriveTracks = "tracks"
	DriveHover  = "hover"
)

// CarSpec is one car type (web/assets/cars.json; the client passes the same
// JSON object, its keys are the fields' JS names).
type CarSpec struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Tier      int        `json:"tier"`
	Price     int        `json:"price"`
	Drive     string     `json:"drive"`     // wheels, tracks or hover
	Mass      float64    `json:"mass"`      // kg (rams, phase 3)
	TopSpeed  float64    `json:"topSpeed"`  // m/s ahead
	Reverse   float64    `json:"reverse"`   // m/s astern
	Accel     float64    `json:"accel"`     // m/s² ahead
	Brake     float64    `json:"brake"`     // m/s² braking (and the handbrake's 0.6 of it)
	Drag      float64    `json:"drag"`      // per second, coasting (plus a constant rolling resistance)
	Grip      float64    `json:"grip"`      // per second: the sideways speed taken away
	SlideGrip float64    `json:"slideGrip"` // the same with the handbrake on
	Thrust    float64    `json:"thrust"`    // m/s²: side thrusters push against the sideways slide (the hover's grip; off with the handbrake)
	TurnRate  float64    `json:"turnRate"`  // rad/s, full lock at speed
	Downforce float64    `json:"downforce"` // per m: on a road (carstunt.go) the aero presses it down along its up by Downforce·v² m/s²
	Mu        float64    `json:"mu"`        // on a road: the tyres' friction coefficient (a wheel pushes at most Mu times its load)
	Freq      float64    `json:"freq"`      // Hz: on a road, the suspension's natural frequency (its springs; a standing car sags g/(2πf)²)
	Damping   float64    `json:"damping"`   // on a road: the suspension's damping ratio
	Inertia   float64    `json:"inertia"`   // on a road: the body's inertia over a solid box of its size (0: 1)
	TurnFull  float64    `json:"turnFull"`  // m/s: wheels turn fully from this speed up
	TurnK     float64    `json:"turnK"`     // per second: the turn rate follows the steering
	HP        int        `json:"hp"`        // the car's own health
	Size      [3]float64 `json:"size"`      // width, height, length (m): the hitbox and the walls' discs
	Wheelbase float64    `json:"wheelbase"` // m, front to rear axle (the ground probes)
	Track     float64    `json:"track"`     // m, left to right wheel
	Ride      float64    `json:"ride"`      // m: the body's floor over the ground (drawn; the hover's cushion)
	Travel    float64    `json:"travel"`    // m: suspension travel (drawn: Comp)
	Seat      [3]float64 `json:"seat"`      // the driver's feet in the car's frame (x right, y up, z aft)
	Front     string     `json:"front"`     // the built-in front weapon (phase 3)
	Rear      string     `json:"rear"`      // the built-in rear item (phase 3)
}

// Car is one car's simulated state.
type Car struct {
	Pos      Vec3
	Vel      Vec3
	Yaw      float64
	YawVel   float64
	Pitch    float64    // nose up (rad), from the ground under it (in the air: easing level)
	Roll     float64    // right side down (rad)
	Steer    float64    // -1 left .. 1 right, the steering as it follows the input (drawn: front wheels)
	OnGround bool       // any wheel (the cushion) on the ground
	Contact  int        // bit i: wheel i on the ground (0 front left, 1 front right, 2 rear left, 3 rear right)
	Comp     [4]float64 // wheel i's suspension, 0 hanging .. 1 compressed (drawn)
	HP       int        // the car's health (CarSpec.HP when new)
	Wet      bool       // in water (wheels, tracks: bogged down; the hover floats on it)
	Boost    float64    // seconds of boost left in the tank (refilled every lap, by the server)
	Slip     float64    // seconds of lost grip left (spikes, oil: set by the server)
	Engine   int        // engine upgrade tier (0 stock)
	Tyres    int        // tyre upgrade tier (0 stock; the hover ignores it)
	// The stunt model (carstunt.go, maps with roads) only; zero elsewhere.
	Q    [4]float64 // orientation (w, x, y, z): body x right, y up, z aft; all zero: not set yet (from Yaw, Pitch, Roll)
	W    Vec3       // body turn rates in the air (rad/s: pitch, yaw, roll)
	Hold float64    // m/s²: what holds it to the road on the ground (gravity's share, downforce, the road's curve)
	Flip float64    // seconds it has lain on its roof or side (the server wrecks it: CarFlipWreck)
	Pad  float64    // seconds of a boost pad's push left (CarPadTime from the last pad; 0: none)
	PadV float64    // m/s: the speed that push goes up to (the pad's, or the car's top + CarPadOver)
}

// CarInput is the driver's: Throttle -1 (brake, reverse) .. 1, Steer -1 left
// .. 1 right, Handbrake held, Boost held (full throttle, faster, while the
// tank lasts).
type CarInput struct {
	Throttle, Steer float64
	Handbrake       bool
	Boost           bool
}

// CarDisc is one disc of another car (World.Cars): centre, radius, and the
// height it spans.
type CarDisc struct {
	X  float64 `json:"x"`
	Z  float64 `json:"z"`
	R  float64 `json:"r"`
	Y0 float64 `json:"y0"`
	Y1 float64 `json:"y1"`
	// VX, VZ: the car's velocity across the ground (a rigid car meets
	// another on their relative velocity: two cars side by side at speed
	// lean on each other without braking; tk_e7ee5411).
	VX float64 `json:"vx"`
	VZ float64 `json:"vz"`
}

// NewCar is a car of type sp standing at pos facing yaw.
func NewCar(sp *CarSpec, pos Vec3, yaw float64) *Car {
	return &Car{Pos: pos, Vel: Vec3{0, 0, 0}, Yaw: yaw, YawVel: 0, Pitch: 0, Roll: 0, Steer: 0, OnGround: true, Contact: 15, Comp: [4]float64{0.5, 0.5, 0.5, 0.5}, HP: sp.HP, Wet: false, Boost: 0, Slip: 0, Engine: 0, Tyres: 0, Q: [4]float64{0, 0, 0, 0}, W: Vec3{0, 0, 0}, Hold: 0, Flip: 0, Pad: 0, PadV: 0}
}

// CarSpeed is the car's speed over the ground (m/s, horizontal).
func CarSpeed(c *Car) float64 { return detmath.Hypot(c.Vel[0], c.Vel[2]) }

// CarForward is the car's speed along its heading (m/s; < 0 reversing).
func CarForward(c *Car) float64 {
	hx, hz := BoatHeading(c.Yaw)
	return float64(c.Vel[0]*hx) + float64(c.Vel[2]*hz)
}

// CarDiscs appends the car's three wall discs (as World.Cars takes them).
func CarDiscs(sp *CarSpec, c *Car, out []CarDisc) []CarDisc {
	hx, hz := BoatHeading(c.Yaw)
	r := float64(sp.Size[0] / 2) // (a barrier: /2 is a product)
	off := math.Max(0, float64(sp.Size[2]/2)-r)
	for i := -1; i <= 1; i++ {
		o := float64(i) * off
		out = append(out, CarDisc{X: c.Pos[0] + float64(hx*o), Z: c.Pos[2] + float64(hz*o), R: r, Y0: c.Pos[1], Y1: c.Pos[1] + sp.Size[1], VX: c.Vel[0], VZ: c.Vel[2]})
	}
	return out
}

// StepCar moves car c of type sp by one step of dt with the driver's input:
// the rigid model (carstunt.go) on every map (tk_8ad880cc; the classic
// heightfield car below goes in the next slice).
func (w *World) StepCar(sp *CarSpec, c *Car, in CarInput, dt float64) {
	w.stepCarStunt(sp, c, in, dt)
}

// carControl applies the driver's input to car c's own state (the boost
// tank, the slip timer, the steering as it follows the input) and is what
// the engine and tyres make of it this step: the throttle, the top speed and
// acceleration (boost, engine upgrades), the turn rate and the tyre tier, and
// whether it slips. Both car models (car.go, carstunt.go) drive with it.
func carControl(sp *CarSpec, c *Car, in CarInput, dt float64) (float64, float64, float64, float64, float64, bool) {
	thr, st := clampAbs(in.Throttle, 1), clampAbs(in.Steer, 1)
	hover := sp.Drive == DriveHover
	top := float64(sp.TopSpeed * float64(1+float64(CarEngineTop*float64(c.Engine))))
	acc := float64(sp.Accel * float64(1+float64(CarEngineAccel*float64(c.Engine))))
	tyres := 0.0
	if !hover {
		tyres = float64(c.Tyres)
	}
	turnRate := float64(sp.TurnRate * float64(1+float64(CarTyreTurn*tyres)))
	if in.Boost && c.Boost > 0 { // boosting: full throttle, faster, while the tank lasts
		c.Boost = math.Max(0, c.Boost-dt)
		thr = 1
		top, acc = float64(top*CarBoostTop), float64(acc*CarBoostAccel)
	}
	slipping := c.Slip > 0 && !hover
	if c.Slip > 0 {
		c.Slip = math.Max(0, c.Slip-dt)
	}
	if slipping { // the steering wobbles out of the driver's hands
		st = clampAbs(st+float64(carSlipSteer*detmath.Sin(float64(c.Slip*carSlipWobble))), 1)
	}
	c.Steer += float64((st - c.Steer) * math.Min(1, carSteerK*dt))
	return thr, top, acc, turnRate, tyres, slipping
}

// CarSeatWorld is where the driver's feet are in car c of type sp: its seat
// (x right, y up, z aft) turned by its heading, raised and lowered by its tilt.
func CarSeatWorld(sp *CarSpec, c *Car) Vec3 {
	if c.Q[0] != 0 || c.Q[1] != 0 || c.Q[2] != 0 || c.Q[3] != 0 { // the stunt model: turned by its orientation
		return carSeatStunt(sp, c)
	}
	hx, hz := BoatHeading(c.Yaw)
	x, y, z := sp.Seat[0], sp.Seat[1], sp.Seat[2]
	lift := -float64(detmath.Sin(c.Pitch)*z) - float64(detmath.Sin(c.Roll)*x)
	return Vec3{c.Pos[0] - float64(hz*x) - float64(hx*z), c.Pos[1] + y + lift, c.Pos[2] + float64(hx*x) - float64(hz*z)}
}

// carAtan is atan(x), deterministic (only + * /: the same bits in JS): a
// rational fit good to 1e-5 rad, folded for |x| > 1.
func carAtan(x float64) float64 {
	if x > 1 {
		return math.Pi/2 - carAtan(1/x)
	}
	if x < -1 {
		return -math.Pi/2 - carAtan(1/x)
	}
	x2 := float64(x * x)
	p := float64(0.0208351*x2) - 0.0851330
	p = float64(p*x2) + 0.1801410
	p = float64(p*x2) - 0.3302995
	p = float64(p*x2) + 0.9998660
	return float64(x * p)
}
