import { test } from "node:test";
import assert from "node:assert/strict";
import { createPredictor, peersFrom, peersAt } from "./predict.js";
import { createRemotes } from "../engine/net.js";
import { H, H_CROUCH } from "../engine/physics.js";
import { moveCmd } from "./localsim.js";
import { moveInput } from "../engine/cmd.js";

test("peersFrom: the other living players on a team, in ID order, crouched ones 1.2 m tall; lo = a lower ID", () => {
  const players = [
    { id: 5, p: [1, 0, 1], c: true, hp: 100, team: "artisan" },
    { id: 2, p: [0, 0, 0], hp: 100, team: "vibe" },
    { id: 3, p: [9, 0, 9], hp: 100, team: "vibe" }, // me
    { id: 4, p: [2, 0, 2], hp: 0, dead: true, team: "vibe" },
    { id: 6, p: [3, 0, 3], hp: 100, team: "spec" },
  ];
  assert.deepEqual(peersFrom(players, 3), [{ pos: [0, 0, 0], h: H, lo: true, id: 2, g: 0 }, { pos: [1, 0, 1], h: H_CROUCH, lo: false, id: 5, g: 0 }]);
  assert.equal(peersFrom(players, 3, false), null); // mp_solid_players 0
  assert.equal(peersFrom([players[2]], 3), null);
  assert.equal(peersFrom(undefined, 3), null);
});

test("reset (respawn, teleport) forgets the others' places until the next snapshot", () => {
  const pr = createPredictor({ step() {} });
  pr.setPeers([{ pos: [0, 0, 0], h: H, lo: true }]);
  pr.reset();
  assert.equal(pr.peers, null); // a round restart moved everyone: the old snapshot would push us out of ghosts
});

test("the replay collides with the newest snapshot's peers", () => {
  const seen = [];
  const pr = createPredictor({ step(_me, _inp, _dt, _t, peers) { seen.push(peers); } });
  const peers = [{ pos: [1, 0, 0], h: H, lo: false }];
  pr.push({ seq: 1, f: 1, r: 0, yaw: 0, b: 0, speed: 1 });
  pr.push({ seq: 2, f: 1, r: 0, yaw: 0, b: 0, speed: 1 });
  pr.setPeers(peers);
  const me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0 };
  pr.reconcile(me, { ack: 1, p: [0, 0, 0], v: [0, 0, 0], g: true, c: false }, 0.01);
  assert.deepEqual(seen, [peers]);
});

// A predictor over a no-op step: the replay leaves us where the server says,
// so a correction is exactly (our position before) - (server position).
function rig() {
  const pr = createPredictor({ step() {} });
  const fired = [];
  pr.onResync = (r) => fired.push(r);
  const me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0 };
  let seq = 0;
  // Predict one command to `at`, then have the server ack it at `srv`.
  const round = (at, srv, opts = {}) => {
    const c = { seq: ++seq, f: 0, r: 0, yaw: 0, b: 0, speed: 1 };
    pr.push(c); me.pos = [...at]; c.pos = [...at];
    pr.reconcile(me, { ack: seq, p: [...srv], v: [0, 0, 0], g: true, c: false }, 0.01, opts);
  };
  return { pr, me, round, fired };
}

test("the smoothing offset eases out: a 0.3 m correction is under 5 cm within 150 ms of frames", () => {
  const { pr, round, fired } = rig();
  round([0.3, 0, 0], [0, 0, 0], { now: 0 });
  assert.ok(Math.abs(pr.error[0] - 0.3) < 1e-9); // drawn where we were: no visible jump
  for (let t = 1; t <= 9; t++) pr.decay(1 / 60, true, t * 16.7);
  assert.ok(Math.hypot(...pr.error) < 0.05, `offset ${pr.error[0]}`);
  assert.equal(fired.length, 0);
  assert.equal(pr.stats.resyncs, 0);
});

test("not playing a body (dead, spectating, observing): the offset is dropped, nothing re-syncs", () => {
  const { pr, round, fired } = rig();
  round([0.3, 0, 0], [0, 0, 0], { now: 0, watch: false });
  pr.decay(1 / 60, false, 10);
  assert.deepEqual(pr.error, [0, 0, 0]);
  round([0.9, 0, 0], [0, 0, 0], { now: 20, watch: false }); // big, but not watched
  assert.equal(fired.length, 0);
});

