package maps

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/mapgen"
	"github.com/gigurra/counterslop/internal/content/prefabs"
	"github.com/gigurra/counterslop/internal/road"
)

// The stunt track (docs/stunt-racing.md P4, P5): a figure of eight of stunt
// roads over the data sea, its two lobes crossing on diagonals, the north-east
// one on a bridge over the north-west one. Seen from above (x right, z down)
// from the grid:
//
//   - north up the start straight into the loop, a banked half-right onto the
//     north-east diagonal, climbing onto the bridge (InfiniteLoopHigh up) and
//     over the crossing;
//   - the east lobe, high and turning right: a banked right onto the south-east
//     diagonal and the barrel roll, a banked right onto the south-west
//     diagonal, over the kicker and the gap, down off the landing to the deck;
//   - a banked right onto the north-west diagonal, under the bridge;
//   - the west lobe, turning left: a banked left onto the south-west diagonal and
//     the wall ride, a banked left onto the south-east one, a full turn of the
//     spiral climbing and the descent off it, a banked left onto the north-east
//     and a last half-left onto the start straight.
//
// Every road is 12 m wide with curbs over the void (a fall is a wreck); the
// corners and the spiral have rails. Each stunt's run-in is a straight long
// enough to reach its speed; the gates sit after each stunt and corner.
const (
	InfiniteLoopY    = 30.0 // the deck's height over the world's origin (the sea far below)
	InfiniteLoopHigh = 14.0 // the bridge's deck over the low one: the crossing's clearance
	ilWidth          = 12.0
	ilTurnR          = 34.0 // the banked corners' radius
	ilBank           = 0.3
)

