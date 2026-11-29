import { test } from "node:test";
import assert from "node:assert/strict";
import { OPTION_TABS, SECTION_TAB, TAB_STORE, tabLabel, loadTab, saveTab, stepTab, tabKeyDir, searchTerms, rowMatches } from "./optiontabs.js";

const mem = (init = {}) => { const m = { ...init }; return { getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); }, m }; };
const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };

test("tabs: the six in order, every section in one of them", () => {
  assert.deepEqual(OPTION_TABS.map((t) => t.label), ["Controls", "Audio", "Video", "Renderer", "Performance", "Game"]);
  const ids = new Set(OPTION_TABS.map((t) => t.id));
  for (const [sec, t] of Object.entries(SECTION_TAB)) assert.ok(ids.has(t), `${sec} -> ${t}`);
  for (const t of ids) assert.ok(Object.values(SECTION_TAB).includes(t), `tab ${t} has no section`);
  assert.equal(SECTION_TAB["Frame pacing & latency"], "perf");
  assert.equal(SECTION_TAB.Crosshair, "game");
  assert.equal(tabLabel("perf"), "Performance");
  assert.equal(tabLabel("nope"), "");
});

test("remembered tab: saved and loaded; unknown, missing or broken storage falls back to Controls", () => {
  const s = mem();
  assert.equal(loadTab(s), "controls");
  saveTab("video", s);
  assert.equal(s.m[TAB_STORE], "video");
  assert.equal(loadTab(s), "video");
  assert.equal(loadTab(mem({ [TAB_STORE]: "gone" })), "controls");
  assert.equal(loadTab(broken), "controls");
  assert.doesNotThrow(() => saveTab("sound", broken));
  assert.equal(loadTab(null), "controls");
});

test("stepTab wraps both ways; an unknown id steps from the first", () => {
  assert.equal(stepTab("controls", 1), "sound");
  assert.equal(stepTab("controls", -1), "game");
  assert.equal(stepTab("game", 1), "controls");
  assert.equal(stepTab("bogus", 1), "sound");
});

test("tab keys: Q/E unless typing, arrows only off form fields", () => {
  const el = (tagName, type) => ({ tagName, type });
  assert.equal(tabKeyDir("KeyQ", null), -1);
  assert.equal(tabKeyDir("KeyE", el("BODY")), 1);
  assert.equal(tabKeyDir("ArrowLeft", el("BUTTON")), -1);
  assert.equal(tabKeyDir("ArrowRight", el("BODY")), 1);
  assert.equal(tabKeyDir("KeyE", el("INPUT", "search")), 0, "typing in the search");
  assert.equal(tabKeyDir("KeyQ", el("INPUT", "text")), 0);
  assert.equal(tabKeyDir("KeyQ", el("INPUT", "number")), 0);
  assert.equal(tabKeyDir("KeyE", el("TEXTAREA")), 0);
  assert.equal(tabKeyDir("KeyE", el("INPUT", "range")), 1, "a slider has no use for E");
  assert.equal(tabKeyDir("KeyE", el("INPUT", "checkbox")), 1);
  assert.equal(tabKeyDir("KeyQ", el("SELECT")), -1);
  assert.equal(tabKeyDir("ArrowRight", el("INPUT", "range")), 0, "the slider's own arrows");
  assert.equal(tabKeyDir("ArrowLeft", el("SELECT")), 0);
  assert.equal(tabKeyDir("KeyW", el("BODY")), 0);
});

test("search: every word, any case, _ and - as spaces", () => {
  assert.deepEqual(searchTerms("  Crosshair   SIZE "), ["crosshair", "size"]);
  assert.deepEqual(searchTerms(""), []);
  assert.deepEqual(searchTerms(undefined), []);
  assert.ok(rowMatches([], "anything"));
  assert.ok(rowMatches(searchTerms("shadow"), "r_light_shadows Player lamp shadows"));
  assert.ok(rowMatches(searchTerms("crosshair size"), "cl_crosshairsize Size  Crosshair"));
  assert.ok(rowMatches(searchTerms("r pt"), "r_pt_shadows Ray tracer: shadows"));
  assert.ok(rowMatches(searchTerms("r_pt"), "r_pt_shadows Ray tracer: shadows"));
  assert.ok(!rowMatches(searchTerms("crosshair volume"), "cl_crosshairsize Size Crosshair"));
  assert.ok(rowMatches(searchTerms("FPS"), "cl_showfps Show FPS / frame time / ping"));
});
