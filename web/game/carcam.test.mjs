import test from "node:test";
import assert from "node:assert/strict";
import { chaseEye, convergeAim, stuntFrame, frameHeading, followView, FOLLOW_HOLD, FOLLOW_PITCH, tiltTarget, roadFramesOf, roadUpAt, unoccluded } from "./carcam.js";
import { QuatYPR, QRot } from "../engine/sim.gen.js";
import { basis } from "../engine/math.js";

const spec = { size: [1.7, 1.2, 3] };

test("the chase camera sits behind and over the car, looking where we aim", () => {
  const e = chaseEye(spec, [0, 0, 0], 0, 0); // facing -z
  assert.deepEqual(e.map((v) => Math.round(v * 100) / 100), [0, 2.3, 6.5]);
  assert.ok(chaseEye(spec, [0, 0, 0], 0, -1.4)[1] >= 0.5, "never under the car");
});

test("the shot converges on the crosshair's point: from the seat to where the camera's centre ray hits", () => {
  const cam = chaseEye(spec, [0, 0, 0], 0, 0), seat = [0, 1.5, 0.3];
  const wall = (t) => () => ({ t }); // a wall t metres down the camera's ray
  const [y, p] = convergeAim(cam, 0, 0, seat, wall(16.5)); // the point: 10 m ahead of the car, at 2.3 m
  const d = basis(y, p).fwd, k = (10 + 0.3) / -d[2];
  const hitAt = seat.map((v, i) => v + d[i] * k);
  assert.ok(Math.abs(hitAt[0]) < 1e-9 && Math.abs(hitAt[1] - 2.3) < 1e-9 && Math.abs(hitAt[2] + 10) < 1e-9, `${hitAt}`);
  const [y2, p2] = convergeAim(cam, 0.3, 0, seat, () => null, 250); // nothing hit: converge at the far distance
  assert.ok(Math.abs(y2 - 0.3) < 0.01 && Math.abs(p2) < 0.01);
});

// A car pitched by a about its right axis (the loop's turn), heading north (-z).
const pitched = (a) => QuatYPR(0, a, 0);

test("stuntFrame: level (or no stunt car) is the plain chase camera; in a loop the view's up is the car's, smoothly, and on over the top", () => {
  assert.equal(stuntFrame({}, [0, 0, 0, 0], 0.016), null); // not a stunt car
  assert.equal(stuntFrame({}, pitched(0), 0.016), null); // level
  // Through a loop: the car's up turns about its right axis; the frame's up follows (60 fps).
  const st = {}, ups = [];
  let prev = null;
  for (let i = 0; i <= 120; i++) {
    const q = pitched((i / 120) * 2 * Math.PI);
    const f = stuntFrame(st, q, 1 / 60);
    const up = f ? [f[4], f[5], f[6]] : [0, 1, 0];
    ups.push(up);
    if (prev) assert.ok(Math.hypot(up[0] - prev[0], up[1] - prev[1], up[2] - prev[2]) < 0.2, `a jump at ${i}: ${prev} -> ${up}`);
    prev = up;
    const car = QRot(q, [0, 1, 0]);
    if (f) assert.ok(Math.abs(Math.hypot(...up) - 1) < 1e-5);
    void car;
  }
  assert.ok(Math.min(...ups.map((u) => u[1])) < -0.9, "upside down over the top");
  // Held upside down a while: the frame settles on the car's up (the screen's bottom on the road).
  const q = pitched(Math.PI), st2 = {};
  let f = null;
  for (let i = 0; i < 120; i++) f = stuntFrame(st2, q, 1 / 60);
  const u = QRot(q, [0, 1, 0]);
  assert.ok(Math.hypot(f[4] - u[0], f[5] - u[1], f[6] - u[2]) < 1e-3);
});

