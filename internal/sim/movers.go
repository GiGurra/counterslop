package sim

import (
	"math"

	"github.com/gigurra/counterslop/internal/content"
)

// Moving solids (content.Mover). A mover's boxes are a pure function of time:
// World.T is the start of the command being stepped on the player's command
// clock (internal/game: tickBase + seq ticks), so the server and the client's
// prediction (replays included) put every mover in the same place, bit for bit.
//
// Per sub-step (t0 -> t1) the movers near the body become solids: the box at
// t0 (B0: what the body stood on), at t1 (B1: what it collides with) and how
// far the surface moved (D). Then, before the body's own movement:
//   - riding: a body on the ground whose feet rest on a B0 top is carried by
//     its D (vertically, then x and z with the usual step-up), so standing
//     still on a tread keeps the same height above it for the whole ride;
//   - lifting: a B1 that rose into the body by up to a step lifts it onto it;
//   - pushing: one that moved into it, in any direction and however fast,
//     pushes it out of its way, or crushes it where there is no room
//     (push.go; escalator treads only shove sideways where there is room).
//
// A rider who walks off a tread steps down onto the next (stepDown) instead
// of falling.
//
// Nothing moves the body into or through a static box. Leaving a mover keeps no momentum. A ship's cabin (a gravity zone the
// mover carries) is different: bodies in it move with it, in the air too
// (frames.go carry).

const (
	treadInset = 0.005 // treads stay this far off the balustrades: no shared faces
	treadDepth = 2     // each tread reaches this many rises down (risers: no gaps between them)
	moverReach = 2.0   // movers farther than this from the body's box are skipped
	restEps    = 1e-6  // feet this close to a box's top rest on it
)

// solid is one mover box over a sub-step.
type solid struct {
	B0, B1   content.Box
	On0, On1 bool // the box exists (shows) at t0 / t1
	D        Vec3
	Esc      bool // an escalator tread (shoved where there is room, never crushes: push.go)
	Crush    bool // it crushed the body this sub-step: not solid to it (push.go)
}

// treads is an escalator's step count.
func treads(m *content.Mover) int { return int((m.Max[1]-m.Min[1])/m.Rise + 0.5) }

// treadTop is the top of the tread u treads from the foot (u = 0: its back at
// the foot's edge): level with the floor for the first Flat treads, equal
// steps up the flight, level with the upper floor for the last Flat.
func treadTop(m *content.Mover, u float64) float64 {
	n := float64(treads(m))
	flat := m.Flat
	k := n - float64(2*flat) // treads that climb
	if k <= 0 {              // too short for its landings: no landings
		k, flat = n, 0
	}
	step := float64(n*m.Rise) / k
	return m.Min[1] + float64(step*math.Max(0, math.Min(u+1-flat, k)))
}

// treadBox is tread u's box (false: it is under a comb plate, nothing shows).
func treadBox(m *content.Mover, u float64, out *content.Box) bool {
	a, c := m.Axis, 2-m.Axis
	length := float64(treads(m)) * m.Run
	s0, s1 := math.Max(0, u*m.Run), math.Min(length, (u+1)*m.Run)
	if s1-s0 <= 0 {
		return false
	}
	low := m.Min[a]
	if m.Up < 0 {
		low = m.Max[a]
	}
	up := float64(m.Up)
	e0, e1 := low+float64(up*s0), low+float64(up*s1)
	top := treadTop(m, u)
	out.Min[a], out.Max[a] = math.Min(e0, e1), math.Max(e0, e1)
	out.Min[c], out.Max[c] = m.Min[c]+treadInset, m.Max[c]-treadInset
	out.Min[1], out.Max[1] = math.Max(m.Min[1]-m.Rise, top-float64(treadDepth*m.Rise)-0.02), top
	out.Kind = m.Mat
	return true
}

// slideAt is how far (0..1) a slide mover is towards Min+Move at time t.
func slideAt(m *content.Mover, t float64) float64 {
	if m.Period <= 0 {
		return 0
	}
	q := t/m.Period + m.Phase
	q -= math.Floor(q)
	return 1 - math.Abs(float64(2*q)-1)
}

// CycleT is how far (seconds) time t is into mover m's cycle (0 without one).
func CycleT(m *content.Mover, t float64) float64 {
	if m.Period <= 0 {
		return 0
	}
	q := t/m.Period + m.Phase
	q -= math.Floor(q)
	return float64(q * m.Period)
}

