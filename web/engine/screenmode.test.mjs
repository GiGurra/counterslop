import test from "node:test";
import assert from "node:assert/strict";
import { createScreenMode, installedAs, exitKind, INSTALLED_QUERY } from "./screenmode.js";

// A page: the calls it got, in order. installed: display-mode fullscreen (the WebAPK).
function rig({ installed, type = "landscape-primary" }) {
  const calls = [];
  let element = null;
  const orientation = { type, lock: async (t) => { calls.push(`lock ${t}`); }, unlock: () => calls.push("unlock") };
  const fullscreen = {
    element: () => element,
    enter: async () => { calls.push("requestFullscreen"); element = {}; return true; },
    exit: () => { calls.push("exitFullscreen"); element = null; },
  };
  return { calls, sm: createScreenMode({ installed: () => installed, orientation, fullscreen }) };
}

// Play, out to the menu (Leave), into a car and out of it, Play again.
async function session(sm) {
  await sm.play({ touch: true, wantFullscreen: true });
  sm.seated(true);
  sm.seated(false);
  sm.leave();
  await sm.play({ touch: true, wantFullscreen: true });
}

test("the installed app: no Fullscreen API, never unlocked, landscape after every step (tk_a086c089)", async () => {
  const { calls, sm } = rig({ installed: true });
  await session(sm);
  assert.ok(!calls.includes("unlock"), `unlocked: ${calls}`);
  assert.ok(!calls.some((c) => /Fullscreen/.test(c)), `the Fullscreen API: ${calls}`);
  assert.deepEqual(calls, ["lock landscape", "lock landscape-primary", "lock landscape", "lock landscape"]);
  assert.equal(sm.play({ touch: true, wantFullscreen: true }), null, "nothing to wait for");
});

test("a browser tab: as before (fullscreen on Play, landscape in it, out of the car: landscape in fullscreen, else unlocked)", async () => {
  const { calls, sm } = rig({ installed: false });
  await session(sm);
  assert.deepEqual(calls, ["requestFullscreen", "lock landscape", "lock landscape-primary", "lock landscape", "exitFullscreen", "requestFullscreen", "lock landscape"]);
  const t = rig({ installed: false });
  t.sm.seated(true); t.sm.seated(false); // no fullscreen (cl_fullscreen off): the seated lock is let go
  assert.deepEqual(t.calls, ["lock landscape-primary", "unlock"]);
  assert.equal(t.sm.play({ touch: true, wantFullscreen: false }), null, "the option off: nothing asked");
});

// EXIT (tk_c0a17029): only the installed Android app gets it (the window can close there);
// iOS (nothing closes it) and a tab (not ours to close) get none.
test("where the game runs, and whether its menus have EXIT", () => {
  const mm = (on) => (q) => ({ matches: q === `(display-mode: ${on})` });
  assert.equal(installedAs(mm("browser"), {}), null, "a tab");
  assert.equal(installedAs(mm("fullscreen"), {}), "app", "Android: the manifest's fullscreen");
  assert.equal(installedAs(mm("standalone"), {}), "app");
  assert.equal(installedAs(mm("minimal-ui"), {}), "app");
  assert.equal(installedAs(mm("standalone"), { standalone: true }), "ios", "iOS home-screen app");
  assert.equal(installedAs(undefined, undefined), null, "no matchMedia (node)");
  assert.equal(exitKind("app"), "close");
  assert.equal(exitKind("ios"), null);
  assert.equal(exitKind(null), null);
  for (const m of ["fullscreen", "standalone", "minimal-ui"]) assert.ok(INSTALLED_QUERY.includes(`(display-mode: ${m})`), `the orientation rules see ${m} as installed too`);
});
