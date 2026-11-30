package main

import (
	"fmt"
	"sort"
)

// Trusted touch input for the touch controls' scenarios (Scenario.Touch):
// CDP Input.dispatchTouchEvent with every finger that is down, as a phone
// reports them; Chrome makes the touch and pointer events of each change.

// finger: one touch point of a "touch" step: at a point, or on the middle of
// the element a CSS selector finds (a button held down).
type finger struct {
	ID int        `json:"id"`
	At [2]float64 `json:"at"`
	On string     `json:"on,omitempty"`
}

// points lists the fingers down, by id (the order a device reports them in).
func (p *page) points() []map[string]any {
	ids := make([]int, 0, len(p.fingers))
	for id := range p.fingers {
		ids = append(ids, id)
	}
	sort.Ints(ids)
	out := []map[string]any{}
	for _, id := range ids {
		at := p.fingers[id]
		out = append(out, map[string]any{"x": at[0], "y": at[1], "id": id, "radiusX": 4, "radiusY": 4, "force": 1})
	}
	return out
}

func (p *page) touchEvent(typ string) error {
	return p.b.call(p.session, "Input.dispatchTouchEvent", map[string]any{"type": typ, "touchPoints": p.points()}, nil)
}

// touch puts these fingers down (a new id) or moves them (one already down).
func (p *page) touch(fs []finger) error {
	if p.fingers == nil {
		p.fingers = map[int][2]float64{}
	}
	var moved bool
	for _, f := range fs {
		if f.On != "" {
			x0, y0, x1, y1, err := p.rect(f.On)
			if err != nil {
				return err
			}
			f.At = [2]float64{(x0 + x1) / 2, (y0 + y1) / 2}
		}
		if _, down := p.fingers[f.ID]; down {
			p.fingers[f.ID] = f.At
			moved = true
			continue
		}
		p.fingers[f.ID] = f.At
		if err := p.touchEvent("touchStart"); err != nil {
			return err
		}
	}
	if moved {
		return p.touchEvent("touchMove")
	}
	return nil
}

// touchUp lifts these fingers.
func (p *page) touchUp(ids []int) error {
	for _, id := range ids {
		if _, down := p.fingers[id]; !down {
			return fmt.Errorf("finger %d is not down", id)
		}
		delete(p.fingers, id)
		// A touchEnd carries no points; with fingers still down, the list
		// without this one releases it (Chrome diffs it with the last).
		typ := "touchEnd"
		if len(p.fingers) > 0 {
			typ = "touchMove"
		}
		if err := p.touchEvent(typ); err != nil {
			return err
		}
	}
	return nil
}

// touchOn taps the middle of the element sel finds with a finger of its own.
func (p *page) touchOn(sel string) error {
	x0, y0, x1, y1, err := p.rect(sel)
	if err != nil {
		return err
	}
	const tapID = 99
	if err := p.touch([]finger{{ID: tapID, At: [2]float64{(x0 + x1) / 2, (y0 + y1) / 2}}}); err != nil {
		return err
	}
	return p.touchUp([]int{tapID})
}
