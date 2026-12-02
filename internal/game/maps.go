package game

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
	"github.com/gigurra/counterslop/internal/content/navgen"
)

// Map changes, the rotation (mp_maprotation) and the end-of-match map vote.
//
// A vote offers up to three maps from the rotation (the next ones after the
// current map, in rotation order). Players send {t:"vote", map}; everyone gets
// {t:"mapvote", options, votes:{map:n}, endsIn} on every change. When it ends
// everyone gets the result ({t:"mapvote", done, winner}: the clients close the
// vote for a NEXT MAP line) and voteResultHold later the map with the most
// votes loads (ties and no votes: the earliest option), through the same path
// as changelevel. Match end (tk_87d8fded) calls
// StartMapVote; admins can start one with `mapvote [seconds]`.

const defaultVoteSeconds = 15

// voteResultHold: how long a decided vote's result shows ("NEXT MAP: x") on
// this map before the winner loads.
const voteResultHold = 2 * time.Second

// voteResult: a decided vote, its winner loading at `at` (tickVote).
type voteResult struct {
	winner string
	at     time.Time
}

type mapVote struct {
	options []string
	votes   map[int]string // player id -> map
	endsAt  time.Time
	hold    time.Duration // its result shows this long before the winner loads (voteResultHold, less at a short match end)
}

