import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createCars, carHud, leaveRefused, carFields, carSpec, simCar, CAR_TYPES, carFxOf, carAt, seatGaps, seatGapProbe, CAR_TELEPORT_SPEED } from "./cars.js";
import { createRemotes, EXTRAP_MS } from "../engine/net.js";
import { carParts, unpackComp, CAR_LOOK, newCarAnim, stepCarAnim, damageParts, damageStage, charred, FX_BOOST, FX_THROTTLE, FX_SLIP, FX_BRAKE } from "../assets/models/car.js";
import { createPredictor, adoptCar } from "./predict.js";
import { stepLocal, leaveCar } from "./localsim.js";
import { createPhysics, newBody } from "../engine/physics.js";
import { CarBoardReach } from "./shared.gen.js";
import { CarSeatWorld, NewCar } from "../engine/sim.gen.js";
import { BTN } from "../engine/cmd.js";

const kart = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/lab_kart.json", import.meta.url)));
const EAST = -Math.PI / 2;
// A car as the snapshot carries it (internal/game cars.go Car).
const snapCar = (id, k, p, extra = {}) => ({ id, k, p, y: EAST, pt: 0, rl: 0, v: [0, 0, 0], f: 0, st: 0, wc: 15, wz: 0x80808080, hp: carSpec(k)?.hp ?? 1, mhp: carSpec(k)?.hp ?? 1, ...extra });
// Our car as the self-snapshot carries it (cars.go carExact).
const cb = (k, p, extra = {}) => ({ k, p, v: [0, 0, 0], y: EAST, yv: 0, pt: 0, rl: 0, st: 0, g: true, wc: 15, wz: [0.5, 0.5, 0.5, 0.5], hp: carSpec(k).hp, ...extra });

test("the four types, each with a look; the map's cars on lab_kart", () => {
  assert.deepEqual(CAR_TYPES.map((c) => c.id), ["buggy", "racecar", "tank", "hovercraft"]);
  for (const c of CAR_TYPES) assert.ok(CAR_LOOK[c.id], c.id);
  assert.equal(carSpec("bus"), null);
  assert.deepEqual(kart.cars.map((c) => c.type), ["buggy", "racecar", "tank", "hovercraft"]);
});

test("the car models: animated from the replicated state; every part a finite box", () => {
  assert.deepEqual(unpackComp(0xff00ff80).map((v) => Math.round(v * 255)), [128, 255, 0, 255]);
  assert.deepEqual(unpackComp([0.1, 0.2, 0.3, 0.4]), [0.1, 0.2, 0.3, 0.4]);
  const parts = (id, s = {}) => carParts({ spec: carSpec(id), pos: [0, 0, 0], ...s });
  const differ = (a, b) => a.length !== b.length || a.some((p, i) => p.m.some((v, k) => Math.abs(v - b[i].m[k]) > 1e-6));
  for (const id of ["buggy", "racecar", "tank", "hovercraft"]) {
    assert.ok(parts(id).length >= 15, `${id}: a real model`);
    for (const p of parts(id, { pos: [1, 2, 3], fwd: 5, time: 2, steer: 0.4, comp: [0.2, 0.9, 0.5, 0.1], anim: stepCarAnim(newCarAnim(), { spec: carSpec(id), fwd: 9, yawVel: 1, vel: [0, 0, -9], fx: FX_BOOST | FX_THROTTLE }, 0.05), aim: 1 }))
      assert.ok(p.m.every(Number.isFinite) && p.color.length === 3, id);
  }
  // Steering turns the racecar's front wheels; the suspension moves the body.
  assert.ok(differ(parts("racecar", { steer: 1 }), parts("racecar")), "steering shows");
  assert.ok(differ(parts("racecar", { comp: [1, 1, 0, 0] }), parts("racecar", { comp: [0.5, 0.5, 0.5, 0.5] })), "the body pitches over the wheels");
  // The wheels spin by the accumulated phase (not the clock times the speed: no jumps when the speed changes).
  const a = newCarAnim();
  stepCarAnim(a, { spec: carSpec("racecar"), fwd: 10 }, 0.05);
  const w1 = a.wheel;
  stepCarAnim(a, { spec: carSpec("racecar"), fwd: 0 }, 0.05);
  assert.ok(w1 > 0 && a.wheel === w1, "stopped: the wheels stay where they are");
  assert.ok(differ(parts("racecar", { anim: a }), parts("racecar")), "the spin shows");
  // A tank turning left on the spot (yaw growing): the right track forward, the left one back.
  const t = stepCarAnim(newCarAnim(), { spec: carSpec("tank"), fwd: 0, yawVel: 1 }, 0.1);
  assert.ok(t.trackL < 0 && t.trackR > 0, `${t.trackL} ${t.trackR}`);
  // The buggy's casters trail the way it slides; the tank's turret follows the driver's aim.
  const c = stepCarAnim(newCarAnim(), { spec: carSpec("buggy"), fwd: 5, vel: [5, 0, -5], yaw: 0 }, 0.1);
  assert.ok(c.swivel > 0.1, `${c.swivel}`);
  assert.ok(differ(parts("tank", { aim: 1.2 }), parts("tank", { aim: 0 })), "the turret turns");
  // Flames: none idling, long boosting.
  const idle = parts("racecar"), boost = parts("racecar", { anim: stepCarAnim(newCarAnim(), { spec: carSpec("racecar"), fx: FX_BOOST }, 0.1) });
  assert.ok(boost.length > idle.length, "boost flames");
});

