package navgen

import (
	"crypto/sha256"
	"encoding/json"
	"slices"
	"sync"

	c "github.com/gigurra/counterslop/internal/content"
)

// BuildCached is Build memoised by the map's content (its JSON, Nav left
// out: Build ignores it). A map's graph is a pure function of its geometry,
// and building one takes seconds (lab_stunt 6.4 s): every changelevel back
// to a map and every test server loading it rebuilt it. Each caller gets its
// own copy. At most cacheMax maps are kept (then the cache starts over).
func BuildCached(m *c.Map) []c.NavNode {
	key, ok := mapKey(m)
	if !ok {
		return Build(m)
	}
	cacheMu.Lock()
	nav, hit := cache[key]
	cacheMu.Unlock()
	if !hit {
		nav = Build(m)
		cacheMu.Lock()
		if len(cache) >= cacheMax {
			cache = map[[32]byte][]c.NavNode{}
		}
		cache[key] = nav
		cacheBuilds++
		cacheMu.Unlock()
	}
	return cloneNav(nav)
}

const cacheMax = 32

var (
	cacheMu     sync.Mutex
	cache       = map[[32]byte][]c.NavNode{}
	cacheBuilds int // graphs built for the cache (tests)
)

// mapKey: a hash of m's content without its Nav; false if it can't be encoded.
func mapKey(m *c.Map) ([32]byte, bool) {
	cp := *m
	cp.Nav = nil
	b, err := json.Marshal(&cp)
	if err != nil {
		return [32]byte{}, false
	}
	return sha256.Sum256(b), true
}

func cloneNav(nav []c.NavNode) []c.NavNode {
	if nav == nil {
		return nil
	}
	out := make([]c.NavNode, len(nav))
	for i, n := range nav {
		out[i] = n
		out[i].Links, out[i].OneWay = slices.Clone(n.Links), slices.Clone(n.OneWay)
	}
	return out
}
