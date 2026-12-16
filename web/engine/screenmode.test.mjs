import test from "node:test";
import assert from "node:assert/strict";
import { createScreenMode, launchedAs, exitKind, fullscreenKey, APP_SESSION_KEY } from "./screenmode.js";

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
  const mm = (...on) => (q) => ({ matches: on.some((m) => q === `(display-mode: ${m})` || q === `(pointer: ${m})`) });
  const store = (init = {}) => { const m = { ...init }; return { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); }, m }; };
  const app = (o) => launchedAs({ search: "", storage: store(), nav: {}, fullscreenElement: null, ...o });
  assert.equal(app({ matchMedia: mm("browser") }), null, "a tab");
  assert.equal(app({ matchMedia: mm("browser"), search: "?app=1" }), null, "the start_url opened in a tab (open in Chrome): a tab");
  const s = store();
  assert.equal(app({ matchMedia: mm("fullscreen"), search: "?app=1", storage: s }), "app", "Android: launched at the manifest's start_url");
  assert.equal(s.m[APP_SESSION_KEY], "1", "remembered for the session");
  assert.equal(app({ matchMedia: mm("fullscreen"), storage: s }), "app", "a reload in the app (the mark is gone from the URL)");
  assert.equal(app({ matchMedia: mm("standalone"), search: "?app=1" }), "app");
  assert.equal(app({ matchMedia: mm("minimal-ui"), search: "?app=1" }), "app");
  assert.equal(app({ matchMedia: mm("standalone"), nav: { standalone: true } }), "ios", "iOS home-screen app");
  assert.equal(launchedAs({}), null, "no matchMedia (node)");
  assert.equal(app({ matchMedia: () => { throw new Error("x"); }, storage: { getItem() { throw new Error("blocked"); } } }), null);
  assert.equal(exitKind("app"), "close");
  assert.equal(exitKind("ios"), null);
  assert.equal(exitKind(null), null);
});

// tk_994759ba: a desktop tab in fullscreen (the Fullscreen API after Play, or the browser's F11
// mode) matches (display-mode: fullscreen) too; it was taken for the installed app, so LEAVE
// kept fullscreen. Only the start_url's mark (or, for installs older than it, a phone in the
// app's display-mode at load) makes the app.
test("a fullscreen desktop tab is a tab: LEAVE exits fullscreen, no EXIT", async () => {
  const mm = (...on) => (q) => ({ matches: on.some((m) => q === `(display-mode: ${m})` || q === `(pointer: ${m})`) });
  const tab = (o) => launchedAs({ search: "", storage: null, nav: {}, fullscreenElement: null, ...o });
  assert.equal(tab({ matchMedia: mm("fullscreen", "fine"), fullscreenElement: {} }), null, "the Fullscreen API after Play");
  assert.equal(tab({ matchMedia: mm("fullscreen", "fine") }), null, "loaded in the browser's F11 mode");
  assert.equal(tab({ matchMedia: mm("fullscreen", "coarse") }), "app", "a phone in display-mode fullscreen at load: an install from before the mark");
  assert.equal(tab({ matchMedia: mm("fullscreen", "coarse"), fullscreenElement: {} }), null, "not with a Fullscreen API element");
  const { calls, sm } = rig({ installed: tab({ matchMedia: mm("fullscreen", "fine"), fullscreenElement: {} }) === "app" });
  await sm.play({ touch: false, wantFullscreen: true });
  sm.leave();
  assert.deepEqual(calls, ["requestFullscreen", "exitFullscreen"]);
});

// F11 (tk_994759ba): the Keyboard Lock in our fullscreen hands F11 to the page, so the game
// does it: out of our fullscreen in it (the menus too), into it in play (the document's, so
// LEAVE can leave it). The browser's own F11 everywhere else (its F11 mode, the menus).
test("F11 in a desktop tab", () => {
  const k = (o) => fullscreenKey({ installed: false, touch: false, element: false, playing: true, browserFullscreen: false, ...o });
  assert.equal(k({ element: true }), "exit");
  assert.equal(k({ element: true, playing: false }), "exit", "the Esc menu or the title, still in our fullscreen");
  assert.equal(k({}), "enter");
  assert.equal(k({ playing: false }), null, "the menus: the browser's F11");
  assert.equal(k({ browserFullscreen: true }), null, "the browser's F11 mode: its own F11 takes it out");
  assert.equal(k({ installed: true, element: true }), null, "the installed app: the manifest's");
  assert.equal(k({ touch: true }), null);
});
