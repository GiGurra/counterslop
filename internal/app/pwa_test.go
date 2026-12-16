package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image/png"
	"regexp"
	"strings"
	"testing"
)

// Chrome installs the page as an app (own window, no badge) only with a manifest that
// has a name, start_url, display and icons at 192 and 512 px (and a maskable one for a
// clean Android launcher icon), linked from the page.
func TestManifestMakesTheGameInstallable(t *testing.T) {
	a := newApp(t, Options{})
	res, body := get(t, a.Handler, "/manifest.webmanifest")
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "application/manifest+json" || res.Header.Get("Cache-Control") != "no-cache" {
		t.Fatalf("manifest: %d %v", res.StatusCode, res.Header)
	}
	var m struct {
		ID              string `json:"id"`
		Name            string `json:"name"`
		ShortName       string `json:"short_name"`
		StartURL        string `json:"start_url"`
		Scope           string `json:"scope"`
		Display         string `json:"display"`
		BackgroundColor string `json:"background_color"`
		ThemeColor      string `json:"theme_color"`
		Icons           []struct{ Src, Sizes, Type, Purpose string }
	}
	if err := json.Unmarshal([]byte(body), &m); err != nil {
		t.Fatalf("manifest is not JSON: %v\n%s", err, body)
	}
	if m.Name == "" || m.ShortName == "" || m.StartURL != "/?app=1" || m.Scope != "/" || m.ID != "/" {
		t.Errorf("names/urls: %+v", m)
	}
	if m.Display != "fullscreen" && m.Display != "standalone" {
		t.Errorf("display %q: Chrome makes a tab shortcut, not an app", m.Display)
	}
	if m.BackgroundColor != pwaColor || m.ThemeColor != pwaColor {
		t.Errorf("colours %q %q, want the page's %q", m.BackgroundColor, m.ThemeColor, pwaColor)
	}
	want := map[string]bool{"192x192 any": false, "512x512 any": false, "512x512 maskable": false}
	for _, ic := range m.Icons {
		purpose := ic.Purpose
		if purpose == "" {
			purpose = "any"
		}
		want[ic.Sizes+" "+purpose] = true
		if ic.Type != "image/png" || !regexp.MustCompile(`^/pwa/v-[0-9a-f]{16}/[a-z0-9-]+\.png$`).MatchString(ic.Src) {
			t.Errorf("icon %+v", ic)
		}
		res, img := get(t, a.Handler, ic.Src)
		if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/png" || res.Header.Get("Cache-Control") != pwaImmutable {
			t.Fatalf("%s: %d %v", ic.Src, res.StatusCode, res.Header)
		}
		cfg, err := png.DecodeConfig(strings.NewReader(img))
		if err != nil || ic.Sizes != fmt.Sprintf("%dx%d", cfg.Width, cfg.Height) {
			t.Errorf("%s: %v %dx%d, manifest says %s", ic.Src, err, cfg.Width, cfg.Height, ic.Sizes)
		}
	}
	for k, ok := range want {
		if !ok {
			t.Errorf("no %s icon", k)
		}
	}
}

// The page links the manifest, its theme colour and the iOS icon, at the app's own
// routes (not under the client build prefix) and with versioned icon URLs.
func TestIndexLinksTheManifest(t *testing.T) {
	a := newApp(t, Options{})
	_, body := get(t, a.Handler, "/")
	for _, re := range []string{
		`<link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">`, // behind cookie auth (e.g. Cloudflare Access) the manifest fetch must carry cookies
		`<meta name="theme-color" content="` + pwaColor + `">`,
		`<link rel="apple-touch-icon" href="/pwa/v-[0-9a-f]{16}/apple-touch-icon.png">`,
	} {
		if !regexp.MustCompile(re).MatchString(body) {
			t.Errorf("index.html lacks %s", re)
		}
	}
	href := regexp.MustCompile(`apple-touch-icon" href="([^"]+)"`).FindStringSubmatch(body)
	if href == nil {
		t.Fatal("no apple-touch-icon href")
	}
	res, img := get(t, a.Handler, href[1])
	if res.StatusCode != 200 || res.Header.Get("Content-Type") != "image/png" {
		t.Fatalf("%s: %d", href[1], res.StatusCode)
	}
	if cfg, err := png.DecodeConfig(strings.NewReader(img)); err != nil || cfg.Width != 180 {
		t.Errorf("apple-touch-icon: %v %d px", err, cfg.Width)
	}
	// An unversioned or unknown icon URL: the bare one revalidates, junk is 404.
	if res, _ := get(t, a.Handler, "/pwa/icon-192.png"); res.StatusCode != 200 || res.Header.Get("Cache-Control") != "no-cache" {
		t.Errorf("bare icon URL: %d %v", res.StatusCode, res.Header)
	}
	for _, p := range []string{"/pwa/nope.png", "/pwa/x-1/icon-192.png"} {
		if res, _ := get(t, a.Handler, p); res.StatusCode != 404 {
			t.Errorf("%s: %d, want 404", p, res.StatusCode)
		}
	}
}

// The icons are the favicon's motif: "any" has transparent rounded corners, maskable and
// apple are opaque to the edge (the launcher/iOS cuts the shape), the cross dark in the
// middle and, on the maskable one, inside the safe zone (radius 0.4 x size).
func TestIconsAreDrawn(t *testing.T) {
	for _, f := range pwaFiles {
		img, err := png.Decode(bytes.NewReader(pwa().files[f.name]))
		if err != nil {
			t.Fatal(f.name, err)
		}
		at := func(fx, fy float64) (r, g, b, a uint32) {
			return img.At(int(fx*float64(f.size)), int(fy*float64(f.size))).RGBA()
		}
		if _, _, _, a := at(0, 0); (a == 0) != (f.cut == "any") {
			t.Errorf("%s: corner alpha %d", f.name, a)
		}
		if r, g, _, a := at(0.5, 0.5); a != 0xffff || r > 0x3000 || g > 0x3000 {
			t.Errorf("%s: centre not the dark cross", f.name)
		}
		if _, g, _, a := at(0.2, 0.2); a != 0xffff || g < 0xf000 {
			t.Errorf("%s: off the cross not green", f.name)
		}
		if f.cut == "maskable" {
			// Everything dark lies within the safe circle.
			for y := 0; y < f.size; y++ {
				for x := 0; x < f.size; x++ {
					if _, g, _, _ := img.At(x, y).RGBA(); g < 0x8000 {
						dx, dy := float64(x)+0.5-float64(f.size)/2, float64(y)+0.5-float64(f.size)/2
						if dx*dx+dy*dy > 0.4*0.4*float64(f.size*f.size) {
							t.Fatalf("%s: cross pixel (%d,%d) outside the safe zone", f.name, x, y)
						}
					}
				}
			}
		}
	}
}
