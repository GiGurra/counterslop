// tk_4483937f: on a phone the default gun's first shots were silent, then came out
// garbled, after ed59f0f (one-shots from buffers rendered when audio starts, a voice
// cap, "playback" latency on touch). The audio thread renders a big block ahead, so
// the currentTime the main thread reads is up to a block old: a recipe scheduled at
// it had its envelope over before it played; and the warm-up rendered ~50 other
// sounds before the guns, so a mag went through that path. The fix (operator): the
// old path by default (synthesis at play time, default latency, no cap); the
// buffers are opt-in (snd_prerender 1). Here: a fake phone (coarse pointer).
import test from "node:test";
import assert from "node:assert/strict";

const NOW = 10;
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
    return Promise.resolve(buffer(d, this.sampleRate));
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

test("a touch device's context asks for the default (interactive) latency, not playback", () => {
  assert.ok(made, "a context");
  assert.equal(made.opts?.latencyHint, undefined);
});

// The kinds of node from the master bus to the speakers.
const chain = () => { const out = [], seen = new Set(); let n = made.destination && core.master(); while (n && !seen.has(n)) { seen.add(n); out.push(n.kind); n = n.outs?.[0]; } return out.join(" -> "); };

test("by default (snd_prerender 0) nothing renders when audio starts, and every shot of a mag is synthesised as it is fired, from the first", async () => {
  for (let i = 0; i < 50; i++) await tick(); // the warm-up would run here
  assert.equal(o.stats.rendered + o.pendingRenders(), 0, "no warm-up renders");
  for (const id of ["prompt", "stub"]) {
    for (let shot = 0; shot < 30; shot++) { // a mag, faster than any envelope ends
      events.length = 0;
      FIRE_SOUND[id]();
      const starts = events.filter(([w]) => w === "osc start");
      assert.ok(starts.length > 0, `${id} shot ${shot + 1}: no sound started`);
      for (const [, t] of starts) assert.ok(t >= NOW && t < NOW + 0.05, `${id} shot ${shot + 1} starts now: ${t}`);
    }
  }
  assert.equal(o.stats.dropped + o.stats.stolen + o.stats.buffered + o.stats.live, 0, "no voice cap, no buffers");
});

test("snd_prerender 1 renders the one-shots, and a shot plays from its buffer", async () => {
  sfx.setPrerender(true);
  try {
    for (let i = 0; i < 5000 && (o.pendingRenders() || !o.stats.rendered); i++) await tick();
    assert.ok(o.stats.rendered > 50, `rendered ${o.stats.rendered}`);
    events.length = 0;
    const b = o.stats.buffered;
    FIRE_SOUND.prompt();
    assert.equal(o.stats.buffered, b + 1);
    assert.deepEqual(events.filter(([w]) => w === "osc start"), [], "not synthesised");
  } finally { sfx.setPrerender(false); }
});

test("by default the master bus is the old one (volume -> compressor -> out: no limiter); snd_prerender 1 adds the limiter", () => {
  assert.equal(chain(), "gain -> compressor -> destination");
  sfx.setPrerender(true);
  assert.equal(chain(), "gain -> compressor -> shaper -> destination");
  sfx.setPrerender(false);
  assert.equal(chain(), "gain -> compressor -> destination");
});
