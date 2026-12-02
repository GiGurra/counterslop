// Boats on the client (internal/sim boat.go, the server's snapshot "boats"):
// with a clock (the remote players', net.js createRemotes drawTick) each is
// drawn between the snapshots around the tick drawn, as cars.js draws the
// cars, and seat() puts each remote rider (the snapshot's "s": rider id per
// seat) at its seat of the boat as drawn: the boat is its riders' frame
// (tk_a2d0183b). Without one, where its last snapshot put it, run ahead by
// its velocity for the time since (at most 0.15 s). Bobbing; a moving one's
// outboard buzzes (positioned, its revs from its speed) while the listener is
// in ENGINE_RANGE.
//   createBoats({ start(sp) -> handle {update(sp), stop()} | null, spatial(pos) -> {pan, gain}, clock(now) -> tick, tickHz })
//   .ingest(list, now, tick) .list .drawnAt(now) .drawnPos(b, now) .seat(players, now) .solids(time, now, own) .clear()
import { boatParts } from "../assets/models/boat.js";
import { SeatWorld } from "./shared.gen.js";
import { EXTRAP_MS } from "../engine/net.js";
import { wrapPi } from "../engine/math.js";

export const ENGINE_RANGE = 45; // metres
const BOAT_MAX = 11; // m/s (internal/sim BoatMax): full revs

const HIST_TICKS = 150; // ticks of snapshots kept per boat (= cars.js)
const TELEPORT = 1.0; // m per tick: farther between two snapshots is a teleport (put home): the later one (= cars.js CAR_TELEPORT_SPEED)

export function createBoats({ start = null, spatial = null, clock = null, tickHz = 100 } = {}) {
  let live = [], at = 0, cache = { now: NaN, out: [] };
  const hist = new Map(); // boat id -> [{tick, b}] oldest first (boatAt)
  const engines = new Map(); // boat id -> sound handle
  return {
    // Every frame: start, steer and stop the outboards (listener: where we hear from; null: nowhere).
    sound(listener, now) {
      const seen = new Set();
      for (const b of live) {
        const speed = Math.hypot(b.v[0], b.v[2]), p = this.drawnPos(b, now);
        const d = listener ? Math.hypot(p[0] - listener[0], p[1] - listener[1], p[2] - listener[2]) : Infinity;
        if (!start || speed < 0.3 || d > ENGINE_RANGE) continue;
        seen.add(b.id);
        const sp = spatial ? spatial(p) : { pan: 0, gain: 1 }, rev = Math.min(1, speed / BOAT_MAX);
        const out = { pan: sp.pan, gain: sp.gain * (0.25 + 0.35 * rev) * Math.min(1, (ENGINE_RANGE - d) / 6), rev };
        const h = engines.get(b.id);
        if (h) h.update(out);
        else { const n = start(out); if (n) engines.set(b.id, n); }
      }
      for (const [id, h] of engines) if (!seen.has(id)) { h.stop(); engines.delete(id); }
    },
    get engines() { return engines.size; },
    get list() { return live; },
    // A snapshot's boats at its server tick (undefined: no timeline). One
    // older than the newest (reordered) only fills in history.
    ingest(list, now, tick) {
      cache.now = NaN;
      let newest = -Infinity;
      for (const h of hist.values()) if (h.length) newest = Math.max(newest, h[h.length - 1].tick);
      if (tick !== undefined && tick < newest - 10 * tickHz) hist.clear(); // a new server
      else if (tick !== undefined && tick < newest) { for (const b of list || []) if (hist.has(b.id)) addSample(hist.get(b.id), b, tick); return; }
      live = list || [];
      at = now;
      const ids = new Set(live.map((b) => b.id));
      for (const id of hist.keys()) if (!ids.has(id)) hist.delete(id);
      if (tick === undefined) return;
      for (const b of live) {
        if (!hist.has(b.id)) hist.set(b.id, []);
        addSample(hist.get(b.id), b, tick);
      }
    },
    clear() { hist.clear(); live = []; cache.now = NaN; },
    // Every boat of the newest snapshot as drawn at now (ms): on the clock
    // between its snapshots (boatAt); without one, run ahead (drawnPos).
    drawnAt(now) {
      if (cache.now === now) return cache.out;
      const t = clock ? clock(now) : null;
      const out = t === null || t === undefined
        ? live.map((b) => ({ ...b, p: deadReckon(b, now, at) }))
        : live.map((b) => boatAt(hist.get(b.id) || [{ tick: t, b }], t, tickHz));
      cache = { now, out };
      return out;
    },
    // Where boat b is drawn at now (ms).
    drawnPos(b, now) { return this.drawnAt(now).find((x) => x.id === b.id)?.p ?? deadReckon(b, now, at); },
    // Remote riders (players as drawn: {id, p, dead}; p replaced) at their
    // seats of their boats as drawn at now; not while their seat changed
    // between the two snapshots drawn between (getting in or out).
    seat(players, now) {
      for (const b of this.drawnAt(now)) {
        if (!b.s) continue;
        b.s.forEach((id, i) => {
          const r = id && !b.reseat?.[i] && players.find((x) => x.id === id);
          if (r && !r.dead) r.p = SeatWorld({ pos: b.p, yaw: b.y }, i);
        });
      }
      return players;
    },
    // own: {id, p, y, v} the boat we drive, drawn there instead (predicted).
    solids(time, now, own = null) {
      return live.flatMap((b) => {
        const d = own && own.id === b.id ? own : { ...b, p: this.drawnPos(b, now), y: this.drawnAt(now).find((x) => x.id === b.id)?.y ?? b.y };
        return boatParts({ pos: d.p, yaw: d.y, time, id: b.id, speed: Math.hypot(d.v[0], d.v[2]) });
      });
    },
  };
}

