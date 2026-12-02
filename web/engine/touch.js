// Touch controls for phones and tablets: a pure gesture router. Fingers come
// in as down/move/up with an id and a position (CSS px); what they do goes out
// as held game commands and look deltas, so touch drives exactly the commands
// the keyboard and the mouse do (the caller presses virtual input codes for
// them: TOUCH + cmd, engine/input.js; the binds and controls are unchanged).
//
//   left half, free:   a floating stick where the finger lands: 8 directions
//                      like WASD; a light push walks (+speed), a far one runs
//   right half, free:  drag to look (px -> mouse counts, lookCounts); with
//                      fireTap() (touch_fire_mode tap) a double tap held
//                      fires: a quick tap, then within TAP.gap ms a second
//                      finger down near it holds +attack while it stays down
//                      and still looks (spray control). A plain drag, a slow
//                      second touch or a far one only looks: looking never
//                      shoots by accident (tapGesture)
//   a button:          hold (held while the finger is down), tap (pressed
//                      and released at once on down), toggle (each tap flips
//                      it held / released); aim: true also looks while held
//                      (fire: hold and drag to spray)
//   long: a tap button's long press (a weapon slot's: drop): held TAP.long ms
//                      without sliding off (TAP.slop px), tap(long) too, once,
//                      and onLong(long) (the haptic tick, the toast); checked
//                      on each command built (sent()), so no timers
//   JUMP, DUCK toggled: lets go of the toggle and jumps standing (one thumb
//                      can't hold both; the rules never jump crouched on the
//                      ground, internal/game MoveInput). The command that
//                      stands up is still crouched there, so the jump waits
//                      for the next one: sent() after each command built.
//
// Driving (drive() names the steer mode: arrows, slider or tilt; null on foot):
//
//   left half, free:   the pedals: a finger is gas over pedalSplit of the
//                      height (boost too over boostSplit), brake/reverse under
//                      it, and slides between them without lifting
//   right half, free:  steering. arrows: left of steerSplit of the width
//                      steers left, right of it right (+moveleft/+moveright,
//                      the keys' A/D: the car smooths them as it does a key);
//                      slider: the finger's sideways drag from where it
//                      landed is an analog steer (axes().r), a dead zone in
//                      the middle, back to 0 on release; tilt: the phone's
//                      roll steers (tilt(), createTilt), the right half looks
//   a button:          as on foot (the handbrake, the car's weapons, FIRE)
//
// No timers: what a gesture does depends on positions, the commands sent
// (sent()) and, for the double tap, the time each finger went down and up
// (now(): performance.now, the virtual clock in a lockstep scenario).

export const TOUCH = "Touch:"; // the input code of a touch command: TOUCH + "+jump", TOUCH + "reload"

// A button that first lets go of a toggle: JUMP stands up from a toggled DUCK.
const RELEASES = { "+jump": "+duck" };

// The stick's movement from the finger's offset (dx right, dy down, px) from
// where it landed, radius r (px): {f, r: -1|0|1 (forward, right), walk, mag}.
// Inside the dead zone nothing; up to `run` of the radius walks (quiet, CS
// +speed); past it runs. Eight 45° sectors, as the keys give.
export function stickDirs(dx, dy, radius, { dead = 0.2, run = 0.6 } = {}) {
  const mag = Math.hypot(dx, dy) / radius;
  if (!(mag >= dead)) return { f: 0, r: 0, walk: false, mag: mag || 0 };
  const s = Math.round(Math.atan2(dx, -dy) / (Math.PI / 4)) & 7; // 0 forward, clockwise
  return { f: [1, 1, 0, -1, -1, -1, 0, 1][s], r: [0, 1, 1, 1, 0, -1, -1, -1][s], walk: mag < run, mag };
}

// The commands a stick state holds.
export function stickCmds({ f, r, walk }) {
  const out = [];
  if (f > 0) out.push("+forward");
  if (f < 0) out.push("+back");
  if (r > 0) out.push("+moveright");
  if (r < 0) out.push("+moveleft");
  if ((f || r) && walk) out.push("+speed");
  return out;
}

// A look drag of (dx, dy) px as mouse counts: touchSens degrees per px,
// whatever the mouse sensitivity (degPerCount: what one count turns, CS
// 0.022° x sensitivity; the counts go through it, zoom and invert included).
export function lookCounts(dx, dy, touchSens, degPerCount) {
  const k = touchSens / degPerCount;
  return [dx * k, dy * k];
}

