// tk_76079f44 (the operator's call): a one-shot synthesises as it plays (the old
// path) until it is cached; its first use renders it once, one render at a time,
// and later plays use that; no warm-up; the old master chain; snd_cache 0 never
// caches. Before that, tk_4483937f: on a phone the default gun's first shots were silent, then came out
// garbled, after ed59f0f (one-shots from buffers rendered when audio starts, a voice
// cap, "playback" latency on touch). The audio thread renders a big block ahead, so
// the currentTime the main thread reads is up to a block old: a recipe scheduled at
// it had its envelope over before it played; and the warm-up rendered ~50 other
// sounds before the guns, so a mag went through that path. Here: a fake phone
// (coarse pointer) whose offline renders take a while.
import test from "node:test";
import assert from "node:assert/strict";

const NOW = 10;
let inFlight = 0, maxInFlight = 0;
let made = null;
const events = []; // [what, time]
class Param {
  constructor() { this.value = 0; }
  setValueAtTime(v, t) { events.push(["param", t]); }
  exponentialRampToValueAtTime(v, t) {}
  linearRampToValueAtTime(v, t) {}
  setTargetAtTime(v, t) { events.push(["param", t]); }
  cancelScheduledValues() {}
}
class Node {
  constructor(kind) { this.kind = kind; this.gain = new Param(); this.frequency = new Param(); this.Q = new Param(); this.pan = new Param(); this.playbackRate = new Param(); this.playbackRate.value = 1; }
  connect(n) { (this.outs ||= []).push(n); return n; }
  disconnect() { this.outs = []; }
  start(t = 0) { events.push([`${this.kind} start`, t]); }
  stop() {}
}
const buffer = (d, sr) => ({ getChannelData: () => d, length: d.length, sampleRate: sr, numberOfChannels: 1, duration: d.length / sr, copyToChannel(s) { d.set(s); } });
class FakeContext {
  constructor(opts) { this.state = "running"; this.currentTime = NOW; this.sampleRate = 8000; this.destination = new Node("destination"); this.opts = opts; made ??= this; }
  resume() {}
  createDynamicsCompressor() { return new Node("compressor"); }
  createWaveShaper() { return new Node("shaper"); }
  createGain() { return new Node("gain"); }
  createStereoPanner() { return new Node("panner"); }
  createOscillator() { return new Node("osc"); }
  createBufferSource() { return new Node("source"); }
  createBiquadFilter() { return new Node("filter"); }
  createConvolver() { return new Node("convolver"); }
  createBuffer(ch, len, sr = this.sampleRate) { return buffer(new Float32Array(len), sr); }
}
class FakeOffline extends FakeContext {
  constructor(ch, len, sr) { super(); this.currentTime = 0; this.sampleRate = sr; this.len = len; }
  startRendering() {
    const d = new Float32Array(this.len);
    for (let i = 0; i < Math.min(this.len, this.sampleRate * 0.2); i++) d[i] = 0.5 * Math.sin(i);
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    return new Promise((r) => setTimeout(() => { inFlight--; r(buffer(d, this.sampleRate)); }, 2)); // takes a while, as a real one
  }
}
globalThis.AudioContext = FakeContext;
globalThis.OfflineAudioContext = FakeOffline;
globalThis.matchMedia = (q) => ({ matches: q === "(pointer: coarse)" }); // a phone

const sfx = await import("./index.js");
const { FIRE_SOUND } = await import("../weapons/index.js");
const o = await import("../../gen/synth/oneshot.js");
const core = await import("../../gen/synth/core.js");
sfx.initAudio();
const tick = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 5000 && o.pendingRenders(); i++) await tick(); };
// What one play started: oscillators (synthesised) and buffer sources (cached).
function playOnce(play) {
  events.length = 0;
  play();
  return { osc: events.filter(([w]) => w === "osc start").map(([, t]) => t), src: events.filter(([w]) => w === "source start").map(([, t]) => t) };
}
const onTime = (ts, what) => { assert.ok(ts.length > 0, `${what}: nothing started`); for (const t of ts) assert.ok(t >= NOW && t < NOW + 0.05, `${what} starts at ${t}, now ${NOW}`); };

test("audio starting renders nothing: no warm-up, nothing rendered that hasn't been played", async () => {
  for (let i = 0; i < 50; i++) await tick();
  assert.equal(o.stats.rendered + o.pendingRenders(), 0);
});

