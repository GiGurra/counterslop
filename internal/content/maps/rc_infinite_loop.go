package maps

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/mapgen"
	"github.com/gigurra/counterslop/internal/content/prefabs"
	"github.com/gigurra/counterslop/internal/road"
)

// The stunt track (docs/stunt-racing.md P4): one lap of stunt roads over the
// data sea, built from road pieces (internal/road compiles them into the
// hulls the cars drive on). Seen from above (x right, z down) it runs
// clockwise from the grid on the west leg:
//
//   - north up the start straight, through the start/finish line, into the
//     loop (it comes out 20 m to the right) and on to a banked right-hander;
//   - east: up onto the kicker's deck and over the gap, down onto the landing;
//     a banked right-hander;
//   - south: the wall ride (the road rolls onto its side along a long
//     right-hand wall and back), then the barrel roll; a banked right-hander;
//   - west: a full turn of the spiral, climbing; down the long ramp, a last
//     banked right-hander onto the start straight.
//
// Every road is 12 m wide with curbs, at InfiniteLoopY over the void (a fall
// is a wreck). Each stunt's run-in is a straight long enough to reach its
// speed; the gates sit on the straights between them.
const (
	InfiniteLoopY = 30.0 // the deck's height over the world's origin (the sea far below)
	ilWidth       = 12.0
	ilTurnR       = 30.0 // the banked corners' radius
	ilBank        = 0.3
)

// InfiniteLoopRoads are the track's roads: the lap up to the kicker's lip,
// and from the landing round to the start again (it ends where the first
// starts). Straights named in the comments get the gates.
func InfiniteLoopRoads() (c.Road, c.Road) {
	pf := prefabs.RoadProfile(ilWidth, 0, 0, c.Tarmac, c.Curb, c.Metal)
	// The corners and the spiral have rails (profile 1: 1.2 m walls both sides: over a wheel probe's reach, so a car is stopped, not driven up onto them; as on the
	// floating-road tracks); the straights and the stunts are open.
	rails := prefabs.RoadProfile(ilWidth, 1.2, 1.2, c.Tarmac, c.Curb, c.Metal)
	railed := func(ps []c.RoadPiece) []c.RoadPiece {
		out := append([]c.RoadPiece(nil), ps...)
		for i := range out {
			out[i].Profile = 1
		}
		return out
	}
	turn := func() []c.RoadPiece { return railed(prefabs.RoadBanked(ilTurnR, -math.Pi/2, ilBank, 10)) } // right
	up := c.Road{Name: "start", Pos: [3]float64{0, InfiniteLoopY, 0}, Profiles: []c.RoadProfile{pf, rails},
		Pieces: prefabs.RoadPieces(
			prefabs.RoadStraight(110), // the start straight (the grid at its south end)
			prefabs.RoadLoop(9, 20, 20),
			prefabs.RoadStraight(60),
			prefabs.RoadBarrelRoll(7, 0.35, 12),
			prefabs.RoadStraight(40),
			turn(),
			prefabs.RoadStraight(40), // east: the run to the jump
			prefabs.RoadRamp(40, 6),
			prefabs.RoadStraight(20),
			prefabs.RoadKicker(0.3, 10),
		)}
	lip := road.End(&up)
	const gap, drop = 14.0, 0.6
	land0 := [3]float64{lip.P[0] + gap*lip.F[0]/math.Hypot(lip.F[0], lip.F[2]), lip.P[1] - drop, lip.P[2] + gap*lip.F[2]/math.Hypot(lip.F[0], lip.F[2])}
	yaw := math.Atan2(-lip.F[0], -lip.F[2])
	rest := func(lw, ln, fix, last float64) []c.RoadPiece {
		return prefabs.RoadPieces(
			prefabs.RoadLanding(0.3, 24),
			prefabs.RoadStraight(30),
			prefabs.RoadRamp(30, -(6-drop)),
			prefabs.RoadStraight(20),
			turn(),
			prefabs.RoadStraight(140), // south: the run to the wall ride
			prefabs.RoadRamp(40, 7),
			prefabs.RoadWallRide(1.4, 15, 40),
			prefabs.RoadRamp(40, -7),
			prefabs.RoadStraight(160),
			turn(),
			prefabs.RoadStraight(40+lw), // west: the run to the spiral
			railed(prefabs.RoadSpiral(28, -1, 10, 0.15, 10)),
			prefabs.RoadStraight(30),
			prefabs.RoadRamp(80, -10+fix),
			prefabs.RoadStraight(30),
			railed(prefabs.RoadBanked(ilTurnR, -math.Pi/2+last, ilBank, 10)),
			prefabs.RoadStraight(ln),
		)
	}
	down := c.Road{Name: "landing", Pos: land0, Yaw: yaw, Pitch: -0.3, Profiles: []c.RoadProfile{pf, rails}}
	// Close the lap: the last corner's angle makes up the heading (the
	// spiral's and the barrel roll's way in and out turn the road a little),
	// the west leg's length puts it over the start straight's line (x), the
	// last straight's length meets the start (z), the last ramp makes up the
	// height. A few rounds: each barely moves the others.
	lw, ln, fix, last := 0.0, 1.0, 0.0, 0.0
	for range 6 {
		down.Pieces = rest(lw, ln, fix, last)
		e := road.End(&down)
		last -= math.Remainder(math.Atan2(-e.F[0], -e.F[2])-up.Yaw, 2*math.Pi)
		lw += e.P[0] - up.Pos[0] // (west: x falls; the last straight runs north)
		ln += e.P[2] - up.Pos[2]
		fix += up.Pos[1] - e.P[1]
	}
	down.Pieces = rest(lw, ln, fix, last)
	return up, down
}

