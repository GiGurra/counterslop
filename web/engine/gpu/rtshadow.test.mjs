// The ray tracer's shadow variants (engine/gpu/rtshadow.js): the pure parts the WGSL
// mirrors. The GPU side runs in scenario renderer-pathtrace-shadows.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PT_SHADOWS, SUN_TAN, LAMP_RADIUS, LIGHT_SUN, LIGHT_LAMP, LIGHT_MUZZLE, CONE_FAR, CONTACT_MAX_PX,
  lightTan, discSample, pixelRotation, penumbraWidth, penumbraPixels, sdBox, sdWedge, coneVisibility,
  minRatio, coneShadow, shadowBudget, MAX_SHADOW_LIGHTS, BUDGET_BAND, SHADOW_CULL, silhouetteDepth, solidDepth, coneRays, across, octEncode, octDecode, shadowWgsl, shadowDefines, CONTACT_WGSL,
  CONE_DEBUG, CONE_DBG, CONE_DBG_KINDS, CONE_DBG_TINT, coneHull, CONE_TMIN, sdTriangle,
} from "./rtshadow.js";
import { rayBox, rayWedge, slopePlane } from "../bvh.js";
import { rtSource, rtWgsl } from "./raytrace.js";
import { MATERIALS } from "../../assets/materials/index.js";
import { PALETTE } from "../../assets/palette.js";
import { SKY } from "../../assets/sky.js";
import { translateProgram } from "./wgsl.js";
import { readFileSync } from "node:fs";

