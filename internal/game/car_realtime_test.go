package game

import (
	"encoding/json"
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/pilot"
	"github.com/gigurra/counterslop/internal/sim"
)

// carClient is the driver's client as web/game/predict.js and localsim.js
// run it, in Go (the JS is generated from the same code): every command is
// predicted on the client's own copy of the car; every self-snapshot's car
// (carExact, through JSON as on the wire) is adopted at its ack and the
// unacknowledged commands replayed. corr: what each reconciliation moved the
// car by (predict.js stats.lastError, which the view snaps over SNAP_M).
type carClient struct {
	spec    *sim.CarSpec
	car     sim.Car
	body    sim.Body
	pending []Cmd
	discs   []sim.CarDisc   // the other cars as this command sees them
	sent    [][]sim.CarDisc // per pending command, the discs it was predicted with
}

func (cl *carClient) step(w *sim.World, c Cmd, discs []sim.CarDisc) {
	DriveStep(w, cl.spec, &cl.car, &cl.body, c.F, c.R, c.B, discs, 1.0/SimHz)
}

// reconcile adopts the server's car after command ack and replays the rest.
// It returns how far the car moved from where it was predicted.
func (cl *carClient) reconcile(w *sim.World, ack int, ce *carExact) float64 {
	before := cl.car.Pos
	for len(cl.pending) > 0 && cl.pending[0].Seq <= ack {
		cl.pending, cl.sent = cl.pending[1:], cl.sent[1:]
	}
	cl.car = sim.Car{Pos: ce.Pos, Vel: ce.Vel, Yaw: ce.Yaw, YawVel: ce.YawVel, Pitch: ce.Pitch, Roll: ce.Roll, Steer: ce.Steer, OnGround: ce.OnGround, Contact: ce.Contact,
		HP: ce.HP, Wet: ce.Wet, Boost: ce.Boost, Slip: ce.Slip, Engine: ce.Engine, Tyres: ce.Tyres, Hold: ce.Hold, Flip: ce.Flip, Pad: ce.Pad, PadV: ce.PadV}
	copy(cl.car.Comp[:], ce.Comp)
	copy(cl.car.Q[:], ce.Q)
	copy(cl.car.W[:], ce.W)
	for i, c := range cl.pending {
		cl.step(w, c, cl.sent[i]) // with the cars it was predicted with (predict.js: cmd.cars)
	}
	return math.Sqrt(sq(cl.car.Pos[0]-before[0]) + sq(cl.car.Pos[1]-before[1]) + sq(cl.car.Pos[2]-before[2]))
}

// A stunt car driven round rc_infinite_loop on a prod-like server (its
// command budget, 50 ms each way), alone whatever the link does to its
// commands, and in a race with four bots (car contacts from the grid on,
// rams; peaceful: a bot's hit knocks the car about, a correction by design): the driver's prediction
// is never pulled back. The operator saw the car snap back now and then at
// speed: every contact with another car mispredicted, because the client
// bumped into the cars where its newest snapshot had them and the server
// where they were now (carDiscsAt: the cars as the driver drew them).
// Commands the server skips (a client clock over 3% fast, the backlog
// trimmed; commands lost for good) are corrections by design and not here.
func TestCarPredictionRealtime(t *testing.T) {
	links := map[string]rideLink{
		"steady":     {rate: 1},
		"60fps":      {rate: 1, arrive: func(tick int) int { return tick / 5 * 5 / 3 * 3 }},
		"bunched":    {rate: 1, arrive: func(tick int) int { return tick / 8 * 8 }},
		"jitter":     {rate: 1, arrive: func(tick int) int { return max(0, tick-3*((tick*7919)%11)) }},
		"stall300ms": {rate: 1, arrive: func(tick int) int { return tick - min(30, max(0, tick%700-670)) }},
	}
	for name, link := range links {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			carPredictionRealtime(t, "rc_infinite_loop", link, false)
		})
	}
	for _, name := range []string{"steady", "jitter"} {
		t.Run("race/"+name, func(t *testing.T) {
			t.Parallel()
			carPredictionRealtime(t, "rc_infinite_loop", links[name], true)
		})
	}
}

