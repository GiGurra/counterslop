// The screen's fullscreen and orientation, in a browser tab and in the installed app
// (tk_a086c089; docs/touch.md "Installed as an app").
//
// A browser tab: Play asks for fullscreen (cl_fullscreen) and, on a phone, locks landscape
// (Android grants the lock only in fullscreen); leaving the match exits fullscreen; in a car
// the lock keeps the current landscape side (tilt steering must not turn the screen), and
// out of it the game's landscape again in fullscreen, else unlocked.
//
// The installed app (display-mode fullscreen or standalone: the manifest's display and
// orientation, internal/app/pwa.go): the manifest owns both. The window is already
// fullscreen and landscape-locked, and is not a Fullscreen API element
// (document.fullscreenElement stays null), so the tab's rules there asked for an element
// fullscreen on Play and unlocked the screen on leaving a car: an unlock or a fullscreen
// exit dropped the manifest's lock and the app turned to portrait with the phone. So: no
// Fullscreen API at all, never unlock; leaving a car locks landscape again (the seated lock
// on the current landscape side stays).
//
// Pure: main.js hands it the page's pieces, screenmode.test.mjs stubs.
//   installed(): the page runs as the installed app
//   orientation: screen.orientation (or null): {type, lock(type) -> Promise, unlock()}
//   fullscreen: {element(), enter() -> Promise<ok: keyboard lock held>, exit()}
export const INSTALLED_QUERY = "(display-mode: fullscreen), (display-mode: standalone), (display-mode: minimal-ui)";

// Where the game runs: null in a browser tab, "ios" installed on an iPhone or iPad (Safari's
// navigator.standalone), "app" installed elsewhere (Android: the manifest's display-mode
// fullscreen; standalone or minimal-ui where a browser gives that instead). As Kai Force's.
export function installedAs(matchMedia, nav) {
  if (nav?.standalone === true) return "ios";
  for (const m of ["fullscreen", "standalone", "minimal-ui"]) if (matchMedia?.(`(display-mode: ${m})`)?.matches) return "app";
  return null;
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
