package sim

import (
	"math"

	"github.com/gigurra/counterslop/internal/content"
)

// Cars and movers (tk_bae47ca7): a car's wheels stand on a mover's box as on
// the map's, a car standing on one is carried with it (its travel in the
// sub-step: in its frame, as a body riding it, movers.go ride), and a box
// that moves into the car's body pushes it out (its velocity given to the
// contact). The map's boxes push after the movers': a mover shoves a car up
// to a wall, never into it; where the wall held it, the box slides through
// the car (it crushes it, as a body).

// carMoverReach: how far past the car's own size a mover counts as near it.
const carMoverReach = 1.0

// carMovers sets w.dyn and w.cur to the movers near car c from t0 to t1 and
// carries c by the one its wheels stand on at t0 (the probes' rays, as
// stuntStep casts them, against the boxes where they were).
func (w *World) carMovers(sp *CarSpec, c *Car, t0, t1 float64) {
	w.dyn = w.dyn[:0]
	w.cur = w.cur[:0]
	r := float64(0.5*math.Max(sp.Size[0], sp.Size[2])) + sp.Size[1] + carMoverReach
	for i := range w.Movers {
		lo, hi := w.sweep(i)
		if c.Pos[0]+r > lo[0] && c.Pos[0]-r < hi[0] && c.Pos[1]+r > lo[1] && c.Pos[1]-r < hi[1] && c.Pos[2]+r > lo[2] && c.Pos[2]-r < hi[2] {
			w.addMover(i, t0, t1)
		}
	}
	w.carFrame(sp, c, t0, t1)
	if len(w.dyn) == 0 {
		return
	}
	rt, up, fw := CarAxes(c)
	down := vScale(up, -1)
	top0 := sp.Travel + carProbeUp
	reach := top0 + carSag(sp, w.carGrav())
	fl, fr := float64(sp.Wheelbase/2), float64(sp.Track/2)
	best, on := reach, -1
	for i := range 4 {
		a, s := fl, -fr
		if i == 1 || i == 3 {
			s = fr
		}
		if i >= 2 {
			a = -fl
		}
		o := vAdd(vAdd(vAdd(c.Pos, fw, a), rt, s), up, top0)
		t, _, _ := w.rayStatic(o, down, best)
		for j := range w.dyn {
			d := &w.dyn[j]
			if !d.On0 {
				continue
			}
			if tj, _, f := RaySolid(o, down, &d.B0); f >= 0 && tj >= 0 && tj < t {
				t, best, on = tj, tj, j
			}
		}
	}
	if on >= 0 {
		c.Pos = vAdd(c.Pos, w.dyn[on].D, 1)
	}
	for i := range w.dyn {
		if w.dyn[i].On1 {
			w.cur = append(w.cur, w.dyn[i].B1)
		}
	}
}

// carFrame moves car c with the ship whose cabin (a gravity zone carried by
// a mover) holds its centre of mass over the sub-step t0 -> t1, in the air as
// on the floor, and takes the movers' solids of the sub-step (w.dyn)
// relative to it: the cabin is its frame, as a passenger's (frames.go carry).
func (w *World) carFrame(sp *CarSpec, c *Car, t0, t1 float64) {
	if w.fg != GravDown || len(w.Zones) == 0 {
		return
	}
	f := carrierAt(w.Movers, w.Zones, c.Pos, float64(2*float64(sp.Size[1]*carComY)), t0)
	if f == 0 {
		return
	}
	m := &w.Movers[f-1]
	o0, o1 := MoverOffset(m, t0), MoverOffset(m, t1)
	d := Vec3{o1[0] - o0[0], o1[1] - o0[1], o1[2] - o0[2]}
	c.Pos = vAdd(c.Pos, d, 1)
	for i := range w.dyn {
		x := &w.dyn[i]
		for a := range 3 {
			r := x.D[a] - d[a] // its travel in the frame
			if math.Abs(r) < 1e-9 {
				r = 0 // the cabin's own boxes: still in it (rounding aside)
			}
			x.D[a] = r
			x.B0.Min[a], x.B0.Max[a] = x.B1.Min[a]-r, x.B1.Max[a]-r
		}
	}
}

// rayStatic: the map's nearest hit along the ray within maxT (maxT: none).
func (w *World) rayStatic(o, d Vec3, maxT float64) (float64, Vec3, bool) {
	t, n, _, _, ok := w.stuntRayMap(o, d, maxT)
	return t, n, ok
}

// rayMovers: the movers' boxes (w.cur) nearest hit along the ray within
// maxT, its face's normal; false: none.
func (w *World) rayMovers(o, d Vec3, maxT float64) (float64, Vec3, bool) {
	best, bn, ok := maxT, Vec3{}, false
	for i := range w.cur {
		if t, _, f := RaySolid(o, d, &w.cur[i]); f >= 0 && t >= 0 && t < best {
			best, bn, ok = t, FaceNormal(&w.cur[i], f, d), true
		}
	}
	return best, bn, ok
}

// bodyMovers pushes the body's point pt out of the movers' boxes (w.cur),
// the contact taken on the car's speed relative to the box's (its travel in
// the sub-step over h).
func (w *World) bodyMovers(c *Car, b *carRigid, pt *Vec3, comY, h float64) {
	k := 0
	for i := range w.dyn {
		d := &w.dyn[i]
		if !d.On1 {
			continue
		}
		bx := &w.cur[k]
		k++
		p := *pt
		if p[0] < bx.Min[0] || p[0] > bx.Max[0] || p[1] < bx.Min[1] || p[1] > bx.Max[1] || p[2] < bx.Min[2] || p[2] > bx.Max[2] {
			continue
		}
		// In it where it was too: the car didn't go (a wall held it), the box
		// slides through it (crushes it, as a body: push.go), it never shoves
		// the car into the wall.
		if d.On0 && inBox(&d.B0, p, 1e-6) {
			continue
		}
		if dist, n := boxDist(bx, p); dist < 0 {
			*pt = c.stuntHitWith(b, p, n, -dist, comY, carRestit, carBodyMu, vScale(d.D, 1/h))
		}
	}
}

// inBox: p is inside b by more than e on every side.
func inBox(b *content.Box, p Vec3, e float64) bool {
	return p[0] > b.Min[0]+e && p[0] < b.Max[0]-e && p[1] > b.Min[1]+e && p[1] < b.Max[1]-e && p[2] > b.Min[2]+e && p[2] < b.Max[2]-e
}
