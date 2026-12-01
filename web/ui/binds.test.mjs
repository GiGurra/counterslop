import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_BINDS, bindKey, clearAction, keyFor, keysFor, bindsDiff, applyDiff, keyName, migrateMouseCodes } from "./binds.js";

test("an action keeps one key; a taken key moves and reports who lost it", () => {
  let { binds, moved } = bindKey(DEFAULT_BINDS, "KeyR", "+jump");
  assert.equal(binds.KeyR, "+jump");
  assert.equal(binds.Space, undefined);
  assert.equal(moved, "reload");
  assert.equal(keyFor(binds, "reload"), "");
  ({ binds, moved } = bindKey(binds, "KeyJ", "slop")); // custom command: no single-key rule
  assert.equal(binds.KeyJ, "slop");
  assert.equal(moved, null);
});

test("clear and the stored diff round-trip", () => {
  const b = clearAction(bindKey(DEFAULT_BINDS, "KeyC", "+duck").binds, "drop");
  const diff = bindsDiff(b);
  assert.deepEqual(diff, { ControlLeft: null, KeyC: "+duck", KeyG: null });
  assert.deepEqual(applyDiff(diff), b);
  assert.deepEqual(bindsDiff(DEFAULT_BINDS), {});
});

test("mouse buttons are the raw DOM event.button: fire = primary (0), zoom = secondary (2)", () => {
  assert.equal(DEFAULT_BINDS.Mouse0, "+attack");
  assert.equal(DEFAULT_BINDS.Mouse2, "+zoom");
  assert.equal(DEFAULT_BINDS.Mouse1, undefined); // middle button: unbound by default
  assert.equal(keyName("Mouse2"), "RMB");
  assert.equal(keyName("Mouse0"), "LMB");
  assert.equal(keyName("Mouse3"), "Mouse 3");
});

test("the car's front weapon: RMB by default on the car's layer (Q still fires it); on foot RMB still zooms; a player's own key for it is kept alone", () => {
  assert.equal(DEFAULT_BINDS["car:Mouse2"], "+carfront");
  assert.equal(DEFAULT_BINDS["car:KeyQ"], "+carfront");
  assert.equal(DEFAULT_BINDS.Mouse2, "+zoom");
  assert.deepEqual(keysFor(DEFAULT_BINDS, "+carfront"), ["car:Mouse2", "car:KeyQ"]);
  assert.equal(keyName(keyFor(DEFAULT_BINDS, "+carfront")), "RMB");
  assert.deepEqual(bindsDiff(DEFAULT_BINDS), {});
  // Bound to F before RMB was a default (Q freed: null in the stored diff): F alone.
  assert.deepEqual(keysFor(applyDiff({ "car:KeyQ": null, "car:KeyF": "+carfront" }), "+carfront"), ["car:KeyF"]);
  // Q unbound only: RMB stays (a default the player never turned down).
  assert.deepEqual(keysFor(applyDiff({ "car:KeyQ": null }), "+carfront"), ["car:Mouse2"]);
  // Rebinding in Controls gives it one key.
  assert.deepEqual(keysFor(bindKey(DEFAULT_BINDS, "KeyF", "+carfront").binds, "+carfront"), ["car:KeyF"]);
});

test("v3 mouse codes (MOUSE<button+1>) migrate to the same physical button", () => {
  assert.deepEqual(migrateMouseCodes({ MOUSE3: "+zoom", MOUSE4: "reload", KeyR: null }), { Mouse2: "+zoom", Mouse3: "reload", KeyR: null });
});
