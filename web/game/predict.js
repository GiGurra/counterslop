// Client-side prediction + reconciliation for the server-authoritative sim.
// Every sim tick the client runs its command locally (instant feel) and sends
// it; the server runs the same command with the same physics (internal/sim,
// parity-tested) and reports back {ack, p, v, g, c}: its body after the last
// command it applied. We rewind to that state and replay the commands it
// hasn't seen yet. With matching physics the result equals what we predicted,
// so corrections are rare and tiny; any error left is smoothed out visually.
import { moveInput } from "../engine/cmd.js";
import { CmdTime, SeatDeck } from "./shared.gen.js";
import { moveCmd } from "./localsim.js";
import { simCar } from "./cars.js";
import { nums } from "../engine/nums.js";
const ZERO3 = [0, 0, 0];
import { H, H_CROUCH, EYE, EYE_CROUCH } from "../engine/physics.js";

const MAX_PENDING = 1024; // 10 s of commands at 100 Hz (beyond that the link is dead anyway)

// Re-sync safety net: what is drawn (the predicted body + the smoothing offset)
// must never stay apart from where the server has us. A correction, or a drawn
// position at the acked command, off by SNAP_M or more is snapped, not
// smoothed; a smoothing offset above STUCK_M for longer than STUCK_MS (it
// should decay well within that: 0.5 m to 5 cm in ~150 ms) is dropped. Either
// counts in stats.resyncs and calls onResync (the view snaps).
export const SNAP_M = 0.5, STUCK_M = 0.05, STUCK_MS = 300;
// How fast the smoothing offset decays (1/s): e^(-15 t).
const DECAY = 15;
// Driving, a correction is eased out up to what the car covers in CAR_SNAP_S
// (at most CAR_SNAP_MAX m) instead of snapped at SNAP_M: at 25 m/s a few
// commands lost or a hit's knock are metres, and a one-frame jump back of the
// whole view read as rubber banding. Faster decay (CAR_DECAY: 3 m to 5 cm in
// ~200 ms), so the drawn car is never long away from the predicted one.
export const CAR_SNAP_S = 0.15, CAR_SNAP_MAX = 5, CAR_DECAY = 20;
// The correction size that snaps for body me (in a car: by its speed).
export function snapSize(me) {
  const v = me.car && me.carState ? me.carState.vel : null;
  return v ? Math.max(SNAP_M, Math.min(CAR_SNAP_MAX, CAR_SNAP_S * Math.hypot(v[0], v[1], v[2]))) : SNAP_M;
}

// The other players' bodies our body collides with (internal/sim/peers.go),
// from a snapshot's player list: as the server's peersOf, alive players on a
// team, in ID order, at their snapshot positions (the sim rounds them to the
// millimetre like the snapshot, so a standing peer predicts bit-exactly).
// solid: mp_solid_players. Null when there are none.
export function peersFrom(players, myId, solid = true) {
  if (!solid || !players) return null;
  const out = players
    .filter((p) => p.id !== myId && !p.dead && !p.nb && p.team !== "spec" && p.p) // = simtick.go solid() (nb: a pose snapshot's "not a body")
    .sort((a, b) => a.id - b.id)
    .map((p) => ({ pos: p.p, h: p.c ? H_CROUCH : H, lo: p.id < myId, id: p.id, g: p.gv || 0, ...(p.fr && p.fl ? { fr: p.fr, fl: p.fl } : {}) }));
  return out.length ? out : null;
}
// The peers of a command at its time: a rider of a mover (fr, fl: its frame
// and place in it) where place(fr, fl) puts it (the mover at the command's
// time; null: as sent) = simtick.go peerPos. The others as they are.
export function placePeers(peers, place) {
  if (!peers || !peers.some((n) => n.fr)) return peers;
  return peers.map((n) => {
    const w = n.fr ? place(n.fr, n.fl) : null;
    return w ? { ...n, pos: w } : n;
  });
}
// The cores for a command `ahead` commands past the one the newest snapshot
// acked: each peer of the newest snapshot moved on at its velocity (m per
// tick, vel(id), from its last two snapshots) to where the server will have
// it when it runs that command (a peer with a lower ID moves first in a
// tick: one tick more). The server takes the core where the peer really is;
// a core predicted short of that would stop us late and the correction
// would pull us back (rubber banding), so a peer that stopped meanwhile errs
// the safe way: we stop early, and the correction only moves us on.
export function coresAhead(newest, vel, ahead) {
  if (!newest || !(ahead > 0)) return newest;
  return newest.map((n) => {
    const v = vel(n.id), k = Math.min(ahead - (n.lo ? 0 : 1), 30);
    if (!v || k <= 0) return n;
    return { ...n, pos: [n.pos[0] + v[0] * k, n.pos[1], n.pos[2] + v[2] * k] };
  });
}

