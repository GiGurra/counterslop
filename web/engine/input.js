// Keyboard + pointer-lock mouse, as plain codes: KeyboardEvent.code for keys
// (layout independent), Mouse0..MouseN (raw event.button) for buttons and MWheelUp/MWheelDown for
// wheel notches (a press and release at once). What a code does is up to the
// game (its binds); onKey(code, down) reports every edge.
// Mouse buttons are bound by the raw DOM event.button the browser reports
// (0 primary, 1 middle, 2 secondary, 3/4 back/forward on most mice): no
// remapping of our own, so whatever the player presses is what gets bound.
// (Never event.buttons: that bitmask orders secondary/middle differently.)
const MOUSE = (b) => `Mouse${b}`;
// Touch commands' codes (engine/touch.js TOUCH): Touch:+jump, Touch:reload, ...
const TOUCH_CODE = "Touch:";

export function createInput(canvas, wantRaw = () => true) {
  const keys = new Set();
  // st.touch: the touch controls are on (engine/touch.js): no pointer lock; "locked" is then
  // a capture of our own (lock/unlock), the mouse's events don't count, look comes from addLook.
  const st = { dx: 0, dy: 0, locked: false, touch: false, onKey: null, onLock: null };
  // st.pressedAt[code]: the mouse counts not yet taken when code went down (the view at
  // that moment is the frame's start plus these): the click-time view of a shot (takePress).
  st.pressedAt = {};
  const press = (code) => { if (!keys.has(code)) { keys.add(code); st.pressedAt[code] = [st.dx, st.dy]; st.onKey?.(code, true); } };
  const release = (code) => { if (keys.delete(code)) st.onKey?.(code, false); };

  addEventListener("keydown", (e) => {
    // F11: the game's fullscreen toggle where the game takes it (main.js onFullscreenKey), else the browser's.
    if (e.code === "F11" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && st.onFullscreenKey?.()) { e.preventDefault(); return; }
    if (e.target.tagName === "INPUT") return;
    if (e.code === "Tab") e.preventDefault();
    // In game, Ctrl/Meta+key is crouch-strafing, not a shortcut (Ctrl+D bookmark, Ctrl+S save...).
    // Reserved ones (Ctrl+W/T/N) ignore this in a window; fullscreen keyboard lock and beforeunload cover them.
    if (st.locked && (e.ctrlKey || e.metaKey)) e.preventDefault();
    // With the whole keyboard locked, Esc reaches the page instead of the browser
    // (holding it still leaves fullscreen), so release the mouse ourselves.
    if (e.code === "Escape" && st.locked) document.exitPointerLock();
    // A key is user activation (Esc is not): aim again if the game wants it.
    // A lock the game asked for without one (back in play after the tickets
    // spawn screen, the Esc menu's resume) the browser may refuse; the first
    // key you press after it captures the mouse, not only a click.
    else if (e.code !== "Escape" && !st.locked && st.aimOnKey?.()) st.lock();
    press(e.code);
  });
  addEventListener("keyup", (e) => release(e.code));
  const releaseAll = () => { for (const c of [...keys]) release(c); };
  addEventListener("blur", releaseAll);
  // Drop every held code (opening a menu or the console must not leave W stuck).
  st.releaseKeys = releaseAll;
  // Test harness: hold exactly these codes (edges are reported like real ones).
  st.setHeld = (codes) => {
    for (const c of [...keys]) if (!codes.includes(c)) release(c);
    for (const c of codes) press(c);
  };
  const mouseIn = () => st.locked && !st.touch;
  addEventListener("mousemove", (e) => {
    if (!mouseIn()) return;
    st.dx += e.movementX; st.dy += e.movementY;
  });
  addEventListener("mousedown", (e) => { if (mouseIn()) press(MOUSE(e.button)); });
  addEventListener("mouseup", (e) => release(MOUSE(e.button)));
  // No browser context menu anywhere in the game (right-click is a game
  // button, also while binding it in Controls), except in text fields and
  // elements marked data-native-menu (the console log: right-click > Copy).
  // Never while the mouse is captured: then right-click is a game button.
  addEventListener("contextmenu", (e) => { if (st.locked || !e.target?.closest?.("input, textarea, [data-native-menu]")) e.preventDefault(); });
  // Ctrl+wheel is the browser's page zoom. In game (Ctrl is crouch) or in
  // fullscreen it must not zoom; only a non-passive listener may cancel it.
  // In a window outside the game, zoom stays (accessibility).
  addEventListener("wheel", (e) => {
    if (e.ctrlKey && (st.locked || document.fullscreenElement)) e.preventDefault();
  }, { passive: false });
  // Wheel: one notch per ~50 units (trackpads send many small deltas).
  let wheelAcc = 0;
  addEventListener("wheel", (e) => {
    if (!mouseIn()) return;
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) >= 50) {
      const code = wheelAcc > 0 ? "MWheelDown" : "MWheelUp";
      wheelAcc = 0;
      st.onKey?.(code, true); st.onKey?.(code, false);
    }
  }, { passive: true });
  const onClick = () => st.locked || (st.onClickLock ? st.onClickLock() : st.lock());
  canvas.addEventListener("click", onClick);
  // A live renderer switch puts a fresh canvas in the old one's place: clicks and the lock move to it.
  st.setCanvas = (c) => {
    canvas.removeEventListener("click", onClick);
    canvas = c;
    canvas.addEventListener("click", onClick);
  };
  document.addEventListener("pointerlockchange", () => {
    if (st.touch) return; // the touch controls' capture is our own
    st.locked = document.pointerLockElement === canvas;
    if (!st.locked) for (const c of [...keys]) if (c.startsWith("Mouse")) release(c); // keys stay: keep walking while re-aiming
    st.onLock?.(st.locked);
  });

  // Raw (unaccelerated) counts make CS-style sensitivity values mean the same thing here.
  // st.raw: whether the last capture got raw counts: true, false (OS-accelerated
  // movement: raw input off, or the browser can't), null (pending or never locked).
  // Chromium and Firefox 152+ (Windows, macOS) take unadjustedMovement and say so
  // by resolving; elsewhere it rejects or throws NotSupportedError, and browsers
  // whose requestPointerLock returns no promise ignore the option.
  st.mayLock = null; // () => false keeps the cursor (a clickable menu is up)
  st.aimOnKey = null; // () => true: a key press (user activation) asks for the lock
  st.raw = null;
  st.onRaw = null; // (raw) => ...: st.raw changed
  const setRaw = (r) => { if (st.raw !== r) { st.raw = r; st.onRaw?.(r); } };
  const plainLock = () => {
    setRaw(false);
    try { canvas.requestPointerLock()?.catch?.(() => {}); } catch { /* not allowed now: the next click retries */ }
  };
  // Touch: capture and release are ours (no pointer lock on a phone), reported as the lock's are.
  const touchLock = (on) => {
    if (st.locked === on) return;
    st.locked = on;
    if (!on) for (const c of [...keys]) if (c.startsWith("Mouse") || c.startsWith(TOUCH_CODE)) release(c);
    st.onLock?.(on);
  };
  st.lock = () => {
    if (st.touch) { if (st.mayLock?.() !== false) touchLock(true); return; }
    if (document.pointerLockElement === canvas || st.mayLock?.() === false) return;
    if (!wantRaw()) return plainLock();
    let p;
    // A synchronous throw used to leave the mouse uncaptured; lock without the option instead.
    try { p = canvas.requestPointerLock({ unadjustedMovement: true }); } catch { return plainLock(); }
    if (typeof p?.then !== "function") return setRaw(false);
    p.then(() => setRaw(true), (e) => { if (e?.name === "NotSupportedError") plainLock(); });
  };

  // Give the mouse back (a menu opened): pointer lock's exit, or the touch capture's.
  st.unlock = () => { if (st.touch) touchLock(false); else document.exitPointerLock?.(); };
  // Turn the touch controls on or off. Switching drops whatever capture there was.
  st.setTouch = (on) => {
    on = !!on;
    if (on === st.touch) return;
    if (st.locked) st.unlock();
    st.touch = on;
    st.locked = false;
  };
  // Touch look: counts as the mouse's (sensitivity, zoom and invert apply).
  st.addLook = (dx, dy) => { st.dx += dx; st.dy += dy; };
  // A touch command held or released: its code (TOUCH + cmd) goes down / up as a key's.
  st.touchHold = (cmd, on) => (on ? press : release)(TOUCH_CODE + cmd);
  st.touchTap = (cmd) => { press(TOUCH_CODE + cmd); release(TOUCH_CODE + cmd); };

  // Fullscreen + Keyboard Lock (Chromium): lets Ctrl crouch without Ctrl+W closing the tab.
  st.kbLocked = false;
  st.enterFullscreen = async () => {
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: "hide" });
      // Whole keyboard: every Ctrl+key (W, D, S, R, ...) reaches the game instead of the browser.
      await navigator.keyboard?.lock?.();
      st.kbLocked = !!navigator.keyboard?.lock;
    } catch { st.kbLocked = false; }
    return st.kbLocked;
  };
  document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement) st.kbLocked = false; });
  st.held = () => [...keys];
  // Whether a code is held. A Ctrl/Shift/Alt code accepts either side's key.
  st.down = (code) => {
    if (keys.has(code)) return true;
    const m = /^(Control|Shift|Alt)(Left|Right)$/.exec(code);
    return !!m && (keys.has(m[1] + "Left") || keys.has(m[1] + "Right"));
  };
  st.takeMouse = () => { const d = [st.dx, st.dy]; st.dx = st.dy = 0; return d; };
  // The counts pending when code was last pressed (since the last takeMouse), once; null if none.
  st.takePress = (code) => { const d = st.pressedAt[code] ?? null; delete st.pressedAt[code]; return d; };
  return st;
}
