import test from "node:test";
import assert from "node:assert/strict";

// A forgiving fake DOM: every element is a Proxy whose properties are
// themselves fake elements (callable), enough for the console to build its
// panel and log lines in node.
const fake = () => {
  const store = {};
  const f = function () { return fake(); };
  return new Proxy(f, {
    get: (t, k) => (k in store ? store[k] : k === Symbol.toPrimitive ? () => "" : k === "length" ? 0 : k === "children" || k === "childNodes" ? [] : (store[k] = fake())),
    set: (t, k, v) => { store[k] = v; return true; },
    apply: () => fake(),
  });
};
globalThis.document = fake();
globalThis.window = globalThis;
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.addEventListener = () => {};

const { createConsole } = await import("./console.js");

// exec returns the commands it didn't know (each also printed as "Unknown
// command"): the test API fails a scenario step or case input on them, so a
// line that does nothing can't pass by luck (tk_be51158f: weapon_spread is
// a server cvar: rcon weapon_spread).
test("console exec: the unknown commands of a line, none for known ones", () => {
  const sent = [];
  const con = createConsole({ send: (m) => sent.push(m) });
  assert.deepEqual(con.exec("weapon_spread 0"), ["weapon_spread"]);
  assert.deepEqual(con.exec("rcon weapon_spread 0"), []);
  assert.deepEqual(con.exec("sensitivity 2; nosuchthing 1; mp_freezetime 0; alsonot"), ["nosuchthing", "alsonot"]);
  assert.deepEqual(con.exec(""), []);
  assert.ok(sent.some((m) => m.t === "rcon" && m.cmd === "mp_freezetime"), "a known server command still goes out");
});
