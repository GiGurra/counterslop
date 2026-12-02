package maps

import (
	"sort"
	"testing"
)

// One game, different maps (CLAUDE.md): a map changes physics only through
// named environment parameters; its Rules otherwise pin game rules (laps,
// tickets, loadouts, respawn) and the player movement model a whole map is
// built around (bhop, surf: docs/physics.md "Rules"). No map pins anything
// about a car: cars behave the same on every map (tk_602a504c; the car reads
// only the map's data: boxes, roads, water, pads, launchers, zones). A new
// key needs a line here saying why it is not per-map tuning.
var allowedRules = map[string]string{
	"mp_tickets":          "game rule: conquest tickets",
	"mp_gravityboots":     "game rule: the Gravity Override sold or worn (an item, the same everywhere)",
	"mp_loadout":          "game rule: what everyone starts with",
	"mp_nade_refill":      "game rule: grenades come back",
	"mp_buy_guns":         "game rule: the shop",
	"mp_respawn":          "game rule: respawning",
	"mp_respawntime":      "game rule: respawning",
	"mp_race_combat":      "game rule: a race with or without combat",
	"mp_race_races":       "game rule: races per match",
	"mp_race_laps":        "game rule: laps",
	"sv_movement":         "the player movement model the map is built for (bhop, surf)",
	"sv_airaccelerate":    "the player movement model the map is built for (surf)",
	"sv_autobunnyhopping": "the player movement model the map is built for (bhop, surf)",
	"sv_hook_recharge":    "the Gravity Override's hook (an item), pk_happy_path's void runs",
}

func TestMapRulesNoPerMapTuning(t *testing.T) {
	names := make([]string, 0, len(All))
	for n := range All {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		m := All[n]()
		for k := range m.Rules {
			if _, ok := allowedRules[k]; !ok {
				t.Errorf("%s pins %q: a map may change physics only through named environment parameters, never tune cars or a weapon per map (add it to allowedRules with its reason if it is a game rule)", n, k)
			}
		}
	}
}
