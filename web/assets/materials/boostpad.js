// A boost pad on a stunt road's deck (content.RoadPiece.Boost, the sim pushes a
// car on it forwards up to its speed): a dark plate with lime chevrons pointing
// the way the road runs and racing forwards (fast: it reads as a push), a lime
// rim along its edges. Road uv (web/engine/roadmesh.js): x along the road, y
// across it; a deck's side (sz.y under 2 m: the deck's thickness) glows lime.
export default {
  name: "boostpad",
  glsl: `vec3 mat_boostpad(Surf s){
    if (s.sz.y < 2.0) { gEmit = 0.8; return PAL_NEON_LIME; }
    float along = s.uv.x, c = s.uv.y - 0.5*s.sz.y, w = s.sz.y;
    vec3 plate = vec3(0.04, 0.06, 0.05) * (0.85 + 0.3*fbm(s.wuv*3.0));
    // chevrons: a V every 3 m across the deck less its rims, its point forwards, racing on
    float t = (along + abs(c)*0.6) / 3.0 - uTime*3.0;
    float chev = aaPulse(t, 0.0, 0.35) * (1.0 - aaStep(0.5*w - 1.0, abs(c)));
    float rim = aaBand(abs(c), 0.5*w - 0.8, 0.5*w - 0.3);
    float on = clamp(chev + rim, 0.0, 1.0);
    gEmit = on * 0.9;
    return mix(plate, PAL_NEON_LIME * 1.1, on);
  }`,
};
