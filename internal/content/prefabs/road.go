package prefabs

import (
	"math"

	c "github.com/gigurra/counterslop/internal/content"
)

// Road pieces (docs/stunt-racing.md): the shapes a track is built from, as
// content.RoadPiece lists for a content.Road. Each takes the road's frame as it
// comes in and, unless it says otherwise, leaves it as level as it found it
// (a Turn turns, a Ramp climbs and levels out, a Loop comes back round). Signs:
// a positive angle turns left (yaw), noses up (pitch) and lowers the right
// side (roll). Angles in radians.

// Piece kinds (RoadPiece.Kind): what the drawing and the bots make of it.
const (
	KindStraight = "straight"
	KindTurn     = "turn"
	KindBank     = "bank"
	KindRamp     = "ramp"
	KindLoop     = "loop"
	KindSpiral   = "spiral"
	KindRoll     = "roll"
	KindWall     = "wall"
	KindKicker   = "kicker"
	KindLanding  = "landing"
)

// RoadProfile is a common cross-section: a deck w wide and 0.6 m deep, 0.3 m
// curbs 0.8 m wide, walls (wallL, wallR high; 0 none) 0.4 m thick.
func RoadProfile(w, wallL, wallR float64, deck, curb, wall string) c.RoadProfile {
	return c.RoadProfile{Width: w, Thick: 0.6, CurbW: 0.8, CurbH: 0.3, WallL: wallL, WallR: wallR, WallT: 0.4, Deck: deck, Curb: curb, Wall: wall}
}

// RoadStraight is l m straight ahead.
func RoadStraight(l float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindStraight, Len: l}}
}

// RoadTurn is a flat corner of radius r through angle a (+ left), eased in and out
// (its tightest radius about 20% under r).
func RoadTurn(r, a float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindTurn, Len: r * math.Abs(a), Yaw: a, Ease: 0.25}}
}

// RoadBank rolls the road by a over l m (+ right side down), eased.
func RoadBank(l, a float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindBank, Len: l, Roll: a, Ease: 0.5}}
}

// RoadBanked is a corner of radius r through a (+ left) banked by bank (> 0: the
// inside down), banking in and out over l m on either side.
func RoadBanked(r, a, bank, l float64) []c.RoadPiece {
	b := bank
	if a > 0 { // a left corner: its inside is the left: right side up
		b = -bank
	}
	// Turning about the world's vertical with the deck banked by b: the body
	// rates are the vertical in the banked frame.
	out := RoadBank(l, b)
	out = append(out, c.RoadPiece{Kind: KindTurn, Len: r * math.Abs(a), Pitch: -a * math.Sin(b), Yaw: a * math.Cos(b), Ease: 0.15})
	return append(out, RoadBank(l, -b)...)
}

// RoadRamp climbs rise m over l m (rise < 0: descends) and levels out: an S of
// two eased pitch arcs, the slope steepest in the middle.
func RoadRamp(l, rise float64) []c.RoadPiece {
	// Two arcs of half the length each, turning by +p and -p: the S rises by
	// about (l/2)·sin(p)·2·(the eased arc's share). Solve p by bisection on the
	// arc's exact rise (constant-rate arc: h = (L/p)(1 - cos p) per arc).
	half := l / 2
	lo, hi := 0.0, math.Pi/2
	want := math.Abs(rise) / 2
	for range 60 {
		p := (lo + hi) / 2
		if half/p*(1-math.Cos(p)) < want {
			lo = p
		} else {
			hi = p
		}
	}
	p := (lo + hi) / 2
	if rise < 0 {
		p = -p
	}
	return []c.RoadPiece{{Kind: KindRamp, Len: half, Pitch: p}, {Kind: KindRamp, Len: half, Pitch: -p}}
}

// RoadLoop is a vertical loop of mean radius r (eased: tighter at the top, as
// a clothoid loop) that comes out about shift m to the right of where it went
// in (< 0: the left): a helix round a level axis across the road. It turns
// right by the helix's angle over l m to wind in and back over l m after;
// with l = 0 it doesn't: the road must come in at RoadLoopAngle already (a
// car driving straight then goes round it without steering).
func RoadLoop(r, shift, l float64) []c.RoadPiece {
	b := RoadLoopAngle(r, shift, l)
	s, co := math.Sin(b), math.Cos(b)
	helix := c.RoadPiece{Kind: KindLoop, Len: 2 * math.Pi * r / co, Pitch: 2 * math.Pi * co, Roll: 2 * math.Pi * s, Ease: 0.2}
	if l <= 0 {
		return []c.RoadPiece{helix}
	}
	return []c.RoadPiece{{Kind: KindLoop, Len: l, Yaw: -b, Ease: 0.5}, helix, {Kind: KindLoop, Len: l, Yaw: b, Ease: 0.5}}
}

