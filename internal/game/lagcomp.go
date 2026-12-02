package game

import (
	"encoding/json"
	"math"
	"sort"
	"strconv"

	"github.com/gigurra/counterslop/internal/sim"
)

// Lag compensation ("favour the shooter"). Clients draw other players
// interpolated between snapshots, a little in the past; a fire command says
// which server tick the shooter was looking at (vt, fractional). The server
// keeps the poses it sent in each snapshot and ray-traces the shot against
// the poses at vt, interpolated the same way the client did, then applies the
// damage now. The cars are rewound too (CarsAt: their drivers sit in them,
// web/game/cars.js draws both on the remotes' clock). World geometry is not
// rewound. Rewinds are capped by
// sv_maxunlag so very laggy shooters can't hit far into the past.

// histLen covers about 1.4 s of snapshots (one every snapEvery ticks: every
// tick), beyond sv_maxunlag's 0.5 s rewind and the client's MAX_DELAY.
const histLen = 140 / snapEvery

type histFrame struct {
	tick   int64
	poses  map[int]PoseState
	frames map[int]framePos // the riders of a mover: their frame and place in it (Player.Frame, Local)
	cars   map[int]carPose  // the cars as sent (cars.go Car: what clients draw, interpolated: web/game/cars.js carAt)
	boats  map[int]boatPose // the boats as sent (boats.go Boat; web/game/boats.js boatAt)
}

// boatPose is a boat's place, heading and seats as a snapshot sent them.
type boatPose struct {
	Pos   Vec3
	Yaw   float64
	Seats []int
	// Reseat: per seat, its rider changed between the two snapshots it is
	// rewound between (boats.js boatAt reseat): not placed.
	Reseat []bool
}

// BoatsAt is every boat's pose at fractional tick t, between the two
// snapshots around it as web/game/boats.js boatAt draws them (position
// linearly, yaw the short way; farther apart than carTeleportSpeed per tick:
// the later one; clamped to the oldest and newest). nil: none.
func (h *History) BoatsAt(t float64) map[int]boatPose {
	n := len(h.frames)
	if n == 0 {
		return nil
	}
	i := sort.Search(n, func(i int) bool { return float64(h.frames[i].tick) >= t })
	a, b := h.frames[n-1], h.frames[n-1]
	switch {
	case i == 0:
		a, b = h.frames[0], h.frames[0]
	case i < n:
		a, b = h.frames[i-1], h.frames[i]
	}
	k := 1.0
	if b.tick > a.tick {
		k = math.Max(0, math.Min(1, (t-float64(a.tick))/float64(b.tick-a.tick)))
	}
	out := make(map[int]boatPose, len(b.boats))
	for id, pb := range b.boats {
		pa, ok := a.boats[id]
		g := float64(carTeleportSpeed * float64(max(b.tick-a.tick, 1)))
		if !ok || dist2(pa.Pos, pb.Pos) > float64(g*g) {
			out[id] = pb
			continue
		}
		p := boatPose{Yaw: lerpAngle(pa.Yaw, pb.Yaw, k), Seats: pb.Seats}
		for j := range 3 {
			p.Pos[j] = pa.Pos[j] + float64((pb.Pos[j]-pa.Pos[j])*k)
		}
		for j, id := range pb.Seats {
			if j >= len(pa.Seats) || pa.Seats[j] != id {
				if p.Reseat == nil {
					p.Reseat = make([]bool, len(pb.Seats))
				}
				p.Reseat[j] = true
			}
		}
		out[id] = p
	}
	return out
}

// carPose is a car's place and heading as a snapshot sent it (what its box
// is traced at: carcombat.go carBox).
type carPose struct {
	Pos              Vec3
	Vel              Vec3 // as sent (mm): the other cars' discs carry it (sim.CarDisc VX, VZ), lerped as cars.js carAt
	Yaw, Pitch, Roll float64
	Q                [4]float64 // a stunt car's orientation (zero: none; CarQOf)
	D                int        // its driver (0: none), as sent
	// Boarding: its driver changed between the two snapshots it is rewound
	// between (getting in or out: not in the seat all the way; cars.js carAt).
	Boarding bool
}

// framePos is a rider's frame (1-based mover) and its place in it, as sent.
type framePos struct {
	Fr int
	L  Vec3
}