// InfiniteLoopRoads are the track's roads: the lap up to the kicker's lip, and
// from the landing round to the start again (it ends where the first starts:
// its last pieces are solved for that, ilClose).
func InfiniteLoopRoads() (c.Road, c.Road) {
	pf := prefabs.RoadProfile(ilWidth, 0, 0, c.LoopDeck, c.LoopCurb, c.LoopRail)
	// The corners and the spiral have rails (profile 1: 1.2 m walls both sides: over a
	// wheel probe's reach, so a car is stopped, not driven up onto them).
	rails := prefabs.RoadProfile(ilWidth, 1.2, 1.2, c.LoopDeck, c.LoopCurb, c.LoopRail)
	railed := func(ps []c.RoadPiece) []c.RoadPiece {
		out := append([]c.RoadPiece(nil), ps...)
		for i := range out {
			out[i].Profile = 1
		}
		return out
	}
	turn := func(a float64) []c.RoadPiece { return railed(prefabs.RoadBanked(ilTurnR, a, ilBank, 10)) }
	const q = math.Pi / 4 // an eighth of a turn
	// The pieces up to the crossing (a fixed point on the bridge, ilCross m along it).
	toCross := prefabs.RoadPieces(
		prefabs.RoadStraight(25),     // the start straight (the grid behind it, on the last one) ...
		prefabs.RoadBoostCap(20, 25), // ... its pad: every car into the loop near 25 m/s, lap 1 off the grid too (capped: the loop holds speed, faster is over 10 g)
		prefabs.RoadStraight(15),
		prefabs.RoadLoop(9, 18, 20),
		prefabs.RoadStraight(25),
		turn(-q), // half right: north-east
		prefabs.RoadStraight(10),
		prefabs.RoadRamp(60, InfiniteLoopHigh),
		prefabs.RoadStraight(ilCross), // onto the bridge, to the crossing
	)
	up := c.Road{Name: "start", Pos: [3]float64{0, InfiniteLoopY, 0}, Profiles: []c.RoadProfile{pf, rails}}
	upPieces := func(a float64) []c.RoadPiece {
		return prefabs.RoadPieces(toCross,
			// Over the crossing and a crest (up ilCrest and down) on to the corkscrew.
			prefabs.RoadStraight(math.Max(10, (a-100)/2)),
			prefabs.RoadRamp(40, ilCrest),
			prefabs.RoadStraight(20),
			prefabs.RoadRamp(40, -ilCrest),
			prefabs.RoadStraight(math.Max(10, (a-100)/2)),
			prefabs.RoadBoostCap(20, 30),       // a pad: every car into the corkscrew near 30 m/s (capped: tuned for it)
			prefabs.RoadCorkscrew(8, 1.1, 0.3), // (it needs 14 m/s upside down: docs/stunt-racing.md)
			prefabs.RoadStraight(30),
			turn(-2*q), // south-east
			prefabs.RoadStraight(50),
			turn(-2*q), // south-west
			prefabs.RoadStraight(30),
			prefabs.RoadBoost(20, 30), // a pad: the jump wants its top speed (docs/stunt-racing.md)
			prefabs.RoadStraight(10),
			prefabs.RoadKicker(ilKick, 10),
		)
	}
	sCross := 0.0
	for _, p := range toCross {
		sCross += p.Len
	}
	gap, drop := ilGap, ilLandDrop
	down := c.Road{Name: "landing", Profiles: []c.RoadProfile{pf, rails}}
	// x: the last corner's extra angle, the west lobe's two legs (the wall ride's,
	// the spiral's), the last descent's fix, the bridge's length past the crossing
	// to the roll (the east lobe's size: its last leg runs under the crossing).
	var sUnder float64 // where the underpass starts on the landing road
	build := func(x []float64) {
		last, w, e, fix, a := x[0], x[1], x[2], x[3], x[4]
		up.Pieces = upPieces(a)
		lip := road.End(&up)
		h := math.Hypot(lip.F[0], lip.F[2])
		down.Pos = [3]float64{lip.P[0] + gap*lip.F[0]/h, lip.P[1] - drop, lip.P[2] + gap*lip.F[2]/h}
		down.Yaw = math.Atan2(-lip.F[0], -lip.F[2])
		// The landing and its run-out, then down to the deck (the landing drops a
		// little itself: the descent is measured from where it ends).
		down.Pieces = prefabs.RoadPieces(prefabs.RoadKnoll(ilKnoll, ilKnollLen), prefabs.RoadStraight(ilLandRun), prefabs.RoadLanding(ilKnoll, ilLandLen), prefabs.RoadStraight(30))
		y0 := road.End(&down).P[1]
		head := prefabs.RoadPieces(
			down.Pieces,
			prefabs.RoadRamp(60, InfiniteLoopY-y0), // down to the deck
			prefabs.RoadStraight(20),
			turn(-2*q), // north-west
		)
		sUnder = 0
		for _, p := range head {
			sUnder += p.Len
		}
		// The underpass: on past the crossing by ilPast (the point under the bridge, seen from above).
		down.Pieces = head
		u, pc := road.End(&down), frameAt(&up, sCross).P
		l1 := math.Max(10, ((pc[0]-u.P[0])*u.F[0]+(pc[2]-u.P[2])*u.F[2])/math.Hypot(u.F[0], u.F[2])+ilPast)
		down.Pieces = prefabs.RoadPieces(head,
			prefabs.RoadStraight(l1-ilPast),  // under the bridge to the crossing
			prefabs.RoadRamp(ilPast, ilRise), // and up out of the underpass
			turn(2*q),                        // south-west
			// The west lobe's south-west leg (the closure's free length, w): down
			// into a dip, up out of it and over a crest, straights between.
			prefabs.RoadStraight(math.Max(10, (20+w/2-170)/3)),
			prefabs.RoadRamp(40, -ilRise-ilDip),
			prefabs.RoadStraight(30),
			prefabs.RoadRamp(40, ilDip),
			prefabs.RoadStraight(math.Max(10, (20+w/2-170)/3)),
			prefabs.RoadRamp(30, ilCrest),
			prefabs.RoadRamp(30, -ilCrest),
			prefabs.RoadStraight(math.Max(10, (20+w/2-170)/3)),
			prefabs.RoadWallCurve(ilWallR, 2*q, 1.4, 20), // the wall ride: the lobe's left, banked to 80° (south-east; its low edge over the void)
			prefabs.RoadStraight(30+e),
			railed(prefabs.RoadSpiral(28, 1, 12, 0.15, 10)),
			prefabs.RoadStraight(20),
			prefabs.RoadRamp(70, -12+fix), // off the spiral, down to the deck
			prefabs.RoadStraight(20),
			turn(2*q), // north-east
			prefabs.RoadStraight(30),
			turn(q+last), // north: onto the start straight
			prefabs.RoadStraight(ilLast),
		)
	}
	if ilSolving {
		ilSolution = ilClose(func(x []float64) []float64 {
			build(x)
			e := road.End(&down)
			// The crossing: the bridge's point at sCross is on the underpass's line
			// (its centre line, seen from above), half way along it.
			pc := frameAt(&up, sCross).P
			u := frameAt(&down, sUnder+0.01)
			dx, dz := pc[0]-u.P[0], pc[2]-u.P[2]
			h := math.Hypot(u.F[0], u.F[2])
			return []float64{
				math.Remainder(math.Atan2(-e.F[0], -e.F[2])-up.Yaw, 2*math.Pi),
				e.P[0] - up.Pos[0], e.P[2] - up.Pos[2], e.P[1] - up.Pos[1],
				(u.F[0]*dz - u.F[2]*dx) / h, // across the underpass
			}
		}, append([]float64(nil), ilSolution...)) // from the pinned one: an edit moves it a little
	}
	build(ilSolution)
	return up, down
}

