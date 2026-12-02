import { test } from "node:test";
import assert from "node:assert/strict";

// A localStorage with the player's saved settings, before settings.js loads them.
function storage(saved) {
  const m = new Map(saved ? [["cs.settings", JSON.stringify(saved)]] : []);
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), map: m };
}
const fresh = async (saved) => {
  globalThis.localStorage = storage(saved);
  return import(`./settings.js?${Math.random()}`);
};

test("muzzle lights: on by default, the flood off; a software renderer's default is off", async () => {
  const { settings, CVARS } = await fresh();
  assert.equal(settings.get().r_muzzle_light, 1);
  assert.equal(settings.get().r_dynflood, 0);
  assert.equal(CVARS.r_dynflood.def, 0);
  settings.setDefaults({ r_muzzle_light: 0 }); // main.js on SwiftShader / llvmpipe
  assert.equal(settings.get().r_muzzle_light, 0);
  assert.equal(CVARS.r_muzzle_light.def, 0);
  // The player turns them on: saved (it differs from this machine's default).
  settings.set({ r_muzzle_light: 1 });
  assert.equal(JSON.parse(globalThis.localStorage.getItem("cs.settings")).r_muzzle_light, 1);
});

test("muzzle lights: a player's own choice beats the machine's default", async () => {
  const { settings } = await fresh({ _v: 4, r_muzzle_light: 1 });
  settings.setDefaults({ r_muzzle_light: 0 });
  assert.equal(settings.get().r_muzzle_light, 1, "kept");
  const b = await fresh({ _v: 4, r_dynflood: 1 });
  assert.equal(b.settings.get().r_dynflood, 1, "the flood opted into");
  b.settings.setDefaults({ r_muzzle_light: 0 });
  assert.equal(b.settings.get().r_muzzle_light, 0, "never set: the new default");
});

test("graphics defaults (operator's choice): 2 sun cascades, soft 2048² maps, casing shadows, dynamic lights on; the ray tracer's shadows hard", async () => {
  const { settings } = await fresh({ _v: 4 });
  const v = settings.get();
  assert.deepEqual([v.r_shadow_cascades, v.r_shadow_quality, v.r_shadowmap_size, v.r_casing_shadows, v.r_muzzle_light, v.r_fx_lights, v.r_pt_shadows], [2, 2, 2048, 1, 1, 1, "hard"]);
});

test("phone defaults: valid values, lighter than the desktop's; a player's own choice stays", async () => {
  const { settings, CVARS, PHONE_DEFAULTS, coerce } = await fresh({ _v: 4, r_render_scale: 120 });
  for (const [k, v] of Object.entries(PHONE_DEFAULTS)) assert.equal(coerce(k, v), v, `${k} ${v} is a valid value`);
  assert.ok(PHONE_DEFAULTS.r_render_scale < CVARS.r_render_scale.def && PHONE_DEFAULTS.r_shadowmap_size < CVARS.r_shadowmap_size.def);
  assert.ok(PHONE_DEFAULTS.r_shadow_cascades < CVARS.r_shadow_cascades.def && PHONE_DEFAULTS.r_casing_shadows < CVARS.r_casing_shadows.def);
  settings.setDefaults(PHONE_DEFAULTS);
  assert.equal(settings.get().r_render_scale, 120, "set by the player: kept");
  assert.equal(settings.get().r_shadow_quality, 1);
  assert.equal(settings.get().cl_touch, "auto");
  assert.equal(settings.get().touch_sensitivity, 0.3);
});

