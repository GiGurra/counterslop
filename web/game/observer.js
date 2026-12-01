// Observer cameras for spectators and the dead: follow live players in first
// person or a chase cam, fly around (free roam) or look down on the map
// (overview), plus the death cam (a freeze on your killer, then follow).
// Pure camera logic over the sampled remote players; main.js feeds input and
// draws what view() returns.
//   Fire / zoom (left / right click): next / previous live player
//   Jump (Space): next camera mode
import { roadHulls } from "../engine/roadmesh.js";
import { basis } from "../engine/math.js";
import { frameOf, above } from "../engine/gravity.js";
import { chaseEye, stuntFrame, frameHeading, unoccluded } from "./carcam.js";
import { QRot } from "../engine/sim.gen.js";

export const MODES = ["first", "chase", "free", "overview"];
export const MODE_NAMES = { first: "first person", chase: "chase cam", free: "free roam", overview: "overview" };
const EYE = 1.62, EYE_CROUCH = 1.05;
const CHASE_DIST = 3.2, CHASE_HEIGHT = 1.7;
const FLY_SPEED = 9, FLY_FAST = 3;
export const CAR_JUMP = 8; // m in a frame: a followed car put elsewhere (no car drives that)
export const FREEZE_TIME = 2; // seconds on the killer before following someone

