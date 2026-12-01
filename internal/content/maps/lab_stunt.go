package maps

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/mapgen"
	"github.com/gigurra/counterslop/internal/content/prefabs"
	"github.com/gigurra/counterslop/internal/road"
)

// Stunt lab lanes: each a road heading -z from z = StuntLaneZ over a long
// run-up, one stunt, and a run-out. Lane x is the road's centre line.
const (
	StuntLaneZ    = 150.0
	StuntDeck     = 0.6 // the roads' surface over the floor (their decks lie on it)
	StuntLoopX    = 230.0
	StuntWallX    = 50.0
	StuntRollX    = 110.0
	StuntJumpX    = 170.0
	StuntSpiralX  = -60.0
	StuntBankedX  = -120.0
	stuntRunUp    = 160.0
	stuntJumpGap  = 14.0 // m from the kicker's lip to the landing's start
	stuntJumpDrop = 0.6  // m the landing starts under the lip
)

// StuntLoopAngle is the loop lane's heading off -z (to the right).
var StuntLoopAngle = prefabs.RoadLoopAngle(9, 20, 0)

// stuntLane is a lane's road: run-up, the stunt, run-out.
func stuntLane(name string, x float64, pf c.RoadProfile, pcs ...[]c.RoadPiece) c.Road {
	return c.Road{Name: name, Pos: [3]float64{x, StuntDeck, StuntLaneZ}, Profiles: []c.RoadProfile{pf}, Pieces: prefabs.RoadPieces(pcs...)}
}

// StuntJumpRoads is the jump lane: a run-up climbing onto a deck 6 m up
// ending in a kicker, and the landing over the gap.
func StuntJumpRoads(pf c.RoadProfile) (c.Road, c.Road) {
	up := stuntLane("jump", StuntJumpX, pf, prefabs.RoadStraight(120), prefabs.RoadRamp(40, 6), prefabs.RoadStraight(20), prefabs.RoadKicker(0.3, 10))
	lip := road.End(&up)
	land := c.Road{Name: "landing", Pos: [3]float64{lip.P[0], lip.P[1] - stuntJumpDrop, lip.P[2] - stuntJumpGap}, Pitch: -0.3, Profiles: []c.RoadProfile{pf},
		Pieces: prefabs.RoadPieces(prefabs.RoadLanding(0.3, 24), prefabs.RoadStraight(40))}
	return up, land
}

// LabStunt is the stunt-racing test map (docs/stunt-racing.md): one lane per
// stunt on a big floor, each a long straight run-up (cars reach top speed),
// the stunt, and a run-out: a loop, a wall ride, a barrel roll (corkscrew),
// a jump off a kicker over a 14 m gap, a spiral climb and a banked corner.
// A car of each type waits at the lanes' starts.
func LabStunt() c.Map {
	pf := prefabs.RoadProfile(12, 0, 0, c.Concrete, c.Metal, c.Metal)
	jump, land := StuntJumpRoads(pf)
	// The loop: the lane runs at the loop's angle (a car holding W goes round
	// without steering: sim/cases car-stunt-loop).
	loop := stuntLane("loop", StuntLoopX, pf, prefabs.RoadStraight(stuntRunUp), prefabs.RoadLoop(9, 20, 0), prefabs.RoadStraight(60))
	loop.Yaw = -StuntLoopAngle
	b := mapgen.New("lab_stunt").
		Add(c.B(-260, -1, -260, 340, 0, 200, c.Concrete)).
		Road(
			loop,
			stuntLane("wall", StuntWallX, pf, prefabs.RoadStraight(120), prefabs.RoadRamp(40, 7), prefabs.RoadWallCurve(20, math.Pi, 1.4, 20), prefabs.RoadRamp(60, -7), prefabs.RoadStraight(40)),
			stuntLane("roll", StuntRollX, pf, prefabs.RoadStraight(stuntRunUp-25), prefabs.RoadBoost(25, 40), prefabs.RoadBarrelRoll(7, 0.35, 12), prefabs.RoadStraight(60)),
			jump, land,
			stuntLane("spiral", StuntSpiralX, pf, prefabs.RoadStraight(120), prefabs.RoadSpiral(28, 1, 10, 0.35, 25), prefabs.RoadStraight(40)),
			stuntLane("banked", StuntBankedX, pf, prefabs.RoadStraight(100), prefabs.RoadBanked(30, math.Pi/2, 0.35, 10), prefabs.RoadStraight(40)),
		)
	for _, l := range []struct {
		x float64
		t string
	}{{StuntLoopX, "buggy"}, {StuntWallX, "racecar"}, {StuntRollX, "tank"}, {StuntJumpX, "hovercraft"}, {StuntSpiralX, "buggy"}, {StuntBankedX, "racecar"}} {
		yaw := 0.0
		if l.x == StuntLoopX {
			yaw = -StuntLoopAngle
		}
		f, _ := math.Sincos(yaw)
		b.Car(l.t, l.x-6*f, StuntDeck, StuntLaneZ-6*math.Cos(yaw), yaw)
	}
	m := b.
		TeamSpawns(c.Vibe, [3]float64{-30, 0, 175}, [3]float64{-20, 0, 175}).
		TeamSpawns(c.Artisan, [3]float64{20, 0, 175}, [3]float64{30, 0, 175}).
		BuyAroundSpawns(2).
		Meta("Stunt lab: one lane per stunt (loop, wall ride, barrel roll, jump, spiral, banked corner), a car at each start (E to drive).", 4).
		Category(c.Training).
		Map()
	m.CarModel = "rigid" // the rigid-body cars (docs/stunt-racing.md)
	return m
}
