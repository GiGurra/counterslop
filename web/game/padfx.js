// A boost pad's push on a car (sim Car.Pad: the fx bit FX_PAD), made felt (tk_94e55c64):
// the car glows lime for the whole push and carries a light that lights the road and
// walls around it; the moment it hits the pad a bright flash lights the pad up and
// sparks burst off it; our own screen's edges glow with speed lines. All presentation,
// pure functions of the car's eased pad level (models/car.js anim.pad, 0..1), the time
// since the hit, and the time; cl_reduce_flash tones the flashes down.

export const PAD_LIME = [0.62, 1, 0.22];
export const PAD_LIGHT = { color: PAD_LIME, intensity: 18, range: 9 }; // the car's own, while pushed
export const PAD_HIT_LIGHT = { color: [0.8, 1, 0.5], intensity: 60, range: 14 }; // the hit: the pad lights up
export const PAD_HIT_TIME = 0.6; // s: the hit's flash and sparks
export const PAD_SPARKS = 24;

// The glow's level now (0..1): the pad level, pulsing a little (twice a second).
export function padGlow(pad, t) {
  if (!(pad > 0.02)) return 0;
  return pad * (0.8 + 0.2 * Math.sin(t * Math.PI * 4));
}

// The car's parts glowing: every unlit part tinted towards lime and lit by the glow;
// parts that already glow (flames, lamps) as they are. A new array; parts unchanged at 0.
export function glowParts(parts, glow) {
  if (!(glow > 0.01)) return parts;
  const k = 0.45 * glow;
  return parts.map((p) => (p.emit >= 0.5 ? p : { ...p, color: p.color.map((v, i) => v + (PAD_LIME[i] - v) * k), emit: Math.max(p.emit || 0, 0.55 * glow) }));
}

// The light the car carries while pushed (engine/dynlights.js, through main.js fxLight):
// over its middle, a metre up; keyed per car (added again every frame). null: none.
export function padLight({ id, pos, pad, t, reduce = false }) {
  const g = padGlow(pad, t);
  if (g < 0.02) return null;
  return { key: `carpad:${id}`, pos: [pos[0], pos[1] + 1, pos[2]], color: PAD_LIGHT.color, range: PAD_LIGHT.range, intensity: PAD_LIGHT.intensity * g * (reduce ? 0.5 : 1), shadow: false };
}

// The hit's flash: a bright light low over the pad where the car hit it, out over
// PAD_HIT_TIME (fast first). age: seconds since the hit. null: over.
export function padHitLight({ id, pos, age, reduce = false }) {
  if (!(age >= 0) || age >= PAD_HIT_TIME) return null;
  const k = (1 - age / PAD_HIT_TIME) ** 2;
  return { key: `padhit:${id}`, pos: [pos[0], pos[1] + 0.6, pos[2]], color: PAD_HIT_LIGHT.color, range: PAD_HIT_LIGHT.range, intensity: PAD_HIT_LIGHT.intensity * k * (reduce ? 0.3 : 1), shadow: false };
}

// The hit's sparks: PAD_SPARKS bright bits thrown up and out from where the car hit the
// pad (seeded per car: alike everywhere), falling under gravity, shrinking out over
// PAD_HIT_TIME. Render parts ({m, color, emit}) for the scene; [] when over.
export function sparkParts({ id, pos, yaw = 0, age }, chain, translate, scale) {
  if (!(age >= 0) || age >= PAD_HIT_TIME) return [];
  const out = [], life = 1 - age / PAD_HIT_TIME;
  for (let i = 0; i < PAD_SPARKS; i++) {
    const h = Math.sin((id * 97 + i) * 12.9898) * 43758.5453, r = h - Math.floor(h); // seeded 0..1
    const a = yaw + (i / PAD_SPARKS) * Math.PI * 2 + r * 0.6, sp = 5 + 7 * r, up = 4 + 6 * ((r * 7.3) % 1);
    const x = pos[0] + Math.sin(a) * sp * age, z = pos[2] + Math.cos(a) * sp * age, y = pos[1] + 0.2 + up * age - 4.9 * age * age;
    const s = 0.14 + 0.16 * life;
    out.push({ m: chain(translate(x, y, z), scale(s, s, s)), color: i % 3 ? PAD_LIME : [1, 1, 0.75], emit: 1 });
  }
  return out;
}

// Our screen while pushed: the edge glow and speed lines' opacity (0..1) from the eased
// FOV kick (main.js padKick) and the hit's flash (age s since it; Infinity: none).
export function padScreen(kick, age, reduce = false) {
  const hit = age >= 0 && age < 0.35 ? (1 - age / 0.35) ** 2 : 0;
  const v = Math.max(0.6 * kick, reduce ? 0 : hit);
  return Math.min(1, reduce ? v * 0.4 : v);
}
