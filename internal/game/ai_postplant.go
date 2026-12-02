package game

import (
	"math"
	"sort"

	"github.com/gigurra/counterslop/internal/content"
)

// After the plant (tk_e9df3431): the attackers guarding the Big Diff hold the
// ways the defenders retake it from, one each, instead of standing on it
// turning at random while the defenders peek them one at a time.

const (
	aiGuardNear   = 7.0                // closer than this to the planted Big Diff a guard holds its retake route
	aiRetakeSight = 35.0               // metres: a retake route is watched where the bomb first sees it, this close at most
	aiEyeUp       = 1.5                // a standing eye over the feet (retakeRoutes' lines of sight)
	aiRetakeArc   = 0.6                // rad: points within this bearing of each other (from the bomb) are one way in
	aiGuardSwitch = int64(2.5 * SimHz) // a guard with more than one route turns to its next this often
)

// retakeRoutes: where the defenders retaking the planted Big Diff first come
// into sight of it, one point per way in: on the walk to it from every nav
// node, the first point (coming in) the bomb sees from a guard's eye height,
// within aiRetakeSight; grouped by bearing from the bomb (within aiRetakeArc:
// one way in), each way's point the farthest out; ordered by the walk from
// the defenders' spawn (the likeliest retake first). Defenders shoot from
// there, 20-25 m out on open sites, long before they walk up to the bomb
// (de_legacy: watching the walk 11 m out, the guards were shot from outside
// their view 115 times in 20 seeds, 47 turning at random). Cached per map and
// bomb spot. Callers hold s.mu.
func (s *Server) retakeRoutes() []Vec3 {
	bomb := s.round.Bomb.Pos
	key := [3]float64{math.Round(bomb[0]), math.Round(bomb[1]), math.Round(bomb[2])}
	if s.aiRetake.mapName == s.Map.Name && s.aiRetake.at == key {
		return s.aiRetake.pts
	}
	eye := Vec3{bomb[0], bomb[1] + aiEyeUp, bomb[2]}
	sees := func(q Vec3) bool { return s.lineClear(eye, Vec3{q[0], q[1] + aiEyeUp, q[2]}) }
	type cand struct {
		at, stage Vec3    // where the bomb first sees the walk; the nav node before it (out of sight)
		bear, off float64 // bearing from the bomb; its straight distance
	}
	var cs []cand
	for _, n := range s.Map.Nav {
		from := Vec3(n.Pos)
		path := s.navPath(from, bomb)
		if len(path) == 0 {
			continue
		}
		// Coming in from the node: every metre of the walk until the bomb sees it.
		pts := append([]Vec3{from}, path...)
		found := false
		var at, stage Vec3
		for i := 0; i+1 < len(pts) && !found; i++ {
			a, b := pts[i], pts[i+1]
			l := math.Hypot(b[0]-a[0], b[2]-a[2])
			steps := max(1, int(l))
			for k := 0; k <= steps; k++ {
				t := float64(k) / float64(steps)
				q := Vec3{a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t, a[2] + (b[2]-a[2])*t}
				if math.Hypot(q[0]-bomb[0], q[2]-bomb[2]) <= aiRetakeSight && sees(q) {
					// The stage: the nav node before it (on the ground: a point
					// between two nodes can be a pad's arc, in the air).
					at, found, stage = q, true, a
					break
				}
			}
		}
		if d := math.Hypot(at[0]-bomb[0], at[2]-bomb[2]); !found || d < 4 {
			continue
		}
		if math.Hypot(stage[0]-bomb[0], stage[2]-bomb[2]) < 4 {
			continue
		}
		cs = append(cs, cand{at, stage, math.Atan2(at[0]-bomb[0], at[2]-bomb[2]), math.Hypot(at[0]-bomb[0], at[2]-bomb[2])})
	}
	sort.Slice(cs, func(a, b int) bool { return cs[a].off > cs[b].off || cs[a].off == cs[b].off && cs[a].bear < cs[b].bear })
	var pts, stages []Vec3
	var bears []float64
	for _, c := range cs { // the farthest of each way in first
		same := false
		for _, b := range bears {
			if math.Abs(angleDiff(c.bear, b)) < aiRetakeArc {
				same = true
				break
			}
		}
		if !same {
			pts, stages, bears = append(pts, c.at), append(stages, c.stage), append(bears, c.bear)
		}
	}
	if sp := s.Map.TeamSpawns[content.Artisan]; len(sp) > 0 {
		from := Vec3(sp[0])
		walk := make([]float64, len(pts))
		idx := make([]int, len(pts))
		for i, pt := range pts {
			walk[i], idx[i] = pathLen(from, s.navPath(from, pt)), i
		}
		sort.SliceStable(idx, func(a, b int) bool { return walk[idx[a]] < walk[idx[b]] })
		p2, s2 := make([]Vec3, len(pts)), make([]Vec3, len(pts))
		for i, j := range idx {
			p2[i], s2[i] = pts[j], stages[j]
		}
		pts, stages = p2, s2
	}
	s.aiRetake.mapName, s.aiRetake.at, s.aiRetake.pts, s.aiRetake.stages = s.Map.Name, key, pts, stages
	return pts
}