// The pad. hold(cmd, on): a held command goes down / up; tap(cmd): a run-once
// command (or a held one pressed and released); look(dx, dy): px of look drag.
// width(): the layer's width (the stick is its left half). radius: the stick's.
// sent(): the caller built a command (a press waiting for the next one goes down).
// The drive layout, as fractions of the layer (the UI draws the pedals and the
// arrows where the pad reads them): pedals left of half the width, gas above
// pedalSplit of the height (boost above boostSplit), steering right of half,
// the arrows split at steerSplit; slider: its full lock at slideRange of the
// height away from where the finger landed, dead zone slideDead of that.
export const DRIVE = { boostSplit: 0.36, pedalSplit: 0.62, steerSplit: 0.78, slideRange: 0.22, slideDead: 0.08 };

// The pedals' commands for a finger at height y in a layer h high.
export function pedalCmds(y, h) {
  if (y >= h * DRIVE.pedalSplit) return ["+back"];
  return y < h * DRIVE.boostSplit ? ["+forward", "+boost"] : ["+forward"];
}

// The slider's steer for a finger dx px right of where it landed in a layer h
// high: -1..1, 0 in the dead zone, linear past it, in steps of 1/64.
export function slideSteer(dx, h) {
  const v = dx / (h * DRIVE.slideRange), a = Math.abs(v);
  if (!(a > DRIVE.slideDead)) return 0;
  const k = Math.min(1, (a - DRIVE.slideDead) / (1 - DRIVE.slideDead));
  return Math.sign(v) * Math.round(k * 64) / 64;
}

// The double tap that fires (touch_fire_mode tap): the first touch a tap
// (down and up within `tap` ms, moved under `slop` px), the second down within
// `gap` ms of its lift and within `near` px of it.
export const TAP = { tap: 250, gap: 250, slop: 16, near: 90, long: 500 };

// What a look finger's down is, given the last quick tap ({x, y, t}: where and
// when it lifted, or null) and now: "fire" (the double tap's second touch) or "look".
export function tapGesture(last, x, y, t) {
  if (!last || !(t - last.t <= TAP.gap) || t < last.t) return "look";
  return Math.hypot(x - last.x, y - last.y) <= TAP.near ? "fire" : "look";
}

