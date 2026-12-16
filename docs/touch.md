# Phones and tablets: the touch controls

`cl_touch auto|on|off` (Options → Controls → Touch). `auto` turns them on where a
finger is the main pointer (`(pointer: coarse)`: phones, tablets; a touchscreen
laptop keeps its mouse). In a car the layer swaps to the drive layout (below).

## How touch becomes commands

Touch drives exactly the commands the keyboard and mouse do, so the prediction,
the server and the sim/cases see nothing new (simdiff shows no change):

- `web/engine/touch.js`: the pad, pure (no DOM, no clock; `touch.test.mjs`).
  Fingers come in as down/move/up with an id and a position; out go held
  commands, taps and look deltas. Left half: a floating stick where the finger
  lands, 8 directions like WASD; a light push adds `+speed` (walk), the base
  follows a finger dragged past its rim. Right half: drag to look,
  `touch_sensitivity` degrees per px (`lookCounts`). Fire without the FIRE
  button (`touch_fire_mode`, below). Buttons: hold, tap, toggle
  (DUCK), and `aim` (FIRE: hold and drag to spray; USE: steer the hook's swing). JUMP with DUCK toggled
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

## USE: use, or the hook

The touch USE (on foot) holds `+usehook`, a touch control's own command (no key, not in
the binds): the command carries USE plus `BtnUseHook` (controls.js). With something in use
range it is E: take the weapon in sight, get into a car or a boat, draw and plant The Big
Diff in a site, defuse, grab or restock a GPU. With nothing in range it fires the Gravity
Override's hook instead, held while held, so a phone has the hook without a button of its
own (tk_84f95075). It is an `aim` button like FIRE: hold and drag to steer the swing (the
same look path and `touch_sensitivity`). The keyboard's E and F stay apart (no flag).

- Who decides "nothing in range": the server, with the checks the use actions themselves
  make (`useTarget`, internal/game/usetarget.go). It sets `Cmd.UseT` on every command it runs
  and sends its verdict in every self-snapshot (`me.ut`); the prediction keeps the newest one
  on each command (main.js `cmd.ut`, local, not on the wire) for the shared rule `UseHook`
  (cmd_shared.go, generated to the client): fire on USE's down edge with nothing in range,
  hold while the hook is latched. A use target coming into range mid-swing doesn't drop it,
  and the held USE doesn't start using it then (`UseButtons`: the use rules don't see a USE
  that works the hook). Without the boots (a map without the hook) USE is E; out of energy
  the press fires nothing, as +hook's doesn't. A target that appears or goes within a
  snapshot's lag of the press is mispredicted once and corrected (reconcile).
- No cvar: the hook had no touch control before, and with something to use USE does
  exactly what it did.
- Tests: usetarget_test.go (the rule, a site, mid-swing, no boots), sim/cases `use-hook`
  (go + js: E doesn't hook, USE hooks and flips onto the wall) and `use-hook-board` (go: a
  boat in reach boards), controls.test.mjs, scenario `touch-use-hook` (de_serverless: the
  hook from USE, a drag turning the view, letting go; a weapon in sight taken).

## Firing without moving the aim thumb

