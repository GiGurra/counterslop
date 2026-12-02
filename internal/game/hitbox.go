package game

import (
	"encoding/json"
	"fmt"
	"math"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/sim"
)

// The player model is data (web/assets/models/player.json) shared with the
// client, which draws every part; the server ray-traces the parts with hit !=
// false as oriented boxes, posed exactly like web/gen/boxmodel.js does (the
// parity test runs both). There are no separate hitboxes.

// UnmarshalJSON: a team or a list of teams.
func (t *teamSet) UnmarshalJSON(b []byte) error {
	var one string
	if json.Unmarshal(b, &one) == nil {
		*t = teamSet{one}
		return nil
	}
	var many []string
	if err := json.Unmarshal(b, &many); err != nil {
		return err
	}
	*t = many
	return nil
}

// PartCorners are a part's world-space corners (parity tests, debugging).
func PartCorners(p *ModelPart, st PoseState) [8]Vec3 {
	c, s, pivot := p.box(st.Crouch)
	var out [8]Vec3
	i := 0
	for _, x := range []float64{-0.5, 0.5} {
		for _, y := range []float64{-0.5, 0.5} {
			for _, z := range []float64{-0.5, 0.5} {
				v := Vec3{c[0] + x*s[0], c[1] + y*s[1], c[2] + z*s[2]}
				cy, sy, cp, sp := PoseAim(st) // seated: the aim in the seat's frame
				if pivot != nil {
					v = Vec3{v[0] + pivot[0], cp*v[1] - sp*v[2] + pivot[1], sp*v[1] + cp*v[2] + pivot[2]}
				}
				l := sim.Vec3{cy*v[0] + sy*v[2], v[1], -sy*v[0] + cy*v[2]}
				if seatedIn(st.Q) {
					l = sim.QRot(st.Q, l) // turned with the seat
				}
				l = sim.FromFrame(st.Grav, l) // turned with its gravity
				out[i] = Vec3{l[0] + st.Pos[0], l[1] + st.Pos[1], l[2] + st.Pos[2]}
				i++
			}
		}
	}
	return out
}

// PlayerModel is loaded at startup (LoadModel); tests load the file directly.
var PlayerModel Model

func LoadModel(b []byte) error {
	var m Model
	if err := json.Unmarshal(b, &m); err != nil {
		return fmt.Errorf("player.json: %w", err)
	}
	if len(m.Parts) == 0 {
		return fmt.Errorf("player.json: no parts")
	}
	PlayerModel = m
	return nil
}

// poseOf is p's pose now, at t seconds of server time (Server.poseTime):
// seated in a stunt car, turned with it (PoseState.Q, its orientation; the
// client draws a driver in its car as drawn: cars.js seat).
func (s *Server) poseOf(p *Player, t float64) PoseState {
	g := p.Gait
	st := PoseState{Pos: p.Pos, Yaw: p.Yaw, Pitch: p.Pitch, Crouch: p.Crouch, Team: p.Team, ID: p.ID, Gait: &g, T: t, Grav: p.Grav}
	if p.car != 0 && !p.Dead {
		if c := s.carByID(p.car); c != nil {
			st.Q = c.sim.Q // zero in a car not stepped yet: as on foot
		}
	}
	return st
}

// poseTime is the pose time of the current tick (PoseTime of a snapshot pair
// at this tick).
func (s *Server) poseTime() float64 { return PoseTime(float64(s.tick), float64(s.tick), 1) }

// mapDistance is the distance to the first map box along the ray (or +Inf).
func mapDistance(m *content.Map, o, d Vec3) float64 {
	best := math.Inf(1)
	for i := range m.Boxes {
		if t, _, _ := sim.RaySolid(o, d, &m.Boxes[i]); t >= 0 && t < best { // a wedge: its slope
			best = t
		}
	}
	return best
}