test("stuntFrame through a barrel roll turns about the car's forward, on over the inverted part", () => {
  const st = {};
  let prev = null, f = null;
  for (let i = 0; i <= 120; i++) {
    f = stuntFrame(st, QuatYPR(0, 0, (i / 120) * 2 * Math.PI), 1 / 60);
    const up = f ? [f[4], f[5], f[6]] : [0, 1, 0];
    if (prev) assert.ok(Math.hypot(up[0] - prev[0], up[1] - prev[1], up[2] - prev[2]) < 0.2, `a jump at ${i}`);
    assert.ok(Math.abs(up[2]) < 0.05, `the roll's up stays across the road: ${up}`);
    prev = up;
  }
});

test("frameHeading: the car's heading in the frame stays put over a loop's top (the world heading flips)", () => {
  const st = {}, hs = [];
  for (let i = 0; i <= 240; i++) {
    const q = QuatYPR(0, (Math.min(i, 120) / 120) * Math.PI, 0); // up and over to the top, then held there
    const f = stuntFrame(st, q, 1 / 60);
    hs.push(f ? frameHeading(f, q) : 0);
  }
  assert.ok(Math.abs(hs.at(-1)) < 1e-3, `heading ${hs.at(-1)} at the top, in the frame`);
});

test("the chase camera in a stunt car's frame: over the car along its up, behind it along the view", () => {
  const st = {};
  let f = null;
  for (let i = 0; i < 300; i++) f = stuntFrame(st, QuatYPR(0, Math.PI, 0), 1 / 60); // upside down, settled
  const e = chaseEye(spec, [0, 10, 0], 0, 0, f);
  assert.ok(e[1] < 10 - 2, `the eye is on the car's up side (below it): ${e}`);
  // The aim converges along the frame's centre ray: straight on, the view's forward.
  const d = basis(0, 0, f).fwd;
  const [yaw, pitch] = convergeAim(e, 0, 0, [0, 10, 0], () => null, 100, f);
  const a = basis(yaw, pitch).fwd, p = e.map((v, i) => v + d[i] * 100), want = p.map((v, i) => v - [0, 10, 0][i]);
  const n = Math.hypot(...want);
  assert.ok(Math.hypot(a[0] - want[0] / n, a[1] - want[1] / n, a[2] - want[2] / n) < 1e-6);
});

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const run = (st, yaw, pitch, heading, frames, looked = () => false) => {
  for (let i = 0; i < frames; i++) [yaw, pitch] = followView(st, yaw, pitch, heading, 1 / 60, looked(i));
  return [yaw, pitch];
};

test("follow (cl_carcam_follow): boarded facing sideways, the view eases round to the car's heading and a slight down-look", () => {
  const st = {};
  const [y1] = run(st, Math.PI / 2, 0.3, 0, 15); // a quarter second: on its way, not snapped
  assert.ok(y1 > 0.3 && y1 < Math.PI / 2 - 0.1, `turning: ${y1}`);
  const [y, p] = run(st, y1, 0.3, 0, 120);
  assert.ok(Math.abs(y) < 0.03, `on the heading: ${y}`);
  assert.ok(Math.abs(p - FOLLOW_PITCH) < 0.01 && FOLLOW_PITCH < 0, `down-look: ${p}`);
});

test("follow: the short way round across ±pi, from an unwrapped yaw", () => {
  for (const [yaw, heading] of [[Math.PI - 0.2, -Math.PI + 0.2], [-Math.PI + 0.2, Math.PI - 0.2], [6 * Math.PI + 3, -3]]) {
    const st = {}, y0 = yaw, [y1] = run(st, yaw, 0, heading, 6);
    assert.ok(Math.abs(y1 - y0) < 0.4 + 1e-9, `no long way round: ${y0} -> ${y1}`);
    const [y] = run(st, y1, 0, heading, 180);
    assert.ok(Math.abs(wrap(y - heading)) < 0.02, `${y0} reaches ${heading}: ${y}`);
  }
});