// pathAt is a path mover's offset at time t: eased from key to key, the last
// key held to the cycle's end.
func pathAt(m *content.Mover, t float64) Vec3 {
	n := len(m.Path)
	if n == 0 {
		return Vec3{}
	}
	c := CycleT(m, t)
	for i := 1; i < n; i++ {
		if c < m.Path[i][0] {
			t0, t1 := m.Path[i-1][0], m.Path[i][0]
			u := math.Max(0, math.Min(1, (c-t0)/(t1-t0)))
			e := float64(u*u) * (3 - float64(2*u))
			var o Vec3
			for a := range 3 {
				o[a] = m.Path[i-1][a+1] + float64((m.Path[i][a+1]-m.Path[i-1][a+1])*e)
			}
			return o
		}
	}
	return Vec3{m.Path[n-1][1], m.Path[n-1][2], m.Path[n-1][3]}
}

// MoverOffset is how far mover m's box is from where it was built (Min..Max)
// at time t: a slide's travel, a path's offset (an escalator: none).
func MoverOffset(m *content.Mover, t float64) Vec3 {
	if m.Kind == content.MoverSlide {
		f := slideAt(m, t)
		return Vec3{float64(m.Move[0] * f), float64(m.Move[1] * f), float64(m.Move[2] * f)}
	}
	if m.Kind == content.MoverPath {
		return pathAt(m, t)
	}
	return Vec3{}
}

// MoverHidden: mover m's box is not there at time t (its Hide window). The
// client draws a sign riding m only while it is there (web/assets/models/signs.js).
func MoverHidden(m *content.Mover, t float64) bool { return hidden(m, t) }

// hidden: mover m's box is not there at time t (its Hide window).
func hidden(m *content.Mover, t float64) bool {
	if m.Hide[0] == m.Hide[1] {
		return false
	}
	c := CycleT(m, t)
	if m.Hide[0] < m.Hide[1] {
		return c >= m.Hide[0] && c < m.Hide[1]
	}
	return c >= m.Hide[0] || c < m.Hide[1]
}

func offsetBox(m *content.Mover, o Vec3, out *content.Box) {
	for i := range 3 {
		out.Min[i], out.Max[i] = m.Min[i]+o[i], m.Max[i]+o[i]
	}
	out.Kind = m.Mat
}

// MoverSweep is the volume mover m's box passes through (min, max).
func MoverSweep(m *content.Mover) (Vec3, Vec3) {
	lo, hi := m.Min, m.Max
	if m.Kind == content.MoverEscalator {
		lo[1] -= m.Rise
	} else if m.Kind == content.MoverPath {
		for k := range m.Path {
			for i := range 3 {
				lo[i] = math.Min(lo[i], m.Min[i]+m.Path[k][i+1])
				hi[i] = math.Max(hi[i], m.Max[i]+m.Path[k][i+1])
			}
		}
	} else {
		for i := range 3 {
			lo[i] = math.Min(lo[i], m.Min[i]+m.Move[i])
			hi[i] = math.Max(hi[i], m.Max[i]+m.Move[i])
		}
	}
	return lo, hi
}

// sweepMovers keeps MoverSweep of each of the world's movers (it is the
// map's data alone: worked out once, not for every body every sub-step; a
// tenth-plus of a 47-mover map's tick).
func (w *World) sweepMovers() {
	w.sweepLo, w.sweepHi = make([]Vec3, len(w.Movers)), make([]Vec3, len(w.Movers))
	for i := range w.Movers {
		w.sweepLo[i], w.sweepHi[i] = MoverSweep(&w.Movers[i])
	}
}

// sweep is MoverSweep of mover i: kept (sweepMovers), or worked out when the
// world's movers aren't the ones it was kept for (a world made without
// NewWorld).
func (w *World) sweep(i int) (Vec3, Vec3) {
	if len(w.sweepLo) == len(w.Movers) {
		return w.sweepLo[i], w.sweepHi[i]
	}
	return MoverSweep(&w.Movers[i])
}

// nearMover: mover i's swept volume comes within moverReach of the body.
func (w *World) nearMover(i int, s *Body) bool {
	lo, hi := w.sweep(i)
	r := R + moverReach
	return s.Pos[0]+r > lo[0] && s.Pos[0]-r < hi[0] && s.Pos[1]+s.H+moverReach > lo[1] && s.Pos[1]-moverReach < hi[1] &&
		s.Pos[2]+r > lo[2] && s.Pos[2]-r < hi[2]
}

// nearMoverTurned: nearMover for a body in a frame of its own, its feet at world p,
// h tall along an axis that isn't y: a cube round its feet, h each way.
func (w *World) nearMoverTurned(i int, p Vec3, h float64) bool {
	lo, hi := w.sweep(i)
	r := R + h + moverReach
	return p[0]+r > lo[0] && p[0]-r < hi[0] && p[1]+r > lo[1] && p[1]-r < hi[1] && p[2]+r > lo[2] && p[2]-r < hi[2]
}

// NearMovers: some mover could touch s soon (moving its clock now would
// move what it stands on or bumps into).
func (w *World) NearMovers(s *Body) bool {
	for i := range w.Movers {
		if w.nearMover(i, s) {
			return true
		}
	}
	return false
}

