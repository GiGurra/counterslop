// The ray tracer's overlays' shadows (rtoverlay.js, docs/raytrace.md "Overlays"): the
// visibility code the trace writes beside its depth and the overlay reads, the see-through
// solids' rays, and the programs that carry them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { visCode, visDecode, localVis, shadowScene, solidVis } from "./rtoverlay.js";
import { rtWgsl, rtSource, staticBoxes } from "./raytrace.js";
import { translateProgram } from "./wgsl.js";
import { SOLID_VS, solidFS, mapFS, MAP_VS } from "../shaders.js";
import { DECAL_VS, decalFS, BIT_VS, bitFS } from "../instanced.js";
import { PT_SHADOWS, DENOISE, CONE_DEBUG } from "./rtshadow.js";
import { MATERIALS } from "../../assets/materials/index.js";
import { PALETTE } from "../../assets/palette.js";
import { SKY } from "../../assets/sky.js";

test("the visibility code: 8 bits each, exact in an f32 (the trace's rg32float), decoded as written", () => {
  for (const s of [0, 0.25, 0.5, 1]) {
    for (const l of [0, 0.1, 0.77, 1]) {
      const g = visCode(s, l);
      assert.equal(Math.fround(g), g, "exact in an f32");
      const [ds, dl] = visDecode(g);
      assert.ok(Math.abs(ds - s) <= 0.5 / 255 && Math.abs(dl - l) <= 0.5 / 255, `${s},${l} -> ${ds},${dl}`);
    }
  }
  assert.deepEqual(visDecode(visCode(1, 1)), [1, 1], "lit: the trace's default (no hit, no light())");
  assert.deepEqual(visDecode(visCode(-1, 2)), [0, 1], "clamped");
});

test("local visibility: the shadowed sum's luminance over the unshadowed's; nothing lighting it: 1", () => {
  assert.equal(localVis([0, 0, 0], [0, 0, 0]), 1);
  assert.equal(localVis([1, 1, 1], [0, 0, 0]), 0);
  assert.ok(Math.abs(localVis([1, 1, 1], [0.5, 0.5, 0.5]) - 0.5) < 1e-9);
  assert.ok(Math.abs(localVis([0, 1, 0], [0, 0.25, 0]) - 0.25) < 1e-9, "by luminance");
});

// A floor, a wall at x 2..3 (0..4 high), a lamp each side of it, a lid above the cut at y 6.
const box = (min, max, kind = "brick") => ({ min, max, kind });
const MAP = { boxes: [box([-10, -1, -10], [10, 0, 10]), box([2, 0, -5], [3, 4, 5]), box([-10, 6, -10], [10, 7, 10])], cut: 5 };
const KINDS = { brick: 0 };
const SUN_X = [Math.SQRT1_2, Math.SQRT1_2, 0]; // from +x, 45°
const lamp = (pos, extra = {}) => ({ pos, range: 10, color: [1, 1, 1], intensity: 1, ...extra });

test("a see-through solid's rays: the sun and each lamp in reach, weighted by its light there", () => {
  const sc = shadowScene(staticBoxes(MAP, KINDS));
  const all = () => true;
  // behind the wall from the sun, under the lid: the sun is blocked either way
  assert.deepEqual(solidVis(sc, [0, 1, 0], SUN_X, [], all), [0, 1], "below the lid: no sun; no lamps: lit");
  assert.equal(solidVis(sc, [5, 1, 0], [0, 1, 0], [], all, true)[0], 1, "above the cut the lid is open");
  assert.equal(solidVis(sc, [5, 1, 0], [0, 1, 0], [], all, false)[0], 0, "below it the lid shadows");
  // a lamp beyond the wall: blocked; one on this side: clear
  const far = lamp([5, 1, 0]), near = lamp([-1, 1, 0]);
  assert.equal(solidVis(sc, [0, 1, 0], SUN_X, [far], all)[1], 0);
  assert.equal(solidVis(sc, [0, 1, 0], SUN_X, [near], all)[1], 1);
  assert.equal(solidVis(sc, [0, 1, 0], SUN_X, [far], () => false)[1], 1, "a lamp the tracer doesn't trace: unshadowed");
  // both: the near one's share of the light (the far one is 5 m away, the near 1 m)
  const att = (d, r = 10) => (1 - (d * d) / (r * r)) ** 2 / (1 + d * d);
  const v = solidVis(sc, [0, 1, 0], SUN_X, [far, near], all)[1];
  assert.ok(Math.abs(v - att(1) / (att(1) + att(5))) < 1e-9, `${v}`);
  // out of reach, or a spot facing away: no weight
  assert.equal(solidVis(sc, [0, 1, 0], SUN_X, [lamp([5, 1, 0], { range: 4 })], all)[1], 1);
  assert.equal(solidVis(sc, [0, 1, 0], SUN_X, [lamp([5, 1, 0], { kind: "spot", dir: [1, 0, 0], cone: 30 })], all)[1], 1);
  assert.equal(solidVis(sc, [0, 1, 0], SUN_X, [lamp([5, 1, 0], { kind: "spot", dir: [-1, 0, 0], cone: 30 })], all)[1], 0);
});

