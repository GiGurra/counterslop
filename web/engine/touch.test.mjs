import { test } from "node:test";
import assert from "node:assert/strict";
import { stickDirs, stickCmds, lookCounts, createTouchPad, TOUCH } from "./touch.js";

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

test("gyro: the phone's turn is the view's, for each screen orientation", async () => {
  const { gyroTurn } = await import("./touch.js");
  const r = { alpha: 0, beta: 30, gamma: -10 };
  assert.deepEqual(gyroTurn(r, 0.5, 90), [-15, -5], "landscape, top left: about x (up) turns left, about y (left) looks up");
  assert.deepEqual(gyroTurn(r, 0.5, 270), [15, 5], "landscape the other way round: the opposite");
  assert.deepEqual(gyroTurn(r, 0.5, -90), [15, 5], "-90 is 270");
  assert.deepEqual(gyroTurn(r, 0.5, 0), [5, -15], "portrait");
  assert.deepEqual(gyroTurn(r, 0.5, 180), [-5, 15], "upside down");
  assert.deepEqual(gyroTurn(r, 0.5, 90, 2), [-30, -10], "sensitivity scales it");
  assert.deepEqual(gyroTurn(null, 0.5, 90).map(Math.abs), [0, 0], "no rate: no turn");
});
