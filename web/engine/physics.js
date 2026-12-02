// Player movement against the map's solids (boxes and wedges). Position is the feet centre.
// The rules are internal/sim (Go), translated by cmd/gojs into sim.gen.js:
// one source for the server and the predictor. This file only adapts it to
// the client's API and adds the client-only raycast.
import { DriveStep, CarLeave, RideStep, RideLeave, CarShotWorld, MapBounds } from "../game/shared.gen.js";
import { NewBody, NewWorld, World_Step, World_StepBoat, World_StepCar, World_StepDeck, World_WaterLevel, World_RayRoads, MoverBoxes, RaySolid, FaceNormal, R, H, Eye as EYE, HCrouch as H_CROUCH, EyeCrouch as EYE_CROUCH, Run as RUN } from "./sim.gen.js";

export { R, H, EYE, H_CROUCH, EYE_CROUCH, RUN };

export const newBody = (spawn) => NewBody(Float64Array.from(spawn)); // a sim vector (cmd/gojs: [N]float64 is a Float64Array)

export function createPhysics() {
  let world = NewWorld({ boxes: [], movers: null });
  // The movement rules in force (sim MoveRules: {model, airAccel, autoBhop}),
  // kept across map changes; the game sets them from the effective server rules.
  let move = world.move;
  let bounds = null; // MapBounds of the map's boxes (carShot), on first use
  // What is visible: the static boxes less the treads the movers replace, plus
  // the movers at time t (when given). Bullets on the server hit the static
  // treads; the client's cosmetics (holes, casings) use what is drawn.
  const boxes = (t) => (t !== undefined && world.movers?.length ? [...world.boxes, ...moverBoxes(t)] : world.boxes);
  const moverBoxes = (t) => (MoverBoxes(world.movers, t) ?? []).map((b) => ({ ...b, mover: true }));

  return {
    setMap(map) { world = NewWorld(map); world.move = move; bounds = null; },
    // rules: {model: MoveClassic|MoveSource, airAccel, autoBhop, hook?, gravity?} (game/rules.js moveRules;
    // hook: sim HookRules {range, energy, recharge, drain, cost, pull}, the Gravity Override's).
    setMovement(rules) {
      const h = rules.hook || {}, n = (v) => +v || 0;
      move = { model: rules.model | 0, airAccel: n(rules.airAccel), autoBhop: !!rules.autoBhop, gravity: +rules.gravity || 0,
        hook: { range: n(h.range), energy: n(h.energy), recharge: n(h.recharge), drain: n(h.drain), cost: n(h.cost), pull: n(h.pull) } };
      world.move = move;
    },
    movement: () => move,
    // inp: {f, r, walk, jump, crouch, speed}; t: the command's time on the
    // movers' clock (CmdTime). peers: the other solid players [{pos, h}] (their
    // snapshot positions; internal/sim/peers.go). Returns sound-worthy events {jumped, landed, steps}.
    // cars: the cars' discs ({x, z, r, y0, y1}), solid to the body (sim peers.go).
    step(s, inp, dt, t = 0, peers = null, cars = null) { world.t = t; world.peers = peers; world.cars = cars; const ev = World_Step(world, s, inp, dt); world.cars = null; return ev; },
    // A boat (internal/sim boat.go: {pos, vel, yaw, yawVel}) one step of dt
    // with the driver's input {f, r}: the driver's prediction, and the replay.
    stepBoat(b, inp, dt) { World_StepBoat(world, b, inp, dt); },
    // A car (internal/sim car.go Car) of type spec (a cars.json entry) one
    // step of dt with the driver's input {throttle, steer, handbrake}; cars:
    // the other cars' discs ({x, z, r, y0, y1}, sim CarDiscs) or null.
    stepCar(spec, c, inp, dt, cars = null) { world.cars = cars; World_StepCar(world, spec, c, inp, dt); world.cars = null; },
    // One command (move axes f, r, buttons b) of the driver s of car c of type
    // spec (internal/game car_shared.go DriveStep): the car steps (cars: the
    // other cars' discs), the driver sits in it.
    drive(spec, c, s, f, r, b, cars, dt, t = 0) { world.t = t; DriveStep(world, spec, c, s, f, r, b, cars, dt); }, // t: the command's time on the movers' clock (a car on a lift)
    // Out of car c (E): over its seat on its roof, moving with it; on foot from here.
    leaveCar(spec, c, s) { CarLeave(spec, c, s); },
    // One command of a rider of boat b in seat (internal/game ride_shared.go):
    // the driver (seat 0) steers it with the move axes f, r; the rider sits.
    ride(b, s, f, r, seat, dt) { RideStep(world, b, s, f, r, seat, dt); },
    // Out of boat b (E or jump: hop), moving with it; on foot from here.
    leaveBoat(b, s, hop) { RideLeave(b, s, hop); },
    // One command of body s standing on boat b's deck d ({pos, vel} in the
    // boat's frame; internal/sim boat.go StepDeck): moves it there and puts s
    // where that is in the map. Returns the events, as step.
    deck(b, s, d, inp, dt) { return World_StepDeck(world, b, s, d, inp, dt); },
    // How deep body s is in the water (0 dry, 1 wading, 2 swimming, 3 under).
    waterLevel: (s) => World_WaterLevel(world, s),
    // The map's moving solids at time t (escalator treads, ...): what to draw.
    moverBoxes,
    // The visible solids at mover time t (casings bounce on these).
    solids: boxes,
    // Ray vs the visible solids (boxes and wedges: RaySolid, internal/sim; with
    // the movers at time t if given). Returns {t, n, mover} for the nearest hit
    // within maxT (mover: a moving box); a solid the ray starts in is ignored.
    // The roads (World.RayRoads) too: {t, n} on the face it enters.
    raycast(o, d, maxT = 200, t = undefined) {
      let best = null;
      for (const b of boxes(t)) {
        const [t0, , face] = RaySolid(o, d, b);
        if (face >= 0 && t0 <= maxT && t0 < (best?.t ?? Infinity)) best = { t: t0, b, face, mover: !!b.mover };
      }
      const [rt, hi, hf] = World_RayRoads(world, o, d, Math.min(maxT, best?.t ?? maxT));
      if (hi >= 0 && rt < (best?.t ?? Infinity)) { const pl = world.hulls[hi].p[hf]; return { t: rt, n: [pl[0], pl[1], pl[2]], mover: false }; }
      return best && { t: best.t, n: FaceNormal(best.b, best.face, d), mover: best.mover };
    },
    // Whether the map has moving solids: a command's time (CmdTime) matters only to them (internal/sim: w.T).
    hasMovers: () => (world.movers?.length ?? 0) > 0,
    // How far a car's front shot from o along d gets within max through the map (its boxes
    // and roads): the server's own (car_shared.go CarShotWorld; carreticle.js aims with it).
    carShot(o, d, max) { bounds ??= [...MapBounds(world.boxes)]; // kept: a copy (a multi-result function returns its one reused array)
      return CarShotWorld(world, world.boxes, bounds[0], bounds[1], o, d, max); },
    // Where a ray first meets a road within maxT (maxT: none): bullets stop there.
    rayRoads: (o, d, maxT) => World_RayRoads(world, o, d, maxT)[0],
  };
}