// The peers one command collides with: the remotes as drawn at its view tick
// (remotes.sampleAt(vt)), exactly the poses the server rewinds that command's
// collisions to (simtick.go peersOf, History.At). Replays reuse them.
// newest: the newest snapshot's peers (peersFrom), their cores (where they are
// "now", as far as we know): simtick.go peersOf sends both for a rewound command.
export function peersAt(samples, myId, solid = true, newest = null) {
  if (!solid || !samples) return null;
  const out = [];
  // The hull where it was drawn if it was a body then (r.solid: the sample at
  // t), its core where it is now if it is one now (newest): = simtick.go peersOf.
  const ids = [...new Set([...samples.map((r) => r.id), ...(newest || []).map((n) => n.id)])].filter((id) => id !== myId).sort((a, b) => a - b);
  for (const id of ids) {
    const r = samples.find((x) => x.id === id);
    if (r?.solid && r.p) out.push({ pos: r.p, h: r.c ? H_CROUCH : H, lo: id < myId, core: false, drawn: true, g: r.gv || 0 });
    const now = newest?.find((n) => n.id === id);
    if (now) out.push({ pos: now.pos, h: now.h, lo: id < myId, core: true, g: now.g || 0 });
  }
  return out.length ? out : null;
}

// The boat we ride from a self-snapshot s (me.ride, me.seat, me.boat: the
// boat's exact state after the acked command; internal/game boats.go). Getting
// in and out is the server's: we adopt it here.
export function adoptRide(me, s) {
  me.ride = s.ride || 0;
  me.seat = s.seat || 0;
  me.boat = me.ride && s.rb ? { pos: nums(s.rb.p), vel: nums(s.rb.v), yaw: s.rb.y, yawVel: s.rb.yv, driven: !!s.rb.rd } : null;
  me.deck = me.ride && s.dk ? { pos: nums(s.dk.p), vel: nums(s.dk.v) } : null; // standing on its deck (seat SeatDeck), in the boat's frame
  if (me.ride && !me.boat) me.ride = 0; // (never: the server sends the boat with the seat)
  if (me.ride && me.seat === SeatDeck && !me.deck) me.ride = me.seat = 0; // (never: nor the deck)
}

// The car we drive from a self-snapshot s (me.car, me.carState: the car's
// exact state after the acked command, me.carType; internal/game cars.go).
// Getting in is the server's: we adopt it here.
export function adoptCar(me, s) {
  me.car = s.car || 0;
  me.cl = !!s.cl; // locked in (a race is on): E doesn't get out
  me.carState = me.car && s.cb ? simCar(s.cb) : null;
  me.carType = me.carState ? s.cb.k : "";
  me.carGear = me.carState ? { fi: s.cb.fi || "", ri: s.cb.ri || "", fn: s.cb.fn | 0, rn: s.cb.rn | 0, mhp: s.cb.mhp | 0 } : null; // the HUD's (server only)
  if (me.car && !me.carState) me.car = 0; // (never: the server sends the car with its id)
}

