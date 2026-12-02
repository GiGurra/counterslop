// The chase camera (cl_carcam 1): behind and over the car we drive, looking
// where we aim. The gun fires from the seat, a few metres ahead of and below
// the camera, so a shot along the camera's own angles would land beside the
// crosshair up close (parallax). Driving under the chase camera, the
// command's angles are instead the seat's eye to the point the camera's
// centre ray hits (convergeAim): the shot goes where the crosshair is.
import { basis } from "../engine/math.js";
import { QRot } from "../engine/sim.gen.js";
import { Frames } from "../gen/road.gen.js";

// The chase camera's eye for a car of type spec at carPos, aimed at yaw, pitch.
// frame (stuntFrame): a stunt car's, the view turned with it (null: level).
export function chaseEye(spec, carPos, yaw, pitch, frame = null) {
  const b = basis(yaw, pitch, frame), back = 3.5 + (spec?.size?.[2] ?? 4);
  const pivot = chasePivot(spec, carPos, frame);
  const eye = pivot.map((v, i) => v - b.fwd[i] * back);
  if (!frame) eye[1] = Math.max(eye[1], carPos[1] + 0.5);
  return eye;
}

// carFrame: first person in a stunt car (cl_carcam 0): the view's frame is the car's own
// orientation q (the driver's eye turns, pitches and rolls with it: upside down over a
// loop's top), followed lightly (FP_RATE: a suspension's jiggle smoothed, nothing more).
// st keeps the smoothed orientation; null q: none (and st forgets it).
export const FP_RATE = 25; // 1/s
export function carFrame(st, q, dt) {
  if (!q || (q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 0)) { st.q = null; return null; }
  let s = st.q;
  if (!s) s = [...q];
  else {
    const dot = s[0] * q[0] + s[1] * q[1] + s[2] * q[2] + s[3] * q[3], sg = dot < 0 ? -1 : 1; // q and -q: one turn
    const k = 1 - Math.exp(-Math.max(0, dt || 0) * FP_RATE);
    s = s.map((v, i) => v + (sg * q[i] - v) * k);
  }
  const n = Math.hypot(...s);
  s = n > 1e-9 && Number.isFinite(n) ? s.map((v) => v / n) : [...q];
  st.q = s;
  const x = QRot(s, [1, 0, 0]), y = QRot(s, [0, 1, 0]), z = QRot(s, [0, 0, 1]);
  return new Float32Array([x[0], x[1], x[2], 0, y[0], y[1], y[2], 0, z[0], z[1], z[2], 0, 0, 0, 0, 1]);
}

// unoccluded: the chase camera's eye pulled in front of whatever is between the car and
// where it wants to be (want), so the car and the road ahead stay in view (a look up swung
// it under a loop's deck). from: a point in the car (its centre, a metre up along its own
// up). raycast(o, d, maxT) -> {t} | null (physics.js: the map's solids and its roads).
// Pulled in at once (a frame behind a deck would hide the car), eased back out at
// OCCLUDE_OUT m/s when it clears (no snap back); st keeps the reach between frames.
export const OCCLUDE_OUT = 6; // m/s
export function unoccluded(st, from, want, raycast, dt) {
  const off = want.map((v, i) => v - from[i]), len = Math.hypot(...off);
  if (!(len > 1e-6)) { st.reach = null; return want; }
  const dir = off.map((v) => v / len), hit = raycast(from, dir, len);
  const free = hit ? Math.max(0.3, hit.t - 0.3) : len;
  st.reach = st.reach == null || !Number.isFinite(st.reach) ? free : Math.min(free, st.reach + OCCLUDE_OUT * Math.max(0, dt || 0));
  const r = Math.min(st.reach, len);
  return from.map((v, i) => v + dir[i] * r);
}

