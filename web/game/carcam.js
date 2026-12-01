// The chase camera (cl_carcam 1): behind and over the car we drive, looking
// where we aim. The gun fires from the seat, a few metres ahead of and below
// the camera, so a shot along the camera's own angles would land beside the
// crosshair up close (parallax). Driving under the chase camera, the
// command's angles are instead the seat's eye to the point the camera's
// centre ray hits (convergeAim): the shot goes where the crosshair is.
import { basis } from "../engine/math.js";
import { QRot } from "../engine/sim.gen.js";

// The chase camera's eye for a car of type spec at carPos, aimed at yaw, pitch.
// frame (stuntFrame): a stunt car's, the view turned with it (null: level).
export function chaseEye(spec, carPos, yaw, pitch, frame = null) {
  const b = basis(yaw, pitch, frame), back = 3.5 + (spec?.size?.[2] ?? 4);
  const pivot = chasePivot(spec, carPos, frame);
  const eye = pivot.map((v, i) => v - b.fwd[i] * back);
  if (!frame) eye[1] = Math.max(eye[1], carPos[1] + 0.5);
  return eye;
}

// chasePivot: the point the chase camera turns about, over the car along the frame's up
// (the world's without one).
export function chasePivot(spec, carPos, frame = null) {
  const h = (spec?.size?.[1] ?? 1.2) + 1.1, up = frame ? [frame[4], frame[5], frame[6]] : [0, 1, 0];
  return carPos.map((v, i) => v + up[i] * h);
}

// The rate (1/s) the chase camera's up follows a stunt car's.
export const STUNT_CAM_RATE = 6;

// stuntFrame: the chase camera's frame (a mat4 rotation, engine/math.js fpsView's) for a
// stunt car of orientation q (internal/sim carstunt.go; [0,0,0,0]: not one): the world's
// up turned onto the car's, followed smoothly (STUNT_CAM_RATE), so through a loop, a
// barrel roll or along a wall ride the road stays under the screen's bottom and the view
// looks along it (the mouse's yaw and pitch turn the view within it). The turn is about
// the horizontal axis across the two ups; upside down, where that axis is lost, about the
// last one (st.axis: the loop's turn goes on over its top, the roll's over its own). st:
// the state kept between frames ({} to start). null: level (the plain chase camera).
export function stuntFrame(st, q, dt) {
  if (!q || (q[0] === 0 && q[1] === 0 && q[2] === 0 && q[3] === 0)) { st.up = null; st.axis = null; return null; }
  const u = QRot(q, [0, 1, 0]);
  const k = st.up ? 1 - Math.exp(-dt * STUNT_CAM_RATE) : 1;
  let up = st.up ? st.up.map((v, i) => v + (u[i] - v) * k) : u;
  const n = Math.hypot(...up);
  up = n > 1e-6 ? up.map((v) => v / n) : u;
  st.up = up;
  const c = [up[2], 0, -up[0]], s = Math.hypot(c[0], c[2]); // world up × up: horizontal
  if (s > 0.05) st.axis = [c[0] / s, 0, c[2] / s];
  const ang = Math.atan2(s, up[1]);
  if (ang < 1e-3) return null;
  if (!st.axis) { const r = QRot(q, [1, 0, 0]), h = Math.hypot(r[0], r[2]) || 1; st.axis = [r[0] / h, 0, r[2] / h]; }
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
export function convergeAim(cam, yaw, pitch, from, raycast, max = 250, frame = null) {
  const d = basis(yaw, pitch, frame).fwd;
  const hit = raycast(cam, d, max);
  const t = hit && Number.isFinite(hit.t ?? hit) ? (hit.t ?? hit) : max;
  const p = [cam[0] + d[0] * t, cam[1] + d[1] * t, cam[2] + d[2] * t];
  const dx = p[0] - from[0], dy = p[1] - from[1], dz = p[2] - from[2];
  if (Math.hypot(dx, dz) < 0.5) return [yaw, pitch]; // right on top of it: keep the view's
  return [Math.atan2(-dx, -dz), Math.atan2(dy, Math.hypot(dx, dz))];
}
