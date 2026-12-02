// WebAudio synthesis primitives. Sound recipes in assets/sounds build on these;
// nothing here knows about the game.
let ctx = null, out = null, noiseBuf = null, volume = 0.5, rendering = false;

// The master bus after the volume: the compressor, then (limit) a soft-clip
// limiter: linear to 0.7, a smooth knee up to 0.97 and never past it, so stacked
// layers bend instead of clipping. The live context has it only with snd_prerender
// 1 (setLimiter; tk_4483937f: by default the chain is the old one, volume ->
// compressor -> out); an offline render (masterPeak) asks for it.
export function masterChain(c, vol, limit = true) {
  const g = c.createGain(), comp = c.createDynamicsCompressor(), lim = c.createWaveShaper ? c.createWaveShaper() : null;
  g.gain.value = vol;
  g.connect(comp);
  g.comp = comp; g.lim = lim; g.dest = c.destination;
  if (lim) { lim.curve = softClipCurve(); lim.oversample = "2x"; }
  if (lim && limit) comp.connect(lim).connect(c.destination); else comp.connect(c.destination);
  return g;
}
let limiting = false;
// The live master's limiter on or off (snd_prerender: the buffers' path has it).
export function setLimiter(on) {
  limiting = !!on;
  if (!out?.comp || !out.lim) return;
  out.comp.disconnect(); out.lim.disconnect();
  if (limiting) out.comp.connect(out.lim).connect(out.dest); else out.comp.connect(out.dest);
}
export const LIMIT = 0.97;
export function softClipCurve(n = 2049) {
  const c = new Float32Array(n), knee = 0.7;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x);
    const y = a <= knee ? a : knee + (LIMIT - knee) * Math.tanh((a - knee) / (LIMIT - knee));
    c[i] = Math.sign(x) * y;
  }
  return c;
}

// Must run from a user gesture (browsers start audio suspended). The default
// ("interactive") latency on every device: a touch device's "playback" latency
// (ed59f0f) rendered big blocks ahead of the currentTime the game reads, so a
// recipe's envelope scheduled at that time was already over when its block
// played: a phone's first shots silent, the rest garbled (tk_4483937f).
export function initAudio() {
  if (ctx) { ctx.resume(); return; }
  ctx = new AudioContext();
  out = masterChain(ctx, volume, limiting);
  noiseBuf = makeNoise(ctx);
}
function makeNoise(c) {
  const b = c.createBuffer(1, c.sampleRate * 0.5, c.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

// Runs a recipe (fn, synchronous: it builds its graph at now() = 0) into an
// OfflineAudioContext of `seconds` instead of the live one; resolves to the
// rendered AudioBuffer. master: through the master chain at this volume (to
// measure what reaches the speakers) instead of straight out.
export function renderOffline(fn, seconds, { master: vol = null, limit = true, channels = 1 } = {}) {
  const sr = ctx?.sampleRate || 48000;
  const off = new OfflineAudioContext(channels, Math.max(1, Math.ceil(seconds * sr)), sr);
  const keep = [ctx, out, noiseBuf, rendering];
  ctx = off; out = vol === null ? off.destination : masterChain(off, vol, limit); rendering = true;
  noiseBuf = keep[2] && keep[2].sampleRate === sr ? keep[2] : makeNoise(off);
  try { fn(); } finally { [ctx, out, noiseBuf, rendering] = keep; }
  return off.startRendering();
}

export function setVolume(v) {
  volume = v;
  if (out) out.gain.value = v;
}

export const live = () => rendering || (ctx && ctx.state === "running");
// "none" until the first gesture creates the context, then its state.
export const audioState = () => (ctx ? ctx.state : "none");
// The context and master bus, for gen/synth/fx.js and buffer playback.
export const audioCtx = () => ctx;
export const master = () => out;
export const now = () => ctx.currentTime;
export const rnd = (a, b) => a + Math.random() * (b - a);

// Output bus: the master, or a positional branch (game/spatial.js): gain ->
// low-pass (only when cut is below 18 kHz: a wall in between) -> HRTF panner
// (hrtf and dir: direction only, the distance is in gain) or stereo panner (pan).
export function dest(sp) {
  if (!sp) return out;
  const g = ctx.createGain();
  g.gain.value = sp.gain;
  let tail = g;
  if (sp.cut && sp.cut < 18000) {
    const f = ctx.createBiquadFilter();
    f.type = "lowpass"; f.frequency.value = sp.cut; f.Q.value = 0.5;
    tail = tail.connect(f);
  }
  if (sp.hrtf && sp.dir && ctx.createPanner) {
    const p = ctx.createPanner();
    p.panningModel = "HRTF";
    p.distanceModel = "linear"; p.rolloffFactor = 0; // no distance attenuation of its own
    p.coneOuterGain = 1;
    if (p.positionX) { p.positionX.value = sp.dir[0]; p.positionY.value = sp.dir[1]; p.positionZ.value = sp.dir[2]; }
    else p.setPosition(sp.dir[0], sp.dir[1], sp.dir[2]);
    tail.connect(p).connect(out);
  } else {
    const p = ctx.createStereoPanner();
    p.pan.value = sp.pan;
    tail.connect(p).connect(out);
  }
  return g;
}

// Exponential attack/decay envelope around node; returns the envelope gain to connect onward.
export function env(node, t, peak, attack, decay) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
  node.connect(g);
  return g;
}

// Oscillator sweeping f0 -> f1 (exponential) over dur.
export function osc(type, f0, f1, t, dur) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + dur);
  o.start(t); o.stop(t + dur + 0.05);
  return o;
}

// Filtered white noise burst; returns the filter node. The noise is one shared 0.5 s
// buffer: a burst longer than that needs loop (a continuous bed).
export function noise(t, dur, type, freq, q = 1, loop = false) {
  const s = ctx.createBufferSource();
  s.buffer = noiseBuf;
  s.loop = loop;
  const f = filter(s, type, freq, q);
  s.start(t, Math.random() * 0.2); s.stop(t + dur + 0.05);
  f.src = s; // the source, for a loop's handle to stop (stopLoop)
  return f;
}

// Stops a looped sound (a handle's stop): fades gain (an AudioParam) out over
// fade seconds and stops every source after it. The fade first drops what is
// still scheduled on the gain: a stop within a loop's fade-in otherwise left
// the fade-in's ramp after it, so the gain went back up to full and stayed
// there. And every source stops, the looped noise too (the "sssh" that went
// on after a race reset, an hour long).
export function stopLoop(gain, srcs, fade) {
  const k = ctx.currentTime;
  gain.cancelScheduledValues(k);
  gain.setValueAtTime(Math.max(0.0001, gain.value), k);
  gain.setTargetAtTime(0.0001, k, fade / 4);
  for (const s of srcs) s.stop(k + fade + 0.1);
}

export function filter(node, type, freq, q = 1) {
  const f = ctx.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  node.connect(f);
  return f;
}

// Frequency wobble on an oscillator (rate Hz, depth Hz).
export function vibrato(o, rate, depth, t, dur) {
  const lfo = ctx.createOscillator(), g = ctx.createGain();
  lfo.frequency.value = rate; g.gain.value = depth;
  lfo.connect(g).connect(o.frequency);
  lfo.start(t); lfo.stop(t + dur);
}
