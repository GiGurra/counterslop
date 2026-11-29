import test from "node:test";
import assert from "node:assert/strict";
import { createCarGear, gearParts, beamParts, boomParts, wreckParts, flashParts } from "./cargear.js";
import { CAR_ITEMS } from "./cars.js";

test("every car item has a look; a beam and a blast fade out", () => {
  for (const it of CAR_ITEMS) {
    if (it.kind === "beam" || it.kind === "ram") continue; // no gear: the beam is an event, the plate passive
    const parts = gearParts({ id: 1, k: it.id, p: [0, 0, 0], v: [1, 0, 0], a: true }, [0, 0, 0], 0.5);
    assert.ok(parts.length > 0 && parts.every((x) => x.m.length === 16 && x.color), it.id);
  }
  assert.equal(beamParts([0, 1, 0], [10, 1, 0], 0.01).length, 1);
  assert.equal(beamParts([0, 1, 0], [10, 1, 0], 1).length, 0);
  assert.ok(boomParts([0, 0, 0], 3, 0.05).length > 5);
  assert.equal(boomParts([0, 0, 0], 3, 0.9).length, 0);
});

test("the snapshot's gear drawn, run ahead by its velocity; events become effects that age out; sounds by event", () => {
  const heard = [];
  const rec = (n) => (...a) => heard.push([n, ...a.slice(1)].join(":"));
  const g = createCarGear({ sfx: { carBoom: rec("boom"), carWreck: rec("wreck"), carBeam: rec("beam"), carRocket: rec("rocket"), carOrb: rec("orb"), carDrop: rec("drop"), carRam: rec("ram"), carSkid: rec("skid") }, spatial: (p) => p });
  g.ingest([{ id: 3, k: "hotfix_missiles", p: [0, 1, 0], v: [-60, 0, 0], a: true }], 1000);
  assert.equal(g.list.length, 1);
  const s0 = g.solids(0, 1000)[0].m, s1 = g.solids(0, 1100)[0].m;
  assert.ok(Math.abs(s1[12] - s0[12] + 6) < 1e-9, "0.1 s later: 6 m further on (-x)");
  g.event({ t: "car", ev: "beam", p: [0, 1, 0], to: [20, 1, 0] });
  g.event({ t: "car", ev: "boom", p: [5, 0, 0], r: 3 });
  g.event({ t: "car", ev: "wreck", p: [5, 0, 0] });
  assert.equal(g.fxCount, 3);
  assert.deepEqual(heard, ["beam", "boom", "wreck"]);
  for (const k of ["hotfix_missiles", "rollback_rockets", "synergy_orbs", "breaking_changes", "spaghetti_code", "tech_debt"]) g.event({ t: "car", ev: "fire", k, p: [0, 0, 0] });
  g.event({ t: "car", ev: "ram", p: [0, 0, 0] });
  g.event({ t: "car", ev: "slip", p: [0, 0, 0] });
  assert.deepEqual(heard.slice(3), ["rocket:false", "rocket:true", "orb", "drop:spikes", "drop:oil", "drop:mine", "ram", "skid"]);
  assert.equal(g.fxCount, 6, "two rocket flashes, a ram spark");
  assert.ok(g.solids(0, 1000).every((p) => p.m.every(Number.isFinite)));
  g.update(0.2);
  assert.equal(g.fxCount, 2, "the beam and the flashes are gone");
  g.update(2);
  assert.equal(g.fxCount, 0);
  g.ingest(undefined, 2000);
  assert.equal(g.solids(0, 2000).length, 0);
});

test("a wreck's explosion: fireball, shockwave, flying bits, smoke; all gone by its end", () => {
  const early = wreckParts([0, 0, 0], 0.05), mid = wreckParts([0, 0, 0], 0.4), late = wreckParts([0, 0, 0], 1.5);
  assert.ok(early.some((p) => p.emit === 1), "white-hot");
  assert.ok(mid.length > 10 && late.length > 0);
  for (const p of [...early, ...mid, ...late, ...flashParts([1, 2, 3], 0.8, 0.05)]) assert.ok(p.m.every(Number.isFinite));
  assert.equal(flashParts([0, 0, 0], 1, 0.2).length, 0);
});

