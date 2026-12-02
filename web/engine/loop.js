// Frame scheduling. Two modes:
//
// raf (vsync): one tick per requestAnimationFrame, i.e. per display refresh.
//   The default "even" limiter only caps at integer divisors of the refresh
//   (tick every n-th vsync), because rAF is tied to the compositor's vsync:
//   anything else beats against the refresh and drops a frame every so often.
//   The opt-in "latency" limiter is the original one: any cap (incl. auto =
//   refresh − 3) by skipping vsyncs, and it may micro-stutter.
//
// unlocked (vsync off, experimental low latency): ticks are paced evenly at an
//   exact interval (fps_max_unlocked, 0 = uncapped): a timer sleeps until ~1.5 ms
//   before the deadline, then a short spin finishes it. The spin yields to the
//   browser on every step (each step is its own task), and no tick runs in the
//   last ~1.5 ms before the next vsync, so compositing, input and websocket
//   messages are never starved. The browser still shows one frame per vsync;
//   ticking faster only makes the shown frame fresher.
//
// Stats separate ticks (simulate + render) from presented frames (vsyncs whose
// frame had new content), since only the latter reach the screen.
// `settings` is any store with get() -> {fps_limit, fps_max, fps_max_unlocked, cl_loop, cl_showfps} and subscribe(fn).
// `env` overrides the browser (now, raf, setTimeout, clearTimeout, MessageChannel,
// document): the tests drive the loop on a fake clock and a fake display.
//
// The display's refresh is measured from rAF deltas (refreshFrom), which are
// whole multiples of the refresh when the renderer can't keep up: those keep the
// refresh, so "display 120 Hz" never follows a falling frame rate, and neither
// does a cap derived from it (refresh − 3, refresh/n). Off means no limiting.
// The estimate is sticky, so it is measured afresh when the display may have
// changed (the window moved to another monitor): on a screen 'change' event, a
// devicePixelRatio change (matchMedia) or a change of screen size/position
// (polled every 30 rAFs), and, as a fallback without any event, after ~2 s in
// which no rAF delta was a single refresh while the ticks were cheap (a 120 Hz
// estimate on a 60 Hz display: every delta two "refreshes" though the frames
// cost little). Slow frames keep the refresh: an expensive tick resets that
// run, and mixed multiples (2 and 3 refreshes) still measure as the refresh.
// `env.window` (default globalThis) provides screen, matchMedia, devicePixelRatio.

const RING = 240;
const STAMPS = 4096; // render timestamps: enough for a second at uncapped rates
const VSYNC_GUARD_MS = 1.5;
const FALLBACK_RUN_MS = 2000; // no single-refresh delta for this long (cheap ticks): re-measure
const SCREEN_POLL_RAFS = 30;