test("re-sync: a correction of 0.5 m or more snaps (no offset) and is counted", () => {
  const { pr, round, fired } = rig();
  round([0.6, 0, 0], [0, 0, 0], { now: 0 });
  assert.deepEqual(pr.error, [0, 0, 0]);
  assert.equal(pr.stats.resyncs, 1);
  assert.deepEqual(fired, [{ why: "correction", size: 0.6 }]);
});

test("re-sync: small corrections that keep coming and are never eased out (no decay) are dropped within 300 ms", () => {
  // The bug: main.js never called decay(), so every small collision correction
  // stacked onto the camera for good (operator: 1-2 m off after pushing a moving player).
  const { pr, me, round, fired } = rig();
  let t = 0, at = null, above = null;
  for (; t <= 400 && !fired.length; t += 16) {
    round([me.pos[0] + 0.02, 0, 0], [me.pos[0], 0, 0], { now: t });
    if (above === null && Math.hypot(...pr.error) > 0.05) above = t;
    if (fired.length) at = t;
  }
  assert.equal(fired.length, 1, `offset ${pr.error[0]} at ${t} ms`);
  assert.ok(at - above <= 320, `fired ${at - above} ms after the offset passed 5 cm`);
  assert.equal(fired[0].why, "stuck");
  assert.deepEqual(pr.error, [0, 0, 0]);
});

test("re-sync: small offsets piling up to 0.5 m snap at once", () => {
  const { pr, me, round, fired } = rig();
  for (let i = 0; i < 4; i++) round([me.pos[0] + 0.15, 0, 0], [me.pos[0], 0, 0], { now: i });
  assert.equal(fired.length, 1);
  assert.ok(["offset", "drawn"].includes(fired[0].why), fired[0].why);
  assert.deepEqual(pr.error, [0, 0, 0]);
});

test("re-sync: drawn 0.5 m off the server at the acked command (prediction exact, offset left over) snaps", () => {
  const { pr, round, fired } = rig();
  round([0.4, 0, 0], [0, 0, 0], { now: 0 }); // offset 0.4
  round([1, 0, 0], [0.85, 0, 0], { now: 5 }); // drawn at 1.4 (pushed with offset 0.4) vs server 0.85
  assert.equal(fired.length, 1);
  assert.equal(fired[0].why, "drawn");
  assert.deepEqual(pr.error, [0, 0, 0]);
});

test("a teleport (server move) snaps without counting as a re-sync", () => {
  const { pr, me, fired } = rig();
  pr.push({ seq: 1, f: 0, r: 0, yaw: 0, b: 0, speed: 1, pos: [0, 0, 0] });
  me.pos = [0, 0, 0];
  pr.moved(me, { ack: 1, p: [30, 0, 0], v: [0, 0, 0], g: true, c: false }, 0.01);
  assert.deepEqual(Array.from(me.pos), [30, 0, 0]);
  assert.deepEqual(pr.error, [0, 0, 0]);
  assert.equal(fired.length, 0);
});

test("normal play: tiny corrections, eased out every frame, never re-sync", () => {
  const { pr, me, round, fired } = rig();
  let t = 0;
  for (let i = 0; i < 300; i++, t += 16) {
    if (i % 2 === 0) round([me.pos[0] + 0.004, 0, 0], [me.pos[0], 0, 0], { now: t });
    pr.decay(0.016, true, t + 8);
  }
  assert.equal(fired.length, 0);
  assert.ok(Math.hypot(...pr.error) < 0.05);
});

test("re-sync: one desync re-syncs once (commands drawn before the snap don't count it again when acked)", () => {
  const { pr, me, fired } = rig();
  const srv = (ack, p) => pr.reconcile(me, { ack, p, v: [0, 0, 0], g: true, c: false }, 0.01, { now: ack });
  // Three commands predicted 1 m off (the body was knocked aside), then the server acks them one by one.
  for (let s = 1; s <= 3; s++) { const c = { seq: s, f: 0, r: 0, yaw: 0, b: 0, speed: 1 }; pr.push(c); me.pos = [1, 0, 0]; c.pos = [1, 0, 0]; }
  srv(1, [0, 0, 0]);
  srv(2, [0, 0, 0]);
  srv(3, [0, 0, 0]);
  assert.equal(fired.length, 1, JSON.stringify(fired));
  // A command predicted after the snap that is off again is a new desync.
  const c = { seq: 4, f: 0, r: 0, yaw: 0, b: 0, speed: 1 }; pr.push(c); me.pos = [0.8, 0, 0]; c.pos = [0.8, 0, 0];
  srv(4, [0, 0, 0]);
  assert.equal(fired.length, 2);
});

