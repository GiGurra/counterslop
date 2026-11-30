# Phones and tablets: the touch controls

`cl_touch auto|on|off` (Options → Controls → Touch). `auto` turns them on where a
finger is the main pointer (`(pointer: coarse)`: phones, tablets; a touchscreen
laptop keeps its mouse). Regular maps first; driving a car has no touch layer yet.

## How touch becomes commands

Touch drives exactly the commands the keyboard and mouse do, so the prediction,
the server and the sim/cases see nothing new (simdiff shows no change):

- `web/engine/touch.js`: the pad, pure (no DOM, no clock; `touch.test.mjs`).
  Fingers come in as down/move/up with an id and a position; out go held
  commands, taps and look deltas. Left half: a floating stick where the finger
  lands, 8 directions like WASD; a light push adds `+speed` (walk), the base
  follows a finger dragged past its rim. Right half: drag to look,
  `touch_sensitivity` degrees per px (`lookCounts`). Buttons: hold, tap, toggle
  (DUCK), and `aim` (FIRE: hold and drag to spray). JUMP with DUCK toggled
  lets go of the toggle (DUCK shows off) and jumps standing: one thumb can't
  hold both, and the rules never jump crouched on the ground (`MoveInput`,
  internal/game/cmd_shared.go; Ctrl+Space doesn't either). The command that
  stands up is still crouched there and a jump is an edge, so the press waits
  for the next command: main.js calls `pad.sent()` after building each one (a
  tap lifted before it still jumps). Tap DUCK in the air for a crouch-jump.
- `web/engine/input.js`: the pad's commands are virtual input codes
  `Touch:<cmd>` (`touchHold`, `touchTap`), pressed and released like keys.
  `main.js` maps such a code to its command (not through the binds, so an
  unbound action still works), `game/controls.js` `down(cmd)` counts
  `Touch:<cmd>`; look goes in as mouse counts (`addLook`), so sensitivity,
  zoom sensitivity and Invert Y apply. A `Touch:+attack` press records the
  view at the tap like a click (subtick shot view).
- No pointer lock on a phone: in touch mode `input.lock()` / `input.unlock()`
  are a capture of our own, reported through `onLock` as the pointer lock's
  are (main.js never calls `document.exitPointerLock` itself). The mouse's own
  events don't count while touch is on.
- No "tap to play": the touch layer takes every finger (it covers the canvas
  and cancels its pointer/touch events), so a tap never reaches the canvas's
  click, and the capture needs no gesture anyway. Wherever a mouse would be
  asked to click to aim (`wantsAim`), main.js takes the capture back itself,
  every frame (`touchRecaptures`, ui/cursor.js): team select or chat closed,
  a map change from the Esc menu, the connection back, after a death or a
  respawn. The HUD's aim hint is the mouse's only (`aimHint`).
- The touch capture's release reports at once (`onLock(false)` inside
  `unlock()`; the pointer lock's comes later, on `pointerlockchange`), so an
  overlay sets its HUD state before it unlocks (team select, chat, the buy
  menu, the garage); unlocking first read as the player's Esc and opened the
  Esc menu under it (TEAM tapped while dead).
- `web/ui/touch.js`: the layer (Preact): pointer events to the pad, the stick
  drawn, the buttons (`data-cmd`, `data-mode`, `data-aim`), the weapon strip
  (slot taps), ☰ (the Esc menu), TAB; spectating: NEXT, CAM, TEAM. The HUD's
  buy badge is the buy button. It shows only in play with no menu, console or
  chat up (`touchShown`); hiding it lets go of everything (`pad.reset`).

## Gyro aiming

`touch_gyro 1` (+ `touch_gyro_sensitivity`, view degrees per phone degree):
`devicemotion` rotation rates, mapped by `screen.orientation.angle` to yaw and
pitch (`gyroTurn`), go in as look counts while in play. iOS asks for motion
access; that needs a tap, so it is asked when the option is ticked and on PLAY.

## Phone size

`@media (max-height: 500px)`: compact menus (title and Esc menus' buttons in
rows), overlays scroll if they must. `body.touch`: no key help, "tap" texts,
no F-keys on vote cards, the radar smaller and higher, the slot list becomes
the strip, the ammo above it. Held upright: a "turn your phone" hint; fullscreen
on Android also locks landscape. `PHONE_DEFAULTS` (ui/settings.js): lighter
graphics on a coarse-pointer device, only for what the player hasn't set:
75 % render scale, hard 1024² sun shadows in one cascade (the desktop's second cascade
costs +40-65 % GPU time on an iGPU: docs/profiling.md "Default graphics"), no casing
shadows, lamp shadows only where the map flags them, no lamp shadows of players.

## Tests

- Unit: `web/engine/touch.test.mjs` (stick, look, gyro, pad), input.test.mjs
  (touch capture), ui/cursor.test.mjs (`touchRecaptures`, `aimHint`), controls.test.mjs (touch codes), settings.test.mjs.
- Scenarios with `"touch": true` (CDP touch emulation, a mobile viewport whose
  screen turns with it: wider than tall is landscape, angle 90) and the steps
  `touch` (fingers `{"id", "at": [x, y]}` or `{"id", "on": selector}`), `touchUp`,
  `touchOn` (a tap): `touch-controls`, `touch-menus`, `touch-gyro`,
  `touch-respawn` (a death and respawn in warmup and in a live round with TEAM
  tapped while dead, a fall into the void, a map change from ☰: the capture
  holds, no hint)
  (`deviceMotion` in testapi). The testapi state's `touch` has what the layer
  holds and shows (`captured`: the touch capture, `aimHint`: the hint's text), `touch.overflow` the panels that don't fit the screen.
- Case `touch-console` covers the cvars.
