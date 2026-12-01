// Package pilot drives a car along a map's stunt roads (docs/stunt-racing.md
// P4): the racing bots on a road map (internal/game ai_race.go) and the
// tests that prove every car clears every stunt (internal/content/maps
// TestDriveTheTracks) steer with it.
//
// The line is the roads' own centre line (internal/road Frames, in the map's
// road order: one lap), not points on the ground: on a loop or a wall ride
// "ahead" is along the surface, so a point ahead seen in the world points
// through the road. The steering is a Stanley controller in the road's frame
// at the car's place: the heading's error against the road there plus the
// way back to the centre line, plus the road's own turn as feed-forward.
// The speed: flat out, but for the flat corners ahead (braking in time for
// what the car's turn rate and grip allow round them); never off the
// throttle on a stunt's run-in (its MinSpeed or kind: loops, kickers, wall
// rides, rolls), where speed is what holds the car on.
package pilot

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/road"
	"github.com/gigurra/counterslop/internal/sim"
)

// Line is a lap (or a lane) of road centre line, every frame with the speed
// the car may not drop under there (0: none) and its flat curvature (rad/m).
type Line struct {
	F      []road.Frame
	Floor  []float64 // m/s: within a stunt or its run-in (StuntRunIn m before it): never brake under this
	K      []float64 // the road's turn in its own plane per metre (|dF·R|/ds)
	Stunt  []bool    // a stunt piece (loop, kicker, wall ride, barrel roll): the throttle stays on
	Length float64
	Closed bool
}

const (
	// StuntRunIn: m before a stunt where the pilot stops braking.
	StuntRunIn = 80.0
	// GripAccel: the sideways acceleration (m/s²) a car of grip 1 holds round a flat corner.
	GripAccel = 8.0
	// TurnMargin: the share of a car's turn rate a corner may ask of it.
	TurnMargin = 0.55
	window     = 60 // frames searched ahead of the last place (and 10 behind)
)

// Stunt kinds: pieces a car must take at speed.
var stuntKinds = map[string]bool{"loop": true, "kicker": true, "wall": true, "roll": true}

// FromRoads is the line along roads rds in order (S counted on from road to
// road), closed when the last ends within 2 m of where the first starts.
func FromRoads(rds []c.Road) *Line {
	l := &Line{}
	for ri := range rds {
		rd := &rds[ri]
		fs := road.Frames(rd)
		// Each frame's piece: the pieces' lengths in order.
		piece, end := 0, 0.0
		if len(rd.Pieces) > 0 {
			end = rd.Pieces[0].Len
		}
		base := l.Length
		for i, f := range fs {
			if i > 0 && len(l.F) > 0 && f.S == 0 {
				continue
			}
			for piece < len(rd.Pieces)-1 && f.S > end+1e-9 {
				piece++
				end += rd.Pieces[piece].Len
			}
			st := false
			if piece < len(rd.Pieces) {
				st = stuntKinds[rd.Pieces[piece].Kind] || rd.Pieces[piece].MinSpeed > 0
			}
			f.S += base
			l.F = append(l.F, f)
			l.Stunt = append(l.Stunt, st)
			fl := 0.0
			if piece < len(rd.Pieces) {
				fl = rd.Pieces[piece].MinSpeed
			}
			l.Floor = append(l.Floor, fl)
		}
		if n := len(l.F); n > 0 {
			l.Length = l.F[n-1].S
		}
		// A gap between two roads (a jump's): count it as driven.
		if ri+1 < len(rds) && len(l.F) > 0 {
			a, b := l.F[len(l.F)-1].P, road.Start(&rds[ri+1]).P
			l.Length += math.Sqrt(sq(b[0]-a[0]) + sq(b[1]-a[1]) + sq(b[2]-a[2]))
		}
	}
	n := len(l.F)
	if n < 2 {
		return l
	}
	a, b := l.F[0].P, l.F[n-1].P
	l.Closed = math.Sqrt(sq(b[0]-a[0])+sq(b[1]-a[1])+sq(b[2]-a[2])) < 2
	l.K = make([]float64, n)
	for i := 0; i+1 < n; i++ {
		ds := l.F[i+1].S - l.F[i].S
		if ds > 1e-6 {
			l.K[i] = math.Abs(dot(l.F[i+1].F, l.F[i].R)) / ds
		}
	}
	// The floors: a stunt's run-in keeps the throttle on too.
	for i := n - 1; i >= 0; i-- {
		if !l.Stunt[i] {
			continue
		}
		for j := i - 1; j >= 0 && l.F[i].S-l.F[j].S < StuntRunIn; j-- {
			if l.Stunt[j] {
				break
			}
			l.Floor[j] = math.Max(l.Floor[j], 1) // (a marker: the throttle stays on)
		}
	}
	return l
}

func sq(x float64) float64 { return x * x }

func dot(a, b road.Vec3) float64 { return a[0]*b[0] + a[1]*b[1] + a[2]*b[2] }

