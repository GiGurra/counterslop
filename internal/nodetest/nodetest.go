// Package nodetest is for Go tests that run node (the generated JS against
// the Go, the web suite). go test caches a passing result keyed on the files
// the test binary itself opens; node's own reads are invisible to it, so a
// changed .gen.js, script or JSON once left a stale "ok" (TestRoadParityWithJS
// after 400ef77). Node opens every file node might read (each .js and .mjs of
// the module, the JSON under web/ and sim/cases), so changing any of them
// reruns every test that calls it.
package nodetest

import (
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

var (
	once  sync.Once
	files []string
	err   error
)

// Node returns node's path for a test that runs it (skipping the test when node
// is not on PATH), after opening every JS input so go test's cache sees them.
func Node(t testing.TB) string {
	t.Helper()
	once.Do(touch)
	if err != nil {
		t.Fatalf("nodetest: %v", err)
	}
	node, lerr := exec.LookPath("node")
	if lerr != nil {
		t.Skip("node not on PATH")
	}
	return node
}

// Files lists what Node opened (relative to the module root), for tests.
func Files(t testing.TB) []string {
	t.Helper()
	once.Do(touch)
	if err != nil {
		t.Fatalf("nodetest: %v", err)
	}
	return files
}

// Inputs says whether a file (slash path relative to the module root) is one
// that node may read: every .js/.mjs, and .json under web/ or sim/cases/.
func Inputs(rel string) bool {
	switch filepath.Ext(rel) {
	case ".js", ".mjs":
		return true
	case ".json":
		return strings.HasPrefix(rel, "web/") || strings.HasPrefix(rel, "sim/cases/")
	}
	return false
}

// Root is the module root (the directory holding go.mod) above the working directory.
func Root() (string, error) {
	dir, e := os.Getwd()
	if e != nil {
		return "", e
	}
	for {
		if _, e := os.Stat(filepath.Join(dir, "go.mod")); e == nil {
			return dir, nil
		}
		up := filepath.Dir(dir)
		if up == dir {
			return "", os.ErrNotExist
		}
		dir = up
	}
}

func touch() {
	root, e := Root()
	if e != nil {
		err = e
		return
	}
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, e error) error {
		if e != nil {
			return e
		}
		rel, _ := filepath.Rel(root, p)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			switch d.Name() {
			case ".git", "node_modules", "out":
				return fs.SkipDir
			}
			return nil
		}
		if !Inputs(rel) {
			return nil
		}
		f, e := os.Open(p) // an open, read to the end: go test hashes the content
		if e != nil {
			return e
		}
		_, e = io.Copy(io.Discard, f)
		f.Close()
		files = append(files, rel)
		return e
	})
}