test("peersAt: the remotes as drawn at a command's view tick (= the server's History.At), alive and not spectating", () => {
  const r = createRemotes();
  const pl = (x, c) => [
    { id: 2, p: [x, 0, 0], c, team: "vibe", hp: 100 },
    { id: 4, p: [5, 0, 0], team: "spec" },
    { id: 7, p: [0, 0, x], team: "artisan", hp: 0 }, // a target-practice bot: no HP, still solid
  ];
  r.ingest({ tick: 30, players: pl(0, false) }, 3, 1000);
  r.ingest({ tick: 33, players: pl(0.3, true) }, 3, 1030);
  assert.deepEqual(peersAt(r.sampleAt(31.5), 3), [{ pos: [0.15, 0, 0], h: H_CROUCH, lo: true, core: false, drawn: true, g: 0 }, { pos: [0, 0, 0.15], h: H, lo: false, core: false, drawn: true, g: 0 }]);
  assert.deepEqual(peersAt(r.sampleAt(40), 3)[0].pos, [0.3, 0, 0]); // past the newest: held there
  // With the newest snapshot's peers: each drawn hull is followed by its core where it is now.
  const newest = [{ id: 2, pos: [3, 0, 0], h: H_CROUCH, lo: true }];
  assert.deepEqual(peersAt(r.sampleAt(31.5), 3, true, newest), [
    { pos: [0.15, 0, 0], h: H_CROUCH, lo: true, core: false, drawn: true, g: 0 }, { pos: [3, 0, 0], h: H_CROUCH, lo: true, core: true, g: 0 },
    { pos: [0, 0, 0.15], h: H, lo: false, core: false, drawn: true, g: 0 },
  ]);
  // Not a body at t (spectating, dead): no hull there; a body now: its core.
  const r2 = createRemotes();
  r2.ingest({ tick: 30, players: [{ id: 2, p: [0, 0, 0], team: "spec" }] }, 3, 1000);
  r2.ingest({ tick: 33, players: [{ id: 2, p: [0, 0, 0], team: "spec" }] }, 3, 1030);
  assert.deepEqual(peersAt(r2.sampleAt(31), 3, true, [{ id: 2, pos: [5, 0, 5], h: H, lo: true }]), [{ pos: [5, 0, 5], h: H, lo: true, core: true, g: 0 }]);
  assert.equal(peersAt(r.sampleAt(31), 3, false), null); // mp_solid_players 0
});

test("a replay collides each command with the peers it was predicted with (drawn at its vt), else the newest snapshot's", () => {
  const seen = [];
  const pr = createPredictor({ step(_me, _inp, _dt, _t, peers) { seen.push(peers); } });
  const drawn = [{ pos: [2, 0, 0], h: H, lo: false }], newest = [{ pos: [1, 0, 0], h: H, lo: false }];
  pr.push({ seq: 1, f: 1, r: 0, yaw: 0, b: 0, speed: 1, peers: drawn });
  pr.push({ seq: 2, f: 1, r: 0, yaw: 0, b: 0, speed: 1, peers: drawn });
  pr.push({ seq: 3, f: 1, r: 0, yaw: 0, b: 0, speed: 1 });
  pr.setPeers(newest);
  const me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0 };
  pr.reconcile(me, { ack: 1, p: [0, 0, 0], v: [0, 0, 0], g: true, c: false }, 0.01);
  assert.deepEqual(seen, [drawn, newest]);
});

