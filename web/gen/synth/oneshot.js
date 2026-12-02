// One-shot sounds: synthesised on first use, cached for later plays (tk_76079f44,
// the operator's call). A play synthesises its recipe as it plays (the old path:
// on time, no latency added) until the sound is cached; its first play also asks
// for one render of it into an OfflineAudioContext (core.js renderOffline), and
// later plays are one buffer source into their bus (no 10-30 nodes built mid-frame
// on a phone: tk_e6e1b1f1). Renders run strictly one at a time (a serial queue,
// each in an idle slot): several first uses at once wait their turn and keep
// playing live meanwhile. Nothing renders that hasn't been played: no warm-up.
// Arguments that shape the sound key the buffer (a car pickup's kind); a pitch
// factor is the buffer's playback rate; a continuous one is rounded (a landing's
// speed). A recipe with randomness caches up to `variants` renders, one more per
// play while it has fewer, and plays live until it has them all (its variety
// stays); then a play picks one. No voice cap: plays as many as the old path.
// snd_cache 0 never caches (every play synthesised).
import { audioCtx, live, dest, renderOffline } from "./core.js";

// buffered/live: plays from the cache / synthesised; rendered: renders done;
// plays: heard, cachedBy: of those from the cache, renderedBy: renders, bytes: the cache's memory (float32), by recipe name;
// maxInFlight: the most renders ever running at once (1).
export const stats = { buffered: 0, live: 0, rendered: 0, plays: {}, cachedBy: {}, renderedBy: {}, bytes: {}, maxInFlight: 0 };
const queue = []; // render jobs, run one at a time
let busy = false, inFlight = 0, caching = true;
// snd_cache: cache a sound's render on its first use (true, the default) or synthesise every play.
export function setCaching(on) { caching = !!on; }
export const cachingOn = () => caching;
export const cacheBytes = () => Object.values(stats.bytes).reduce((a, b) => a + b, 0);

// fn(...args): a recipe. sp: the index of its spatial argument ({pan, gain} ->
// dest), -1 for none (master). key(args without sp) -> {key, args, rate}: the
// buffer's key, the arguments it is rendered with, the playback rate (default:
// the arguments as they are, rate 1). variants: renders kept of a recipe with
// randomness, one picked at random per play. seconds: the first render's length.
export function oneShot(fn, { sp = 0, key = null, variants = 1, seconds = 1.5 } = {}) {
  const cache = new Map(); // key -> {bufs: AudioBuffer[], pending}
  const canon = (rest) => (key ? key(rest) : { key: JSON.stringify(rest), args: rest, rate: 1 });
  const argsFor = (rest, spv) => { const a = [...rest]; if (sp >= 0) a.splice(sp, 0, spv); return a; };
  // One more render of key c, queued (none while one is pending: one per key at a time).
  const renderOne = (c, e) => {
    if (e.pending) return;
    e.pending = true;
    queue.push(async () => {
      try {
        const buf = await renderSized(() => fn(...argsFor(c.args, undefined)), seconds);
        if (buf) {
          e.bufs.push(buf);
          stats.rendered++; stats.renderedBy[fn.name] = (stats.renderedBy[fn.name] || 0) + 1;
          stats.bytes[fn.name] = (stats.bytes[fn.name] || 0) + buf.length * buf.numberOfChannels * 4;
        }
      } finally { e.pending = false; }
    });
    pump();
  };
  const play = (...a) => {
    if (!live()) return;
    stats.plays[fn.name] = (stats.plays[fn.name] || 0) + 1;
    if (!caching) return fn(...a); // snd_cache 0: synthesised, every play
    const spv = sp >= 0 ? a[sp] : undefined, rest = sp >= 0 ? a.filter((_, i) => i !== sp) : a;
    const c = canon(rest);
    let e = cache.get(c.key);
    if (!e) cache.set(c.key, (e = { bufs: [], pending: false }));
    if (e.bufs.length < variants) { stats.live++; renderOne(c, e); return fn(...a); } // not all cached yet: live, and one more render
    stats.cachedBy[fn.name] = (stats.cachedBy[fn.name] || 0) + 1;
    playBuffer(e.bufs[(Math.random() * e.bufs.length) | 0], spv, c.rate);
  };
  play.recipe = fn;
  return play;
}
export const pendingRenders = () => queue.length + inFlight;

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length) {
      await idle(); // in an idle slot: never beside the game's frame
      const job = queue.shift();
      inFlight++; stats.maxInFlight = Math.max(stats.maxInFlight, inFlight);
      try { await job(); } catch (err) { console.warn("sound render", err); } finally { inFlight--; }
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

function playBuffer(buf, spv, rate = 1) {
  const ctx = audioCtx(), src = ctx.createBufferSource();
  src.buffer = buf;
  if (rate !== 1) src.playbackRate.value = rate;
  src.connect(dest(spv));
  src.start(ctx.currentTime);
  stats.buffered++;
}