// chasePivot: the point the chase camera turns about, over the car along the frame's up
// (the world's without one).
export function chasePivot(spec, carPos, frame = null) {
  const h = (spec?.size?.[1] ?? 1.2) + 1.1, up = frame ? [frame[4], frame[5], frame[6]] : [0, 1, 0];
  return carPos.map((v, i) => v + up[i] * h);
}

// The rate (1/s) the chase camera's up follows a stunt car's (cl_carcam_tilt car).
export const STUNT_CAM_RATE = 6;
// cl_carcam_tilt road (the default): the reference up is the road's, never the car body's.
export const TILT_LOCK = (25 * Math.PI) / 180; // under this off the world's up, the view stays level (horizon lock)
export const TILT_FULL = (40 * Math.PI) / 180; // past this, the road's up in full (between: blended smoothly)
export const TILT_TAU = 0.25; // s: the critically damped follow's time constant (no overshoot)
export const TILT_AIR = 0.5; // s: in the air, the last road up eases to the world's over this
export const TILT_EXCESS = (105 * Math.PI) / 180; // rad/s: the most the view's up turns beyond the road's own turn (1.75 deg a frame at 60 fps)
export const AXIS_HOLD = 0.02, AXIS_EXACT = 0.15; // the up's horizontal part (sin of its tilt): the last axis held under, the exact one past (blended)
export const TILT_FF_MAX = 8; // rad/s: a target turning faster than this is a step (damped), not the road's turn (carried)
export const ROAD_REACH = 12; // m: the farthest a car is from its road's centre line and still on it

// roadFramesOf: the map's roads' centre lines (road.gen.js Frames: a frame per section),
// once per map object. [] none.
const roadFramesCache = new WeakMap();
export function roadFramesOf(map) {
  if (!map) return [];
  let rf = roadFramesCache.get(map);
  if (!rf) roadFramesCache.set(map, (rf = (map.roads || []).map((rd) => Frames(rd)).filter((f) => f && f.length > 1)));
  return rf;
}

// roadUpAt: the up of the road under pos (rf: roadFramesOf): the centre line's nearest
// point (between two sections' frames, their ups blended), within ROAD_REACH; null: off
// every road (a box, the floor). Pure.
export function roadUpAt(rf, pos) {
  let best = ROAD_REACH * ROAD_REACH, up = null;
  for (const fs of rf) {
    for (let i = 0; i + 1 < fs.length; i++) {
      // In scalars: every section, every frame (no arrays per section; tk_6f02814a).
      const a = fs[i].p, b = fs[i + 1].p, ab0 = b[0] - a[0], ab1 = b[1] - a[1], ab2 = b[2] - a[2];
      const l2 = ab0 * ab0 + ab1 * ab1 + ab2 * ab2;
      const t = l2 > 1e-9 ? Math.max(0, Math.min(1, ((pos[0] - a[0]) * ab0 + (pos[1] - a[1]) * ab1 + (pos[2] - a[2]) * ab2) / l2)) : 0;
      const d0 = a[0] + ab0 * t - pos[0], d1 = a[1] + ab1 * t - pos[1], d2_ = a[2] + ab2 * t - pos[2];
      const d2 = d0 * d0 + d1 * d1 + d2_ * d2_;
      if (d2 < best) {
        best = d2;
        const ua = fs[i].u, ub = fs[i + 1].u, u = [0, 1, 2].map((j) => ua[j] + (ub[j] - ua[j]) * t), n = Math.hypot(...u) || 1;
        up = u.map((v) => v / n);
      }
    }
  }
  return up;
}

// tiltTarget: the up the view turns to for reference up ref (the horizon lock: within
// TILT_LOCK of the world's the world's, past TILT_FULL ref's, smoothly between). Pure.
export function tiltTarget(ref) {
  const a = Math.acos(Math.max(-1, Math.min(1, ref[1])));
  const x = Math.max(0, Math.min(1, (a - TILT_LOCK) / (TILT_FULL - TILT_LOCK))), w = x * x * (3 - 2 * x);
  if (w <= 0) return [0, 1, 0];
  if (w >= 1) return ref;
  const u = [ref[0] * w, 1 - w + ref[1] * w, ref[2] * w], n = Math.hypot(...u);
  return n > 1e-6 ? u.map((v) => v / n) : ref;
}

