// Sandy floor: fbm-mottled sand, 4 m tile joints, puddles of wobbling green slop: a goo
// puddle, not a glow. Its edge is antialiased over the pixel's footprint and at least
// EDGE metres wide (the fbm's slope turns its value into metres from the edge: a crisp
// rim close up, no shimmer far away), a lighter rim just inside it, a darker, more
// saturated body, and a wet sheen: the sky at grazing angles and a glint of the sun.
const EDGE = 0.03, RIM = 0.05; // metres: the edge's ramp, the rim's width

export default {
  name: "sand",
  glsl: `vec3 mat_sand(Surf s){
    float g = fbm(s.wuv*0.7);
    vec3 col = PAL_SAND * (0.82 + 0.35*g);
    col = mix(col, col*0.7, tiles(s.wuv, 4.0, 0.012));
    vec2 q = s.wuv*0.11 + 3.0;
    float f = fbm(q) - 0.68;
    // the field's slope per metre, by finite differences 5 cm apart (not fwidth: the
    // edge's own fwidth below would be a derivative of a derivative, which the ray
    // tracer's recorded derivatives can't take)
    float grad = max(length(vec2(fbm(q + vec2(0.0055, 0.0)), fbm(q + vec2(0.0, 0.0055))) - 0.68 - f) / 0.05, 1e-3);
    float d = f / grad; // metres inside the puddle (negative: outside)
    float fw = max(fwidth(d), ${EDGE.toFixed(3)});
    float slop = aaStepFw(0.0, d, fw);
    float rim = slop * (1.0 - aaStepFw(${RIM.toFixed(3)}, d, fw));
    float wobble = 0.5 + 0.5*sin(uTime*2.0 + fbm(s.wuv*0.8)*6.0);
    vec3 goo = PAL_SLOP * vec3(0.62, 0.78, 0.42) * (0.9 + 0.15*wobble); // deeper, more saturated
    goo = mix(goo, PAL_SLOP * 1.15 + 0.06, rim * 0.8); // the lighter rim where it meets the sand
    vec3 v = normalize(uEye - s.world);
    float fres = pow(1.0 - max(v.y, 0.0), 4.0);
    goo = mix(goo, PAL_HEMI_SKY, fres * 0.3); // wet: the sky at grazing angles
    float glint = pow(max(dot(reflect(-uSun, vec3(0.0, 1.0, 0.0)), v), 0.0), 60.0);
    goo += vec3(0.5) * glint * (0.6 + 0.4*wobble); // and the sun, lit only where the sun is
    return mix(col, goo, slop);
  }`,
};