export function createTouchPad({ hold, tap, look, width = () => 800, height = () => 400, radius = () => 60, drive = () => null, fireTap = () => false, now = () => 0, onLong = () => {} }) {
  const fingers = new Map(); // id -> {kind: "stick"|"look"|"button", ...}
  const held = new Map(); // cmd -> how many sources hold it
  const toggled = new Set();
  const waiting = []; // {id, cmd, lifted}: presses for the next command (RELEASES)
  let stick = null; // {id, ox, oy, x, y, cmds}: the stick being pushed (drawn by the UI)
  let tiltR = 0; // the tilt's steer (tilt mode)
  let lastTap = null; // {x, y, t}: the last quick tap on the look half (the double tap's first)
  let autoHeld = false; // auto-fire (touch_fire_mode auto) holds the trigger
  // A finger's commands follow it (a pedal, an arrow): what it holds now swaps for cmds.
  function follow(f, cmds) {
    for (const c of f.cmds) if (!cmds.includes(c)) up(c);
    for (const c of cmds) if (!f.cmds.includes(c)) down(c);
    f.cmds = cmds;
  }
  const arrowCmds = (x) => [x < width() * DRIVE.steerSplit ? "+moveleft" : "+moveright"];
  const fingerOf = (kind) => [...fingers.values()].find((f) => f.kind === kind);
  const up = (cmd) => { const n = (held.get(cmd) || 0) - 1; if (n > 0) held.set(cmd, n); else { held.delete(cmd); hold(cmd, false); } };
  const down = (cmd) => { const n = held.get(cmd) || 0; held.set(cmd, n + 1); if (!n) hold(cmd, true); };
  function setStick(cmds) {
    for (const c of stick.cmds) if (!cmds.includes(c)) up(c);
    for (const c of cmds) if (!stick.cmds.includes(c)) down(c);
    stick.cmds = cmds;
  }
  const pad = {
    // A finger went down at (x, y) on a button ({cmd, mode, aim}) or on the free area (null).
    down(id, x, y, button = null) {
      if (fingers.has(id)) pad.up(id);
      if (button) {
        const { cmd, mode = "hold", aim = false, long = null } = button;
        if (mode === "tap") { tap(cmd); fingers.set(id, { kind: "look", x, y, aim, dead: !aim, long, t0: now(), x0: x, y0: y }); return; }
        if (mode === "toggle") {
          if (toggled.has(cmd)) { toggled.delete(cmd); up(cmd); } else { toggled.add(cmd); down(cmd); }
          fingers.set(id, { kind: "look", x, y, dead: true });
          return;
        }
        const t = RELEASES[cmd];
        if (t && toggled.has(t)) { // stand up in this command, press in the next
          toggled.delete(t); up(t);
          waiting.push({ id, cmd, lifted: false });
          fingers.set(id, { kind: "button", cmd, x, y, aim, waiting: true });
          return;
        }
        down(cmd);
        fingers.set(id, { kind: "button", cmd, x, y, aim });
        return;
      }
      const mode = drive();
      if (mode) {
        if (x < width() / 2) {
          if (!fingerOf("pedal")) { const f = { kind: "pedal", x, y, cmds: [] }; fingers.set(id, f); follow(f, pedalCmds(y, height())); return; }
        } else if (mode === "arrows" && !fingerOf("arrow")) { const f = { kind: "arrow", x, y, cmds: [] }; fingers.set(id, f); follow(f, arrowCmds(x)); return; }
        else if (mode === "slider" && !fingerOf("slide")) { fingers.set(id, { kind: "slide", ox: x, x, y, r: 0 }); return; }
        fingers.set(id, { kind: "look", x, y, dead: mode !== "tilt" }); // tilt: the right half aims
        return;
      }
      if (x < width() / 2 && !stick) {
        stick = { id, ox: x, oy: y, x, y, cmds: [] };
        fingers.set(id, { kind: "stick" });
        return;
      }
      const t = now();
      if (fireTap() && tapGesture(lastTap, x, y, t) === "fire") {
        lastTap = null;
        down("+attack");
        fingers.set(id, { kind: "look", x, y, fire: true });
        return;
      }
      fingers.set(id, { kind: "look", x, y, t0: t, x0: x, y0: y, free: true });
    },
    move(id, x, y) {
      const f = fingers.get(id);
      if (!f) return;
      if (f.kind === "stick") {
        // The stick follows a finger dragged past its rim (a floating stick never runs out).
        const r = radius(), dx = x - stick.ox, dy = y - stick.oy, d = Math.hypot(dx, dy);
        if (d > r) { stick.ox = x - (dx / d) * r; stick.oy = y - (dy / d) * r; }
        stick.x = x; stick.y = y;
        setStick(stickCmds(stickDirs(x - stick.ox, y - stick.oy, r)));
        return;
      }
      if (f.kind === "pedal") { follow(f, pedalCmds(y, height())); f.x = x; f.y = y; return; }
      if (f.kind === "arrow") { follow(f, arrowCmds(x)); f.x = x; f.y = y; return; }
      if (f.kind === "slide") { f.x = x; f.y = y; f.r = slideSteer(x - f.ox, height()); return; }
      if (f.long && Math.hypot(x - f.x0, y - f.y0) >= TAP.slop) f.long = null; // slid off: no long press
      if ((f.kind === "look" && !f.dead) || (f.kind === "button" && f.aim)) {
        const dx = x - f.x, dy = y - f.y;
        if (dx || dy) look(dx, dy);
      }
      f.x = x; f.y = y;
    },
    up(id) {
      const f = fingers.get(id);
      if (!f) return;
      fingers.delete(id);
      if (f.kind === "stick") { setStick([]); stick = null; }
      else if (f.cmds) follow(f, []); // a pedal, an arrow
      else if (f.waiting) { const w = waiting.find((w) => w.id === id && !w.lifted); if (w) w.lifted = true; } // a tap quicker than a command
      else if (f.kind === "button") up(f.cmd);
      else if (f.fire) up("+attack");
      else if (f.free) { // a quick tap here is a double tap's first
        const t = now();
        lastTap = t - f.t0 <= TAP.tap && Math.hypot(f.x - f.x0, f.y - f.y0) < TAP.slop ? { x: f.x, y: f.y, t } : null;
      }
    },
    // A command was built: the presses waiting for it go down (a lifted one as a tap).
    sent() {
      const t = now();
      for (const f of fingers.values()) if (f.long && t - f.t0 >= TAP.long) { const c = f.long; f.long = null; tap(c); onLong(c); }
      for (const w of waiting.splice(0)) {
        if (w.lifted) { tap(w.cmd); continue; }
        const f = fingers.get(w.id);
        if (!f?.waiting) continue;
        f.waiting = false;
        down(w.cmd);
      }
    },
    // Auto-fire's trigger (createAutoFire, main.js each command): a source of +attack like a finger.
    autoFire(on) {
      if (on === autoHeld) return;
      autoHeld = on;
      if (on) down("+attack"); else up("+attack");
    },
    // Every finger lifted and every toggle off (the controls hide: a menu opened).
    reset() {
      pad.autoFire(false);
      for (const id of [...fingers.keys()]) pad.up(id);
      waiting.length = 0;
      for (const c of [...toggled]) { toggled.delete(c); up(c); }
      tiltR = 0;
      lastTap = null;
    },
    // The tilt's steer (-1..1, tilt mode; main.js from createTilt).
    tilt(r) { tiltR = r; },
    // The analog axes driving: {r} the slider's or the tilt's steer, or null (arrows, on foot).
    axes() {
      const mode = drive();
      if (mode === "tilt") return { r: tiltR };
      if (mode === "slider") { const f = fingerOf("slide"); return { r: f ? f.r : 0 }; }
      return null;
    },
    // What the drive layer draws: the pedal and the arrow held, the slider's finger.
    driveView() {
      const p = fingerOf("pedal"), a = fingerOf("arrow"), sl = fingerOf("slide");
      return { pedal: p ? (p.cmds.includes("+back") ? "brake" : p.cmds.includes("+boost") ? "boost" : "gas") : null,
        arrow: a ? (a.cmds[0] === "+moveleft" ? "left" : "right") : null, slide: sl ? { ox: sl.ox, x: sl.x, y: sl.y, r: sl.r } : null, tilt: tiltR };
    },
    stick: () => stick && { ox: stick.ox, oy: stick.oy, x: stick.x, y: stick.y, r: radius() },
    toggled: (cmd) => toggled.has(cmd),
    // Whether a double tap's finger holds the trigger (the layer lights a ring there).
    tapFiring: () => [...fingers.values()].some((f) => f.fire),
    autoFiring: () => autoHeld,
    held: () => [...held.keys()],
  };
  return pad;
}