// RoadLoopAngle is the angle (rad, + to the right) a RoadLoop(r, shift, l)
// runs at to its entry's line while it winds.
func RoadLoopAngle(r, shift, l float64) float64 {
	// The helix moves 2πr·tan(b) along its axis, the two turns about l·b
	// more: solve for b.
	lo, hi := -1.2, 1.2
	for range 60 {
		m := (lo + hi) / 2
		if 2*math.Pi*r*math.Tan(m)+l*m < shift {
			lo = m
		} else {
			hi = m
		}
	}
	return (lo + hi) / 2
}

// RoadSpiral is a helix round a vertical axis: turns full turns (+ left) of radius
// r rising rise m (< 0: down), banked by bank towards its axis. It pitches and
// banks in over l m first and back out over l m after (those transitions add
// to the turn: the spiral itself is exact).
func RoadSpiral(r, turns, rise, bank, l float64) []c.RoadPiece {
	th := 2 * math.Pi * turns // the world yaw
	al := math.Atan(rise / (math.Abs(th) * r))
	b := bank
	if th > 0 {
		b = -bank
	}
	// The vertical in the frame pitched by al then rolled by b.
	sp, cp := math.Sin(al), math.Cos(al)
	sb, cb := math.Sin(b), math.Cos(b)
	hl := math.Abs(th) * r / cp
	out := []c.RoadPiece{{Kind: KindSpiral, Len: l, Pitch: al, Ease: 0.5}, {Kind: KindSpiral, Len: l, Roll: b, Ease: 0.5}}
	out = append(out, c.RoadPiece{Kind: KindSpiral, Len: hl, Pitch: -th * sb * cp, Yaw: th * cb * cp, Roll: th * sp})
	return append(out, c.RoadPiece{Kind: KindSpiral, Len: l, Roll: -b, Ease: 0.5}, c.RoadPiece{Kind: KindSpiral, Len: l, Pitch: -al, Ease: 0.5})
}

// RoadBarrelRoll is a corkscrew: the road winds once round a straight axis at
// radius r, its deck facing the axis (the car on the inside of a tube), its
// centre line at angle al to the axis; it turns left by al over l m to wind
// in and back over l m after. The axis is left of the entry's line.
func RoadBarrelRoll(r, al, l float64) []c.RoadPiece {
	s, co := math.Sin(al), math.Cos(al)
	return []c.RoadPiece{
		{Kind: KindRoll, Len: l, Yaw: al, Ease: 0.5},
		{Kind: KindRoll, Len: 2 * math.Pi * r / s, Pitch: 2 * math.Pi * s, Roll: 2 * math.Pi * co},
		{Kind: KindRoll, Len: l, Yaw: -al, Ease: 0.5},
	}
}

// RoadCorkscrew is a barrel roll with no turn into it: the road winds once
// round a straight tube of radius r whose axis lies at angle al to the
// entry's heading (to the right of it: the car climbs the tube's left wall,
// over its top and down its right one), the deck facing the axis. Its rates
// ease in and out over e of its length (still one exact turn about the same
// axis: it leaves on its entry's heading, upright, beside it). Round the tube
// a car goes at v·sin al: upside down it needs v ≥ √(g·r)/sin al (the corner's
// v²·sin²al/r into the deck at least g) (docs/stunt-racing.md).
func RoadCorkscrew(r, al, e float64) []c.RoadPiece {
	s, co := math.Sin(al), math.Cos(al)
	l := 2 * math.Pi * r / (s * (1 - e)) // eased, its middle at radius r
	return []c.RoadPiece{{Kind: KindRoll, Len: l, Pitch: 2 * math.Pi * s, Roll: 2 * math.Pi * co, Ease: e}}
}