// ilSolution is the closure's solution (ilClose; the order of build's x),
// pinned: solving it takes some 70 builds of the lap (~0.4 s) and the maps are
// built on demand (the map list, the vote, a changelevel). TestInfiniteLoopClosure
// solves it again (ilSolving) and fails, printing the new one, when the layout
// changes.
var ilSolution = []float64{0.0018603443235795886, 614.2358091690608, -4.570231137714875, -2.01692052730456, 221.42844853255812}

// ilSolving: InfiniteLoopRoads solves the closure (into ilSolution) instead of using it.
var ilSolving = false

// ilCross: m along the bridge's level deck to the crossing.
const ilCross = 30.0

// The jump (TestInfiniteLoopLandings): the kicker noses up by ilKick, the landing
// starts ilGap m on and ilLandDrop m under the lip, level, and bends down at a
// constant rate (a knoll: ilKnoll over ilKnollLen m, to a slope of 1:2), holds
// that for ilLandRun m and levels out over ilLandLen m. Sized from the cars'
// measured flights off the pad (rigid model, the pilot's air control) since the
// pads' timed push (sim.CarPadTime: the cars leave the lip at their top +
// sim.CarPadOver, 32-36.5 m/s): the racecar comes down 18 m on, the buggy and
// the tank 25-26 m, the hovercraft 50 m (just past the knoll's foot), each
// under 6 m/s into the deck (the knoll's old 19.3 m, sized for 30 m/s: 9-25 m/s).
const (
	ilKick     = 0.2
	ilGap      = 9.0
	ilLandDrop = 0.4
	ilKnollLen = 45.0 // 0.0103 rad/m
	ilLandRun  = 8.0
	ilLandLen  = 24.0
)

// ilKnoll: the knoll's bend, to a slope of 1:2.
var ilKnoll = math.Atan(0.5)

// ilWallR: the wall ride's radius where it holds its 80° bank (the west lobe's
// south-east corner: a car needs some 16 m/s on it, docs/stunt-racing.md).
const ilWallR = 20.0

// ilPast: the underpass's length past the crossing (climbing ilRise).
const ilPast = 50.0

// The lap's rolls in the vertical (no straight over ~110 m): ilCrest, the
// crests' height (the bridge's, the west leg's), ilRise the underpass's climb
// out, ilDip how far the west leg dips under the deck (the pit is 8 m under it).
const (
	ilCrest = 5.0
	ilRise  = 3.0
	ilDip   = 5.0
)

// ilLast: the last straight's length, from the last corner to the start line
// (the grid stands on it).
const ilLast = 50.0

// ilClose solves f(x) = 0 by Newton's method (a finite-difference Jacobian):
// the lap's closure, x the last corner's extra angle, the two last legs'
// lengths and the last descent's fix, f the end's heading and place against
// the start.
var ilIters = 12

