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
