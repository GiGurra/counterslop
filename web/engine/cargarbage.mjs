// Bytes the car step allocates (tk_6f02814a): V8's sampling heap profiler,
// collected objects included, over a car driven at full throttle round
// lab_stunt's loop (the car-stunt-loop case: roads, hulls, boxes, airborne),
// by function. node web/engine/cargarbage.mjs [steps] [map] [x y z yaw]
import { Session } from "node:inspector/promises";
import { readFileSync } from "node:fs";
import { createPhysics } from "./physics.js";
import { NewCar } from "./sim.gen.js";
import carsData from "../assets/cars.json" with { type: "json" };

const [steps = 875, name = "lab_stunt", x = 232, y = 0.6, z = 144, yaw = 0] = process.argv.slice(2).map((a, i) => (i === 1 ? a : +a));
const map = JSON.parse(readFileSync(new URL(`../../internal/content/maps/testdata/${name}.json`, import.meta.url)));
const sp = carsData.cars.find((c) => c.id === "buggy");
const phys = createPhysics();
phys.setMap(map);
const run = (n) => {
  const c = NewCar(sp, [x, y, z], yaw);
  for (let i = 0; i < n; i++) phys.stepCar(sp, c, { throttle: 1, steer: 0, handbrake: false, boost: false }, 0.01);
  return c;
};
run(steps); // warm: caches, JIT
const s = new Session();
s.connect();
await s.post("HeapProfiler.enable");
await s.post("HeapProfiler.startSampling", { samplingInterval: 256, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
const c = run(steps);
const { profile } = await s.post("HeapProfiler.stopSampling");
const by = new Map();
let total = 0;
const walk = (n) => {
  const self = n.selfSize;
  total += self;
  const k = `${n.callFrame.functionName || "(anon)"} ${n.callFrame.url.split("/").pop()}:${n.callFrame.lineNumber + 1}`;
  if (self) by.set(k, (by.get(k) || 0) + self);
  n.children.forEach(walk);
};
walk(profile.head);
console.log(`${steps} StepCar on ${name}: ${(total / steps / 1024).toFixed(1)} KB per step (car at ${c.pos.map((v) => v.toFixed(1))})`);
for (const [k, v] of [...by].sort((a, b) => b[1] - a[1]).slice(0, 15)) console.log(`  ${(v / steps / 1024).toFixed(2).padStart(7)} KB  ${k}`);