test("carFxOf: our car's looks bits (= server carFx)", () => {
  assert.equal(carFxOf({ boost: 1, slip: 0 }, 1, 0), FX_THROTTLE);
  assert.equal(carFxOf({ boost: 1, slip: 0 }, 0, BTN.BOOST), FX_BOOST | FX_THROTTLE);
  assert.equal(carFxOf({ boost: 0, slip: 1 }, -1, BTN.BOOST), FX_SLIP | FX_BRAKE);
  assert.equal(carFxOf({ boost: 0, slip: 0 }, 0, BTN.JUMP), FX_BRAKE);
});

test("createCars: on the remotes' clock, the other cars' discs, ours drawn where we predict it", () => {
  let tick = 0;
  const cars = createCars({ clock: () => tick });
  cars.ingest([snapCar(1, "buggy", [0, 0, 0], { v: [10, 0, 0] }), snapCar(2, "tank", [10, 0, 0]), snapCar(3, "bus", [0, 0, 0])], 1000, 100);
  cars.ingest([snapCar(1, "buggy", [0.3, 0, 0], { v: [10, 0, 0] }), snapCar(2, "tank", [10, 0, 0]), snapCar(3, "bus", [0, 0, 0])], 1030, 103);
  tick = 101.5;
  assert.deepEqual(cars.drawnPos(cars.list[0], 1), [0.15, 0, 0], "between the snapshots around the tick drawn");
  tick = 50;
  assert.deepEqual(cars.drawnPos(cars.list[0], 2), [0, 0, 0], "before the oldest: the oldest");
  tick = 104;
  assert.ok(Math.abs(cars.drawnPos(cars.list[0], 3)[0] - 0.4) < 1e-12, "past the newest: run on by its velocity");
  tick = 1000;
  assert.ok(Math.abs(cars.drawnPos(cars.list[0], 4)[0] - (0.3 + 10 * EXTRAP_MS / 1000)) < 1e-12, "for at most EXTRAP_MS, then held");
  assert.deepEqual(createCars().drawnAt(0), [], "no snapshot: no cars");
  assert.equal(cars.discs(1).length, 3, "the tank's three discs (not ours, not an unknown type)");
  assert.equal(cars.discs(2).length, 3);
  const own = { id: 1, fwd: 3, car: { ...NewCar(carSpec("buggy"), [50, 0, 0], 0) } };
  const solids = cars.solids(1, 1000, own);
  assert.ok(solids.length > 10);
  assert.ok(solids.some((s) => Math.abs(s.m[12] - 50) < 3), "ours at its predicted place");
  cars.ingest(null, 0);
  assert.equal(cars.discs(), null);
});

