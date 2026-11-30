// Touch controls for phones and tablets: a pure gesture router. Fingers come
// in as down/move/up with an id and a position (CSS px); what they do goes out
// as held game commands and look deltas, so touch drives exactly the commands
// the keyboard and the mouse do (the caller presses virtual input codes for
// them: TOUCH + cmd, engine/input.js; the binds and controls are unchanged).
//
//   left half, free:   a floating stick where the finger lands: 8 directions
//                      like WASD; a light push walks (+speed), a far one runs
//   right half, free:  drag to look (px -> mouse counts, lookCounts)
//   a button:          hold (held while the finger is down), tap (pressed
//                      and released at once on down), toggle (each tap flips
//                      it held / released); aim: true also looks while held
//                      (fire: hold and drag to spray)
//   JUMP, DUCK toggled: lets go of the toggle and jumps standing (one thumb
//                      can't hold both; the rules never jump crouched on the
//                      ground, internal/game MoveInput). The command that
//                      stands up is still crouched there, so the jump waits
//                      for the next one: sent() after each command built.
//
// No timers and no clocks: what a gesture does depends on positions and the
// commands sent (sent()) only, so a lockstep scenario plays the same.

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
export function createTouchPad({ hold, tap, look, width = () => 800, radius = () => 60 }) {
  const fingers = new Map(); // id -> {kind: "stick"|"look"|"button", ...}
  const held = new Map(); // cmd -> how many sources hold it
  const toggled = new Set();
  const waiting = []; // {id, cmd, lifted}: presses for the next command (RELEASES)
  let stick = null; // {id, ox, oy, x, y, cmds}: the stick being pushed (drawn by the UI)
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
        const { cmd, mode = "hold", aim = false } = button;
        if (mode === "tap") { tap(cmd); fingers.set(id, { kind: "look", x, y, aim, dead: !aim }); return; }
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
      if (x < width() / 2 && !stick) {
        stick = { id, ox: x, oy: y, x, y, cmds: [] };
        fingers.set(id, { kind: "stick" });
        return;
      }
      fingers.set(id, { kind: "look", x, y });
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
      else if (f.waiting) { const w = waiting.find((w) => w.id === id && !w.lifted); if (w) w.lifted = true; } // a tap quicker than a command
      else if (f.kind === "button") up(f.cmd);
    },
    // A command was built: the presses waiting for it go down (a lifted one as a tap).
    sent() {
      for (const w of waiting.splice(0)) {
        if (w.lifted) { tap(w.cmd); continue; }
        const f = fingers.get(w.id);
        if (!f?.waiting) continue;
        f.waiting = false;
        down(w.cmd);
      }
    },
    // Every finger lifted and every toggle off (the controls hide: a menu opened).
    reset() {
      for (const id of [...fingers.keys()]) pad.up(id);
      waiting.length = 0;
      for (const c of [...toggled]) { toggled.delete(c); up(c); }
    },
    stick: () => stick && { ox: stick.ox, oy: stick.oy, x: stick.x, y: stick.y, r: radius() },
    toggled: (cmd) => toggled.has(cmd),
    held: () => [...held.keys()],
  };
  return pad;
}

// Gyro aiming: a DeviceMotion rotationRate (deg/s about the device's own axes:
// beta about x, portrait right; gamma about y, portrait up) over dt seconds as
// a turn in degrees [right, down] (the mouse's sense: +x turns right, +y looks
// down), for the screen's orientation angle (screen.orientation.angle: 0
// portrait, 90 landscape with the top of the phone to the left, 270 to the right).
// Turning the phone turns the view the same way, sens times as far.
export function gyroTurn(rate, dt, angle, sens = 1) {
  const b = (rate?.beta || 0) * dt * sens, g = (rate?.gamma || 0) * dt * sens;
  switch (((angle % 360) + 360) % 360) {
    case 90: return [-b, g]; // device x points up: about it is yaw; device y points left: pitch
    case 270: return [b, -g];
    case 180: return [g, b];
    default: return [-g, -b]; // portrait: device y up is yaw, x right is pitch
  }
}
