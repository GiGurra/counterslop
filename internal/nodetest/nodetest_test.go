package nodetest

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// Every Go test that runs node gets it from Node (so its cached result follows
// the JS): no test file looks node up or runs it by name itself.
func TestEveryNodeTestUsesNode(t *testing.T) {
	root, err := Root()
	if err != nil {
		t.Fatal(err)
	}
	direct := regexp.MustCompile(`exec\.(LookPath|Command|CommandContext)\(\s*(ctx,\s*)?"node(\.exe)?"`)
	n := 0
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		if d.IsDir() && (d.Name() == ".git" || d.Name() == "out" || d.Name() == "node_modules") {
			return fs.SkipDir
		}
		if d.IsDir() || !strings.HasSuffix(p, "_test.go") || filepath.Dir(p) == filepath.Join(root, "internal", "nodetest") {
			return nil
		}
		src, e := os.ReadFile(p)
		if e != nil {
			return e
		}
		if direct.Match(src) {
			rel, _ := filepath.Rel(root, p)
			t.Errorf("%s runs node itself: use nodetest.Node(t) (go test's cache must see the JS it runs)", rel)
		}
		if strings.Contains(string(src), "nodetest.Node(") {
			n++
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if n == 0 {
		t.Error("no test uses nodetest.Node: is the scan looking at the module?")
	}
}

// Node opens what node reads: the generated code, the parity scripts and the
// web suite's JSON (the inputs whose change once left a stale cached ok).
func TestFilesCoverJSInputs(t *testing.T) {
	got := Files(t)
	for _, want := range []string{
		"web/engine/sim.gen.js", "web/gen/road.gen.js", "web/game/shared.gen.js",
		"internal/road/testdata/roadparity.mjs", "internal/sim/testdata/parity.mjs",
		"web/game/cases.js", "cmd/sim/vclock.js", "web/assets/weapons/weapons.json",
	} {
		if !slices.Contains(got, want) {
			t.Errorf("Files misses %s", want)
		}
	}
	for _, f := range got {
		if !Inputs(f) {
			t.Errorf("Files has %s, not an input", f)
		}
	}
	if !slices.ContainsFunc(got, func(f string) bool { return strings.HasPrefix(f, "sim/cases/") }) {
		t.Error("Files misses sim/cases/*.json")
	}
}