test("discs and discsAt carry each car's velocity (contact on relative velocity), lerped at vt as the server's History.CarsAt", () => {
  const cars = createCars({ clock: () => 0 });
  cars.ingest([snapCar(1, "buggy", [0, 0, 0], { v: [10, 0, 0] }), snapCar(2, "tank", [10, 0, 0])], 1000, 100);
  cars.ingest([snapCar(1, "buggy", [0.15, 0, 0], { v: [20, 0, 4] }), snapCar(2, "tank", [10, 0, 0])], 1030, 103);
  const at = cars.discsAt(101.5, 2);
  assert.equal(at.length, 3);
  for (const d of at) { assert.equal(d.vx, 15); assert.equal(d.vz, 2); } // 10 + (20 - 10) * 0.5 (internal/game TestCarsAtCarriesVelocity: the same numbers)
  for (const d of cars.discs(2)) { assert.equal(d.vx, 20); assert.equal(d.vz, 4); } // the newest snapshot's
  for (const d of cars.discs(1)) { assert.equal(d.vx, 0); assert.equal(d.vz, 0); } // a car standing (no v: still)
});

test("carAt: the pose between two snapshots (yaw the short way, the suspension per wheel), the newer's fields; a teleport snaps; a driver getting in or out is boarding", () => {
  const a = snapCar(1, "buggy", [0, 0, 0], { y: Math.PI - 0.1, st: -1, wz: 0x00000000, hp: 50 });
  const b = snapCar(1, "buggy", [0.6, 0.3, 0], { y: -Math.PI + 0.1, st: 1, wz: 0xffffffff, hp: 40 });
  const c = carAt([{ tick: 10, c: a }, { tick: 13, c: b }], 11.5);
  assert.deepEqual(c.p, [0.3, 0.15, 0]);
  assert.ok(Math.abs(Math.abs(c.y) - Math.PI) < 1e-12, `yaw the short way round: ${c.y}`);
  assert.equal(c.st, 0);
  assert.deepEqual(c.wz, [0.5, 0.5, 0.5, 0.5]);
  assert.equal(c.hp, 40, "the rest: the newer snapshot's");
  assert.equal(c.boarding, undefined);
  const far = snapCar(1, "buggy", [3 * CAR_TELEPORT_SPEED + 0.1, 0, 0]);
  assert.equal(carAt([{ tick: 10, c: a }, { tick: 13, c: far }], 11), far, "put home / car_set: no sliding across the map");
  assert.equal(carAt([{ tick: 10, c: a }, { tick: 13, c: { ...b, d: 4 } }], 11).boarding, true);
  assert.equal(carAt([{ tick: 10, c: a }], 5), a);
  assert.equal(carAt([{ tick: 10, c: a }, { tick: 13, c: b }, { tick: 16, c: a }], 14).p[0], 0.4, "the pair around t");
});