// Place is the car's frame on the line: the nearest within a window round
// from (known: from is a place found before), else over the whole line.
func (l *Line) Place(pos sim.Vec3, from int, known bool) int {
	n := len(l.F)
	if n == 0 {
		return 0
	}
	best, bi := math.Inf(1), from
	look := func(j int) {
		p := l.F[j].P
		if d := sq(p[0]-pos[0]) + sq(p[1]-pos[1]) + sq(p[2]-pos[2]); d < best {
			best, bi = d, j
		}
	}
	if known {
		for k := -10; k <= window; k++ {
			j := from + k
			if l.Closed {
				j = ((j % n) + n) % n
			} else if j < 0 || j >= n {
				continue
			}
			look(j)
		}
		if best < 15*15 {
			return bi
		}
	}
	for j := range n {
		look(j)
	}
	return bi
}

// Pilot is the driving state of one car on a line.
type Pilot struct {
	L     *Line
	I     int  // its place
	Known bool // I was found before
	// Rigid: the car runs the rigid-body stunt model (Map.CarModel "rigid"): in
	// the air its throttle and brake pitch it (air control), so the pilot uses
	// them to meet the road ahead nose along it, as a player would.
	Rigid bool
}

// airAhead: how far ahead (s) the pilot looks for the slope it lands on.
const airAhead = 0.4

// Input is the controls for car c (type sp) on the line, at most top m/s
// (the car's top speed times a skill; 0: its top speed). It also returns the
// speed it aims for.
func (p *Pilot) Input(sp *sim.CarSpec, c *sim.Car, top float64) (sim.CarInput, float64) {
	l := p.L
	if len(l.F) < 2 {
		return sim.CarInput{}, 0
	}
	p.I = l.Place(c.Pos, p.I, p.Known)
	p.Known = true
	f := l.F[p.I]
	rt, _, fw := sim.CarAxes(c)
	v := math.Sqrt(sq(c.Vel[0]) + sq(c.Vel[1]) + sq(c.Vel[2]))
	head := math.Atan2(dot(road.Vec3(fw), f.R), dot(road.Vec3(fw), f.F))
	d := road.Vec3{c.Pos[0] - f.P[0], c.Pos[1] - f.P[1], c.Pos[2] - f.P[2]}
	lat := dot(d, f.R)
	ang := -(head + math.Atan(0.8*lat/math.Max(5, v)))
	nx := l.F[p.next(p.I)]
	ds := math.Max(0.1, nx.S-f.S)
	turn := -dot(nx.F, f.R) / ds * v
	rate := sp.TurnRate * (1 - 0.4*math.Min(1, v/sp.TopSpeed))
	in := sim.CarInput{Throttle: 1, Steer: math.Max(-1, math.Min(1, ang*2-turn/rate))}
	if top <= 0 {
		top = sp.TopSpeed
	}
	// The flat corners ahead, braking in time; not on a stunt's run-in.
	brake := sp.Brake * 0.6
	vt := top
	if l.Floor[p.I] == 0 && !l.Stunt[p.I] {
		horizon := v*v/(2*brake) + 12
		for j, dd := p.I, 0.0; dd < horizon; {
			if l.Floor[j] > 0 || l.Stunt[j] {
				break // the stunt's run-in from here on: no braking for it
			}
			if k := l.K[j]; k > 1e-4 {
				lim := math.Min(sp.TurnRate*TurnMargin/k, math.Sqrt(sp.Grip*GripAccel/k))
				vt = math.Min(vt, math.Sqrt(lim*lim+2*brake*dd))
			}
			n := p.next(j)
			if n == j || n == p.I {
				break
			}
			dd += math.Max(0, l.F[n].S-l.F[j].S)
			j = n
		}
		vt = math.Max(vt, 6)
	}
	fwd := c.Vel[0]*fw[0] + c.Vel[1]*fw[1] + c.Vel[2]*fw[2]
	if p.Rigid && c.Contact == 0 && !c.OnGround {
		// In the air: the nose to the slope of the road it will come down on,
		// damped by its pitch rate (nose up: a turn about its right axis > 0).
		j := p.I
		for k := 0; k < len(l.F) && l.F[j].S < f.S+v*airAhead; k++ {
			n := p.next(j)
			if n == j || l.F[n].S < l.F[j].S {
				break
			}
			j = n
		}
		e := math.Asin(math.Max(-1, math.Min(1, l.F[j].F[1]))) - math.Asin(math.Max(-1, math.Min(1, fw[1])))
		wp := c.W[0]*rt[0] + c.W[1]*rt[1] + c.W[2]*rt[2]
		in.Throttle = math.Max(-1, math.Min(1, 4*e-1.2*wp))
		return in, sp.TopSpeed
	}
	if l.Floor[p.I] > 0 || l.Stunt[p.I] {
		in.Throttle = 1 // a stunt or its run-in: flat out, whatever the skill
		return in, sp.TopSpeed
	}
	switch {
	case fwd < vt-0.5:
		in.Throttle = 1
	case fwd > vt+1:
		in.Throttle = -1
	default:
		in.Throttle = 0.3
	}
	return in, vt
}

// next is the frame after i (the first again on a closed line; i at the end of an open one).
func (p *Pilot) next(i int) int {
	if i+1 < len(p.L.F) {
		return i + 1
	}
	if p.L.Closed {
		return 0
	}
	return i
}