The FIRE button sits up the right side, where the aiming thumb has to leave
the look area to press it. `touch_fire_mode` (Options → Controls → Touch,
"Fire"; the modes the mobile shooters offer: Fortnite's Tap Anywhere /
Dedicated Button, CoD Mobile's Simple / Advanced):

- `tap` (the default): **double tap and hold** on the look half. A quick tap
  (down and up within `TAP.tap` 250 ms, moved under 16 px), then a second
  finger down within `TAP.gap` 250 ms of its lift and within 90 px of it
  holds `+attack` while it stays down; it still looks, so the drag is spray
  control (`tapGesture`, the pad's `fireTap`). A plain drag, a long first
  press, a slow or far second touch only look: looking never shoots by
  accident. The FIRE button lights while it fires (it is the same
  `Touch:+attack`), and FIRE still works.
- `button`: only the FIRE button fires (as before).
- `auto` (opt-in: it's a competitive game): it fires by itself while the
  crosshair is on an enemy's hit box (main.js `autoTarget`: the server's ray
  test on the pose we see, as a shot predicts its hit; no wall (`phys.raycast`)
  or smoke core before it, never a teammate), within `touch_autofire_range`
  (default 40 m, and the gun's range) after `touch_autofire_delay` ms on
  target (default 100). The trigger only, no aim assist: the server checks
  each shot as any other. An automatic gun holds the trigger; semi, burst and
  bolt guns are pressed every other command (`createAutoFire`); grenades and
  The Big Diff never. It is another source of `+attack` in the pad
  (`autoFire`), so FIRE still works beside it.

A **left FIRE** (`touch_fire_left`, off by default: Options → Controls → Touch,
PUBG Mobile's layout): a second FIRE on the left edge under the radar, the
left thumb's, while the right one aims; it aims too when dragged, as FIRE does.
Off by default because it takes part of the stick's half: a thumb landing
there to move would fire.

**The layout editor** (Options → Controls → Touch → EDIT LAYOUT, in a match):
back in play with the layer dimmed and its buttons dashed; a finger drags a
button (nothing is pressed while editing), RESET puts this orientation's back,
DONE returns to play. Where they went is `touch_layout`, a text cvar:
`L.fire:0.520,0.640 P.jump:0.900,0.300`, each moved button's centre as
fractions of the screen per orientation (L landscape, P portrait; `fire`,
`fireleft`, `jump`, `duck`, `zoom`, `reload`, `use`), kept whole on the screen
(`placeButton`); `touch_layout default` (or RESET in Options) puts them all
back. So FIRE can sit by the middle, or up top for a claw grip.

The pad's only clock is `now()` (main.js: `performance.now`, the virtual clock
in a lockstep scenario), read on a finger's down and up: no timers.

## Weapons on the floor and dropping

- **Long press a weapon slot** (the strip, `TAP.long` 500 ms without sliding
  off): drops it, as G does (`drop`, the same action). The press switches to
  that slot at once as a tap does, so the drop is the gun in hand: a long
  press on another slot draws it and drops it. The pad checks the time on
  each command built (`sent()`), no timers; `onLong` (main.js) gives a haptic
  tick (`navigator.vibrate`, Android) and "Dropped <gun>" in the feed. The
  knife (`melee`) isn't dropped (arsenal.drop), so no word either.
- **SWAP / TAKE**: looking at a floor weapon USE would take (`AimedItem`, as
  the server picks it; rounds.js `take`), a button over the ammo says
  `SWAP <gun>` (its slot is full: ours goes to the floor where it lay) or
  `TAKE <gun>`; a tap is USE. It replaces the HUD's "USE: take" hint on touch.

## Driving

Seated in a car (any map, any type, boats' and hovercraft's too: `me.car`),
the touch layer swaps to the drive layout (`DriveControls` in ui/touch.js,
`drive()` in the pad; main.js `updateTouchDrive` follows getting in and out).
It drives the commands the keys do: no new command bits, no gameplay code in
JS (`CarInputOf`: the move axes are throttle and steer, jump the handbrake).

- **Left half: the pedals.** Where a finger is, not what it landed on: over
  `DRIVE.pedalSplit` of the height gas (`+forward`), the top band (over
  `boostSplit`) gas and `+boost`, under it brake/reverse (`+back`). The
  finger slides between them without lifting (`pedalCmds`). HANDBRAKE (`+jump`)
  sits beside them.
- **Right half: steering, `touch_steer`** (Options → Controls → Touch):
  - `arrows` (the default): left of `DRIVE.steerSplit` of the width steers left
    (`+moveleft`), right of it right, slid across without lifting: A/D, and the
    car smooths them as it does the keys.
  - `slider`: the finger's sideways drag from where it landed is an analog
    steer (`slideSteer`: full lock at `slideRange` of the height, a dead zone,
    steps of 1/64, straight again on release). It rides in the command's `r`
    (a float already; the server clamps it to -1..1); `controls.buildCmd`
    takes it from `pad.axes()` when no key steers.
  - `tilt`: the phone turned like a wheel in the screen's plane
    (`screenRoll`: DeviceMotion gravity in the screen's axes by
    `screen.orientation.angle`, so either landscape works), full lock at 25°,
    a 2° dead zone, calibrated on the first reading after getting in
    (`createTilt`). Should the screen still rotate mid-drive, it calibrates
    anew and steers straight for a few readings instead of swerving. Gyro
    aiming is off while tilting; the right half aims (drag) instead.
    While seated main.js locks the screen's current landscape
    (`screen.orientation.lock`: Android Chrome in fullscreen; refused
    elsewhere, ignored) and lets go on getting out. iOS Safari has no lock: full
    lock (25°) is well under its auto-rotate tilt, or lock rotation in
    Control Centre (the option's help says so).
- Up the right side, clear of the road: FIRE (the gun; hold and drag aims),
  FRONT (`+carfront`), REAR (`+carrear`), R, RESET over it (`carreset`: stuck, back on the wheels); along the top ☰, TAB, CAM
  (`carcam`), OUT (`+use`: gets out where the race allows; mid-race it is
  greyed, `carHud().locked`, and a tap says why). The view follows the car
  (`cl_carcam_follow auto`: on with touch; docs/racing.md): a drag (FIRE, or the
  right half when tilting) looks around, a second after it springs back. Air control on a
  stunt map is the same commands: pitch on the pedals, roll the handbrake with
  a steer, as on the keys.
- The HUD makes room (`body.touch-drive`): GARAGE and the money top left
  (no team or map/ping line), the standings right of them, the radar under
  the top buttons and the kill feed left of it; right of the pedals over the
  handbrake the ammo and HP, the car's badge (speed and name) between the
  handbrake and the steering. The car's charges ride on its controls (FRONT,
  REAR, BOOST) instead of the badge's key line. A race map's garage line says
  "tap GARAGE" (no key hints on touch) and sits over the road, left of the
  buttons. Sizes go by `--du` (1% of the short side, at most 5.5 px): a
  tablet's buttons are thumb-sized, its pedals and pads still grow with it.
  testapi `noTouchOverlap` asserts it: every touch control's box against
  every visible HUD piece and every other button (each text run's own box, canvases, drawn boxes),
  and the HUD pieces placed around them against each other (the kill feed,
  the money's pop and a shout float by: not counted); touch-drive runs it at
  844x390, 667x375 and 1180x820, boarding and mid-race.

The modes on rc_ci_pipeline from the grid, the same scripted thumb (testapi
`thumbDrive`: steering for a point ahead on the racing line as the race bots
do, through the layer's pointer events or devicemotion), frames to the fourth
gate: arrows 1037 (17.3 s), slider and tilt 999 (16.65 s, the same analog
input both): analog takes the corners without the arrows' on-off sawing.

## Gyro aiming

Offered as the fine aim on the title menu: with touch on, the key help gives
way to the touch tips (hud.js `TouchHelp`: move, look, fire as
`touch_fire_mode` has it, drop) and a switch for `touch_gyro` (asking iOS for
motion access when ticked), pointing at Options → Controls → Touch for the
rest.

`touch_gyro 1` (+ `touch_gyro_sensitivity`, view degrees per phone degree):
`devicemotion` rotation rates, mapped by `screen.orientation.angle` to yaw and
pitch (`gyroTurn`), go in as look counts while in play. A rotationRate is deg/s
about the device's own axes as browsers report it: `alpha` about x (portrait
right), `beta` about y (portrait up), `gamma` about z (out of the screen); not
the orientation event's Euler order (read as that, a phone in landscape turned
the view when pitched: tk_b3b567a6). The turn about the screen's up is yaw, about
its right pitch, about its normal nothing: at 90 (top left) up is device x and
right -y, at 270 up -x and right y, at 180 up -y and right -x. `createGyro`
reads the angle on every reading, so the screen turning mid-game switches the
axes at once; a new angle hushes a few readings and a fast wheel turn (the
phone on its way to the other landscape) aims nothing: no view jump. Unit:
touch.test.mjs (a pitch, a yaw and a wheel turn at each angle); scenarios
`touch-gyro`, `touch-gyro-turn` (both landscapes, turned mid-game; a viewport
step's third number is the screen angle). iOS asks for motion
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

## Installed as an app

The server serves a web app manifest (`/manifest.webmanifest`, internal/app/pwa.go):
`display: fullscreen`, `orientation: landscape`, the page's background as theme and splash
colour, and icons drawn in Go at startup (the favicon's green square and cross: 192/512 px,
maskable ones with the cross inside the safe zone, a 180 px apple-touch-icon), served under
content-hashed `/pwa/v-<hash>/` URLs with an immutable cache (the manifest itself is
no-cache). With it Chrome on Android installs the game as an app (own window, no Chrome
badge on the icon); without it "Add to Home screen" was a tab shortcut. No service worker:
the game needs its server anyway, and a worker could pin an old build. A home-screen
shortcut made before the manifest doesn't upgrade itself: remove it and install again.
The installed app is the window opened at the manifest's `start_url`, `/?app=1` (`id` stays
`/`, the same install), in a display-mode the manifest gives; the mark is kept in
sessionStorage for reloads and taken out of the address bar. Decided once at load
(`launchedAs`). display-mode alone can't tell: a desktop tab in fullscreen (the Fullscreen API
after Play, or the browser's F11 mode) matches `(display-mode: fullscreen)` too, so the tab was
taken for the app after Play and LEAVE kept fullscreen (tk_994759ba). Installs made before the
mark open at `/` until Chrome refreshes the WebAPK from the manifest: a phone (coarse pointer)
in the app's display-mode at load, with no Fullscreen API element, counts as the app for those.
In the installed app the manifest owns fullscreen and
the landscape lock: the page never asks for the Fullscreen API, never exits it and never
unlocks the orientation (leaving a car locks landscape again; seated, the current landscape
side as in a tab). An unlock or a fullscreen exit there dropped the manifest's lock and the
app turned to portrait (tk_a086c089). A browser tab is as before: Play goes fullscreen
(`cl_fullscreen`) and locks landscape on a phone. `web/engine/screenmode.js`, screenmode.test.mjs.

EXIT (tk_c0a17029, as Kai Force's): installed on Android (display-mode fullscreen, standalone
or minimal-ui, opened at the start_url: `launchedAs`) the title menu and the ☰/Esc menu have EXIT. In a match it leaves
first (the LEAVE MATCH path), then `window.close()`; if the window is still there 500 ms later
(`EXIT_FALLBACK_MS`: a platform that won't close it) a goodbye says to swipe the game away, with
BACK TO THE MENU, never a dead button. Installed on iOS (`navigator.standalone`) there is no EXIT
(nothing can close an iOS web app), nor in a browser tab (`exitKind`). Tests: screenmode.test.mjs,
scenario `installed-exit` (testapi `fakeInstalled`: display-mode or iOS faked, window.close counted).
F11 in a desktop tab (tk_994759ba, `fullscreenKey`): in our fullscreen the Keyboard Lock gives
the page every key, F11 too, so the browser's F11 never ran; the game toggles the document's
fullscreen instead: out of it from play or the menus, into it from play (the mouse stays
captured), so LEAVE can leave it. The browser's own F11 everywhere else (the menus outside
fullscreen, the browser's F11 mode). Scenario `desktop-fullscreen` (testapi
`fullscreenDisplayMode`: display-mode as a real Chrome window has it, which the harness's
emulated viewport doesn't).
Tests: `internal/app/pwa_test.go`, scenario `pwa-install` (`expectInstallable`).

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
- `touch-autofire`: auto picked in Options; out of range nothing, in range it
  fires after the delay, off target it lets go, a dead target too.
- `touch-drop`: SWAP on de_slop's Code Review, a long press on the slot drops
  it (not at 200 ms), a quick tap doesn't.
- `touch-drive`: the drive layout on rc_infinite_loop and rc_ci_pipeline:
  boarding by USE, the pedals and arrows sliding, OUT; each steer mode picked
  in Options and driven through the first corner by the scripted thumb
  (`thumbDrive` / `thumbStop`, `deviceGravity` for a still tilt).
  Unit: touch.test.mjs (pedals, arrows, slider, tilt, `screenRoll` at 0, 90,
  180 and 270, the recalibration), controls.test.mjs (the analog steer).
- Case `touch-console` covers the cvars. touch-controls: a drag then a touch only
  looks, double-tap-hold fires and aims, `.touch-fire-mode` in Options; the
  left FIRE fires while the right thumb aims, `noTouchOverlap` on foot at
  844x390, 667x375 and 1180x820; EDIT LAYOUT drags FIRE to the middle, where it fires.

## Sound on phones

Audio starts with the first gesture; on a phone a touch only counts as one at
its end, so `touchend`, `pointerup` and `click` start (resume) it as well as
`touchstart` (the first tap's start alone left the context suspended). Every
device gets the default ("interactive") latency and the old master bus, volume
-> compressor (tk_4483937f: ed59f0f's "playback" latency on touch scheduled
envelopes at a stale currentTime: a phone's first shots silent, then garbled).

One-shots are cached on first use (`snd_cache 1`, the default; Options → Audio;
tk_76079f44, gen/synth/oneshot.js): a sound's first play is synthesised as it
plays (on time, as before) and asks for one render of it into an
OfflineAudioContext; later plays are one buffer source (no 10-30 nodes built
mid-frame). Renders run strictly one at a time, each in an idle slot: several
first uses at once keep playing live until their turn. Nothing renders that
hasn't been played (no warm-up at audio start or map load). `snd_cache 0`
synthesises every play. Trade-offs of the cache: a recipe with randomness keeps
`variants` renders (3 for shots, impacts, casings, hurt; 4 footsteps) and plays
live until it has them all, then picks one (less variety than live: the same 3-4
takes); a pitch factor (impacts, casings) is the buffer's playback rate (its
length changes with the pitch, as a tape's); a continuous argument is rounded to
a key (a landing's speed to 3 m/s, a reload's length to 0.05 s); no voice cap.
Every one-shot cached (all keys and variants, 138 renders) is 8.9 MB at 44.1 kHz
(mono float32, trailing silence trimmed); a match uses a fraction of it (testapi
state `oneShots.cacheBytes`, by recipe `oneShots.bytes`).

Scenario `touch-fire-sounds` (realtime, touch, 6x throttled in CI): audio
starting renders nothing, one fire sound per shot from the first (synthesised),
the Prompt renders once, the next mag all from the cache, testapi `soundCheck`
over every kind of sound in both modes. Unit: assets/sounds/phone.test.mjs.
