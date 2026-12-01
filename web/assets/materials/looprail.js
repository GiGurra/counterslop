// rc_infinite_loop's rails (the corners' and the spiral's walls): dark gunmetal
// panels with an amber light strip near the top, arrows in it running the way the
// road goes.
export default {
  name: "looprail",
  glsl: `vec3 mat_looprail(Surf s){
    vec3 col = PAL_GUNMETAL * 0.55 * (0.85 + 0.25*fbm(s.wuv*2.0));
    col *= 1.0 - 0.4*aaPulse(s.uv.x / 3.0, 0.0, 0.02); // the panels' seams
    if (s.sz.y < 0.5) { gEmit = 0.6; return mix(col, PAL_LED_AMBER, 0.7); } // the top
    float h = s.sz.y;
    float strip = aaBand(s.uv.y, h - 0.32, h - 0.12);
    float y = (s.uv.y - (h - 0.22)) / 0.1; // -1..1 across the strip
    float arrow = aaPulse((s.uv.x + abs(y)*0.25) / 2.0, 0.0, 0.12);
    float run = pow(0.5 + 0.5*sin(uTime*3.0 - s.uv.x*0.2), 4.0);
    gEmit = strip * (0.35 + 0.65*arrow*(0.4 + 0.6*run));
    return mix(col, PAL_LED_AMBER * (0.4 + 0.8*arrow), strip);
  }`,
};