// MoverBoxes is every mover box showing at time t (the client draws these).
func MoverBoxes(movers []content.Mover, t float64) []content.Box {
	var out []content.Box
	for i := range movers {
		m := &movers[i]
		if m.Kind == content.MoverEscalator {
			k := t * m.Speed / m.Run
			p := k - math.Floor(k)
			for j := -1; j < treads(m); j++ {
				var b content.Box
				if treadBox(m, float64(j)+p, &b) {
					out = append(out, b)
				}
			}
		} else if !hidden(m, t) {
			var b content.Box
			offsetBox(m, MoverOffset(m, t), &b)
			out = append(out, b)
		}
	}
	return out
}

// movers sets the solids of the movers near s for the sub-step t0 -> t1
// (w.dyn) and the boxes it collides with (w.cur: B1 of each that shows). In
// a frame world (gravity.go) s and the solids are in its frame: the movers'
// boxes and travel are turned into it, so the same riding, lifting and
// shoving work on any face of a mover.
func (w *World) movers(s *Body, t0, t1 float64) {
	w.dyn = w.dyn[:0]
	w.cur = w.cur[:0]
	var wp Vec3
	if w.fg != GravDown {
		wp = FromFrame(w.fg, s.Pos)
	}
	for i := range w.Movers {
		if w.fg == GravDown && !w.nearMover(i, s) || w.fg != GravDown && !w.nearMoverTurned(i, wp, s.H) {
			continue
		}
		w.addMover(i, t0, t1)
	}
	if w.fg != GravDown {
		for i := range w.dyn {
			d := &w.dyn[i]
			var b0, b1 content.Box
			BoxToFrame(w.fg, &d.B0, &b0)
			BoxToFrame(w.fg, &d.B1, &b1)
			d.B0, d.B1, d.D = b0, b1, ToFrame(w.fg, d.D)
		}
	}
	for i := range w.dyn {
		if w.dyn[i].On1 {
			w.cur = append(w.cur, w.dyn[i].B1)
		}
	}
}

// under: the body's footprint is over b's top face.
func under(s *Body, b *content.Box) bool {
	return s.Pos[0]+R > b.Min[0]+eps && s.Pos[0]-R < b.Max[0]-eps && s.Pos[2]+R > b.Min[2]+eps && s.Pos[2]-R < b.Max[2]-eps
}

// ride carries, lifts and shoves s by the movers of this sub-step. Players
// don't stop a mover: their hulls are left out here (a rider carried into
// the one ahead of it overlaps it by a sub-step's travel at most, and the
// two are pushed apart; peers.go). That also keeps a queue of riders
// predictable: the client only knows where the others were a snapshot ago.
func (w *World) ride(s *Body) float64 {
	if len(w.dyn) == 0 {
		return 0
	}
	peer := w.peer
	w.peer = nil
	crush := w.rideMovers(s)
	// A peer the mover moved s into is not solid for the rest of the Step
	// (as one overlapping at its start): resolving it as a wall would throw s
	// out sideways.
	for i := range peer {
		if !w.overlaps(s.Pos[0], s.Pos[1], s.Pos[2], &peer[i], s.H) {
			w.peer = append(w.peer, peer[i])
		}
	}
	if w.passed() { // a box that crushed s is in it: not solid to it this sub-step (push.go)
		w.cur = w.cur[:0]
		for i := range w.dyn {
			if w.dyn[i].On1 && !w.dyn[i].Crush {
				w.cur = append(w.cur, w.dyn[i].B1)
			}
		}
	}
	return crush
}

func (w *World) rideMovers(s *Body) float64 {
	w.riding = false
	p0 := s.Pos
	if s.OnGround {
		for i := range w.dyn {
			d := &w.dyn[i]
			if d.On0 && math.Abs(d.B0.Max[1]-s.Pos[1]) <= restEps && under(s, &d.B0) {
				if d.D[1] != 0 {
					w.moveV(s, d.D[1])
					s.OnGround = true // carried: still standing (it lands again in the sub-step)
				}
				w.moveH(s, 0, d.D[0])
				w.moveH(s, 2, d.D[2])
				w.riding = true
				break
			}
		}
	}
	carried := Vec3{s.Pos[0] - p0[0], s.Pos[1] - p0[1], s.Pos[2] - p0[2]}
	y, lift := s.Pos[1], s.Pos[1]
	for i := range w.dyn {
		b := &w.dyn[i].B1
		if !w.dyn[i].On1 || !w.dyn[i].Esc && w.dyn[i].D[1]-carried[1] < 0 {
			continue // coming down through the body: pushes it down (push.go), never lifts it
		}
		if w.overlaps(s.Pos[0], y, s.Pos[2], b, s.H) && b.Max[1]-y <= stepUp {
			lift = math.Max(lift, b.Max[1])
		}
	}
	if lift > y && w.free(s.Pos[0], lift, s.Pos[2], s.H) {
		s.Pos[1] = lift
		s.EyeOff -= lift - y
		s.OnGround = true
		s.Vel[1] = math.Max(0, s.Vel[1])
	}
	for i := range w.dyn {
		d := &w.dyn[i]
		if !d.Esc || !d.On1 || !w.overlaps(s.Pos[0], s.Pos[1], s.Pos[2], &d.B1, s.H) {
			continue
		}
		ax := 0
		if math.Abs(d.D[2]) > math.Abs(d.D[0]) {
			ax = 2
		}
		to := 0.0
		if d.D[ax] > 0 {
			to = d.B1.Max[ax] + R
		} else if d.D[ax] < 0 {
			to = d.B1.Min[ax] - R
		} else {
			continue
		}
		x, z := s.Pos[0], s.Pos[2]
		if ax == 0 {
			x = to
		} else {
			z = to
		}
		if w.free(x, s.Pos[1], z, s.H) {
			s.Pos[ax] = to
		}
	}
	return w.push(s, carried)
}