func ilClose(f func([]float64) []float64, x []float64) []float64 {
	n := len(x)
	for range ilIters {
		r := f(x)
		J := make([][]float64, n)
		for j := range n {
			xp := append([]float64(nil), x...)
			d := 1e-3
			xp[j] += d
			rp := f(xp)
			for i := range n {
				if J[i] == nil {
					J[i] = make([]float64, n+1)
				}
				J[i][j] = (rp[i] - r[i]) / d
			}
		}
		for i := range n {
			J[i][n] = -r[i]
		}
		// Gaussian elimination with partial pivoting.
		for c := range n {
			p := c
			for i := c + 1; i < n; i++ {
				if math.Abs(J[i][c]) > math.Abs(J[p][c]) {
					p = i
				}
			}
			J[c], J[p] = J[p], J[c]
			for i := c + 1; i < n; i++ {
				k := J[i][c] / J[c][c]
				for m := c; m <= n; m++ {
					J[i][m] -= k * J[c][m]
				}
			}
		}
		dx := make([]float64, n)
		for i := n - 1; i >= 0; i-- {
			s := J[i][n]
			for m := i + 1; m < n; m++ {
				s -= J[i][m] * dx[m]
			}
			dx[i] = s / J[i][i]
		}
		for i := range n {
			x[i] += dx[i]
		}
	}
	return x
}

