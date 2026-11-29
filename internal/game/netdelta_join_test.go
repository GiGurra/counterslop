package game

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// A tick right after a connection joins must not get a snapshot to it ahead
// of its welcome: the client reads snapshots only once the welcome named the
// codec (web/engine/net.js drops a binary one before it), so the join's full
// was lost while the server based the deltas after it on that full: "missing
// base <join tick>" on a clean link until the client asked for another
// (sim perf-profile-pathtrace-shadows on a loaded machine, ~16 errors).
func TestWelcomeBeforeFirstSnapshot(t *testing.T) {
	s := authServer(t)
	if err := s.SetNetCodec(CodecDelta); err != nil {
		t.Fatal(err)
	}
	s.Test = true
	s.SetLockstep(true)                          // only the test ticks
	testJoinHook = func(s *Server) { s.Step(1) } // the ticker gets the lock first
	defer func() { testJoinHook = nil }()
	hs := httptest.NewServer(http.HandlerFunc(s.HandleWS))
	defer hs.Close()
	c, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(hs.URL, "http"), nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	_ = c.SetReadDeadline(time.Now().Add(5 * time.Second)) // wall: hang guard
	welcomed := false
	d := &deltaDecoder{}
	for decoded := 0; decoded < 3; {
		kind, b, err := c.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		if kind == websocket.TextMessage {
			welcomed = welcomed || strings.Contains(string(b), `"t":"welcome"`)
			continue
		}
		if !welcomed {
			t.Fatalf("a snapshot (tick %d) came before the welcome: the client drops it", d.tick)
		}
		if err := d.apply(b); err != nil {
			t.Fatalf("snapshot %d: %v", decoded, err)
		}
		decoded++
		s.Step(1)
	}
}
