// Steps cars on a map with roads with web/engine/physics.js (the generated
// internal/sim carstunt.go) for internal/sim's TestCarStuntParityWithJS: each
// run's recorded inputs replayed. Usage: node stuntparity.mjs runs.json
import { readFileSync } from "node:fs";
import { createPhysics } from "../../../web/engine/physics.js";
import { NewCar } from "../../../web/engine/sim.gen.js";

const c = JSON.parse(readFileSync(process.argv[2], "utf8"));
const phys = createPhysics();
phys.setMap(c.map);
const out = c.runs.map((rn) => {
  const sp = c.specs[rn.type];
  const car = NewCar(sp, rn.pos, rn.yaw);
  if (rn.q) car.q = rn.q;
  car.onGround = rn.ground;
  car.vel = rn.vel;
  return rn.steps.map((s) => {
    phys.stepCar(sp, car, { throttle: s.T, steer: s.S, handbrake: s.H, boost: s.B }, 0.01, null);
    return [...car.pos, ...car.vel, ...car.q, ...car.w, car.yaw, car.pitch, car.roll, car.yawVel, car.steer, car.contact, ...car.comp, car.onGround ? 1 : 0, car.hold, car.flip];
  });
});
// Sim vectors (Float64Array: gojs's [N]float64) as JSON arrays, as Go reads them.
const vecJSON = (_, v) => (v instanceof Float64Array ? Array.from(v) : v);
process.stdout.write(JSON.stringify(out, vecJSON));