// guardWatch: where attacker p near the planted Big Diff looks: where a
// teammate just saw a defender (as a defender holding an angle: aiWatch),
// else one of the retake routes: the living attacker bots share them out by
// id, a bot with more than one switching between its own every
// aiGuardSwitch; false: not near it, or no routes. Callers hold s.mu.
func (s *Server) guardWatch(p *Player) (Vec3, bool) {
	b := s.round.Bomb
	if math.Hypot(p.Pos[0]-b.Pos[0], p.Pos[2]-b.Pos[2]) > aiGuardNear {
		return Vec3{}, false
	}
	if at, ok := s.intel(p.Team); ok && math.Hypot(at[0]-p.Pos[0], at[2]-p.Pos[2]) < aiIntelRange {
		return Vec3{at[0], at[1] + 1.25, at[2]}, true
	}
	pts := s.retakeRoutes()
	if len(pts) == 0 {
		return Vec3{}, false
	}
	k, n := 0, 0
	for _, q := range s.ordered() {
		if q.ai == nil || q.Dead || q.Team != p.Team {
			continue
		}
		if q == p {
			k = n
		}
		n++
	}
	if n < 2 { // the last guard: one can't hold every way in; it looks around (as before)
		return Vec3{}, false
	}
	// Mine: routes k, k+n, k+2n...; one at a time, by the clock.
	mine := (len(pts) - k + n - 1) / n
	if mine < 1 {
		mine = 1
	}
	i := (k + n*int((p.cmdTicks/aiGuardSwitch)%int64(mine))) % len(pts)
	at := pts[i]
	return Vec3{at[0], at[1] + 1.0, at[2]}, true
}

// aiRetakeNades: an Artisan going for the planted Big Diff, close enough to
// lob into it with a clear line to it, starts the next grenade at it: the
// flash first (the guards holding the ways in look into it), then the HE (as
// the attackers clear a site going in: aiSiteNades). Returns whether one
// started. Callers hold s.mu.
func (s *Server) aiRetakeNades(p *Player) bool {
	b := s.round.Bomb
	if p.Team != content.Artisan || b.State != BombPlanted || s.frozen() || s.nadesOnly() {
		return false
	}
	o := s.eyeOf(p)
	if d := math.Hypot(b.Pos[0]-o[0], b.Pos[2]-o[2]); d < aiSiteNadeMin || d > aiSiteNadeMax {
		return false
	}
	at := Vec3{b.Pos[0], b.Pos[1] + 0.2, b.Pos[2]}
	if !s.lineClear(o, Vec3{at[0], at[1] + 1, at[2]}) {
		return false
	}
	return s.aiStartNade(p, "flash", at, false) || s.aiStartNade(p, "he", at, false) || s.aiStartNade(p, "fire", at, false)
}

// retakeStages: retakeRoutes' stages, one per route (in its order): where a
// defender retaking by that way waits for the others, out of the bomb's sight.
func (s *Server) retakeStages() []Vec3 {
	s.retakeRoutes()
	return s.aiRetake.stages
}