// Driving at speed: a correction of metres (commands lost, a hit's knock) is
// eased out quickly instead of snapping the view back (the stunt car's
// "rubber band"); standing still it snaps at SNAP_M as on foot.
test("driving: a correction is eased out up to what the car covers in 0.15 s, gone within ~200 ms", async () => {
  const { snapSize, SNAP_M } = await import("./predict.js");
  const pr = createPredictor({ step() {}, drive() {} });
  const fired = [];
  pr.onResync = (r) => fired.push(r);
  const cb = (p, v) => ({ k: "buggy", p, v, y: 0, yv: 0, pt: 0, rl: 0, st: 0, g: true, wc: 15, wz: [0.5, 0.5, 0.5, 0.5], hp: 100 });
  const me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, car: 1, carState: { vel: [0, 0, -25] } };
  assert.equal(snapSize(me), 3.75);
  assert.equal(snapSize({ car: 0 }), SNAP_M);
  assert.equal(snapSize({ car: 1, carState: { vel: [0, 0, 1] } }), SNAP_M); // slow: as on foot
  assert.equal(snapSize({ car: 1, carState: { vel: [0, 0, 90] } }), 5);
  const c = { seq: 1, f: 1, r: 0, yaw: 0, b: 0, speed: 1 };
  pr.push(c); me.pos = [0, 0, -2]; c.pos = [0, 0, -2];
  pr.reconcile(me, { ack: 1, p: [0, 0, 0], v: [0, 0, 0], g: true, c: true, car: 1, cb: cb([0, 0, 0], [0, 0, -25]) }, 0.01, { now: 0 });
  assert.equal(fired.length, 0, JSON.stringify(fired));
  assert.ok(Math.abs(pr.error[2] + 2) < 1e-9); // drawn where it was: no jump
  for (let t = 1; t <= 13; t++) pr.decay(1 / 60, true, t * 16.7);
  assert.ok(Math.hypot(...pr.error) < 0.05, `offset ${pr.error[2]}`);
  assert.equal(fired.length, 0);
  // Stopped: 0.6 m snaps as on foot.
  const c2 = { seq: 2, f: 0, r: 0, yaw: 0, b: 0, speed: 1 };
  pr.push(c2); me.pos = [0, 0, 0.6]; c2.pos = [0, 0, 0.6];
  pr.reconcile(me, { ack: 2, p: [0, 0, 0], v: [0, 0, 0], g: true, c: true, car: 1, cb: cb([0, 0, 0], [0, 0, 0]) }, 0.01, { now: 300 });
  assert.equal(fired.length, 1);
});

// A deterministic fake world: each command moves the body by its f along x (+ a little
// that depends on where it is, so a different start gives a different path); steps counted.
function counting() {
  let steps = 0;
  const phys = { step(me, inp, dt) { steps++; me.pos = [me.pos[0] + inp.f * dt + me.pos[0] * 1e-3, me.pos[1], me.pos[2]]; me.vel = [inp.f, 0, 0]; me.onGround = true; return { jumped: false, landed: 0, steps: 0, splash: 0 }; } };
  return { phys, steps: () => steps };
}
// What every self-snapshot sets besides the body (adopt): a body in play has them all.
const ADOPTED0 = { grav: 0, boots: false, energy: 0, noclip: false, hook: { on: false, at: [0, 0, 0], n: [0, 0, 0], lo: [0, 0, 0], hi: [0, 0, 0], flip: false, rope: 0, mover: 0, u: 0, local: [0, 0, 0] }, ride: 0, seat: 0, boat: null, deck: null, car: 0, cl: false, carState: null, carType: "" };
const mv = (phys, me, c) => moveCmd(phys, me, c, { ...moveInput(c, 0, me), speed: c.speed }, 0, 0.01);
const snap = (ack, me) => ({ ack, p: [...me.pos], v: [...me.vel], g: true, c: false });

test("reconcile: the server agreeing exactly with what we predicted for the acked command replays nothing; the result is the replay's, bit for bit (tk_e6e1b1f1)", async () => {
  const { createPredictor: mk } = await import("./predict.js");
  const run = (skip) => {
    const w = counting(), pr = mk(w.phys), me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, onGround: true, crouched: false, h: H, ...ADOPTED0 };
    const srv = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, onGround: true, crouched: false, h: H, ...ADOPTED0 }; // the server: the same world, the same commands
    const sw = counting();
    const cmds = [];
    for (let seq = 1; seq <= 12; seq++) {
      const c = { seq, f: 1 + (seq % 3), r: 0, yaw: 0, b: 0, speed: 1 };
      pr.push(c); mv(w.phys, me, c); c.pos = [...me.pos];
      if (skip) pr.predicted(c, me);
      cmds.push(c);
      if (seq % 4 === 0) { // a snapshot acking 2 commands behind
        for (const k of cmds.splice(0, cmds.length - 2)) mv(sw.phys, srv, k);
        pr.reconcile(me, snap(seq - 2, { pos: srv.pos, vel: srv.vel }), 0.01);
      }
    }
    return { pos: me.pos, steps: w.steps(), stats: pr.stats };
  };
  const a = run(false), b = run(true);
  assert.deepEqual(b.pos, a.pos, "the same place, bit for bit");
  assert.ok(Object.is(b.pos[0], a.pos[0]));
  assert.equal(b.stats.replays, 0, "nothing replayed");
  assert.equal(b.stats.skips, 3);
  assert.equal(a.stats.replays, 6, "without the records: every pending command, every snapshot");
  assert.ok(b.steps < a.steps);
});

