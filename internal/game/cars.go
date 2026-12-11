package game

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"time"

	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/sim"
)

// Cars (docs/racing.md): the map's cars (content.Map.Cars, types from
// web/assets/cars.json), back at their starts every round and on a map
// change, stepped every tick (internal/sim car.go): by their driver's
// command (car_shared.go DriveStep), or with no input when nobody drives
// them (they roll to a stop). Every full snapshot carries them ("cars").

// CarTypes is web/assets/cars.json (LoadCars), in its order (by tier).
var CarTypes []*sim.CarSpec

// LoadCars reads web/assets/cars.json into CarTypes.
func LoadCars(b []byte) error {
	var f struct {
		Cars      []*sim.CarSpec `json:"cars"`
		Equipment []*CarItem     `json:"equipment"`
		Shop      CarShopSpec    `json:"shop"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		return fmt.Errorf("cars.json: %w", err)
	}
	if len(f.Cars) == 0 {
		return fmt.Errorf("cars.json: no cars")
	}
	for _, c := range f.Cars {
		if c.ID == "" || c.TopSpeed <= 0 || c.Size[0] <= 0 || c.Size[2] <= 0 || c.HP <= 0 {
			return fmt.Errorf("cars.json: car %q incomplete", c.ID)
		}
	}
	for _, it := range f.Equipment {
		if it.ID == "" || (it.Slot != "front" && it.Slot != "rear") {
			return fmt.Errorf("cars.json: equipment %q incomplete", it.ID)
		}
	}
	for _, c := range f.Cars {
		for _, id := range []string{c.Front, c.Rear} {
			found := false
			for _, it := range f.Equipment {
				found = found || it.ID == id
			}
			if id != "" && !found {
				return fmt.Errorf("cars.json: car %q: no equipment %q", c.ID, id)
			}
		}
	}
	CarTypes, CarItems, CarShop = f.Cars, f.Equipment, f.Shop
	return nil
}

// CarSpecOf is car type id (nil: none).
func CarSpecOf(id string) *sim.CarSpec {
	for _, c := range CarTypes {
		if c.ID == id {
			return c
		}
	}
	return nil
}

// Car is one car as everyone sees it: enough to draw it, its wheels and its
// suspension (phase 4 animates them from Fwd, Steer, Contact and Comp).
type Car struct {
	ID      int    `json:"id" net:"cold"`
	Type    string `json:"k" net:"cold"` // its cars.json id
	Pos     Vec3   `json:"p" net:"hot,mm"`
	Yaw     Angle  `json:"y" net:"hot,angle"`
	Pitch   Angle  `json:"pt" net:"hot,angle"`
	Roll    Angle  `json:"rl" net:"hot,angle"`
	Vel     Vec3   `json:"v" net:"hot,mm"`     // the client draws it ahead of the snapshot by this
	Fwd     Angle  `json:"f" net:"hot,angle"`  // speed along its heading (m/s, 4 decimals; < 0 reversing): the wheels spin by it
	Steer   Angle  `json:"st" net:"hot,angle"` // the steering, -1 left .. 1 right
	Contact int    `json:"wc" net:"hot"`       // bit i: wheel i on the ground (sim.Car.Contact; 0 FL, 1 FR, 2 RL, 3 RR)
	Comp    int    `json:"wz" net:"hot"`       // wheel i's suspension in byte i: 0 hanging .. 255 compressed (CarComp)
	HP      int    `json:"hp" net:"hot"`
	MaxHP   int    `json:"mhp" net:"cold"`
	Driver  int    `json:"d,omitempty" net:"hot"` // the driver's player id (0: nobody)
	Wet     bool   `json:"wet,omitempty" net:"hot"`
	// For the looks only (web/assets/models/car.js): the yaw rate (a tank's
	// tracks run apart in a turn, the body leans) and what its driver does this
	// tick (carFx: throttle, boost, slipping, braking: the flames, the fans).
	YawVel Angle `json:"yv" net:"hot,angle"`
	Fx     int   `json:"fx,omitempty" net:"hot"`
	Shield bool  `json:"sh,omitempty" net:"hot"` // a Code Freeze on it (pickups.go): no damage
	// The orientation (w, x, y, z) of a car in the stunt model (a map with
	// roads, sim carstunt.go): drawn by it instead of Yaw, Pitch, Roll (it
	// can be upside down); none elsewhere.
	Q       []Angle      `json:"q,omitempty" net:"hot,angle"`
	sim     sim.Car      `net:"-"`
	spec    *sim.CarSpec `net:"-"`
	spawn   int          `net:"-"` // its start in Map.Cars (-1: spawned by car_set)
	cs      carState     `net:"-"` // combat: equipment, charges, wreck, rams (carcombat.go)
	parked  bool         `net:"-"` // in the pit stop with its racer (pitstop.go): out of the world, not sent
	blown   bool         `net:"-"` // gone in its driver's fall (fellIn): out of the world, not sent, until it is reset (a new sim.Car)
	hung    float64      `net:"-"` // seconds it has sat still off its wheels (carHung)
	resetAt time.Time    `net:"-"` // its driver's last carreset (carResetCooldown)
	trying  bool         `net:"-"` // its driver's last command drove it (throttle or steering): out of a race only such a car is stuck (carHung)
}

// out: the car is out of the world (parked in the pit stop, or blown up in a
// fall): not simulated, not collided with, not sent.
func (c *Car) out() bool { return c.parked || c.blown }

// CarComp packs the four suspension values (0..1) a byte each, wheel i in byte i.
func CarComp(c [4]float64) int {
	n := 0
	for i, v := range c {
		n |= int(math.Round(math.Max(0, math.Min(1, v))*255)) << (8 * i)
	}
	return n
}

// carExact is a car's simulated state, exact (sim.Car), for its driver's prediction.
type carExact struct {
	Type     string     `json:"k" net:"cold,self"`
	Pos      [3]float64 `json:"p" net:"hot,self,exact"`
	Vel      [3]float64 `json:"v" net:"hot,self,exact"`
	Yaw      float64    `json:"y" net:"hot,self,exact"`
	YawVel   float64    `json:"yv" net:"hot,self,exact"`
	Pitch    float64    `json:"pt" net:"hot,self,exact"`
	Roll     float64    `json:"rl" net:"hot,self,exact"`
	Steer    float64    `json:"st" net:"hot,self,exact"`
	OnGround bool       `json:"g,omitempty" net:"hot,self"`
	Contact  int        `json:"wc" net:"hot,self"`
	Comp     []float64  `json:"wz" net:"hot,self,exact"`
	HP       int        `json:"hp" net:"hot,self"`
	Wet      bool       `json:"wet,omitempty" net:"hot,self"`
	Boost    float64    `json:"bo,omitempty" net:"hot,self,exact"` // seconds of boost left (sim.Car.Boost)
	Slip     float64    `json:"sl,omitempty" net:"hot,self,exact"` // seconds of slipping left
	Engine   int        `json:"en,omitempty" net:"hot,self"`
	Tyres    int        `json:"ty,omitempty" net:"hot,self"`
	MaxHP    int        `json:"mhp,omitempty" net:"hot,self"`
	// The stunt model's (sim carstunt.go; none elsewhere): orientation, air
	// turn rates, what holds it to the road, how long it has lain on its roof.
	Q    []float64 `json:"q,omitempty" net:"hot,self,exact"`
	W    []float64 `json:"w,omitempty" net:"hot,self,exact"`
	Hold float64   `json:"ho,omitempty" net:"hot,self,exact"`
	Flip float64   `json:"fl,omitempty" net:"hot,self,exact"`
	Pad  float64   `json:"pd,omitempty" net:"hot,self,exact"` // seconds of a boost pad's push left (sim.Car.Pad)
	PadV float64   `json:"pv,omitempty" net:"hot,self,exact"` // the speed it pushes up to (sim.Car.PadV)
	// The equipment and its charges left this lap (carcombat.go): server
	// only, shown on the HUD.
	Front string `json:"fi,omitempty" net:"hot,self"`
	Rear  string `json:"ri,omitempty" net:"hot,self"`
	FN    int    `json:"fn,omitempty" net:"hot,self"`
	RN    int    `json:"rn,omitempty" net:"hot,self"`
}

// resetCars puts every car back at its start, new. Callers hold s.mu.
func (s *Server) resetCars() {
	for _, p := range s.players { // everyone out: the cars go back without them
		p.car = 0
	}
	s.cars = s.cars[:0]
	for i, sp := range s.Map.Cars {
		spec := CarSpecOf(sp.Type)
		if spec == nil {
			continue // a type this build doesn't have (a custom map)
		}
		s.fitCar(s.addCar(spec, sim.Vec3(sp.Pos), sp.Yaw, i), nil) // the type's built-ins (a racer's garage: startRace)
	}
	s.gear = s.gear[:0]
}

// addCar puts a new car of type spec at pos facing yaw (spawn: its start in
// Map.Cars, -1: none). Callers hold s.mu.
func (s *Server) addCar(spec *sim.CarSpec, pos sim.Vec3, yaw float64, spawn int) *Car {
	id := 1
	for _, c := range s.cars {
		id = max(id, c.ID+1)
	}
	c := &Car{ID: id, Type: spec.ID, MaxHP: spec.HP, spec: spec, spawn: spawn, sim: *sim.NewCar(spec, pos, yaw)}
	c.sync()
	s.cars = append(s.cars, c)
	return c
}

// sync copies the simulated state to what is sent.
func (c *Car) sync() {
	sc := &c.sim
	c.Pos, c.Yaw, c.Pitch, c.Roll, c.Vel = Vec3(sc.Pos), Angle(sc.Yaw), Angle(sc.Pitch), Angle(sc.Roll), Vec3(sc.Vel)
	c.Fwd, c.Steer, c.Contact, c.Comp, c.HP, c.Wet = Angle(CarFwdSpeed(sc)), Angle(sc.Steer), sc.Contact, CarComp(sc.Comp), sc.HP, sc.Wet
	c.YawVel = Angle(sc.YawVel)
	c.Q = nil
	if sc.Q != [4]float64{} {
		c.Q = []Angle{Angle(sc.Q[0]), Angle(sc.Q[1]), Angle(sc.Q[2]), Angle(sc.Q[3])}
	}
}

// The snapshot's fx bits (web/assets/models/car.js FX_*): looks only.
const (
	carFxThrottle = 1
	carFxBoost    = 2
	carFxSlip     = 4
	carFxBrake    = 8
	carFxPad      = 16 // a boost pad's push on (sim.Car.Pad): the flames, the streaks, the hum
)

// carFx: the looks of car c under its driver's command b (f: the forward axis).
func carFx(c *sim.Car, f float64, b int) int {
	fx := 0
	if f > 0 {
		fx |= carFxThrottle
	}
	if b&BtnBoost != 0 && c.Boost > 0 {
		fx |= carFxBoost | carFxThrottle
	}
	if c.Slip > 0 {
		fx |= carFxSlip
	}
	if f < 0 || b&BtnJump != 0 {
		fx |= carFxBrake
	}
	if c.Pad > 0 {
		fx |= carFxPad
	}
	return fx
}

// carDiscs is every car's discs but skip's (the other cars, for one car's step).
func (s *Server) carDiscs(skip *Car) []sim.CarDisc {
	var out []sim.CarDisc
	for _, c := range s.cars {
		if c != skip && !c.out() {
			out = sim.CarDiscs(c.spec, &c.sim, out)
		}
	}
	return out
}

// carDiscsAt is carDiscs as a command with view tick vt sees them: every
// other car where its client drew it then (History.CarsAt, as cars.js
// discsAt; no older than sv_maxunlag), so the driver bumps into the car it
// sees and its prediction (which can only know the snapshots) agrees with
// the server. Against the cars where they are now, every contact in a pack
// mispredicted by how far the other car moved in the lag: the driver's car
// was pulled back, a snap over SNAP_M (docs/racing.md "Collisions with the
// cars you see"). No view tick (bots, sv_maxunlag 0): where they are now.
// Only the stepping car is pushed: the other car is not touched by it.
func (s *Server) carDiscsAt(skip *Car, vt float64) []sim.CarDisc {
	poses := s.carsAt(vt)
	if poses == nil {
		return s.carDiscs(skip)
	}
	var out []sim.CarDisc
	for _, c := range s.cars {
		if c == skip || c.out() {
			continue
		}
		if p, ok := poses[c.ID]; ok {
			out = sim.CarDiscs(c.spec, &sim.Car{Pos: sim.Vec3(p.Pos), Vel: sim.Vec3(p.Vel), Yaw: p.Yaw}, out)
		} else {
			out = sim.CarDiscs(c.spec, &c.sim, out) // not in the history yet: where it is
		}
	}
	return out
}

// tickCars steps the cars nobody drives (they roll to a stop) and puts one
// that fell out of the world back at its start. A driven car moves only by
// its driver's commands (DriveStep), however they arrive: as its driver's
// client predicts it. Callers hold s.mu.
func (s *Server) tickCars(dt float64) {
	if len(s.cars) == 0 {
		return
	}
	w := s.simWorld()
	w.T = s.moverClock() // the movers where they are (a car on a lift: carried; internal/sim carmovers.go)
	for _, c := range s.cars {
		c.Driver = 0
	}
	for _, p := range s.players {
		if c := s.carByID(p.car); p.car != 0 && c != nil && p.body != nil && !p.Dead {
			c.Driver = p.ID
		}
	}
	for _, c := range s.cars {
		if c.out() {
			continue // out of the world: in the pit stop (pitstop.go), blown up (fellIn)
		}
		if c.Driver == 0 {
			c.Fx = 0
			w.Cars = s.carDiscs(c)
			w.StepCar(c.spec, &c.sim, sim.CarInput{}, dt)
			w.Cars = nil
		}
		if s.outOfWorld(c.sim.Pos) {
			s.sendAll(segfaultMsg{T: "segfault", At: Vec3(c.sim.Pos), Car: c.ID})
			s.carHome(c)
		}
		if c.sim.Flip >= sim.CarFlipWreck && c.sim.HP > 0 { // on its roof or side (the stunt model)
			s.carFlipped(c)
		}
		if s.carHung(c, dt) {
			s.carUnstick(c)
		}
		c.sync()
	}
	now := s.clock()
	s.tickGear(dt)
	s.tickPits(dt)
	s.tickRams(now)
	s.tickWrecks(now)
	s.tickPickups(now)
	for _, c := range s.cars {
		c.sync()
	}
}

// carFlipped: car c lies on its roof or side (sim Car.Flip, the stunt
// model). In a race with a driver it is a wreck (the driver back on the last
// gate: race.go); otherwise it is put back on its wheels where it lies.
// Callers hold s.mu.
func (s *Server) carFlipped(c *Car) {
	if s.raceMode() && c.Driver != 0 {
		s.wreckCar(c, nil, "wreck")
		return
	}
	s.carRight(c)
}

// carRight puts car c back on its wheels where it lies (a metre up, upright on
// its heading, still). Callers hold s.mu.
// Off a road's deck beside it (rolled off its edge, wedged there: tk_a6d6de6b) it is
// put back on the road instead: on the nearest point of its centre line, facing along it.
func (s *Server) carRight(c *Car) {
	sc := &c.sim
	sc.Q = [4]float64{} // upright again, from its heading
	sc.Pitch, sc.Roll, sc.Flip, sc.Vel, sc.W, sc.Pad, sc.PadV = 0, 0, 0, sim.Vec3{}, sim.Vec3{}, 0, 0
	if fr, ok := s.roadBeside(sc.Pos); ok {
		sc.Pos = sim.Vec3{fr.P[0] + fr.U[0], fr.P[1] + fr.U[1], fr.P[2] + fr.U[2]}
		sc.Yaw = math.Atan2(-fr.F[0], -fr.F[2])
	} else {
		sc.Pos[1] += 1
	}
	sc.OnGround = false
}

// roadBeside: the nearest centre-line frame of the map's roads to p when p is beside
// that road's deck (within roadBesideReach of its side, or under it) but not on it.
// Callers hold s.mu.
const roadBesideReach = 6.0 // m past the deck's side
func (s *Server) roadBeside(p sim.Vec3) (road.Frame, bool) {
	if s.roadFrames == nil || s.roadFramesOf != s.Map.Name {
		s.roadFrames, s.roadFramesOf = nil, s.Map.Name
		for i := range s.Map.Roads {
			w := 0.0 // the deck and its curbs
			if pf := s.Map.Roads[i].Profiles; len(pf) > 0 {
				w = pf[0].Width + 2*pf[0].CurbW
			}
			for _, fr := range road.Frames(&s.Map.Roads[i]) {
				s.roadFrames = append(s.roadFrames, roadFrame{fr, w / 2})
			}
		}
	}
	best, bd := -1, math.Inf(1)
	for i, f := range s.roadFrames {
		if d := math.Hypot(math.Hypot(p[0]-f.P[0], p[1]-f.P[1]), p[2]-f.P[2]); d < bd {
			best, bd = i, d
		}
	}
	if best < 0 {
		return road.Frame{}, false
	}
	f := s.roadFrames[best]
	d := [3]float64{p[0] - f.P[0], p[1] - f.P[1], p[2] - f.P[2]}
	lat := math.Abs(d[0]*f.R[0] + d[1]*f.R[1] + d[2]*f.R[2])
	ver := d[0]*f.U[0] + d[1]*f.U[1] + d[2]*f.U[2]
	if lat > f.half+roadBesideReach || ver > 4 || ver < -6 { // away from it: none
		return road.Frame{}, false
	}
	return f.Frame, lat > f.half || ver < -0.3 // past its side, or under the deck
}

// roadFrame is a road's centre-line frame and its deck's half width (Server.roadBeside).
type roadFrame struct {
	road.Frame
	half float64
}

// carResetCooldown: a car's driver may reset it (carreset) once in this long: a way
// out of a stuck spot, not a teleport.
const carResetCooldown = 5 * time.Second

// carReset is p's carreset (bound to Backspace while driving; the touch drive layer's
// RESET): its car back on its wheels as carUnstick does (in a race a wreck: the driver
// back on the last gate, costing the time one does; out of one righted, onto the road's
// centre line beside a road), at most once per carResetCooldown, never while the round
// is frozen. Reports whether it did. Callers hold s.mu.
func (s *Server) carReset(p *Player) bool {
	c := s.carByID(p.car)
	if c == nil || p.Dead || c.Driver != p.ID || c.sim.HP <= 0 || s.frozen() {
		return false
	}
	now := s.clock()
	if !c.resetAt.IsZero() && now.Sub(c.resetAt) < carResetCooldown {
		s.print(p, fmt.Sprintf("carreset: again in %.0f s", (carResetCooldown-now.Sub(c.resetAt)).Seconds()+0.5))
		return false
	}
	c.resetAt = now
	s.carUnstick(c)
	return true
}

// carUnstick: car c sat hung (carHung): a racer's is a wreck (the driver back on the
// last gate, race.go); out of a race it is put back on its wheels where it lies, as one
// on its roof is (a car rolled off an edge could stay wedged there: tk_a6d6de6b).
// Callers hold s.mu.
func (s *Server) carUnstick(c *Car) {
	if s.raceMode() {
		s.wreckCar(c, nil, "wreck")
		return
	}
	s.carRight(c)
}

// carHungWreck: seconds a racer's car may sit still off its wheels (hung on
// a rail, wedged on a curb) before it is a wreck, as one on its roof is.
const carHungWreck = 3.0

// carHung: car c, driven (every car is a rigid body, tk_8ad880cc), has sat still (under 0.5
// m/s) with a wheel off the ground for carHungWreck seconds (carUnstick: a racer's is a
// wreck, its driver back on the last gate, race.go; out of a race, only while its driver
// tries to drive it (a car parked on a curb stays), it is righted). The rigid cars can come to rest
// on a rail on two wheels (a bump into it at speed), where neither the bots'
// back-off nor a player can free them; nothing else wrecks them (not on their
// roof). Callers hold s.mu.
func (s *Server) carHung(c *Car, dt float64) bool {
	if c.Driver == 0 || (!s.raceMode() && !c.trying) || c.sim.HP <= 0 || s.frozen() || c.sim.Contact == 15 || CarSpeedOf(&c.sim) > 0.5 { // its own speed (up a loop's side too)
		c.hung = 0
		return false
	}
	if c.hung += dt; c.hung < carHungWreck {
		return false
	}
	c.hung = 0
	return true
}

// carHome puts car c back at its start (a spawned one: where it is, over
// the map's first spawn), still, its driver out. Callers hold s.mu.
func (s *Server) carHome(c *Car) {
	pos, yaw := c.sim.Pos, c.sim.Yaw
	if c.spawn >= 0 && c.spawn < len(s.Map.Cars) {
		pos, yaw = sim.Vec3(s.Map.Cars[c.spawn].Pos), s.Map.Cars[c.spawn].Yaw
	} else if len(s.Map.Spawns) > 0 {
		pos = sim.Vec3(s.Map.Spawns[0])
	}
	hp := c.sim.HP
	c.sim = *sim.NewCar(c.spec, pos, yaw)
	c.blown = false
	c.sim.HP = hp
	c.Driver = 0
	for _, p := range s.players {
		if p.car == c.ID {
			p.car = 0
		}
	}
}

// carsJSON is the cars for the snapshot ("cars":[...]; nothing on a map
// without, or with every car parked: the delta codec's omitempty, the same
// to the client, which reads a missing list as empty).
func (s *Server) carsJSON() []byte {
	list := s.carsSent()
	if len(list) == 0 {
		return nil
	}
	b, _ := json.Marshal(list)
	return append([]byte(`"cars":`), b...)
}

// carsSent: the cars every snapshot carries (every codec, replays, MCP):
// a car parked in the pit stop (pitstop.go) is out of the world, not sent.
func (s *Server) carsSent() []*Car {
	if !slices.ContainsFunc(s.cars, (*Car).out) {
		return s.cars
	}
	return slices.DeleteFunc(slices.Clone(s.cars), (*Car).out)
}

// carByID is car id, or nil.
func (s *Server) carByID(id int) *Car {
	for _, c := range s.cars {
		if c.ID == id {
			return c
		}
	}
	return nil
}

// carExactOf is the car p drives, exact, for its self-snapshot (nil on foot).
func (s *Server) carExactOf(p *Player) *carExact {
	c := s.carByID(p.car)
	if p.car == 0 || c == nil {
		return nil
	}
	sc := &c.sim
	ce := &carExact{Type: c.Type, Pos: sc.Pos, Vel: sc.Vel, Yaw: sc.Yaw, YawVel: sc.YawVel, Pitch: sc.Pitch, Roll: sc.Roll, Steer: sc.Steer, OnGround: sc.OnGround, Contact: sc.Contact, Comp: sc.Comp[:], HP: sc.HP, Wet: sc.Wet,
		Boost: sc.Boost, Slip: sc.Slip, Engine: sc.Engine, Tyres: sc.Tyres, MaxHP: c.MaxHP, Front: c.cs.front, Rear: c.cs.rear, FN: c.cs.fn, RN: c.cs.rn,
		Q: nil, W: nil, Hold: sc.Hold, Flip: sc.Flip, Pad: sc.Pad, PadV: sc.PadV}
	if sc.Q != [4]float64{} {
		ce.Q, ce.W = []float64{sc.Q[0], sc.Q[1], sc.Q[2], sc.Q[3]}, []float64{sc.W[0], sc.W[1], sc.W[2]}
	}
	return ce
}

// carTaken: someone alive drives car id.
func (s *Server) carTaken(id int) bool {
	for _, q := range s.players {
		if q.car == id && !q.Dead && q.body != nil {
			return true
		}
	}
	return false
}

// carToBoard: the free car p would get into (boardCar), or nil. Callers hold s.mu.
func (s *Server) carToBoard(p *Player) *Car {
	if p.car != 0 || p.ride != 0 || p.body == nil || p.Dead {
		return nil
	}
	var best *Car
	bestD := CarBoardReach
	for _, c := range s.cars {
		d := math.Hypot(c.sim.Pos[0]-p.body.Pos[0], c.sim.Pos[2]-p.body.Pos[2])
		if d < bestD && math.Abs(c.sim.Pos[1]-p.body.Pos[1]) < 2.5 && !s.carTaken(c.ID) && c.sim.HP > 0 {
			best, bestD = c, d
		}
	}
	return best
}

// boardCar puts p in the driver's seat of the nearest free car within
// CarBoardReach (feet, x and z; within 2.5 m up or down). Callers hold s.mu.
func (s *Server) boardCar(p *Player) bool {
	best := s.carToBoard(p)
	if best == nil {
		return false
	}
	p.car = best.ID
	best.Driver = p.ID
	CarSeat(best.spec, &best.sim, p.body, 1.0/SimHz)
	p.Pos, p.Crouch = Vec3(p.body.Pos), true
	return true
}

// carCmd runs command c of p if it drives a car: E gets out (then it moves
// on foot this command), else DriveStep. Reports whether p drove. Callers
// hold s.mu.
func (s *Server) carCmd(w *sim.World, p *Player, c Cmd) bool {
	if p.car == 0 {
		return false
	}
	car := s.carByID(p.car)
	if car == nil || p.Dead {
		p.car = 0
		return false
	}
	if CarLeaves(c.B, p.lastCmd.B, s.carLocked(p)) {
		CarLeave(car.spec, &car.sim, p.body) // as the client predicts it
		p.car, p.leftCar = 0, p.cmdTicks
		return false
	}
	DriveStep(w, car.spec, &car.sim, p.body, c.F, c.R, c.B, s.carDiscsAt(car, c.VT), 1.0/SimHz)
	car.trying = c.F != 0 || c.R != 0
	s.carWeapons(p, car, c)
	car.Fx = carFx(&car.sim, c.F, c.B)
	car.sync()
	return true
}

// CarAt is a car's place (sim/cases "carAt": where the case's car starts).
type CarAt struct {
	Pos [3]float64 `json:"pos"`
	Yaw float64    `json:"yaw"`
}

// seatInCar puts p in car id's driver's seat (test harness, sim/cases "car"),
// the car new at at first if given. Callers hold s.mu.
func (s *Server) seatInCar(p *Player, id int, at ...*CarAt) error {
	c := s.carByID(id)
	if c == nil || p.body == nil {
		return fmt.Errorf("no car %d (%d on this map) or no body", id, len(s.cars))
	}
	if c.parked && (len(at) == 0 || at[0] == nil) { // parked in the pit stop (pitstop.go): back at its start first
		s.carHome(c)
		c.parked = false
	}
	if len(at) > 0 && at[0] != nil {
		c.sim = *sim.NewCar(c.spec, sim.Vec3(at[0].Pos), at[0].Yaw)
		c.blown = false
		s.fitCar(c, p) // fitted as every car is: its items, a full tank
	}
	if s.carTaken(id) {
		return fmt.Errorf("car %d is taken", id)
	}
	p.ride, p.seat, p.car = 0, 0, id
	c.Driver = p.ID
	c.parked = false // a racer who left from the pit stop: the car is back in the world
	CarSeat(c.spec, &c.sim, p.body, 1.0/SimHz)
	p.Pos, p.Crouch = Vec3(p.body.Pos), true
	return nil
}

// carCaseState adds the car p drives to its sim/cases state (nothing on
// foot: every other case's trace stays as it was).
func (s *Server) carCaseState(p *Player, m map[string]any) {
	c := s.carByID(p.car)
	if p.car == 0 || c == nil {
		return
	}
	// (+ 0: a tiny negative rounds to -0, which Go's JSON keeps and JS's drops: cars.js
	// reports 0 for it)
	r := func(v float64) float64 { return math.Round(v*1e4)/1e4 + 0 }
	sc := &c.sim
	m["car"], m["carGround"], m["carWet"], m["carHP"] = c.ID, sc.OnGround, sc.Wet, sc.HP
	m["carPos"] = []float64{r(sc.Pos[0]), r(sc.Pos[1]), r(sc.Pos[2])}
	m["carVel"] = []float64{r(sc.Vel[0]), r(sc.Vel[1]), r(sc.Vel[2])}
	m["carYaw"] = r(sc.Yaw)
	m["carBoost"] = r(sc.Boost)
	if sc.Pad > 0 { // a boost pad's push (only while on: every other case's trace stays as it was)
		m["carPad"] = r(sc.Pad)
	}
}