// Split retakes (tk_e9df3431): the defenders take the ways in one each
// (rank among the living defender bots by id, round again past the last) and
// wait at their way's stage, out of the guards' sight, until all of them are
// at theirs (or one has waited aiRetakeHold, or time runs short), then go in
// together: the guards can't hold every way at once.
const (
	aiRetakeHold = int64(8 * SimHz)  // one at its stage this long: all go
	aiRetakeMax  = int64(15 * SimHz) // a retake goes in this long after it began, staged or not (a stage nobody reaches)
)

// retakeStage: where defender p waits before the retake, and the way in it
// watches meanwhile; ok false: go for the Big Diff now (one way in only, the
// stage reached by all, waited long enough, no time left). Callers hold s.mu.
func (s *Server) retakeStage(p *Player) (stage, watch Vec3, ok bool) {
	pts, st := s.retakeRoutes(), s.retakeStages()
	if len(pts) < 2 || len(st) != len(pts) {
		return Vec3{}, Vec3{}, false
	}
	need := defuseSecs
	if p.Kit {
		need /= 2
	}
	if s.round.endsAt.Sub(s.now).Seconds() < need+10 {
		return Vec3{}, Vec3{}, false
	}
	r := &s.aiRetakeGo
	if r.round != s.round.Number || r.at != s.round.Bomb.Pos {
		*r = retakeSync{round: s.round.Number, at: s.round.Bomb.Pos, staged: map[int]int64{}, start: s.tick}
	}
	if s.tick-r.start > aiRetakeMax {
		r.go_ = true
	}
	if r.go_ {
		return Vec3{}, Vec3{}, false
	}
	k, all := 0, true
	n := 0
	for _, q := range s.ordered() {
		if q.ai == nil || q.Dead || q.Team != p.Team {
			continue
		}
		if q == p {
			k = n
		}
		qs := st[n%len(st)]
		if math.Hypot(q.Pos[0]-qs[0], q.Pos[2]-qs[2]) < 2.5 {
			if _, ok := r.staged[q.ID]; !ok {
				r.staged[q.ID] = s.tick
			}
		} else {
			all = false
		}
		n++
	}
	for _, t := range r.staged {
		if s.tick-t > aiRetakeHold {
			all = true
		}
	}
	if all || n < 2 { // (alone: nobody to wait for)
		r.go_ = true
		return Vec3{}, Vec3{}, false
	}
	i := k % len(st)
	return st[i], pts[i], true
}

// retakeSync is one retake's state: who has reached their stage (tick), and
// whether they have gone in.
type retakeSync struct {
	round  int
	at     Vec3
	staged map[int]int64
	start  int64 // the tick it began
	go_    bool
}

// retakeGoing: this round's split retake has gone in (retakeStage).
func (s *Server) retakeGoing() bool {
	r := &s.aiRetakeGo
	return r.go_ && r.round == s.round.Number && r.at == s.round.Bomb.Pos
}

// guardLook turns guard p to hold at: crisp at the top bot_difficulty, slower
// and swaying off it below (aiGuardSway rad a level under the top, a few
// seconds a sway): a pre-aimed hold is worth less from a weaker bot.
func (s *Server) guardLook(p *Player, at Vec3) {
	lv := float64(len(aiSkill) - 1 - s.aiDifficulty())
	if lv <= 0 {
		s.lookAt(p, at, 0.2)
		return
	}
	o := s.eyeOf(p)
	d := Vec3{at[0] - o[0], at[1] - o[1], at[2] - o[2]}
	if math.Hypot(d[0], d[2]) < 1 {
		return
	}
	ph := float64(p.cmdTicks+int64(p.ID)*977) / float64(3*SimHz)
	off := float64(lv*aiGuardSway) * math.Sin(2*math.Pi*ph)
	p.ai.turnTo(math.Atan2(-d[0], -d[2])+off, math.Atan2(d[1], math.Hypot(d[0], d[2])), 0.2/(1+lv))
}

const aiGuardSway = 0.12 // rad off a held route per bot_difficulty level under the top
