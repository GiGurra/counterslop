package maps

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/mapgen"
	"github.com/gigurra/counterslop/internal/content/prefabs"
)

// RcCiPipeline is the first race track (Slop n Roll Racing, docs/racing.md):
// a figure eight of floating roads on pillars over the void, a motherboard
// glowing far below (the data sea). Seen from above (x right, z down) it is
// driven:
//
//   - the start straight west along z 0 (the grid at its east end, the
//     start/finish arch at x 31), under the flyover;
//   - a banked left-hander (the berms rise on the outside) into the west
//     leg, south: a ramp and an 8 m gap to jump;
//   - a flat left-hander into the south leg, east: a narrow bridge (7 m) on
//     the way;
//   - a left-hander north into the flyover leg: up a ramp onto the bridge
//     over the start straight (the crossover) and down the other side;
//   - a right-hander east along the north leg, a banked right-hander south
//     down the east leg, and a right-hander west onto the start straight.
//
// Every road is 12 m wide (the bridge 7) at y 0 (the flyover's deck 7 m up),
// edged with rails as high as a car (kitRail: a car pushed onto one can't
// go over it). Off the track (off a jump gone wrong) is the void: a pit, a wreck.
// Six gates: the start/finish line, the west leg, the narrow bridge, the
// flyover, the north leg, the east leg; a wreck comes back on the last one
// passed.
func RcCiPipeline() c.Map {
	const (
		hw   = 6.0  // half a road's width
		fly  = 7.0  // the flyover's deck
		bh   = 3.5  // half the narrow bridge's width
		ramp = 2.2  // the jump's lip
		sea  = -48. // the data sea's top (drawing only: the pit is far above it)
	)
	b := mapgen.New("rc_ci_pipeline").Mode(c.ModeRace)
	k := &raceKit{b: b, road: c.Tarmac, rail: c.Curb, post: c.Metal, banner: c.RaceGate}
	road := func(x0, z0, x1, z1 float64) { k.deck(x0, z0, x1, z1, 0) }
	railX, railZ, pillar, archX, archZ := k.railX, k.railZ, k.pillar, k.archX, k.archZ

	// The start straight (z -6..6, x -80..80), heading west, under the flyover (x -6..6). On its
	// north side the pit lane (z -13..-6, x 14..58: in at x 52..58, out at 14..20, an island of
	// kitRail between): a car driving through it is repaired (the race's only repair).
	road(-80, -hw, 80, hw)
	railX(-80, 14, -hw, -1, 0)
	railX(20, 52, -hw, -1, 0)
	railX(58, 80, -hw, -1, 0)
	railX(-80, 80, hw, 1, 0)
	road(14, -13, 58, -hw)
	b.Add(c.B(20, 0, -10, 52, 0.02, -9.6, c.RaceGate)) // the pit lane's line
	railX(14-kitRT, 58+kitRT, -13, -1, 0)
	railZ(-13, -hw-kitRT, 14, -1, 0) // (up to the straight's kitRail)
	railZ(-13, -hw-kitRT, 58, 1, 0)
	b.PitLane(20, -1, -13, 52, 4, -hw-kitRT)
	// The west hairpin's pad (x -92..-80, z -6..6): banked, the berms rising 2 m outward on the west and north.
	road(-92, -hw, -80, hw)
	b.Add(prefabs.Ramp(-98, -12, -92, hw, 0, kitBerm, c.RampNX, c.Tarmac), prefabs.Ramp(-92, -12, -80, -hw, 0, kitBerm, c.RampNZ, c.Tarmac))
	k.bermWall(-98-kitRT, -12-kitRT, -98, hw+kitRT)  // their top edges
	k.bermWall(-98, -12-kitRT, -80, -12)             //
	k.bermWall(-98, hw, -92-kitRT, hw+kitRT)         // and their ends (to the legs' rails)
	k.bermWall(-80, -12-kitRT, -80+kitRT, -hw-kitRT) //
	// The west leg (x -92..-80), south: flat, the jump's ramp (z 30..44, up to 2.2 m), the gap (z 44..52), the
	// landing and 40 m to brake for the corner.
	road(-92, hw, -80, 30)
	b.Add(prefabs.Ramp(-92, 30, -80, 44, 0, ramp, c.RampPZ, c.Metal))
	k.rampRails(c.RampPZ, 30, 44, -92-kitRT, -92, -80, -80+kitRT, ramp)
	road(-92, 52, -80, 92)
	railZ(hw, 44, -92, -1, 0)
	railZ(hw+kitRT, 44, -80, 1, 0)
	railZ(52, 92, -92, -1, 0)
	railZ(52, 80-kitRT, -80, 1, 0)
	// The south-west corner (x -92..-80, z 80..92): its outside kitRail is the south leg's.
	// The south leg (z 80..92), east: road to x -60, the narrow bridge (z 82.5..89.5) to -30, road to the corner.
	road(-80, 80, -60, 92)
	b.Add(c.B(-60, -1, 86-bh, -30, 0, 86+bh, c.Tarmac))
	road(-30, 80, -6, 92)
	railX(-80, -60, 80, -1, 0)
	railX(-60, -30, 86-bh, -1, 0)
	railX(-30, -6, 80, -1, 0)
	railX(-92, -60, 92, 1, 0)
	railX(-60, -30, 86+bh, 1, 0)
	railZ(80, 86-bh-kitRT, -60, 1, 0) // the bridge's ends: where the road steps in
	railZ(86+bh+kitRT, 92, -60, 1, 0)
	railZ(80, 86-bh-kitRT, -30, -1, 0)
	railZ(86+bh+kitRT, 92, -30, -1, 0)
	railX(-30, 6, 92, 1, 0)
	// The south-east corner (x -6..6, z 80..92) and the flyover leg (x -6..6), north: flat to z 50,
	// up a ramp to the deck at 7 m (z 16), the deck over the start straight (to z -16), down to z -50, flat on.
	road(-hw, 50, hw, 92)
	railZ(50, 92, hw, 1, 0)
	railZ(50, 80-kitRT, -hw, -1, 0)
	b.Add(prefabs.Ramp(-hw, 16, hw, 50, 0, fly, c.RampNZ, c.Tarmac))
	b.Add(c.B(-hw, fly-1, -16, hw, fly, 16, c.Tarmac))
	b.Add(prefabs.Ramp(-hw, -50, hw, -16, 0, fly, c.RampPZ, c.Tarmac))
	road(-hw, -92, hw, -50)
	for _, x := range [][2]float64{{-hw - kitRT, -hw}, {hw, hw + kitRT}} { // the deck's rails, and the ramps' (their slope, a kitRail higher)
		b.Add(c.B(x[0], fly, -16, x[1], fly+kitRail, 16, c.Curb))
		b.Add(c.W(x[0], kitRail, 16, x[1], fly+kitRail, 50, c.Curb, c.RampNZ))
		b.Add(c.W(x[0], kitRail, -50, x[1], fly+kitRail, -16, c.Curb, c.RampPZ))
		b.Add(c.B(x[0], 0, 16, x[1], kitRail, 50, c.Curb), c.B(x[0], 0, -50, x[1], kitRail, -16, c.Curb)) // under them, down to the deck (no gap at the ramps' feet)
	}
	railZ(-92, -50, -hw, -1, 0)
	railZ(-80+kitRT, -50, hw, 1, 0)
	railX(-hw, hw, -92, -1, 0)
	// The north leg (z -92..-80), east, to the banked north-east corner (x 80..92).
	road(hw, -92, 80, -80)
	railX(hw, 80, -80, 1, 0)
	road(80, -92, 92, -80)
	b.Add(prefabs.Ramp(80, -98, 92, -92, 0, kitBerm, c.RampNZ, c.Tarmac), prefabs.Ramp(92, -98, 98, -80, 0, kitBerm, c.RampPX, c.Tarmac))
	k.bermWall(80-kitRT, -98-kitRT, 98+kitRT, -98) // their top edges
	k.bermWall(98, -98, 98+kitRT, -80+kitRT)       //
	k.bermWall(80-kitRT, -98, 80, -92-kitRT)       // and their ends
	k.bermWall(92+kitRT, -80, 98, -80+kitRT)       //
	railX(hw, 80, -92, -1, 0)
	// The east leg (x 80..92), south, to the last corner (z -6..6) onto the start straight.
	road(80, -80, 92, hw)
	railZ(-80+kitRT, -hw-kitRT, 80, -1, 0)
	railZ(-80, hw, 92, 1, 0)
	railX(80, 92, hw, 1, 0)
	// Pillars under the roads, and the flyover's.
	for _, p := range [][3]float64{{-60, 0, -1}, {-30, 0, -1}, {30, 0, -1}, {60, 0, -1}, {-86, 20, -1}, {-86, 70, -1},
		{-70, 86, -1}, {-20, 86, -1}, {0, 70, -1}, {0, -70, -1}, {30, -86, -1}, {60, -86, -1}, {86, -50, -1}, {86, -20, -1},
		{-4, 10, fly - 1}, {4, 10, fly - 1}, {-4, -10, fly - 1}, {4, -10, fly - 1}} {
		pillar(p[0], p[1], p[2])
	}
	// Corner signs: a board of neon chevrons outside each corner, facing the
	// approach, chasing the way the road turns (on a post down into the void).
	sign := k.sign
	sign(-99.75, 2, -5, -99.5, 5, c.Chevron)   // the west hairpin (from the start straight: left)
	sign(-91, 0, 93.5, -81, 93.75, c.Chevron)  // the south-west corner (left)
	sign(7.5, 0, 81, 7.75, 91, c.Chevron)      // the south-east corner (left, up the flyover leg)
	sign(-5, 0, -93.75, 5, -93.5, c.ChevronR)  // the north end (right)
	sign(99.5, 2, -91, 99.75, -81, c.ChevronR) // the north-east berm (right)
	sign(81, 0, 7.5, 91, 7.75, c.ChevronR)     // the last corner (right, onto the start straight)
	// The data sea far below (falling to it is long over: the pit is 12 m down).
	b.Add(c.B(-260, sea-2, -260, 260, sea, 260, c.DataSea))
	b.Pit("void", -400, sea-50, -400, 400, -12, 400)

	// The gates, in driving order: the start/finish line, the west leg, the
	// narrow bridge, the flyover's deck, the north leg, the east leg.
	west, south, east, north := math.Pi/2, math.Pi, -math.Pi/2, 0.0 // yaw facing -x, +z, +x, -z
	gate := k.gate
	gate("start", 30, -1, -hw, 32, 5, hw, 24, 0, 0, west)
	archX(31, -hw, hw, 0)
	gate("the jump", -92, -1, 8, -80, 5, 10, -86, 0, 12, south)
	archZ(9, -92, -80, 0)
	gate("the narrow bridge", -46, -1, 80, -44, 5, 92, -38, 0, 86, east)
	archX(-45, 86-bh, 86+bh, 0)
	gate("the flyover", -hw, fly-0.5, -1, hw, fly+5, 1, 0, fly, -6, north)
	archZ(0, -hw, hw, fly)
	gate("the north leg", 40, -1, -92, 42, 5, -80, 48, 0, -86, east)
	archX(41, -92, -80, 0)
	gate("the east leg", 80, -1, -40, 92, 5, -38, 86, 0, -32, south)
	archZ(-39, 80, 92, 0)

	// The bots' racing line (internal/game ai_race.go), in driving order from
	// the grid: wide into each corner, the apex on the inside, out wide.
	// The power-ups (docs/racing.md "Power-ups"): on the line, the riskier
	// spots the better (over a jump's gap, on the narrow bridge).
	b.Pickup(c.PickupBonus, -40, 0, 1)
	b.Pickup(c.PickupBonus, -86, 2.8, 48) // in the air over the jump's gap
	b.Pickup(c.PickupFreeze, -40, 0, 86)  // the narrow bridge
	b.Pickup(c.PickupFlag, 0, fly, 0)     // on the flyover
	b.Pickup(c.PickupHotfix, 40, 0, -84)
	b.Pickup(c.PickupReorg, 86, 0, -50)
	b.Pickup(c.PickupCaffeine, 0, 0, -62) // down off the flyover
	b.RaceLine(
		[3]float64{60, 0, 0}, [3]float64{31, 0, 0}, [3]float64{0, 0, 0}, [3]float64{-40, 0, 0}, [3]float64{-66, 0, -2.5},
		[3]float64{-78, 0, -3}, [3]float64{-85, 0, 1}, [3]float64{-87, 0, 9}, [3]float64{-86, 0, 20}, // the west hairpin
		[3]float64{-86, 1.1, 37}, [3]float64{-86, 2.2, 43.5}, [3]float64{-86, 0, 56}, [3]float64{-86, 0, 66}, // the jump
		[3]float64{-87, 0, 77}, [3]float64{-84, 0, 85}, [3]float64{-76, 0, 86.5}, [3]float64{-66, 0, 86}, // the south-west corner
		[3]float64{-55, 0, 86}, [3]float64{-35, 0, 86}, [3]float64{-22, 0, 86}, // the narrow bridge
		[3]float64{-10, 0, 86.5}, [3]float64{-2, 0, 84}, [3]float64{0.5, 0, 76}, [3]float64{0, 0, 62}, // the south-east corner
		[3]float64{0, 3.5, 33}, [3]float64{0, 7, 16}, [3]float64{0, 7, -16}, [3]float64{0, 3.5, -33}, [3]float64{0, 0, -50}, // the flyover
		[3]float64{0, 0, -66}, [3]float64{-0.5, 0, -78}, [3]float64{3, 0, -85}, [3]float64{12, 0, -86.5}, // the north end
		[3]float64{40, 0, -86}, [3]float64{66, 0, -86}, [3]float64{79, 0, -87}, [3]float64{85, 0, -83}, [3]float64{86.5, 0, -74}, // the north-east berm
		[3]float64{86, 0, -45}, [3]float64{86, 0, -20}, [3]float64{86.5, 0, -9}, [3]float64{84, 0, -1.5}, [3]float64{76, 0, 0}, // the last corner
	)

	// The grid: eight slots two by two behind the line, facing west.
	for i := range 8 {
		x := 40 + float64(i/2)*7
		z := -3.0
		if i%2 == 1 {
			z = 3
		}
		b.Car("buggy", x, 0, z, west)
	}
	return b.
		TeamSpawns(c.Vibe, [3]float64{70, 0, -4.5}, [3]float64{70, 0, -1.5}, [3]float64{70, 0, 1.5}, [3]float64{70, 0, 4.5}).
		TeamSpawns(c.Artisan, [3]float64{75, 0, -4.5}, [3]float64{75, 0, -1.5}, [3]float64{75, 0, 1.5}, [3]float64{75, 0, 4.5}).
		BuyAroundSpawns(2).
		Meta("CI Pipeline: a figure eight of floating roads over the data sea: a banked hairpin, a jump over a gap, a narrow bridge, a flyover over the start straight. Low rails, a long way down.", 8).
		Category(c.Racing).
		Map()
}
