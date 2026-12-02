// Every sound in the catalog plays through a fake WebAudio graph: each recipe
// builds nodes, connects them to the output and schedules them inside its time
// window, with finite parameters (a NaN frequency or a negative start time
// throws in a browser). Node has no WebAudio, so the fake records the graph.
import test from "node:test";
import assert from "node:assert/strict";

const nodes = [];
const fin = (v, what) => assert.ok(Number.isFinite(v), `${what}: ${v}`);
class Param {
  constructor() { this.value = 0; this.events = []; } // events: what is scheduled ([kind, time, value]), cancel drops those at/after its time
  setValueAtTime(v, t) { fin(v, "value"); fin(t, "time"); this.events.push(["set", t, v]); }
  exponentialRampToValueAtTime(v, t) { fin(v, "ramp value"); assert.ok(v > 0, `exponential ramp to ${v}`); fin(t, "ramp time"); this.events.push(["ramp", t, v]); }
  linearRampToValueAtTime(v, t) { fin(v, "ramp value"); fin(t, "ramp time"); this.events.push(["ramp", t, v]); }
  setTargetAtTime(v, t, k) { fin(v, "target"); fin(t, "target time"); assert.ok(k > 0, `time constant ${k}`); this.events.push(["target", t, v]); }
  cancelScheduledValues(t) { fin(t, "cancel time"); this.events = this.events.filter((e) => e[1] < t); }
}
class Node {
  constructor(kind) { this.kind = kind; this.outs = []; this.gain = new Param(); this.frequency = new Param(); this.Q = new Param(); this.pan = new Param(); this.playbackRate = new Param(); this.playbackRate.value = 1; nodes.push(this); }
  connect(n) { assert.ok(n, `${this.kind} connects to nothing`); this.outs.push(n); return n; }
  start(t = 0) { fin(t, `${this.kind} start`); assert.ok(t >= 0, `${this.kind} starts at ${t}`); this.started = true; }
  stop(t) { fin(t, `${this.kind} stop`); this.stopAt = Math.min(this.stopAt ?? Infinity, t); }
}
class FakeContext {
  constructor() { this.state = "running"; this.currentTime = 1; this.sampleRate = 8000; this.destination = new Node("destination"); }
  resume() {}
  createDynamicsCompressor() { return new Node("compressor"); }
  createGain() { return new Node("gain"); }
  createStereoPanner() { return new Node("panner"); }
  createOscillator() { return new Node("osc"); }
  createBufferSource() { return new Node("source"); }
  createBiquadFilter() { return new Node("filter"); }
  createConvolver() { return new Node("convolver"); }
  createBuffer(ch, len, sr = this.sampleRate) { return fakeBuffer(new Float32Array(len), sr); }
}
globalThis.AudioContext = FakeContext;
// An offline render: the recipe's graph, then a buffer with a 0.2 s blip in it.
let renders = 0;
class FakeOffline extends FakeContext {
  constructor(ch, len, sr) { super(); this.currentTime = 0; this.sampleRate = sr; this.len = len; }
  startRendering() {
    renders++;
    const d = new Float32Array(this.len);
    for (let i = 0; i < Math.min(this.len, this.sampleRate * 0.2); i++) d[i] = 0.5 * Math.sin(i);
    return Promise.resolve(fakeBuffer(d, this.sampleRate));
  }
}
const fakeBuffer = (d, sr) => ({ getChannelData: () => d, length: d.length, sampleRate: sr, numberOfChannels: 1, duration: d.length / sr, copyToChannel(src) { d.set(src); } });
globalThis.OfflineAudioContext = FakeOffline;

const { CATALOG, initAudio } = await import("./index.js");
initAudio();
// Reaches the destination through the graph? (A modulator connected into an
// AudioParam, e.g. a vibrato LFO, counts: it is heard through that node.)
const reaches = (n, seen = new Set()) => n.kind === "destination" || n instanceof Param ||
  (!seen.has(n) && (seen.add(n), (n.outs || []).some((o) => reaches(o, seen))));

for (const [name, play] of Object.entries(CATALOG)) {
  test(`sound ${name} builds a graph that reaches the output`, () => {
    const before = nodes.length;
    play();
    const made = nodes.slice(before);
    const sources = made.filter((n) => n.kind === "osc" || n.kind === "source");
    assert.ok(sources.length > 0, `${name} makes no sound sources`);
    for (const s of sources) {
      assert.ok(s.started, `${name}: a ${s.kind} never starts`);
      assert.ok(reaches(s), `${name}: a ${s.kind} is not connected to the output`);
    }
  });
}

test("positional big diff sounds take {pan, gain}", async () => {
  const { ciBeep, mergeBoom, plantClick } = await import("./bigdiff.js");
  for (const f of [() => ciBeep({ pan: -0.5, gain: 0.3 }, 1), () => mergeBoom({ pan: 0.2, gain: 1 }), () => plantClick({ pan: 0, gain: 0.5 })]) {
    const before = nodes.length;
    f();
    assert.ok(nodes.slice(before).some((n) => n.kind === "panner"), "panned");
  }
});