// mapDistance is mapDistance over the map tree's candidates (the boxes the
// ray's line meets: the same nearest t).
func (s *Server) mapDistance(o, d Vec3) float64 {
	t := s.mapTree()
	n := t.RayAny(sim.Vec3(o), sim.Vec3(d), math.Inf(1)) // the nearest: any order
	best := math.Inf(1)
	for k := 0; k < n; k++ {
		if h, _, _ := sim.RaySolid(o, d, &s.Map.Boxes[t.Buf[k]]); h >= 0 && h < best {
			best = h
		}
	}
	return best
}

// mapClear reports whether no map box starts within limit along the ray:
// mapDistance(m, o, d) >= limit, without the nearest hit. Line-of-sight checks
// (bots looking, grenade blasts) only need that, and they are most of a bot
// match's CPU: a box clear of the segment's bounds (by a margin, so rounding
// can't skip a real hit) is not traced, and the first hit ends the search.
func mapClear(m *content.Map, o, d Vec3, limit float64) bool {
	return boxesClear(m, o, d, limit)
}

// clearLine is mapClear with the roads too (sim World.RayRoads): bots' sight,
// grenades' lines. Callers hold s.mu.
func (s *Server) clearLine(o, d Vec3, limit float64) bool {
	if !s.boxesClear(o, d, limit) {
		return false
	}
	if len(s.Map.Roads) == 0 || !(limit > 0) {
		return true
	}
	t, _, _ := s.simWorld().RayRoads(sim.Vec3(o), sim.Vec3(d), limit)
	return t >= limit
}

func boxesClear(m *content.Map, o, d Vec3, limit float64) bool {
	if !(limit > 0) {
		return true // mapDistance is never negative
	}
	const margin = 1e-6
	var lo, hi Vec3
	for a := 0; a < 3; a++ {
		e := o[a] + d[a]*limit
		lo[a], hi[a] = min(o[a], e)-margin, max(o[a], e)+margin
	}
	for i := range m.Boxes {
		b := &m.Boxes[i]
		if b.Max[0] < lo[0] || b.Min[0] > hi[0] || b.Max[1] < lo[1] || b.Min[1] > hi[1] || b.Max[2] < lo[2] || b.Min[2] > hi[2] {
			continue
		}
		if t, _, _ := sim.RaySolid(o, d, b); t >= 0 && t < limit {
			return false
		}
	}
	return true
}

// sightTreeMin: maps with fewer boxes check a sight line by the scan over
// their bounds (cheaper there: a 10-bot match on de_slop or de_stack, ~200
// boxes, ran 10% slower over the tree; cq_moonshot, 532, even; gs_megabyte,
// 1940, 25% faster).
const sightTreeMin = 500

// boxesClear is boxesClear over the map tree (bots' sight and grenades'
// lines are most of a bot match's CPU): nearer boxes first, the first that
// blocks the segment ends it.
func (s *Server) boxesClear(o, d Vec3, limit float64) bool {
	if !(limit > 0) {
		return true
	}
	if len(s.Map.Boxes) < sightTreeMin {
		return boxesClear(&s.Map, o, d, limit)
	}
	s.rayO, s.rayD, s.rayLimit = o, d, limit
	return !s.mapTree().RayVisit(sim.Vec3(o), sim.Vec3(d), limit, s.blocksRay)
}

// blocksRay: map box i starts within s.rayLimit along the ray s.rayO, s.rayD
// (boxesClear's test; a method value made once, no closure per query).
func (s *Server) blocksRay(i int) bool {
	h, _, _ := sim.RaySolid(s.rayO, s.rayD, &s.Map.Boxes[i])
	return h >= 0 && h < s.rayLimit
}

// hitPlayer ray-traces a player's posed model.
func (s *Server) hitPlayer(p *Player, o, d Vec3, t float64) (Hitbox, float64, bool) {
	return RayModel(&PlayerModel, s.poseOf(p, t), o, d)
}
