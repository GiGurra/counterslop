// Shared uniforms, hemisphere ambient (dimmed where the sky is hidden: indoors) +
// shadowed sun + local lights, and distance fog. Colours come from the palette constants.
import { SHADOW } from "./shadow.js";
import { LIGHTS } from "./lights.js";

// The ambient kept where no sky is visible (uIndoor, gen/glsl/lighting.js): the
// map's own (content.Map.Indoor), else 0.3 with lamps and 0.55 without.
export const indoorAmbient = (indoor, nLights) => (indoor > 0 ? indoor : nLights ? 0.3 : 0.55);

export const LIGHTING = `
uniform vec3 uEye; uniform vec3 uSun; uniform vec3 uFog; uniform float uTime; uniform float uFogK;
uniform int uLightDebug; // 1: local lights only (no sky, no sun): for checking lamp shadows
//@file gen/glsl/shadow.js
${SHADOW}
//@file gen/glsl/lights.js
${LIGHTS}
//@file gen/glsl/lighting.js (after lights)
// Contact shadows: a soft dark patch on the ground under each nearby player (xyz the
// feet, w the radius), so a player stands on the floor even where many overlapping
// lamps wash out their real shadow. Darkens the ambient and lamp light, not the sun
// (which casts real shadows).
#define MAX_BLOBS 8
uniform vec4 uBlobs[MAX_BLOBS]; uniform int uBlobN;
float contact(vec3 world, vec3 n){
  if (n.y < 0.3) return 1.0;
  float c = 1.0;
  for (int i = 0; i < MAX_BLOBS; i++) {
    if (i >= uBlobN) break;
    vec4 b = uBlobs[i];
    float h = world.y - b.y;
    if (h < -0.15 || h > 0.6) continue;
    float d = length(world.xz - b.xz) / b.w;
    c *= 1.0 - 0.75 * (1.0 - smoothstep(0.2, 1.0, d)) * (1.0 - smoothstep(0.05, 0.6, h));
  }
  return c;
}
// RT_CONTACT (the ray tracer's contact-hardening shadows, engine/gpu/rtshadow.js): the sun's
// unshadowed term as it reaches the pixel (light, then the emissive mix and fog scale it),
// for the filter pass that softens its shadow.
#ifdef RT_CONTACT
vec3 gSun;
#endif

// Ambient (sky/ground hemisphere x sky visibility) + sun diffuse x shadow + local
// lights; world is the shaded point.
vec3 light(vec3 col, vec3 world, vec3 n, float ao){
  float cs = contact(world, n);
#ifdef RT_SHADOWS
  gRtLocU = vec3(0.0); // (the local lights add to it)
#endif
#ifdef RT_BUDGET
  // the tracer's shadow budget (r_pt_shadow_lights): every shadowed light's weight first
  if (rtShadowBegin()) {
#ifdef RT_SUN_RAY
    rtShadowWeight(rtSunWeight(n));
#endif
    localLightW(world, n);
    dynLightW(world, n);
  }
#endif
#ifdef RT_DENOISE
  rtDnBegin(n); gDnLoc = vec3(0.0); gDnLocS = vec3(0.0);
#endif
  vec3 local = localLight(world, n) + dynLight(world, n);
#ifdef RT_OVERLAY
  if (uRtOv > 0) local *= gOvVis.y;
#endif
  if (uLightDebug == 1) return col * local * cs;
  float diff = max(dot(n, uSun), 0.0);
#ifdef RT_OVERLAY
  float sh = 1.0;
  if (uRtOv > 0) sh = gOvVis.x; else if (diff > 0.0) sh = shadow(world, n); // the trace's (hybrid's shadow map not again)
#else
#ifdef RT_BUDGET
  float sh = 1.0;
  if (diff > 0.0) sh = shadow(world, n); // not a ?: (a select() runs both: the tracer's shadow ray for every pixel)
#else
  float sh = diff > 0.0 ? shadow(world, n) : 1.0;
#endif
#endif
#ifdef RT_SHADOWS
  gRtSunV = diff > 0.0 ? sh : 0.0; gRtLocS = local;
#endif
  vec3 hemi = mix(PAL_HEMI_GROUND, PAL_HEMI_SKY, n.y*0.5 + 0.5);
#ifdef RT_CONTACT
  gSun = col * PAL_SUN_LIGHT*diff*0.95 * mix(1.0, ao, 0.35);
#endif
#ifdef RT_DENOISE
  gDnSun = col * PAL_SUN_LIGHT*diff*0.95 * mix(1.0, ao, 0.35); gDnSunV = sh;
  gDnLocU = col * gDnLoc * mix(1.0, ao, 0.5) * cs;
  float dnU = dot(gDnLoc, vec3(0.2126, 0.7152, 0.0722));
  gDnLocV = dnU > 0.0 ? dot(gDnLocS, vec3(0.2126, 0.7152, 0.0722)) / dnU : 1.0;
#endif
  float sky = mix(uIndoor, 1.0, skyVis(world, n));
  return col * (hemi*0.6*ao*sky*cs + PAL_SUN_LIGHT*diff*sh*0.95 * mix(1.0, ao, 0.35)
    + local * mix(1.0, ao, 0.5) * cs);
}
vec3 fog(vec3 col, vec3 world){
  float d = length(world - uEye);
  float f = (1.0 - exp(-d*uFogK)) * 0.85;
#ifdef RT_CONTACT
  gSun *= 1.0 - f;
#endif
#ifdef RT_DENOISE
  gDnSun *= 1.0 - f; gDnLocU *= 1.0 - f;
#endif
  return mix(col, uFog, f);
}
`;
