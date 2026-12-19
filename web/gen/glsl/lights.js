// Local lights and sky visibility from the per-map light grid (web/engine/lights.js
// builds it, the renderer uploads it). One grid cell per world cell:
//   uLightCells  (x, z, layer y) -> offset << 8 | count into uLightList (a sub-box of the grid)
//   uLightList   light indices, LIST_W per row
//   uLightData   4 texels per light (row = light): see packLights
//   uSkyVis      sky visibility 0..1 over the whole grid, filtered
// A shaded point looks up the cell half a cell out along its normal, so a wall's
// face reads the cell in front of it, not the wall's own.
export const LIST_W = 4096;
// The most lights a cell's list holds (engine/lights.js keeps the strongest): the shader's loop bound.
export const MAX_PER_CELL = 16;
// Dynamic lights (muzzle flashes, ...): slots in the uniform arrays, and the side (grid
// cells) of each one's cell mask (engine/dynlights.js): a range must stay under MASK/2 cells (10 m).
export const MAX_DYN_LIGHTS = 8;
export const MASK = 40;
// Lamp shadows: every Shadow light has static tiles (the map, baked after load) in one
// atlas; up to MAX_SHADOW_SLOTS lights at a time also have live tiles (players drawn
// in). A spot uses one tile, a point light six (cube faces), a spot too wide for one
// tile the cube faces its cone reaches (engine/lights.js faceMask): the light's static
// base tile carries them as base + mask/64 (mask 0: one tile; bit f: face f has a tile,
// in face order).
export const MAX_SHADOW_SLOTS = 8;

// The local lights' sum as a GLSL function, name, with the lamps' shadows or without;
// weights: instead each traced lamp's weight (rtShadowWeight: the tracer's shadow budget,
// r_pt_shadow_lights: its unshadowed contribution, the flicker aside) and no sum.
// One lamp per call of <name>One (early returns, no continue; a constant loop bound with a break
// at the cell's count): as dynLight, a variable-bound loop with the body inline cost every lit
// pixel on ANGLE's Metal translation (tk_8293f5b9: ~0.5 ms of de_legacy's WebGL frame on an M4).
const localLightFn = (name, shadowed, weights = false) => {
  const one = `${name}One`, none = weights ? "" : " vec3(0.0)";
  return `${weights ? "void" : "vec3"} ${one}(int k, vec3 world, vec3 n){
  int li = int(texelFetch(uLightList, ivec2(k % ${LIST_W}, k / ${LIST_W}), 0).r);
  vec4 a = texelFetch(uLightData, ivec2(0, li), 0);
  vec3 L = a.xyz - world;
  float d2 = dot(L, L), r2 = a.w*a.w;
  if (d2 >= r2) return${none};
  float d = sqrt(d2);
  L /= max(d, 1e-4);
  float ndl = dot(n, L);
  if (ndl <= 0.0) return${none};
  vec4 b = texelFetch(uLightData, ivec2(1, li), 0);
  vec4 s = texelFetch(uLightData, ivec2(2, li), 0);
  vec4 x = texelFetch(uLightData, ivec2(3, li), 0);
  float w = 1.0 - d2/r2;
  float att = w*w / (1.0 + d2);
  if (s.w > -1.5) att *= smoothstep(s.w, x.x, dot(-L, s.xyz));
${weights ? `  if (x.y >= 0.0 && att > 0.0) rtShadowWeight(rtWeight(b.rgb, ndl * att));
}
` : `${shadowed ? "#ifdef RT_SHADOWS\n  float shw = rtWeight(b.rgb, ndl * att);\n#endif\n" : ""}  if (b.w > 0.0) att *= flicker(b.w);
  if (att <= 0.0) return${none};