test("reconcile: a server state off by the least bit replays (the correction applies); a changed tick base replays", async () => {
  const w = counting(), pr = createPredictor(w.phys), me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, onGround: true, crouched: false, h: H, ...ADOPTED0 };
  for (let seq = 1; seq <= 3; seq++) { const c = { seq, f: 1, r: 0, yaw: 0, b: 0, speed: 1 }; pr.push(c); mv(w.phys, me, c); c.pos = [...me.pos]; pr.predicted(c, me); }
  const off = { pos: [0.01 + 1e-17 + Number.EPSILON, 0, 0], vel: [1, 0, 0] };
  pr.reconcile(me, snap(1, off), 0.01);
  assert.equal(pr.stats.skips, 0);
  assert.equal(pr.stats.replays, 2);
  // -0 is not 0 (atan2 tells them apart): a replay.
  const pr2 = createPredictor(counting().phys), me2 = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, onGround: true, crouched: false, h: H, ...ADOPTED0 };
  const c = { seq: 1, f: 0, r: 0, yaw: 0, b: 0, speed: 1 }; pr2.push(c); pr2.push({ seq: 2, f: 0, r: 0, yaw: 0, b: 0, speed: 1 }); pr2.predicted(c, me2);
  pr2.reconcile(me2, { ack: 1, p: [-0, 0, 0], v: [0, 0, 0], g: true, c: false }, 0.01);
  assert.equal(pr2.stats.skips, 0);
  // The command clock rebased: on a map with movers a replay on the new one (a command's
  // time places them); without movers the steps are the same: none.
  for (const movers of [true, false]) {
    const w3 = counting(); w3.phys.hasMovers = () => movers;
    const pr3 = createPredictor(w3.phys), me3 = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, onGround: true, crouched: false, h: H, ...ADOPTED0 };
    const c3 = { seq: 1, f: 0, r: 0, yaw: 0, b: 0, speed: 1 }; pr3.push(c3); pr3.push({ seq: 2, f: 0, r: 0, yaw: 0, b: 0, speed: 1 }); pr3.predicted(c3, me3);
    pr3.reconcile(me3, { ack: 1, p: [0, 0, 0], v: [0, 0, 0], g: true, c: false, tb: 7 }, 0.01);
    assert.equal(pr3.stats.skips, movers ? 0 : 1, `movers ${movers}`);
  }
});

test("reconcile: a snapshot acking what the last one did, with the same state, replays nothing (the client sent nothing new: a slow frame); a different one replays", () => {
  const w = counting(), pr = createPredictor(w.phys), me = { pos: [0, 0, 0], vel: [0, 0, 0], yaw: 0, pitch: 0, onGround: true, crouched: false, h: H, ...ADOPTED0 };
  for (let seq = 1; seq <= 4; seq++) { const c = { seq, f: 1, r: 0, yaw: 0, b: 0, speed: 1 }; pr.push(c); mv(w.phys, me, c); c.pos = [...me.pos]; pr.predicted(c, me); }
  const s1 = { ...snap(2, { pos: [0.02, 0, 0], vel: [1, 0, 0] }) }; // not what we predicted: a replay
  pr.reconcile(me, s1, 0.01);
  const at = [...me.pos], r0 = pr.stats.replays;
  assert.equal(r0, 2);
  pr.reconcile(me, { ...s1 }, 0.01); // the same ack, the same state: we already have its replay
  assert.equal(pr.stats.replays, r0);
  assert.deepEqual(me.pos, at);
  pr.reconcile(me, { ...s1, p: [0.03, 0, 0] }, 0.01); // the same ack, another state: replayed from it
  assert.equal(pr.stats.replays, r0 + 2);
});
