import { test } from "node:test";
import assert from "node:assert/strict";
import { stickDirs, stickCmds, lookCounts, createTouchPad, TOUCH, DRIVE, pedalCmds, slideSteer, screenRoll, createTilt, TAP, tapGesture, parseLayout, layoutText, orientOf, placeButton, createAutoFire } from "./touch.js";

test("stick: dead zone, 8 directions like WASD, a light push walks", () => {
  assert.deepEqual(stickDirs(0, 0, 60), { f: 0, r: 0, walk: false, mag: 0 });
  assert.equal(stickDirs(0, -10, 60).f, 0, "inside the dead zone: nothing");
  const dir = (dx, dy) => { const d = stickDirs(dx, dy, 60); return [d.f, d.r]; };
  assert.deepEqual(dir(0, -60), [1, 0]);
  assert.deepEqual(dir(60, -60), [1, 1]);
  assert.deepEqual(dir(60, 0), [0, 1]);
  assert.deepEqual(dir(60, 60), [-1, 1]);
  assert.deepEqual(dir(0, 60), [-1, 0]);
  assert.deepEqual(dir(-60, 60), [-1, -1]);
  assert.deepEqual(dir(-60, 0), [0, -1]);
  assert.deepEqual(dir(-60, -60), [1, -1]);
  assert.deepEqual(dir(20, -60), [1, 0], "18° off forward is still forward");
  assert.deepEqual(dir(30, -60), [1, 1], "27° is the diagonal");
  assert.equal(stickDirs(0, -25, 60).walk, true, "a light push walks");
  assert.equal(stickDirs(0, -50, 60).walk, false, "a far one runs");
  assert.equal(stickDirs(NaN, 0, 60).f, 0, "NaN is no push");
});

test("stick commands: the movement keys' commands, +speed to walk", () => {
  assert.deepEqual(stickCmds({ f: 1, r: -1, walk: false }), ["+forward", "+moveleft"]);
  assert.deepEqual(stickCmds({ f: -1, r: 1, walk: true }), ["+back", "+moveright", "+speed"]);
  assert.deepEqual(stickCmds({ f: 0, r: 0, walk: true }), [], "no walk without a direction");
});

test("look: touch_sensitivity degrees per px, whatever the mouse sensitivity", () => {
  const [cx, cy] = lookCounts(100, -50, 0.3, 0.022 * 2);
  assert.ok(Math.abs(cx * 0.022 * 2 - 30) < 1e-9, "100 px at 0.3°/px turns 30°");
  assert.ok(Math.abs(cy * 0.022 * 2 + 15) < 1e-9);
});

function rig(w = 800) {
  const log = [], looks = [];
  const pad = createTouchPad({
    hold: (cmd, on) => log.push(`${on ? "down" : "up"} ${cmd}`),
    tap: (cmd) => log.push(`tap ${cmd}`),
    look: (dx, dy) => looks.push([dx, dy]),
    width: () => w, radius: () => 50,
  });
  return { pad, log, looks };
}

test("pad: the left half is a floating stick that follows a finger past its rim", () => {
  const { pad, log } = rig();
  pad.down(1, 100, 300);
  assert.deepEqual(pad.stick(), { ox: 100, oy: 300, x: 100, y: 300, r: 50 });
  pad.move(1, 100, 285); // 0.3 of the radius: walk forward
  assert.deepEqual(log, ["down +forward", "down +speed"]);
  pad.move(1, 100, 200); // far past the rim: run; the base follows to 50 px behind
  assert.deepEqual(log.slice(2), ["up +speed"]);
  assert.equal(pad.stick().oy, 250);
  pad.move(1, 150, 250); // right of the base (moved): strafe right
  assert.deepEqual(log.slice(3), ["up +forward", "down +moveright"]);
  pad.up(1);
  assert.deepEqual(log.slice(5), ["up +moveright"]);
  assert.equal(pad.stick(), null);
  assert.deepEqual(pad.held(), []);
});

