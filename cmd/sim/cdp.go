package main

// A minimal Chrome DevTools Protocol client: just enough to open isolated
// pages, evaluate JS and take screenshots. Uses the websocket library the game
// server already depends on, so the harness adds no dependencies.

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

type browser struct {
	cmd     *exec.Cmd
	conn    *websocket.Conn
	dataDir string
	lock    *os.File // flocked while the browser lives (chromeproc_linux.go)
	unwatch func()   // ends the watchdog that ends Chrome if the harness dies
	ended   sync.Once

	mu      sync.Mutex
	nextID  int
	pending map[int]chan cdpResp
	logs    map[string][]string // sessionId -> console errors
	// callTimeout: the hang guard on one CDP call while a scenario with
	// "callTimeout" runs (0: cdpTimeout). Set between scenarios only.
	callTimeout time.Duration
}

// guard is the hang guard on one CDP call now.
func (b *browser) guard() time.Duration {
	if b.callTimeout > 0 {
		return b.callTimeout
	}
	return cdpTimeout
}

type cdpResp struct {
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// findChrome returns a Chrome/Chromium binary: $CHROME, then common locations.
func findChrome() (string, error) {
	if p := os.Getenv("CHROME"); p != "" {
		return p, nil
	}
	for _, name := range []string{"google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "/opt/google/chrome/chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"} {
		if p, err := exec.LookPath(name); err == nil {
			return p, nil
		}
	}
	return "", errors.New("no Chrome found; set CHROME=/path/to/chrome")
}

// launchBrowser starts headless Chrome, retrying: a cold CI runner sometimes
// doesn't get Chrome up within the timeout, which says nothing about the game.
// softCompositing: put pages together in software (lockstep and case pages,
// which draw only when asked: on SwiftShader's GPU compositing an idle page
// cost ~0.3 of a core, 5 booted pages 1.4 cores, enough to stretch a boot past
// 30 s on a loaded CI runner). Not for realtime pages: drawing WebGL every
// frame, each frame would be read back for it (lag-compensation's views went
// stale on 4 cores).
func launchBrowser(width, height int, softCompositing bool, flags ...string) (*browser, error) {
	var err error
	for attempt := 1; attempt <= 3; attempt++ {
		var b *browser
		if b, err = launchBrowserOnce(width, height, softCompositing, flags); err == nil {
			return b, nil
		}
		log.Printf("chrome launch attempt %d: %v", attempt, err)
	}
	return nil, err
}

// gpuFlags: how Chrome gets its GPU (-gpu). "swiftshader" (the default, CI's):
// software rendering, the same pixels on every machine. "hw": the machine's own
// GPU through ANGLE on Vulkan (needs /dev/dri; the blocklist would refuse a
// headless GPU); WebGPU scenarios get the hardware adapter too.
func gpuFlags(mode string, webgpu bool) []string {
	if mode == "hw" {
		f := []string{"--use-angle=vulkan", "--enable-features=Vulkan", "--ignore-gpu-blocklist"}
		if runtime.GOOS == "darwin" {
			// macOS: ANGLE on Metal, as a player's Chrome draws there (no Vulkan).
			f = []string{"--use-angle=metal", "--ignore-gpu-blocklist"}
		}
		if webgpu {
			f = append(f, "--enable-unsafe-webgpu")
		}
		return f
	}
	f := []string{"--enable-unsafe-swiftshader", "--use-angle=swiftshader"}
	if webgpu {
		// WebGPU on SwiftShader's Vulkan. Without the Vulkan pair a WebGPU canvas
		// can't be presented headless (the GPU process finds no shared-image
		// backing for its swap chain and drops the device).
		f = append(f, "--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan", "--use-vulkan=swiftshader")
	}
	return f
}

// softwareGPU: an adapter name that is not a hardware GPU (SwiftShader, Mesa's llvmpipe).
var softwareGPU = regexp.MustCompile(`(?i)swiftshader|llvmpipe|softpipe|software`)

// checkGPU: what the page's renderer runs on, as one line for the log; with
// -gpu hw an error if it is software (the flags didn't take: no /dev/dri, a
// blocklisted driver), so a "hardware" number is never SwiftShader's.
func checkGPU(mode string, info gpuInfo) (string, error) {
	line := fmt.Sprintf("%s on %s (timer queries: %v)", info.Renderer, info.GPU, info.TimerQuery)
	if mode == "hw" && (info.GPU == "" || softwareGPU.MatchString(info.GPU)) {
		return line, fmt.Errorf("-gpu hw, but the page got a software adapter: %s", line)
	}
	return line, nil
}

type gpuInfo struct {
	Renderer   string `json:"renderer"`
	GPU        string `json:"gpu"`
	TimerQuery bool   `json:"timerQuery"`
}

func launchBrowserOnce(width, height int, softCompositing bool, flags []string) (*browser, error) {
	bin, err := findChrome()
	if err != nil {
		return nil, err
	}
	if n := sweepChromeDirs(os.TempDir()); n > 0 {
		log.Printf("removed %d stale Chrome profile dir(s) (no harness left)", n)
	}
	dir, err := os.MkdirTemp("", "cs-sim-chrome-")
	if err != nil {
		return nil, err
	}
	lock, err := lockChromeDir(dir)
	if err != nil {
		_ = os.RemoveAll(dir)
		return nil, err
	}
	cmd := exec.Command(bin,
		"--headless=new", "--no-sandbox", "--mute-audio", "--no-first-run", "--enable-precise-memory-info", // performance.memory per allocation (driveProbe: the heap a frame allocates)
		"--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows",
		fmt.Sprintf("--window-size=%d,%d", width, height),
		"--host-resolver-rules=MAP "+insecureHost+" 127.0.0.1", // scenario "insecure": a non-secure origin on loopback
		"--remote-debugging-port=0", "--user-data-dir="+dir, "about:blank")
	cmd.Args = append(cmd.Args[:len(cmd.Args)-1], append(flags, "about:blank")...)
	if softCompositing { // WebGL still renders in the GPU process; only putting the page together moves
		cmd.Args = append(cmd.Args[:len(cmd.Args)-1], "--disable-gpu-compositing", "about:blank")
	}
	cmd.SysProcAttr = chromeSysProcAttr()
	b := &browser{cmd: cmd, dataDir: dir, lock: lock, pending: map[int]chan cdpResp{}, logs: map[string][]string{}}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		b.end()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		b.end()
		return nil, err
	}
	if b.unwatch, err = watchChrome(cmd.Process, dir); err != nil {
		b.end()
		return nil, err
	}
	trackBrowser(b, true)
	// Chrome prints its DevTools websocket URL on stderr.
	urlCh := make(chan string, 1)
	go func() {
		re := regexp.MustCompile(`DevTools listening on (ws://\S+)`)
		sc := bufio.NewScanner(stderr)
		for sc.Scan() {
			if m := re.FindStringSubmatch(sc.Text()); m != nil {
				urlCh <- m[1]
			}
		}
	}()
	var wsURL string
	select {
	case wsURL = <-urlCh:
	case <-time.After(20 * time.Second): // wall: hang guard (Chrome start)
		b.end()
		return nil, errors.New("chrome did not start")
	}
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		b.end()
		return nil, err
	}
	b.conn = conn
	go b.readLoop()
	return b, nil
}

