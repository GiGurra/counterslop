package game

import (
	"fmt"
	"math"
	"os"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/content/rng"
)

// TestAIBalanceSweep (AI_SWEEP=1, ~a minute): 3v3 bot matches, 10 seeds x 6
// minutes per map at bot_difficulty 3; prints each map's attacker (Vibe Coder)
// round wins and timeouts, the rounds planted at each site and the rounds the
// attackers went for each site (with how many of those they won). AI_SWEEP_SEEDS / AI_SWEEP_PER_TEAM change the size, AI_SWEEP_SEED0=20 plays seeds 21.. instead;
// AI_SWEEP_SOLID=0 plays with mp_solid_players 0 (players walk through each other) to compare.
// Each map also prints the kills after the plant by each side, and of the
// attackers killed then, how many from inside their view (|angle| < 1.1) and
// from outside (tk_e9df3431: guards watching the wrong ways in);
// AI_SWEEP_BEAR=1 prints each such kill's bearing from the Big Diff against
// the guards' retake routes.
// The target: attackers win 40-60% on every map, under 10% of rounds time out.
func TestAIBalanceSweep(t *testing.T) {
	if os.Getenv("AI_SWEEP") == "" {
		t.Skip("AI_SWEEP=1 to run")
	}
	seeds, perTeam := 10, 3
	if n, err := strconv.Atoi(os.Getenv("AI_SWEEP_SEEDS")); err == nil {
		seeds = n
	}
	if n, err := strconv.Atoi(os.Getenv("AI_SWEEP_PER_TEAM")); err == nil {
		perTeam = n
	}
	only := os.Getenv("AI_SWEEP_MAPS") // e.g. "de_hackathon,de_pipeline": just these
	for _, name := range maps.Order {
		if only != "" && !slices.Contains(strings.Split(only, ","), name) {
			continue
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			first, _ := strconv.Atoi(os.Getenv("AI_SWEEP_SEED0")) // another set of seeds: the noise in these numbers
			st := sweepMap(t, name, first, seeds, perTeam, 6)
			fmt.Printf("%-12s rounds %3d  attackers %3d (%2.0f%%)  timeouts %2d (%2.0f%%)  %v  plants (won) %v  attacked (won) %v\n", name, st.rounds,
				st.wins, 100*float64(st.wins)/float64(max(st.rounds, 1)), st.reasons["time"], 100*float64(st.reasons["time"])/float64(max(st.rounds, 1)), st.reasons, st.sites, st.attacked)
			fmt.Printf("%-12s post-plant kills: attackers %d defenders %d; attackers killed from in view %d, from outside %d\n", name, st.postKills[0], st.postKills[1], st.seen[0], st.seen[1])
		})
	}
}

type sweepStats struct {
	rounds, wins int
	reasons      map[string]int
	sites        map[string][2]int // per site: rounds planted there, and of those won by the attackers
	attacked     map[string][2]int // per site: rounds the attacker bots went for it, and of those won
	postKills    [2]int            // kills after the plant: by the attackers, by the defenders (tk_e9df3431)
	seen         [2]int            // attackers killed after the plant: the killer in their view, not
}