func carPredictionRealtime(t *testing.T, mapName string, link rideLink, race bool) {
	s := authServer(t)
	var p *Player
	if race {
		s.Map = maps.Find(mapName)()
		s.Seed(1)
		s.round = newRound()
		s.cvars["mp_respawn"] = "0"
		s.cvars["mp_warmup_time"] = "0"
		s.cvars["mp_race_races"] = "1"
		p = s.join("10.0.0.1")
		p.Name, p.ready, p.Team = "alice", true, "vibe"
		for range 2 {
			s.addAI(content.Vibe)
			s.addAI(content.Artisan)
		}
		s.aiPeace = true                // no guns or items: a hit is the server's word (knocked about: a correction)
		s.queueCmds(p, []Cmd{{Seq: 1}}) // its first command: a body (the client's join)
		for range 4 {
			s.Step(1)
		}
		if p.car == 0 {
			t.Fatalf("phase %q: alice not on the grid (body %v, racers %+v, cars %d)", s.round.Phase, p.body != nil, s.round.Racers, len(s.cars))
		}
	} else {
		if err := s.ResetWorldOn(mapName); err != nil {
			t.Fatal(err)
		}
		p = s.join("10.0.0.1")
		p.Name, p.ready, p.Team = "alice", true, "vibe"
		sp := s.Map.Cars[0]
		s.teleport(p, Vec3(sp.Pos), sp.Yaw, false, 0)
		if err := s.seatInCar(p, s.cars[0].ID); err != nil {
			t.Fatal(err)
		}
	}
	car := s.carByID(p.car)
	w := s.simWorld()
	cl := &carClient{spec: car.spec, car: car.sim, body: *p.body}
	pl := pilot.Pilot{L: pilot.FromRoads(s.Map.Roads)}
	const lag = 5 // ticks each way
	type snap struct {
		at     int
		ack    int
		ce     *carExact
		tick   int64
		cars   map[int]carPose
		freeze bool
		dead   bool // dead or out of the car (a wreck: back on the gate after the countdown)
	}
	dead := false                    // as the newest snapshot says: no commands (main.js: me.dead), then a reset (predictor.reset at the spawn)
	frozen := race                   // the newest snapshot's round: frozen (controls.js buildCmd zeroes the move keys)
	var seen History                 // the client's car samples (cars.js hist), from the snapshots it has
	newest := int64(-1)              // the newest snapshot's tick
	specOf := map[int]*sim.CarSpec{} // the other cars' types
	for _, o := range s.cars {
		specOf[o.ID] = o.spec
	}
	order := func() []int { // the snapshot's car order (= s.cars, parked ones not sent)
		var ids []int
		for _, o := range s.cars {
			if o.ID != p.car && !o.parked {
				ids = append(ids, o.ID)
			}
		}
		return ids
	}
	var inflight []snap
	var sent []Cmd
	queued, seq, floor := 0, 0, 0
	if race {
		sent, queued, seq = []Cmd{{Seq: 1}}, 1, 1
	}
	worst, worstAt, over := 0.0, 0, 0
	for tick := 1; tick <= 40*SimHz; tick++ {
		for seq < int(float64(tick)*link.rate) {
			seq++
			if dead {
				continue // the seq is used up all the same (main.js buildCmd, then the dead return)
			}
			in, _ := pl.Input(cl.spec, &cl.car, 0)
			c := Cmd{Seq: seq, F: math.Round(in.Throttle)} // keys: -1, 0, 1
			if frozen {
				c.F = 0
			} else if math.Abs(in.Steer) > 0.3 {
				c.R = math.Copysign(1, in.Steer)
			}
			// The others drawn a little behind the newest snapshot (net.js viewTick), and
			// collided with there (cars.js discsAt): the command says when (vt).
			cl.discs = nil
			if newest > 0 {
				c.VT = math.Round((float64(newest)-2.5)*100) / 100
				at := seen.CarsAt(c.VT)
				for _, id := range order() {
					if q, ok := at[id]; ok {
						cl.discs = sim.CarDiscs(specOf[id], &sim.Car{Pos: sim.Vec3(q.Pos), Vel: sim.Vec3(q.Vel), Yaw: q.Yaw}, cl.discs)
					}
				}
			}
			cl.step(w, c, cl.discs)
			cl.pending, cl.sent = append(cl.pending, c), append(cl.sent, cl.discs)
			sent = append(sent, c)
		}
		n := len(sent)
		for n > 0 && sent[n-1].Seq > seq-lag {
			n--
		}
		if link.arrive != nil {
			for n > 0 && sent[n-1].Seq > link.arrive(tick)-lag {
				n--
			}
		}
		if n > queued {
			var batch []Cmd
			for _, c := range sent[max(0, n-maxQueued):n] {
				if c.Seq > floor && (link.lost == nil || !link.lost(c.Seq)) { // (the client resends only its pending commands)
					batch = append(batch, c)
				}
			}
			s.queueCmds(p, batch)
			queued = n
		}
		s.Step(1)
		{
			var wire carExact
			if ce := s.carExactOf(p); ce != nil {
				b, _ := json.Marshal(ce)
				_ = json.Unmarshal(b, &wire)
			}
			cars := map[int]carPose{} // the other cars as the snapshot has them (mm, angle precision)
			for _, o := range s.cars {
				if o.ID != p.car && !o.parked {
					r := func(v, k float64) float64 { return math.Round(v*k) / k }
					cars[o.ID] = carPose{Pos: Vec3{r(o.sim.Pos[0], 1e3), r(o.sim.Pos[1], 1e3), r(o.sim.Pos[2], 1e3)}, Vel: Vec3{r(o.sim.Vel[0], 1e3), r(o.sim.Vel[1], 1e3), r(o.sim.Vel[2], 1e3)}, Yaw: r(o.sim.Yaw, 1e4)}
				}
			}
			inflight = append(inflight, snap{at: tick + lag, ack: p.ackSeq, ce: &wire, tick: s.tick, cars: cars, freeze: s.frozen(), dead: p.Dead || p.car == 0})
		}
		for len(inflight) > 0 && inflight[0].at <= tick {
			sn := inflight[0]
			inflight = inflight[1:]
			seen.RecordFrames(sn.tick, nil, nil)
			seen.frames[len(seen.frames)-1].cars = sn.cars
			newest, frozen = sn.tick, sn.freeze
			if sn.dead || sn.ce.Type == "" {
				dead = true
				continue
			}
			if dead { // back: the spawn resets the prediction (predict.js reset), the car as the server has it
				dead = false
				cl.pending, cl.sent, floor = nil, nil, seq
				cl.reconcile(w, sn.ack, sn.ce)
				continue
			}
			if cl.spec.ID != sn.ce.Type {
				cl.spec = CarSpecOf(sn.ce.Type)
			}
			if d := cl.reconcile(w, sn.ack, sn.ce); d > 1e-6 {
				over++
				if d > worst {
					worst, worstAt = d, tick
				}
			}
		}
	}
	t.Logf("%d corrections, worst %.3f m at tick %d (car at %.0f, %.0f, %.0f)", over, worst, worstAt, car.sim.Pos[0], car.sim.Pos[1], car.sim.Pos[2])
	if worst > 0.05 {
		t.Errorf("the driver's prediction pulled back %.2f m at tick %d (%d corrections; dropped %d)", worst, worstAt, over, p.cmdsDropped)
	}
}