${shadowed ? `#ifdef RT_SHADOWS
  gRtLocU += b.rgb * (ndl * att); // the overlays' visibility (shadow.js RT_OVERLAY): the unshadowed sum
#ifdef RT_DENOISE
  if (x.y >= 0.0) { float v = rtShadowL(world + n*RT_EPS, L, d - 0.05, 1, shw); gDnLoc += b.rgb * (ndl * att); att *= v; gDnLocS += b.rgb * (ndl * att); } // denoise: the traced lamps' sums
#else
  if (x.y >= 0.0) att *= rtShadowL(world + n*RT_EPS, L, d - 0.05, 1, shw); // a shadow ray to the lamp (the tracer marks the lamps it traces: x.y >= 0)
#endif
#else
  if (x.y >= 0.0) att *= lightShadow(x, world, n, L, d);
#endif
` : ""}  return b.rgb * (ndl * att);
}
`}${weights ? "void" : "vec3"} ${name}(vec3 world, vec3 n){
  if (uLightsOn == 0) return${none};
  ivec3 c = ivec3(floor((world + n*uLGCell*0.5 - uLGOrigin)/uLGCell)) - uLCOff;
  if (any(lessThan(c, ivec3(0))) || any(greaterThanEqual(c, uLCDims))) return${none};
  uint e = texelFetch(uLightCells, ivec3(c.x, c.z, c.y), 0).r;
  int cnt = int(e & 255u), off = int(e >> 8u);
  vec3 sum = vec3(0.0);
  for (int i = 0; i < ${MAX_PER_CELL}; i++) {
    if (i >= cnt) break;
    ${weights ? `${one}(off + i, world, n);` : `sum += ${one}(off + i, world, n);`}
  }${weights ? "" : `
  return sum;`}
}
`;
};

// The dynamic lights' sum; weights: each one's shadow weight instead (rtShadowWeight).
// One light per call of dynOne (early returns, no continue in the loop): with the body inline
// in the loop, ANGLE's Metal translation of the lit shaders ran every pixel of a heavy material
// at about half speed on Apple GPUs, lights on or not, even with uDynN == 0 (the code's mere
// presence: register allocation; tk_8293f5b9, de_legacy's GPU frame 15 -> 9.6 ms with the
// shGrid fix). Dawn's translation was unaffected either way.
const dynLightFn = (weights) => {
  const one = weights ? "dynOneW" : "dynOne", none = weights ? "" : " vec3(0.0)";
  return `${weights ? "void" : "vec3"} ${one}(int i, vec3 world, vec3 n, ivec3 c){
  vec4 a = uDynPos[i];
  vec3 fdir = uDynSh[i].yzw, lp = a.xyz;
  if (a.w < 0.0) { // a line light (a beam): lit from the segment's closest point; no spread
    lp += fdir * clamp(dot(world - lp, fdir) / max(dot(fdir, fdir), 1e-6), 0.0, 1.0);
    fdir = vec3(0.0);
  }
  vec3 L = lp - world;
  float d2 = dot(L, L), r2 = a.w*a.w;
  if (d2 >= r2) return${none};
  float d = sqrt(d2);
  float ndl = dot(n, L / max(d, 1e-4));
  if (ndl <= 0.0) return${none};
  vec4 col = uDynCol[i];
  if (col.w >= 0.0) { // a flood mask (r_dynflood): only the cells it reached
    ivec3 m = c - uDynOff[i];
    if (any(lessThan(m, ivec3(0))) || any(greaterThanEqual(m, ivec3(${MASK})))) return${none};
    if (texelFetch(uDynMask, ivec3(int(col.w)*${MASK} + m.x, m.z, m.y), 0).r < 0.5) return${none};
  }
  float w = 1.0 - d2/r2, att = w*w / (1.0 + d2);
  // Forward spread (game/muzzle.js flashSpread): full ahead of dir, a quarter behind.
  if (dot(fdir, fdir) > 0.0) att *= mix(0.25, 1.0, smoothstep(-0.2, 0.8, dot(-L / max(d, 1e-4), fdir)));
${weights ? `  rtShadowWeight(rtWeight(col.rgb, ndl * att));
}
` : `#ifdef RT_SHADOWS
  gRtLocU += col.rgb * (ndl * att);
#ifdef RT_DENOISE
  { float v = rtShadowL(world + n*RT_EPS, L / max(d, 1e-4), d - 0.1, 2, rtWeight(col.rgb, ndl * att)); gDnLoc += col.rgb * (ndl * att); att *= v; gDnLocS += col.rgb * (ndl * att); }
#else
  att *= rtShadowL(world + n*RT_EPS, L / max(d, 1e-4), d - 0.1, 2, rtWeight(col.rgb, ndl * att)); // every one: a shadow ray (the shooter's own body aside)
#endif
#else
#ifndef RT_OVERLAY
  int sh = int(uDynSh[i].x);
  if (sh >= 0) att *= dynShadow(sh, world, n, L / max(d, 1e-4), d); // (the tracer renders no cube shadows: its overlays' come from rtOvBegin)
