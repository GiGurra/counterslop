package main

import (
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"testing"
)

func TestLumCheck(t *testing.T) {
	img := image.NewRGBA(image.Rect(0, 0, 100, 50))
	for y := 0; y < 50; y++ {
		for x := 0; x < 100; x++ {
			c := color.RGBA{0, 0, 0, 255}
			if x >= 50 {
				c = color.RGBA{255, 255, 255, 255}
			}
			img.Set(x, y, c)
		}
	}
	p := filepath.Join(t.TempDir(), "a.png")
	f, _ := os.Create(p)
	if err := png.Encode(f, img); err != nil {
		t.Fatal(err)
	}
	f.Close()
	lo, hi := 0.4, 0.6
	if v, err := (&lumCheck{Rect: [4]float64{0.25, 0, 0.75, 1}, Min: &lo, Max: &hi}).check(p); err != nil || v < 0.49 || v > 0.51 {
		t.Fatalf("half black, half white: %v %v", v, err)
	}
	if _, err := (&lumCheck{Rect: [4]float64{0.5, 0, 1, 1}, Max: &hi}).check(p); err == nil {
		t.Fatal("white over max passed")
	}
	if _, err := (&lumCheck{Rect: [4]float64{0, 0, 0.5, 1}, Min: &lo}).check(p); err == nil {
		t.Fatal("black under min passed")
	}
}

func TestLumRelate(t *testing.T) {
	seen := map[string]float64{}
	if err := (&lumCheck{Name: "far"}).relate(0.05, seen); err != nil || seen["far"] != 0.05 {
		t.Fatalf("name: %v %v", err, seen)
	}
	if err := (&lumCheck{NotAbove: "far", Tol: 0.01}).relate(0.059, seen); err != nil {
		t.Fatalf("within tol: %v", err)
	}
	if err := (&lumCheck{NotAbove: "far", Tol: 0.01}).relate(0.061, seen); err == nil {
		t.Fatal("over far + tol passed")
	}
	if err := (&lumCheck{NotAbove: "near"}).relate(0, seen); err == nil {
		t.Fatal("an unknown name passed")
	}
}