// History is a ring of the poses sent in recent snapshots.
type History struct {
	frames []histFrame // oldest first
}

// Record stores the poses of a snapshot taken after tick.
func (h *History) Record(tick int64, poses map[int]PoseState) {
	h.RecordFrames(tick, poses, nil)
}

// RecordFrames is Record with the riders' frames (nil: none).
func (h *History) RecordFrames(tick int64, poses map[int]PoseState, frames map[int]framePos) {
	h.frames = append(h.frames, histFrame{tick: tick, poses: poses, frames: frames})
	if len(h.frames) > histLen {
		h.frames = h.frames[len(h.frames)-histLen:]
	}
}

// At returns every player's pose at fractional tick t, interpolated between
// the two snapshots around it exactly as web/engine/net.js samples them:
// position and pitch linearly, yaw the short way round, crouch from the later
// snapshot. Outside the recorded range it clamps to the nearest snapshot.
// A player missing from either side keeps the pose from the side it is in.
func (h *History) At(t float64) map[int]PoseState { return h.AtIn(t, nil) }

// AtIn is At with the riders of movers placed by place (nil: as At, in
// the world): a rider in the same frame in both snapshots is interpolated in
// that frame (its place in it, the teleport check too) and placed where
// place puts the frame (Server.placeAt: the movers at the command's time,
// where the client drew them), so a passenger standing in a ship at 70 m/s
// is where the shooter saw it in the cabin. One entering or leaving a frame
// between the two is interpolated in the world as before (the later pose
// placed, after a teleport). = net.js sampleAt with a frame time.
func (h *History) AtIn(t float64, place func(fr int, l Vec3) (Vec3, bool)) map[int]PoseState {
	n := len(h.frames)
	if n == 0 {
		return nil
	}
	// The first frame at or after t (binary search: 140 frames, every command
	// asks), and the one before it; past the newest, the newest twice.
	i := sort.Search(n, func(i int) bool { return float64(h.frames[i].tick) >= t })
	a, b := h.frames[n-1], h.frames[n-1]
	switch {
	case i == 0 && n > 1: // before the oldest: the first pair (k clamps to it), as the scan did
		a, b = h.frames[0], h.frames[1]
	case i == 0:
		a, b = h.frames[0], h.frames[0]
	case i < n:
		a, b = h.frames[i-1], h.frames[i]
	}
	k := 1.0
	if b.tick > a.tick {
		k = math.Max(0, math.Min(1, (t-float64(a.tick))/float64(b.tick-a.tick)))
	}
	out := make(map[int]PoseState, len(b.poses))
	// placed: pose p with its position at l in frame fb placed (when it is in one)
	placed := func(p PoseState, f framePos, in bool) PoseState {
		if in && place != nil {
			if w, ok := place(f.Fr, f.L); ok {
				p.Pos = w
			}
		}
		return p
	}
	for id, pb := range b.poses {
		fb, inB := b.frames[id]
		pa, ok := a.poses[id]
		if !ok {
			out[id] = placed(pb, fb, inB)
			continue
		}
		p := pb
		fa, inA := a.frames[id]
		if same := place != nil && inA && inB && fa.Fr == fb.Fr; same {
			if teleported(fa.L, fb.L, b.tick-a.tick) {
				out[id] = placed(pb, fb, true) // a teleport within the frame
				continue
			}
			var l Vec3
			for i := range 3 {
				l[i] = fa.L[i] + float64((fb.L[i]-fa.L[i])*k) // no FMA: net.js gets the same bits
			}
			p = placed(p, framePos{fb.Fr, l}, true)
		} else if teleported(pa.Pos, pb.Pos, b.tick-a.tick) {
			out[id] = placed(pb, fb, inB) // a respawn or teleport: no sliding across the map (net.js too)
			continue
		} else {
			for i := range 3 {
				p.Pos[i] = pa.Pos[i] + float64((pb.Pos[i]-pa.Pos[i])*k) // no FMA: net.js gets the same bits
			}
		}
		p.Yaw = lerpAngle(pa.Yaw, pb.Yaw, k)
		p.Pitch = pa.Pitch + (pb.Pitch-pa.Pitch)*k
		out[id] = p
	}
	at := PoseTime(float64(a.tick), float64(b.tick), k)
	for id, p := range out {
		p.T = at
		p.Gait = h.gaitAt(id, t, i)
		out[id] = p
	}
	return out
}

