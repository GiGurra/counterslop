// rc_infinite_loop's curbs: teal and graphite blocks, 2 m each, a teal glow along
// their tops (the road's edge reads from far off and from above).
export default {
  name: "loopcurb",
  glsl: `vec3 mat_loopcurb(Surf s){
    float k = aaPulse(s.uv.x / 4.0, 0.5, 1.0); // antialiased (MSAA leaves in-face lines jagged)
    vec3 col = mix(PAL_TOY_TEAL * 0.9, vec3(0.08, 0.09, 0.11), k) * (0.85 + 0.2*fbm(s.wuv*3.0));
    if (s.sz.y > 0.5) { gEmit = 1.0; return PAL_NEON_CYAN; } // the top: lit, so the edges read from above
    float glow = aaStep(s.sz.y - 0.07, s.uv.y);
    gEmit = glow * 0.8;
    return mix(col, PAL_NEON_CYAN, glow);
  }`,
};
