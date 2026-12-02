package game

import (
	"math"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
)

// After the plant the attacker bots by the Big Diff hold the retake routes,
// one each, instead of turning at random on the bomb (tk_e9df3431): on
// de_slop with the Big Diff in B's middle, two guards facing the same way
// end up looking down two different ways the defenders come in.
func TestGuardsHoldTheRetakeRoutes(t *testing.T) {
	s := authServer(t)
	s.Map = maps.All["de_slop"]()
	s.autoNav()
	s.Seed(1)
	g1, g2 := s.addAI(content.Vibe), s.addAI(content.Vibe)
	d := s.addAI(content.Artisan)
	s.Step(1)
	bomb := s.mustSite("B")
	s.round.Phase, s.round.Number = PhasePlanted, 1
	s.round.Bomb = bombState{State: BombPlanted, Pos: bomb}
	s.round.endsAt = s.now.Add(secs(1000))
	routes := s.retakeRoutes()
	if len(routes) < 2 {
		t.Fatalf("retake routes into B: %v, want 2 or more", routes)
	}
	for _, r := range routes {
		if dd := math.Hypot(r[0]-bomb[0], r[2]-bomb[2]); dd < 4 || dd > aiRetakeSight+0.5 {
			t.Errorf("retake route watched at %s, %.1f m from the bomb", v3(r), dd)
		}
	}
	for i, g := range []*Player{g1, g2} {
		g.ai.round, g.ai.site = 1, "B"
		g.Dead, g.HP = false, maxHP
		put(s, g, Vec3{bomb[0] + float64(i)*1.5 - 0.75, bomb[1], bomb[2]})
		g.Yaw, g.ai.yaw = 0, 0
	}
	d.Dead, d.HP = false, maxHP
	put(s, d, Vec3(s.Map.TeamSpawns[content.Artisan][0])) // far off: it walks in, unseen yet
	for range int(1.5 * SimHz) {
		s.Step(1)
		if s.round.Phase != PhasePlanted {
			t.Fatalf("the round ended: %s", s.round.Reason)
		}
	}
	faced := map[int]bool{}
	for _, g := range []*Player{g1, g2} {
		best, bi := math.Inf(1), -1
		for i, r := range routes {
			want := math.Atan2(-(r[0] - g.Pos[0]), -(r[2] - g.Pos[2]))
			if dd := math.Abs(angleDiff(g.Yaw, want)); dd < best {
				best, bi = dd, i
			}
		}
		if best > 0.3 {
			t.Fatalf("guard %d at %s faces yaw %.2f: no retake route within 0.3 rad (routes %v)", g.ID, v3(g.Pos), g.Yaw, routes)
		}
		faced[bi] = true
	}
	if len(faced) != 2 {
		t.Fatalf("both guards hold the same route")
	}
}

// Retakes split (tk_e9df3431): two defender bots from spawn take B's two ways
// in, one each, wait at their stages out of the bomb's sight until both are
// there, then go in together: both staged at once before either reaches the
// Big Diff, and both on the move again within a second of each other.
func TestDefendersSplitTheRetake(t *testing.T) {
	s := authServer(t)
	s.Map = maps.All["de_slop"]()
	s.autoNav()
	s.Seed(1)
	v := s.addAI(content.Vibe) // a dead attacker: the round stays on
	d1, d2 := s.addAI(content.Artisan), s.addAI(content.Artisan)
	s.Step(1)
	v.Dead, v.HP = true, 0
	bomb := s.mustSite("B")
	s.round.Phase, s.round.Number = PhasePlanted, 1
	s.round.Bomb = bombState{State: BombPlanted, Pos: bomb}
	s.round.endsAt = s.now.Add(secs(1000))
	stages := s.retakeStages()
	if len(stages) < 2 {
		t.Fatalf("B's stages: %v", stages)
	}
	sp := s.Map.TeamSpawns[content.Artisan]
	for i, d := range []*Player{d1, d2} {
		d.ai.round, d.ai.site = 1, "B"
		d.Dead, d.HP = false, maxHP
		put(s, d, Vec3(sp[i%len(sp)]))
	}
	at := func(d *Player) int {
		for i, st := range stages {
			if math.Hypot(d.Pos[0]-st[0], d.Pos[2]-st[2]) < 2.5 {
				return i
			}
		}
		return -1
	}
	both := false
	for n := 0; n < 40*SimHz; n++ {
		s.Step(1)
		if a, b := at(d1), at(d2); a >= 0 && b >= 0 && a != b {
			both = true
		}
		if s.round.Bomb.Worker != 0 || s.round.Reason == "defused" {
			break
		}
		for _, d := range []*Player{d1, d2} {
			if math.Hypot(d.Pos[0]-bomb[0], d.Pos[2]-bomb[2]) < 3 && !both {
				t.Fatalf("defender %d at the Big Diff before both were staged (stages %v)", d.ID, stages)
			}
		}
	}
	if !both {
		t.Fatalf("never both at their own stages (at %s, %s; stages %v)", v3(d1.Pos), v3(d2.Pos), stages)
	}
	if s.round.Bomb.Worker == 0 && s.round.Reason != "defused" {
		t.Fatalf("no defuse after the split: at %s, %s", v3(d1.Pos), v3(d2.Pos))
	}
}

// Ways in from where the defenders stand (tk_e0cdabbc): two defender bots by
// two of B's stages, the first by id at the far one (its rank's way in a
// walk over aiRankWalk away), take the stages next to them, not the ones
// their rank gives (de_hackathon's rotating defenders walked across the map
// to a stage and the split went in on its timer, apart). Short walks keep
// the rank (TestDefendersSplitTheRetake).
func TestRetakeTakesTheNearestWayIn(t *testing.T) {
	s := authServer(t)
	s.Map = maps.All["de_slop"]()
	s.autoNav()
	s.Seed(1)
	v := s.addAI(content.Vibe)
	d1, d2 := s.addAI(content.Artisan), s.addAI(content.Artisan)
	s.Step(1)
	v.Dead, v.HP = true, 0
	s.round.Phase, s.round.Number = PhasePlanted, 1
	s.round.Bomb = bombState{State: BombPlanted, Pos: s.mustSite("B")}
	s.round.endsAt = s.now.Add(secs(1000))
	st := s.retakeStages()
	if len(st) < 3 {
		t.Fatalf("B's stages: %v", st)
	}
	// The first by id stands by the third stage, the second by the first
	// (3 m further out from the Big Diff: not on it yet).
	b := s.round.Bomb.Pos
	out := func(at Vec3) Vec3 {
		dx, dz := at[0]-b[0], at[2]-b[2]
		l := math.Hypot(dx, dz)
		return Vec3{at[0] + 3*dx/l, at[1], at[2] + 3*dz/l}
	}
	for _, c := range []struct {
		d  *Player
		at Vec3
	}{{d1, out(st[2])}, {d2, out(st[0])}} {
		c.d.ai.round, c.d.ai.site = 1, "B"
		c.d.Dead, c.d.HP = false, maxHP
		put(s, c.d, c.at)
	}
	for i, d := range []*Player{d1, d2} {
		stage, _, ok := s.retakeStage(d)
		want := st[[]int{2, 0}[i]]
		if !ok || math.Hypot(stage[0]-want[0], stage[2]-want[2]) > 0.5 {
			t.Fatalf("defender %d at %s: stage %s (ok %v), want the one it stands at, %s (stages %v)", d.ID, v3(d.Pos), v3(stage), ok, v3(want), st)
		}
	}
}