// RcInfiniteLoop is the stunt track (Slop n Roll Racing, docs/racing.md and
// docs/stunt-racing.md): a lap of stunts over the data sea.
func RcInfiniteLoop() c.Map {
	up, down := InfiniteLoopRoads()
	y := InfiniteLoopY
	b := mapgen.New("rc_infinite_loop").Mode(c.ModeRace).Road(up, down)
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
	gate("loop", ilAfter(&up, prefabs.KindLoop, 1)+20, &up)         // after the loop
	gate("roll", ilAfter(&up, prefabs.KindRoll, 1)+20, &up)         // after the barrel roll
	gate("north", ilAfter(&up, prefabs.KindTurn, 1)+15, &up)        // out of the first corner
	gate("jump", ilAfter(&down, prefabs.KindLanding, 1)+20, &down)  // on the landing's run-out
	gate("east", ilAfter(&down, prefabs.KindTurn, 1)+15, &down)     // out of the second corner
	gate("wall", ilAfter(&down, prefabs.KindWall, 1)+50, &down)     // after the wall ride and its ramp down
	gate("south", ilAfter(&down, prefabs.KindTurn, 2)+15, &down)    // out of the third corner
	gate("spiral", ilAfter(&down, prefabs.KindSpiral, 1)+15, &down) // after the spiral
	// The bots' racing line (Map.RaceLine: positions, the HUD's next gate): the
	// roads' centre line every 10 m (on a stunt road the bots steer with the
	// roads themselves: internal/pilot).
	for _, rd := range []*c.Road{&up, &down} {
		next := 0.0
		for _, f := range road.Frames(rd) {
			if f.S >= next {
				b.RaceLine(f.P)
				next = f.S + 10
			}
		}
	}
	b.Pit("void", -400, -200, -700, 700, y-8, 400)
	// The sea round the lap, 24 m under the deck (drawn: close enough to see from the
	// paddock's edge within the renderer's 400 m; the pit is above it).
	b.Add(c.B(-120, y-26, -560, 450, y-24, 200, c.DataSea))
	// The paddock: a platform beside the grid where players stand before
	// they are put in their cars (and watch from when every car is taken).
	b.Add(c.B(-34, y-1, -6, -10, y, 22, c.Concrete))
	return b.TeamSpawns(c.Vibe, [3]float64{-28, y, 0}, [3]float64{-28, y, 5}, [3]float64{-28, y, 10}, [3]float64{-28, y, 15}).
		TeamSpawns(c.Artisan, [3]float64{-17, y, 0}, [3]float64{-17, y, 5}, [3]float64{-17, y, 10}, [3]float64{-17, y, 15}).
		BuyAroundSpawns(2).
		Meta("Infinite Loop: a lap of stunts over the data sea: a loop, a jump over a gap, a wall ride, a barrel roll and a spiral. Keep your speed up.", 8).
		Category(c.Racing).
		Map()
}

// frameAt is road rd's centre-line frame at s m from its start.
func frameAt(rd *c.Road, s float64) road.Frame {
	fs := road.Frames(rd)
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