export function createLoop(tick, settings, env = {}) {
  const E = {
    now: () => performance.now(), raf: (f) => requestAnimationFrame(f),
    setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (t) => clearTimeout(t),
    MessageChannel: globalThis.MessageChannel, document: globalThis.document, ...env,
  };
  const requestAnimationFrame_ = E.raf, now_ = E.now, document_ = E.document;
  const st = {
    refreshMs: 1000 / 60, // measured display interval (median of rAF deltas)
    frameTimes: new Float32Array(RING), fi: 0, frames: 0,    // tick-to-tick ms
    presentTimes: new Float32Array(RING), pi: 0, presents: 0, // presented-frame intervals, ms
    capMs: 0, divisor: 1, workMs: 0,
    renderStamps: new Float64Array(STAMPS).fill(-Infinity), ri: 0, // when frames were actually drawn
  };
  const rafDeltas = [];
  // Re-measuring: the next estimate ignores the current one (fresh), and the
  // fallback's run of rAFs without a single-refresh delta (ms).
  let fresh = false, noSingleMs = 0, lastWorkMs = 0;
  function remeasure() { rafDeltas.length = 0; fresh = true; noSingleMs = 0; st.remeasures = (st.remeasures || 0) + 1; }
  st.remeasure = remeasure;
  const W = E.window ?? globalThis;
  const screenKey = () => {
    const sc = W.screen;
    return sc ? `${sc.width}x${sc.height}@${sc.availLeft ?? 0},${sc.availTop ?? 0}/${W.devicePixelRatio ?? 1}` : "";
  };
  let lastScreen = screenKey();
  const onScreen = () => { lastScreen = screenKey(); remeasure(); };
  W.screen?.addEventListener?.("change", onScreen);
  // matchMedia for the current ratio fires once when it stops matching: re-arm for the new one
  (function watchDpr() {
    const q = W.matchMedia?.(`(resolution: ${W.devicePixelRatio ?? 1}dppx)`);
    q?.addEventListener?.("change", () => { onScreen(); watchDpr(); }, { once: true });
  })();
  let lastRaf = 0, lastEven = 0, lastTick = 0, lastPresent = 0, tickedSinceRaf = false, rafCount = 0;
  const unlocked = () => settings.get().cl_loop === "unlocked";

  // tick(now) may return false when it ran the sim but drew nothing (e.g. the
  // GPU frames-in-flight limit): that counts as a tick, not a rendered frame.
  function runTick(now) {
    if (lastTick) {
      st.frameTimes[st.fi] = now - lastTick;
      st.fi = (st.fi + 1) % RING;
      st.frames++;
    }
    lastTick = now;
    const t0 = now_();
    const drew = tick(now) !== false;
    lastWorkMs = now_() - t0;
    st.workMs = st.workMs * 0.9 + lastWorkMs * 0.1;
    if (drew) {
      tickedSinceRaf = true;
      st.renderStamps[st.ri] = now; st.ri = (st.ri + 1) % STAMPS;
    }
  }

  // Late latch (r_late_input, vsync mode): instead of ticking at the start of
  // the vsync interval, wait until just enough time is left to render before
  // the compositor's deadline, so input is sampled as late as possible.
  let lateTimer = 0;
  function lateTick() {
    const target = lastRaf + st.refreshMs - Math.max(3, st.workMs * 1.5 + 1.5);
    const go = () => {
      lateTimer = 0;
      const now = now_();
      if (now < target - 0.3) { lateTimer = -1; ch2.port2.postMessage(0); return; }
      runTick(now);
    };
    ch2.port1.onmessage = go;
    const wait = target - now_();
    if (wait > 2) lateTimer = E.setTimeout(go, wait - 1);
    else go();
  }
  const ch2 = new E.MessageChannel();

  // rAF mode, even limiter: every n-th vsync, n = refresh / cap rounded (cap snapped to refresh/n).
  function divisor() {
    const s = settings.get();
    if (s.fps_limit !== "custom" || !(s.fps_max > 0)) return 1;
    const hz = 1000 / st.refreshMs;
    return Math.max(1, Math.round(hz / s.fps_max));
  }

  // rAF mode, latency limiter (opt-in, the original one): any cap, incl. auto =
  // refresh − 3, by skipping vsyncs on accumulated time. Lowest latency under
  // VRR in native games; here it beats against the refresh and may micro-stutter.
  let acc = 0, lastSeen = 0;
  function latencyCap() {
    const s = settings.get();
    if (s.fps_limit === "custom" && s.fps_max > 0) return 1000 / s.fps_max;
    if (s.fps_limit === "auto") return 1000 / Math.max(20, 1000 / st.refreshMs - 3);
    return 0;
  }
  // Whether this vsync gets a tick under the latency limiter.
  function latencyGate(now) {
    st.capMs = latencyCap();
    const dt = lastSeen ? now - lastSeen : 0;
    lastSeen = now;
    if (st.capMs > 0) {
      acc += dt;
      if (acc + 0.25 < st.capMs) return false;
      acc -= st.capMs;
      if (acc > st.capMs) acc = 0;
    } else acc = 0;
    return true;
  }
  function latencyTick(now) { if (latencyGate(now)) runTick(now); }

  function raf(now) {
    requestAnimationFrame_(raf);
    if (lastRaf) {
      const d = now - lastRaf;
      if (d > 2 && d < 100) {
        rafDeltas.push(d);
        if (rafDeltas.length > 120) rafDeltas.shift();
        if (rafDeltas.length % 15 === 0 && !st.pinnedRefresh) {
          if (fresh) {
            const v = refreshFrom(rafDeltas, Infinity);
            if (Number.isFinite(v)) { st.refreshMs = v; fresh = false; }
          } else st.refreshMs = refreshFrom(rafDeltas, st.refreshMs);
        }
        // Fallback: no delta a single refresh while ticks are cheap -> maybe a slower display.
        const single = Math.abs(d - st.refreshMs) <= 0.1 * st.refreshMs;
        if (single || lastWorkMs > 0.5 * st.refreshMs) noSingleMs = 0;
        else if ((noSingleMs += d) >= FALLBACK_RUN_MS && !fresh && !st.pinnedRefresh) {
          noSingleMs = 0;
          const v = refreshFrom(rafDeltas, Infinity);
          if (Number.isFinite(v) && v > 1.5 * st.refreshMs) { st.refreshMs = v; st.remeasures = (st.remeasures || 0) + 1; }
        }
      }
    }
    if (rafCount % SCREEN_POLL_RAFS === 0 && screenKey() !== lastScreen) onScreen();
    // The previous vsync interval showed a new frame if anything ticked in it.
    if (tickedSinceRaf) {
      if (lastPresent) {
        st.presentTimes[st.pi] = now - lastPresent;
        st.pi = (st.pi + 1) % RING;
        st.presents++;
      }
      lastPresent = now;
    }
    tickedSinceRaf = false;
    lastRaf = now;
    rafCount++; st.rafs = rafCount;
    if (unlocked()) { wake(); return; }
    const late = !!settings.get().r_late_input;
    if (settings.get().fps_limiter === "latency") { st.divisor = 1; late ? latencyGate(now) && lateTick() : latencyTick(now); return; }
    st.divisor = divisor();
    st.capMs = st.divisor > 1 ? st.divisor * st.refreshMs : 0;
    // every n-th vsync by time, not every n-th rAF: a slow frame already skips vsyncs
    if (st.divisor === 1 || !lastEven || now - lastEven > (st.divisor - 0.5) * st.refreshMs) {
      lastEven = now;
      late ? lateTick() : runTick(now);
    }
  }
  requestAnimationFrame_(raf);

  // ---- unlocked: even pacing with timer + yielding spin ----
  const ch = new E.MessageChannel();
  let next = 0, timer = 0, spinning = false, active = false;
  const interval = () => {
    const f = settings.get().fps_max_unlocked;
    return f > 0 ? 1000 / f : 0;
  };
  // Inside the last moments before the next vsync: leave the main thread to the compositor.
  // Returns ms until the window ends, or 0 outside it.
  const guardLeft = (now) => {
    if (!lastRaf) return 0;
    const v = lastRaf + st.refreshMs;
    return now > v - VSYNC_GUARD_MS && now < v + 1 ? v + 1 - now : 0;
  };

  function step() {
    timer = 0; spinning = false;
    if (!unlocked() || document_.hidden) { active = false; return; }
    const now = now_(), iv = interval();
    st.capMs = iv;
    const g = guardLeft(now);
    if (g > 0) { timer = E.setTimeout(step, g); return; } // the next rAF may wake us sooner
    if (iv > 0) {
      const wait = next - now;
      if (wait > 2) { timer = E.setTimeout(step, wait - VSYNC_GUARD_MS); return; }
      if (wait > 0) { spin(); return; }
      next = Math.max(next + iv, now); // even spacing; after a stall restart, don't burst
    }
    runTick(now);
    spin();
  }
  function spin() { spinning = true; ch.port2.postMessage(0); }
  ch.port1.onmessage = step;
  // Start or resume the unlocked loop (rAF calls this every vsync).
  function wake() {
    if (!unlocked() || document_.hidden) return;
    if (!active) { active = true; if (!next) next = now_(); }
    if (timer && guardLeft(now_()) === 0) { E.clearTimeout(timer); timer = 0; }
    if (!timer && !spinning) spin();
  }
  settings.subscribe(() => { next = 0; acc = 0; lastEven = 0; wake(); });
  document_?.addEventListener("visibilitychange", wake);

  // Summary over the last ~second: ticks and presented frames.
  const summary = (ring, idx, count) => {
    const n = Math.min(count, RING);
    let sum = 0, max = 0, cnt = 0, sq = 0;
    for (let i = 1; i <= n && sum < 1000; i++) {
      const v = ring[(idx - i + RING) % RING];
      sum += v; sq += v * v; max = Math.max(max, v); cnt++;
    }
    const avg = cnt ? sum / cnt : 0;
    return { fps: cnt ? (cnt * 1000) / sum : 0, avg, max, sd: cnt ? Math.sqrt(Math.max(0, sq / cnt - avg * avg)) : 0, n: cnt };
  };
  st.stats = () => {
    const t = summary(st.frameTimes, st.fi, st.frames), p = summary(st.presentTimes, st.pi, st.presents);
    const now = now_();
    let rendered = 0;
    for (let i = 0; i < STAMPS; i++) if (now - st.renderStamps[i] <= 1000) rendered++;
    return { ...t, presented: p, renderedFps: rendered, workMs: st.workMs, hz: 1000 / st.refreshMs, capMs: st.capMs, divisor: st.divisor, mode: unlocked() ? "unlocked" : "vsync" };
  };
  return st;
}

