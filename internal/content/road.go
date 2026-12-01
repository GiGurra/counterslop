package content

// Roads (docs/stunt-racing.md): a road is a start frame and a chain of
// pieces, each a length plus the turn its frame makes over it (body-frame
// angles: yaw about the deck's up, pitch about its right, roll about its
// forward) and a sideways shift. internal/sim CompileRoads turns them into
// convex hulls, on the server and (the same generated code) on the client:
// the map carries only these definitions.
//
// No field is omitempty: the client reads the map's JSON into the generated
// code as is, so a missing number would be undefined there, not 0.

// Road is one stretch of road: open at both ends (a jump's gap between two
// roads) or closed (Closed: the last piece ends where the first starts; a
// map test checks it, nothing fixes it up).
type Road struct {
	Name     string        `json:"name"`
	Pos      [3]float64    `json:"pos"`   // the start: the centre line on the deck's surface
	Yaw      float64       `json:"yaw"`   // the start's heading (as a player's: 0 faces -z, + turns left)
	Pitch    float64       `json:"pitch"` // nose up
	Roll     float64       `json:"roll"`  // right side down
	Profiles []RoadProfile `json:"profiles"`
	Pieces   []RoadPiece   `json:"pieces"`
	Closed   bool          `json:"closed"`
}

// RoadProfile is a cross-section: the deck (Width wide, Thick deep under its
// surface), a curb on each side (CurbW wide, CurbH over the deck; 0: none)
// and a wall outside each curb (WallL, WallR over the deck; 0: none; WallT
// thick, from the deck's underside up), and their materials.
type RoadProfile struct {
	Width float64 `json:"width"`
	Thick float64 `json:"thick"`
	CurbW float64 `json:"curbW"`
	CurbH float64 `json:"curbH"`
	WallL float64 `json:"wallL"`
	WallR float64 `json:"wallR"`
	WallT float64 `json:"wallT"`
	Deck  string  `json:"deck"`
	Curb  string  `json:"curb"`
	Wall  string  `json:"wall"`
}

// RoadPiece is one piece: Len m of centre line over which the frame turns by
// Yaw, Pitch and Roll (radians, body frame: + left, + nose up, + right side
// down); the centre line always runs along the frame's forward (a loop that
// comes out beside its entry is a helix: prefabs.RoadLoop). The turn rates follow
// a trapezoid: they ramp up from 0 over the first Ease share of the piece and
// down to 0 over the last (0 <= Ease <= 0.5; 0: constant), the totals exact
// either way (eased pieces join without a kink in curvature). Profile is the
// cross-section (an index into Road.Profiles). Kind names the piece for the
// look and the bots ("straight", "turn", "loop", "roll", "wall", "kicker",
// ...); MinSpeed is the speed (m/s) a car needs coming into it (0: none);
// Boost makes the piece's deck a boost pad: a car with a wheel on it is pushed
// forwards (for sim.CarPadTime after it) up to Boost m/s or its own top speed
// + sim.CarPadOver if more, BoostCap: exactly up to Boost (a stunt's pad, the
// corkscrew's: tuned for that speed) (0: none; the deck drawn as BoostPad).
type RoadPiece struct {
	Kind     string  `json:"kind"`
	Len      float64 `json:"len"`
	Yaw      float64 `json:"yaw"`
	Pitch    float64 `json:"pitch"`
	Roll     float64 `json:"roll"`
	Ease     float64 `json:"ease"`
	Profile  int     `json:"profile"`
	MinSpeed float64 `json:"minSpeed"`
	Boost    float64 `json:"boost,omitempty"`
	BoostCap bool    `json:"boostCap,omitempty"`
}

// Road parts: which part of the cross-section a hull is.
const (
	RoadDeck  = 0
	RoadCurbL = 1
	RoadCurbR = 2
	RoadWallL = 3
	RoadWallR = 4
)