// The operator's bug: watching others race, seated drivers sat behind their
// seats and wobbled with the speed. The car was run ahead of the newest
// snapshot by its velocity while its driver (an ordinary remote) was drawn
// interpolated a little in the past: the car led its driver by the speed x
// (the interpolation delay + the time since the snapshot), a saw-tooth.
test("a seated remote is drawn exactly in its car's seat as drawn, at any moment between snapshots, at speed and turning", () => {
  const spec = carSpec("racecar"), id = 7;
  const remotes = createRemotes();
  remotes.pinDelay(30);
  const cars = createCars({ clock: (now) => remotes.drawTick(now) });
  // the car round a 40 m circle at 28 m/s, banked; a full snapshot (cars) every 3 ticks, the players every tick
  const pose = (tick) => { const a = tick * 0.007; return { pos: [40 * Math.sin(a), 0.2 + 0.1 * Math.sin(a * 3), 40 * Math.cos(a)], yaw: a - Math.PI / 2, pitch: 0.05 * Math.sin(a * 2), roll: 0.08, q: [0, 0, 0, 0] }; };
  const wire = (tick) => { const q = pose(tick); return snapCar(1, "racecar", q.pos, { y: q.yaw, pt: q.pitch, rl: q.roll, v: [28 * Math.cos(tick * 0.007), 0, -28 * Math.sin(tick * 0.007)], d: id }); };
  let worst = 0, worstOld = 0, n = 0;
  for (let tick = 0; tick <= 120; tick++) {
    const now = 1000 + tick * 10, seat = CarSeatWorld(spec, pose(tick));
    remotes.ingest({ tick, players: [{ id, name: "bot", team: "vibe", p: seat, yaw: 0, pitch: 0, c: true }] }, 1, now);
    if (tick % 3 === 0) cars.ingest([wire(tick)], now, tick);
    if (tick < 20) continue;
    for (const dt of [0, 2.5, 4.1, 6.6, 9.9]) { // frames between the snapshots
      const drawnCars = cars.drawnAt(now + dt), car = drawnCars[0];
      const before = remotes.sample(now + dt).find((r) => r.id === id);
      const players = cars.seat(remotes.sample(now + dt), now + dt);
      const drawn = [{ k: "racecar", d: id, pos: car.p, yaw: car.y, pitch: car.pt, roll: car.rl, speed: 28 }];
      worst = Math.max(worst, seatGaps(drawn, players)[0].gap);
      worstOld = Math.max(worstOld, seatGaps(drawn, [before])[0].gap);
      n++;
    }
  }
  assert.ok(n > 400);
  assert.equal(worst, 0, "in the seat");
  // On one clock the driver's own interpolation is near (the snapshots agree), not exact: a
  // straight line between seats on a curve (the car turns and banks between them).
  assert.ok(worstOld > 0 && worstOld < 0.01, `the driver's own interpolation: ${worstOld} m off the seat`);
  const acc = { n: 0, max: 0, sum: 0, maxSpeed: 0 };
  seatGapProbe(acc, [{ k: "racecar", d: id, pos: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, speed: 28 }, { k: "racecar", d: id, pos: [0, 0, 0], yaw: 0, pitch: 0, roll: 0, speed: 1 }], [{ id, p: [1, 0, 0] }]);
  assert.equal(acc.n, 1, "the slow one not counted");
  assert.ok(acc.max > 0.5);
});

test("seat: not a remote getting in or out between the snapshots, nor a dead one, nor without a car", () => {
  let tick = 0;
  const cars = createCars({ clock: () => tick });
  cars.ingest([snapCar(1, "buggy", [0, 0, 0])], 0, 0);
  cars.ingest([snapCar(1, "buggy", [0.1, 0, 0], { d: 5 }), snapCar(2, "buggy", [9, 0, 0], { d: 6 })], 30, 3);
  tick = 1.5;
  const ps = cars.seat([{ id: 5, p: [7, 7, 7] }, { id: 6, p: [8, 8, 8], dead: true }, { id: 9, p: [1, 1, 1] }], 1);
  assert.deepEqual(ps.map((r) => r.p), [[7, 7, 7], [8, 8, 8], [1, 1, 1]]);
  tick = 3;
  assert.notDeepEqual(cars.seat([{ id: 5, p: [7, 7, 7] }], 2)[0].p, [7, 7, 7], "seated from the snapshot it is in");
  cars.ingest([snapCar(1, "buggy", [0, 0, 0])], 40, 2); // reordered: history only
  assert.equal(cars.list[0].d, 5);
  cars.ingest([snapCar(1, "buggy", [0, 0, 0])], 50, 99999); // a new server
  cars.ingest([snapCar(1, "buggy", [0, 0, 0])], 60, 5);
  assert.equal(cars.list[0].d, undefined);
  cars.clear();
  assert.deepEqual(cars.list, []);
  const plain = createCars();
  plain.ingest([snapCar(1, "buggy", [0, 0, 0], { d: 5 })], 0);
  assert.equal(plain.drawnAt(0), plain.list, "no clock: the snapshot's cars as they are");
});