#endif
#endif
  return col.rgb * (ndl * att);
}
`}${weights ? "void dynLightW" : "vec3 dynLight"}(vec3 world, vec3 n){
  vec3 sum = vec3(0.0);
  if (uDynN == 0) return${weights ? "" : " sum"};
  ivec3 c = ivec3(floor((world + n*uLGCell*0.5 - uLGOrigin)/uLGCell));
  for (int i = 0; i < ${MAX_DYN_LIGHTS}; i++) {
    if (i >= uDynN) break;
    ${weights ? `${one}(i, world, n, c);` : `sum += ${one}(i, world, n, c);`}
  }${weights ? "" : `
  return sum;`}
}
`;
};
// The ray tracer's shadow budget (r_pt_shadow_lights, engine/gpu/rtshadow.js shadowBudget):
// a light's weight is its unshadowed contribution's luminance; rtShadowBudget hands every
// shadowed light's to the tracer before the lighting runs, which then traces the N largest.
const RT_WEIGHTS = `#ifdef RT_SHADOWS
float rtWeight(vec3 c, float k){ return dot(c, vec3(0.2126, 0.7152, 0.0722)) * k; }
#endif
#ifdef RT_BUDGET
${dynLightFn(true)}#endif
`;

export const LIGHTS = `
uniform highp usampler2DArray uLightCells; uniform highp usampler2D uLightList;
uniform highp sampler2D uLightData; uniform highp sampler2DArray uSkyVis;
uniform vec3 uLGOrigin; uniform float uLGCell; uniform ivec3 uLGDims;
uniform ivec3 uLCOff; uniform ivec3 uLCDims; uniform int uLightsOn; uniform int uSkyOn;
uniform float uIndoor; // ambient kept where no sky is visible

float skyVis(vec3 world, vec3 n){
  if (uSkyOn == 0) return 1.0;
  vec3 p = (world + n*uLGCell*0.5 - uLGOrigin)/uLGCell - 0.5;
  if (any(lessThan(p, vec3(-0.5))) || any(greaterThan(p, vec3(uLGDims) - 0.5))) return 1.0;
  float y0 = floor(p.y), t = p.y - y0, top = float(uLGDims.y - 1);
  vec2 uv = (p.xz + 0.5) / vec2(uLGDims.xz);
  float a = texture(uSkyVis, vec3(uv, clamp(y0, 0.0, top))).r;
  float b = texture(uSkyVis, vec3(uv, clamp(y0 + 1.0, 0.0, top))).r;
  return mix(a, b, t);
}

// A dying tube: a steady hum with now and then a drop-out, seeded per light.
float flicker(float seed){
  float h = hash(vec2(seed, floor(uTime*7.0)));
  float hum = 0.93 + 0.07*noise(vec2(seed*1.7, uTime*23.0));
  return h > 0.88 ? 0.15 + 0.5*hash(vec2(seed, floor(uTime*31.0))) : hum;
}

float lightShadow(vec4 sh, vec3 world, vec3 n, vec3 toLight, float dist);

// Dynamic lights (engine/dynlights.js): up to MAX_DYN_LIGHTS point lights (flashes, and
// moving ones: rockets, orbs), or line lights (beams: uDynPos.w < 0, -range; the segment
// from xyz along uDynSh.yzw, which is otherwise a forward direction). With the
// flood (r_dynflood) each may have a MASK^3 cell mask around it (uDynCol.w = its slot:
// x slot*MASK + x, layer y of uDynMask) of the cells its flood reached, so a muzzle flash
// doesn't light the room behind a wall; uDynCol.w -1: no mask (never read), the light's
// cube shadow is its only occlusion (the renderer draws no light that has neither). In
// every variant: maps without lamps get them too, and uDynN 0 skips the loop.
uniform vec4 uDynPos[${MAX_DYN_LIGHTS}]; // xyz, range
uniform vec4 uDynCol[${MAX_DYN_LIGHTS}]; // colour x strength, slot
uniform ivec3 uDynOff[${MAX_DYN_LIGHTS}]; // the mask's corner cell
uniform int uDynN; uniform highp sampler2DArray uDynMask;
// Cube shadows for the most important ones (engine/dynlights.js planShadows): uDynSh[i].x
// is the light's shadow slot (-1 none); slot s has 6 tiles (faces) in row s of the
// uDynShadow atlas, their matrices in rows s*6 + face of uDynSMat (as uLSMat).
uniform vec4 uDynSh[${MAX_DYN_LIGHTS}];
uniform highp sampler2DShadow uDynShadow; uniform highp sampler2D uDynSMat; uniform float uDSTile; uniform vec2 uDSAtlas;
float dynShadow(int slot, vec3 world, vec3 n, vec3 toLight, float dist){
  vec3 v = -toLight, a = abs(v);
  int face = a.x >= a.y && a.x >= a.z ? (v.x > 0.0 ? 0 : 1) : a.y >= a.z ? (v.y > 0.0 ? 2 : 3) : (v.z > 0.0 ? 4 : 5);
  int row = slot*6 + face;
  mat4 m = mat4(texelFetch(uDynSMat, ivec2(0, row), 0), texelFetch(uDynSMat, ivec2(1, row), 0),
                texelFetch(uDynSMat, ivec2(2, row), 0), texelFetch(uDynSMat, ivec2(3, row), 0));
  float ndl = clamp(dot(n, toLight), 0.0, 1.0);
  vec3 p = world + n * texelFetch(uDynSMat, ivec2(4, row), 0).x * dist * (2.0 + 2.0*(1.0 - ndl));
  vec4 c = m * vec4(p, 1.0);
  vec3 s = c.xyz / c.w * 0.5 + 0.5;
  if (c.w <= 0.0 || s.z >= 1.0) return 1.0;
  vec2 tile = vec2(face, slot), tx = 1.0 / uDSAtlas, size = uDSTile / uDSAtlas;
  vec2 lo = tile*size + tx*1.5, hi = (tile + 1.0)*size - tx*1.5, uv = (tile + s.xy)*size;
  float sum = 0.0;
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++)
    sum += texture(uDynShadow, vec3(clamp(uv + (vec2(x, y) - 0.5)*tx, lo, hi), s.z - 0.0001));
  return sum * 0.25;
}
${RT_WEIGHTS}${dynLightFn(false)}
// Sum of the local lights reaching this point (colour x intensity x N.L x falloff x cone).
// localLightLit: the same without the lamps' shadows (a lamp's glow takes its light's hue:
// in the ray tracer each call of a shadow is a copy of all its code, materials/lamp.js).
// Compiled in only with HAS_LIGHTS (the renderer picks the variant per map): a map
// without lights runs none of this, which matters on CPU rasterisers (SwiftShader).
// localLightW (the tracer): the lamps' weights for its shadow budget (rtShadowBudget).
#ifndef HAS_LIGHTS
vec3 localLight(vec3 world, vec3 n){ return vec3(0.0); }
vec3 localLightLit(vec3 world, vec3 n){ return vec3(0.0); }
#ifdef RT_BUDGET
void localLightW(vec3 world, vec3 n){}
#endif
#else
${localLightFn("localLight", true)}${localLightFn("localLightLit", false)}#ifdef RT_BUDGET
${localLightFn("localLightW", false, true)}#endif
#endif
// the tracer's localLight casts its own shadow rays (rtShadowL): no lightShadow
#ifndef RT_SHADOWS
#ifndef HAS_LIGHT_SHADOWS
float lightShadow(vec4 sh, vec3 world, vec3 n, vec3 toLight, float dist){ return 1.0; }
#else
// sh = the light's texel 3: (cos inner, static base tile + face mask/64, live base tile, live weight).
// The tile is the spot's one view (mask 0), or the cube face looking towards the point
// (engine/lights.js cubeFace), the k-th of the faces in the mask; its matrix is row
// base + k of uLSMat (texels 0-3 the world -> clip matrix, texel 4 .x the texel size in
// metres per metre).
uniform highp sampler2DShadow uLShadow; uniform highp sampler2DShadow uLShadowDyn; uniform highp sampler2D uLSMat;
uniform int uLSOn; uniform float uLSTile; uniform vec2 uLSAtlas; uniform int uLSCols; uniform vec2 uLDAtlas; uniform int uLDCols; uniform int uLSFilter;
mat4 lsMat(int r){
  return mat4(texelFetch(uLSMat, ivec2(0, r), 0), texelFetch(uLSMat, ivec2(1, r), 0),
              texelFetch(uLSMat, ivec2(2, r), 0), texelFetch(uLSMat, ivec2(3, r), 0));
}
// PCF in tile t of an atlas, clamped inside the tile. uLSFilter (r_lamp_shadow_filter) 0,
// fast (phones): 4 hardware-filtered taps 1.5 texels apart (an edge about 3 texels wide,
// in bilinear steps); 1, tent: a 5x5 tent from 9 bilinear taps (Castaño, as the sun's soft
// tent, gen/glsl/shadow.js shTent): smooth, no stepped copies.
float lsAt(highp sampler2DShadow tex, vec2 uv, vec2 lo, vec2 hi, float z){ return texture(tex, vec3(clamp(uv, lo, hi), z)); }
float lsRow(highp sampler2DShadow tex, vec2 b, vec3 uw, vec3 u, float v, vec2 inv, vec2 lo, vec2 hi, float z){
  return uw.x*lsAt(tex, b + vec2(u.x, v)*inv, lo, hi, z) + uw.y*lsAt(tex, b + vec2(u.y, v)*inv, lo, hi, z) + uw.z*lsAt(tex, b + vec2(u.z, v)*inv, lo, hi, z);
}
float lsTap(highp sampler2DShadow tex, vec2 atlas, int cols, int t, vec3 s){
  vec2 tile = vec2(t % cols, t / cols), tx = 1.0 / atlas, size = uLSTile / atlas;
  vec2 lo = tile*size + tx*2.5, hi = (tile + 1.0)*size - tx*2.5, uv = (tile + s.xy)*size;
  if (uLSFilter == 1) {
    vec2 st = uv * atlas, bi = floor(st + 0.5), f = st + 0.5 - bi, b = (bi - 0.5) * tx;
    vec3 uw = vec3(4.0 - 3.0*f.x, 7.0, 1.0 + 3.0*f.x), vw = vec3(4.0 - 3.0*f.y, 7.0, 1.0 + 3.0*f.y);
    vec3 u = vec3((3.0 - 2.0*f.x)/uw.x - 2.0, (3.0 + f.x)/7.0, f.x/uw.z + 2.0);
    vec3 v = vec3((3.0 - 2.0*f.y)/vw.x - 2.0, (3.0 + f.y)/7.0, f.y/vw.z + 2.0);
    return (vw.x*lsRow(tex, b, uw, u, v.x, tx, lo, hi, s.z) + vw.y*lsRow(tex, b, uw, u, v.y, tx, lo, hi, s.z) + vw.z*lsRow(tex, b, uw, u, v.z, tx, lo, hi, s.z)) / 144.0;
  }
  float sum = 0.0;
  for (int y = 0; y < 2; y++) for (int x = 0; x < 2; x++)
    sum += texture(tex, vec3(clamp(uv + (vec2(x, y) - 0.5)*tx*1.5, lo, hi), s.z));
  return sum * 0.25;
}
float lightShadow(vec4 sh, vec3 world, vec3 n, vec3 toLight, float dist){
  if (uLSOn == 0) return 1.0;
  float base = floor(sh.y);
  int mask = int(fract(sh.y)*64.0 + 0.5), face = 0;
  if (mask != 0) {
    vec3 v = -toLight, a = abs(v);
    int f = a.x >= a.y && a.x >= a.z ? (v.x > 0.0 ? 0 : 1) : a.y >= a.z ? (v.y > 0.0 ? 2 : 3) : (v.z > 0.0 ? 4 : 5);
    if (((mask >> f) & 1) == 0) return 1.0; // a face out of the cone: no tile (and no light there)
    for (int k = 0; k < 6; k++) if (k < f && ((mask >> k) & 1) != 0) face++;
  }
  int row = int(base) + face;
  // The bias, in metres of this tile's texel at this distance (te): a normal offset of one
  // texel (two at grazing angles) and half a texel towards the light, besides the tiles'
  // own slope-scaled one; no constant depth bias (0.00005 of depth was 14 cm at 17 m). Half
  // a texel is above a 16-bit depth step (1.5e-4 d² m: 4.4 cm at 17 m, where a 256² face's
  // texel is 14 cm), and the lookup stays inside any caster thicker than a texel or two, so
  // a shadow stays dark up to the contact (lamp-shadows-contact: 2-4 texels of a wide
  // spot's one tile, up to 1.5 m, put it in front of a sled 0.25 m off a wall: lit).
  float ndl = clamp(dot(n, toLight), 0.0, 1.0);
  float te = texelFetch(uLSMat, ivec2(4, row), 0).x * dist;
  vec3 p = world + n * te * (2.0 - ndl) + toLight * te * 0.5;
  vec4 c = lsMat(row) * vec4(p, 1.0);
  vec3 s = c.xyz / c.w * 0.5 + 0.5;
  if (c.w <= 0.0 || s.z >= 1.0) return 1.0;
  float vis = lsTap(uLShadow, uLSAtlas, uLSCols, row, s);
  if (sh.z >= 0.0 && sh.w > 0.0) vis = mix(vis, lsTap(uLShadowDyn, uLDAtlas, uLDCols, int(sh.z) + face, s), sh.w);
  return vis;
}
#endif
#endif
`;