const close = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ""} ${a} vs ${b} (±${eps})`);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (v) => { const l = Math.hypot(...v); return v.map((x) => x / l); };

test("the variants: the settings' enum, the light sizes every variant shares", () => {
  const settings = readFileSync(new URL("../../ui/settings.js", import.meta.url), "utf8");
  assert.ok(settings.includes(`enum: ${JSON.stringify(PT_SHADOWS).replace(/,/g, ", ")}`), "r_pt_shadows lists exactly these");
  close(Math.atan(SUN_TAN) * 180 / Math.PI, 1, 1e-9, "the sun: 1° angular radius");
  assert.equal(lightTan(LIGHT_SUN, 5), SUN_TAN);
  close(lightTan(LIGHT_LAMP, 2), LAMP_RADIUS / 2, 1e-12);
  assert.ok(lightTan(LIGHT_MUZZLE, 2) < lightTan(LIGHT_LAMP, 2), "a muzzle flash is smaller than a bulb");
  assert.ok(Number.isFinite(lightTan(LIGHT_LAMP, 0)), "at the light: capped");
});

test("disc samples: inside the unit disc, area-uniform, stratified, rotated per pixel", () => {
  for (const n of [1, 4, 16, 64]) {
    const s = Array.from({ length: n }, (_, i) => discSample(i, n, 0.3));
    for (const [x, y] of s) assert.ok(x * x + y * y <= 1 + 1e-12);
    // area-uniform: E[r^2] = 1/2, the centroid at the centre
    const r2 = s.reduce((a, [x, y]) => a + x * x + y * y, 0) / n;
    close(r2, 0.5, n === 1 ? 0.5 : 0.02, `n ${n}: mean r^2`);
    if (n >= 16) {
      close(s.reduce((a, [x]) => a + x, 0) / n, 0, 0.06, "centroid x");
      close(s.reduce((a, [, y]) => a + y, 0) / n, 0, 0.06, "centroid y");
      // stratified: every quadrant and every ring of equal area gets its share
      for (let q = 0; q < 4; q++) {
        const inQ = s.filter(([x, y]) => ((Math.atan2(y, x) + 2 * Math.PI) % (2 * Math.PI)) / (Math.PI / 2) | 0 === q ? true : false);
        void inQ;
      }
      const quad = [0, 0, 0, 0];
      for (const [x, y] of s) quad[(x >= 0 ? 0 : 1) + (y >= 0 ? 0 : 2)]++;
      for (const c of quad) assert.ok(Math.abs(c - n / 4) <= Math.max(2, n * 0.08), `quadrants ${quad}`);
      const rings = [0, 0, 0, 0];
      for (const [x, y] of s) rings[Math.min(3, Math.floor((x * x + y * y) * 4))]++;
      for (const c of rings) assert.ok(Math.abs(c - n / 4) <= 1, `rings ${rings}`);
    }
  }
  // a rotation turns the pattern rigidly
  const a = discSample(5, 16, 0), b = discSample(5, 16, Math.PI / 2);
  close(b[0], -a[1], 1e-12); close(b[1], a[0], 1e-12);
  // neighbouring pixels: different rotations, all in [0, 2π)
  const rots = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) rots.push(pixelRotation(x, y));
  for (const r of rots) assert.ok(r >= 0 && r < 2 * Math.PI);
  assert.ok(new Set(rots.map((r) => r.toFixed(3))).size > 50, "64 pixels, (nearly) all different");
  close(pixelRotation(3, 4), pixelRotation(3, 4), 0, "deterministic");
});

test("cone rays: unit, inside the light's cone, around its direction", () => {
  const d = norm([0.3, 0.8, -0.2]), k = 0.05;
  const [u, v] = across(d);
  close(dot(u, d), 0, 1e-12); close(dot(v, d), 0, 1e-12); close(dot(u, v), 0, 1e-12);
  const rays = coneRays(d, k, 32, 1.1);
  for (const r of rays) { close(Math.hypot(...r), 1, 1e-12); assert.ok(dot(r, d) >= Math.cos(Math.atan(k)) - 1e-12); }
  const mean = norm([0, 1, 2].map((a) => rays.reduce((s, r) => s + r[a], 0)));
  assert.ok(dot(mean, d) > 0.99999, "centred on d");
  const up = across([0, 1, 0]); // straight up: a basis still
  close(Math.hypot(...up[0]), 1, 1e-12);
});

test("penumbra width: the light's diameter through the blocker, growing with the gap; in pixels, capped", () => {
  close(penumbraWidth(10, LIGHT_SUN, 0, 1), 2 * SUN_TAN * 10, 1e-12, "the sun, 10 m behind its blocker");
  assert.equal(penumbraWidth(0, LIGHT_SUN, 0, 1), 0, "contact: hard");
  close(penumbraWidth(10, LIGHT_SUN, 0, 0.5), 4 * SUN_TAN * 10, 1e-12, "grazing: stretched by 1/n.l");
  assert.equal(penumbraWidth(10, LIGHT_SUN, 0, 0.01), penumbraWidth(10, LIGHT_SUN, 0, 0.1), "capped at n.l 0.1");
  // a lamp 4 m away, its blocker 1 m from the receiver: 2R * 1 / 3
  close(penumbraWidth(1, LIGHT_LAMP, 4, 1), (2 * LAMP_RADIUS) / 3, 1e-12);
  // PCSS against brute force: the shadow of a blocker edge from a disc light's extremes
  for (const [tb, dist] of [[0.5, 3], [2, 5]]) {
    const R = LAMP_RADIUS, gap = dist - tb; // receiver at 0, blocker edge at tb, light at dist
    const w = 2 * R * tb / gap; // the two lines from the light's edges through the blocker's edge
    close(penumbraWidth(tb, LIGHT_LAMP, dist, 1), w, 1e-12);
  }
  close(penumbraPixels(0.1, 10, 0.002), 5, 1e-9, "10 cm at 10 m, 2 mrad pixels: 5 px");
  assert.equal(penumbraPixels(10, 1, 0.002), 2 * CONTACT_MAX_PX, "capped: the blur's radius is half");
});

test("triangle distance (a road's face in the cone): the nearest of a dense sampling of it; the cone's WGSL handles triangles", () => {
  const a = [0, 0, 0], b = [3, 0.5, 0], c = [1, 2, 1.5];
  close(sdTriangle([1.3, 0.95, 0.6], a, b, c), 0, 1e-9, "on it");
  const rng = ((s) => () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648))(9);
  for (let i = 0; i < 60; i++) {
    const p = [rng() * 6 - 1.5, rng() * 5 - 1.5, rng() * 5 - 1.5];
    let best = Infinity;
    for (let u = 0; u <= 1; u += 1 / 120) for (let v = 0; u + v <= 1 + 1e-12; v += 1 / 120) {
      const q = [0, 1, 2].map((k) => a[k] + u * (b[k] - a[k]) + v * (c[k] - a[k]));
      best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
    }
    const d = sdTriangle(p, a, b, c);
    assert.ok(d <= best + 1e-9 && d >= best - 0.03, `${p}: ${d} vs ${best}`);
  }
  const w = shadowWgsl("cone", false, true);
  for (const s of ["if (q.tri) { return coneSdTri(", "if (q.tri) { // no thickness", "candLo(q), candHi(q)", "if (q.tri) { let i = c & 3u;", "if (q.tri) { e = "]) assert.ok(w.includes(s), s);
  assert.ok(!/q\.tri|coneSdTri|triHit/.test(shadowWgsl("cone")), "none without roads");
});

test("box SDF: exact distance outside and inside; a wedge's too", () => {
  const min = [0, 0, 0], max = [2, 1, 4];
  close(sdBox([3, 0.5, 2], min, max), 1, 1e-12, "a face");
  close(sdBox([3, 2, 5], min, max), Math.sqrt(3), 1e-12, "a corner");
  close(sdBox([1, 0.5, 2], min, max), -0.5, 1e-12, "inside: to the nearest face");
  // brute force: the distance to a dense set of the box's surface points
  let s = 1;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const surf = [];
  for (let i = 0; i < 6000; i++) {
    const p = [rnd() * 2, rnd(), rnd() * 4], a = i % 3;
    p[a] = rnd() < 0.5 ? min[a] : max[a];
    surf.push(p);
  }
  for (let i = 0; i < 40; i++) {
    const p = [rnd() * 8 - 3, rnd() * 6 - 2.5, rnd() * 10 - 3];
    const bf = Math.min(...surf.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
    const d = sdBox(p, min, max);
    if (d > 0) close(d, bf, 0.08, "outside");
    else close(-d, bf, 0.08, "inside");
  }
  // a wedge (every ramp direction): exact as well, not a lower bound (max(box, slope plane)
  // is one: off the slope's edges it is short, and a long ramp's lit penumbra came out too
  // dark next to the blocked side's, a hard step along the silhouette)
  for (const ramp of [1, 2, 3, 4]) {
    const w = { min: [0, 0, 0], max: [4, 2, 3], ramp };
    const pl = slopePlane(w);
    const wsurf = [];
    for (let i = 0; i < 40000; i++) { // points on its five faces: the box's, kept inside the slope, and the slope's
      const p = [rnd() * 4, rnd() * 2, rnd() * 3], a = i % 4;
      if (a < 3) p[a] = rnd() < 0.5 ? w.min[a] : w.max[a];
      else { // onto the slope along y
        const t = ramp <= 2 ? (ramp === 1 ? p[0] / 4 : 1 - p[0] / 4) : (ramp === 3 ? p[2] / 3 : 1 - p[2] / 3);
        p[1] = 2 * t;
      }
      if (dot(pl.n, p) <= pl.c + 1e-9) wsurf.push(p);
    }
    for (let i = 0; i < 60; i++) {
      const p = [rnd() * 8 - 2, rnd() * 6 - 2, rnd() * 7 - 2];
      const d = sdWedge(p, w, pl);
      const inside = sdBox(p, w.min, w.max) < 0 && dot(pl.n, p) < pl.c;
      assert.equal(d < 0, inside, `ramp ${ramp}: the sign says inside: ${p}`);
      const bf = Math.min(...wsurf.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])));
      close(Math.abs(d), bf, 0.06, `ramp ${ramp} at ${p.map((v) => v.toFixed(2))}`);
    }
  }
});

test("cone visibility: the disc's share past a straight edge (Monte Carlo)", () => {
  assert.equal(coneVisibility(1), 1); assert.equal(coneVisibility(-1), 0); close(coneVisibility(0), 0.5, 1e-12);
  for (const h of [-0.8, -0.3, 0.2, 0.7]) {
    let lit = 0, n = 0;
    for (let i = 0; i < 20000; i++) { const [x] = discSample(i, 20000, 0); n++; if (x < h) lit++; }
    close(coneVisibility(h), lit / n, 0.01, `h ${h}`);
  }
  for (let h = -1; h < 1; h += 0.1) assert.ok(coneVisibility(h + 0.1) >= coneVisibility(h), "monotone");
});

test("minRatio: the golden-section search finds the dense scan's minimum (quasiconvex for a convex SDF)", () => {
  let s = 7;
  const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const w = { min: [-1, 0, -1], max: [1, 2, 1], ramp: 3 };
  const pl = slopePlane(w);
  for (let i = 0; i < 60; i++) {
    const o = [rnd() * 10 - 5, rnd() * 3 - 0.5, rnd() * 10 - 5];
    if (sdWedge(o, w, pl) < 0) continue;
    const d = norm([rnd() - 0.5, rnd() - 0.3, rnd() - 0.5]), k = 0.02 + rnd() * 0.1;
    const sd = (p) => (i % 2 ? sdBox(p, w.min, w.max) : sdWedge(p, w, pl));
    const t0 = 1e-3, t1 = 20;
    let bf = Infinity;
    for (let j = 0; j <= 20000; j++) { const t = t0 + (t1 - t0) * j / 20000; bf = Math.min(bf, sd([o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t]) / (t * k)); }
    const m = minRatio(sd, o, d, t0, t1, k);
    assert.ok(m >= bf - 1e-9, "never below the true minimum");
    if (bf < 1.5) close(m, bf, Math.max(0.03, Math.abs(bf) * 0.03), `case ${i}`); // where it shapes the shadow
  }
});

// The reference: rays over the disc, each a hard ray against the boxes (bvh.js's twins).
function raysShadow(o, d, tmax, k, n, boxes) {
  let lit = 0;
  for (const r of coneRays(d, k, n, 0.37)) {
    const hit = boxes.some((b) => (b.plane ? rayWedge(o, r, b, b.plane, 1e-4, tmax) : (() => { const h = rayBox(o, r, b.min, b.max, 1e-4, tmax); return h && h.tn >= 1e-4; })()));
    if (!hit) lit++;
  }
  return lit / n;
}

test("cone shadow vs the reference rays: across a box's edge, near and far, the same penumbra", () => {
  // a wall's top edge at y = 2, 1..1.2 m thick in x: receivers on the floor behind it, the light
  // straight over the edge (each receiver's own direction to it), tan k
  const wall = { min: [0, 0, -50], max: [0.2, 2, 50] };
  for (const [k, tmax] of [[SUN_TAN, 1e4], [0.05, 30]]) {
    for (const dist of [2, 8]) { // the receiver's distance from the edge
      const pen = dist * k; // the penumbra's half width there (perpendicular)
      for (const off of [-1.2, -0.6, 0, 0.6, 1.2]) {
        // the receiver: off half-widths from the hard edge's line, seen along d
        const d = norm([-1, 1, 0]);
        const e = [0.0, 2, 0]; // the near top edge
        const perp = norm([1, 1, 0]);
        const o = [0, 1, 2].map((a) => e[a] - d[a] * dist + perp[a] * off * pen);
        const ref = raysShadow(o, d, tmax, k, 1024, [wall]);
        const cone = coneShadow(o, d, tmax, k, [wall]);
        close(cone, ref, 0.04, `k ${k} dist ${dist} off ${off}`);
      }
    }
  }
  // far from anything: lit; through the wall's middle: dark
  assert.equal(coneShadow([5, 1, 0], [1, 0, 0], 1e4, SUN_TAN, [wall]), 1);
  assert.equal(coneShadow([-5, 1, 0], [1, 0, 0], 1e4, SUN_TAN, [wall]), 0);
  // a ray from inside a box ignores it (as a hard ray: a face touching another box)
  assert.equal(coneShadow([0.1, 1, 0], [-1, 0, 0], 1e4, SUN_TAN, [wall]), 1);
  // beyond tmax nothing shadows (a lamp in front of the wall)
  assert.equal(coneShadow([-5, 1, 0], [1, 0, 0], 2, 0.05, [wall]), 1);
  // the cone stops growing at CONE_FAR: a blocker 2 CONE_FAR away gets CONE_FAR's penumbra
  assert.ok(CONE_FAR > 10);
});

test("cone shadow on a wedge: its slope's edge penumbra as the rays see it", () => {
  const w = { min: [0, 0, -20], max: [4, 2, 20], ramp: 1 };
  w.plane = slopePlane(w);
  const d = norm([0.2, 1, 0]);
  for (const x of [-1, 0.5, 1.5, 2.5, 3.5, 4.5]) {
    const o = [x, 2.4, 0].map((v, a) => v - d[a] * 3);
    close(coneShadow(o, d, 1e4, 0.08, [w]), raysShadow(o, d, 1e4, 0.08, 1024, [w]), 0.04, `x ${x}`);
  }
});

// The operator's "hard lines inside the soft penumbra": a long ramp under a low sun grazing
// along it. Just outside its silhouette the lit side (the SDF) came out up to 0.2 darker than
// the rays (max(box, slope plane) is short off the slope's edges), the blocked side right: a
// step where they meet.
test("cone shadow of a long ramp under a low sun: lit and blocked sides meet the rays across the silhouette", () => {
  const floor = { min: [-60, -1, -60], max: [60, 0, 60] };
  const ramp = { min: [-20, 0, -2], max: [0, 2, 2], ramp: 1 };
  ramp.plane = slopePlane(ramp);
  const d = norm([1, 0.15, 0.4]);
  for (const x of [-15, -13.26, -11]) {
    for (let z = -8.2; z <= -6.0; z += 0.1) {
      const o = [x, 0.003, z];
      close(coneShadow(o, d, 1e4, SUN_TAN, [floor, ramp], 0.3), raysShadow(o, d, 1e4, SUN_TAN, 2048, [floor, ramp]), 0.05, `x ${x} z ${z.toFixed(2)}`);
    }
  }
});

test("coneHull: every box a point of the cone reaches passes; the receiver's own box and boxes beside the thin end don't", () => {
  // a seeded LCG: the same boxes and rays every run
  let seed = 7;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const inBox = (p, b) => p.every((v, i) => v >= b.min[i] && v <= b.max[i]);
  let reached = 0, culled = 0;
  for (let n = 0; n < 400; n++) {
    const d = norm([rnd() - 0.5, rnd() - 0.2, rnd() - 0.5]), o = [rnd() * 4 - 2, rnd() * 2, rnd() * 4 - 2];
    const k = [0.0175, 0.05, 0.2][n % 3], tmax = 2 + rnd() * 10;
    const tc = rnd() * tmax * 1.2, c = [0, 1, 2].map((i) => o[i] + tc * d[i] + (rnd() - 0.5) * 1.5), h = [rnd(), rnd(), rnd()].map((v) => 0.02 + v * 0.4);
    const b = { min: c.map((v, i) => v - h[i]), max: c.map((v, i) => v + h[i]) };
    if (inBox(o, b)) continue;
    const [u, v] = across(d);
    let hit = false;
    for (let i = 0; i <= 200 && !hit; i++) {
      const t = CONE_TMIN + ((tmax - CONE_TMIN) * i) / 200;
      for (let j = 0; j < 24 && !hit; j++) for (const r of [0.25, 0.5, 0.75, 1]) {
        const a = (2 * Math.PI * j) / 24, s = k * t * r;
        const p = [0, 1, 2].map((q) => o[q] + t * d[q] + s * (Math.cos(a) * u[q] + Math.sin(a) * v[q]));
        if (inBox(p, b)) { hit = true; break; }
      }
    }
    const pass = coneHull(o, d, b.min, b.max, k, tmax);
    if (hit) { reached++; assert.ok(pass, `box ${JSON.stringify(b)} reached by the cone from ${o} along ${d} (k ${k})`); } else if (!pass) culled++;
  }
  assert.ok(reached > 20 && culled > 20, `both kinds seen: ${reached} reached, ${culled} culled`);
  // the receiver on a floor box's top, a lamp above at a slant: the floor is out of the cone,
  // though the ray starts on it (the constant-radius slab took it)
  const floor = { min: [-5, -1, -5], max: [5, 0, 5] }, d = norm([0.3, 1, 0.2]);
  assert.equal(coneHull([0, 0, 0], d, floor.min, floor.max, 0.05, 3), false);
  assert.equal(coneHull([0, 0, 0], norm([1, 0.01, 0]), floor.min, floor.max, 0.05, 3), true, "grazing: the cone dips into it");
});

test("octahedral normals round-trip", () => {
  for (const n of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [0, 0, -1], norm([1, -2, 3]), norm([-0.3, -0.1, -0.9]), norm([0.5, 0.5, -0.7])]) {
    const e = octEncode(n);
    assert.ok(Math.abs(e[0]) <= 1 && Math.abs(e[1]) <= 1);
    const m = octDecode(e);
    for (let a = 0; a < 3; a++) close(m[a], n[a], 1e-9, `${n}`);
  }
});

test("the WGSL per variant: its rtShadowL, its defines; the library and the tracer fit together", () => {
  for (const m of PT_SHADOWS) {
    const w = shadowWgsl(m);
    assert.match(w, /fn rtShadowL\(o: vec3f, d: vec3f, tmax: f32, kind: i32, w: f32\) -> f32/);
    assert.equal((rtWgsl(m).match(/fn rtShadowL\(/g) || []).length, 1, m);
    // the budget's wrapper: the variant's own (heavy) shadow has one call site
    assert.equal((w.match(/fn rtShadowV\(/g) || []).length, 1, m);
    assert.equal((w.match(/rtShadowV\(/g) || []).length, 2, `${m}: one call of rtShadowV`);
  }
  assert.match(shadowWgsl("rays"), /rt\.shadowRays/);
  assert.match(shadowWgsl("cone"), /coneCollectStat\(.*\n.*coneCollectDyn\(/);
  assert.match(shadowWgsl("cone"), /return coneCorrect\(conePolar\(o, d, tmax, k, blocked\), k, select\(1\.0, -1\.0, blocked\)\);/);
  assert.ok(!/traceStat|traceDyn/.test(shadowWgsl("cone")), "no BVH traversal of its own but the walks");
  assert.match(shadowWgsl("contact"), /rtSunT = t/);
  assert.deepEqual(shadowDefines("hard"), []);
  assert.deepEqual(shadowDefines("hybrid"), ["RT_SUN_MAP"]);
  assert.deepEqual(shadowDefines("contact"), ["RT_CONTACT"]);
  assert.match(rtWgsl("contact"), /outAux0/); assert.ok(!/outAux0/.test(rtWgsl("cone")));
  assert.match(CONTACT_WGSL, /fn main\(/);
  const look = { palette: PALETTE, materials: MATERIALS, sky: SKY };
  for (const m of PT_SHADOWS) {
    const plain = rtSource(look, new Set([0, 1, 2]), true, m);
    assert.ok(!/rtShadowWeight|rtShadowBegin/.test(translateProgram({ fs: plain.src, name: m, compute: { roots: plain.roots, wgsl: plain.wgsl, slots: plain.slots } }).code), `${m}: no budget, no weights pass`);
    const src = rtSource(look, new Set([0, 1, 2]), true, m, true);
    const t = translateProgram({ fs: src.src, name: m, compute: { roots: src.roots, wgsl: src.wgsl, slots: src.slots } });
    // hybrid: the sun from the shadow map (and so its texture); the rest: no shadow maps at all
    assert.equal(/_t_uShadowMap/.test(t.code), m === "hybrid", `${m}: the sun's shadow map`);
    assert.ok(!/_t_uLShadow|_t_uDynShadow/.test(t.code), `${m}: no lamp / dynamic shadow maps`);
    assert.equal(/var<private> gSun/.test(t.code), m === "contact", `${m}: the sun's term recorded`);
    assert.equal((t.code.match(/rtShadowL\(/g) || []).length >= (m === "hybrid" ? 2 : 3), true, `${m}: the lights call it`);
    // the budget: every shadowed light's weight first (the sun's only where it is traced)
    assert.match(t.code, /if \(rtShadowBegin\(\)\)/, m);
    assert.equal((t.code.match(/rtShadowWeight\(/g) || []).length - 1 >= (m === "hybrid" ? 2 : 3), true, `${m}: the weights`);
    assert.equal(/rtShadowWeight\(rtSunWeight/.test(t.code), m !== "hybrid", `${m}: the sun's weight`);
  }
});