test("the HUD: driving shows the speed in km/h and the car's HP; near a free car on foot, E", () => {
  const me = newBody([0, 0, 0]);
  assert.equal(carHud(null, []), null);
  assert.equal(carHud(me, [snapCar(1, "buggy", [10, 0, 0])], CarBoardReach), null);
  assert.deepEqual(carHud(me, [snapCar(1, "buggy", [2, 0, 0])], CarBoardReach), { role: "near", name: "Intern Buggy" });
  assert.equal(carHud(me, [snapCar(1, "buggy", [2, 0, 0], { d: 7 })], CarBoardReach), null, "someone drives it");
  Object.assign(me, { car: 2, carType: "tank", carState: simCar(cb("tank", [0, 0, 0], { v: [10, 0, 0], hp: 99 })) });
  assert.deepEqual(carHud(me, [], CarBoardReach), { role: "driver", name: "Legacy Tank", kmh: 36, hp: 99, maxHP: 250, front: null, rear: null, boost: 0, slip: false });
  // The equipment (the server's: me.carGear from the self-snapshot), the boost tank, slipping.
  me.carGear = { fi: "rollback_rockets", ri: "tech_debt", fn: 3, rn: 0, mhp: 375 };
  Object.assign(me.carState, { boost: 2.04, slip: 1 });
  assert.deepEqual(carHud(me, [], CarBoardReach), { role: "driver", name: "Legacy Tank", kmh: 36, hp: 99, maxHP: 375,
    front: { id: "rollback_rockets", name: "Rollback Rockets", n: 3, kind: "rocket" }, rear: { id: "tech_debt", name: "Tech Debt", n: 0, kind: "mine" }, boost: 2, slip: true });
  assert.equal(carHud(me, [], CarBoardReach, [{ min: [-1, -1, -1], max: [1, 4, 1] }]).pit, true, "in the pit lane: repairing");
  assert.equal(carHud(me, [], CarBoardReach, [{ min: [5, -1, -1], max: [9, 4, 1] }]).pit, undefined);
  assert.equal(carHud(me, [snapCar(2, "tank", [0, 0, 0], { sh: true })], CarBoardReach).shield, true, "a Code Freeze on our car");
  assert.equal(carHud(me, [snapCar(2, "tank", [0, 0, 0]), snapCar(3, "tank", [9, 0, 0], { sh: true })], CarBoardReach).shield, undefined, "on someone else's");
  assert.equal(carHud(me, [], CarBoardReach).locked, undefined, "free to get out");
  me.cl = true;
  assert.equal(carHud(me, [], CarBoardReach).locked, true, "a race is on: OUT greys");
  me.cl = false;
  me.dead = true;
  assert.equal(carHud(me, [], CarBoardReach), null);
  assert.deepEqual(carFields({ car: 0 }), {});
  assert.deepEqual(Object.keys(carFields(me)), ["car", "carPos", "carVel", "carYaw", "carGround", "carWet", "carHP", "carBoost"]);
});

test("a driver's replay drives the car with the pending commands (as the server), and an E press in them gets out on its roof", () => {
  const phys = createPhysics();
  phys.setMap(kart);
  const pr = createPredictor(phys);
  const me = newBody([-60, 0, 24]);
  for (let seq = 1; seq <= 50; seq++) pr.push({ seq, f: 1, r: 0, b: 0, yaw: EAST, pitch: 0, speed: 1 });
  pr.reconcile(me, { ack: 0, p: [-60, 0.35, 24], v: [0, 0, 0], g: true, c: true, car: 1, cb: cb("buggy", [-60, 0, 24]) }, 0.01, { watch: false });
  assert.equal(me.car, 1);
  assert.ok(me.carState.pos[0] > -59, "the car moved ahead");
  assert.deepEqual(me.pos, CarSeatWorld(carSpec("buggy"), me.carState));
  assert.equal(me.crouched, true);
  pr.push({ seq: 51, f: 0, r: 0, b: BTN.USE, yaw: EAST, pitch: 0, speed: 1 });
  const c = me.carState;
  pr.reconcile(me, { ack: 50, p: [...me.pos], v: [...c.vel], g: true, c: true, car: 1, cb: cb("buggy", [...c.pos], { v: [...c.vel], y: c.yaw, yv: c.yawVel, pt: c.pitch, rl: c.roll, st: c.steer, wz: [...c.comp] }) }, 0.01, { watch: false });
  assert.equal(me.car, 0, "out");
  assert.equal(me.crouched, false);
  assert.ok(me.pos[1] > 1, "on its roof, falling");
  adoptCar(me, { car: 3 });
  assert.equal(me.car, 0, "never a car without its state");
});