func (b *browser) readLoop() {
	for {
		var m struct {
			ID        int             `json:"id"`
			Method    string          `json:"method"`
			SessionID string          `json:"sessionId"`
			Params    json.RawMessage `json:"params"`
			cdpResp
		}
		if err := b.conn.ReadJSON(&m); err != nil {
			return
		}
		if m.ID != 0 {
			b.mu.Lock()
			ch := b.pending[m.ID]
			delete(b.pending, m.ID)
			b.mu.Unlock()
			if ch != nil {
				ch <- m.cdpResp
			}
			continue
		}
		// Keep page errors and console errors/warnings: they go into the snapshot JSON.
		switch m.Method {
		case "Runtime.exceptionThrown":
			var p struct {
				Details struct {
					Text      string `json:"text"`
					Exception struct {
						Description string `json:"description"`
					} `json:"exception"`
				} `json:"exceptionDetails"`
			}
			_ = json.Unmarshal(m.Params, &p)
			b.addLog(m.SessionID, "exception: "+p.Details.Text+" "+p.Details.Exception.Description)
		case "Runtime.consoleAPICalled":
			var p struct {
				Type string `json:"type"`
				Args []struct {
					Value       any    `json:"value"`
					Description string `json:"description"`
				} `json:"args"`
			}
			_ = json.Unmarshal(m.Params, &p)
			if p.Type == "error" || p.Type == "warning" {
				parts := []string{}
				for _, a := range p.Args {
					if a.Value != nil {
						parts = append(parts, fmt.Sprint(a.Value))
					} else {
						parts = append(parts, a.Description)
					}
				}
				b.addLog(m.SessionID, p.Type+": "+strings.Join(parts, " "))
			}
		}
	}
}