// What a self-snapshot sets on us (reconcile's adopt), copied: a predicted command's
// record (predictor.predicted) to compare the server's state for it with.
const ADOPTED = ["pos", "vel", "onGround", "crouched", "grav", "boots", "energy", "noclip", "hook", "h", "ride", "seat", "boat", "deck", "car", "cl", "carState", "carType"];
// (Loops, not Object.entries/fromEntries: a record per command and per snapshot; tk_6f02814a.)
// isList: an array, or a sim vector (a Float64Array: gojs emits [N]float64 as one, tk_ddfe6309).
const isList = (v) => Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView));
function copy(v) {
  if (ArrayBuffer.isView(v)) return v.slice(); // a vector stays a vector (its bits)
  if (Array.isArray(v)) { const a = new Array(v.length); for (let i = 0; i < v.length; i++) a[i] = copy(v[i]); return a; }
  if (v && typeof v === "object") { const o = {}; for (const k in v) if (Object.hasOwn(v, k)) o[k] = copy(v[k]); return o; }
  return v;
}
export function adoptedView(me) { const o = {}; for (const k of ADOPTED) o[k] = copy(me[k]); return o; }
// sameAdopted(adoptedView(me), p), without the copy.
export function sameAdoptedMe(me, p) {
  for (const k of ADOPTED) if (!sameAdopted(me[k], p[k])) return false;
  return true;
}
// Every value of the server's view s is the predicted one's p, exactly (Object.is: -0 is
// not 0; a key only p has, like a predicted car's own extra fields, doesn't count).
export function sameAdopted(s, p) {
  if (Object.is(s, p)) return true;
  if (!s || !p || typeof s !== "object" || typeof p !== "object" || isList(s) !== isList(p)) return false;
  if (isList(s) && s.length !== p.length) return false;
  for (const k in s) if (Object.hasOwn(s, k) && !sameAdopted(s[k], p[k])) return false;
  return true;
}

// The first path where the server's view s and the predicted p differ (sameAdopted), or "".
export function adoptedDiff(s, p, at = "") {
  if (Object.is(s, p)) return "";
  if (!s || !p || typeof s !== "object" || typeof p !== "object") return at || "(root)";
  for (const k of Object.keys(s)) { const d = adoptedDiff(s[k], p[k], at ? `${at}.${k}` : k); if (d) return d; }
  return "";
}

// Set what a self-snapshot s says about us on t (the body, its ride, its car).
function adopt(t, s) {
  t.pos = nums(s.p); t.vel = nums(s.v); t.onGround = s.g; t.crouched = s.c; t.grav = s.gv || 0;
  t.boots = !!s.bt; t.energy = s.en || 0; // the Gravity Override (internal/sim hook.go)
  t.noclip = !!s.nc; // flying through walls: an admin editing the map (internal/sim noclip.go)
  t.hook = s.hk ? { on: true, at: nums(s.hk.at), n: nums(s.hk.n), lo: nums(s.hk.lo), hi: nums(s.hk.hi), flip: !!s.hk.f, rope: s.hk.r, mover: s.hk.mv || 0, u: s.hk.u || 0, local: nums(s.hk.lc || ZERO3) } : { on: false, at: nums(ZERO3), n: nums(ZERO3), lo: nums(ZERO3), hi: nums(ZERO3), flip: false, rope: 0, mover: 0, u: 0, local: nums(ZERO3) }; // (every vector a Float64Array: engine/nums.js)
  t.h = s.c ? H_CROUCH : H;
  adoptRide(t, s);
  adoptCar(t, s);
}

