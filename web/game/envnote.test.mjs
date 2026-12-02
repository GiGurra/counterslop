import test from "node:test";
import assert from "node:assert/strict";
import { envNote, moveRules, effectiveCvars } from "./rules.js";
import { MoveRules_GravK, Grav } from "../engine/sim.gen.js";

// A map's card says when its environment's gravity isn't the default (its
// Rules pin sv_gravity), and the prediction runs on the same gravity as the
// server's moveRules (tk_befe0674).
test("envNote: a map's gravity on its card, nothing at the default", () => {
  assert.equal(envNote(undefined), "");
  assert.equal(envNote({}), "");
  assert.equal(envNote({ sv_gravity: String(Grav) }), "");
  assert.equal(envNote({ sv_gravity: "11" }), "gravity 11 m/s²");
  assert.equal(envNote({ sv_gravity: "0" }), "no gravity");
  assert.equal(envNote({ sv_gravity: "nonsense" }), "");
});

test("moveRules: the environment's gravity from the cvars, a map's pin over them", () => {
  assert.equal(MoveRules_GravK(moveRules({})), 1);
  assert.equal(MoveRules_GravK(moveRules({ sv_gravity: "22" })), 1);
  assert.equal(MoveRules_GravK(moveRules(effectiveCvars({ sv_gravity: "22" }, { rules: { sv_gravity: "11" } }))), 0.5);
  assert.equal(MoveRules_GravK(moveRules({ sv_gravity: "0" })), 0);
});
