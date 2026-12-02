// One-shot sounds played from buffers rendered ahead of time (tk_e6e1b1f1: on a
// phone, synthesising a sound when it plays built 10-30 WebAudio nodes on the main
// thread mid-frame and loaded the audio thread with them: crackles and dropouts at
// a power-up pickup on a boost pad). A recipe (assets/sounds) runs once per variant
// into an OfflineAudioContext (core.js renderOffline) when audio starts; playing it
// is one buffer source into its bus. Arguments that shape the sound key the buffer
// (a car pickup's kind); a pitch factor is the buffer's playback rate; a continuous
// one is rounded (a landing's speed). A key not rendered yet plays synthesised this
// once and renders for the next time (stats.live counts those). Renders run one per
// idle callback, so the warm-up (~130 renders) never takes a frame's time in a burst.
//
//
// Opt-in (snd_prerender 1; tk_4483937f): by default every play synthesises its
// recipe as it plays, as before ed59f0f, with no voice cap and no warm-up. With
// the buffers on, a phone's first mag played through the half-done warm-up.
//
// Voices (prerender only): at most MAX_VOICES at once; a new one past that takes the place of the
// quietest playing (faded in 5 ms), or is dropped when it is the quietest itself.
import { audioCtx, live, dest, renderOffline } from "./core.js";

export const MAX_VOICES = 24;
export const stats = { buffered: 0, live: 0, stolen: 0, dropped: 0, rendered: 0, plays: {} }; // plays: heard, by recipe name
const voices = []; // {src, g, level, end}
const queue = [];
let busy = false, prerender = false;
const all = [];
// snd_prerender: play from rendered buffers (true) or synthesise each play (false, the default).
export function setPrerender(on) { prerender = !!on; }
export const prerendering = () => prerender;

// fn(...args): a recipe. sp: the index of its spatial argument ({pan, gain} ->
// dest), -1 for none (master). key(args without sp) -> {key, args, rate}: the
// buffer's key, the arguments it is rendered with, the playback rate (default:
// the arguments as they are, rate 1). variants: renders of a recipe with
// randomness, one picked at random per play. warm: argument lists (without sp)
// rendered at start.
export function oneShot(fn, { sp = 0, key = null, variants = 1, warm = [[]], seconds = 1.5 } = {}) {
  const cache = new Map(); // key -> {bufs: AudioBuffer[], peak, pending}
  const canon = (rest) => (key ? key(rest) : { key: JSON.stringify(rest), args: rest, rate: 1 });
  const argsFor = (rest, spv) => { const a = [...rest]; if (sp >= 0) a.splice(sp, 0, spv); return a; };
  const render = (c) => {
    let e = cache.get(c.key);
    if (!e) cache.set(c.key, (e = { bufs: [], peak: 0, pending: false }));
    if (e.pending || e.bufs.length) return;
    e.pending = true;
    for (let i = 0; i < variants; i++) queue.push(async () => {
      const buf = await renderSized(() => fn(...argsFor(c.args, undefined)), seconds);
      if (buf) { e.bufs.push(buf); e.peak = Math.max(e.peak, peakOf(buf)); stats.rendered++; }
    });
    pump();
  };
  const play = (...a) => {
    if (!live()) return;
    const heard = () => { stats.plays[fn.name] = (stats.plays[fn.name] || 0) + 1; };
    if (!prerender) { heard(); return fn(...a); } // the default: synthesised as it plays
    const spv = sp >= 0 ? a[sp] : undefined, rest = sp >= 0 ? a.filter((_, i) => i !== sp) : a;
    const c = canon(rest), e = cache.get(c.key);
    if (!e?.bufs.length) { stats.live++; heard(); render(c); return fn(...a); } // not rendered yet: this once, live
    const buf = e.bufs[(Math.random() * e.bufs.length) | 0];
    if (playBuffer(buf, spv, e.peak * (spv?.gain ?? 1), c.rate)) heard();
  };
  play.warm = () => { for (const w of warm) render(canon(w)); };
  play.recipe = fn;
  all.push(play);
  return play;
}

// Render every sound's warm keys (once audio runs), one after another.
export function warmAll() { if (prerender) for (const p of all) p.warm(); }
export const pendingRenders = () => queue.length + (busy ? 1 : 0);

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      await idle(); // one render per idle slot: never a burst beside the game's frames (maps-vote's previews)
      const job = queue.shift();
      try { await job(); } catch (err) { console.warn("sound render", err); }
    }
  } finally { busy = false; }
}

// The browser's next idle moment (requestIdleCallback; a timer where there is none).
const idle = () => new Promise((r) => (globalThis.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 250 }) : setTimeout(r, 0)));

// Renders long enough for the sound: again 3x longer while its tail is still
// audible (to 8 s), then trims the silence after it.
async function renderSized(f, seconds) {
  let buf = null;
  for (let s = seconds; s <= 8; s *= 3) {
    buf = await renderOffline(f, s);
    const d = buf.getChannelData(0), tail = Math.floor(buf.sampleRate * 0.05);
    let loud = 0;
    for (let i = Math.max(0, d.length - tail); i < d.length; i++) loud = Math.max(loud, Math.abs(d[i]));
    if (loud < 1e-3) break;
  }
  return trim(buf);
}
function trim(buf) {
  const d = buf.getChannelData(0);
  let n = d.length;
  while (n > 0 && Math.abs(d[n - 1]) < 1e-4) n--;
  n = Math.min(d.length, n + Math.ceil(buf.sampleRate * 0.01));
  if (n >= d.length) return buf;
  const ctx = audioCtx(), b = ctx.createBuffer(1, Math.max(1, n), buf.sampleRate);
  b.copyToChannel(d.subarray(0, Math.max(1, n)), 0);
  return b;
}
export function peakOf(buf) {
  let p = 0;
  for (let c = 0; c < (buf.numberOfChannels || 1); c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) p = Math.max(p, Math.abs(d[i])); }
  return p;
}

function playBuffer(buf, spv, level, rate = 1) {
  const ctx = audioCtx(), t = ctx.currentTime;
  for (let i = voices.length - 1; i >= 0; i--) if (voices[i].end <= t) voices.splice(i, 1);
  if (voices.length >= MAX_VOICES) {
    let q = 0;
    for (let i = 1; i < voices.length; i++) if (voices[i].level < voices[q].level) q = i;
    if (voices[q].level > level) { stats.dropped++; return false; }
    const v = voices.splice(q, 1)[0];
    v.g.gain.setTargetAtTime(0, t, 0.005);
    v.src.stop(t + 0.03);
    stats.stolen++;
  }
  const src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = buf;
  if (rate !== 1) src.playbackRate.value = rate;
  g.gain.value = 1;
  src.connect(g).connect(dest(spv));
  src.start(t);
  const v = { src, g, level, end: t + buf.duration / rate };
  voices.push(v);
  src.onended = () => { const i = voices.indexOf(v); if (i >= 0) voices.splice(i, 1); };
  stats.buffered++;
  return true;
}
export const voiceCount = () => voices.length;