// RoadWallRide rolls the road up onto its side by a (+ right side down: a wall on
// the right) over l m, holds it for hold m, and rolls it back over l m.
func RoadWallRide(a, l, hold float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindWall, Len: l, Roll: a, Ease: 0.5}, {Kind: KindWall, Len: hold}, {Kind: KindWall, Len: l, Roll: -a, Ease: 0.5}}
}

// RoadWallCurve is a curved wall ride: a corner through angle a (+ left)
// whose bank steepens from flat toward vertical (bank, rad) over its first in
// m, holds, and eases back flat over its last in m, turning about the world's
// vertical all the way (the road stays level). Its radius is r where the bank
// holds; in the transitions the turn follows the bank (curvature ∝ sin of the
// bank: no corner on the flat, where only the tyres would hold it). A car is
// held on by the corner (v²/r into the deck) and its tyres' friction against
// gravity sliding it down: on a bank θ it needs v² ≥ g·r·(tanθ − μ)/(1 + μ·tanθ)
// (docs/stunt-racing.md).
func RoadWallCurve(r, a, bank, in float64) []c.RoadPiece {
	const n = 8 // segments over each transition: the bank on a smoothstep
	sg := 1.0
	if a > 0 { // a left corner: its inside is the left: left side down
		sg = -1
	}
	k := 1 / r // the hold's curvature
	seg := func(l, b0, b1 float64) c.RoadPiece {
		bm := (b0 + b1) / 2 // the body rates of a turn about the vertical, at the mean bank
		t := math.Copysign(k*math.Sin(bm)/math.Sin(bank)*l, a)
		return c.RoadPiece{Kind: KindWall, Len: l, Roll: sg * (b1 - b0), Yaw: t * math.Cos(bm), Pitch: -sg * t * math.Sin(bm)}
	}
	smooth := func(x float64) float64 { return x * x * (3 - 2*x) }
	var into, outof []c.RoadPiece
	turned := 0.0 // the angle the transitions turn
	for i := range n {
		b0, b1 := bank*smooth(float64(i)/n), bank*smooth(float64(i+1)/n)
		into = append(into, seg(in/n, b0, b1))
		outof = append([]c.RoadPiece{seg(in/n, b1, b0)}, outof...)
		turned += 2 * k * math.Sin((b0+b1)/2) / math.Sin(bank) * in / n
	}
	out := append(into, seg((math.Abs(a)-turned)*r, bank, bank))
	return append(out, outof...)
}

// RoadBoost is a straight boost pad l m long pushing a car up to v m/s, or
// its top + sim.CarPadOver if more, for sim.CarPadTime after it
// (RoadPiece.Boost; drawn as content.BoostPad).
func RoadBoost(l, v float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindStraight, Len: l, Boost: v}}
}

// RoadBoostCap is RoadBoost pushing every car up to v m/s and no further (a
// stunt's pad, tuned for that speed: the corkscrew's), as long and as loud.
func RoadBoostCap(l, v float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindStraight, Len: l, Boost: v, BoostCap: true}}
}

// RoadKicker is a jump's lip: the road noses up by a over l m (eased in, the
// slope full at its end). The road ends there.
func RoadKicker(a, l float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindKicker, Len: l, Pitch: a, Ease: 0.5}}
}

// RoadLanding levels a road that starts sloping down by a (its Road.Pitch = -a)
// over l m.
func RoadLanding(a, l float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindLanding, Len: l, Pitch: a, Ease: 0.5}}
}

// RoadKnoll bends a road down by a over l m at a constant rate (no ease): a
// jump's landing hill, steepening under the cars' flights as they fall.
func RoadKnoll(a, l float64) []c.RoadPiece {
	return []c.RoadPiece{{Kind: KindLanding, Len: l, Pitch: -a}}
}

// RoadPieces joins piece lists.
func RoadPieces(ls ...[]c.RoadPiece) []c.RoadPiece {
	var out []c.RoadPiece
	for _, l := range ls {
		out = append(out, l...)
	}
	return out
}

// RoadWithMinSpeed is ls with MinSpeed v on every piece (the speed a car needs
// coming in: the bots' floor, the HUD's chevrons).
func RoadWithMinSpeed(v float64, ls []c.RoadPiece) []c.RoadPiece {
	out := make([]c.RoadPiece, len(ls))
	for i, p := range ls {
		p.MinSpeed = v
		out[i] = p
	}
	return out
}