test("lights: rockets burn behind them (seeded flicker on the server clock), orbs glow, beams are line lights; flashes on fire, blast, wreck, ram", async () => {
  const { gearLights, GEAR_LIGHT, rocketBurn } = await import("./cargear.js");
  const shots = [{ id: 3, k: "hotfix_missiles", p: [10, 1, 0], v: [-60, 0, 0] }, { id: 4, k: "rollback_rockets", p: [0, 1, 5], v: [0, 0, 45] },
    { id: 5, k: "synergy_orbs", p: [2, 1, 2], v: [0, 0, -30] }, { id: 6, k: "tech_debt", p: [0, 0, 0], v: [0, 0, 0] }];
  const L = gearLights(shots, [{ a: [0, 1, 0], b: [30, 1, 0], t: 0, car: 2, by: 9 }], 12.5, (g) => g.p, (by) => by === 9);
  assert.deepEqual(L.map((l) => l.key), ["gear:3", "gear:4", "gear:5", "beam:2"], "no light for a mine");
  const [r, big, orb, beam] = L;
  assert.deepEqual(r.pos, [10.8, 1, 0], "0.8 m behind the missile, along its flight");
  assert.ok(Math.abs(big.pos[2] - (5 - 0.8 * 1.4)) < 1e-9, "the heavy rocket's flame further back");
  assert.ok(big.range > r.range);
  assert.equal(r.intensity, GEAR_LIGHT.rocket.intensity * rocketBurn(3, 12.5));
  assert.ok(r.shadow && orb.shadow && !beam.shadow && beam.open);
  assert.deepEqual(beam.seg, [30, 0, 0]);
  assert.ok(beam.own);
  // The flicker: the same at the same server time, alive over time.
  const at = (t) => gearLights(shots.slice(0, 1), [], t, (g) => g.p)[0].intensity;
  assert.equal(at(12.5), r.intensity);
  const vals = Array.from({ length: 40 }, (_, i) => at(i * 0.05));
  assert.ok(Math.max(...vals) - Math.min(...vals) > 2, "the rocket flickers");
  assert.ok(vals.every((v) => v > 0));
  // A faded beam is gone.
  assert.equal(gearLights([], [{ a: [0, 0, 0], b: [1, 0, 0], t: 1 }], 0, (g) => g.p).length, 0);
  // Events: flashes through deps.light; ours marked own.
  const lit = [];
  const st = createCarGear({ light: (f) => lit.push(f), own: (by) => by === 1 });
  st.event({ ev: "fire", k: "hotfix_missiles", p: [0, 1, 0], by: 1 });
  st.event({ ev: "fire", k: "synergy_orbs", p: [0, 1, 0], by: 2 });
  st.event({ ev: "fire", k: "tech_debt", p: [0, 1, 0], by: 2 }); // a drop: no flash
  st.event({ ev: "boom", p: [5, 0, 5], r: 5, by: 2 });
  st.event({ ev: "wreck", p: [5, 0, 5] });
  st.event({ ev: "ram", p: [5, 0, 5], by: 2 });
  assert.deepEqual(lit.map((f) => [f.intensity, !!f.own]), [[GEAR_LIGHT.fireRocket.intensity, true], [GEAR_LIGHT.fireOrb.intensity, false], [GEAR_LIGHT.boom.intensity, false], [GEAR_LIGHT.wreck.intensity, false], [GEAR_LIGHT.ram.intensity, false]]);
  assert.equal(lit[2].range, 9, "a 5 m blast: the most range");
  assert.ok(lit.every((f) => f.life > 0 && f.range < 10 && f.shadow));
  // The live gear's lights come from the snapshot, on its server clock.
  st.ingest([{ id: 3, k: "hotfix_missiles", p: [10, 1, 0], v: [-60, 0, 0] }], 1000, 12.5);
  st.event({ ev: "beam", p: [0, 1, 0], to: [10, 1, 0], car: 2 });
  st.event({ ev: "beam", p: [0, 1, 0], to: [12, 1, 0], car: 2 }); // the next tenth's beam replaces it
  const now = st.lights(1000);
  assert.deepEqual(now.map((l) => l.key), ["gear:3", "beam:2"]);
  assert.equal(now[0].intensity, r.intensity);
  assert.deepEqual(now[1].seg, [12, 0, 0]);
  assert.equal(st.fxCount, 5, "the rocket's and the ram's flashes, a blast, a wreck, one beam");
});