// CarsAt is every car's pose at fractional tick t, between the two
// snapshots around it as web/game/cars.js carAt draws them (position
// linearly, yaw the short way; a car farther apart than carTeleportSpeed per
// tick between them: the later one; clamped to the oldest and newest). A
// shot traces the cars where the shooter saw them, as it does the players
// (their drivers are rewound with them, sitting in the seats). nil: none.
func (h *History) CarsAt(t float64) map[int]carPose {
	n := len(h.frames)
	if n == 0 {
		return nil
	}
	i := sort.Search(n, func(i int) bool { return float64(h.frames[i].tick) >= t })
	a, b := h.frames[n-1], h.frames[n-1]
	switch {
	case i == 0:
		a, b = h.frames[0], h.frames[0]
	case i < n:
		a, b = h.frames[i-1], h.frames[i]
	}
	k := 1.0
	if b.tick > a.tick {
		k = math.Max(0, math.Min(1, (t-float64(a.tick))/float64(b.tick-a.tick)))
	}
	out := make(map[int]carPose, len(b.cars))
	for id, cb := range b.cars {
		ca, ok := a.cars[id]
		g := float64(carTeleportSpeed * float64(max(b.tick-a.tick, 1)))
		if !ok || dist2(ca.Pos, cb.Pos) > float64(g*g) {
			out[id] = cb
			continue
		}
		p := carPose{Yaw: lerpAngle(ca.Yaw, cb.Yaw, k), Pitch: lerpAngle(ca.Pitch, cb.Pitch, k), Roll: lerpAngle(ca.Roll, cb.Roll, k), Q: cb.Q, D: cb.D, Boarding: ca.D != cb.D} // q: the later one's (as cars.js carAt draws it)
		for j := range 3 {
			p.Pos[j] = ca.Pos[j] + float64((cb.Pos[j]-ca.Pos[j])*k)
			p.Vel[j] = ca.Vel[j] + float64((cb.Vel[j]-ca.Vel[j])*k)
		}
		out[id] = p
	}
	return out
}

// carTeleportSpeed: two snapshots of a car farther apart than this many
// metres per tick (100 m/s) are a teleport (put home, car_set): = cars.js
// CAR_TELEPORT_SPEED.
const carTeleportSpeed = 1.0

func dist2(a, b Vec3) float64 {
	dx, dy, dz := b[0]-a[0], b[1]-a[1], b[2]-a[2]
	return float64(dx*dx) + float64(dy*dy) + float64(dz*dz)
}

// gaitAt is id's gait at tick t: between the full snapshots around t (the
// recorded frames with a gait for id), as web/engine/net.js sample does.
// i is the first frame at or after t (At's search): the nearest full frames
// are a few frames from it either way.
func (h *History) gaitAt(id int, t float64, i int) *Gait {
	var ga, gb *Gait
	ta, tb := 0.0, 0.0
	for j := min(i, len(h.frames)) - 1; j >= 0; j-- {
		if g := h.frames[j].poses[id].Gait; g != nil {
			ga, ta = g, float64(h.frames[j].tick)
			break
		}
	}
	for j := max(i, 0); j < len(h.frames); j++ {
		if g := h.frames[j].poses[id].Gait; g != nil {
			gb, tb = g, float64(h.frames[j].tick)
			break
		}
	}
	return GaitBetween(ta, ga, tb, gb, t)
}

// teleportSpeed: two snapshots of a player farther apart than this many
// metres per tick between them (30 m/s: no run, jump or fall gets near) are
// a respawn or a teleport, not a move: the pose jumps to the later one. =
// net.js TELEPORT_SPEED.
const teleportSpeed = 0.3

func teleported(a, b Vec3, ticks int64) bool {
	dx, dy, dz := b[0]-a[0], b[1]-a[1], b[2]-a[2]
	g := float64(teleportSpeed * float64(max(ticks, 1)))
	return float64(dx*dx)+float64(dy*dy)+float64(dz*dz) > float64(g*g)
}

