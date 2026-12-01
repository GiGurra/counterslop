// A boost pad on a stunt road's deck (content.RoadPiece.Boost: the sim starts a
// timed push, sim.Car.Pad): bright lime chevrons pointing the way the road runs
// and racing forwards fast (each with a thin echo behind it: it reads as a push
// from far off and at speed), on a dark plate with a lime glow under it, framed
// by wide glowing rims that pulse with the chevrons. Road uv (web/engine/roadmesh.js):
// x along the road, y across it; a deck's side (sz.y under 2 m: the deck's
// thickness) glows lime.
export default {
  name: "boostpad",
  glsl: `vec3 mat_boostpad(Surf s){
    if (s.sz.y < 2.0) { gEmit = 1.0; return PAL_NEON_LIME * 1.2; }
    float along = s.uv.x, c = s.uv.y - 0.5*s.sz.y, w = s.sz.y;
    vec3 plate = mix(vec3(0.03, 0.05, 0.03), PAL_NEON_LIME * 0.18, 0.5 + 0.5*fbm(s.wuv*2.0)) ;
    // chevrons: a V every 4 m across the deck less its rims, its point forwards, racing on at 16 m/s
    float t = (along + abs(c)*0.7) / 4.0 - uTime*4.0;
    float inner = 1.0 - aaStep(0.5*w - 1.3, abs(c));
    float chev = aaPulse(t, 0.0, 0.42) * inner;
    float echo = aaPulse(t, 0.55, 0.66) * inner * 0.6;
    float pulse = 0.75 + 0.25*sin(uTime*12.0 - along*0.8);
    float rim = aaBand(abs(c), 0.5*w - 1.1, 0.5*w - 0.2) * pulse;
    float on = clamp(chev + echo + rim, 0.0, 1.0);
    gEmit = max(on, 0.25);
    return mix(plate, PAL_NEON_LIME * 1.4, on);
  }`,
};
