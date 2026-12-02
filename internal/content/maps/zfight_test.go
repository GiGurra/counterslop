package maps

import (
	"slices"
	"testing"

	"github.com/gigurra/counterslop/internal/content/mapcheck"
)

func TestNoZFighting(t *testing.T) {
	names := make([]string, 0, len(All))
	for n := range All {
		names = append(names, n)
	}
	slices.Sort(names)
	for _, n := range names {
		for _, f := range mapcheck.ZFights(All[n]()) {
			t.Errorf("%s: %s", n, f)
		}
	}
}
