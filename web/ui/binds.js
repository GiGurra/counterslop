// Key binds: one store (settings.binds: code -> console command) behind both
// the Options → Controls menu and the console's bind/unbind. Game actions are
// console commands, CS style: "+cmd" ones are held (pressed while the key is
// down), plain ones run once on key down. One key per action.
//
// Codes are KeyboardEvent.code values plus MouseN (the raw DOM event.button: 0
// primary, 2 secondary, ...) and MWheelUp/MWheelDown.
//
// The car's actions (car: true; docs/racing.md) are a layer of their own:
// their codes are "car:<code>", and while you drive a car that key does the
// car's action instead of its on-foot one (Q fires the front item, not
// lastinv; Shift boosts, not walk). On foot the key does what it always did.
export const CAR = "car:";

export const ACTIONS = [
  { cmd: "+forward", label: "Move forward", def: "KeyW" },
  { cmd: "+back", label: "Move back", def: "KeyS" },
  { cmd: "+moveleft", label: "Strafe left", def: "KeyA" },
  { cmd: "+moveright", label: "Strafe right", def: "KeyD" },
  { cmd: "+jump", label: "Jump", def: "Space" },
  { cmd: "+duck", label: "Crouch", def: "ControlLeft" },
  { cmd: "+speed", label: "Walk (quiet)", def: "ShiftLeft" },
  { cmd: "+attack", label: "Fire (grenade: hold, let go to throw)", def: "Mouse0" },
  { cmd: "+zoom", label: "Zoom / scope (grenade: lob; both: medium)", def: "Mouse2" },
  { cmd: "reload", label: "Reload", def: "KeyR" },
  { cmd: "+use", label: "Defuse (hold)", def: "KeyE" },
  { cmd: "+hook", label: "Gravity Override hook (hold)", def: "KeyF" },
  { cmd: "+seat", label: "Boat: switch seat (driver / passenger), sit down", def: "KeyX" },
  { cmd: "carcam", label: "Car: chase / first-person camera", def: "KeyV" },
  { cmd: "+carfront", label: "Car: fire the front weapon (along the car's heading; while driving)", def: "car:Mouse2", alt: "car:KeyQ", car: true },
  { cmd: "+carrear", label: "Car: drop the rear item (mines, spikes, oil; while driving)", def: "car:KeyC", car: true },
  { cmd: "+boost", label: "Car: boost (while driving)", def: "car:ShiftLeft", car: true },
  { cmd: "carreset", label: "Car: reset when stuck (back on its wheels, onto the road; in a race a wreck: back on the last gate)", def: "car:Backspace", car: true },
  { cmd: "drop", label: "Drop weapon", def: "KeyG" },
  { cmd: "slot1", label: "Primary weapon", def: "Digit1" },
  { cmd: "slot2", label: "Sidearm", def: "Digit2" },
  { cmd: "slot3", label: "Melee", def: "Digit3" },
  { cmd: "slot4", label: "Grenades (next one)", def: "Digit4" },
  { cmd: "slot5", label: "The Big Diff (hold fire in a site to plant)", def: "Digit5" },
  { cmd: "lastinv", label: "Last weapon", def: "KeyQ" },
  { cmd: "invnext", label: "Next weapon", def: "MWheelDown" },
  { cmd: "invprev", label: "Previous weapon", def: "MWheelUp" },
  { cmd: "+showscores", label: "Scoreboard", def: "Tab" },
  { cmd: "teammenu", label: "Team select", def: "KeyM" },
  { cmd: "buymenu", label: "Buy menu", def: "KeyB" },
  { cmd: "garage", label: "Race garage: your car, its parts and the shop (any time; mid-race a pit stop)", def: "KeyH" },
  { cmd: "buyammo1", label: "Buy primary ammo", def: "Comma" },
  { cmd: "buyammo2", label: "Buy pistol ammo", def: "Period" },
  { cmd: "messagemode", label: "Chat (all)", def: "KeyY" },
  { cmd: "messagemode2", label: "Chat (team)", def: "KeyU" },
  { cmd: "radio", label: "Radio callouts", def: "KeyZ" },
  { cmd: "toggleconsole", label: "Console", def: "Backquote" },
];

