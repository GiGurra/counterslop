package main

import "testing"

// A phone's screen in the sim: by its shape unless a viewport step names the
// angle (tk_b3b567a6: the other landscape, and the phone turned mid-run).
func TestScreenOrientation(t *testing.T) {
	for _, c := range []struct {
		w, h, angle int
		typ         string
		want        int
	}{
		{844, 390, -1, "landscapePrimary", 90},
		{390, 844, -1, "portraitPrimary", 0},
		{844, 390, 270, "landscapeSecondary", 270},
		{844, 390, 90, "landscapePrimary", 90},
		{390, 844, 180, "portraitSecondary", 180},
	} {
		o := screenOrientation(c.w, c.h, c.angle)
		if o["type"] != c.typ || o["angle"] != c.want {
			t.Errorf("%dx%d at %d: %v, want %s %d", c.w, c.h, c.angle, o, c.typ, c.want)
		}
	}
}
