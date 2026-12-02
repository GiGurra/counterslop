package maps

import (
	"testing"

	"github.com/gigurra/counterslop/internal/content/mapcheck"
)

// The store lab is z-fight free (TestNoZFighting covers only the playable maps).
func TestLabStoreNoZFighting(t *testing.T) {
	for _, f := range mapcheck.ZFights(LabStore()) {
		t.Error(f)
	}
}
