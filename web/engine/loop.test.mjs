// The frame loop on a fake clock and a fake display: rAF fires at vsync
// boundaries, and a frame that costs longer than a refresh pushes the next rAF
// to a later vsync (what Chrome does when the renderer can't keep up).
import { test } from "node:test";
import assert from "node:assert/strict";

let clock = 0;
let rafQueue = [];
const env = {
  now: () => clock,
  raf: (cb) => { rafQueue.push(cb); },
  document: { hidden: false, addEventListener() {} },
  // unlocked mode and the late latch post to themselves: not driven here
  MessageChannel: class { constructor() { this.port1 = { postMessage() {} }; this.port2 = { postMessage() {} }; } },
};

import { createLoop, refreshFrom, statusText } from "./loop.js";

function store(v) {
  let s = { fps_limiter: "even", fps_limit: "off", fps_max: 72, fps_max_unlocked: 1000, cl_loop: "raf", r_late_input: 0, cl_showfps: 1, ...v };
  const subs = [];
  return { get: () => s, set(p) { s = { ...s, ...p }; subs.forEach((f) => f()); }, subscribe: (f) => subs.push(f) };
}

// Runs the loop on a display of `hz` for `ms`; cost(i) is the i-th drawn frame's
// cost in ms (CPU + GPU: the next rAF waits for it). Returns the loop and counts.
let busyUntil = 0, costFn = () => 2;
function run({ hz = 120, ms = 3000, cost = () => 2, settings = store(), loop = null } = {}) {
  const V = 1000 / hz;
  costFn = cost;
  if (!loop) {
    clock = 0; rafQueue = []; busyUntil = 0;
    const ticks = { n: 0 };
    loop = createLoop(() => { busyUntil = clock + costFn(ticks.n++); return true; }, settings, env);
    loop._ticks = ticks;
  }
  const end = clock + ms;
  let rafs = 0;
  while (clock < end) {
    // the next vsync at or after the end of the last frame's work
    const k = Math.max(Math.floor(clock / V + 1e-9) + 1, Math.ceil(busyUntil / V - 1e-9));
    clock = k * V;
    const q = rafQueue; rafQueue = [];
    for (const cb of q) cb(clock);
    rafs++;
  }
  return { loop, rafs };
}

test("refreshFrom: the display interval from rAF deltas, not the frame rate", () => {
  const v = 1000 / 120;
  assert.ok(Math.abs(refreshFrom(Array(60).fill(v), 1000 / 60) - v) < 0.01, "a faster display is adopted");
  // frames that cost 2-3 refreshes: deltas are multiples of the refresh
  const mixed = Array.from({ length: 60 }, (_, i) => (i % 3 ? 3 * v : 2 * v));
  assert.ok(Math.abs(refreshFrom(mixed, v) - v) < 0.01, "slow frames keep 120 Hz");
  assert.ok(Math.abs(refreshFrom(mixed, 1000 / 60) - v) < 0.01, "mixed multiples reveal 120 Hz");
  assert.ok(Math.abs(refreshFrom(Array(60).fill(2 * v), v) - v) < 0.01, "every 2nd refresh: still 120 Hz");
  // a real move to a slower display (not a multiple of the old interval)
  assert.ok(Math.abs(refreshFrom(Array(60).fill(1000 / 60), 1000 / 144) - 1000 / 60) < 0.01, "144 -> 60 Hz is adopted");
  // VRR / noise: nothing fits, keep what we had
  assert.equal(refreshFrom(Array.from({ length: 60 }, (_, i) => 19 + (i % 7) * 1.3), v), v);
});

test("limiter off, vsync: a renderer that can't keep up is not capped and the display stays 120 Hz", () => {
  for (const fps_limiter of ["even", "latency"]) {
    // cheap frames first (the refresh is learnt), then 14-22 ms frames
    const settings = store({ fps_limiter });
    const a = run({ settings, ms: 2000 });
    assert.equal(Math.round(a.loop.stats().hz), 120);
    const t0 = a.loop._ticks.n;
    const b = run({ loop: a.loop, ms: 3000, cost: (i) => 14 + (i % 3) * 4 });
    const s = b.loop.stats();
    assert.equal(b.loop._ticks.n - t0, b.rafs, `${fps_limiter}: a tick on every rAF (no limiting)`);
    assert.equal(Math.round(s.hz), 120, `${fps_limiter}: display Hz must not follow the frame rate`);
    assert.equal(s.capMs, 0);
    assert.equal(s.divisor, 1);
    const text = statusText(s, settings.get());
    assert.match(text, /^vsync 120 Hz · no cap · rendering \d+ fps$/, text);
    assert.ok(s.renderedFps < 60 && s.renderedFps > 40, `rendering ${s.renderedFps}`);
  }
});

test("heavy from the first frame on a display whose deltas mix multiples: 120 Hz, no cap", () => {
  const { loop, rafs } = run({ ms: 4000, cost: (i) => 14 + (i % 3) * 4 });
  assert.equal(loop._ticks.n, rafs);
  assert.equal(Math.round(loop.stats().hz), 120);
});

test("latency limiter, auto (refresh − 3): the cap follows the display, not the frame rate", () => {
  const settings = store({ fps_limiter: "latency", fps_limit: "auto" });
  const a = run({ settings, ms: 2000 });
  const b = run({ loop: a.loop, ms: 3000, cost: (i) => 14 + (i % 3) * 4 });
  const s = b.loop.stats();
  assert.equal(Math.round(1000 / s.capMs), 117);
  assert.match(statusText(s, settings.get()), /^vsync 120 Hz · cap 117 \(latency limiter, refresh − 3\) · rendering \d+ fps$/);
});