func (b *browser) addLog(session, line string) {
	b.mu.Lock()
	b.logs[session] = append(b.logs[session], line)
	b.mu.Unlock()
}

func (b *browser) takeLogs(session string) []string {
	b.mu.Lock()
	defer b.mu.Unlock()
	l := b.logs[session]
	delete(b.logs, session)
	return l
}

// call sends a CDP command (to the browser, or to a page when session != "").
func (b *browser) call(session, method string, params any, out any) error {
	b.mu.Lock()
	b.nextID++
	id := b.nextID
	ch := make(chan cdpResp, 1)
	b.pending[id] = ch
	msg := map[string]any{"id": id, "method": method, "params": params}
	if session != "" {
		msg["sessionId"] = session
	}
	// A deadline on the write too: a Chrome that stops reading would else
	// block it, holding b.mu, and with it every call on this browser, forever.
	_ = b.conn.SetWriteDeadline(time.Now().Add(b.guard())) // wall: hang guard
	err := b.conn.WriteJSON(msg)
	b.mu.Unlock()
	if err != nil {
		return err
	}
	select {
	case r := <-ch:
		if r.Error != nil {
			return fmt.Errorf("%s: %s", method, r.Error.Message)
		}
		if out != nil {
			return json.Unmarshal(r.Result, out)
		}
		return nil
	case <-time.After(b.guard()): // wall: hang guard (one CDP call)
		return fmt.Errorf("%s: timeout", method)
	}
}

// page is one isolated browser context (own storage) with one tab.
type page struct {
	b       *browser
	session string
	ctx     string             // browser context id
	fingers map[int][2]float64 // touch points down (touch.go)
	mobile  bool               // a phone's page (Scenario.Touch): resize keeps it mobile
	angle   int                // a phone's screen.orientation.angle for the next resize (Step.Viewport's third); -1: by its shape
	scale   float64            // the device pixel ratio (pageInit.scale); 0: 1
}

// dispose closes the tab and its browser context (its storage goes with it).
func (p *page) dispose() {
	_ = p.b.call("", "Target.disposeBrowserContext", map[string]any{"browserContextId": p.ctx}, nil)
}

// pageInit is what a page gets before its own scripts run.
type pageInit struct {
	scripts  []string // Page.addScriptToEvaluateOnNewDocument (lockstep: vclock.js)
	throttle float64  // Emulation.setCPUThrottlingRate (> 1: that many times slower)
	touch    bool     // a phone: touch emulation and a mobile viewport (Scenario.Touch)
	scale    float64  // the device pixel ratio (-pixel-scale; 0: 1)
}

func (b *browser) newPage(url string, width, height int, init ...pageInit) (*page, error) {
	var ctx struct {
		ID string `json:"browserContextId"`
	}
	if err := b.call("", "Target.createBrowserContext", map[string]any{}, &ctx); err != nil {
		return nil, err
	}
	var tgt struct {
		ID string `json:"targetId"`
	}
	if err := b.call("", "Target.createTarget", map[string]any{"url": "about:blank", "browserContextId": ctx.ID, "newWindow": true}, &tgt); err != nil {
		return nil, err
	}
	var att struct {
		Session string `json:"sessionId"`
	}
	if err := b.call("", "Target.attachToTarget", map[string]any{"targetId": tgt.ID, "flatten": true}, &att); err != nil {
		return nil, err
	}
	p := &page{b: b, session: att.Session, ctx: ctx.ID, angle: -1}
	for _, in := range init {
		p.mobile = p.mobile || in.touch
		if in.scale > 0 {
			p.scale = in.scale
		}
	}
	type cmd struct {
		m string
		p any
	}
	cmds := []cmd{
		{"Page.enable", map[string]any{}},
		{"Runtime.enable", map[string]any{}},
		{"Emulation.setDeviceMetricsOverride", p.metrics(width, height)},
		{"Emulation.setFocusEmulationEnabled", map[string]any{"enabled": true}},
	}
	if p.mobile {
		cmds = append(cmds, cmd{"Emulation.setTouchEmulationEnabled", map[string]any{"enabled": true, "maxTouchPoints": 5}})
	}
	for _, in := range init {
		for _, src := range in.scripts {
			cmds = append(cmds, cmd{"Page.addScriptToEvaluateOnNewDocument", map[string]any{"source": src}})
		}
		if in.throttle > 1 {
			cmds = append(cmds, cmd{"Emulation.setCPUThrottlingRate", map[string]any{"rate": in.throttle}})
		}
	}
	cmds = append(cmds, cmd{"Page.navigate", map[string]any{"url": url}})
	for _, c := range cmds {
		if err := b.call(p.session, c.m, c.p, nil); err != nil {
			return nil, err
		}
	}
	return p, nil
}