test("follow: a look holds the view; FOLLOW_HOLD after the last one it springs back", () => {
  const st = {}, looking = 30; // a drag for half a second
  let [y, p] = run(st, 0, 0, 0, looking, () => true);
  assert.equal(y, 0, "the drag has the view");
  y = 1; p = 0.4; // where the drag left it
  const hold = Math.round(FOLLOW_HOLD * 60) - 2;
  [y, p] = run(st, y, p, 0, hold);
  assert.ok(Math.abs(y - 1) < 1e-9 && p === 0.4, "still where we looked");
  [y, p] = run(st, y, p, 0, 120);
  assert.ok(Math.abs(y) < 0.05, `back on the heading: ${y}`);
});

test("follow: inverted in a loop (stunt frame), the heading in the frame is what it eases to", () => {
  const q = QuatYPR(0.4, Math.PI - 0.01, 0); // over the loop's top
  const fr = stuntFrame({}, q, 1 / 60);
  const h = fr ? frameHeading(fr, q) : 0;
  const [y] = run({}, h + 1.2, 0, h, 240);
  assert.ok(Math.abs(wrap(y - h)) < 0.02, `${y} vs ${h}`);
});

// The view's turn rate (rad/s) between two frames (null: level): its up's and its forward's.
const axesOf = (f) => (f ? [[f[4], f[5], f[6]], [-f[8], -f[9], -f[10]]] : [[0, 1, 0], [0, 0, -1]]);
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2])));
function jitter(frames, dt) { // RMS turn rate of the view (up and forward), rad/s
  let sum = 0, n = 0;
  for (let i = 1; i < frames.length; i++) {
    const [u0, f0] = axesOf(frames[i - 1]), [u1, f1] = axesOf(frames[i]);
    sum += (angle(u0, u1) / dt) ** 2 + (angle(f0, f1) / dt) ** 2; n++;
  }
  return Math.sqrt(sum / n);
}
// A car on a flat road whose body pitches and rolls on its springs and bumps (±5°, ±3°).
const bumpy = (i) => QuatYPR(0.3, 0.09 * Math.sin(i * 0.9) + 0.03 * Math.sin(i * 2.3), 0.05 * Math.sin(i * 1.3 + 1));

test("cl_carcam_tilt road: the body's pitch and roll on a flat road don't shake the view (car: they did)", () => {
  const dt = 1 / 60, road = [], car = [], stR = {}, stC = {};
  for (let i = 0; i < 600; i++) {
    road.push(stuntFrame(stR, bumpy(i), dt, { up: [0, 1, 0], air: false }));
    car.push(stuntFrame(stC, bumpy(i), dt));
  }
  assert.ok(jitter(car, dt) > 0.25, `car ${jitter(car, dt)}`); // what the operator saw
  assert.equal(jitter(road, dt), 0); // level, every frame
  assert.ok(road.every((f) => f === null));
});

test("road tilt: horizon-locked under 25°, the road's up past 40°, smoothly between", () => {
  const up = (deg) => [Math.sin((deg * Math.PI) / 180), Math.cos((deg * Math.PI) / 180), 0];
  assert.deepEqual(tiltTarget(up(15)), [0, 1, 0]); // a banked corner, a ramp: level
  assert.deepEqual(tiltTarget(up(24.9)), [0, 1, 0]);
  const t30 = tiltTarget(up(30)), t35 = tiltTarget(up(35));
  assert.ok(angle(t30, [0, 1, 0]) > 0 && angle(t30, [0, 1, 0]) < angle(t35, [0, 1, 0]) && angle(t35, [0, 1, 0]) < (35 * Math.PI) / 180);
  assert.ok(angle(tiltTarget(up(60)), up(60)) < 1e-12); // a wall ride
  assert.ok(angle(tiltTarget([0, -1, 0]), [0, -1, 0]) < 1e-12); // a loop's top
});