// damp: one critically damped step (time constant tau) of x (velocity v) towards target:
// exact for a target held over dt, so the same at any frame rate. Returns [x, v].
export function damp(x, v, target, tau, dt) {
  const w = 1 / tau, e = Math.exp(-w * dt);
  const nx = [], nv = [];
  for (let i = 0; i < x.length; i++) {
    const d = x[i] - target[i], k = v[i] + w * d;
    nx.push(target[i] + (d + k * dt) * e);
    nv.push((v[i] - w * k * dt) * e);
  }
  return [nx, nv];
}

// stuntFrame: the chase camera's frame (a mat4 rotation, engine/math.js fpsView's) for a
// stunt car of orientation q (internal/sim carstunt.go; [0,0,0,0]: not one), the world's
// up turned onto a reference up, so through a loop, a barrel roll or along a wall ride the
// road stays under the screen's bottom and the view looks along it (the mouse's yaw and
// pitch turn the view within it). road (cl_carcam_tilt road): {up: the road's up under the
// car (roadUpAt; null: off the roads, level), air: no wheel down}: the reference is the
// road, never the body (its suspension's pitch and roll, bumps, landings and its turns in
// the air don't shake the view), horizon-locked (tiltTarget: flat and gently banked or
// sloped roads stay level), followed critically damped (TILT_TAU); in the air the last
// road up, easing to the world's over TILT_AIR. Without road (cl_carcam_tilt car): the
// car's up, followed at STUNT_CAM_RATE. The turn is about the horizontal axis across the
// two ups; upside down, where that axis is lost, about the last one (st.axis: the loop's
// turn goes on over its top, the roll's over its own). st: the state kept between frames
// ({} to start). null: level (the plain chase camera).
export function stuntFrame(st, q, dt, road) {
  if (!q || (q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 0)) { st.up = null; st.axis = null; st.v = null; st.ref = null; st.tgt = null; st.pref = null; st.air = 0; return null; }
  let up;
  if (road) {
    let ref;
    if (road.air && st.ref) {
      st.air = (st.air || 0) + dt;
      const x = Math.min(1, st.air / TILT_AIR), k = x * x * (3 - 2 * x), r = st.ref.map((v, i) => v + ((i === 1 ? 1 : 0) - v) * k), n = Math.hypot(...r);
      ref = n > 1e-6 ? r.map((v) => v / n) : [0, 1, 0];
    } else {
      st.air = 0;
      ref = road.air ? [0, 1, 0] : road.up || [0, 1, 0];
      st.ref = ref;
    }
    const tgt = tiltTarget(ref);
    if (!st.up) { up = tgt; st.v = [0, 0, 0]; }
    else {
      // The road's own turn is smooth (its geometry): carried through as it comes (a loop's
      // turn doesn't lag 2·TILT_TAU behind); a step in the target (the horizon lock letting
      // go, a jump's air, onto another road) is what the damping smooths.
      const prev = st.tgt || tgt, turn = Math.acos(Math.max(-1, Math.min(1, prev[0] * tgt[0] + prev[1] * tgt[1] + prev[2] * tgt[2])));
      const from = turn < TILT_FF_MAX * Math.max(dt, 1e-3) ? st.up.map((v, i) => v + tgt[i] - prev[i]) : st.up;
      [up, st.v] = damp(from, st.v || [0, 0, 0], tgt, TILT_TAU, dt);
      // Never a jolt: the view's up turns at most as far as the road's own up this frame
      // plus TILT_EXCESS (2 deg a frame at 60 fps): what the lock and the damping add on
      // top of the road's turn is spread over the next frames (the view still catches up
      // at TILT_EXCESS on top of the road's turn, so a loop's top still turns it over).
      const pr = st.pref || ref, rr = Math.acos(Math.max(-1, Math.min(1, pr[0] * ref[0] + pr[1] * ref[1] + pr[2] * ref[2])));
      const nu = Math.hypot(...up), u1 = up.map((v) => v / (nu || 1)), u0 = st.up;
      const turn1 = Math.acos(Math.max(-1, Math.min(1, u0[0] * u1[0] + u0[1] * u1[1] + u0[2] * u1[2]))), cap = rr + TILT_EXCESS * dt;
      if (turn1 > cap && turn1 > 1e-9 && Number.isFinite(turn1)) {
        const k = cap / turn1, sn = Math.sin(turn1);
        if (sn > 1e-9) { const a = Math.sin((1 - k) * turn1) / sn, b = Math.sin(k * turn1) / sn; up = u0.map((v, i) => v * a + u1[i] * b); st.v = st.v.map((v) => v * k); }
      }
    }
    st.tgt = tgt;
    st.pref = ref;
  } else {
    const u = QRot(q, [0, 1, 0]);
    const k = st.up ? 1 - Math.exp(-dt * STUNT_CAM_RATE) : 1;
    up = st.up ? st.up.map((v, i) => v + (u[i] - v) * k) : u;
  }
  const n = Math.hypot(...up);
  up = n > 1e-6 ? up.map((v) => v / n) : QRot(q, [0, 1, 0]);
  st.up = up;
  const c = [up[2], 0, -up[0]], s = Math.hypot(c[0], c[2]); // world up × up: horizontal
  let ang = Math.atan2(s, up[1]);
  if (ang < 1e-3) return null;
  if (!st.axis) { const r = QRot(q, [1, 0, 0]), h = Math.hypot(r[0], r[2]) || 1; st.axis = s > 0.05 ? [c[0] / s, 0, c[2] / s] : [r[0] / h, 0, r[2] / h]; }
  // The turn's axis: the exact one (across the two ups) where it is well defined, the last
  // one over an inversion (the turn goes on over a loop's top), blended between as the up
  // leaves the vertical (no step when the exact one takes over again: a corkscrew's way out
  // of upside down). (-axis, -ang) is the same turn: the sign kept near the last axis.
  if (s > 1e-9) {
    let e = [c[0] / s, 0, c[2] / s];
    if (e[0] * st.axis[0] + e[2] * st.axis[2] < 0) { e = e.map((v) => -v); ang = -ang; }
    const x = up[1] > 0 ? 1 : Math.max(0, Math.min(1, (s - AXIS_HOLD) / (AXIS_EXACT - AXIS_HOLD))), w = x * x * (3 - 2 * x); // held only upside down
    const a = [st.axis[0] + (e[0] - st.axis[0]) * w, 0, st.axis[2] + (e[2] - st.axis[2]) * w], n = Math.hypot(a[0], a[2]);
    if (n > 1e-6) st.axis = [a[0] / n, 0, a[2] / n];
  }
  return rotation(st.axis, ang);
}

