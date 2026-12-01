// rc_infinite_loop's deck: graphite panels (a seam every 6 m), cyan edge lines and,
// down the middle, amber chevrons pointing the way the road runs, a light running
// through them forwards: upside down in the loop or on its side on the wall ride,
// the deck says which way is on. Road uv (web/engine/roadmesh.js): x along the
// road, y across it; a deck's side (y up it, the face a road's thickness high) is
// dark with a thin amber line.
export default {
  name: "loopdeck",
  glsl: `vec3 mat_loopdeck(Surf s){
    vec3 base = vec3(0.11, 0.12, 0.145); // a cool grey: from above it stands off the dark sea
    if (s.sz.y < 2.0) { // a side of the deck
      float l = aaBand(s.uv.y, s.sz.y*0.4, s.sz.y*0.6);
      gEmit = l * 0.7;
      return mix(base * 0.8, PAL_LED_AMBER, l);
    }
    float along = s.uv.x, c = s.uv.y - 0.5*s.sz.y, w = s.sz.y;
    vec3 col = base * (0.8 + 0.4*fbm(s.wuv*2.5)) + 0.025*hash(floor(s.wuv*24.0));
    col *= 1.0 - 0.5*aaPulse(along/6.0, 0.0, 0.012); // the panels' seams
    float edge = aaBand(abs(c), 0.5*w - 1.1, 0.5*w - 0.7); // the edge lines
    // chevrons: a V every 8 m across the middle 4 m, its point forwards
    float t = (along + abs(c)*0.7) / 8.0;
    float chev = aaPulse(t, 0.0, 0.07) * (1.0 - aaStep(2.0, abs(c)));
    float run = pow(0.5 + 0.5*sin(uTime*2.5 - along*0.12), 6.0); // a light running forwards
    // a faint glow of its own: from far above (the overview, the Maps preview), through
    // the haze, the deck still stands off the dark sea
    gEmit = 0.12 + edge*0.6 + chev*(0.25 + 0.75*run);
    col = mix(col, PAL_NEON_CYAN * 0.8, edge);
    return mix(col, PAL_LED_AMBER * (0.55 + 0.6*run), chev);
  }`,
};