test("road tilt: onto an 80° wall the view turns critically damped (no overshoot), in about a second, at any frame rate", () => {
  const wall = [Math.sin(1.4), Math.cos(1.4), 0];
  const run = (dt, secs) => { const st = {}; stuntFrame(st, QuatYPR(0, 0, 0), dt, { up: [0, 1, 0], air: false }); const a = []; for (let t = 0; t < secs; t += dt) { stuntFrame(st, QuatYPR(0, 0, -1.4), dt, { up: wall, air: false }); a.push(angle(st.up, [0, 1, 0])); } return a; };
  const a60 = run(1 / 60, 2), a144 = run(1 / 144, 2);
  for (let i = 1; i < a60.length; i++) assert.ok(a60[i] >= a60[i - 1] - 1e-12 && a60[i] <= 1.4 + 1e-9, `step ${i}: ${a60[i]}`);
  assert.ok(Math.abs(a60[59] - 1.4) < 0.2 && Math.abs(a60.at(-1) - 1.4) < 0.01, `${a60[59]} ${a60.at(-1)}`);
  assert.ok(Math.abs(a60[29] - a144[71]) < 0.02, `${a60[29]} vs ${a144[71]}`); // half a second either way
});

test("road tilt: a loop's top turns the view upside down; in the air the last road up holds, then eases level", () => {
  const st = {}, dt = 1 / 60;
  let f;
  for (let i = 0; i <= 120; i++) { const a = (i / 120) * Math.PI; f = stuntFrame(st, pitched(a), dt, { up: [0, Math.cos(a), Math.sin(a)], air: false }); }
  for (let i = 0; i < 60; i++) f = stuntFrame(st, pitched(Math.PI), dt, { up: [0, -1, 0], air: false });
  assert.ok(f && f[5] < -0.95, `up ${[f?.[4], f?.[5], f?.[6]]}`);
  // Off a kicker's lip pitched up 20°: the body turns in the air, the view doesn't follow it.
  const s2 = {};
  for (let i = 0; i < 60; i++) stuntFrame(s2, pitched(0.35), dt, { up: [0, Math.cos(0.35), -Math.sin(0.35)], air: false }); // under the lock: level
  const air = [];
  for (let i = 0; i < 60; i++) air.push(stuntFrame(s2, QuatYPR(0, 0.35 + i * 0.03, i * 0.05), dt, { up: null, air: true }));
  assert.ok(air.every((x) => x === null), "a gentle road's lip: level in the air too");
  const s3 = {}; // off a steep (60°) road into the air: held, then level after TILT_AIR and the follow
  const steep = [0, Math.cos(1.05), -Math.sin(1.05)];
  for (let i = 0; i < 120; i++) stuntFrame(s3, pitched(1.05), dt, { up: steep, air: false });
  const a0 = angle(s3.up, [0, 1, 0]);
  for (let i = 0; i < 6; i++) stuntFrame(s3, pitched(1.05 + i * 0.1), dt, { up: null, air: true });
  assert.ok(angle(s3.up, [0, 1, 0]) > a0 - 0.15, `held at first: ${angle(s3.up, [0, 1, 0])} from ${a0}`);
  for (let i = 0; i < 90; i++) stuntFrame(s3, pitched(2), dt, { up: null, air: true });
  assert.ok(angle(s3.up, [0, 1, 0]) < 0.05, `level after ${angle(s3.up, [0, 1, 0])}`);
});

test("roadUpAt: the up of the road under a point (its centre line, between sections), null off the roads", async () => {
  const { readFileSync } = await import("node:fs");
  const stunt = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/lab_stunt.json", import.meta.url)));
  const rf = roadFramesOf(stunt);
  assert.ok(rf.length >= 6 && roadFramesOf(stunt) === rf);
  assert.deepEqual(roadUpAt(rf, [230, 0.6, 140]).map((v) => Math.round(v * 1e6) / 1e6), [0, 1, 0]); // the loop lane's run-up
  assert.equal(roadUpAt(rf, [-30, 0, 175]), null); // the spawn, off the roads
});