// The column the perf overlays stack in (top left): fps (here), the profiler (ui/profview.js).
export function overlayColumn() {
  let col = document.querySelector(".perf-col");
  if (!col) { col = document.createElement("div"); col.className = "perf-col"; document.body.appendChild(col); }
  return col;
}

// The display's refresh interval from recent rAF deltas (ms), given the current
// estimate prevMs. A frame that costs longer than a refresh makes the next rAF
// come a whole number of refreshes later, so the deltas are multiples of the
// refresh: the shortest common delta (10th percentile) or a half / third of it is
// the refresh if ~all deltas are multiples of it. The current estimate is kept
// while it still explains the deltas, so a slow renderer never reads as a slower
// display; a real change (another monitor) is adopted unless the new rate is an
// exact divisor of the old one (120 -> 60 Hz then still fits 120 Hz with every
// frame taking two refreshes: createLoop re-measures for that, prevMs = Infinity
// ignores the current estimate). VRR / noise that nothing explains keeps prevMs.
export function refreshFrom(deltas, prevMs) {
  if (deltas.length < 8) return prevMs;
  const fit = (v) => {
    let n = 0, sum = 0;
    for (const d of deltas) {
      const k = Math.round(d / v);
      if (k >= 1 && Math.abs(d - k * v) <= 0.1 * v) { n++; sum += d / k; }
    }
    return n >= 0.85 * deltas.length ? sum / n : 0; // the refined interval, 0: no fit
  };
  const sorted = [...deltas].sort((x, y) => x - y);
  const base = sorted[Math.floor(sorted.length * 0.1)];
  if (prevMs <= base * 1.1) { const v = fit(prevMs); if (v) return v; }
  for (const m of [1, 2, 3]) {
    if (base / m < 2) break;
    const v = fit(base / m);
    if (v) return v;
  }
  return prevMs;
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

// The overlay's pacing line: the display, the cap that really applies (or "no
// cap") and what is rendered, e.g. "vsync 120 Hz · no cap · rendering 47 fps".
// s: loop.stats(), set: the settings (fps_limiter, fps_limit).
export function statusText(s, set) {
  const hz = Math.round(s.hz), rendering = `rendering ${Math.round(s.renderedFps)} fps`;
  if (s.mode === "unlocked") return `unlocked (display ${hz} Hz) · ${s.capMs ? `cap ${Math.round(1000 / s.capMs)}` : "no cap"} · ${rendering}`;
  let cap = "no cap";
  if (set.fps_limiter === "latency") {
    if (s.capMs) cap = `cap ${Math.round(1000 / s.capMs)} (latency limiter${set.fps_limit === "auto" ? ", refresh − 3" : ""})`;
  } else if (s.divisor > 1) cap = `cap ${Math.round(s.hz / s.divisor)} (every ${ordinal(s.divisor)} refresh)`;
  return `vsync ${hz} Hz · ${cap} · ${rendering}`;
}

// Fps / frame-time overlay; plain DOM so it costs nothing in Preact. The graph
// shows presented frame intervals (what reaches the screen) as bars and tick
// intervals as a line. extra() returns more text (e.g. the renderer's pass cost).
export function createOverlay(loop, settings, getPing, extra = () => "") {
  const el = document.createElement("div");
  el.className = "perf";
  const text = document.createElement("div");
  const cv = document.createElement("canvas");
  cv.width = 240; cv.height = 60;
  el.append(text, cv);
  overlayColumn().appendChild(el);
  const g = cv.getContext("2d");
  // Hidden until cl_showfps says otherwise, from the start and on every change: shown
  // only by the first tick, it was an empty dark box over the title menu until then.
  const show = () => { const on = !!settings.get().cl_showfps; el.style.display = on ? "" : "none"; return on; };
  show();
  settings.subscribe?.(show);

  setInterval(() => {
    if (!show()) return;
    const s = loop.stats(), ping = getPing();
    const more = extra();
    text.textContent =
      `${s.presented.fps.toFixed(0)} fps shown · ${s.fps.toFixed(0)} ticks/s · ${s.avg.toFixed(2)} ms (max ${s.max.toFixed(1)})\n` +
      `${statusText(s, settings.get())} · ping ${ping ?? "–"}` + (more ? `\n${more}` : "");
    // 0..2× refresh; dashed line = refresh
    const top = Math.max(2 * (1000 / s.hz), s.capMs * 1.5, 20);
    const y = (ms) => cv.height - Math.min(cv.height, (ms / top) * cv.height);
    g.clearRect(0, 0, cv.width, cv.height);
    g.fillStyle = "#8bff4f";
    for (let x = 0; x < RING; x++) {
      const v = loop.presentTimes[(loop.pi - RING + x + RING) % RING];
      g.fillRect(x, y(v), 1, cv.height - y(v));
    }
    g.strokeStyle = "#ffd84f"; g.setLineDash([]); g.beginPath();
    for (let x = 0; x < RING; x++) {
      const v = loop.frameTimes[(loop.fi - RING + x + RING) % RING];
      x ? g.lineTo(x, y(v)) : g.moveTo(x, y(v));
    }
    g.stroke();
    g.strokeStyle = "#7cc4ff"; g.setLineDash([4, 3]); g.beginPath();
    g.moveTo(0, y(1000 / s.hz)); g.lineTo(cv.width, y(1000 / s.hz)); g.stroke();
  }, 250);
}