func lerpAngle(a, b, k float64) float64 {
	d := b - a
	for d > math.Pi {
		d -= 2 * math.Pi
	}
	for d < -math.Pi {
		d += 2 * math.Pi
	}
	return a + d*k
}

// recordHistory stores the poses this snapshot is about to send. Callers hold s.mu.
func (s *Server) recordHistory() {
	poses := make(map[int]PoseState, len(s.players))
	var frames map[int]framePos
	for _, p := range s.ordered() {
		if solid(p) { // a body others can hit or bump into then (net.js: a sample's s)
			ps := s.poseOf(p, 0) // T: History.At sets it
			for i := range 3 {   // what the client gets: millimetres (Vec3.MarshalJSON)
				ps.Pos[i] = math.Round(ps.Pos[i]*1000) / 1000
			}
			if s.tick%fullEvery == 0 { // the gait goes in full snapshots only (At interpolates it between them)
				g := p.Gait.wire() // as Gait.MarshalJSON sends it
				ps.Gait = &g
			}
			poses[p.ID] = ps
			if p.Frame > 0 && p.Local != nil { // riding a mover (frameOf: already millimetres)
				if frames == nil {
					frames = map[int]framePos{}
				}
				frames[p.ID] = framePos{p.Frame, *p.Local}
			}
		}
	}
	s.history.RecordFrames(s.tick, poses, frames)
	if len(s.cars) > 0 { // the cars as this snapshot sends them (mm: Vec3.MarshalJSON)
		cars := make(map[int]carPose, len(s.cars))
		for _, c := range s.cars {
			if c.out() {
				continue
			}
			var p carPose
			for i := range 3 {
				p.Pos[i] = math.Round(c.sim.Pos[i]*1000) / 1000
				p.Vel[i] = math.Round(c.sim.Vel[i]*1000) / 1000
			}
			p.Yaw = math.Round(c.sim.Yaw*1e4) / 1e4 // as sent (Angle): the client lerps the same bits (cars.js carAt)
			p.Pitch, p.Roll = math.Round(c.sim.Pitch*1e4)/1e4, math.Round(c.sim.Roll*1e4)/1e4
			if c.sim.Q != [4]float64{} {
				for i := range 4 {
					p.Q[i] = math.Round(c.sim.Q[i]*1e4) / 1e4
				}
			}
			p.D = c.Driver
			cars[c.ID] = p
		}
		s.history.frames[len(s.history.frames)-1].cars = cars
	}
	if len(s.boats) > 0 { // the boats as this snapshot sends them (mm, Angle)
		boats := make(map[int]boatPose, len(s.boats))
		for _, b := range s.boats {
			var p boatPose
			for i := range 3 {
				p.Pos[i] = math.Round(b.sim.Pos[i]*1000) / 1000
			}
			p.Yaw = math.Round(b.sim.Yaw*1e4) / 1e4
			p.Seats = b.Seats
			boats[b.ID] = p
		}
		s.history.frames[len(s.history.frames)-1].boats = boats
	}
}

// rewindTick is the tick a shot is traced at: the shooter's view tick, no
// older than sv_maxunlag seconds and never in the future. 0 = no rewind.
func (s *Server) rewindTick(vt float64) float64 {
	maxUnlag, err := strconv.ParseFloat(s.cvars["sv_maxunlag"], 64)
	if vt <= 0 || !finiteF(vt) || err != nil || maxUnlag <= 0 {
		return 0
	}
	maxBack := maxUnlag * SimHz
	return math.Max(float64(s.tick)-maxBack, math.Min(vt, float64(s.tick)))
}

// posesAt returns the poses to trace a shot against: the history at vt, or
// nil (use current poses) without a usable view tick.
// ft: the command's time on the movers' clock: the riders of movers are
// placed where the movers are then (where the shooter's client drew them).
func (s *Server) posesAt(vt, ft float64) map[int]PoseState {
	t := s.rewindTick(vt)
	if t == 0 {
		return nil
	}
	return s.history.AtIn(t, s.placeAt(ft))
}

// shotPosesAt is posesAt for a shot: the drivers in the seats of their cars
// as rewound (seatRewound), where the shooter's client draws them and traces
// its own shots (cars.js seat). Bodies bumping into each other (peersOf)
// keep posesAt's: the client's predictor has them unseated (predict.js peersAt).
func (s *Server) shotPosesAt(vt, ft float64) map[int]PoseState {
	out := s.posesAt(vt, ft)
	if out != nil {
		t := s.rewindTick(vt)
		s.seatRewound(out, s.history.CarsAt(t))
		seatBoatRiders(out, s.history.BoatsAt(t))
	}
	return out
}