test("a lap of rc_infinite_loop by the pilot (internal/content/maps lap trace): the view's tilt on the flat is steady with cl_carcam_tilt road (car: shaken), and still turns upside down over the loop's top", async () => {
  const { readFileSync } = await import("node:fs");
  const map = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/rc_infinite_loop.json", import.meta.url)));
  const lap = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/rc_infinite_loop_lap.json", import.meta.url)));
  const rf = roadFramesOf(map), dt = lap.dt;
  const run = (mode) => {
    const st = {}, frames = [], flat = [];
    let lowest = 1, since = 0;
    // The stunts (the loop, the corkscrew, the wall ride: the road's up past 40°) and a
    // second either side of each: the bound on single steps holds outside them.
    const ups = lap.samples.map((s) => roadUpAt(rf, s.p)), steep = ups.map((u) => !!u && u[1] < Math.cos((40 * Math.PI) / 180));
    const nearStunt = steep.map((_, i) => steep.slice(Math.max(0, i - 50), i + 50).some(Boolean));
    let worst = 0; // deg/s: the view's fastest turn between two samples outside them
    let excess = 0, pu = null, pr = null; // deg/s: the most the view's up turned beyond the road's own (the reference) in a sample, anywhere
    for (const [i, s] of lap.samples.entries()) {
      const up = ups[i];
      const f = stuntFrame(st, s.q, dt, mode === "road" ? { up, air: !s.g } : undefined);
      frames.push(f);
      since = up && up[1] > Math.cos(Math.PI / 18) && s.g === 1 ? since + dt : 0; // on a road within 10° of level, wheels down
      flat.push(since > 1.5); // ... for 1.5 s: settled after a stunt
      lowest = Math.min(lowest, f ? f[5] : 1);
      if (mode === "road") {
        const vu = f ? [f[4], f[5], f[6]] : [0, 1, 0];
        if (pu) excess = Math.max(excess, ((angle(pu, vu) - angle(pr, st.pref)) * 180) / Math.PI / dt);
        pu = vu; pr = st.pref;
      }
      if (i && !nearStunt[i]) {
        const [u0, f0] = axesOf(frames[i - 1]), [u1, f1] = axesOf(f);
        worst = Math.max(worst, (Math.max(angle(u0, u1), angle(f0, f1)) * 180) / Math.PI / dt);
      }
    }
    let sum = 0, n = 0;
    for (let i = 1; i < frames.length; i++) {
      if (!flat[i] || !flat[i - 1]) continue;
      const [u0, f0] = axesOf(frames[i - 1]), [u1, f1] = axesOf(frames[i]);
      sum += (angle(u0, u1) / dt) ** 2 + (angle(f0, f1) / dt) ** 2; n++;
    }
    return { rms: (Math.sqrt(sum / n) * 180) / Math.PI, n, lowest, perFrame: worst / 60, excess: excess / 60 };
  };
  const car = run("car"), road = run("road");
  assert.ok(car.n > 500 && road.n === car.n, `flat samples ${car.n}`);
  assert.ok(car.rms > 3, `car tilt: ${car.rms.toFixed(2)} deg/s RMS on the flat`); // main's: the body's bumps in the view
  assert.ok(road.rms < 0.5, `road tilt: ${road.rms.toFixed(2)} deg/s RMS on the flat`);
  // No jolt: outside the stunts the view turns less than 2 deg a frame at 60 fps (the body's
  // up: its bumps and landings, ~5).
  assert.ok(road.perFrame < 2, `road tilt: worst ${road.perFrame.toFixed(2)} deg/frame`);
  // In the stunts the view turns with the road; what it adds on top (the lock taking hold
  // or letting go, the damping catching up, a held axis over an inversion) under 2 deg a
  // frame at 60 fps: no jolt entering a loop or a corkscrew.
  assert.ok(road.excess < 2, `road tilt: up to ${road.excess.toFixed(2)} deg/frame over the road's own turn`);
  assert.ok(road.lowest < -0.9 && car.lowest < -0.9, `over the loop's top: up.y ${road.lowest}, ${car.lowest}`);
  console.log(`lap jitter on the flat (${car.n} samples): car ${car.rms.toFixed(2)}, road ${road.rms.toFixed(2)} deg/s RMS; worst step outside the stunts: car ${car.perFrame.toFixed(2)}, road ${road.perFrame.toFixed(2)} deg/frame at 60 fps; in them over the road's turn: ${road.excess.toFixed(2)}`);
});

