package navgen

import (
	"reflect"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
	"github.com/gigurra/counterslop/internal/content/maps"
)

// BuildCached is Build, memoised by the map's content (every test and every
// changelevel that loads lab_stunt rebuilt its graph: 6.4 s each, CI's test
// job). A changed map is built afresh; what a caller does to the copy it got
// doesn't reach the next one; the map's own Nav (ignored by Build) is no key.
func TestBuildCachedIsBuild(t *testing.T) {
	m := maps.Find("de_slop")()
	m.Nav = nil
	want := Build(&m)
	builds := cacheBuilds
	got := BuildCached(&m)
	if !reflect.DeepEqual(got, want) {
		t.Fatal("BuildCached differs from Build")
	}
	got[0].Name, got[0].Links = "changed", append(got[0].Links, "x")
	m.Nav = []c.NavNode{{Name: "hand-made"}}
	again := BuildCached(&m)
	if !reflect.DeepEqual(again, want) {
		t.Fatal("the cached graph changed with the copy handed out, or keyed on m.Nav")
	}
	if cacheBuilds != builds+1 {
		t.Fatalf("%d builds for one map (want 1: the second from the cache)", cacheBuilds-builds)
	}
	m.Boxes = m.Boxes[:len(m.Boxes)-1]
	if BuildCached(&m); cacheBuilds != builds+2 {
		t.Fatal("a changed map came from the cache")
	}
}