// seatBoatRiders puts each seated boat rider of poses in its seat of its
// boat as rewound (boats), as the client draws a remote rider (boats.js
// seat: SeatWorld of the boat as drawn); not while its seat changed between
// the two snapshots (tk_a2d0183b).
func seatBoatRiders(poses map[int]PoseState, boats map[int]boatPose) {
	for _, bp := range boats {
		for i, id := range bp.Seats {
			ps, ok := poses[id]
			if id == 0 || !ok || i < len(bp.Reseat) && bp.Reseat[i] {
				continue
			}
			ps.Pos = Vec3(SeatWorld(&sim.Boat{Pos: sim.Vec3(bp.Pos), Yaw: bp.Yaw}, i))
			poses[id] = ps
		}
	}
}

// seatRewound puts each driver of poses in the seat of its car as rewound
// (cars), as the client draws a seated remote (cars.js seat: CarSeatWorld of
// its car as drawn; a stunt car's orientation turns the body): the car is
// its driver's frame, so a driver at any speed is where its car is, not a
// teleport over the players' teleportSpeed (tk_bd220dea). Not while getting
// in or out (Boarding).
func (s *Server) seatRewound(poses map[int]PoseState, cars map[int]carPose) {
	for id, cp := range cars {
		ps, ok := poses[cp.D]
		if cp.D == 0 || cp.Boarding || !ok {
			continue
		}
		c := s.carByID(id)
		if c == nil {
			continue
		}
		ps.Pos = Vec3(sim.CarSeatWorld(c.spec, &sim.Car{Pos: sim.Vec3(cp.Pos), Yaw: cp.Yaw, Pitch: cp.Pitch, Roll: cp.Roll, Q: cp.Q}))
		if seatedIn(cp.Q) {
			ps.Q = cp.Q
		}
		poses[cp.D] = ps
	}
}

// carsAt is the cars to trace a shot against: the history at vt (where the
// shooter drew them, cars.js), or nil (where they are now).
func (s *Server) carsAt(vt float64) map[int]carPose {
	t := s.rewindTick(vt)
	if t == 0 {
		return nil
	}
	return s.history.CarsAt(t)
}

// sendImpacts (sv_showimpacts 1) tells the shooter which poses a shot was
// traced against, so the client can draw them next to what it saw.
func (s *Server) sendImpacts(p *Player, c Cmd, o, d Vec3, dist float64, rewound map[int]PoseState) {
	type pose struct {
		ID    int         `json:"id"`
		P     Vec3        `json:"p"`
		Yaw   float64     `json:"yaw"`
		Pitch float64     `json:"pitch"`
		C     bool        `json:"c"`
		Team  string      `json:"team"`
		G     *Gait       `json:"g"`
		T     float64     `json:"t"`           // the pose time (s)
		Q     *[4]float64 `json:"q,omitempty"` // seated in a stunt car: its orientation (PoseState.Q)
	}
	list := []pose{} // [] when alone: the client maps over it
	for _, q := range s.ordered() {
		if q == p || q.Dead || !q.ready {
			continue
		}
		ps := s.poseOf(q, s.poseTime())
		if rp, ok := rewound[q.ID]; ok {
			ps = rp
		}
		var sq *[4]float64
		if seatedIn(ps.Q) {
			sq = &ps.Q
		}
		list = append(list, pose{q.ID, ps.Pos, ps.Yaw, ps.Pitch, ps.Crouch, ps.Team, ps.Gait, ps.T, sq})
	}
	end := Vec3{o[0] + d[0]*dist, o[1] + d[1]*dist, o[2] + d[2]*dist}
	vy, vp := ShotView(c)
	b, _ := json.Marshal(map[string]any{"t": "impacts", "seq": c.Seq, "vt": c.VT, "at": s.rewindTick(c.VT), "tick": s.tick,
		"o": o, "d": [3]float64(d), "end": end, "yaw": vy, "pitch": vp, "poses": list})
	trySend(p, b)
}