test("unoccluded: the chase eye is pulled in front of a road between it and the car at once, eased back out when clear", () => {
  const wall = (o, d, maxT) => { const t = (5 - o[2]) / d[2]; return d[2] > 0 && t >= 0 && t <= maxT ? { t } : null; }; // a plane at z = 5
  const st = {};
  const e1 = unoccluded(st, [0, 0, 0], [0, 0, 10], wall, 1 / 60);
  assert.ok(Math.abs(e1[2] - 4.7) < 1e-9, `${e1}`);
  const e2 = unoccluded(st, [0, 0, 0], [0, 0, 10], () => null, 1 / 60); // cleared: eases out
  assert.ok(e2[2] > 4.7 && e2[2] < 4.9, `${e2}`);
  for (let i = 0; i < 120; i++) unoccluded(st, [0, 0, 0], [0, 0, 10], () => null, 1 / 60);
  assert.deepEqual(unoccluded(st, [0, 0, 0], [0, 0, 10], () => null, 1 / 60), [0, 0, 10]);
});

test("a lap of rc_infinite_loop with the view looking up or aside (a mouse's): the chase eye is never under a deck or behind a road from the car", async () => {
  const { readFileSync } = await import("node:fs");
  const S = await import("../engine/sim.gen.js");
  const map = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/rc_infinite_loop.json", import.meta.url)));
  const lap = JSON.parse(readFileSync(new URL("../../internal/content/maps/testdata/rc_infinite_loop_lap.json", import.meta.url)));
  const sp = JSON.parse(readFileSync(new URL("../assets/cars.json", import.meta.url))).cars[0];
  const w = S.NewWorld(map), rf = roadFramesOf(map);
  const ray = (o, d, maxT) => { const [t] = S.World_RayRoads(w, o, d, maxT); return t < maxT ? { t } : null; };
  const hiddenWith = (pull) => {
    let hidden = 0;
    for (const pitch of [0.2, 0.4]) for (const dy of [0, 0.6, -0.6]) {
      const st = {}, occ = {};
      for (const s of lap.samples) {
        const f = stuntFrame(st, s.q, lap.dt, { up: roadUpAt(rf, s.p), air: !s.g });
        const yaw = (f ? frameHeading(f, s.q) : 0) + dy, u = S.QRot(s.q, [0, 1, 0]), from = s.p.map((v, k) => v + u[k]);
        let eye = chaseEye(sp, s.p, yaw, pitch, f);
        if (pull) eye = unoccluded(occ, from, eye, ray, lap.dt);
        const d = eye.map((v, k) => v - from[k]), len = Math.hypot(...d);
        if (len > 1e-3 && ray(from, d.map((v) => v / len), len - 1e-3)) hidden++;
      }
    }
    return hidden;
  };
  assert.ok(hiddenWith(false) > 500, "without the pull-in: under the loop's deck"); // what the operator saw
  assert.equal(hiddenWith(true), 0);
});