// rotation is mp_maprotation as known map names (empty or unknown: every map).
func (s *Server) rotation() []string {
	var out []string
	for _, n := range strings.FieldsFunc(s.cvars["mp_maprotation"], func(r rune) bool { return r == ',' || r == ' ' }) {
		if maps.Playable(n) != nil && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	if len(out) == 0 {
		return slices.Clone(maps.Order)
	}
	return out
}

// setRotation validates and stores mp_maprotation ("" or "all" = every map).
func (s *Server) setRotation(v string) error {
	if v == "all" || v == "" {
		s.cvars["mp_maprotation"] = strings.Join(maps.Order, ",")
		return nil
	}
	names := strings.FieldsFunc(v, func(r rune) bool { return r == ',' || r == ' ' })
	for _, n := range names {
		if maps.Playable(n) == nil {
			return fmt.Errorf("unknown map %q (maps: %s)", n, strings.Join(maps.Names(), " "))
		}
	}
	s.cvars["mp_maprotation"] = strings.Join(names, ",")
	return nil
}

// mapCategory is every playable map's category, built again when the custom
// maps change (maps.Gen).
func mapCategory() map[string]string {
	catMu.Lock()
	defer catMu.Unlock()
	if g := maps.Gen(); catCache == nil || catGen != g {
		catCache, catGen = map[string]string{}, g
		for _, n := range maps.Names() {
			catCache[n] = maps.Playable(n)().Category
		}
	}
	return catCache
}

var (
	catMu    sync.Mutex
	catCache map[string]string
	catGen   int
)

// sameCategory is the rotation narrowed to the current map's category
// (Training or Competitive), so a competitive match votes among competitive
// maps; the whole rotation if that leaves no other map to vote for.
func (s *Server) sameCategory(rot []string) []string {
	cat := s.Map.Category
	if cat == "" {
		return rot
	}
	var out []string
	others := 0
	for _, n := range rot {
		if mapCategory()[n] == cat {
			out = append(out, n)
			if n != s.Map.Name {
				others++
			}
		}
	}
	if others == 0 {
		return rot
	}
	return out
}

// voteOptions: up to three maps following the current one in the rotation
// (narrowed to the current map's category, sameCategory);
// the current map only when the rotation has nothing else.
func (s *Server) voteOptions() []string {
	rot := s.sameCategory(s.rotation())
	i := slices.Index(rot, s.Map.Name)
	var out []string
	for k := 1; k <= len(rot) && len(out) < 3; k++ {
		n := rot[(i+k+len(rot))%len(rot)]
		if n != s.Map.Name && !slices.Contains(out, n) {
			out = append(out, n)
		}
	}
	if len(out) < 2 && !slices.Contains(out, s.Map.Name) {
		out = append(out, s.Map.Name)
	}
	return out
}

// StartMapVote opens a vote for d. Callers hold s.mu.
func (s *Server) StartMapVote(d time.Duration) {
	s.vote = &mapVote{options: s.voteOptions(), votes: map[int]string{}, endsAt: s.clock().Add(d), hold: voteResultHold}
	s.voteWin = nil              // a new vote overrides a decided one
	s.prewarmNav(s.vote.options) // every option's nav graph builds while people vote (maploading.go)
	s.sendVote()
}

func (s *Server) voteCounts() map[string]int {
	counts := map[string]int{}
	for _, o := range s.vote.options {
		counts[o] = 0
	}
	for id, m := range s.vote.votes {
		if s.players[id] != nil {
			counts[m]++
		}
	}
	return counts
}

func (s *Server) sendVote() {
	v := s.vote
	for _, p := range s.players {
		b, _ := json.Marshal(map[string]any{
			"t": "mapvote", "options": v.options, "votes": s.voteCounts(), "mine": v.votes[p.ID],
			"endsIn": max(0, v.endsAt.Sub(s.clock()).Seconds()),
		})
		trySend(p, b)
	}
}

// castVote records p's vote (changing it is fine). Callers hold s.mu.
func (s *Server) castVote(p *Player, m string) {
	if s.vote == nil || p.Bot || !slices.Contains(s.vote.options, m) {
		return
	}
	s.vote.votes[p.ID] = m
	s.sendVote()
}

// tickVote ends a vote whose time is up: the result goes out (the clients
// close the vote and show it) and its winner loads voteResultHold later.
// Callers hold s.mu.
func (s *Server) tickVote(now time.Time) {
	if w := s.voteWin; w != nil && !now.Before(w.at) {
		s.voteWin = nil
		s.changeLevel(w.winner)
		return
	}
	if s.vote == nil || now.Before(s.vote.endsAt) {
		return
	}
	counts := s.voteCounts()
	win := s.vote.options[0]
	for _, o := range s.vote.options {
		if counts[o] > counts[win] {
			win = o
		}
	}
	hold := s.vote.hold
	s.vote = nil
	b, _ := json.Marshal(map[string]any{"t": "mapvote", "done": true, "winner": win, "votes": counts})
	for _, p := range s.players {
		trySend(p, b)
	}
	s.announce(fmt.Sprintf("map vote: %s wins (%d votes)", win, counts[win]))
	s.voteWin = &voteResult{winner: win, at: now.Add(hold)}
}

// changeLevel loads a map for everyone and restarts the match, through the
// load phase (maploading.go): the nav graph builds off the lock while the
// clients load, and the match starts once everyone is ready. Callers hold s.mu.
func (s *Server) changeLevel(name string) bool { return s.changeLevelHow(name, true) }

// changeLevelHow: phased, through the load phase; else at once, the nav
// graph built under the lock (the test harness's world reset). Callers hold s.mu.
func (s *Server) changeLevelHow(name string, phased bool) bool {
	build := maps.Find(name) // a lab map too (maps.Labs)
	if build == nil {
		return false
	}
	if s.edit != nil {
		s.announce(fmt.Sprintf("map editing of %s ended (changelevel; unsaved edits are gone)", s.edit.name))
		s.edit = nil
		s.sendEditors() // nobody is editing now
	}
	m := build()
	var src []byte
	if maps.IsCustom(name) {
		src, _ = json.Marshal(m) // MapsReloaded: did its file change? (the file's map, not the graph built for it)
	}
	s.loadMap(m, !phased)
	s.customSrc = src
	if phased {
		s.beginLoad()
	}
	return true
}

// loadMap puts m in play for everyone and restarts the match (changeLevel,
// and the map editor's new and clone). nav: give it a graph from its
// geometry if it needs one (autoNav; not a map being edited: its nav is the
// editor's to set, playtest builds one). Callers hold s.mu.
func (s *Server) loadMap(m content.Map, nav bool) {
	s.tvStop()  // the round's replay ends with its map
	s.endLoad() // a load under way is for a map no longer in play
	// The last map's hits are gone (its warmup was round 0 too: mvp.go ledger).
	s.dmgLedger = roundLedger{}
	s.Map = m
	s.customSrc = nil
	s.gridCache = nil
	s.navAuto = false
	if nav {
		s.autoNav()
	}
	s.vote, s.voteWin = nil, nil
	s.round = newRound() // a new map is a new match: rounds start over from warmup
	s.nades = nil
	s.resetBoats()
	s.resetCars()
	s.spawnNext = map[string]int{}
	s.trimTeams() // a smaller map: sides over its cap lose bots, then their latest joiners
	s.items, s.itemRespawn = nil, map[int]time.Time{}
	for i := range s.Map.Items {
		s.itemRespawn[i] = time.Time{}
	}
	for _, p := range s.players {
		if p.Bot { // off the old map's geometry
			p.Pos = s.spawnPoint(p)
			if p.brain != nil {
				p.brain.target = p.Pos
			}
		}
	}
	b, _ := json.Marshal(map[string]any{"t": "map", "map": s.Map})
	for _, o := range s.players {
		trySend(o, b)
	}
	s.restart()
}

// autoNav gives the map a nav graph built from its geometry (navgen) when it
// has none (a custom map) or bot_autonav is 1. Callers hold s.mu.
func (s *Server) autoNav() {
	s.navAuto = false
	if len(s.Map.Nav) > 0 && s.cvars["bot_autonav"] != "1" {
		return
	}
	if nav := navgen.BuildCached(&s.Map); len(nav) > 0 { // the same map again (a changelevel back, every test server): its graph from the cache
		s.Map.Nav, s.navAuto = nav, true
		s.aiAttDist, s.gridCache = nil, nil // routes cached on the old graph
	}
}

// mapInfo is a map catalog entry for the selector and the vote cards: the
// whole map (clients render the preview from its boxes).
type mapInfo struct {
	content.Map
	Size   [2]float64 `json:"size"`             // x, z extent in metres
	Custom bool       `json:"custom,omitempty"` // from a file (--maps-dir)
}

// MapCatalog lists every playable map, the built-ins in Order then the custom
// maps, for /maps.json.
func MapCatalog() []mapInfo {
	names := maps.Names()
	out := make([]mapInfo, 0, len(names))
	for _, n := range names {
		m := maps.Playable(n)()
		x0, x1, z0, z1 := 0.0, 0.0, 0.0, 0.0
		for i, b := range m.Boxes {
			if i == 0 || b.Min[0] < x0 {
				x0 = b.Min[0]
			}
			if i == 0 || b.Max[0] > x1 {
				x1 = b.Max[0]
			}
			if i == 0 || b.Min[2] < z0 {
				z0 = b.Min[2]
			}
			if i == 0 || b.Max[2] > z1 {
				z1 = b.Max[2]
			}
		}
		out = append(out, mapInfo{Map: m, Size: [2]float64{x1 - x0, z1 - z0}, Custom: maps.IsCustom(n)})
	}
	return out
}

// MapsReloaded: the custom maps were read again (--maps-dir hot reload). The
// custom map being played, if its file changed, loads again (a new match: its
// mapper is trying the change); if its file is gone or now refused, it plays
// on until the next map, and players are told.
func (s *Server) MapsReloaded(refused map[string]string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.customSrc == nil {
		return
	}
	name := s.Map.Name
	build := maps.Playable(name)
	if build == nil {
		why := "its file is gone"
		if r, ok := refused[name+".json"]; ok {
			why = "refused: " + r
		}
		s.announce(fmt.Sprintf("map %s: %s; it plays on until the next map", name, why))
		s.customSrc = []byte("gone") // said once; a fixed file reloads it
		return
	}
	if b, _ := json.Marshal(build()); string(b) != string(s.customSrc) {
		s.announce(fmt.Sprintf("map %s changed on disk: loading it again", name))
		s.changeLevel(name)
	}
}
