package main

import (
	"testing"
	"time"

	"github.com/gigurra/counterslop/internal/app"
)

// TestResetWorldHoldsTickZero: a lockstep scenario starts at tick 0 however
// long its pages take to boot. The movers run on the server's tick
// (moverClock: tick / SimHz), so a tick the production ticker ran between the
// reset and lockstep shifted every mover: lamp-shadows-contact-webgpu and
// mover-shadows-webgpu read movers.t 10 and 27 ticks ahead on a slow CI runner.
func TestResetWorldHoldsTickZero(t *testing.T) {
	a, err := app.New(app.Options{Version: "test", Dev: "../../web", Test: true})
	if err != nil {
		t.Fatal(err)
	}
	stop := make(chan struct{})
	defer close(stop)
	go a.Server.Run(stop)
	defer a.Server.SetLockstep(false)

	resetWorld(a.Server, true)
	time.Sleep(150 * time.Millisecond) // wall: a scenario's boot (output dir, browser context, pages) before its first step
	if got := a.Server.Tick(); got != 0 {
		t.Fatalf("tick %d after the reset, before the scenario's first step: want 0 (the ticker ran in wall time)", got)
	}
}
