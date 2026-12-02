package web

import (
	"github.com/gigurra/counterslop/internal/nodetest"
	"os"
	"os/exec"
	"testing"
)

// TestJS runs the client's node unit tests (web/**/*.test.mjs).
func TestJS(t *testing.T) {
	node := nodetest.Node(t)
	cmd := exec.Command(node, "--test", "**/*.test.mjs")
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	if err := cmd.Run(); err != nil {
		t.Fatal(err)
	}
}