test("the cone's debug view (r_pt_shadow_debug): its own pipeline records each branch, the entry tints by it", () => {
  const plain = rtWgsl("cone"), dbg = rtWgsl(CONE_DEBUG);
  assert.ok(!/coneDbg/.test(plain), "the plain cone records nothing");
  assert.equal((dbg.match(/fn rtShadowL\(/g) || []).length, 1, "one rtShadowL: the budget's");
  assert.equal((dbg.match(/fn rtShadowV\(/g) || []).length, 1, "one rtShadowV: the debug wrapper");
  assert.match(dbg, /fn coneShadowL\(/);
  assert.match(dbg, /rt\.dbgKinds & \(1u << u32\(kind\)\)/, "only the kinds asked for");
  for (const bit of Object.values(CONE_DBG)) assert.match(dbg, new RegExp(`coneDbg (\\|= |& )${bit}u|${bit}u`), `bit ${bit}`);
  assert.match(dbg, /fn rtPixelBegin\(p: vec2u\) \{ rtRot = .*coneDbg = 0u; \}/);
  assert.equal((dbg.match(/tint \+= vec3f/g) || []).length, CONE_DBG_TINT.length);
  assert.deepEqual(CONE_DBG_KINDS.map((m) => [LIGHT_SUN, LIGHT_LAMP, LIGHT_MUZZLE].filter((k) => m & (1 << k))), [[], [0, 1, 2], [1, 2], [0]]);
  // it compiles with the library as the variants do
  const src = rtSource({ palette: PALETTE, materials: MATERIALS, sky: SKY }, new Set([0, 1, 2]), true, CONE_DEBUG);
  const t = translateProgram({ fs: src.src, name: CONE_DEBUG, compute: { roots: src.roots, wgsl: src.wgsl, slots: src.slots } });
  assert.match(t.code, /var<private> coneDbg: u32/);
});

test("silhouette depth (a ray through a box): its distance to the box's outline seen along it; a solid's the same", () => {
  const b = { min: [0, 0, 0], max: [2, 1, 4] };
  // straight down through (0.5, ., 1): the outline is the rectangle, nearest side x = 0 at 0.5
  close(silhouetteDepth([0.5, 5, 1], [0, -1, 0], b), 0.5, 1e-12);
  close(silhouetteDepth([1, 5, 3.8], [0, -1, 0], b), 0.2, 1e-12);
  assert.ok(silhouetteDepth([3, 5, 1], [0, -1, 0], b) < 0, "outside: negative");
  // brute force: the smallest perpendicular shift of the line that misses the box
  const d = norm([0.3, -1, 0.2]), [u, v] = across(d);
  for (const o of [[0, 0, 0], [-0.6, 0, 0.4], [0.7, 0.1, 1.6]].map((q) => [1 + q[0] - d[0] * 4, 0.5 + q[1] - d[1] * 4, 2 + q[2] - d[2] * 4])) {
    assert.ok(rayBox(o, d, b.min, b.max), "the ray goes through it");
    let shift = Infinity;
    for (let a = 0; a < 360; a += 1) {
      const dir = [0, 1, 2].map((i) => Math.cos(a * Math.PI / 180) * u[i] + Math.sin(a * Math.PI / 180) * v[i]);
      let lo = 0, hi = 10;
      for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; const p = o.map((x, i) => x + dir[i] * m); if (rayBox(p.map((x, i) => x - d[i] * 50), d, b.min, b.max)) lo = m; else hi = m; }
      shift = Math.min(shift, hi);
    }
    close(silhouetteDepth(o, d, b), shift, 0.01, `${o}`);
  }
  // a solid: the same box as rows (world -> cube), then turned with the ray
  const rows = [[0.5, 0, 0, -0.5], [0, 1, 0, -0.5], [0, 0, 0.25, -0.5]];
  for (const o of [[1, 4, 2], [0.3, 3, 1.5]]) close(solidDepth(o, d, rows), silhouetteDepth(o, d, b), 1e-9);
  const c = Math.cos(0.7), s = Math.sin(0.7), rot = (p) => [c * p[0] + s * p[2], p[1], -s * p[0] + c * p[2]];
  // rows of the turned solid: cube = R0 (rot^-1 p); rot^-1 has rows (c,0,-s),(0,1,0),(s,0,c)
  const inv = [[c, 0, -s], [0, 1, 0], [s, 0, c]];
  const turned = rows.map((r) => [0, 1, 2].map((j) => r[0] * inv[0][j] + r[1] * inv[1][j] + r[2] * inv[2][j]).concat(r[3]));
  close(solidDepth(rot([1, 4, 2]), rot(d), turned), solidDepth([1, 4, 2], d, rows), 1e-9, "turned with its ray");
});

test("cone shadow of a wall built from adjacent boxes = of one box (no light through the seams)", () => {
  // one wall 0..0.2 x 0..2.4, and the same wall as two stacked boxes (seam at y 1.2) and as two
  // side by side (seam at z 0): the shadow on the floor behind it, across the seam's shadow line
  const one = [{ min: [0, 0, -5], max: [0.2, 2.4, 5] }];
  const stacked = [{ min: [0, 0, -5], max: [0.2, 1.2, 5] }, { min: [0, 1.2, -5], max: [0.2, 2.4, 5] }];
  const sideBySide = [{ min: [0, 0, -5], max: [0.2, 2.4, 0] }, { min: [0, 0, 0], max: [0.2, 2.4, 5] }];
  const d = norm([-0.8, 0.5, 0.33]), k = 3 * SUN_TAN;
  for (const t of [1.6, 2.0, 2.4, 2.8, 3.2]) for (const dz of [-0.05, -0.01, 0, 0.01, 0.05]) {
    // receivers on the floor whose ray to the light passes the wall at height ~t*0.5 and z ~ dz
    const o = [0.1 - d[0] * t, 0.003, dz - d[2] * t];
    o[1] = 0.003;
    const ref = coneShadow(o, d, 1e4, k, one);
    close(coneShadow(o, d, 1e4, k, stacked), ref, 1e-6, `stacked, t ${t} dz ${dz}`);
    close(coneShadow(o, d, 1e4, k, sideBySide), ref, 1e-6, `side by side, t ${t} dz ${dz}`);
  }
});

test("cone shadow vs the reference rays at a crease, a seam and a vertex", () => {
  const scene = [
    { min: [-6, -1, -6], max: [0, 0, 6] }, { min: [0, -1, -6], max: [6, 0, 6] }, // the floor: two tiles
    { min: [2, 0, -3], max: [2.3, 1.2, 3] }, { min: [2, 1.2, -3], max: [2.3, 2.5, 3] }, // a wall of two
    { min: [-2, 0, -0.5], max: [-1, 1, 0.5] }, // a crate
  ];
  const k = 3 * SUN_TAN;
  const cases = [
    // through the wall's seam (it was lit 0.2 where the rays see none)
    { o: [4.551, 0.003, -3.327], d: [-0.87, 0.43, 0.25] },
    { o: [4.588, 0.003, -2.115], d: [-0.87, 0.43, 0.25] },
    // the floor at the wall's foot (a crease), the sun grazing the wall
    { o: [2.303, 0.003, 1], d: [0.05, 0.6, 0.8] },
    // the floor at the crate's corner (a vertex)
    { o: [-0.997, 0.003, 0.503], d: [-0.3, 0.6, -0.7] },
    { o: [-2.003, 0.003, -0.503], d: [0.6, 0.5, 0.6] },
  ];
  for (const c of cases) {
    const d = norm(c.d);
    close(coneShadow(c.o, d, 1e4, k, scene), raysShadow(c.o, d, 1e4, k, 4096, scene), 0.06, JSON.stringify(c));
  }
});

test("cone shadow of an opening: a wall beside it and a lintel over it, across the corner of the light they let through", () => {
  // a door 0..1 wide (x), 0..2 high in a wall at z 0..0.2: the jamb (x < 0) and the lintel
  // (over the door, ending at the jamb: a seam) are separate boxes, as de_legacy's long doors
  const jamb = { min: [-3, 0, 0], max: [0, 3, 0.2] }, lintel = { min: [0, 2, 0], max: [3, 3, 0.2] };
  const scene = [jamb, lintel];
  const d = norm([0.35, 0.6, 0.72]), k = 3 * SUN_TAN;
  // the floor behind the door, where the jamb's and the lintel's shadow lines meet; a grid
  // across that corner, finer than the penumbra
  const corner = [0, 2, 0.1], t = 2 / d[1];
  const c0 = [corner[0] - d[0] * t, 0.003, corner[2] - d[2] * t];
  let worst = 0;
  for (let i = -6; i <= 6; i++) for (let j = -6; j <= 6; j++) {
    const o = [c0[0] + i * 0.012, 0.003, c0[2] + j * 0.012];
    const cone = coneShadow(o, d, 1e4, k, scene), ref = raysShadow(o, d, 1e4, k, 4096, scene);
    worst = Math.max(worst, Math.abs(cone - ref));
  }
  assert.ok(worst < 0.06, `worst ${worst}`);
});

test("the shadow budget (r_pt_shadow_lights): the N largest soft, the rest not, a cross-fade where they trade places", () => {
  assert.deepEqual(shadowBudget([0.5, 0.1, 0.9, 0.3, 1e-4], 0), [1, 1, 1, 1, 0]);
  assert.deepEqual(shadowBudget([0.3, 0.1, 0.9, 0.2], 1), [0, 0, 1, 0], "0.9 leads 0.3 by more than the band");
  assert.ok(shadowBudget([0.5, 0.1, 0.9, 0.3], 1)[2] > 0.9 && shadowBudget([0.5, 0.1, 0.9, 0.3], 1)[2] < 1, "0.9 over 0.5: inside the band, mostly soft");
  assert.deepEqual(shadowBudget([0.5, 0.1, 0.9, 0.3], 4), [1, 1, 1, 1]);
  assert.deepEqual(shadowBudget([0.5, 0.1], 3), [1, 1], "fewer lights than the budget: all");
  assert.deepEqual(shadowBudget([], 2), []);
  assert.deepEqual(shadowBudget([0.5, SHADOW_CULL / 2], 3), [1, 0], "too faint: the rest's, budget or not");
  assert.deepEqual(shadowBudget([0.2, 0.2, 0.2], 2), [0, 0, 0], "a tie at the cut: all the rest's");
  // N=1, the sun (1) against a lamp whose weight crosses it: both shares are continuous
  const n = 1, f = (w) => shadowBudget([1, w], n);
  let prev = f(0);
  for (let w = 0; w <= 3; w += 0.01) {
    const cur = f(w);
    assert.ok(Math.abs(cur[0] - prev[0]) < 0.06 && Math.abs(cur[1] - prev[1]) < 0.06, `no step at ${w}: ${prev} -> ${cur}`);
    assert.ok(cur[0] + cur[1] <= 1 + 1e-12, "never more than one light's worth soft at N=1");
    prev = cur;
  }
  assert.deepEqual(f(0.4), [1, 0]); assert.deepEqual(f(2.5), [0, 1]); assert.deepEqual(f(1), [0, 0]);
  const many = Array.from({ length: 20 }, (_, i) => 1 + ((i * 7) % 20));
  assert.equal(shadowBudget(many, 99).filter((x) => x > 0).length <= MAX_SHADOW_LIGHTS, true, "capped at MAX_SHADOW_LIGHTS");
});

test("the shadow budget's WGSL: the N largest kept in rtTop, the rest unshadowed or hard (r_pt_shadow_rest)", () => {
  const w = shadowWgsl("cone", true);
  assert.ok(!/rtTop/.test(shadowWgsl("cone")), "no budget: none of it");
  assert.match(shadowWgsl("cone"), /fn rtShadowL\(o: vec3f, d: vec3f, tmax: f32, kind: i32, w: f32\) -> f32 \{ return rtShadowV\(o, d, tmax, select\(kind, -1, w < 0\.0009765625\)\); \}/, "no budget: a faint light's hard ray");
  for (const m of PT_SHADOWS) assert.equal((shadowWgsl(m).match(/rtShadowV\(/g) || []).length, 2, `${m}: one call of the variant without a budget too`);
  assert.deepEqual(shadowDefines("contact", true), ["RT_CONTACT", "RT_BUDGET"]);
  assert.match(w, new RegExp(`var<private> rtTop: array<f32, ${MAX_SHADOW_LIGHTS + 1}>`));
  assert.match(w, new RegExp(`f = smoothstep\\(0\\.0, 1\\.0, \\(w - rtTop\\[n\\]\\) / max\\(${BUDGET_BAND} \\* rtTop\\[n - 1u\\]`));
  assert.match(w, /let j1 = select\(1, 2, f < 1\.0 && rt\.shadowRest != 0u\);/);
  assert.match(w, /return mix\(hard, soft, f\);/);
  assert.match(w, /return rt\.shadowLights > 0u;/);
  assert.match(rtWgsl("hard"), /shadowLights: u32, shadowRest: u32/);
  // the rest's hard ray: the variant's own path (kind -1), no traversal of the wrapper's own
  for (const m of PT_SHADOWS) assert.ok(!/fn rtShadowL[^]*rtShadow\(o/.test(shadowWgsl(m, true)), m);
  assert.match(shadowWgsl("rays", true), /let n = select\(clamp\(rt\.shadowRays, 1u, \d+u\), 1u, kind < 0\);/);
  assert.match(shadowWgsl("cone", true), /if \(hardOnly\) \{ return select\(1\.0, 0\.0, h0\.x >= 0\.0 \|\| coneHard\); \}/);
  assert.match(w, /return rt\.shadowLights > 0u;/);
  assert.match(rtWgsl("hard"), /shadowLights: u32, shadowRest: u32/);
});

test("cone's umbra: any box the ray goes through that alone covers the disc is umbra, not only the first listed; one walk and one depth test per call", () => {
  // the sun straight up through a thin slab (its outline barely wider than the ray: not umbra
  // alone) and then a wide roof (umbra alone): the probe finds the roof, in either list order
  const d = [0, 1, 0], o = [0, 0, 0], k = Math.tan(Math.PI / 180);
  const slab = { min: [-0.01, 1, -0.01], max: [0.01, 1.1, 0.01] }, roof = { min: [-5, 10, -5], max: [5, 11, 5] };
  assert.ok(silhouetteDepth(o, d, slab) / 1.1 < k, "the slab alone isn't umbra");
  assert.equal(coneShadow(o, d, 1e4, k, [slab, roof]), 0);
  assert.equal(coneShadow(o, d, 1e4, k, [roof, slab]), 0);
  // the slab alone: a blocked centre's penumbra, not 0 and not 1
  const v = coneShadow(o, d, 1e4, k, [slab]);
  assert.ok(v > 0 && v < 1, `${v}`);
  const w = shadowWgsl("cone");
  assert.equal((w.match(/coneCollectStat\(o/g) || []).length, 2, "its definition and one walk call site");
  assert.equal((w.match(/[^n] coneDepth\(q, o, d\)/g) || []).length, 1, "one depth test (coneUmbra's)");
  assert.match(w, /if \(blocked\) \{\n[^]*?if \(coneUmbra\(o, d, tmax, k\)\)/);
});

// ---- denoise ----
import {
  DENOISE, DENOISE_RAYS_MIN, DENOISE_RAYS_MAX, DN_MAX_PX, DN_MIN_PX, DN_PASSES, DN_NEAR, denoiseJitter, jitteredDiscSample,
  denoiseRays, dnStep, dnRadius, denoiseFilter, denoiseFilterWgsl, DENOISE_OUT,
} from "./rtshadow.js";

test("denoise: the pixel's samples are fixed (seeded, no clock), spread, and stratified within their rings", () => {
  const seen = new Set();
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const [rot, jit] = denoiseJitter(x, y);
    assert.ok(rot >= 0 && rot < 2 * Math.PI && jit >= 0 && jit < 1);
    assert.deepEqual(denoiseJitter(x, y), [rot, jit], "deterministic");
    seen.add(Math.floor(rot / (Math.PI / 4)) * 8 + Math.floor(jit * 8));
  }
  assert.ok(seen.size >= 32, `64 pixels cover the (rotation, shift) cells: ${seen.size}`);
  for (const n of [2, 4, 8]) for (const jit of [0, 0.37, 0.999]) for (let i = 0; i < n; i++) {
    const [x, y] = jitteredDiscSample(i, n, 1.1, jit), r2 = x * x + y * y;
    assert.ok(r2 >= i / n - 1e-12 && r2 <= (i + 1) / n + 1e-12, "sample i in ring i (equal area)");
  }
  assert.equal(denoiseRays(0), 4); assert.equal(denoiseRays(1), DENOISE_RAYS_MIN); assert.equal(denoiseRays(99), DENOISE_RAYS_MAX);
});

test("denoise: the a-trous steps span the kernel's radius; small radii leave passes out; a blocked pixel's radius has a floor", () => {
  assert.deepEqual([0, 1, 2].map((p) => dnStep(0, p)), [0, 0, 0]);
  assert.deepEqual([0, 1, 2].map((p) => dnStep(DN_MIN_PX, p)), [0, 0, 1], "the floor: one 5x5 pass at 1 px");
  for (const rr of [4, 8, 16, DN_MAX_PX]) {
    const ext = 2 * [0, 1, 2].reduce((a, p) => a + dnStep(rr, p), 0);
    assert.ok(Math.abs(ext - rr) <= 3, `radius ${rr}: extent ${ext}`);
  }
  assert.equal(dnRadius(0), 0); assert.equal(dnRadius(0.5), DN_MIN_PX); assert.ok(dnRadius(40) > DN_MIN_PX);
});

// A plane facing the camera (normal +z) at distance dist, W x H pixels, one group: visibility per pixel.
function plane(W, H, vis, px, { dist = () => 10, n = () => [0, 0, 1], u = () => 1 } = {}) {
  const N = W * H, img = { W, H, dist: new Float32Array(N), n: new Float32Array(3 * N), groups: [{ vis: new Float32Array(N), px: new Float32Array(N), u: new Float32Array(N) }] };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    img.dist[i] = dist(x, y); img.n.set(n(x, y), 3 * i);
    img.groups[0].vis[i] = vis(x, y); img.groups[0].px[i] = px(x, y); img.groups[0].u[i] = u(x, y);
  }
  return img;
}

test("denoise filter (the WGSL's twin): no penumbra, no change; a noisy penumbra comes out near the exact one", () => {
  const W = 64, H = 24;
  const flat = plane(W, H, (x) => (x < 32 ? 0 : 1), () => 0);
  assert.deepEqual(Array.from(denoiseFilter(flat)[0].vis), Array.from(flat.groups[0].vis), "a hard edge with no ray blocked near: kept");
  // a straight edge at x = 32 whose penumbra is 16 px wide: the exact share (the disc past the
  // edge) vs 4 jittered rays per pixel (the trace's samples); the filter cuts the error
  const pw = 16, exact = (x) => coneVisibility((x + 0.5 - 32) / (pw / 2));
  const rays = (x, y) => {
    const [rot, jit] = denoiseJitter(x, y);
    let lit = 0;
    for (let i = 0; i < 4; i++) { const [sx] = jitteredDiscSample(i, 4, rot, jit); if (x + 0.5 - 32 + sx * (pw / 2) > 0) lit++; }
    return lit / 4;
  };
  const img = plane(W, H, rays, (x, y) => (rays(x, y) < 1 ? pw : 0));
  const out = denoiseFilter(img)[0].vis;
  let raw = 0, filt = 0, bias = 0, n = 0;
  for (let y = 4; y < H - 4; y++) for (let x = 16; x < 48; x++) {
    const i = y * W + x, e = exact(x);
    raw += (img.groups[0].vis[i] - e) ** 2; filt += (out[i] - e) ** 2; bias += out[i] - e; n++;
  }
  raw = Math.sqrt(raw / n); filt = Math.sqrt(filt / n);
  assert.ok(filt < raw * 0.4, `rms ${raw.toFixed(3)} -> ${filt.toFixed(3)}`);
  assert.ok(filt < 0.06, `rms vs the exact penumbra ${filt.toFixed(3)}`);
  assert.ok(Math.abs(bias / n) < 0.02, `no bias ${bias / n}`);
});

test("denoise filter: never across a depth step or a crease; a group that doesn't light a pixel isn't filtered there", () => {
  const W = 48, H = 16;
  // left: near and lit, right: far and blocked, both in a wide penumbra record
  const depth = plane(W, H, (x) => (x < 24 ? 1 : 0), () => 40, { dist: (x) => (x < 24 ? 5 : 15) });
  const d = denoiseFilter(depth)[0].vis;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) assert.ok(Math.abs(d[y * W + x] - (x < 24 ? 1 : 0)) < 0.01, `depth step bled at ${x},${y}: ${d[y * W + x]}`);
  // a floor at a grazing angle (depth growing 0.5 per row) still blurs along itself
  const graze = plane(W, H, (x, y) => ((x + y) % 2 ? 1 : 0), () => 20, { dist: (x, y) => 5 + 0.5 * y });
  const g = denoiseFilter(graze)[0].vis;
  assert.ok(Math.abs(g[8 * W + 20] - 0.5) < 0.15, `a sloped plane's checkerboard averages: ${g[8 * W + 20]}`);
  // a crease: the normal turns at x = 24
  const crease = plane(W, H, (x) => (x < 24 ? 1 : 0), () => 40, { n: (x) => (x < 24 ? [0, 0, 1] : [1, 0, 0]) });
  const c = denoiseFilter(crease)[0].vis;
  assert.ok(c.every((v, i) => Math.abs(v - ((i % W) < 24 ? 1 : 0)) < 0.01), "no bleed over the crease");
  // the group doesn't light the right half: its pixels there keep their value, radius 0
  const unlit = plane(W, H, (x, y) => (x + y) % 2, () => 20, { u: (x) => (x < 24 ? 1 : 0) });
  const [r] = denoiseFilter(unlit);
  for (let y = 0; y < H; y++) for (let x = 24; x < W; x++) { assert.equal(r.vis[y * W + x], (x + y) % 2); assert.equal(r.rr[y * W + x], 0); }
  // a pixel all of whose rays passed beside a thin (sub-pixel) penumbra: the near ring finds it
  const thin = plane(W, H, (x) => (x === 24 ? 0.5 : 1), (x) => (x === 24 ? 0.5 : 0));
  assert.equal(denoiseFilter(thin)[0].rr[8 * W + 25], DN_MIN_PX);
  assert.ok(DN_NEAR.every(([x, y]) => Math.hypot(x, y) <= DN_MIN_PX));
});

test("denoise's WGSL: its own pipeline (RT_DENOISE, packed aux targets), one call site of each traversal, the filter's passes", () => {
  assert.deepEqual(shadowDefines(DENOISE), ["RT_DENOISE"]);
  assert.deepEqual(shadowDefines(DENOISE, true), ["RT_DENOISE", "RT_BUDGET"]);
  const w = shadowWgsl(DENOISE);
  assert.match(w, /fn rtShadowL\([^{]*\{ dnW = w;/, "the light's weight for the local group's width");
  assert.equal((w.match(/traceStat\(/g) || []).length, 1); assert.equal((w.match(/traceDyn\(/g) || []).length, 1);
  assert.match(w, /rt\.shadowRays, 2u, 8u/);
  for (const m of PT_SHADOWS.filter((m) => m !== DENOISE)) assert.ok(!/dnW|RT_DENOISE|gDn/.test(rtWgsl(m)), `${m} unchanged`);
  const t = rtWgsl(DENOISE);
  assert.match(t, /outAux0: texture_storage_2d<rgba32uint, write>/); assert.match(t, /outAux1: texture_storage_2d<rgba32uint, write>/);
  assert.ok(t.includes(DENOISE_OUT));
  const src = rtSource({ palette: PALETTE, materials: MATERIALS, sky: SKY }, new Set([0, 1, 2]), true, DENOISE);
  const code = translateProgram({ fs: src.src, name: DENOISE, compute: { roots: src.roots, wgsl: src.wgsl, slots: src.slots } }).code;
  for (const v of ["gDnSun", "gDnSunV", "gDnLocU", "gDnLocV", "gDnLoc", "gDnLocS"]) assert.match(code, new RegExp(`var<private> ${v}:`), v);
  assert.match(code, /rtDnBegin\(/);
  for (let p = 0; p < DN_PASSES; p++) {
    const f = denoiseFilterWgsl(p);
    assert.match(f, /fn main\(/);
    assert.equal(/workIn/.test(f), p > 0, `pass ${p} reads the work target`);
    assert.equal(/outCol/.test(f), p === DN_PASSES - 1, `pass ${p}: the last writes the colour`);
    assert.equal(/workOut/.test(f), p < DN_PASSES - 1);
  }
});
