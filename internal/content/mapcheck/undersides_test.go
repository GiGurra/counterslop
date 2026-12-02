package mapcheck

import (
	"encoding/json"
	"os"
	"slices"
	"testing"

	c "github.com/gigurra/counterslop/internal/content"
)

// The cases web/engine/boxmesh.test.mjs runs the client's undersideHidden on.
func TestUndersideHiddenCases(t *testing.T) {
	b, err := os.ReadFile("testdata/undersides_cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var f struct {
		Cases []struct {
			Name   string  `json:"name"`
			Boxes  []c.Box `json:"boxes"`
			Hidden []int   `json:"hidden"`
		} `json:"cases"`
	}
	if err := json.Unmarshal(b, &f); err != nil {
		t.Fatal(err)
	}
	for _, cs := range f.Cases {
		got := []int{}
		for i, h := range UndersideHidden(cs.Boxes) {
			if h {
				got = append(got, i)
			}
		}
		if !slices.Equal(got, cs.Hidden) {
			t.Errorf("%s: hidden %v, want %v", cs.Name, got, cs.Hidden)
		}
	}
}