// eval runs a JS expression (promises awaited) and decodes its JSON value into out.
func (p *page) eval(expr string, out any) error {
	var r struct {
		Result struct {
			Value json.RawMessage `json:"value"`
		} `json:"result"`
		Exception *struct {
			Text      string `json:"text"`
			Exception struct {
				Description string `json:"description"`
			} `json:"exception"`
		} `json:"exceptionDetails"`
	}
	err := p.b.call(p.session, "Runtime.evaluate", map[string]any{"expression": expr, "awaitPromise": true, "returnByValue": true}, &r)
	if err != nil {
		return err
	}
	if r.Exception != nil {
		return fmt.Errorf("%s %s", r.Exception.Text, r.Exception.Exception.Description)
	}
	if out != nil && len(r.Result.Value) > 0 {
		return json.Unmarshal(r.Result.Value, out)
	}
	return nil
}

func (p *page) screenshot() ([]byte, error) {
	var r struct {
		Data []byte `json:"data"` // base64 in JSON, decoded by encoding/json
	}
	// optimizeForSpeed: faster zlib, still lossless (~0.48 -> 0.34 s a shot under SwiftShader).
	err := p.b.call(p.session, "Page.captureScreenshot", map[string]any{"format": "png", "optimizeForSpeed": true}, &r)
	return r.Data, err
}

// insecureHost: the hostname an "insecure" scenario loads its pages from.
const insecureHost = "insecure.test"

// cdpTimeout: a hang guard on one CDP call (wall time).
const cdpTimeout = 60 * time.Second

// kill ends Chrome at once, without a CDP call (a stuck one may hold b.mu):
// every call in flight or to come on it fails instead of waiting.
func (b *browser) kill() {
	killChrome(b.cmd.Process)
	_ = b.conn.Close()
}

// close asks Chrome to exit, then ends it for good (end).
func (b *browser) close() {
	_ = b.call("", "Browser.close", map[string]any{}, nil)
	_ = b.conn.Close()
	done := make(chan struct{})
	go func() { _ = b.cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second): // wall: hang guard (Chrome exit)
	}
	b.end()
}

// end kills Chrome's whole process group (what Browser.close left too), reaps
// it, and removes its user-data-dir. Safe to call more than once and from the
// signal handler.
func (b *browser) end() {
	b.ended.Do(func() {
		if b.unwatch != nil {
			b.unwatch()
		}
		killChrome(b.cmd.Process)
		if b.conn != nil {
			_ = b.conn.Close()
		}
		if b.cmd.Process != nil {
			done := make(chan struct{})
			go func() { _, _ = b.cmd.Process.Wait(); close(done) }()
			select {
			case <-done:
			case <-time.After(5 * time.Second): // wall: hang guard (reaping Chrome)
			}
		}
		if b.lock != nil {
			_ = b.lock.Close()
		}
		_ = os.RemoveAll(b.dataDir)
		trackBrowser(b, false)
	})
}

// The browsers alive now, so a SIGINT/SIGTERM can end them all (endAllBrowsers).
var (
	liveMu       sync.Mutex
	liveBrowsers = map[*browser]bool{}
)

func trackBrowser(b *browser, live bool) {
	liveMu.Lock()
	defer liveMu.Unlock()
	if live {
		liveBrowsers[b] = true
	} else {
		delete(liveBrowsers, b)
	}
}