// raycast(o, d, maxT) -> {t} | null against the map (keeps the chase cam out of walls);
// tilt(pos, air) -> the stunt chase camera's road reference (carcam.js stuntFrame: the
// road's up under pos; undefined: the car's body, cl_carcam_tilt car).
export function createObserver({ raycast, tilt = () => undefined }) {
  const o = {
    mode: "first",
    target: 0, // followed player id (0 = nobody)
    free: { p: [0, 12, 30], yaw: 0, pitch: -0.3 },
    chase: { yaw: 0, pitch: -0.25, set: false }, // orbit angles, world space
    freeze: null, // death cam: {killer, at: [x,y,z] eye, left: s, weapon}
    team: "", // prefer teammates when choosing whom to follow (the dead)
    car: null, // following a driver: {id, y (its heading, in the frame), stunt (carcam.js stuntFrame's state)}
  };

  // Live players that can be followed.
  const live = (players) => players.filter((r) => !r.dead && r.team !== "spec");

  function pick(players, dir) {
    const list = live(players);
    if (!list.length) { o.target = 0; return; }
    const ids = list.map((r) => r.id).sort((a, b) => a - b);
    const i = ids.indexOf(o.target);
    o.target = i < 0 ? ids[0] : ids[(i + dir + ids.length) % ids.length];
    o.chase.set = false;
  }
  o.next = (players) => { o.freeze = null; pick(players, 1); };
  o.prev = (players) => { o.freeze = null; pick(players, -1); };
  o.cycleMode = () => {
    o.freeze = null;
    o.mode = MODES[(MODES.indexOf(o.mode) + 1) % MODES.length];
    o.chase.set = false;
  };
  o.setMode = (m) => { if (MODES.includes(m)) { o.mode = m; o.freeze = null; o.chase.set = false; } };

  // Death cam: freeze looking at the killer from where you died.
  // killer 0 (suicide, the world): keep looking where you looked (yaw, pitch).
  o.died = ({ killer, eye, yaw = 0, pitch = 0, weapon, team }) => {
    o.team = team || "";
    o.freeze = { killer, at: [...eye], yaw, pitch, left: FREEZE_TIME, weapon };
    o.mode = "first";
    o.target = 0;
  };
  // Back to playing (respawn) or to plain spectating.
  o.reset = () => { o.freeze = null; o.team = ""; };

  // The followed player, choosing one if the current one is gone or dead
  // (teammates first when o.team is set, then anyone).
  function followed(players) {
    let t = players.find((r) => r.id === o.target && !r.dead && r.team !== "spec");
    if (!t) {
      const list = live(players);
      t = (o.team && list.find((r) => r.team === o.team)) || list[0] || null;
      o.target = t ? t.id : 0;
      o.chase.set = false;
    }
    return t;
  }

  // Per frame: mouse look (radians) and free-roam movement {f, r, up, fast}.
  o.update = (dt, look, move) => {
    if (o.freeze) {
      o.freeze.left -= dt;
      if (o.freeze.left <= 0) o.freeze = null;
      return;
    }
    const [dyaw, dpitch] = look;
    if (o.mode === "free") {
      const f = o.free;
      f.yaw += dyaw; f.pitch = Math.max(-1.55, Math.min(1.55, f.pitch + dpitch));
      const b = basis(f.yaw, f.pitch), sp = FLY_SPEED * (move.fast ? FLY_FAST : 1) * dt;
      for (let a = 0; a < 3; a++) f.p[a] += (b.fwd[a] * move.f + b.right[a] * move.r) * sp + (a === 1 ? move.up * sp : 0);
    } else if (o.mode === "chase") {
      o.chase.yaw += dyaw;
      o.chase.pitch = Math.max(-1.2, Math.min(0.8, o.chase.pitch + dpitch));
    }
  };

  // The camera for this frame: {eye, yaw, pitch, frame?, follow (player | null), first (bool), killer?}.
  // dt: the time since the last one (s; the chase camera's turn with a stunt car eases on it).
  // Callers hide `follow`'s body in first person.
  o.view = (players, map, dt = 0) => {
    if (o.freeze) {
      const k = players.find((r) => r.id === o.freeze.killer);
      const at = o.freeze.at;
      let { yaw, pitch } = o.freeze;
      if (k) {
        const d = [k.p[0] - at[0], k.p[1] + (k.c ? EYE_CROUCH : EYE) - 0.3 - at[1], k.p[2] - at[2]];
        yaw = Math.atan2(-d[0], -d[2]);
        pitch = Math.atan2(d[1], Math.hypot(d[0], d[2]));
      }
      return { eye: at, yaw, pitch, follow: null, first: false, killer: k || null };
    }
    if (o.mode === "overview") return { ...overview(map), follow: null, first: false };
    if (o.mode === "free") return { eye: [...o.free.p], yaw: o.free.yaw, pitch: o.free.pitch, follow: null, first: false };
    const t = followed(players);
    if (!t) return { ...overview(map), follow: null, first: false };
    const head = above(t.p, t.gv | 0, t.c ? EYE_CROUCH : EYE); // out of its floor: a wall in a gravity of its own
    if (o.mode === "first") {
      // Free roam starts from wherever you last watched.
      o.free.p = [...head]; o.free.yaw = t.yaw; o.free.pitch = t.pitch;
      return { eye: head, yaw: t.yaw, pitch: t.pitch, frame: frameOf(t.gv), follow: t, first: true }; // its view, in its frame
    }
    // chase: orbit behind the player, pulled in front of walls
    if (t.seatIn) return chaseCar(t, dt);
    o.car = null;
    if (!o.chase.set) { o.chase.yaw = t.yaw; o.chase.pitch = -0.25; o.chase.set = true; }
    const pivot = above(t.p, t.gv | 0, CHASE_HEIGHT - (t.c ? 0.5 : 0));
    const back = basis(o.chase.yaw, o.chase.pitch).fwd.map((v) => -v);
    const hit = raycast(pivot, back, CHASE_DIST);
    const dist = hit ? Math.max(0.3, hit.t - 0.25) : CHASE_DIST;
    const eye = pivot.map((v, i) => v + back[i] * dist);
    o.free.p = [...eye]; o.free.yaw = o.chase.yaw; o.free.pitch = o.chase.pitch;
    return { eye, yaw: o.chase.yaw, pitch: o.chase.pitch, follow: t, first: false };
  };

  // The chase camera on a driver: the driver's own (carcam.js chaseEye) about its car as
  // drawn (t.seatIn, cars.js seat), the orbit turning with the car; on a stunt road in
  // the road's frame (stuntFrame, cl_carcam_tilt: the road under the screen's bottom through a
  // loop's top or a corkscrew, never inside the deck), pulled in front of what is behind.
  function chaseCar(t, dt) {
    const c = t.seatIn;
    // Another car, or this one put elsewhere (a respawn, a reset: CAR_JUMP in a frame): start
    // over there, lined up with it.
    if (o.car?.id !== t.id || (o.car.p && Math.hypot(...c.p.map((v, i) => v - o.car.p[i])) > CAR_JUMP)) o.car = { id: t.id, y: null, stunt: {} };
    o.car.p = [...c.p];
    const frame = stuntFrame(o.car.stunt, c.q, dt, c.q ? tilt(c.p, !!c.air) : undefined);
    const head = frame ? frameHeading(frame, c.q) : c.y;
    if (!o.chase.set || o.car.y === null) { o.chase.yaw = head; o.chase.pitch = -0.25; o.chase.set = true; }
    else o.chase.yaw += Math.atan2(Math.sin(head - o.car.y), Math.cos(head - o.car.y));
    o.car.y = head;
    const want = chaseEye(c.spec, c.p, o.chase.yaw, o.chase.pitch, frame);
    // In front of whatever hides the car from it (carcam.js unoccluded: from inside the car).
    const cu = c.q && (c.q[0] || c.q[1] || c.q[2] || c.q[3]) ? QRot(c.q, [0, 1, 0]) : [0, 1, 0];
    const eye = unoccluded(o.car, c.p.map((v, i) => v + cu[i]), want, raycast, dt);
    o.free.p = [...eye]; o.free.yaw = o.chase.yaw; o.free.pitch = o.chase.pitch;
    return { eye, yaw: o.chase.yaw, pitch: o.chase.pitch, frame, follow: t, first: false };
  }

  return o;
}