// frameHeading: the heading (a yaw) of a car of orientation q within frame (stuntFrame's):
// its forward seen in the frame, flat.
export function frameHeading(frame, q) {
  const f = QRot(q, [0, 0, -1]);
  const v = [0, 1, 2].map((j) => frame[4 * j] * f[0] + frame[4 * j + 1] * f[1] + frame[4 * j + 2] * f[2]);
  return Math.atan2(-v[0], -v[2]);
}

// Follow (cl_carcam_follow; on by default with the touch controls): seated, the view (the
// aim: me.yaw/me.pitch, the mouse's path) eases to the car's heading (frameHeading's in a
// stunt car) and a slight down-look, after boarding and on, the short way round; a look
// (a drag, the mouse) has it, and FOLLOW_HOLD after the last one it springs back. Without
// it the view keeps the turn we boarded with. st: kept between frames ({} on boarding:
// follows at once). Game time only (dt).
export const FOLLOW_RATE = 4; // 1/s
export const FOLLOW_HOLD = 1; // s
export const FOLLOW_PITCH = -0.12; // rad
export function followView(st, yaw, pitch, heading, dt, looked) {
  if (looked) { st.idle = 0; return [yaw, pitch]; }
  st.idle = (st.idle ?? FOLLOW_HOLD) + dt;
  if (st.idle < FOLLOW_HOLD) return [yaw, pitch];
  const k = 1 - Math.exp(-dt * FOLLOW_RATE), d = Math.atan2(Math.sin(heading - yaw), Math.cos(heading - yaw));
  return [yaw + d * k, pitch + (FOLLOW_PITCH - pitch) * k];
}