function deadReckon(b, now, at) {
  const dt = Math.min(0.15, Math.max(0, (now - at) / 1000));
  return [b.p[0] + b.v[0] * dt, b.p[1], b.p[2] + b.v[2] * dt];
}

function addSample(s, b, tick) {
  let i = s.length;
  while (i > 0 && s[i - 1].tick > tick) i--;
  if (i > 0 && s[i - 1].tick === tick) s[i - 1] = { tick, b };
  else s.splice(i, 0, { tick, b });
  while (s.length > 1 && s[s.length - 1].tick - s[0].tick > HIST_TICKS) s.shift();
}

// A boat's samples s ([{tick, b}] oldest first) at server tick t
// (fractional): the newer snapshot's fields with p, y and v between the two
// around t, clamped to the oldest; past the newest, run on by its velocity
// for at most EXTRAP_MS (as net.js a late remote), then held. reseat: per
// seat, its rider changed between the two (= cars.js carAt boarding). Pure.
export function boatAt(s, t, tickHz = 100) {
  const last = s[s.length - 1];
  if (t >= last.tick) {
    const b = last.b, dt = Math.min(t - last.tick, EXTRAP_MS * tickHz / 1000) / tickHz;
    return dt > 0 && b.v ? { ...b, p: [b.p[0] + b.v[0] * dt, b.p[1], b.p[2] + b.v[2] * dt] } : b;
  }
  let i = 0;
  while (i < s.length - 2 && s[i + 1].tick <= t) i++;
  const a = s[i], c = s[i + 1];
  if (!c || t <= a.tick) return a.b;
  const n = c.tick - a.tick, k = (t - a.tick) / n, ba = a.b, bb = c.b;
  const d = [bb.p[0] - ba.p[0], bb.p[1] - ba.p[1], bb.p[2] - ba.p[2]], g = TELEPORT * n;
  if (d[0] * d[0] + d[1] * d[1] + d[2] * d[2] > g * g) return bb;
  const out = { ...bb, p: ba.p.map((v, j) => v + d[j] * k), y: ba.y + wrapPi(bb.y - ba.y) * k, v: (bb.v || [0, 0, 0]).map((v, j) => (ba.v?.[j] ?? 0) + (v - (ba.v?.[j] ?? 0)) * k) };
  const sa = ba.s || [], sb = bb.s || [];
  if (sb.some((id, j) => (sa[j] || 0) !== (id || 0))) out.reseat = sb.map((id, j) => (sa[j] || 0) !== (id || 0));
  return out;
}