test("pad: the right half looks; a second left finger doesn't steal the stick", () => {
  const { pad, log, looks } = rig();
  pad.down(1, 100, 300);
  pad.down(2, 200, 300); // the stick is taken: this one looks
  pad.move(2, 210, 295);
  pad.down(3, 600, 100);
  pad.move(3, 650, 120);
  pad.move(3, 650, 120); // no movement: nothing
  assert.deepEqual(looks, [[10, -5], [50, 20]]);
  assert.deepEqual(log, []);
});

test("pad: hold, tap and toggle buttons; fire also looks while held", () => {
  const { pad, log, looks } = rig();
  pad.down(1, 700, 300, { cmd: "+attack", aim: true });
  pad.move(1, 720, 300);
  pad.down(2, 650, 200, { cmd: "+jump" });
  pad.move(2, 600, 200); // a plain button doesn't look
  pad.up(2);
  pad.up(1);
  assert.deepEqual(log, ["down +attack", "down +jump", "up +jump", "up +attack"]);
  assert.deepEqual(looks, [[20, 0]]);
  pad.down(3, 600, 300, { cmd: "reload", mode: "tap" });
  pad.move(3, 650, 300); // a tap button's finger doesn't look
  pad.up(3);
  pad.down(4, 600, 300, { cmd: "+duck", mode: "toggle" });
  pad.up(4);
  assert.equal(pad.toggled("+duck"), true);
  pad.down(4, 600, 300, { cmd: "+duck", mode: "toggle" });
  pad.up(4);
  assert.deepEqual(log.slice(4), ["tap reload", "down +duck", "up +duck"]);
  assert.deepEqual(looks, [[20, 0]]);
});

test("pad: JUMP with DUCK toggled lets go of the toggle and jumps one command later, standing", () => {
  // The rules never jump crouched on the ground (MoveInput), and the command that
  // stands up is still crouched there: the jump goes in the command after it (sent()).
  const { pad, log } = rig();
  pad.down(1, 600, 300, { cmd: "+duck", mode: "toggle" });
  pad.up(1);
  pad.down(2, 650, 200, { cmd: "+jump" }); // held
  assert.equal(pad.toggled("+duck"), false, "DUCK shows off");
  assert.deepEqual(log, ["down +duck", "up +duck"], "no jump in the command that stands up");
  pad.sent(); // that command went out
  assert.deepEqual(log.slice(2), ["down +jump"]);
  pad.sent(); // nothing more pending
  pad.up(2);
  assert.deepEqual(log.slice(3), ["up +jump"]);
  // A tap quicker than a command: down and up before it goes out still jumps.
  pad.down(3, 600, 300, { cmd: "+duck", mode: "toggle" });
  pad.down(4, 650, 200, { cmd: "+jump" });
  pad.up(4);
  pad.sent();
  assert.deepEqual(log.slice(4), ["down +duck", "up +duck", "tap +jump"]);
  // Not ducked: JUMP is a plain hold at once.
  pad.down(5, 650, 200, { cmd: "+jump" });
  pad.up(5);
  assert.deepEqual(log.slice(7), ["down +jump", "up +jump"]);
  // Pending and the controls hide (reset): nothing jumps later.
  pad.down(6, 600, 300, { cmd: "+duck", mode: "toggle" });
  pad.down(7, 650, 200, { cmd: "+jump" });
  pad.reset();
  pad.sent();
  assert.deepEqual(log.slice(9), ["down +duck", "up +duck"]);
  assert.deepEqual(pad.held(), []);
});

test("pad: two sources of one command hold it until both let go; reset lets go of everything", () => {
  const { pad, log } = rig();
  pad.down(1, 700, 300, { cmd: "+duck", mode: "toggle" });
  pad.down(2, 700, 300, { cmd: "+duck" });
  pad.up(2);
  assert.deepEqual(log, ["down +duck"], "still toggled on");
  pad.down(3, 100, 300);
  pad.move(3, 100, 200);
  pad.down(4, 700, 300, { cmd: "+attack" });
  pad.down(4, 700, 300, { cmd: "+attack" }); // the same id again: the old finger lifts first
  pad.reset();
  assert.deepEqual(log.slice(1), ["down +forward", "down +attack", "up +attack", "down +attack", "up +forward", "up +attack", "up +duck"]);
  assert.deepEqual(pad.held(), []);
  pad.move(9, 1, 1); pad.up(9); // unknown fingers: nothing
  assert.equal(TOUCH, "Touch:");
});

