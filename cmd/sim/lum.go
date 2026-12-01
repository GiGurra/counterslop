package main

import (
	"fmt"
	"image"
	"image/png"
	"os"
)

// lumCheck: a snapshot step's brightness assertion, for what only the picture shows
// (the ray tracer's shading has no state to assert on): the mean Rec. 709 luminance,
// 0..1, of a rect of the PNG (fractions of its size, from the top left).
type lumCheck struct {
	Rect [4]float64 `json:"rect"`
	Min  *float64   `json:"min,omitempty"`
	Max  *float64   `json:"max,omitempty"`
	// Name keeps this value for later checks in the run (per client); NotAbove names an
	// earlier one this value may exceed by at most Tol (a shadow that must not lighten
	// as its caster nears: lamp-shadows-contact).
	Name     string  `json:"name,omitempty"`
	NotAbove string  `json:"notAbove,omitempty"`
	Tol      float64 `json:"tol,omitempty"`
}

// relate checks v against the earlier named values (seen) and records it under Name.
func (l *lumCheck) relate(v float64, seen map[string]float64) error {
	if l.NotAbove != "" {
		ref, ok := seen[l.NotAbove]
		if !ok {
			return fmt.Errorf("notAbove %q: no earlier luminance by that name", l.NotAbove)
		}
		if v > ref+l.Tol {
			return fmt.Errorf("mean luminance %.3f in %v, want <= %q's %.3f + %.3f", v, l.Rect, l.NotAbove, ref, l.Tol)
		}
	}
	if l.Name != "" {
		seen[l.Name] = v
	}
	return nil
}

func (l *lumCheck) check(path string) (float64, error) {
	f, err := os.Open(path)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	img, err := png.Decode(f)
	if err != nil {
		return 0, err
	}
	v := meanLum(img, l.Rect)
	switch {
	case l.Min != nil && v < *l.Min:
		return v, fmt.Errorf("mean luminance %.3f in %v, want >= %.3f", v, l.Rect, *l.Min)
	case l.Max != nil && v > *l.Max:
		return v, fmt.Errorf("mean luminance %.3f in %v, want <= %.3f", v, l.Rect, *l.Max)
	}
	return v, nil
}

func meanLum(img image.Image, r [4]float64) float64 {
	b := img.Bounds()
	w, h := float64(b.Dx()), float64(b.Dy())
	x0, y0 := b.Min.X+int(r[0]*w), b.Min.Y+int(r[1]*h)
	x1, y1 := b.Min.X+int(r[2]*w), b.Min.Y+int(r[3]*h)
	sum, n := 0.0, 0
	for y := y0; y < y1; y++ {
		for x := x0; x < x1; x++ {
			cr, cg, cb, _ := img.At(x, y).RGBA()
			sum += (0.2126*float64(cr) + 0.7152*float64(cg) + 0.0722*float64(cb)) / 65535
			n++
		}
	}
	if n == 0 {
		return 0
	}
	return sum / float64(n)
}
