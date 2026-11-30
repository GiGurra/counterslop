package main

import (
	"strings"
	"testing"
)

// The game defaults to WebGPU where it starts; the harness pins WebGL on every
// page unless a scenario names a renderer, and "default" pins nothing.
func TestPinRenderer(t *testing.T) {
	if got := pinRenderer(""); len(got) != 1 || !strings.Contains(got[0], `s.r_renderer = "webgl"`) {
		t.Fatalf(`pinRenderer(""): %q, want WebGL pinned`, got)
	}
	if got := pinRenderer("webgpu"); len(got) != 1 || !strings.Contains(got[0], `s.r_renderer = "webgpu"`) {
		t.Fatalf(`pinRenderer("webgpu"): %q`, got)
	}
	if got := pinRenderer("default"); len(got) != 0 {
		t.Fatalf(`pinRenderer("default"): %q, want nothing pinned`, got)
	}
	if got := casePage(); !strings.Contains(strings.Join(got.scripts, "\n"), `s.r_renderer = "webgl"`) {
		t.Fatal("case pages must pin WebGL")
	}
}
