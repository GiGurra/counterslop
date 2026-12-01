// The car's front weapon's aim reticle (tk_258160c3): where a front shot would hit,
// by the same ray as the server's (internal/game car_shared.go, generated: CarNose
// where it leaves the car and which way, CarShotWorld through the map's boxes and
// roads, CarBoxRay the other cars' boxes, turned as drawn). The bodies on the way are left out (the
// server's shot hits them too); the ram plate (no shot) shows none.
import { CarNose, CarShotWorld, CarBoxRay } from "./shared.gen.js";

const NO_Q = [0, 0, 0, 0];

// carAim: the shot of front item `item` ({kind, range}) of car `car` (sim state, spec
// `spec`) through world `shot(o, d, max)` (physics.js carShot) and the other cars
// `others` ([{id, p, y, pt, rl, q, k}], `sizeOf(k)` their sizes; `self` our car's id, skipped).
// Returns null (no shot), or {o, d, t, at, hit: "car" | "world" | null (nothing in range)}.
export function carAim(spec, car, item, shot, others = [], self = 0, sizeOf = () => null) {
  if (!spec || !car || !item || !(item.range > 0) || item.kind === "ram") return null;
  const [o, d] = CarNose(spec, car.q ? car : { ...car, q: NO_Q }); // a car without q (a classic car's state) has none
  let t = shot(o, d, item.range), hit = t < item.range ? "world" : null;
  for (const c of others) {
    const size = c.id !== self && sizeOf(c.k);
    if (!size) continue;
    const ct = CarBoxRay(size, c.p, c.y || 0, c.pt || 0, c.rl || 0, c.q || NO_Q, o, d); // its box turned as drawn (q, or yaw/pitch/roll)
    if (ct < t) { t = ct; hit = "car"; }
  }
  return { o, d, t, hit, at: [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t] };
}

// The reticle's size on screen (px) at depth w (m along the view): a fixed world size
// (RETICLE_M) seen from there, kept readable near and far.
export const RETICLE_M = 1.2;
export function reticlePx(w, viewH, fovY) {
  const px = (RETICLE_M / Math.max(0.5, w)) * (viewH / (2 * Math.tan(fovY / 2)));
  return Math.max(14, Math.min(90, px));
}