// stepDown keeps a rider who walked off a tread on the tread below (up to a
// step lower) instead of falling to it while the treads move on: walking down
// an escalator stays on the ground, as walking up does with the step-up.
func (w *World) stepDown(s *Body) {
	y := s.Pos[1]
	w.moveV(s, -stepUp)
	if !s.OnGround {
		s.Pos[1] = y
		return
	}
	s.EyeOff += y - s.Pos[1]
}

// Replaced: a static map box the movers stand in for in movement (an
// escalator's static treads, inside its volume).
func Replaced(b *content.Box, movers []content.Mover) bool {
	for i := range movers {
		m := &movers[i]
		if m.Kind != content.MoverEscalator || b.Kind != m.Mat {
			continue
		}
		in := true
		for a := range 3 {
			if b.Min[a] < m.Min[a]-1e-6 || b.Max[a] > m.Max[a]+1e-6 {
				in = false
			}
		}
		if in {
			return true
		}
	}
	return false
}

// drawSink is how far below its collision top an escalator tread is drawn:
// where the treads run level they would share the floor's plane and z-fight
// with it, so they are drawn sunk into it (the floor shows; a centimetre is
// below what a depth buffer at 0.05 m near can tell apart only past ~90 m).
const drawSink = 0.01

// DrawnMoverBoxes is MoverBoxes as the client draws them: escalator treads
// drawSink lower (feet a centimetre above a step don't show), and a tread
// that would not clear the foot's floor by drawSink is not drawn at all (the
// floor stands in for it). Presentation only: collision uses MoverBoxes.
func DrawnMoverBoxes(movers []content.Mover, t float64) []content.Box {
	var out []content.Box
	for i := range movers {
		m := &movers[i]
		bs := MoverBoxes(movers[i:i+1], t)
		for j := range bs {
			b := bs[j]
			if m.Kind == content.MoverEscalator {
				b.Max[1] -= drawSink
				if b.Max[1] < m.Min[1]+drawSink {
					continue
				}
			}
			out = append(out, b)
		}
	}
	return out
}

// addMover adds mover i's solids from t0 to t1 to w.dyn (an escalator's
// treads; a slide's or a path's box): what a body (movers) or a car
// (carMovers) near it meets in a sub-step.
func (w *World) addMover(i int, t0, t1 float64) {
	m := &w.Movers[i]
	if m.Kind == content.MoverEscalator {
		k := t0 * m.Speed / m.Run
		p := k - math.Floor(k)
		du := (t1 - t0) * m.Speed / m.Run
		up := float64(m.Up)
		// -2 .. n: one tread more each end, so the flight is covered at t1 too.
		for j := -2; j <= treads(m); j++ {
			u0 := float64(j) + p
			u1 := u0 + du
			var d solid
			d.On0 = treadBox(m, u0, &d.B0)
			d.On1 = treadBox(m, u1, &d.B1)
			if !d.On0 && !d.On1 {
				continue
			}
			d.D[m.Axis] = float64(up * float64(du*m.Run))
			d.D[1] = treadTop(m, u1) - treadTop(m, u0)
			d.Esc = true
			w.dyn = append(w.dyn, d)
		}
	} else {
		var d solid
		o0, o1 := MoverOffset(m, t0), MoverOffset(m, t1)
		offsetBox(m, o0, &d.B0)
		offsetBox(m, o1, &d.B1)
		d.On0, d.On1 = !hidden(m, t0), !hidden(m, t1)
		for a := range 3 {
			d.D[a] = d.B1.Min[a] - d.B0.Min[a]
		}
		w.dyn = append(w.dyn, d)
	}
}
