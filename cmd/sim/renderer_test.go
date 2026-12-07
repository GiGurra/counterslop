package main

import (
	"encoding/json"
	"os"
	"path/filepath"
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

// rendererClients: only the listed clients run the scenario's renderer, the
// others WebGL (race-fx-lights-pathtrace: four tracers on one software GPU
// process went over the 60 s call guard in the 12-06 nightly).
func TestRendererClients(t *testing.T) {
	sc := Scenario{Clients: []string{"alice", "bob"}, Renderer: "pathtrace", RendererClients: []string{"alice"}}
	if err := checkRendererClients(sc); err != nil {
		t.Fatal(err)
	}
	if a, b := rendererFor(sc, "alice"), rendererFor(sc, "bob"); a != "pathtrace" || b != "" {
		t.Errorf("alice %q, bob %q: want pathtrace, \"\" (WebGL)", a, b)
	}
	all := Scenario{Clients: []string{"alice", "bob"}, Renderer: "webgpu"}
	if b := rendererFor(all, "bob"); b != "webgpu" {
		t.Errorf("no rendererClients: bob %q, want webgpu (every client)", b)
	}
	if checkRendererClients(Scenario{Clients: []string{"alice"}, Renderer: "pathtrace", RendererClients: []string{"zed"}}) == nil {
		t.Error("a rendererClients name that is not a client passed")
	}
	if checkRendererClients(Scenario{Clients: []string{"alice"}, RendererClients: []string{"alice"}}) == nil {
		t.Error("rendererClients without a renderer passed")
	}
}

// Every scenario's rendererClients names its own clients.
func TestScenariosRendererClients(t *testing.T) {
	files, _ := filepath.Glob("../../sim/scenarios/*.json")
	for _, f := range files {
		var sc Scenario
		b, _ := os.ReadFile(f)
		if err := json.Unmarshal(b, &sc); err != nil {
			t.Fatal(f, err)
		}
		if len(sc.Clients) == 0 {
			sc.Clients = []string{"alice"}
		}
		if err := checkRendererClients(sc); err != nil {
			t.Errorf("%s: %v", filepath.Base(f), err)
		}
	}
}
