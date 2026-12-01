package sim

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content/maps"
)

// walk steps a body on lab_stunt with input in for secs at 100 Hz.
func walkOn(w *World, b *Body, in Input, secs float64) {
	for range int(secs * 100) {
		w.Step(b, in, 0.01)
	}
}

// On foot on the roads: a road's deck is ground (standing, walking along it,
// up the wall lane's ramp and down again), its side and a loop's climb are
// walls, a body falling onto it lands on it, and one jumps up onto it from
// the floor.
func TestHullsOnFoot(t *testing.T) {
	w, _ := stuntWorld(t)
	// Dropped over the roll lane's run-up: lands on the deck (0.6 up).
	b := NewBody(Vec3{maps.StuntRollX, 3, 100})
	walkOn(w, b, Input{}, 1)
	if !b.OnGround || math.Abs(b.Pos[1]-maps.StuntDeck) > 0.02 {
		t.Fatalf("landed: ground %v y %v", b.OnGround, b.Pos[1])
	}
	// Walks along it (yaw 0: -z) and stays on it.
	walkOn(w, b, Input{F: 1}, 2)
	if !b.OnGround || math.Abs(b.Pos[1]-maps.StuntDeck) > 0.02 || b.Pos[2] > 100-8 {
		t.Fatalf("walked: ground %v pos %v", b.OnGround, b.Pos)
	}
	// Up the wall lane's ramp (7 m over 40 m): on top, 7.6 m up; then down.
	b = NewBody(Vec3{maps.StuntWallX, maps.StuntDeck, maps.StuntLaneZ - 115})
	for b.Pos[2] > maps.StuntLaneZ-120-38 && b.Pos[2] < 1000 {
		w.Step(b, Input{F: 1}, 0.01)
	}
	if !b.OnGround || b.Pos[1] < 7 {
		t.Fatalf("up the ramp: ground %v pos %v", b.OnGround, b.Pos)
	}
	b.Yaw = math.Pi
	walkOn(w, b, Input{F: 1}, 10)
	if !b.OnGround || math.Abs(b.Pos[1]-maps.StuntDeck) > 0.02 {
		t.Fatalf("down the ramp: ground %v pos %v", b.OnGround, b.Pos)
	}
	// From the floor beside a road (its side 0.6 m up, more than a step):
	// walking into it stops; jumping gets onto it.
	b = NewBody(Vec3{maps.StuntRollX + 10, 0, 100})
	b.Yaw = math.Pi / 2 // facing -x
	walkOn(w, b, Input{F: 1}, 2)
	if b.Pos[1] > 0.01 || b.Pos[0] < maps.StuntRollX+6-R-0.05 {
		t.Fatalf("into the side: pos %v", b.Pos)
	}
	for range 100 {
		w.Step(b, Input{F: 1, Jump: true, JumpHeld: true}, 0.01)
	}
	walkOn(w, b, Input{F: 1}, 0.5)
	if !b.OnGround || math.Abs(b.Pos[1]-maps.StuntDeck) > 0.02 {
		t.Fatalf("jumped on: ground %v pos %v", b.OnGround, b.Pos)
	}
	// Up the loop: it gets steeper than ground and stops it; it never ends up
	// in the road.
	fr := laneFrames(maps.LabStunt(), "loop")
	b = NewBody(fr[150].P)
	b.Yaw = math.Atan2(-fr[150].F[0], -fr[150].F[2])
	top := 0.0
	for range 1500 {
		w.Step(b, Input{F: 1}, 0.01)
		top = math.Max(top, b.Pos[1])
		for _, i := range w.Grid.Near(Vec3{b.Pos[0] - R, b.Pos[1], b.Pos[2] - R}, Vec3{b.Pos[0] + R, b.Pos[1] + b.H, b.Pos[2] + R}) {
			if d, _, _ := roadOverlap(&w.Hulls[i], Vec3{b.Pos[0] - R, b.Pos[1] + 0.01, b.Pos[2] - R}, Vec3{b.Pos[0] + R, b.Pos[1] + b.H, b.Pos[2] + R}); d > 0.01 {
				t.Fatalf("in hull %d by %v at %v", i, d, b.Pos)
			}
		}
	}
	if top > 6 || top < 1 { // (where it passes 45°: the eased entry is wider than 9 m)
		t.Fatalf("up the loop: top %v", top)
	}
}

// A world without roads never looks at them (classic maps: same bits).
func TestHullsNone(t *testing.T) {
	m := maps.All["de_slop"]()
	if w := NewWorld(&m); len(w.Hulls) != 0 {
		t.Fatal("hulls on de_slop")
	}
}