// Options -> renderer-specific rows: every render cvar (r_*) says which renderers read it.
test("renderer tags: every r_* cvar names its renderers, each one that ignores it gets a why", async () => {
  const { CVARS, RENDERERS } = await fresh();
  const render = Object.keys(CVARS).filter((k) => k.startsWith("r_"));
  assert.ok(render.length >= 30, "the render cvars");
  for (const k of render) {
    const r = CVARS[k].renderers;
    assert.ok(Array.isArray(r) && r.length, `${k}: renderers`);
    for (const b of r) assert.ok(RENDERERS.includes(b), `${k}: ${b}`);
    for (const b of RENDERERS) if (!r.includes(b)) assert.match(CVARS[k].why?.[b] ?? "", /^.{12,}$/, `${k}: why on ${b}`);
  }
  // Nothing outside r_* is renderer-specific (a tag there would be missed by the list above).
  for (const [k, c] of Object.entries(CVARS)) if (!k.startsWith("r_")) assert.equal(c.renderers, undefined, k);
});

test("rendererGate: the raster's shadow and AA cvars on the ray tracer, the tracer's on raster, WebGL-only flags", async () => {
  const { rendererGate, CVARS } = await fresh();
  const v = { r_pt_shadows: "hard" };
  for (const k of ["r_shadow_quality", "r_shadowmap_size", "r_shadow_cascades", "r_shadow_filter", "r_lamp_shadows", "r_lamp_shadow_count", "r_lamp_shadow_filter", "r_light_shadows", "r_dynlight_shadows", "r_aa"]) {
    assert.match(rendererGate(k, "pathtrace", v), /^Not used by the ray tracer: /, k);
    assert.equal(rendererGate(k, "webgpu", v), null, k);
    assert.equal(rendererGate(k, "webgl", v), null, k);
  }
  // The tracer's hybrid shadows take the sun from the raster's shadow map: its settings apply then.
  for (const k of ["r_shadow_quality", "r_shadowmap_size", "r_shadow_cascades", "r_shadow_filter"]) assert.equal(rendererGate(k, "pathtrace", { r_pt_shadows: "hybrid" }), null, k);
  assert.match(rendererGate("r_lamp_shadows", "pathtrace", { r_pt_shadows: "hybrid" }), /lamp/);
  // What every renderer reads.
  for (const k of ["r_render_scale", "r_pattern_sharpness", "r_casing_shadows", "r_muzzle_light", "r_fx_lights", "r_dynflood", "r_power_preference", "r_gpu_fence", "r_renderer"])
    for (const b of ["webgl", "webgpu", "pathtrace"]) assert.equal(rendererGate(k, b, v), null, `${k} on ${b}`);
  // WebGL only.
  for (const k of ["r_desynchronized", "r_finish"]) {
    assert.equal(rendererGate(k, "webgl", v), null);
    assert.match(rendererGate(k, "webgpu", v), /^WebGL only/);
    assert.match(rendererGate(k, "pathtrace", v), /^WebGL only/);
  }
  // The tracer's own.
  for (const k of Object.keys(CVARS).filter((k) => k.startsWith("r_pt_"))) {
    assert.equal(rendererGate(k, "pathtrace", v), null, k);
    assert.match(rendererGate(k, "webgpu", v), /Ray tracer only/, k);
  }
  // No renderer known yet, or not a render cvar: nothing gated.
  assert.equal(rendererGate("r_lamp_shadows", undefined, v), null);
  assert.equal(rendererGate("volume", "pathtrace", v), null);
  assert.equal(rendererGate("nope", "pathtrace", v), null);
});

test("touch_layout: its normal text, default empties it, nothing parsable is refused; saved and loaded", async () => {
  const { settings, coerce } = await fresh({ _v: 4, touch_layout: "L.fire:0.5,0.6" });
  assert.equal(settings.get().touch_layout, "L.fire:0.500,0.600", "a saved layout loads in its normal form");
  assert.equal(coerce("touch_layout", "P.jump:0.9,0.3 L.fire:0.52,0.64"), "L.fire:0.520,0.640 P.jump:0.900,0.300");
  assert.equal(coerce("touch_layout", "default"), "");
  assert.equal(coerce("touch_layout", ""), "");
  assert.equal(coerce("touch_layout", "sideways"), undefined);
  settings.set({ touch_layout: "" });
  assert.equal(JSON.parse(globalThis.localStorage.getItem("cs.settings")).touch_layout, undefined, "the default isn't stored");
});