test("a touch device's context asks for the default (interactive) latency, not playback", () => {
  assert.ok(made, "a context");
  assert.equal(made.opts?.latencyHint, undefined);
});

// The kinds of node from the master bus to the speakers.
const chain = () => { const out = [], seen = new Set(); let n = core.master(); while (n && !seen.has(n)) { seen.add(n); out.push(n.kind); n = n.outs?.[0]; } return out.join(" -> "); };
test("the master bus is the old one: volume -> compressor -> out (no limiter)", () => {
  assert.equal(chain(), "gain -> compressor -> destination");
});

test("a sound's first play is synthesised and on time; it renders once; the next play is the cached buffer", async () => {
  const first = playOnce(() => FIRE_SOUND.prompt());
  onTime(first.osc, "first play (synthesised)");
  assert.equal(o.pendingRenders(), 1, "one render asked for");
  const again = playOnce(() => FIRE_SOUND.prompt()); // before the render is done: live again, no second render
  onTime(again.osc, "a play while it renders");
  assert.equal(o.pendingRenders(), 1);
  await settle();
  assert.equal(o.stats.renderedBy.promptShot, 1);
  const cached = playOnce(() => FIRE_SOUND.prompt());
  assert.deepEqual(cached.osc, [], "not synthesised");
  onTime(cached.src, "the cached play");
  assert.ok(o.stats.bytes.promptShot > 0);
  assert.equal(o.cacheBytes(), Object.values(o.stats.bytes).reduce((a, b) => a + b, 0), "the cache's bytes, reported");
  assert.deepEqual(Object.keys(o.stats.renderedBy), ["promptShot"], "only what was played");
});

test("several first uses at once: each plays live at once, and they render strictly one at a time", async () => {
  const firsts = [() => sfx.heBlast({ pan: 0, gain: 1 }), () => sfx.carPadOn(undefined), () => sfx.segfault(undefined), () => sfx.hitHead(), () => sfx.reload(1.6), () => FIRE_SOUND.stub(), () => sfx.carPickup(undefined, "freeze"), () => sfx.honk()];
  for (const f of firsts) { const p = playOnce(f); assert.ok(p.osc.length + p.src.length > 0, "heard"); }
  assert.equal(o.pendingRenders(), firsts.length);
  await settle();
  assert.equal(maxInFlight, 1, "never two renders in flight");
  assert.equal(o.stats.maxInFlight, 1);
  for (const n of ["heBlast", "carPadOn", "segfault", "hitHead", "reload", "stubShot", "carPickup", "honk"]) assert.equal(o.stats.renderedBy[n], 1, n);
});

test("a recipe with variety keeps synthesising until each of its variants is cached, one render per play", async () => {
  for (let i = 0; i < 4; i++) {
    const p = playOnce(() => sfx.footstep({ pan: 0, gain: 0.5 }));
    onTime(p.osc.length ? p.osc : p.src, `footstep ${i + 1}`);
    assert.ok(p.osc.length + events.filter(([w]) => w === "source start").length > 0);
    assert.equal(o.stats.renderedBy.footstep ?? 0, i, `${i} variants cached before play ${i + 1}`);
    await settle();
  }
  assert.equal(o.stats.renderedBy.footstep, 4);
  const p = playOnce(() => sfx.footstep({ pan: 0, gain: 0.5 }));
  assert.deepEqual(p.osc, [], "all 4 cached: from the cache");
  assert.equal(o.stats.renderedBy.footstep, 4, "no more renders");
});

test("a mag of rapid fire: every shot heard from the first (30 shots, no drops: no voice cap)", () => {
  const heard = o.stats.plays.linterShot || 0;
  for (let i = 0; i < 30; i++) { const p = playOnce(() => FIRE_SOUND.linter()); assert.ok(p.osc.length + p.src.length > 0, `shot ${i + 1} silent`); }
  assert.equal(o.stats.plays.linterShot - heard, 30);
});

test("snd_cache 0: every play synthesised, nothing rendered", async () => {
  await settle(); // the renders the tests before asked for
  sfx.setCaching(false);
  try {
    const r = o.stats.rendered;
    for (let i = 0; i < 3; i++) onTime(playOnce(() => sfx.carBoom({ pan: 0, gain: 1 })).osc, "carBoom");
    onTime(playOnce(() => FIRE_SOUND.prompt()).osc, "a cached sound synthesised again");
    await settle();
    assert.equal(o.stats.rendered, r);
    assert.equal(o.stats.renderedBy.carBoom, undefined);
  } finally { sfx.setCaching(true); }
});