// RcInfiniteLoop is the stunt track (Slop n Roll Racing, docs/racing.md and
// docs/stunt-racing.md): a lap of stunts over the data sea.
func RcInfiniteLoop() c.Map {
	up, down := InfiniteLoopRoads()
	y := InfiniteLoopY
	// Each road's frames, once (the gates, the power-ups and the racing line all read them).
	frames := map[*c.Road][]road.Frame{&up: road.Frames(&up), &down: road.Frames(&down)}
	frameAt := func(rd *c.Road, s float64) road.Frame { return frameIn(frames[rd], s) }
	b := mapgen.New("rc_infinite_loop").Mode(c.ModeRace).Sky(c.SkyLoop).Road(up, down)
	// Two laps: one is ~90 s (the short tracks' laps are 30-45 s), so a race is
	// about as long as four laps of them.
	b.Rule("mp_race_laps", "2")
	b.Fog(0.0016, [3]float64{0.12, 0.22, 0.28}) // the blue hour's teal haze, thin: the lap reads across the sea
	// The grid: two columns of four behind the line (z 0 the start, the line at z -12), facing north.
	types := []string{"buggy", "racecar", "tank", "hovercraft"}
	for i := range 8 {
		x := -3.0 + 6*float64(i%2)
		z := -2.0 + 7*float64(i/2) // (behind the road's start: on the last straight)
		b.Car(types[i%len(types)], x, y, z, 0)
	}
	// Gates on the straights (a box across the road, respawn on its centre line after it).
	gate := func(name string, s float64, rd *c.Road) {
		fr := frameAt(rd, s)
		f := [3]float64{fr.F[0], 0, fr.F[2]}
		l := math.Hypot(f[0], f[2])
		f = [3]float64{f[0] / l, 0, f[2] / l}
		r := [3]float64{-f[2], 0, f[0]}
		lo, hi := [3]float64{math.Inf(1), fr.P[1] - 1, math.Inf(1)}, [3]float64{math.Inf(-1), fr.P[1] + 6, math.Inf(-1)}
		for _, k := range [][2]float64{{-1, -ilWidth/2 - 1}, {1, -ilWidth/2 - 1}, {-1, ilWidth/2 + 1}, {1, ilWidth/2 + 1}} {
			for _, a := range []int{0, 2} {
				v := fr.P[a] + k[0]*f[a] + k[1]*r[a]
				lo[a], hi[a] = math.Min(lo[a], v), math.Max(hi[a], v)
			}
		}
		sp := [3]float64{fr.P[0] + 6*f[0], fr.P[1], fr.P[2] + 6*f[2]}
		b.Checkpoint(c.Checkpoint{Name: name, Min: lo, Max: hi, Spawn: sp, Yaw: math.Atan2(-f[0], -f[2])})
	}
	gate("start", 12, &up)
	gate("loop", ilAfter(&up, prefabs.KindLoop, 1)+20, &up)           // after the loop
	gate("climb", ilAfter(&up, prefabs.KindTurn, 1)+12, &up)          // out of the half right, at the climb's foot
	gate("roll", ilAfter(&up, prefabs.KindRoll, 1)+20, &up)           // after the corkscrew, on the bridge
	gate("south-west", ilAfter(&up, prefabs.KindTurn, 3)+12, &up)     // out of the east lobe's second right, the jump's run-in
	gate("jump", ilAfter(&down, prefabs.KindLanding, 2)+20, &down)    // on the landing's run-out
	gate("underpass", ilAfter(&down, prefabs.KindTurn, 1)+12, &down)  // out of the right onto the underpass
	gate("wall", ilAfter(&down, prefabs.KindWall, 1)+12, &down)       // after the wall ride (its spawn on the flat)
	gate("spiral", ilAfter(&down, prefabs.KindSpiral, 1)+15, &down)   // after the spiral
	gate("north-east", ilAfter(&down, prefabs.KindTurn, 3)+12, &down) // out of the west lobe's last left
	// Power-ups as on the other tracks, but none on a stunt, its run-in or its
	// exit (TestInfiniteLoopPickups): on the climb, the south-east leg, after
	// the jump's descent, in the underpass, on the west leg (twice: its start,
	// its dip), and on the north-east straight.
	pick := func(kind string, rd *c.Road, s float64) {
		p := frameAt(rd, s).P
		b.Pickup(kind, p[0], p[1], p[2])
	}
	pick(c.PickupCaffeine, &up, ilAfter(&up, prefabs.KindTurn, 1)+25)   // the climb to the bridge
	pick(c.PickupReorg, &up, ilAfter(&up, prefabs.KindTurn, 2)+35)      // the south-east leg
	pick(c.PickupFreeze, &down, ilAfter(&down, prefabs.KindRamp, 1)+10) // down off the jump
	pick(c.PickupFlag, &down, ilAfter(&down, prefabs.KindTurn, 1)+40)   // the underpass
	pick(c.PickupBonus, &down, ilAfter(&down, prefabs.KindTurn, 2)+20)  // the wall ride's leg
	pick(c.PickupBonus, &down, ilAfter(&down, prefabs.KindRamp, 3)+15)  // in the west leg's dip
	pick(c.PickupHotfix, &down, ilAfter(&down, prefabs.KindTurn, 3)+15) // the north-east straight
	// The bots' racing line (Map.RaceLine: positions, the HUD's next gate): the
	// roads' centre line every 10 m (on a stunt road the bots steer with the
	// roads themselves: internal/pilot).
	for _, rd := range []*c.Road{&up, &down} {
		next := 0.0
		for _, f := range frames[rd] {
			if f.S >= next {
				b.RaceLine(f.P)
				next = f.S + 10
			}
		}
	}
	b.Pit("void", -400, -200, -700, 700, y-8, 400)
	// The sea round the lap, 24 m under the deck (drawn: close enough to see from the
	// paddock's edge within the renderer's 400 m; the pit is above it).
	b.Add(c.B(-290, y-26, -510, 460, y-24, 190, c.DataSea))
	// The paddock: a platform beside the grid where players stand before
	// they are put in their cars (and watch from when every car is taken), up
	// to the start straight's edge (x -ilWidth/2: no rails there) so a player
	// walks onto the grid (mapcheck CarWalkProblems).
	b.Add(c.B(-34, y-1, -6, -ilWidth/2, y, 22, c.Concrete))
	return b.TeamSpawns(c.Vibe, [3]float64{-28, y, 0}, [3]float64{-28, y, 5}, [3]float64{-28, y, 10}, [3]float64{-28, y, 15}).
		TeamSpawns(c.Artisan, [3]float64{-17, y, 0}, [3]float64{-17, y, 5}, [3]float64{-17, y, 10}, [3]float64{-17, y, 15}).
		BuyAroundSpawns(2).
		Meta("Infinite Loop: a figure of eight of stunts over the data sea, a bridge over its crossing: a loop, a corkscrew up on the bridge, a jump over a gap, a wall ride banked to 80° and a climbing spiral. Two laps; keep your speed up.", 8).
		Category(c.Racing).
		Map()
}

// frameAt is road rd's centre-line frame at s m from its start.
func frameAt(rd *c.Road, s float64) road.Frame { return frameIn(road.Frames(rd), s) }

// frameIn is the frame at s m along frames fs (a road's, in order).
func frameIn(fs []road.Frame, s float64) road.Frame {
	for i := 1; i < len(fs); i++ {
		if fs[i].S >= s {
			return fs[i-1]
		}
	}
	return fs[len(fs)-1]
}

// ilAfter is where the n-th run (from 1) of pieces of kind ends on road rd (m along it).
func ilAfter(rd *c.Road, kind string, n int) float64 {
	s, in := 0.0, false
	for _, p := range rd.Pieces {
		if p.Kind == kind {
			in = true
		} else if in {
			if n--; n == 0 {
				return s
			}
			in = false
		}
		s += p.Len
	}
	return s
}