// rotation: the mat4 (column-major) turning by a about unit axis x.
function rotation(x, a) {
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c, [ax, ay, az] = x;
  return new Float32Array([
    t * ax * ax + c, t * ax * ay + s * az, t * ax * az - s * ay, 0,
    t * ax * ay - s * az, t * ay * ay + c, t * ay * az + s * ax, 0,
    t * ax * az + s * ay, t * ay * az - s * ax, t * az * az + c, 0,
    0, 0, 0, 1,
  ]);
}

// The angles [yaw, pitch] from the seat's eye `from` to what the camera at
// `cam` sees down its centre (yaw, pitch): raycast(o, d, max) -> distance (or
// null: nothing within max, aim at max).
// frame: the camera's (stuntFrame), its centre ray turned with it.
// A point less than CONVERGE_FULL ahead of the eye along the view (a steep
// climb or a loop: the ray meets the road close by, or behind the seat) is
// aimed at less, blended into the camera's own direction by CONVERGE_NEAR:
// never backwards (tk_9875cfbf: the aim, the head drawn with it, the reticle
// and the shot pointed behind the car), and no jump as the point comes closer.
export const CONVERGE_NEAR = 1, CONVERGE_FULL = 4; // m ahead of the eye along the view
export function convergeAim(cam, yaw, pitch, from, raycast, max = 250, frame = null) {
  const d = basis(yaw, pitch, frame).fwd;
  const hit = raycast(cam, d, max);
  const t = hit && Number.isFinite(hit.t ?? hit) ? (hit.t ?? hit) : max;
  const v = [cam[0] + d[0] * t - from[0], cam[1] + d[1] * t - from[1], cam[2] + d[2] * t - from[2]];
  const n = Math.hypot(...v), x = Math.max(0, Math.min(1, ((v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) - CONVERGE_NEAR) / (CONVERGE_FULL - CONVERGE_NEAR)));
  const k = n > 1e-9 ? x * x * (3 - 2 * x) : 0; // smoothstep: 1 = the point, 0 = the view
  const a = k === 1 ? v : [d[0] * (1 - k) + (v[0] / n) * k, d[1] * (1 - k) + (v[1] / n) * k, d[2] * (1 - k) + (v[2] / n) * k];
  return [Math.atan2(-a[0], -a[2]), Math.atan2(a[1], Math.hypot(a[0], a[2]))];
}

// The command's aim under the chase camera (buildCmd): from the seat's eye
// `from` at what the camera's centre ray meets, the camera where it is drawn:
// chaseEye pulled out of the roads and walls between it and the car
// (unoccluded, at once; a raw eye under a loop's deck saw the deck at itself).
// carUp: the car's up (its pivot is a metre up it).
export function chaseAim(spec, carPos, carUp, yaw, pitch, frame, from, raycast, max = 250) {
  const cam = unoccluded({}, carPos.map((v, i) => v + carUp[i]), chaseEye(spec, carPos, yaw, pitch, frame), raycast, 0);
  return convergeAim(cam, yaw, pitch, from, raycast, max, frame);
}