// Top-down view of the whole map: centred on its boxes, high enough to see them all.
export const BACKDROP_BELOW = 20; // m under the lowest spawn: a box topping out lower is backdrop (a sea, a void's floor)

// The fog scale of an overview past the renderer's far plane (its haze over half a kilometre).
export const OVERVIEW_HAZE = 0.3;

export function overview(map) {
  const b = playBounds(map);
  if (!b) return { eye: [0, 75, 0.01], yaw: 0, pitch: -1.5 };
  const { x0, x1, z0, z1 } = b, size = Math.max(x1 - x0, z1 - z0), h = size * 0.95;
  // far: past the renderer's 400 m when the map is that big (rc_infinite_loop's lap),
  // so its far corners are drawn, not clipped to sky; and through less of the haze
  // (OVERVIEW_HAZE: from that far up the map's fog would grey the lap out).
  return { eye: [(x0 + x1) / 2, h, (z0 + z1) / 2 + 0.01], yaw: 0, pitch: -1.5, ...(h * 1.5 > 400 ? { far: Math.ceil(h * 1.5), haze: OVERVIEW_HAZE } : {}) };
}

// The footprint of what is played on (x0, x1, z0, z1, y1: the highest top), or null for
// no geometry: the boxes, but a backdrop far below (rc_ci_pipeline's data sea, 520 m
// across) left out, and the stunt roads (their hulls). The overview and the Maps
// screen's previews (maps.js) frame it.
export function playBounds(map) {
  if (!map?.boxes?.length && !map?.roads?.length) return null;
  const ys = (map.spawns || []).map((p) => p[1]);
  const floor = ys.length ? Math.min(...ys) - BACKDROP_BELOW : -Infinity;
  const boxes = map.boxes || [], play = boxes.filter((b) => b.max[1] >= floor);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, y1 = -Infinity;
  for (const b of [...(play.length ? play : boxes), ...roadHulls(map)]) {
    x0 = Math.min(x0, b.min[0]); x1 = Math.max(x1, b.max[0]);
    z0 = Math.min(z0, b.min[2]); z1 = Math.max(z1, b.max[2]);
    y1 = Math.max(y1, b.max[1]);
  }
  return x0 < Infinity ? { x0, x1, z0, z1, y1 } : null;
}