// sweepMap plays seeds first+1..first+seeds of map name, perTeam bots a side,
// minutes each.
func sweepMap(t *testing.T, name string, first, seeds, perTeam, minutes int) sweepStats {
	st := sweepStats{reasons: map[string]int{}, sites: map[string][2]int{}, attacked: map[string][2]int{}}
	for seed := first + 1; seed <= first+seeds; seed++ {
		s := authServer(t)
		s.Map = maps.All[name]()
		s.autoNav() // a map without a graph gets one, as on a changelevel (de_serverless)
		s.Seed(uint64(seed))
		s.cvars["mp_freezetime"] = "1"
		s.cvars["mp_round_restart_delay"] = "1"
		s.cvars["mp_respawn"] = "0"
		s.cvars["mp_warmup_time"] = "0" // the whole budget is rounds
		s.cvars["bot_difficulty"] = "3"
		s.cvars["mp_maxrounds"] = "1000" // one match: no rotating to the next map mid-sweep
		if v := os.Getenv("AI_SWEEP_SOLID"); v != "" {
			s.cvars["mp_solid_players"] = v
		}
		for range perTeam {
			s.addAI(content.Vibe)
			s.addAI(content.Artisan)
		}
		for _, p := range s.ordered() {
			// The bots' own rngs come from their ids: without this, every
			// seed plays the same match.
			p.ai.r = rng.New(uint32(seed)*2654435761 + uint32(p.ID)*40503 + 1)
		}
		over := false
		pl := plantTrace{} // AI_SWEEP_PLANT: this round's plant, as it played out
		last := map[*Player]int{}
		wasDead := map[*Player]bool{}
		for range minutes * 60 * SimHz / 10 {
			s.Step(10)
			if s.round.Bomb.State == BombPlanted { // guards killed after the plant: the killer in their view (|angle| < 1.1) or not
				var killer *Player
				for _, q := range s.ordered() {
					if q.Team == content.Artisan && q.Kills > last[q] {
						killer = q
					}
				}
				for _, v := range s.ordered() {
					if v.Team == content.Vibe && v.Dead && !wasDead[v] && killer != nil && v.ai != nil {
						yaw := math.Atan2(-(killer.Pos[0] - v.Pos[0]), -(killer.Pos[2] - v.Pos[2]))
						if os.Getenv("AI_SWEEP_BEAR") != "" {
							bp := s.round.Bomb.Pos
							fmt.Printf("BEAR %s site %s killer %.1f dist %.0f dy %.1f routes", name, s.round.Bomb.Site, math.Atan2(killer.Pos[0]-bp[0], killer.Pos[2]-bp[2]), math.Hypot(killer.Pos[0]-bp[0], killer.Pos[2]-bp[2]), killer.Pos[1]-bp[1])
							for _, r := range s.retakeRoutes() {
								fmt.Printf(" %.1f", math.Atan2(r[0]-bp[0], r[2]-bp[2]))
							}
							fmt.Println()
						}
						if math.Abs(angleDiff(yaw, v.ai.yaw)) < 1.1 {
							st.seen[0]++
						} else {
							st.seen[1]++
						}
					}
				}
			}
			for _, v := range s.ordered() {
				wasDead[v] = v.Dead
			}
			for _, p := range s.ordered() {
				if d := p.Kills - last[p]; d > 0 && s.round.Bomb.State == BombPlanted {
					if p.Team == content.Vibe {
						st.postKills[0] += d
					} else {
						st.postKills[1] += d
					}
				}
				last[p] = p.Kills
			}
			if os.Getenv("AI_SWEEP_PLANT") != "" {
				pl.step(s, name)
			}
			if s.round.Phase == PhaseOver && !over {
				st.rounds++
				st.reasons[s.round.Reason]++
				if s.round.Winner == content.Vibe {
					st.wins++
				}
				if a := s.aiAttack; os.Getenv("AI_SWEEP_PLANT") != "" && a.round == s.round.Number && a.site != "" && s.aiDefense.round == s.round.Number {
					// The site the attackers went for, the defenders posted there (forward ones apart) and elsewhere, the result.
					on, fwd, off := 0, 0, 0
					for _, p := range s.aiDefense.posts {
						switch {
						case p.site != a.site:
							off++
						case p.forward:
							fwd++
						default:
							on++
						}
					}
					fmt.Printf("ROUND %s %s posted %d forward %d elsewhere %d planted %v -> %s %s\n", name, a.site, on, fwd, off, s.round.Bomb.Site != "", s.round.Winner, s.round.Reason)
				}
				if a := s.aiAttack; a.round == s.round.Number && a.site != "" {
					c := st.attacked[a.site]
					c[0]++
					if s.round.Winner == content.Vibe {
						c[1]++
					}
					st.attacked[a.site] = c
				}
				if site := s.round.Bomb.Site; site != "" {
					c := st.sites[site]
					c[0]++
					if s.round.Winner == content.Vibe {
						c[1]++
					}
					st.sites[site] = c
				}
			}
			over = s.round.Phase == PhaseOver
		}
	}
	return st
}

// plantTrace (AI_SWEEP_PLANT=1, tk_e0cdabbc): one planted round, printed as it
// ends: the site, who lived at the plant (attackers, defenders), the seconds
// after the plant the split retake went in, the first defender came within
// 12 m of the Big Diff and the defuse began, the defuse's best progress, the
// post-plant kills by side and how the round ended.
type plantTrace struct {
	on                       bool
	at                       int64
	site                     string
	att, def                 int
	goT, nearT, defuseT, max float64
	kills                    [2]int
	alive                    map[int]bool
	deaths                   []string // each defender's death: metres from the Big Diff, s(taging) or g(oing in)
}

func (pl *plantTrace) step(s *Server, name string) {
	b := s.round.Bomb
	sec := func() float64 { return float64(s.tick-pl.at) / SimHz }
	if !pl.on && b.State == BombPlanted && s.round.Phase != PhaseOver {
		*pl = plantTrace{on: true, at: s.tick, site: b.Site, goT: -1, nearT: -1, defuseT: -1, alive: map[int]bool{}}
		for _, p := range s.ordered() {
			if !p.Dead {
				pl.alive[p.ID] = true
				if p.Team == content.Vibe {
					pl.att++
				} else {
					pl.def++
				}
			}
		}
	}
	if !pl.on {
		return
	}
	for _, p := range s.ordered() {
		if p.Dead && pl.alive[p.ID] {
			pl.alive[p.ID] = false
			if p.Team == content.Vibe {
				pl.kills[1]++
			} else {
				pl.kills[0]++
				ph := "s"
				if s.retakeGoing() {
					ph = "g"
				}
				pl.deaths = append(pl.deaths, fmt.Sprintf("%.0f%s", math.Hypot(p.Pos[0]-b.Pos[0], p.Pos[2]-b.Pos[2]), ph))
			}
		}
		if !p.Dead && p.Team == content.Artisan && pl.nearT < 0 && math.Hypot(p.Pos[0]-b.Pos[0], p.Pos[2]-b.Pos[2]) < 12 {
			pl.nearT = sec()
		}
	}
	if pl.goT < 0 && s.retakeGoing() {
		pl.goT = sec()
	}
	if b.State == BombPlanted && b.Progress > 0 {
		if pl.defuseT < 0 {
			pl.defuseT = sec()
		}
		pl.max = math.Max(pl.max, b.Progress)
	}
	if s.round.Phase == PhaseOver {
		fmt.Printf("PLANT %s %s att %d def %d go %.1f near %.1f defuse %.1f best %.2f kills att %d def %d -> %s %s deaths %v\n", name, pl.site, pl.att, pl.def,
			pl.goT, pl.nearT, pl.defuseT, pl.max, pl.kills[0], pl.kills[1], s.round.Winner, s.round.Reason, pl.deaths)
		*pl = plantTrace{}
	}
}