// Gyro aiming: a DeviceMotion rotationRate (deg/s about the device's own axes, as
// browsers report it and the spec says since 2017: alpha about x, portrait right;
// beta about y, portrait up; gamma about z, out of the screen. Not the orientation
// event's Euler order, z x y: read so, a phone held in landscape turned the view
// when pitched, tk_b3b567a6) over dt seconds as a turn in degrees [right, down]
// (the mouse's sense: +x turns right, +y looks down), for the screen's
// orientation angle (screen.orientation.angle: 0 portrait, 90 landscape with the
// top of the phone to the left, 270 to the right, 180 upside down). The turn
// about the screen's up is yaw, about its right pitch; about its normal (a
// wheel) nothing. Turning the phone turns the view the same way, sens times as far.
export function gyroTurn(rate, dt, angle, sens = 1) {
  const x = (rate?.alpha || 0) * dt * sens, y = (rate?.beta || 0) * dt * sens;
  switch (((angle % 360) + 360) % 360) {
    case 90: return [-x, y]; // the screen's up is device x, its right device -y
    case 270: return [x, -y]; // up -x, right y
    case 180: return [y, x]; // up -y, right -x
    default: return [-y, -x]; // portrait: up y, right x
  }
}

// Gyro aiming over time: gyroTurn with the screen's current angle on every
// reading, so the screen turning mid-game switches the axes at once. A new angle
// hushes `settle` readings (the phone still swinging into place: no view jump),
// and a phone turned like a wheel (mostly about its screen's normal, faster than
// `wheel` deg/s: on its way to the other landscape, before the screen flips) aims
// nothing.
export function createGyro({ settle = 6, wheel = 90 } = {}) {
  let angle = null, hush = 0;
  return {
    reset() { angle = null; hush = 0; },
    sample(rate, dt, ang, sens = 1) {
      const a = ((ang % 360) + 360) % 360;
      if (angle !== null && a !== angle) hush = settle;
      angle = a;
      if (hush > 0) { hush--; return [0, 0]; }
      const z = Math.abs(rate?.gamma || 0);
      if (z > wheel && z > 2 * Math.hypot(rate?.alpha || 0, rate?.beta || 0)) return [0, 0];
      return gyroTurn(rate, dt, a, sens);
    },
  };
}

// Tilt steering (touch_steer tilt): the phone turned like a wheel in the
// screen's plane. g: DeviceMotion accelerationIncludingGravity (m/s², device
// axes: x right, y up the portrait screen, z out of it; at rest it points up,
// away from the ground), angle: screen.orientation.angle. Returns the roll in
// degrees: 0 with the screen's up pointing up, positive turned clockwise (the
// right side down); null held near flat (no wheel to read).
export function screenRoll(g, angle) {
  const x = g?.x || 0, y = g?.y || 0;
  let ux, uy; // the up vector in screen axes (x right, y up)
  switch (((angle % 360) + 360) % 360) {
    case 90: ux = -y; uy = x; break; // device x points up, device y left
    case 270: ux = y; uy = -x; break;
    case 180: ux = -x; uy = -y; break;
    default: ux = x; uy = y;
  }
  if (Math.hypot(ux, uy) < 3) return null; // near flat: under ~18° from lying down
  return (Math.atan2(-ux, uy) * 180) / Math.PI;
}