// An action's alt: a second default key (the car's front weapon: RMB, and Q as before).
export const DEFAULT_BINDS = Object.fromEntries(ACTIONS.flatMap((a) => [[a.def, a.cmd], ...(a.alt ? [[a.alt, a.cmd]] : [])]));
const ACTION_CMDS = new Set(ACTIONS.map((a) => a.cmd));
export const CAR_CMDS = new Set(ACTIONS.filter((a) => a.car).map((a) => a.cmd));

// The key bound to a command, or "" when unbound.
export function keyFor(binds, cmd) {
  for (const [code, c] of Object.entries(binds)) if (c === cmd) return code;
  return "";
}

// Every key bound to a command (the first is keyFor's).
export function keysFor(binds, cmd) {
  return Object.entries(binds).filter(([, c]) => c === cmd).map(([code]) => code);
}

// Bind code to cmd. An action keeps a single key (its old key is freed); a code
// already bound to another command moves here. Returns {binds, moved: the
// command that lost this key, or null}.
export function bindKey(binds, code, cmd) {
  if (CAR_CMDS.has(cmd) && !code.startsWith(CAR)) code = CAR + code; // the car's layer
  const out = { ...binds };
  if (ACTION_CMDS.has(cmd)) for (const [c, v] of Object.entries(out)) if (v === cmd && c !== code) delete out[c];
  const prev = out[code];
  out[code] = cmd;
  return { binds: out, moved: prev && prev !== cmd ? prev : null };
}

export function clearAction(binds, cmd) {
  const out = { ...binds };
  for (const [c, v] of Object.entries(out)) if (v === cmd) delete out[c];
  return out;
}

// Stored form: only the differences from the defaults (null = a default key unbound),
// so new default binds still reach players who changed others.
export function bindsDiff(binds) {
  const out = {};
  for (const code of new Set([...Object.keys(DEFAULT_BINDS), ...Object.keys(binds)])) {
    if (binds[code] !== DEFAULT_BINDS[code]) out[code] = binds[code] ?? null;
  }
  return out;
}

export function applyDiff(diff) {
  const out = { ...DEFAULT_BINDS };
  for (const [code, cmd] of Object.entries(diff || {})) {
    if (cmd == null) delete out[code];
    else if (typeof cmd === "string") out[code] = cmd;
  }
  // A player who bound an action with a second default key (alt) to a key of their own
  // keeps just that: a default added later (RMB for the car's front weapon) doesn't join it.
  for (const a of ACTIONS) {
    if (!a.alt || !Object.entries(diff || {}).some(([code, cmd]) => cmd === a.cmd && code !== a.def && code !== a.alt)) continue;
    for (const code of [a.def, a.alt]) if (!(code in (diff || {})) && out[code] === a.cmd) delete out[code];
  }
  return out;
}

const NAMES = {
  MWheelUp: "Wheel up", MWheelDown: "Wheel down", Backquote: "§ / `", Space: "Space",
  ControlLeft: "Ctrl", ControlRight: "Right Ctrl", ShiftLeft: "Shift", ShiftRight: "Right Shift",
  AltLeft: "Alt", AltRight: "Right Alt", Escape: "Esc", Mouse0: "LMB", Mouse1: "MMB", Mouse2: "RMB",
};
export function keyName(code) {
  if (!code) return "unbound";
  if (code.startsWith(CAR)) code = code.slice(CAR.length);
  if (NAMES[code]) return NAMES[code];
  const m = /^Mouse(\d+)$/.exec(code);
  if (m) return `Mouse ${m[1]}`; // the number the browser reports
  return NAMES[code] || code.replace(/^Key/, "").replace(/^Digit/, "").replace(/(Left|Right)$/, " $1");
}

// Binds saved before v4 named mouse buttons MOUSE<event.button + 1>; now the
// code is the raw button: MOUSEk -> Mouse(k-1) (the same physical button).
export function migrateMouseCodes(diff) {
  const out = {};
  for (const [code, cmd] of Object.entries(diff || {})) {
    const m = /^MOUSE(\d+)$/.exec(code);
    out[m ? `Mouse${+m[1] - 1}` : code] = cmd;
  }
  return out;
}