test("the trace writes the visibility beside its depth in every variant (rg32float, one store)", () => {
  for (const mode of [...PT_SHADOWS, CONE_DEBUG]) {
    for (const heat of [0, 1]) {
      const w = rtWgsl(mode, false, heat);
      assert.match(w, /var outDepth: texture_storage_2d<rg32float, write>/, mode);
      assert.equal(w.match(/textureStore\(outDepth,/g).length, 1, `${mode}: only rtDepthOut stores the depth`);
      assert.match(w, /rtDepthOut\(px, depth\)/, mode);
      assert.match(w, /rtVisBegin\(\);/, `${mode}: lit until light() says otherwise`);
    }
  }
  // the code: sun * 255 * 256 + local * 255, as visCode
  assert.match(rtWgsl(), /floor\(clamp\(gRtSunV, 0\.0, 1\.0\) \* 255\.0 \+ 0\.5\) \* 256\.0 \+ floor\(l \* 255\.0 \+ 0\.5\)/);
  // light() records them (the library's globals the WGSL reads)
  const look = { palette: PALETTE, materials: MATERIALS, sky: SKY };
  for (const mode of ["hard", DENOISE]) {
    const src = rtSource(look, null, true, mode);
    const t = translateProgram({ fs: src.src, name: "rt", compute: { roots: src.roots, wgsl: src.wgsl, slots: src.slots } });
    for (const g of ["gRtSunV", "gRtLocU", "gRtLocS"]) assert.match(t.code, new RegExp(`var<private> ${g}:`), `${mode}: ${g}`);
  }
});

test("the overlay programs read it with RT_OVERLAY only (the tracer's), the raster's unchanged", () => {
  for (const defs of [[], ["HAS_LIGHTS"], ["HAS_LIGHTS", "HAS_LIGHT_SHADOWS"]]) {
    const progs = (d) => [
      translateProgram({ vs: DECAL_VS, fs: decalFS(PALETTE, d), name: "decal" }),
      translateProgram({ vs: BIT_VS, fs: bitFS(PALETTE, d), name: "bit" }),
      translateProgram({ vs: SOLID_VS, fs: solidFS(PALETTE, d), draw: ["uModel", "uColor", "uEmit", "uAlpha", "uRtOvVis"], name: "solid" }),
    ];
    for (const p of progs([...defs, "RT_OVERLAY"])) {
      assert.deepEqual(p.bindings.filter((b) => b.name === "uRtVis").map((b) => b.sampleType), ["unfilterable-float"], p.name);
      assert.ok(p.U.fields.uRtOv, `${p.name}: uRtOv`);
      assert.ok(!/fn dynShadow\(/.test(p.code), `${p.name}: no cube shadows (the tracer renders none)`);
    }
    const solid = progs([...defs, "RT_OVERLAY"])[2];
    assert.ok(solid.D.fields.uRtOvVis, "a solid's visibility is per draw");
    for (const p of progs(defs)) {
      assert.ok(!p.bindings.some((b) => b.name === "uRtVis") && !p.U.fields.uRtOv, `${p.name}: not without RT_OVERLAY`);
    }
  }
  // the map's program (never an overlay) doesn't change
  const m = translateProgram({ vs: MAP_VS, fs: mapFS(PALETTE, MATERIALS, ["HAS_LIGHTS"]), name: "map" });
  assert.ok(!m.code.includes("uRtVis"));
});
