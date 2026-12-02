package game

import (
	"testing"
	"time"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
)

// serverlessServer: de_serverless with two players (and a bot), live (warmup
// false) or in warmup.
func serverlessServer(t *testing.T, warmup bool, bots ...string) (*Server, *Player, *Player, *time.Time) {
	t.Helper()
	s, v, a := econServer(t)
	s.Weapons = registry(t)
	s.Map = maps.DeServerless()
	s.autoNav() // as on a changelevel: the bots walk its graph
	s.round = newRound()
	s.cvars["mp_freezetime"] = "0"
	s.cvars["mp_respawn"] = "0"
	if !warmup {
		s.cvars["mp_warmup_time"] = "0"
	} else {
		s.cvars["mp_warmup_time"] = "600"
	}
	for _, team := range bots {
		s.addAI(team)
	}
	now := time.Now()
	for _, p := range []*Player{v, a} {
		s.queueCmds(p, []Cmd{{Seq: 1}})
	}
	s.simTick(now)
	ticks(s, 3, &now, nil)
	if want := map[bool]string{false: PhaseLive, true: PhaseWarmup}[warmup]; s.round.Phase != want {
		t.Fatalf("phase %q, want %q", s.round.Phase, want)
	}
	return s, v, a, &now
}

// tk_4a6d5216: thrown off de_serverless sideways (off the Artisans' island
// east, a pad's or a hook's fling), past the map's bounds + outOfWorldMargin
// and outside the void's pit (it is under the platforms): in a live round
// that is a fall death as a pit's (dead, burst, in the feed), not a trip home
// alive; in warmup the body is still sent home at once.
func TestFlungOutOfTheWorldDiesInALiveRound(t *testing.T) {
	s, v, _, now := serverlessServer(t, false)
	if lo, hi := MapBounds(s.Map.Boxes); hi[0]+outOfWorldMargin > s.Map.Pits[0].Max[0] || lo[1]-outOfWorldMargin < s.Map.Pits[0].Max[1] {
		t.Fatalf("the test's fling expects the sides' line inside the pit's x and above its top: bounds %v %v, pit %+v", lo, hi, s.Map.Pits[0])
	}
	fling(v, Vec3{77, 1, 11}, Vec3{60, 8, 0})
	burst(s, v, 60, Cmd{}, now)
	if !v.Dead || !v.Burst {
		t.Fatalf("flung out of the world in a live round: dead %v burst %v at %v", v.Dead, v.Burst, v.Pos)
	}
	if s.pitAt(v.Pos) != nil {
		t.Fatalf("it went through the pit (%v): the test doesn't test the out-of-world line", v.Pos)
	}
}

func TestFlungOutOfTheWorldInWarmupGoesHome(t *testing.T) {
	s, v, _, now := serverlessServer(t, true)
	fling(v, Vec3{77, 1, 11}, Vec3{60, 8, 0})
	burst(s, v, 60, Cmd{}, now)
	if v.Dead {
		t.Fatal("dead in warmup: sent home instead")
	}
	if v.Pos[0] > 0 || v.Pos[1] < -1 { // the Vibe's spawn island is west, at y 0
		t.Fatalf("not home: %v", v.Pos)
	}
}

// A bot (ai.go: it runs commands as a player does) flung off the same way in
// a live round is dead too (the operator saw one come straight back into the fight).
func TestBotFlungOutOfTheWorldDies(t *testing.T) {
	s, _, _, now := serverlessServer(t, false, content.Artisan)
	var bot *Player
	for _, p := range s.ordered() {
		if p.AI {
			bot = p
		}
	}
	if bot == nil || bot.body == nil || bot.Dead {
		t.Fatalf("no bot in play before the fling: %+v", bot)
	}
	fling(bot, Vec3{77, 1, 11}, Vec3{60, 8, 0})
	for range 120 {
		s.tickAI() // as the server's tick: the bot queues its command, it runs as anyone's (server.go)
		ticks(s, 1, now, nil)
		if bot.Dead {
			break
		}
	}
	if !bot.Dead || !bot.Burst {
		t.Fatalf("the bot flung out of the world: dead %v burst %v at %v", bot.Dead, bot.Burst, bot.Pos)
	}
}