// tk_9875cfbf: the driver's aim (and the head drawn with it) pointed backwards
// in a loop's second half: the camera's centre ray met the deck right at the
// camera, metres behind the seat's eye.
const offView = (yaw, pitch, frame, y, p) => { const a = basis(y, p).fwd, d = basis(yaw, pitch, frame).fwd; return Math.acos(Math.max(-1, Math.min(1, a[0] * d[0] + a[1] * d[1] + a[2] * d[2]))) * 180 / Math.PI; };

test("convergeAim: a point behind the seat's eye (the camera's ray meets a deck at the camera) aims along the camera's view, in world angles", () => {
  const st = {};
  let f = null;
  for (let i = 0; i < 300; i++) f = stuntFrame(st, QuatYPR(0, Math.PI, 0), 1 / 60); // upside down, settled
  const cam = chaseEye(spec, [0, 10, 0], 0, 0, f), d = basis(0, 0, f).fwd, eye = cam.map((v, i) => v + d[i] * 7); // the eye 7 m down the view
  const [y, p] = convergeAim(cam, 0, 0, eye, () => ({ t: 0.05 }), 100, f); // the deck 5 cm in front of the camera
  assert.ok(offView(0, 0, f, y, p) < 1e-6, `along the view: ${offView(0, 0, f, y, p)} deg off`);
  // Right over the eye (the deck straight up its world y, under the inverted car): the view's, not the frame's angles taken for the world's.
  const [y2, p2] = convergeAim(cam, 0, 0, eye.map((v, i) => v - d[i] * 0.2), () => ({ t: 7 }), 100, f);
  assert.ok(offView(0, 0, f, y2, p2) < 90, `${offView(0, 0, f, y2, p2)} deg off the view`);
});

// The whole loop: lab_stunt's loop lane, every car type (the low racecar
// first), the command's aim from the seat as buildCmd makes it (chaseAim),
// the view held straight on: never more than 90 deg off the camera's forward.
test("through lab_stunt's loop the chase aim stays within 90 deg of the camera's view, every car type", async () => {
  const fs = await import("node:fs");
  const sim = await import("../engine/sim.gen.js");
  const { createPhysics } = await import("../engine/physics.js");
  const { chaseAim } = await import("./carcam.js");
  const map = JSON.parse(fs.readFileSync(new URL("../../internal/content/maps/testdata/lab_stunt.json", import.meta.url)));
  const cars = JSON.parse(fs.readFileSync(new URL("../assets/cars.json", import.meta.url))).cars;
  const phys = createPhysics();
  phys.setMap(map);
  const w = sim.NewWorld(map), rf = roadFramesOf(map), start = map.cars.find((c) => c.type === "buggy"); // the loop lane's start
  for (const id of ["racecar", "buggy", "tank", "hovercraft"]) {
    const sp = cars.find((c) => c.id === id), c = sim.NewCar(sp, start.pos, start.yaw), st = {};
    let worst = 0, at = -1, minUp = 1;
    for (let i = 0; i < 1400; i++) {
      sim.World_StepCar(w, sp, c, { throttle: 1, steer: 0, handbrake: false, boost: false }, 0.01);
      const f = stuntFrame(st, c.q, 0.01, { up: roadUpAt(rf, c.pos), air: !c.onGround });
      const seat = sim.CarSeatWorld(sp, c), eye = [seat[0], seat[1] + sim.EyeCrouch, seat[2]];
      const [y, p] = chaseAim(sp, c.pos, QRot(c.q, [0, 1, 0]), start.yaw, FOLLOW_PITCH, f, eye, (o, d, m) => phys.raycast(o, d, m));
      const a = offView(start.yaw, FOLLOW_PITCH, f, y, p);
      minUp = Math.min(minUp, QRot(c.q, [0, 1, 0])[1]);
      if (a > worst) { worst = a; at = i; }
    }
    assert.ok(minUp < -0.9, `${id} went round the loop (upside down: ${minUp})`);
    assert.ok(worst < 90, `${id}: the aim ${worst.toFixed(0)} deg off the camera's view at step ${at}`);
  }
});
