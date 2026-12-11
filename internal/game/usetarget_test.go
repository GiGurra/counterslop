package game

import (
	"testing"

	"github.com/gigurra/counterslop/internal/sim"
)

// The touch USE (BtnUse|BtnUseHook, tk_84f95075): with nothing in use range it fires
// the Gravity Override's hook; next to something to use it uses it, as E does; the
// keyboard's E (no BtnUseHook) never hooks.

const touchUse = BtnUse | BtnUseHook
const lookDownAhead = -0.5 // the floor a few metres ahead: in the hook's reach

func TestTouchUseFiresTheHookWithNothingToUse(t *testing.T) {
	s, v, _, now := onSiteA(t)
	s.teleport(v, Vec3{v.Pos[0] - 30, v.Pos[1], v.Pos[2]}, 0, false, v.lastQueued) // off the site: nothing to use
	ticks(s, 20, now, map[*Player]Cmd{v: {}})
	s.setBoots(v, true)
	if s.useTarget(v) {
		t.Fatalf("at %v: something in use range, want nothing", v.Pos)
	}
	ticks(s, 1, now, map[*Player]Cmd{v: {B: BtnUse, Pitch: lookDownAhead}})
	if v.body.Hook.On {
		t.Fatal("E (no BtnUseHook) fired the hook")
	}
	ticks(s, 1, now, map[*Player]Cmd{v: {}})
	ticks(s, 1, now, map[*Player]Cmd{v: {B: touchUse, Pitch: lookDownAhead}})
	if !v.body.Hook.On {
		t.Fatal("touch USE with nothing to use: no hook")
	}
	ticks(s, 5, now, map[*Player]Cmd{v: {B: touchUse, Pitch: lookDownAhead}})
	if !v.body.Hook.On {
		t.Fatal("touch USE held: the hook let go")
	}
	ticks(s, 1, now, map[*Player]Cmd{v: {}})
	if v.body.Hook.On {
		t.Fatal("touch USE let go: the hook still on")
	}
}

func TestTouchUseUsesWhatIsInRange(t *testing.T) {
	s, v, _, now := onSiteA(t) // in a site with The Big Diff: E draws it
	s.setBoots(v, true)
	if !s.useTarget(v) {
		t.Fatal("in a site with The Big Diff: nothing to use")
	}
	ticks(s, 1, now, map[*Player]Cmd{v: {B: touchUse, Pitch: lookDownAhead}})
	if v.body.Hook.On || v.inv.Current != BombSlot {
		t.Fatalf("touch USE in a site: hook %v, holding %q; want The Big Diff drawn, no hook", v.body.Hook.On, v.inv.Current)
	}
	ticks(s, int(plantSecs*SimHz)+2, now, map[*Player]Cmd{v: {B: touchUse, Pitch: lookDownAhead}})
	if s.round.Bomb.State != BombPlanted {
		t.Fatalf("touch USE held in a site: bomb %+v, want planted", s.round.Bomb)
	}
}

// A use target coming into range mid-swing doesn't drop the swing, and the held USE
// doesn't start using it (the defuse) while it holds the hook.
func TestTouchUseKeepsTheSwingWhenATargetComes(t *testing.T) {
	s, _, a, now := onSiteA(t)
	s.setBoots(a, true)
	ticks(s, 1, now, map[*Player]Cmd{a: {B: touchUse, Pitch: lookDownAhead}})
	if !a.body.Hook.On {
		t.Fatal("touch USE with nothing to use: no hook")
	}
	// The Big Diff planted at a's feet: a defuse is in range now.
	s.round.Phase, s.round.Bomb.State, s.round.Bomb.Pos = PhasePlanted, BombPlanted, a.Pos
	if !s.useTarget(a) {
		t.Fatal("next to the planted Big Diff: nothing to use")
	}
	ticks(s, 3, now, map[*Player]Cmd{a: {B: touchUse, Pitch: lookDownAhead}})
	if !a.body.Hook.On || s.round.Bomb.Worker == a.ID {
		t.Fatalf("a defuse in range mid-swing: hook %v, defusing %v; want the swing kept", a.body.Hook.On, s.round.Bomb.Worker == a.ID)
	}
}

// Without the boots (a map without the hook), the touch USE is E.
func TestTouchUseWithoutBootsIsUse(t *testing.T) {
	s, v, _, now := onSiteA(t)
	s.teleport(v, Vec3{v.Pos[0] - 30, v.Pos[1], v.Pos[2]}, 0, false, v.lastQueued)
	ticks(s, 20, now, map[*Player]Cmd{v: {}})
	ticks(s, 1, now, map[*Player]Cmd{v: {B: touchUse, Pitch: lookDownAhead}})
	if v.body.Hook.On {
		t.Fatal("no boots: the touch USE fired a hook")
	}
}

// UseHook and UseButtons on their own: the press only on USE's down edge with nothing
// in range; held, only while the hook is latched; the use rules don't see that USE.
func TestUseHookRule(t *testing.T) {
	boots := &sim.Body{Boots: true}
	hooked := &sim.Body{Boots: true, Hook: sim.Hook{On: true}}
	for _, tc := range []struct {
		name        string
		c           Cmd
		prevB       int
		body        *sim.Body
		hold, press bool
	}{
		{"press, nothing in range", Cmd{B: touchUse}, 0, boots, true, true},
		{"press, a target", Cmd{B: touchUse, UseT: true}, 0, boots, false, false},
		{"E, no flag", Cmd{B: BtnUse}, 0, boots, false, false},
		{"no boots", Cmd{B: touchUse}, 0, &sim.Body{}, false, false},
		{"held, hooked", Cmd{B: touchUse, UseT: true}, BtnUse, hooked, true, false},
		{"held, missed (not hooked)", Cmd{B: touchUse}, BtnUse, boots, false, false},
		{"flag without USE", Cmd{B: BtnUseHook}, 0, boots, false, false},
	} {
		hold, press := UseHook(tc.c, tc.prevB, tc.body)
		if hold != tc.hold || press != tc.press {
			t.Errorf("%s: hold %v press %v, want %v %v", tc.name, hold, press, tc.hold, tc.press)
		}
		if b := UseButtons(tc.c, tc.prevB, tc.body); (b&BtnUse != 0) == tc.hold && tc.c.B&BtnUse != 0 {
			t.Errorf("%s: the use rules see USE %v, want %v", tc.name, b&BtnUse != 0, !tc.hold)
		}
		in := MoveInput(tc.c, tc.prevB, tc.body)
		if in.Hook != tc.hold || in.HookPress != tc.press {
			t.Errorf("%s: MoveInput hook %v press %v, want %v %v", tc.name, in.Hook, in.HookPress, tc.hold, tc.press)
		}
	}
}
