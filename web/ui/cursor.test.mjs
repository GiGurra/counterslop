import test from "node:test";
import assert from "node:assert/strict";
import { aimHint, menuWantsCursor, touchRecaptures, unlockOpensMenu, wantsAim } from "./cursor.js";

test("menuWantsCursor: any clickable menu keeps the cursor; plain play doesn't", () => {
  assert.equal(menuWantsCursor({ screen: "playing" }), false);
  assert.equal(menuWantsCursor({ screen: "playing", teamMenu: true }), true, "team select right after PLAY");
  assert.equal(menuWantsCursor({ screen: "playing", buyMenu: true }), true);
  assert.equal(menuWantsCursor({ screen: "playing", link: { mode: "lost" } }), true, "connection lost: RETRY NOW needs the cursor");
  assert.equal(menuWantsCursor({ screen: "playing", link: { mode: "blip" } }), false, "a blip: keep playing");
  for (const screen of ["menu", "ingame", "options", "controls", "maps"]) assert.equal(menuWantsCursor({ screen }), true, screen);
});

test("unlockOpensMenu: only a plain unlock in play is the player's Esc", () => {
  const play = { screen: "playing" };
  assert.equal(unlockOpensMenu(play), true);
  for (const k of ["console", "teamMenu", "buyMenu", "chatOpen"]) assert.equal(unlockOpensMenu({ ...play, [k]: k === "chatOpen" ? "all" : true }), false, k);
  assert.equal(unlockOpensMenu({ screen: "menu" }), false);
});

// After an auto-respawn in tickets mode the spawn screen closes and the game
// asks for the lock without a gesture; a browser may refuse it. wantsAim is
// when the HUD says so and a key press asks again (engine/input.js aimOnKey).
test("wantsAim: playing uncaptured with nothing up that takes the keys or the cursor", () => {
  const play = { screen: "playing" };
  assert.equal(wantsAim(play), true, "back from the spawn screen, the lock refused");
  assert.equal(wantsAim({ ...play, aiming: true }), false, "captured");
  for (const k of ["console", "teamMenu", "buyMenu", "crouchNotice", "chatOpen", "replay"]) assert.equal(wantsAim({ ...play, [k]: true }), false, k);
  assert.equal(wantsAim({ ...play, tickets: { spawn: {} } }), false, "the spawn screen is up: it wants the cursor");
  assert.equal(wantsAim({ screen: "menu" }), false);
});

// CS2: Esc in the buy menu (or the garage, team select) only closes it; the
// browser drops the pointer lock on that same Esc, and that must not open the
// main menu. A plain Esc later in play still does.
test("unlockOpensMenu: not for the Esc that just closed an overlay", async () => {
  const { OVERLAY_ESC_MS, escClosedOverlay } = await import("./cursor.js");
  const play = { screen: "playing", overlayClosedAt: 1000 };
  assert.equal(unlockOpensMenu(play, 1000 + 50), false, "the unlock from the buy menu's Esc");
  assert.equal(escClosedOverlay(play, 1000 + 50), true);
  assert.equal(unlockOpensMenu(play, 1000 + OVERLAY_ESC_MS + 1), true, "a later Esc in play opens the menu");
  assert.equal(unlockOpensMenu({ screen: "playing" }, 5), true, "never closed one");
});

test("menuClosesOnMapChange: the in-game menu closes on a map change; the title menu stays", async () => {
  const { menuClosesOnMapChange } = await import("./cursor.js");
  assert.equal(menuClosesOnMapChange({ screen: "ingame" }, true), true, "picked a map in the Esc menu's Maps view");
  assert.equal(menuClosesOnMapChange({ screen: "playing" }, true), false, "nothing to close");
  assert.equal(menuClosesOnMapChange({ screen: "menu" }, false), false, "the title menu before joining");
  assert.equal(menuClosesOnMapChange({ screen: "ingame" }, false), false, "not in a match");
});

// Touch: no pointer to capture and no tap can reach the canvas through the touch
// layer, so the game takes its own capture back wherever a mouse would be asked
// to click (the operator's phone said "tap to play" after a death and kept saying it).
test("touchRecaptures: touch takes the capture back wherever the mouse would be asked to click", () => {
  const play = { screen: "playing", touch: true };
  const on = { touch: true, captured: false, wantPlay: true };
  assert.equal(touchRecaptures(play, on), true, "team select closed while dead, a map change from the menu, the link back");
  assert.equal(touchRecaptures({ ...play, hp: 0 }, on), true, "dead (death cam): the layer's NEXT/CAM/TEAM need it");
  assert.equal(touchRecaptures(play, { ...on, touch: false }), false, "a mouse: needs a click (pointer lock)");
  assert.equal(touchRecaptures(play, { ...on, captured: true }), false, "already captured");
  assert.equal(touchRecaptures(play, { ...on, wantPlay: false }), false, "not in a match");
  for (const k of ["console", "teamMenu", "buyMenu", "garageOpen", "chatOpen", "replay"]) assert.equal(touchRecaptures({ ...play, [k]: true }, on), false, k);
  for (const screen of ["menu", "ingame", "options", "maps"]) assert.equal(touchRecaptures({ ...play, screen }, on), false, screen);
  assert.equal(touchRecaptures({ ...play, tickets: { spawn: {} } }, on), false, "the spawn screen");
  assert.equal(touchRecaptures({ ...play, link: { mode: "lost" } }, on), false, "connection lost: RETRY NOW");
});

test("aimHint: the mouse's 'click to aim' only; never on touch", () => {
  assert.equal(aimHint({ screen: "playing" }), true);
  assert.equal(aimHint({ screen: "playing", touch: true }), false);
  assert.equal(aimHint({ screen: "playing", aiming: true }), false);
});
