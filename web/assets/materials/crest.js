// Earth's assault banner (prefabs.CrestBanner, cq_moonshot): the facepalm
// crest, our own: a shield in hoodie purple with a neon rim, on it a weary
// engineer in a hoodie, the hood up, the head tilted into a big open hand that
// covers the face, its fingers fanned out over the brow, the forearm straight
// up from below (tk_b501a953: no mark under the nose, no hair, no diagonal arm:
// the hand is the shape that reads, at banner distance and small too).
// Cloth with a faint weave; thin faces (the cloth's edges) are plain.
export default {
  name: "crest",
  glsl: `float crestSeg(vec2 p, vec2 a, vec2 b){ vec2 pa = p - a, ba = b - a; return length(pa - ba*clamp(dot(pa, ba)/dot(ba, ba), 0.0, 1.0)); }
  float crestEll(vec2 p, vec2 c, vec2 r){ return length((p - c)/r) - 1.0; }
  vec3 mat_crest(Surf s){
    // antialiased (aaStep & co, gen/glsl/patterns.js): MSAA leaves lines drawn inside a face jagged; the figure is
    // layers mixed by coverage, not per-pixel ifs (derivatives need uniform flow).
    float weave = 0.93 + 0.07*aaPulse(s.wuv.x*40.0 + aaPulse(s.world.y*40.0, 0.5, 1.0)*0.5, 0.5, 1.0);
    if (s.top || min(s.sz.x, s.sz.y) < 0.3) return PAL_VIBE_DARK*weave;
    vec2 p = readUV(s.n, s.uv, s.sz) / s.sz;
    vec2 q = vec2((p.x - 0.5)*s.sz.x/s.sz.y, p.y); // across in units of the height, centred
    // The shield: straight sides from 0.3 up, a point at the bottom.
    float hw = 0.27 * (q.y > 0.3 ? 1.0 : clamp((q.y - 0.1)/0.2, 0.0, 1.0));
    float inShield = aaStep(0.0, hw - abs(q.x)) * aaBand(q.y, 0.1, 0.9);
    // the rim's inner edge: 2 cm in (its bottom 0.14: the point's inner tip)
    float rim = inShield * (1.0 - aaStep(0.0, hw - 0.02 - abs(q.x)) * aaBand(q.y, 0.14, 0.88));
    vec3 col = PAL_VIBE_HOODIE*1.3;
    // The figure: slumped shoulders (a hoodie), the hood up round a head
    // tilted into the hand, the forearm straight up from the bottom to the
    // palm over the face, four fingers fanned over the brow, the thumb out.
    vec3 skin = PAL_CREST_SKIN, line = PAL_VIBE_DARK, hoodie = PAL_VIBE_DARK*1.6;
    {
      col = mix(col, hoodie, (1.0 - aaStep(0.0, crestEll(q, vec2(0.0, 0.2), vec2(0.25, 0.14)))) * aaStep(0.12, q.y)); // shoulders
      // the head, tilted 14 degrees towards the hand's thumb side
      vec2 hq = q - vec2(0.0, 0.5);
      hq = vec2(0.970*hq.x + 0.242*hq.y, -0.242*hq.x + 0.970*hq.y);
      float hood = length(hq/vec2(0.175, 0.205)) - 1.0;
      float head = length((hq - vec2(0.0, -0.02))/vec2(0.115, 0.14)) - 1.0;
      col = mix(col, line, 1.0 - aaStep(0.06, hood));
      col = mix(col, hoodie, 1.0 - aaStep(0.0, hood));
      col = mix(col, line, 1.0 - aaStep(0.07, head));
      col = mix(col, skin, 1.0 - aaStep(0.0, head));
      // the forearm, straight up from the bottom centre: the sleeve, its cuff, the wrist
      float fore = crestSeg(q, vec2(0.0, 0.08), vec2(0.0, 0.37));
      col = mix(col, line, 1.0 - aaStep(0.056, fore)); col = mix(col, hoodie, 1.0 - aaStep(0.044, fore));
      float cuff = crestSeg(q, vec2(-0.03, 0.355), vec2(0.03, 0.355));
      col = mix(col, line, 1.0 - aaStep(0.03, cuff)); col = mix(col, PAL_VIBE_NEON*0.8, 1.0 - aaStep(0.018, cuff));
      // the hand: a big palm over the face, fingers fanned up and out over the brow
      // (past the hood's edge: the hand's outline is what reads), the thumb out to the side
      float palm = crestEll(q, vec2(0.0, 0.47), vec2(0.095, 0.095)) * 0.095;
      float wrist = crestSeg(q, vec2(0.0, 0.36), vec2(0.0, 0.42)) - 0.03;
      float fingers = 1e3;
      for (int i = 0; i < 4; i++) {
        float f = float(i) - 1.5; // -1.5 .. 1.5, left to right
        vec2 base = vec2(0.045*f, 0.54);
        vec2 dir = normalize(vec2(0.42*f, 1.0));
        fingers = min(fingers, crestSeg(q, base, base + dir*(0.15 - 0.025*abs(f))) - 0.024);
      }
      float thumb = crestSeg(q, vec2(0.075, 0.45), vec2(0.165, 0.53)) - 0.026;
      float hand = min(min(palm, wrist), min(fingers, thumb));
      col = mix(col, line, 1.0 - aaStep(0.012, hand)); col = mix(col, skin, 1.0 - aaStep(0.0, hand));
      // the creases between the fingers over the face: short dark lines, so the palm reads as a hand up close
      for (int i = 0; i < 3; i++) {
        float x = -0.045 + 0.045*float(i);
        col = mix(col, line, aaLine(crestSeg(q, vec2(x, 0.505), vec2(x*1.3, 0.56)), 0.006) * 0.8);
      }
    }
    col = mix(PAL_VIBE_DARK, col, inShield); // the figure only on the shield
    col = mix(col, PAL_VIBE_NEON, rim);
    return col*weave;
  }`,
};