export function createPredictor(phys) {
  let pending = []; // commands sent, not yet acknowledged
  let ackB = 0; // buttons of the last acknowledged command (for jump edges in the replay)
  let minAck = 0; // after a teleport: ignore server states from before it
  let peers = null; // the solid players of the newest snapshot (peersFrom)
  let boats = null; // the boats of the newest snapshot (boats.js list)
  let cars = null; // the other cars' discs in the newest snapshot (cars.js discs)
  let base = null; // {seq, adopted, tb}: the server's state for the newest acked command, as the last reconcile took it
  let tb = 0; // tick base of our command clock (me.tb): command seq runs at CmdTime(tb, seq)
  const err = [0, 0, 0]; // visual correction offset, decays to zero
  const stats = { corrections: 0, lastError: 0, pending: 0, ackDelta: 0, resyncs: 0, lastResync: null, replays: 0, skips: 0 }; // replays: commands re-run; skips: reconciles that needed none
  let stuckSince = null; // when the smoothing offset last went above STUCK_M
  let snapAt = SNAP_M, decayRate = DECAY; // as of the last reconcile (snapSize: driving, by the car's speed)
  let snappedThrough = 0; // commands up to this seq were drawn before the last re-sync: their drawn place is stale
  const clear = () => { err[0] = err[1] = err[2] = 0; stuckSince = null; };
  let pr = null;
  const resync = (why, size) => {
    clear();
    if (pending.length) snappedThrough = pending[pending.length - 1].seq;
    stats.resyncs++;
    stats.lastResync = { why, size: Math.round(size * 1000) / 1000 };
    pr.onResync?.(stats.lastResync);
  };

  return (pr = {
    stats,
    // Called when the safety net re-syncs the drawn body (main.js: snap the view, log it).
    onResync: null,
    get error() { return err; },
    pendingCmds: () => pending,
    // When command seq runs on the movers' clock (the server's tick base for us).
    cmdTime: (seq) => CmdTime(tb, seq),
    get tickBase() { return tb; },
    // The other players to collide with: set from each snapshot before reconcile;
    // predicted commands and replays both use the newest.
    get peers() { return peers; },
    setPeers(p) { peers = p; },
    // The boats of the newest snapshot (boats.js list), to land on (localsim moveCmd).
    get boats() { return boats; },
    setBoats(b) { boats = b; },
    get cars() { return cars; },
    setCars(c) { cars = c; },
    // The predicted command; cmd.pos (set by the caller after the step) and the
    // smoothing offset now are what gets drawn for it.
    push(cmd) {
      cmd.err = [err[0], err[1], err[2]];
      pending.push(cmd);
      if (pending.length > MAX_PENDING) pending.shift();
      stats.pending = pending.length;
    },
    // After command cmd's own prediction: what a snapshot for it should say about us
    // (reconcile skips the replay when the server's agrees, exactly).
    predicted(cmd, me) { cmd.adopted = adoptedView(me); cmd.tb = tb; },
    // Forget predictions (respawn, teleport). Server states acking less than
    // minAckSeq predate the reset and are ignored. The others' places too: a
    // round restart respawns everyone, and the next snapshot has them.
    reset(minAckSeq = 0) { pending = []; ackB = 0; base = null; minAck = minAckSeq; clear(); peers = null; }, // peers: the old snapshot's places predate the respawn
    // The server restarted our command clock (spawn message, me.tb).
    setTickBase(v) { if (v !== undefined) tb = v; },
    // A server move (admin setpos) as of command s.ack: reconcile to it, and
    // ignore older server states (sent before the move) from now on.
    moved(me, s, simDt) { this.reconcile(me, s, simDt, { teleport: true }); minAck = s.ack + 1; },
    // Apply a server state to body `me` and replay unacknowledged commands.
    // watch: the safety net is on (alive and playing a body; off for the dead,
    // spectators and observers). teleport: a server move, snapped without counting.
    reconcile(me, s, simDt, { now = performance.now(), watch = !me.dead, teleport = false, replay = false } = {}) { // replay: always (the pending commands changed: a weapon correction)
      // The tick base first: it is the server's current one even in a state sent
      // before our teleport (it changes only on a spawn or a catch-up, between commands).
      if (s.tb !== undefined) tb = s.tb; // the replay below runs on the server's clock for us
      if (s.ack < minAck) return; // sent before our teleport reached the server
      const acked = pending.filter((c) => c.seq <= s.ack);
      let drawnGap = 0; // where we drew ourselves for the acked command vs where the server put us
      if (acked.length) {
        const last = acked[acked.length - 1];
        ackB = last.b;
        // Where we predicted ourselves after that command vs where the server put us.
        if (last.pos) {
          stats.ackDelta = Math.hypot(...last.pos.map((v, i) => v - s.p[i]));
          const le = last.err || [0, 0, 0];
          if (last.seq > snappedThrough) drawnGap = Math.hypot(...last.pos.map((v, i) => v + le[i] - s.p[i]));
        }
      }
      pending = pending.filter((c) => c.seq > s.ack);
      stats.pending = pending.length;
      const before = [...me.pos];
      // The server's state for the acked command is what we predicted for it, exactly (its
      // record, predicted()), on the same command clock (or no movers: the clock moves only them), not in a boat (a replay there uses
      // the newest boats, not the ones it was predicted with): replaying the pending commands
      // from it would give what we have, bit for bit. Skip it (tk_e6e1b1f1: a phone in a stunt
      // car's loop replayed every pending command on every snapshot).
      // The record to compare: the newly acked command's prediction, or, when the ack hasn't
      // moved (a snapshot acking what the last one did), the state the last reconcile settled on
      // for it (what we have came from it: predicted or replayed).
      const newest = acked.length ? acked[acked.length - 1] : null, fresh = {};
      const last = newest ? (newest.adopted ? newest : null) : base && base.seq === s.ack ? base : null;
      adopt(fresh, s);
      base = { seq: s.ack, adopted: adoptedView(fresh), tb };
      const sameClock = last?.tb === tb || !phys.hasMovers?.(); // a command's time moves only the movers (a rebased clock without them: the same steps)
      if (!replay && pr.skipReplays !== false && last?.adopted && sameClock && !fresh.ride && !last.adopted.ride && sameAdoptedMe(fresh, last.adopted)) {
        me.carGear = fresh.carGear; // the HUD's charges (the server's only)
        stats.skips++;
      } else {
        if (pr.diagnose) { const d = !last ? (newest ? "no record" : "no base") : !sameClock ? "tb" : adoptedDiff(adoptedView(fresh), last.adopted) || (replay ? "forced" : "ride"); stats.diffs = stats.diffs || {}; stats.diffs[d] = (stats.diffs[d] || 0) + 1; } // what kept a replay (tests: driveProbe)
        // Cosmetic state the server doesn't track: keep ours.
        const keep = { eyeH: me.eyeH, eyeOff: me.eyeOff, stride: me.stride, yaw: me.yaw, pitch: me.pitch, jumps: me.jumps };
        adopt(me, s);
        let prevB = ackB;
        for (const c of pending) {
          me.yaw = c.yaw;
          const inp = { ...moveInput(c, prevB, me), speed: c.speed }; // before getting out, as the server
          moveCmd(phys, me, c, inp, prevB, simDt, CmdTime(tb, c.seq), c.peers !== undefined ? c.peers : peers, boats, c.cars !== undefined ? c.cars : cars); // cars: as drawn at its vt (main.js cmd.cars); speed: as predicted (localsim); the peers it was predicted with (drawn at its vt); in a boat (ride_shared.go)
          prevB = c.b;
          c.adopted = adoptedView(me); c.tb = tb; // its record, as replayed
          stats.replays++;
        }
        Object.assign(me, keep);
      }
      if (me.eyeH === undefined) me.eyeH = me.crouched ? EYE_CROUCH : EYE;
      const e = [before[0] - me.pos[0], before[1] - me.pos[1], before[2] - me.pos[2]];
      const len = Math.hypot(...e);
      stats.lastError = len;
      if (len > 1e-4) stats.corrections++;
      if (teleport || !watch) { if (len < 2) for (let i = 0; i < 3; i++) err[i] += e[i]; else clear(); return; } // a move: snap; not playing: nothing to watch
      snapAt = snapSize(me); decayRate = me.car && me.carState ? CAR_DECAY : DECAY;
      if (len >= snapAt || drawnGap >= snapAt) return resync(len >= snapAt ? "correction" : "drawn", Math.max(len, drawnGap));
      for (let i = 0; i < 3; i++) err[i] += e[i]; // smooth small corrections
      if (Math.hypot(...err) < snapAt) { pr.watch(now); return; }
      resync("offset", Math.hypot(...err)); // small ones piling up
    },
    // The stuck-offset check (also run on every reconcile): above STUCK_M for
    // longer than STUCK_MS means it isn't decaying (or keeps being refilled).
    watch(now = performance.now()) {
      const l = Math.hypot(...err);
      if (l <= STUCK_M) { stuckSince = null; return; }
      stuckSince ??= now;
      if (now - stuckSince > STUCK_MS) resync("stuck", l);
    },
    // Decay the visual offset: call every frame with the frame's dt. Not
    // playing a body (dead, spectating, observing): no offset to draw.
    decay(dt, playing = true, now = performance.now()) {
      if (!playing) { clear(); return; }
      const k = Math.exp(-dt * decayRate);
      for (let i = 0; i < 3; i++) err[i] = Math.abs(err[i] * k) < 1e-4 ? 0 : err[i] * k;
      pr.watch(now);
    },
  });
}