test("stepLocal: the driver drives (no walking events, the handbrake on jump); E gets out", () => {
  const phys = createPhysics();
  phys.setMap(kart);
  const me = newBody([-60, 0.35, 24]);
  Object.assign(me, { car: 1, carType: "buggy", carState: simCar(cb("buggy", [-60, 0, 24])) });
  const arsenal = { moveSpeed: () => 1, tick: () => null };
  for (let seq = 1; seq <= 100; seq++) stepLocal({ phys, arsenal, me, cmd: { seq, f: 1, r: 0, b: 0, yaw: EAST, pitch: 0 }, prevB: 0, dt: 0.01 });
  const { ev } = stepLocal({ phys, arsenal, me, cmd: { seq: 101, f: 1, r: 1, b: BTN.JUMP, yaw: EAST, pitch: 0 }, prevB: 0, dt: 0.01 });
  assert.equal(ev.jumped, false, "jump is the handbrake");
  assert.ok(me.carState.vel[0] > 10 && me.car === 1);
  stepLocal({ phys, arsenal, me, cmd: { seq: 102, f: 0, r: 0, b: BTN.USE, yaw: EAST, pitch: 0 }, prevB: 0, dt: 0.01 });
  assert.equal(me.car, 0);
  assert.equal(me.carState, null);
  Object.assign(me, { car: 1, carType: "buggy", carState: simCar(cb("buggy", [-60, 0, 24])) });
  leaveCar(phys, me);
  assert.equal(me.car, 0);
});

test("damage shows: smoke under half HP, fire under a quarter, a wreck charred and burning", () => {
  assert.deepEqual([[100, 100], [49, 100], [24, 100], [0, 100]].map(([h, m]) => damageStage(h, m)), ["ok", "smoke", "fire", "wreck"]);
  const d = (hp) => damageParts({ spec: carSpec("racecar"), pos: [0, 0, 0], yaw: 0, vel: [0, 0, -20], hp, maxHP: 80, time: 3, id: 2 });
  assert.equal(d(80).length, 0);
  assert.ok(d(30).length > 0 && d(30).every((p) => p.emit === 0), "smoke only");
  assert.ok(d(10).some((p) => p.emit === 1) && d(0).some((p) => p.emit === 1), "fire");
  for (const p of d(0)) assert.ok(p.m.every(Number.isFinite));
  const c = charred(carParts({ spec: carSpec("racecar"), pos: [0, 0, 0] }));
  assert.ok(c.every((p) => p.emit === 0 && p.color.every((v) => v < 0.25)), "burnt black");
  const cars = createCars();
  cars.ingest([snapCar(1, "racecar", [0, 0, 0], { hp: 0, mhp: 80 })], 0);
  assert.ok(cars.solids(1, 0).some((p) => p.emit === 1), "a wreck burns");
});

test("engines: one per driven car in earshot, revving with the speed; the boost's whump on its edge; quiet when wrecked, empty or far", () => {
  const started = [], heard = [];
  const engine = (sp, kind) => { const h = { kind, sp, stopped: false, update(s) { h.sp = s; }, stop() { h.stopped = true; } }; started.push(h); return h; };
  const cars = createCars({ engine, spatial: () => ({ pan: 0.2, gain: 1 }), sfx: { carBoostOn: () => heard.push("boost"), carPit: () => heard.push("pit") } });
  cars.ingest([snapCar(1, "racecar", [0, 0, 0], { d: 5, f: 46, fx: 0 }), snapCar(2, "tank", [5, 0, 0]), snapCar(3, "buggy", [200, 0, 0], { d: 6 }), snapCar(4, "buggy", [3, 0, 0], { d: 7, hp: 0 })], 0);
  cars.sound([0, 0, 0], 0);
  assert.deepEqual(started.map((h) => h.kind), ["racecar"], "only the driven car in earshot");
  assert.equal(started[0].sp.rev, 1);
  cars.ingest([snapCar(1, "racecar", [0, 0, 0], { d: 5, f: 10, fx: FX_BOOST })], 100);
  cars.sound([0, 0, 0], 100, null, true);
  assert.ok(started[0].sp.rev < 0.5 && started[0].sp.boost === 1);
  assert.deepEqual(heard, ["boost", "pit"]);
  cars.sound([0, 0, 0], 200, null, true);
  assert.deepEqual(heard, ["boost", "pit"], "the whump once; the wrench not again so soon");
  cars.sound(null, 300);
  assert.ok(started[0].stopped && cars.engines === 0, "no listener: all quiet");
});

