// Directional (sun) shadow-map lookup over hardware-compared taps (each tap a bilinear 2x2 PCF).
// The engine renders the depth maps from the light (engine/shadowfit.js fits them) and sets:
//   uShadowMap    depth array texture with compare mode: a layer per cascade
//   uShadowVP     world -> the base's light clip space (the whole map's frustum)
//   uShadowN      cascades 1..4; cascade i's clip xy = base xy * uShadowXf[i].xy + uShadowXf[i].zw,
//                 its depth the base's; the last is the base itself
//   uShadowTexel  world metres per texel of each cascade (x, y, z, w = cascades 0..3)
//   uShadowQ      0 off, 1 one tap (hard), 2 soft, 3 softest
//   uShadowFilter how 2 and 3 filter (r_shadow_filter): 0 grid (3x3 / 5x5 taps on a 1.25-texel
//                 grid), 1 tent (Castaño's optimized PCF: a 5x5 / 7x7 tent from 9 / 16 bilinear
//                 taps, smooth, no copies of a stepped edge), 2 disc (8 / 16 taps on a Vogel disc
//                 turned per pixel: steps become fine noise)
//   uShadowAA     r_shadow_aa: 0 off (the filter above), 1 moments: EVSM (uShadowMom: each cascade's
//                 exponential moments, blurred: engine/shadowmoments.js), sampled filtered, one tap;
//                 2 pcss: a blocker search in uShadowDepth (each cascade's depth at half size, the
//                 nearest of 2x2: engine/shadowpcss.js) sizes a tent per pixel from the blockers'
//                 distance (uShadowRange: metres of the depth range), on a coarser cascade when
//                 the fine one would need more than PCSS_MAX_R texels
// Near cascades widen the tent and the disc to the whole map's penumbra in metres, as far as
// their taps allow (shadowIn).
// A point takes the first cascade whose square holds it, and fades into the next one over the
// square's outer band (no seam where the resolution changes).
// RT_SHADOWS (the ray tracer, r_renderer pathtrace: engine/gpu/raytrace.js): the lights'
// shadows are its rtShadowL(origin, direction, max distance, light kind: 0 sun, 1 lamp,
// 2 muzzle, weight) 1 lit .. 0 blocked, per variant (r_pt_shadows: engine/gpu/rtshadow.js); RT_EPS
// lifts the origin off the surface along its normal. The sun's too, but with RT_SUN_MAP
// (the hybrid variant), which keeps this shadow map (its cascades too) for the sun.
export const SHADOW = `
#ifdef RT_SHADOWS
#define RT_EPS 0.003
// w: the light's weight (its unshadowed contribution) for the tracer's budget, r_pt_shadow_lights
// (RT_BUDGET, its own pipelines):
// rtShadowBegin, then rtShadowWeight(w) per shadowed light (gen/glsl lights.js), lets the
// tracer pick the N largest at this point; the rest are unshadowed or hard
float rtShadowL(vec3 o, vec3 d, float tmax, int kind, float w);
#ifdef RT_BUDGET
bool rtShadowBegin();
void rtShadowWeight(float w);
#endif
#ifdef RT_DENOISE
// the tracer's denoise variant (engine/gpu/rtshadow.js): per light group its unshadowed term
// as it reaches the pixel (light() sets them, the emissive mix and fog scale them) and its
// visibility, for the filter that denoises only the shadows: the sun's (gDnSun, gDnSunV), the
// traced local lights' (gDnLoc, gDnLocS: their unshadowed and shadowed sums, lights.js; gDnLocU,
// gDnLocV: the term, and the shadowed sum's luminance over the unshadowed's)
void rtDnBegin(vec3 n); // the shaded normal (the penumbra's width), the tracer's records reset
vec3 gDnSun; float gDnSunV; vec3 gDnLoc; vec3 gDnLocS; vec3 gDnLocU; float gDnLocV;
#endif
// The overlays' visibility (RT_OVERLAY below): light() records the sun's shadow at the hit
// (gRtSunV: 0 on a face turned from the sun) and the local lights' sums unshadowed (gRtLocU)
// and shadowed (gRtLocS); the tracer writes them beside its depth (raytrace.js rtVisCode).
float gRtSunV; vec3 gRtLocU; vec3 gRtLocS;
#ifndef RT_SUN_MAP
#define RT_SUN_RAY
#endif
#endif
// RT_OVERLAY (the tracer's raster overlay programs: decals, casings, see-through solids,
// drawn over the traced image): their shadows are the trace's. rtOvBegin(r) (main() calls it
// before light()) sets gOvVis = (sun, local lights) visibility: uRtOv 1 from the trace's
// buffer at this pixel (uRtVis .g, rtVisCode: what the surface behind it got, in the
// variant drawing), r > 0 the brightest of it and 4 taps r pixels away (a casing: past its
// own shadow on the floor); 2 uRtOvVis (a floating solid: the renderer's rays per object);
// 0 lit. light() then takes gOvVis.x as the sun's shadow and scales the local lights by .y.
#ifdef RT_OVERLAY
uniform highp sampler2D uRtVis; uniform int uRtOv; uniform vec2 uRtOvVis;
vec2 gOvVis;
vec2 rtOvAt(vec2 p){
  ivec2 sz = textureSize(uRtVis, 0);
  float g = texelFetch(uRtVis, clamp(ivec2(p), ivec2(0), sz - 1), 0).g;
  float s = floor(g / 256.0);
  return vec2(s, g - s*256.0) / 255.0;
}
void rtOvBegin(float r){
  gOvVis = vec2(1.0);
  if (uRtOv == 2) gOvVis = uRtOvVis;
  if (uRtOv == 1) {
    vec2 c = gl_FragCoord.xy;
    gOvVis = rtOvAt(c);
    if (r > 0.0) gOvVis = max(gOvVis, max(max(rtOvAt(c + vec2(r, 0.0)), rtOvAt(c - vec2(r, 0.0))), max(rtOvAt(c + vec2(0.0, r)), rtOvAt(c - vec2(0.0, r)))));
  }
}
#endif
#ifdef RT_SUN_RAY
float rtSunWeight(vec3 n){ return max(dot(n, uSun), 0.0) * 0.95 * dot(PAL_SUN_LIGHT, vec3(0.2126, 0.7152, 0.0722)); }
float shadow(vec3 world, vec3 n){ return rtShadowL(world + n*RT_EPS, uSun, 1.0e4, 0, rtSunWeight(n)); }
#else
uniform highp sampler2DArrayShadow uShadowMap; uniform mat4 uShadowVP;
uniform int uShadowQ; uniform int uShadowFilter; uniform int uShadowN;
uniform vec4 uShadowXf[4]; uniform vec4 uShadowTexel;
float shTexel(int i){ return i == 0 ? uShadowTexel.x : i == 1 ? uShadowTexel.y : i == 2 ? uShadowTexel.z : uShadowTexel.w; }
float shTap(vec2 uv, float L, float z){ return texture(uShadowMap, vec4(uv, L, z)); }
// Castaño's optimized PCF: one row of a tent filter, 3 or 4 bilinear taps.
float shRow3(vec2 b, vec3 uw, vec3 u, float v, vec2 inv, float L, float z){
  return uw.x*shTap(b + vec2(u.x, v)*inv, L, z) + uw.y*shTap(b + vec2(u.y, v)*inv, L, z) + uw.z*shTap(b + vec2(u.z, v)*inv, L, z);
}
float shRow4(vec2 b, vec4 uw, vec4 u, float v, vec2 inv, float L, float z){
  return uw.x*shTap(b + vec2(u.x, v)*inv, L, z) + uw.y*shTap(b + vec2(u.y, v)*inv, L, z)
       + uw.z*shTap(b + vec2(u.z, v)*inv, L, z) + uw.w*shTap(b + vec2(u.w, v)*inv, L, z);
}
float shTent(vec2 uv, float L, float z, int r, vec2 sz){
  vec2 inv = 1.0 / sz, st = uv * sz, bi = floor(st + 0.5), f = st + 0.5 - bi;
  vec2 b = (bi - 0.5) * inv;
  float s = f.x, t = f.y;
  if (r == 1) { // 5x5 tent, 9 taps
    vec3 uw = vec3(4.0 - 3.0*s, 7.0, 1.0 + 3.0*s), vw = vec3(4.0 - 3.0*t, 7.0, 1.0 + 3.0*t);
    vec3 u = vec3((3.0 - 2.0*s)/uw.x - 2.0, (3.0 + s)/7.0, s/uw.z + 2.0);
    vec3 v = vec3((3.0 - 2.0*t)/vw.x - 2.0, (3.0 + t)/7.0, t/vw.z + 2.0);
    return (vw.x*shRow3(b, uw, u, v.x, inv, L, z) + vw.y*shRow3(b, uw, u, v.y, inv, L, z) + vw.z*shRow3(b, uw, u, v.z, inv, L, z)) / 144.0;
  }
  // 7x7 tent, 16 taps
  vec4 uw = vec4(5.0*s - 6.0, 11.0*s - 28.0, -(11.0*s + 17.0), -(5.0*s + 1.0));
  vec4 vw = vec4(5.0*t - 6.0, 11.0*t - 28.0, -(11.0*t + 17.0), -(5.0*t + 1.0));
  vec4 u = vec4((4.0*s - 5.0)/uw.x - 3.0, (4.0*s - 16.0)/uw.y - 1.0, -(7.0*s + 5.0)/uw.z + 1.0, -s/uw.w + 3.0);
  vec4 v = vec4((4.0*t - 5.0)/vw.x - 3.0, (4.0*t - 16.0)/vw.y - 1.0, -(7.0*t + 5.0)/vw.z + 1.0, -t/vw.w + 3.0);
  return (vw.x*shRow4(b, uw, u, v.x, inv, L, z) + vw.y*shRow4(b, uw, u, v.y, inv, L, z)
        + vw.z*shRow4(b, uw, u, v.z, inv, L, z) + vw.w*shRow4(b, uw, u, v.w, inv, L, z)) / 2704.0;
}
// A tent of any half-width R (texels; R <= 6) from bilinear taps: each merges two neighbouring
// texels' weights (the tent at their centres) into one tap between them, so the weights are
// exact and move smoothly with uv (no steps, at any R). ceil(R)² taps.
float shTentW(float c, float x, float R){ return max(0.0, R - abs(c - x)); }
float shTentWide(vec2 uv, float L, float z, float R, vec2 sz){
  vec2 x = uv * sz, inv = 1.0 / sz;
  vec2 i0 = floor(x - R - 0.5) + 1.0; // the first texel whose centre is inside the tent
  int m = int(ceil(R));
  float sum = 0.0, wsum = 0.0;
  for (int py = 0; py < 6; py++) {
    if (py >= m) break;
    float cy = i0.y + float(2*py) + 0.5;
    float a = shTentW(cy, x.y, R), b = shTentW(cy + 1.0, x.y, R), wy = a + b;
    if (wy > 0.0) {
      float ty = cy + b / wy;
      for (int px = 0; px < 6; px++) {
        if (px >= m) break;
        float cx = i0.x + float(2*px) + 0.5;
        float c = shTentW(cx, x.x, R), d = shTentW(cx + 1.0, x.x, R), wx = c + d;
        if (wx > 0.0) {
          sum += wx * wy * shTap(vec2(cx + d / wx, ty) * inv, L, z);
          wsum += wx * wy;
        }
      }
    }
  }
  return wsum > 0.0 ? sum / wsum : 1.0;
}
// Interleaved gradient noise (Jimenez): the disc's turn per pixel (the tracer, a compute
// pass without one: per third of a shadow texel).
float shNoise(vec2 uv, vec2 sz){
#ifdef RT_SHADOWS
  vec2 p = floor(uv * sz * 3.0);
#else
  vec2 p = floor(gl_FragCoord.xy);
#endif
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
float shDisc(vec2 uv, float L, float z, int r, vec2 sz){
  int n = r == 1 ? 8 : 16;
  float rad = r == 1 ? 1.75 : 3.0;
  float a = 6.2831853 * shNoise(uv, sz);
  vec2 d = vec2(cos(a), sin(a)) * rad / sz;
  float sum = 0.0;
  for (int i = 0; i < 16; i++) {
    if (i >= n) break;
    sum += shTap(uv + d * sqrt((float(i) + 0.5) / float(n)), L, z);
    d = vec2(d.x*-0.7373688 - d.y*0.6754903, d.x*0.6754903 + d.y*-0.7373688); // the golden angle
  }
  return sum / float(n);
}
// r: 1 or 2 (uShadowQ - 1). Constant bounds, the cells beyond r skipped: the same cells in the
// same order (the same sums, bit for bit) without a loop bound a compiler can't see. ANGLE on
// Metal guards every variable-bound loop with a volatile store per iteration
// (ANGLE_loopForwardProgress), and its mere presence cost the whole lit world shader on a Mac
// (tk_8293f5b9: ~1.2 ms of 2.3 a frame for a stucco wall, with dynLight's loop).
float shGrid(vec2 uv, float L, float z, int r, vec2 sz){
  vec2 tx = 1.0 / sz;
  float sum = 0.0, wsum = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
    if (abs(x) > r || abs(y) > r) continue;
    vec2 o = vec2(x, y);
    float w = 1.0 - 0.5*length(o) / (float(r) + 1.0);
    sum += w * shTap(uv + o*tx*1.25, L, z);
    wsum += w;
  }
  return sum / wsum;
}
#ifndef RT_SHADOWS
// Exponential variance shadow maps (EVSM, r_shadow_aa moments): the cascade's depth warped to
// [-1, 1] as exp(c x) and -exp(-c x), each with its square, blurred and filtered like a colour;
// Chebyshev's bound of each, the smaller wins; the bound's low tail is cut (light bleeding).
// c: what fp16 holds squared (engine/shadowmoments.js SHM_C, the same).
uniform highp sampler2DArray uShadowMom; uniform int uShadowAA;
uniform highp sampler2DArray uShadowDepth; uniform float uShadowRange;
#define SHM_C 5.54
#define PCSS_SUN 0.05
#define PCSS_MAX_R 6.0
#define PCSS_REACH 8.0
#define SHM_BLEED 0.3
float shCheb(vec2 m, float t, float minV){
  if (t <= m.x) return 1.0;
  float v = max(m.y - m.x*m.x, minV), d = t - m.x;
  return clamp((v / (v + d*d) - SHM_BLEED) / (1.0 - SHM_BLEED), 0.0, 1.0);
}
float shMoments(vec2 uv, float L, float z){
  vec4 m = texture(uShadowMom, vec3(uv, L));
  float x = clamp(2.0*z - 1.0, -1.0, 1.0), ep = exp(SHM_C * x), en = -exp(-SHM_C * x);
  float sp = 4.0e-4 * SHM_C * ep, sn = 4.0e-4 * SHM_C * en; // the least variance: a surface's own texel
  return min(shCheb(m.xy, ep, sp*sp), shCheb(m.zw, en, sn*sn));
}
#endif
float shadowIn(int i, vec3 world, vec3 n, float ndl, int r){
  float tex = shTexel(i);
  // A near cascade's texels are smaller: the tent and the disc span more of them, so the
  // penumbra is as wide in metres as the whole-map map's (a wall's stays soft) while a small
  // thing's outline comes from the fine map, up to what the taps allow: the tent up to 5x5
  // (soft) / 6x6 (softest) taps, 2x / 1.7x its width; the disc 4x (its noise fills in). The
  // grid (the old look) keeps its texel kernel.
  float ks = 1.0;
  if (r > 0 && uShadowFilter != 0) ks = clamp(shTexel(uShadowN - 1) / tex, 1.0, uShadowFilter == 2 ? 4.0 : (r == 1 ? 2.0 : 6.0 / 3.5));
  float te = tex * ks;
  // Normal offset grows with the kernel and at grazing angles: no acne, no peter-panning.
  vec3 p = world + n * te * (1.0 + float(r)) * (1.0 + 1.5*(1.0 - ndl));
  vec4 c = uShadowVP * vec4(p, 1.0);
  vec4 xf = uShadowXf[i];
  vec3 s = vec3(c.xy * xf.xy + xf.zw, c.z) * 0.5 + 0.5;
  if (any(lessThan(s, vec3(0.0))) || any(greaterThan(s, vec3(1.0)))) return 1.0;
  s.z -= 0.0004 * (te / shTexel(uShadowN - 1)); // the base's bias, scaled by the kernel's texel (exactly 1 for the base)
  vec2 sz = vec2(textureSize(uShadowMap, 0).xy);
  float L = float(i);
  if (r == 0) return shTap(s.xy, L, s.z);
#ifndef RT_SHADOWS
  if (uShadowAA == 1) return shMoments(s.xy, L, s.z);
#endif
  if (uShadowFilter == 1) {
    if (ks > 1.001) return shTentWide(s.xy, L, s.z, (r == 1 ? 2.5 : 3.5) * ks, sz);
    return shTent(s.xy, L, s.z, r, sz);
  }
  if (uShadowFilter == 2) return shDisc(s.xy, L, s.z, r, sz / ks);
  return shGrid(s.xy, L, s.z, r, sz);
}
#ifndef RT_SHADOWS
// Cascade i's shadow-map coordinates of world (xy uv, z the compared depth), with the normal
// offset and the bias for a kernel of te metres a texel and half-width R texels; z < 0: outside.
vec3 shCoord(int i, vec3 world, vec3 n, float ndl, float te, float R){
  vec3 p = world + n * te * (1.0 + 0.5*R) * (1.0 + 1.5*(1.0 - ndl));
  vec4 c = uShadowVP * vec4(p, 1.0);
  vec4 xf = uShadowXf[i];
  vec3 s = vec3(c.xy * xf.xy + xf.zw, c.z) * 0.5 + 0.5;
  if (any(lessThan(s, vec3(0.0))) || any(greaterThan(s, vec3(1.0)))) return vec3(-1.0);
  s.z -= 0.0004 * (te / shTexel(uShadowN - 1)) * max(1.0, R / 2.5);
  return s;
}
// PCSS: the mean depth of the blockers within reach (PCSS_REACH metres above) in cascade i's
// half-size copy, 16 taps on a turned disc; the penumbra PCSS_SUN per metre between them and
// the point; filtered by a tent that wide on the finest cascade from i whose texels hold it
// in PCSS_MAX_R, never narrower than the filter's own tent there (shadowIn: 2.5 / 3.5 texels,
// widened on near cascades): PCSS only widens, where blockers stand high. No blockers found (a thin thing a few cm up, under the search's bias): the filter.
float shPcss(int i, vec3 world, vec3 n, float ndl, int r){
  float tex = shTexel(i);
  vec3 s = shCoord(i, world, n, ndl, tex, 1.0);
  if (s.z < 0.0) return 1.0;
  vec2 sz = vec2(textureSize(uShadowMap, 0).xy);
  float reach = PCSS_SUN * PCSS_REACH / (tex * sz.x); // uv
  float a = 6.2831853 * shNoise(s.xy, sz);
  vec2 d = vec2(cos(a), sin(a)) * max(reach, 2.0 / sz.x);
  float sum = 0.0, cnt = 0.0;
  for (int k = 0; k < 16; k++) {
    float b = texture(uShadowDepth, vec3(s.xy + d * sqrt((float(k) + 0.5) / 16.0), float(i))).r;
    if (b < s.z - 1.0e-4) { sum += b; cnt += 1.0; }
    d = vec2(d.x*-0.7373688 - d.y*0.6754903, d.x*0.6754903 + d.y*-0.7373688);
  }
  if (cnt == 0.0) return shadowIn(i, world, n, ndl, r);
  float pen = max(0.0, s.z - sum / cnt) * uShadowRange * PCSS_SUN; // metres
  int j = i;
  for (int k = 0; k < 3; k++) if (j < uShadowN - 1 && pen / shTexel(j) > PCSS_MAX_R) j++;
  float tj = shTexel(j), ks = clamp(shTexel(uShadowN - 1) / tj, 1.0, r == 1 ? 2.0 : 6.0 / 3.5); // shadowIn's own widening
  float R = clamp(pen / tj, min((r == 1 ? 2.5 : 3.5) * ks, PCSS_MAX_R), PCSS_MAX_R);
  vec3 sj = shCoord(j, world, n, ndl, tj, R);
  if (sj.z < 0.0) return 1.0;
  return shTentWide(sj.xy, float(j), sj.z, R, sz);
}
#endif
float shadow(vec3 world, vec3 n){
  if (uShadowQ == 0) return 1.0;
  int r = uShadowQ - 1;
  float ndl = clamp(dot(n, uSun), 0.0, 1.0);
  int last = uShadowN - 1, ci = last;
  float e = 0.0;
  if (last > 0) {
    vec4 c = uShadowVP * vec4(world, 1.0);
    for (int k = 0; k < 3; k++) {
      if (k < last && ci == last) {
        vec2 q = abs(c.xy * uShadowXf[k].xy + uShadowXf[k].zw);
        float m = max(q.x, q.y);
        if (m < 0.97) { ci = k; e = m; }
      }
    }
  }
#ifndef RT_SHADOWS
  if (uShadowAA == 2 && r > 0) {
    float w = shPcss(ci, world, n, ndl, r);
    float bw = ci < last ? smoothstep(0.85, 0.97, e) : 0.0;
    if (bw > 0.0) w = mix(w, shPcss(ci + 1, world, n, ndl, r), bw);
    return w;
  }
#endif
  float v = shadowIn(ci, world, n, ndl, r);
  float bl = ci < last ? smoothstep(0.85, 0.97, e) : 0.0;
  if (bl > 0.0) v = mix(v, shadowIn(ci + 1, world, n, ndl, r), bl);
  return v;
}
#endif
`;