// tk_b3b567a6: a DeviceMotion rotationRate is deg/s about the device's own axes, as
// browsers report it (Chrome/Firefox Android, iOS Safari; the spec since 2017):
// alpha about x (portrait right), beta about y (portrait up), gamma about z (out of
// the screen). The phone was read as alpha z, beta x, gamma y (the orientation
// event's Euler angles): held in landscape, pitching it turned the view.
// The screen's right and up in device axes, per screen.orientation.angle.
const close = (a, b, msg = "") => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b} ${msg}`);
const SCREEN = { 0: { right: [1, 0, 0], up: [0, 1, 0] }, 90: { right: [0, -1, 0], up: [1, 0, 0] }, 180: { right: [-1, 0, 0], up: [0, -1, 0] }, 270: { right: [0, 1, 0], up: [-1, 0, 0] } };
// A rotation of the phone at w deg/s about a device axis, as its devicemotion rotationRate.
const rateAbout = (axis, w) => ({ alpha: axis[0] * w, beta: axis[1] * w, gamma: axis[2] * w });
for (const angle of [0, 90, 180, 270]) {
  test(`gyro at screen angle ${angle}: pitching the phone up pitches the view up, turning it left turns the view left, nothing crosses over`, async () => {
    const { gyroTurn } = await import("./touch.js");
    const { right, up } = SCREEN[angle];
    // Right-handed: a positive turn about the screen's right tips its back (the view) up; about its up, to the left.
    const [px, py] = gyroTurn(rateAbout(right, 40), 0.5, angle);
    close(px, 0); close(py, -20); // [right, down]: up 20 degrees, no yaw
    const [yx, yy] = gyroTurn(rateAbout(up, 40), 0.5, angle);
    close(yx, -20); close(yy, 0); // left 20 degrees, no pitch
    const [rx, ry] = gyroTurn(rateAbout([0, 0, 1], 40), 0.5, angle);
    close(rx, 0); close(ry, 0); // turned like a wheel in the screen's plane: no aim
    assert.deepEqual(gyroTurn(rateAbout(right, 40), 0.5, angle, 2).map((v) => Math.round(v) + 0), [0, -40], "sensitivity scales it");
  });
}
test("gyro: -90 is 270; no rate is no turn", async () => {
  const { gyroTurn } = await import("./touch.js");
  assert.deepEqual(gyroTurn(rateAbout([0, 1, 0], 30), 0.5, -90), gyroTurn(rateAbout([0, 1, 0], 30), 0.5, 270));
  assert.deepEqual(gyroTurn(null, 0.5, 90).map(Math.abs), [0, 0]);
});
test("gyro follows the screen turning live: the new angle's axes at once, a few readings hushed (no view jump), and a phone turned like a wheel (the turn to the other landscape) aims nothing", async () => {
  const { createGyro } = await import("./touch.js");
  const gy = createGyro({ settle: 3 });
  const pitchUp = (angle) => rateAbout(SCREEN[angle].right, 40);
  close(gy.sample(pitchUp(90), 0.1, 90)[1], -4);
  // The phone turned to the other landscape: mostly about z, fast; the screen hasn't flipped yet.
  assert.deepEqual(gy.sample({ alpha: 15, beta: -10, gamma: 300 }, 0.1, 90).map(Math.abs), [0, 0], "a wheel turn is no aim");
  for (let i = 0; i < 3; i++) assert.deepEqual(gy.sample(pitchUp(270), 0.1, 270).map(Math.abs), [0, 0], "hushed while the screen settles");
  const [x, y] = gy.sample(pitchUp(270), 0.1, 270);
  close(x, 0); close(y, -4); // and then 270's axes: up is still up
  gy.reset();
  close(gy.sample(pitchUp(0), 0.1, 0)[1], -4, "reset: the first reading counts");
});

// A pad driving in mode m on an 800x400 layer, logging what it holds.
function drivePad(m = "arrows") {
  const held = new Set(), looks = [];
  let mode = m;
  const pad = createTouchPad({ hold: (c, on) => (on ? held.add(c) : held.delete(c)), tap: () => {}, look: (dx, dy) => looks.push([dx, dy]), width: () => 800, height: () => 400, drive: () => mode });
  return { pad, held, looks, set: (x) => { mode = x; } };
}
const sorted = (s) => [...s].sort().join(" ");

test("drive pedals: gas over the split, boost at the top, brake under; one finger slides between them", () => {
  assert.deepEqual(pedalCmds(400 * DRIVE.pedalSplit + 1, 400), ["+back"]);
  assert.deepEqual(pedalCmds(400 * DRIVE.pedalSplit - 1, 400), ["+forward"]);
  assert.deepEqual(pedalCmds(10, 400), ["+forward", "+boost"]);
  const { pad, held } = drivePad();
  pad.down(1, 80, 200);
  assert.equal(sorted(held), "+forward");
  pad.move(1, 80, 380);
  assert.equal(sorted(held), "+back", "slid onto the brake");
  pad.move(1, 80, 40);
  assert.equal(sorted(held), "+boost +forward", "up onto the boost");
  pad.down(2, 100, 300);
  assert.equal(sorted(held), "+boost +forward", "a second finger on the left is no second pedal");
  pad.up(1);
  assert.equal(sorted(held), "");
  pad.down(3, 80, 300);
  assert.equal(sorted(held), "+back", "the next finger is the pedal");
  pad.reset();
  assert.equal(sorted(held), "");
});

test("drive arrows: left or right of the split on the right half, slid across without lifting; buttons as on foot", () => {
  const { pad, held } = drivePad("arrows");
  pad.down(1, 500, 300);
  assert.equal(sorted(held), "+moveleft");
  pad.move(1, 700, 300);
  assert.equal(sorted(held), "+moveright");
  assert.deepEqual(pad.driveView().arrow, "right");
  assert.equal(pad.axes(), null, "arrows: digital, the keys' commands");
  pad.down(2, 80, 200);
  pad.down(3, 600, 50, { cmd: "+jump" });
  assert.equal(sorted(held), "+forward +jump +moveright", "steer, gas and the handbrake at once");
  assert.equal(pad.driveView().pedal, "gas");
  pad.up(1); pad.up(3);
  assert.equal(sorted(held), "+forward");
  assert.equal(pad.driveView().arrow, null);
});

test("drive slider: analog from where the finger landed, a dead zone, straight on release", () => {
  assert.equal(slideSteer(0, 400), 0);
  assert.equal(slideSteer(400 * DRIVE.slideRange * DRIVE.slideDead * 0.9, 400), 0, "in the dead zone");
  assert.equal(slideSteer(400 * DRIVE.slideRange, 400), 1);
  assert.equal(slideSteer(-1000, 400), -1);
  const half = slideSteer(400 * DRIVE.slideRange * (DRIVE.slideDead + (1 - DRIVE.slideDead) / 2), 400);
  assert.equal(half, 0.5);
  assert.equal(Math.round(slideSteer(37, 400) * 64), slideSteer(37, 400) * 64, "steps of 1/64");
  const { pad, held, looks } = drivePad("slider");
  pad.down(1, 600, 300);
  assert.deepEqual(pad.axes(), { r: 0 });
  pad.move(1, 600 - 400 * DRIVE.slideRange, 250);
  assert.deepEqual(pad.axes(), { r: -1 });
  assert.equal(sorted(held), "", "no keys held: the steer is the axis");
  pad.down(2, 700, 100);
  pad.move(2, 750, 100);
  assert.deepEqual(looks, [], "a second right finger is no look (only tilt aims there)");
  pad.up(1);
  assert.deepEqual(pad.axes(), { r: 0 }, "recentred on release");
});

test("drive tilt: the tilt's steer is the axis, the right half aims", () => {
  const { pad, looks, set } = drivePad("tilt");
  pad.tilt(0.25);
  assert.deepEqual(pad.axes(), { r: 0.25 });
  pad.down(1, 600, 200);
  pad.move(1, 610, 195);
  assert.deepEqual(looks, [[10, -5]]);
  pad.reset();
  assert.deepEqual(pad.axes(), { r: 0 });
  set(null);
  assert.equal(pad.axes(), null, "on foot: no axes");
});

test("screen roll: the up vector in the screen's axes, for 0, 90, 180 and 270", () => {
  const g = 9.81, s = Math.sin(Math.PI / 9) * g, c = Math.cos(Math.PI / 9) * g; // 20° clockwise
  const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
  // Upright in each orientation: 0°.
  near(screenRoll({ x: 0, y: g, z: 0 }, 0), 0);
  near(screenRoll({ x: g, y: 0, z: 0 }, 90), 0);
  near(screenRoll({ x: 0, y: -g, z: 0 }, 180), 0);
  near(screenRoll({ x: -g, y: 0, z: 0 }, 270), 0);
  // Turned 20° clockwise (right side down): world up leans to the screen's left.
  near(screenRoll({ x: -s, y: c, z: 0 }, 0), 20);
  near(screenRoll({ x: c, y: s, z: 0 }, 90), 20); // screen left = device +y
  near(screenRoll({ x: s, y: -c, z: 0 }, 180), 20);
  near(screenRoll({ x: -c, y: -s, z: 0 }, 270), 20);
  near(screenRoll({ x: c, y: -s, z: 0 }, 90), -20);
  near(screenRoll({ x: c, y: 0, z: 5 }, -270), 0, "-270 is 90");
  assert.equal(screenRoll({ x: 0.5, y: 0.5, z: g }, 90), null, "lying flat: no wheel");
  assert.equal(screenRoll(null, 90), null);
});

test("tilt: calibrated on the first reading, full lock at 25°, a dead zone; the screen turning recalibrates and holds straight", () => {
  const g = 9.81, at = (deg, ang = 90) => { const a = (deg * Math.PI) / 180; return ang === 90 ? { x: Math.cos(a) * g, y: Math.sin(a) * g, z: 3 } : { x: -Math.cos(a) * g, y: -Math.sin(a) * g, z: 3 }; };
  const t = createTilt({ settle: 3 });
  assert.equal(t.calibrated(), false);
  assert.equal(t.sample(at(10), 90), 0, "the hold at boarding is straight");
  assert.equal(t.calibrated(), true);
  assert.equal(t.sample(at(11), 90), 0, "dead zone");
  assert.equal(t.sample(at(10 + 25), 90), 1);
  assert.equal(t.sample(at(10 + 40), 90), 1, "past full lock");
  assert.equal(t.sample(at(10 - 13.5), 90), -0.5);
  assert.equal(t.sample({ x: 0, y: 0, z: g }, 90), 0, "flat: straight");
  // The screen flips to the other landscape mid-drive: three straight readings, then calibrated there.
  assert.equal(t.sample(at(-30, 270), 270), 0);
  assert.equal(t.sample(at(-5, 270), 270), 0);
  assert.equal(t.sample(at(0, 270), 270), 0);
  assert.equal(t.sample(at(0, 270), 270), 0, "calibrated on the last settle reading");
  assert.equal(t.sample(at(25, 270), 270), 1);
  t.reset();
  assert.equal(t.calibrated(), false);
  assert.equal(t.sample(at(25, 270), 270), 0, "boarding again: calibrates anew");
});

function tapRig(fireTap = true) {
  const log = [], looks = [];
  let t = 1000;
  const pad = createTouchPad({
    hold: (cmd, on) => log.push(`${on ? "down" : "up"} ${cmd}`),
    tap: (cmd) => log.push(`tap ${cmd}`),
    look: (dx, dy) => looks.push([dx, dy]),
    width: () => 800, radius: () => 50, fireTap: () => fireTap, now: () => t,
  });
  return { pad, log, looks, wait: (ms) => { t += ms; } };
}

test("tapGesture: the second touch fires only soon after a quick tap and near it", () => {
  const last = { x: 600, y: 200, t: 1000 };
  assert.equal(tapGesture(null, 600, 200, 1000), "look");
  assert.equal(tapGesture(last, 610, 205, 1100), "fire");
  assert.equal(tapGesture(last, 610, 205, 1000 + TAP.gap), "fire", "the gap's edge still fires");
  assert.equal(tapGesture(last, 610, 205, 1001 + TAP.gap), "look", "too slow");
  assert.equal(tapGesture(last, 600 + TAP.near + 1, 200, 1100), "look", "too far");
  assert.equal(tapGesture(last, 600, 200, 900), "look", "a clock going back");
});

test("double-tap-hold on the look half fires while held and still aims", () => {
  const { pad, log, looks, wait } = tapRig();
  pad.down(1, 600, 200); wait(80); pad.up(1); // the tap
  wait(120);
  pad.down(2, 605, 210); // the hold
  assert.deepEqual(log, ["down +attack"]);
  assert.equal(pad.tapFiring(), true);
  pad.move(2, 625, 220); // spray control: it looks too
  assert.deepEqual(looks, [[20, 10]]);
  wait(500); pad.up(2);
  assert.deepEqual(log, ["down +attack", "up +attack"]);
  assert.equal(pad.tapFiring(), false);
  assert.deepEqual(pad.held(), []);
  pad.down(3, 605, 210); // right after a fire: not a double tap again
  assert.deepEqual(log.length, 2);
});

test("a drag, a slow tap, a long press or a far second touch only looks", () => {
  for (const [name, first, gap, at] of [
    ["drag then touch", (pad, wait) => { pad.down(1, 600, 200); pad.move(1, 640, 200); wait(60); pad.up(1); }, 50, [640, 200]],
    ["long first press", (pad, wait) => { pad.down(1, 600, 200); wait(TAP.tap + 1); pad.up(1); }, 50, [600, 200]],
    ["slow second touch", (pad, wait) => { pad.down(1, 600, 200); wait(50); pad.up(1); }, TAP.gap + 1, [600, 200]],
    ["far second touch", (pad, wait) => { pad.down(1, 600, 200); wait(50); pad.up(1); }, 50, [600 + TAP.near + 10, 200]],
  ]) {
    const { pad, log, wait } = tapRig();
    first(pad, wait); wait(gap);
    pad.down(2, ...at); pad.move(2, at[0] + 30, at[1]); pad.up(2);
    assert.deepEqual(log, [], name);
  }
});

test("touch_fire_mode button: a double tap only looks; the stick side never fires", () => {
  const { pad, log, wait } = tapRig(false);
  pad.down(1, 600, 200); wait(50); pad.up(1); wait(50); pad.down(2, 600, 200);
  assert.deepEqual(log, []);
  const r = tapRig();
  r.pad.down(1, 100, 300); r.wait(50); r.pad.up(1); r.wait(50); r.pad.down(2, 100, 300); // the stick, twice
  assert.deepEqual(r.log, []);
  r.pad.down(3, 600, 200); r.wait(50); r.pad.reset(); r.wait(50); r.pad.down(4, 600, 200); // reset forgets the tap
  assert.deepEqual(r.log, []);
});

test("touch layout: parsed per orientation, bad entries dropped, the same layout the same text", () => {
  const l = parseLayout(" P.jump:0.9,0.3  L.fire:0.52,0.64 L.nope:0.1,0.1 L.duck:x,1 L.use:1.5,-1 ");
  assert.deepEqual(l, { L: { fire: [0.52, 0.64], use: [1, 0] }, P: { jump: [0.9, 0.3] } });
  assert.equal(layoutText(l), "L.fire:0.520,0.640 L.use:1.000,0.000 P.jump:0.900,0.300");
  assert.deepEqual(parseLayout(layoutText(l)), l);
  assert.deepEqual(parseLayout(""), { L: {}, P: {} });
  assert.equal(layoutText(parseLayout(undefined)), "");
  assert.equal(orientOf(844, 390), "L");
  assert.equal(orientOf(390, 844), "P");
});

test("placeButton: the centre as fractions, the whole button kept on the screen", () => {
  assert.deepEqual(placeButton(422, 195, 80, 80, 844, 390), [0.5, 0.5]);
  assert.deepEqual(placeButton(5, 400, 80, 80, 844, 390), [Math.round((40 / 844) * 1000) / 1000, Math.round((350 / 390) * 1000) / 1000]);
});

function longRig() {
  const log = [], longs = [];
  let t = 1000;
  const pad = createTouchPad({
    hold: (cmd, on) => log.push(`${on ? "down" : "up"} ${cmd}`),
    tap: (cmd) => log.push(`tap ${cmd}`),
    look: () => {}, width: () => 800, radius: () => 50, now: () => t, onLong: (c) => longs.push(c),
  });
  return { pad, log, longs, wait: (ms) => { t += ms; } };
}

test("long press: a slot's tap switches at once, held 500 ms it drops too (once, on a command built)", () => {
  const { pad, log, longs, wait } = longRig();
  const slot = { cmd: "slot1", mode: "tap", long: "drop" };
  pad.down(1, 400, 370, slot);
  assert.deepEqual(log, ["tap slot1"]);
  wait(TAP.long - 1); pad.sent();
  assert.deepEqual(log, ["tap slot1"], "not yet");
  wait(1); pad.sent();
  assert.deepEqual(log, ["tap slot1", "tap drop"]);
  assert.deepEqual(longs, ["drop"]);
  wait(1000); pad.sent(); pad.up(1);
  assert.deepEqual(log, ["tap slot1", "tap drop"], "once per press");
});

test("long press: a quick tap or a finger slid off only switches", () => {
  const { pad, log, longs, wait } = longRig();
  const slot = { cmd: "slot2", mode: "tap", long: "drop" };
  pad.down(1, 400, 370, slot); wait(200); pad.sent(); pad.up(1); wait(1000); pad.sent();
  pad.down(2, 400, 370, slot); pad.move(2, 400 + TAP.slop, 370); wait(TAP.long); pad.sent();
  pad.down(3, 400, 370, { cmd: "reload", mode: "tap" }); wait(TAP.long); pad.sent(); // no long on it
  assert.deepEqual(log, ["tap slot2", "tap slot2", "tap reload"]);
  assert.deepEqual(longs, []);
});

test("auto-fire: on target the delay first, then held (automatic) or pressed every other command (semi)", () => {
  const a = createAutoFire(), o = { delay: 100, auto: true };
  assert.equal(a.step(false, 0, o), false);
  assert.equal(a.step(true, 10, o), false, "the delay starts");
  assert.equal(a.step(true, 109, o), false);
  assert.equal(a.step(true, 110, o), true, "rested 100 ms: fire");
  assert.equal(a.step(true, 500, o), true, "held");
  assert.equal(a.step(false, 510, o), false, "off target: let go at once");
  assert.equal(a.step(true, 520, o), false, "back on: the delay again");
  const semi = createAutoFire(), so = { delay: 0, auto: false };
  assert.deepEqual([1, 2, 3, 4].map((t) => semi.step(true, t, so)), [true, false, true, false], "a press each other command");
  semi.reset();
  assert.equal(semi.step(true, 9, so), true, "reset: pressed afresh");
});

test("pad.autoFire: a source of +attack alongside the fingers", () => {
  const { pad, log } = rig();
  pad.autoFire(true); pad.autoFire(true);
  assert.deepEqual(log, ["down +attack"]);
  assert.equal(pad.autoFiring(), true);
  pad.down(1, 700, 300, { cmd: "+attack", aim: true }); // FIRE too: still one hold
  pad.autoFire(false);
  assert.deepEqual(log, ["down +attack"], "the finger still holds it");
  pad.up(1);
  assert.deepEqual(log, ["down +attack", "up +attack"]);
  pad.autoFire(true); pad.reset();
  assert.deepEqual(log.slice(2), ["down +attack", "up +attack"], "reset lets go");
  assert.equal(pad.autoFiring(), false);
});
