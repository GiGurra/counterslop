// The screen's fullscreen and orientation, in a browser tab and in the installed app
// (tk_a086c089; docs/touch.md "Installed as an app").
//
// A browser tab: Play asks for fullscreen (cl_fullscreen) and, on a phone, locks landscape
// (Android grants the lock only in fullscreen); leaving the match exits fullscreen; in a car
// the lock keeps the current landscape side (tilt steering must not turn the screen), and
// out of it the game's landscape again in fullscreen, else unlocked.
//
// The installed app (opened at the manifest's start_url, below: its display and
// orientation, internal/app/pwa.go): the manifest owns both. The window is already
// fullscreen and landscape-locked, and is not a Fullscreen API element
// (document.fullscreenElement stays null), so the tab's rules there asked for an element
// fullscreen on Play and unlocked the screen on leaving a car: an unlock or a fullscreen
// exit dropped the manifest's lock and the app turned to portrait with the phone. So: no
// Fullscreen API at all, never unlock; leaving a car locks landscape again (the seated lock
// on the current landscape side stays).
//
// Which one it is, decided once at load (tk_994759ba): (display-mode: fullscreen) alone can't
// tell. A desktop tab in fullscreen matches it too, the Fullscreen API's after Play and the
// browser's F11 mode alike, so the tab was taken for the app after Play (LEAVE kept fullscreen).
// The app is the window opened at the manifest's start_url, "/?app=1" (internal/app/pwa.go;
// "id" stays "/": the same install), remembered in sessionStorage for reloads (main.js takes
// the mark out of the address), in a display-mode the manifest gives; a tab opened at that URL
// is display-mode browser. Installs made before the start_url had the mark open at "/" until
// Chrome refreshes the WebAPK from the manifest: a phone (coarse pointer) in the app's
// display-mode at load with no Fullscreen API element stands for those (a phone tab can't be
// fullscreen at load; a desktop's pointer is fine).
//
// Pure: main.js hands it the page's pieces, screenmode.test.mjs stubs.
//   installed(): the page runs as the installed app
//   orientation: screen.orientation (or null): {type, lock(type) -> Promise, unlock()}
//   fullscreen: {element(), enter() -> Promise<ok: keyboard lock held>, exit()}
export const APP_PARAM = "app"; // ?app=1: the manifest's start_url
export const APP_SESSION_KEY = "cs.app";
const APP_MODES = ["fullscreen", "standalone", "minimal-ui"];

// Where the game runs: null in a browser tab, "ios" installed on an iPhone or iPad (Safari's
// navigator.standalone), "app" installed elsewhere (Android: the manifest's display-mode
// fullscreen; standalone or minimal-ui where a browser gives that instead).
//   search: location.search; storage: sessionStorage (or null); fullscreenElement: the document's
export function launchedAs({ search = "", storage = null, matchMedia, nav, fullscreenElement = null } = {}) {
  if (nav?.standalone === true) return "ios";
  const q = (m) => { try { return !!matchMedia?.(m)?.matches; } catch { return false; } };
  if (!APP_MODES.some((m) => q(`(display-mode: ${m})`))) return null; // a tab (one opened at the start_url too)
  let marked = new URLSearchParams(search).get(APP_PARAM) === "1";
  try {
    if (marked) storage?.setItem(APP_SESSION_KEY, "1");
    else marked = storage?.getItem(APP_SESSION_KEY) === "1";
  } catch { /* storage blocked: the URL's mark alone */ }
  if (marked) return "app";
  return !fullscreenElement && q("(pointer: coarse)") ? "app" : null; // an install from before the mark
}

// F11 in a browser tab (tk_994759ba): "exit" our fullscreen, "enter" it (the document's, so LEAVE
// can leave it), or null: the browser's own F11. In our fullscreen the Keyboard Lock hands every
// key to the page, F11 too, so the browser never sees it: the game does it, in play and in the
// menus. Out of it, in play, into ours; the menus and the browser's F11 mode (its F11 takes it
// out) keep the browser's. Never in the installed app or on a phone (the manifest's fullscreen).
export function fullscreenKey({ installed, touch, element, playing, browserFullscreen }) {
  if (installed || touch) return null;
  if (element) return "exit";
  if (!playing || browserFullscreen) return null;
  return "enter";
}

// The menus' EXIT (tk_c0a17029), by where the game runs: "close" installed on Android (the
// window closes; where the platform won't let it, a goodbye after EXIT_FALLBACK_MS, never a
// dead button); none on iOS (nothing can close an iOS web app) or in a tab (a script can't
// close a tab it didn't open; the tab has its own X).
export function exitKind(installed) { return installed === "app" ? "close" : null; }
export const EXIT_FALLBACK_MS = 500;

export function createScreenMode({ installed, orientation, fullscreen }) {
  const lock = (type) => { try { orientation?.lock?.(type)?.catch?.(() => {}); } catch { /* not here (iOS Safari has no lock, a desktop) */ } };
  const unlock = () => { try { orientation?.unlock?.(); } catch { /* no lock here */ } };
  const landscapeNow = () => (orientation?.type?.startsWith("landscape") ? orientation.type : "landscape");
  return {
    installed: () => !!installed(),
    // Play (the capture): returns a Promise of {entered, kbLock}, or null when nothing is
    // asked (already fullscreen, the option off, the installed app). touch: a phone.
    play({ touch, wantFullscreen }) {
      if (installed()) {
        if (touch) lock("landscape"); // the manifest's already; asked again, never released
        return null;
      }
      if (!wantFullscreen || fullscreen.element()) return null;
      return fullscreen.enter().then((ok) => {
        if (touch) lock("landscape"); // a phone: landscape where the browser lets us (fullscreen Android)
        return { entered: true, kbLock: !!ok };
      });
    },
    // Out of the match (the menus' Leave, a disconnect): out of the tab's fullscreen.
    leave() {
      if (installed()) return;
      if (fullscreen.element()) fullscreen.exit();
    },
    // Into a car (seated: the current landscape side, for tilt steering) or out of it.
    seated(on) {
      if (on) return lock(landscapeNow());
      if (installed() || fullscreen.element()) lock("landscape");
      else unlock();
    },
  };
}