test("even limiter, every 2nd refresh: counts vsyncs, not rAF callbacks", () => {
  const settings = store({ fps_limit: "custom", fps_max: 60 });
  const a = run({ settings, ms: 2000 });
  let s = a.loop.stats();
  assert.equal(s.divisor, 2);
  assert.ok(Math.abs(s.renderedFps - 60) <= 2, `cheap: ${s.renderedFps}`);
  assert.match(statusText(s, settings.get()), /^vsync 120 Hz · cap 60 \(every 2nd refresh\) · rendering \d+ fps$/);
  // 10 ms frames: rAF every 2nd vsync already; the cap must not halve it again
  const b = run({ loop: a.loop, ms: 3000, cost: () => 10 });
  s = b.loop.stats();
  assert.ok(Math.abs(s.renderedFps - 60) <= 2, `10 ms frames under a 60 cap: ${s.renderedFps}`);
});

test("statusText: unlocked", () => {
  const st = { mode: "unlocked", hz: 120, capMs: 1, divisor: 1, renderedFps: 900 };
  assert.equal(statusText(st, { cl_loop: "unlocked" }), "unlocked (display 120 Hz) · cap 1000 · rendering 900 fps");
  assert.equal(statusText({ ...st, capMs: 0 }, { cl_loop: "unlocked" }), "unlocked (display 120 Hz) · no cap · rendering 900 fps");
});

// A fake window: screen 'change' listeners, a polled screen size/position, dppx media queries.
function fakeWindow() {
  const listeners = [], queries = [];
  const w = {
    devicePixelRatio: 1,
    screen: { width: 2560, height: 1440, availLeft: 0, availTop: 0, addEventListener: (ev, f) => ev === "change" && listeners.push(f) },
    matchMedia: (q) => { const m = { q, fs: [], addEventListener: (ev, f) => m.fs.push(f) }; queries.push(m); return m; },
    fireScreenChange: () => listeners.forEach((f) => f()),
    setDpr(r) { w.devicePixelRatio = r; queries.splice(0).forEach((m) => m.fs.forEach((f) => f())); },
  };
  return w;
}
// The loop on a 120 Hz display, then the window moved to 60 Hz (run() takes the new hz).
// cpu.ms: how long each tick itself takes on the clock (the loop's own work measure).
function on120(win, cpu = { ms: 0 }) {
  const settings = store({ fps_limit: "custom", fps_max: 60 });
  clock = 0; rafQueue = []; busyUntil = 0;
  const ticks = { n: 0 };
  const loop = createLoop(() => { busyUntil = clock + costFn(ticks.n++); clock += cpu.ms; return true; }, settings, { ...env, window: win });
  loop._ticks = ticks;
  run({ loop, ms: 2000 });
  assert.equal(Math.round(loop.stats().hz), 120);
  assert.equal(loop.stats().divisor, 2);
  return { loop, settings };
}

test("120 -> 60 Hz display with a screen change event: re-measured at once, cap 60 = every refresh", () => {
  const win = fakeWindow();
  const { loop, settings } = on120(win);
  win.fireScreenChange();
  run({ loop, hz: 60, ms: 500 });
  const s = loop.stats();
  assert.equal(Math.round(s.hz), 60);
  assert.equal(s.divisor, 1);
  assert.match(statusText(s, settings.get()), /^vsync 60 Hz · no cap · rendering \d+ fps$/);
});

test("120 -> 60 Hz noticed by the polled screen geometry and by a devicePixelRatio change", () => {
  let win = fakeWindow();
  let { loop } = on120(win);
  win.screen.availLeft = 2560; win.screen.width = 1920; // moved onto the monitor to the right
  run({ loop, hz: 60, ms: 1000 });
  assert.equal(Math.round(loop.stats().hz), 60, "geometry poll");
  win = fakeWindow();
  ({ loop } = on120(win));
  win.setDpr(2);
  run({ loop, hz: 60, ms: 1000 });
  assert.equal(Math.round(loop.stats().hz), 60, "dppx media query");
  win.setDpr(1); // re-armed for the new ratio
  run({ loop, hz: 120, ms: 1000 });
  assert.equal(Math.round(loop.stats().hz), 120);
});

test("120 -> 60 Hz without any event: the fallback re-measures after a run with no single-refresh delta", () => {
  const { loop } = on120(fakeWindow());
  run({ loop, hz: 60, ms: 1000 });
  assert.equal(Math.round(loop.stats().hz), 120, "not yet: the fallback waits ~2 s");
  run({ loop, hz: 60, ms: 2500 });
  const s = loop.stats();
  assert.equal(Math.round(s.hz), 60);
  assert.equal(s.divisor, 1);
  // and back: a faster display is adopted by the sticky estimate itself
  run({ loop, hz: 120, ms: 1000 });
  assert.equal(Math.round(loop.stats().hz), 120);
});

test("slow frames on 120 Hz do not re-measure: mixed multiples, or expensive ticks every 2nd refresh", () => {
  // GPU-ish slow frames (cheap ticks), 2 and 3 refreshes: the deltas still measure 120 Hz
  let { loop } = on120(fakeWindow());
  run({ loop, ms: 6000, cost: (i) => 14 + (i % 3) * 4 });
  assert.equal(Math.round(loop.stats().hz), 120);
  assert.equal(loop.remeasures ?? 0, 0);
  // CPU-bound 10 ms ticks: every delta two refreshes, but the ticks are expensive
  const cpu = { ms: 0 };
  ({ loop } = on120(fakeWindow(), cpu));
  cpu.ms = 10;
  run({ loop, ms: 6000, cost: () => 10 });
  assert.equal(Math.round(loop.stats().hz), 120);
  assert.equal(loop.remeasures ?? 0, 0);
});