// endAllBrowsers ends every live browser (the harness is about to exit).
func endAllBrowsers() {
	liveMu.Lock()
	bs := make([]*browser, 0, len(liveBrowsers))
	for b := range liveBrowsers {
		bs = append(bs, b)
	}
	liveMu.Unlock()
	var wg sync.WaitGroup
	for _, b := range bs {
		wg.Add(1)
		go func() { defer wg.Done(); b.end() }()
	}
	wg.Wait()
}

// click presses and releases the left mouse button at (x, y): a trusted input
// event, so the page gets user activation.
func (p *page) click(x, y float64) error {
	for _, typ := range []string{"mousePressed", "mouseReleased"} {
		err := p.b.call(p.session, "Input.dispatchMouseEvent", map[string]any{"type": typ, "x": x, "y": y, "button": "left", "clickCount": 1}, nil)
		if err != nil {
			return err
		}
	}
	return nil
}

// resize sets the viewport to w x h CSS px (as newPage does on open).
// It returns once the page has rendered at the new size: a media query's
// "change" (the buy menu's layout: buymenu.js useMedia) fires only in the
// browser's next rendering update, so a step right after the override could
// still see the old layout, more so on a loaded machine (CI's buy-menu flake).
// The rendering update evaluates media queries before it runs the frame's
// animation callbacks: after two real animation frames every listener has
// run, and a real timer after them lets Preact's re-render (a microtask) land.
func (p *page) resize(w, h int) error {
	if err := p.b.call(p.session, "Emulation.setDeviceMetricsOverride", p.metrics(w, h), nil); err != nil {
		return err
	}
	return p.eval(fmt.Sprintf(resizeSettled, w, h), nil)
}

// metrics: the device a page emulates at w x h CSS px. A phone's (Scenario.Touch)
// screen turns with it: wider than tall is landscape with the phone's top to the
// left (screen.orientation.angle 90, as most phones turn), else portrait.
func (p *page) metrics(w, h int) map[string]any {
	dpr := 1.0
	if p.scale > 0 {
		dpr = p.scale
	}
	m := map[string]any{"width": w, "height": h, "deviceScaleFactor": dpr, "mobile": p.mobile}
	if p.mobile {
		m["screenOrientation"] = screenOrientation(w, h, p.angle)
	}
	return m
}

// screenOrientation: CDP's screenOrientation for a phone's screen at angle
// (-1: by its shape, landscape with the top to the left wider than tall).
func screenOrientation(w, h, angle int) map[string]any {
	if angle < 0 {
		angle = 0
		if w > h {
			angle = 90
		}
	}
	types := map[int]string{0: "portraitPrimary", 90: "landscapePrimary", 180: "portraitSecondary", 270: "landscapeSecondary"}
	return map[string]any{"type": types[angle], "angle": angle}
}

// resizeSettled waits (in the page, on its real timers: a lockstep page's own
// are virtual) for innerWidth x innerHeight to be w x h, then two real frames
// and a timer; it gives up after 5 s (a hang guard, not a pass).
const resizeSettled = `new Promise((ok, fail) => {
  const r = window.__real || window, raf = r.requestAnimationFrame || ((f) => r.setTimeout(f, 16)), t0 = r.perfNow ? r.perfNow() : performance.now();
  const now = () => (r.perfNow ? r.perfNow() : performance.now());
  const frames = (n) => n ? raf(() => frames(n - 1)) : r.setTimeout(() => ok(true), 0);
  (function wait() {
    if (innerWidth === %[1]d && innerHeight === %[2]d) return frames(2);
    if (now() - t0 > 5000) return fail(new Error("viewport never became %[1]dx%[2]d"));
    r.setTimeout(wait, 10);
  })();
})`

// reload reloads the page and waits (up to 15 s) for window.__cs to exist again.
func (p *page) reload() error {
	// As the game reloads itself (no leave prompt, which would block headless).
	if err := p.eval("(window.__real?.setTimeout ?? setTimeout)(() => __cs.restartPage(), 0), true", nil); err != nil { // real timer: a lockstep page's own are virtual
		return err
	}
	time.Sleep(300 * time.Millisecond) // wall: the reload is the browser's own work (no game time)
	for range 150 {
		var ok bool
		if err := p.eval("typeof window.__cs === 'object'", &ok); err == nil && ok {
			return nil
		}
		time.Sleep(100 * time.Millisecond) // wall: polls; hang guard 15 s
	}
	return fmt.Errorf("test API did not come back after reload")
}
