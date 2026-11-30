// The Options menu's tabs and its search: which tabs there are (in order),
// the remembered tab (a per-viewer convenience in localStorage, not a cvar),
// tab switching by key, and the search matcher. Pure, so node tests cover it;
// hud.js's Options renders the sections and puts each in its tab.

// (Audio's id is "sound": a scenario naming "audio" counts as a wall-time one, cmd/sim TestRealtimeOnlyForWallTime.)
export const OPTION_TABS = [
  { id: "controls", label: "Controls" },
  { id: "sound", label: "Audio" },
  { id: "video", label: "Video" },
  { id: "renderer", label: "Renderer" },
  { id: "perf", label: "Performance" },
  { id: "game", label: "Game" },
];

// Each section of the Options menu (its <h4> title) and the tab it sits in.
export const SECTION_TAB = {
  "Mouse": "controls",
  "Controls": "controls",
  "Buy menu": "controls",
  "Touch": "controls",
  "Audio": "sound",
  "Video": "video",
  "Renderer": "renderer",
  "Performance": "perf",
  "Frame pacing & latency": "perf",
  "Crosshair": "game",
  "Replays": "game",
};

export const TAB_STORE = "cs.optionsTab";

export function tabLabel(id) { return OPTION_TABS.find((t) => t.id === id)?.label ?? ""; }

// The remembered tab, or the first one (no storage, a private window, an old id).
export function loadTab(store = globalThis.localStorage) {
  try {
    const id = store?.getItem(TAB_STORE);
    if (OPTION_TABS.some((t) => t.id === id)) return id;
  } catch {}
  return OPTION_TABS[0].id;
}

export function saveTab(id, store = globalThis.localStorage) {
  try { store?.setItem(TAB_STORE, id); } catch {}
}

// The tab dir steps away from id (wrapping around).
export function stepTab(id, dir) {
  const n = OPTION_TABS.length, i = Math.max(0, OPTION_TABS.findIndex((t) => t.id === id));
  return OPTION_TABS[(i + dir + n) % n].id;
}

// What a keydown does to the tabs: -1, +1 or 0. Q/E switch unless you are
// typing in a text field; ←/→ only when no form field has the focus (a slider
// or a select uses its arrows itself).
export function tabKeyDir(code, focus) {
  const tag = focus?.tagName ?? "";
  const field = tag === "SELECT" || tag === "TEXTAREA" || tag === "INPUT";
  const typing = tag === "TEXTAREA" || (tag === "INPUT" && !["checkbox", "radio", "range", "color", "button"].includes(focus.type));
  if ((code === "KeyQ" || code === "KeyE") && !typing) return code === "KeyQ" ? -1 : 1;
  if ((code === "ArrowLeft" || code === "ArrowRight") && !field) return code === "ArrowLeft" ? -1 : 1;
  return 0;
}

// The search's words, lower case; none = no search (the tabs show).
export function searchTerms(q) { return String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean); }

// A row matches when every word is in its text (label, cvar name, tooltip);
// "_" and "-" count as spaces too, so "crosshair size" finds cl_crosshairsize's row and "r pt" the ray tracer's.
export function rowMatches(terms, text) {
  if (!terms.length) return true;
  const t = String(text).toLowerCase(), loose = t.replace(/[_-]+/g, " ");
  return terms.every((w) => t.includes(w) || loose.includes(w));
}