test("store sounds: positional, and the escalator hum is a handle that follows and stops", async () => {
  const { gpuGrab, gpuRestock, gpuSecure, escalatorHum } = await import("./store.js");
  for (const f of [gpuGrab, gpuRestock, gpuSecure]) {
    const before = nodes.length;
    f({ pan: 0.3, gain: 0.5 });
    assert.ok(nodes.slice(before).some((n) => n.kind === "panner"), `${f.name} panned`);
  }
  const before = nodes.length;
  const h = escalatorHum({ pan: -1, gain: 0.2 });
  const made = nodes.slice(before);
  assert.ok(made.some((n) => n.kind === "panner"));
  for (const s of made.filter((n) => n.kind === "osc" || n.kind === "source")) assert.ok(s.started && reaches(s));
  const src = made.filter((n) => n.kind === "source");
  assert.ok(src.length === 1 && src[0].loop === true, "the belt noise loops (the shared buffer is 0.5 s)");
  // every frame calls update: only real changes reach the AudioParams
  const gainNode = made.find((n) => n.kind === "gain" && n.outs.some((o) => o.kind === "panner"));
  let events = 0;
  gainNode.gain.setTargetAtTime = () => { events++; };
  for (let i = 0; i < 100; i++) h.update({ pan: -1, gain: 0.2 + i * 1e-5 });
  assert.equal(events, 0, "no events for inaudible changes");
  h.update({ pan: 0.5, gain: 0.8 });
  assert.equal(events, 1);
  h.stop(0.3);
});

// A loop's handle (engine, outboard, escalator hum) stopped goes quiet: every
// source it started stops (the looped noise too: the "sssh" that went on after
// a race reset), and a stop during its fade-in leaves no ramp back up after
// the fade out (the last thing scheduled on its output gain is the fade to 0).
test("looped sounds stop all their sources and stay faded out", async () => {
  const { carEngine } = await import("./cars.js");
  const { outboard } = await import("./boat.js");
  const { escalatorHum } = await import("./store.js");
  for (const [name, make] of [["carEngine hovercraft", () => carEngine(undefined, "hovercraft")], ["carEngine buggy", () => carEngine()], ["outboard", () => outboard()], ["escalatorHum", () => escalatorHum()]]) {
    const before = nodes.length;
    const h = make();
    const made = nodes.slice(before);
    h.stop(); // at once: inside the 0.3-0.4 s fade-in
    for (const n of made.filter((n) => n.kind === "osc" || n.kind === "source")) assert.ok(n.stopAt < 10, `${name}: a ${n.kind} keeps playing after stop() (until ${n.stopAt})`);
    const out = made.find((n) => n.kind === "gain" && n.outs[0]?.kind === "panner");
    const last = out.gain.events.reduce((a, e) => (e[1] >= a[1] ? e : a)); // the latest in time (AudioParam events run in time order)
    assert.ok(last[0] === "target" && last[2] <= 0.0001, `${name}: after stop() the gain's last event is ${JSON.stringify(last)} (a fade-in ramp back up)`);
  }
});

// tk_e6e1b1f1: the game's one-shots play from buffers rendered when audio starts
// (gen/synth/oneshot.js); a play builds a buffer source and its bus, nothing else:
// no oscillator, no filter, no buffer made (the crackle on phones: a pickup on a
// boost pad built ~30 nodes mid-frame).
// The buffers are opt-in (snd_prerender 1; tk_4483937f): these turn them on.
const settle = async () => { (await import("./index.js")).setPrerender(true); const { pendingRenders } = await import("../../gen/synth/oneshot.js"); for (let i = 0; i < 2000 && pendingRenders(); i++) await new Promise((r) => setTimeout(r, 0)); };
test("one-shots play pre-rendered buffers: no synthesis inside a play", async () => {
  const s = await import("./index.js");
  await settle();
  assert.ok(renders > 50, `rendered at start: ${renders}`);
  const ctx = (await import("../../gen/synth/core.js")).audioCtx(), made = [];
  for (const k of ["createOscillator", "createBiquadFilter", "createBuffer", "createConvolver"]) { const f = ctx[k]; ctx[k] = (...a) => { made.push(k); return f.apply(ctx, a); }; }
  try {
    const before = nodes.length;
    s.carPickup({ pan: 0.2, gain: 0.8 }, "freeze"); s.carPadOn(undefined); s.carBoostOn({ pan: 0, gain: 1 });
    s.footstep({ pan: -0.3, gain: 0.4 }); s.land(11.2); s.killConfirm(true); s.bulletImpact("metal", { pan: 0, gain: 0.5 }, 1.07); s.casingBrass({ pan: 0, gain: 0.5 }, false, 0.93);
    assert.deepEqual(made, [], "synthesised at play time");
    const srcs = nodes.slice(before).filter((n) => n.kind === "source");
    assert.equal(srcs.length, 8);
    for (const n of srcs) assert.ok(n.buffer && n.started && reaches(n));
    assert.equal(srcs[6].playbackRate.value, 1.07, "an impact's pitch factor is its playback rate");
  } finally { for (const k of ["createOscillator", "createBiquadFilter", "createBuffer", "createConvolver"]) delete ctx[k]; }
});

test("voices are capped: past the cap the quietest playing is stolen, and a quieter new one is dropped", async () => {
  const s = await import("./index.js"), o = await import("../../gen/synth/oneshot.js");
  await settle();
  const before = nodes.length, st = { ...o.stats };
  for (let i = 0; i < o.MAX_VOICES + 4; i++) s.carBeam({ pan: 0, gain: 0.5 + i * 0.01 }); // each louder than the last
  assert.ok(o.voiceCount() <= o.MAX_VOICES);
  assert.ok(o.stats.stolen - st.stolen >= 4, "the quietest made room");
  const first = nodes.slice(before).find((n) => n.kind === "source");
  assert.ok(first.stopAt < Infinity, "the quietest (the first) was stopped");
  s.carBeam({ pan: 0, gain: 0.01 });
  assert.equal(o.stats.dropped - st.dropped, 1, "a new one quieter than every voice is dropped");
});