test("a burning car lights its surroundings: over its engine deck, flickering on the server clock; a wreck brighter; none while only smoking", async () => {
  const { damageLight, CAR_FIRE_LIGHT } = await import("../assets/models/car.js");
  const spec = carSpec("racecar"), base = { spec, pos: [10, 0, 5], yaw: 0, maxHP: 80, id: 4 };
  assert.equal(damageLight({ ...base, hp: 80 }, 1), null);
  assert.equal(damageLight({ ...base, hp: 30 }, 1), null, "smoke: no fire");
  const f = damageLight({ ...base, hp: 15 }, 1), w = damageLight({ ...base, hp: 0 }, 1);
  assert.equal(f.key, "carfire:4");
  assert.ok(f.shadow && f.pos[1] > spec.size[1]);
  assert.ok(Math.abs(f.pos[2] - (5 + spec.size[2] * 0.35)) < 1e-9, "aft, at the engine");
  assert.ok(w.range > f.range && w.pos[1] > f.pos[1]);
  assert.deepEqual(damageLight({ ...base, hp: 15 }, 1), f, "the same at the same time");
  const vals = Array.from({ length: 30 }, (_, i) => damageLight({ ...base, hp: 15 }, i * 0.05).intensity);
  assert.ok(Math.max(...vals) - Math.min(...vals) > 2 && Math.max(...vals) <= CAR_FIRE_LIGHT.intensity, "flickers");
  // The cars drawn hand their fires' lights on, on the server clock (clock(now): ticks).
  let tick = 100;
  const cars = createCars({ clock: () => tick });
  cars.ingest([snapCar(1, "racecar", [0, 0, 0], { hp: 10, mhp: 80 }), snapCar(2, "tank", [10, 0, 0])], 1000, 100);
  cars.solids(0, 1000);
  assert.deepEqual(cars.fireLights.map((l) => l.key), ["carfire:1"]);
  assert.equal(cars.fireLights[0].intensity, damageLight({ spec, pos: [0, 0, 0], yaw: 0, hp: 10, maxHP: 80, id: 1 }, 1).intensity);
  tick = 133;
  cars.solids(0, 1000);
  assert.notEqual(cars.fireLights[0].intensity, damageLight({ spec, pos: [0, 0, 0], yaw: 0, hp: 10, maxHP: 80, id: 1 }, 1).intensity);
});

test("getting out refused (a race is on: me.cl): an E press seated says so; not held, not on foot, not free", () => {
  const use = BTN.USE;
  assert.equal(leaveRefused({ car: 1, cl: true }, use, 0), true, "the press");
  assert.equal(leaveRefused({ car: 1, cl: true }, use, use), false, "held: said once");
  assert.equal(leaveRefused({ car: 1, cl: false }, use, 0), false, "free: it gets out");
  assert.equal(leaveRefused({ car: 0, cl: true }, use, 0), false, "on foot");
  assert.equal(leaveRefused({ car: 1, cl: true, dead: true }, use, 0), false, "dead");
  assert.equal(leaveRefused(null, use, 0), false);
});

// The hovercraft's air rudders sit behind its fans: steering right swings their
// trailing (aft, +z) edges to the right (+x), as a real rudder's must to yaw the
// nose right; the front wheels of a car turn the other way round their middle.
test("hovercraft rudders: the trailing edge swings to the side steered", () => {
  const rudders = (steer) => carParts({ spec: carSpec("hovercraft"), pos: [0, 0, 0], steer }).filter((p) => {
    const len = (k) => Math.hypot(p.m[k], p.m[k + 1], p.m[k + 2]);
    return Math.abs(len(0) - 0.04) < 1e-6 && Math.abs(len(4) - 0.7) < 1e-6 && Math.abs(len(8) - 0.4) < 1e-6;
  });
  for (const [steer, side] of [[1, 1], [-1, -1]]) {
    const rs = rudders(steer);
    assert.equal(rs.length, 2, "two rudders");
    for (const p of rs) assert.ok(Math.sign(p.m[8]) === side, `steer ${steer}: the rudder's aft edge points ${side > 0 ? "right" : "left"} (z axis x = ${p.m[8].toFixed(3)})`);
  }
});