// The tilt steering's state: calibrated on the first reading (boarding:
// reset()), full lock `range` degrees either side of that, a small dead zone.
// The screen turning (another orientation angle) calibrates anew and holds
// the steer at 0 for `settle` readings instead of a swerve.
export function createTilt({ range = 25, dead = 2, settle = 10 } = {}) {
  let zero = null, angle = null, hush = 0;
  return {
    reset() { zero = null; angle = null; hush = 0; },
    // One reading: the steer -1..1 (steps of 1/64).
    sample(g, ang) {
      const roll = screenRoll(g, ang);
      if (roll === null) return 0;
      if (angle !== null && ang !== angle) { zero = null; hush = settle; }
      angle = ang;
      if (zero === null) zero = roll;
      if (hush > 0) { hush--; zero = roll; return 0; }
      let d = roll - zero;
      d = ((d + 540) % 360) - 180;
      const a = Math.abs(d);
      if (a <= dead) return 0;
      return Math.sign(d) * Math.round(Math.min(1, (a - dead) / (range - dead)) * 64) / 64;
    },
    calibrated: () => zero !== null,
  };
}

// The touch layout (touch_layout; Options → Controls → Touch → Edit layout):
// where the player moved the buttons, per orientation (L landscape, P
// portrait), each as its centre in fractions of the screen. A text cvar:
// "L.fire:0.520,0.640 P.jump:0.900,0.300"; "" is the default layout.
export const MOVABLE = ["fire", "fireleft", "jump", "duck", "zoom", "reload", "use"];
const clamp01 = (v) => Math.min(1, Math.max(0, v));

// The layout text as {L: {fire: [x, y]}, P: {...}}; entries that don't parse are dropped.
export function parseLayout(text) {
  const out = { L: {}, P: {} };
  for (const e of String(text ?? "").trim().split(/\s+/)) {
    const m = /^([LP])\.([a-z]+):(-?[\d.]+),(-?[\d.]+)$/.exec(e);
    if (!m || !MOVABLE.includes(m[2])) continue;
    const x = parseFloat(m[3]), y = parseFloat(m[4]);
    if (Number.isFinite(x) && Number.isFinite(y)) out[m[1]][m[2]] = [clamp01(x), clamp01(y)];
  }
  return out;
}

// A layout as its text (sorted, 3 decimals: the same layout is the same text).
export function layoutText(l) {
  const out = [];
  for (const o of ["L", "P"]) for (const k of MOVABLE) { const p = l?.[o]?.[k]; if (p) out.push(`${o}.${k}:${p[0].toFixed(3)},${p[1].toFixed(3)}`); }
  return out.join(" ");
}

// The orientation key of a w x h screen.
export const orientOf = (w, h) => (w >= h ? "L" : "P");

// A button of size bw x bh dragged to centre (x, y) px on a w x h screen: its
// centre as fractions, kept so the whole button stays on the screen.
export function placeButton(x, y, bw, bh, w, h) {
  const cx = Math.min(w - bw / 2, Math.max(bw / 2, x)), cy = Math.min(h - bh / 2, Math.max(bh / 2, y));
  return [Math.round((cx / w) * 1000) / 1000, Math.round((cy / h) * 1000) / 1000];
}

// Auto-fire (touch_fire_mode auto, the trigger only: no aim assist; the server
// checks every shot as any other): fed once per command whether an enemy's
// hit box is under the crosshair (main.js autoTarget) and the time, it says
// whether the trigger is held. On target `delay` ms first; an automatic
// weapon then holds it, a semi-automatic, burst or bolt one is pressed and
// let go on alternate commands (each press a shot, as tapping the button).
// Off target lets go at once and the delay starts over.
export function createAutoFire() {
  let since = null, pulse = false;
  return {
    step(on, t, { delay = 0, auto = true } = {}) {
      if (!on) { since = null; pulse = false; return false; }
      if (since === null || t < since) since = t;
      if (t - since < delay) return false;
      if (auto) return true;
      pulse = !pulse;
      return pulse;
    },
    reset() { since = null; pulse = false; },
  };
}
