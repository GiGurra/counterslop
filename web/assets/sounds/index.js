// Every game sound, by name. Recipes live next to this file; primitives in gen/synth.
// The game plays one-shots from buffers rendered when audio starts (gen/synth/oneshot.js:
// no synthesis at play time); CATALOG (the gallery) plays the recipes themselves.
import { initAudio as initCore } from "../../gen/synth/core.js";
import { oneShot, warmAll, setPrerender as setPre } from "../../gen/synth/oneshot.js";
import { audioCtx, setLimiter } from "../../gen/synth/core.js";
export { setVolume, audioState } from "../../gen/synth/core.js";
import * as movement from "./movement.js";
import { outboard } from "./boat.js";
import * as cars from "./cars.js";
import * as weapons from "./weapons.js";
import * as ui from "./ui.js";
import * as hurt from "./hurt.js";
import * as hitconfirm from "./hitconfirm.js";
import * as bigdiff from "./bigdiff.js";
import * as grenades from "./grenades.js";
import * as impacts from "./impacts.js";
import * as store from "./store.js";
const { footstep, jump, launch, land, splash, hookFire, hookMiss, hookRelease, gravFlip } = movement;
const { carEngine, carBeam, carRocket, carOrb, carDrop, carBoom, carWreck, carRam, carSkid, carBoostOn, carPadOn, carPit, carPickup, segfault } = cars;
const { pew, click, reload, bonk, stubShot, promptShot, linterShot, reviewShot, keyboardSwing, deploy, boltCycle,
  duckShot, hotfixShot, autocompleteShot, copypasteShot, tokenShot, contextShot } = weapons;
const { honk } = ui;
const { hurtFlesh, hurtArmor, heartbeat } = hurt;
const { hitBody, hitHead, hitArmor, killConfirm } = hitconfirm;
const { plantClick, ciBeep, revertTick, reverted, mergeBoom, roundEnd } = bigdiff;
const { nadeThrow, nadeBounce, heBlast, flashBang, flashRing, smokePop, fireBurst, fireCrackle, fireOut } = grenades;
const { impactStone, impactMetal, impactWood, impactGlass, impactDirt, impactCardboard, casingBrass, casingShell } = impacts;
const { gpuGrab, gpuRestock, gpuSecure, paChime, PA_CHIME_SECONDS, escalatorHum, scannerBeep } = store;

// Starts (or resumes) audio and, with snd_prerender on, the first time renders the one-shots.
let warmed = false, prerenderOn = false;
const warm = () => { if (!warmed && audioCtx()) { warmed = true; warmAll(); } };
export function initAudio() { initCore(); if (prerenderOn) warm(); }
// snd_prerender: one-shots from buffers rendered once audio runs (off: synthesised at play time, the default).
export const prerendering = () => prerenderOn;
export function setPrerender(on) { prerenderOn = !!on; setPre(prerenderOn); setLimiter(prerenderOn); if (prerenderOn) warm(); }

// Keys for the arguments that shape a sound (oneshot.js). A pitch factor p plays
// the buffer at that rate; a speed or a duration rounds (presentation only).
const q = (v, step) => Math.round(v / step) * step;
const asIs = (rest) => ({ key: JSON.stringify(rest), args: rest, rate: 1 });
const byFirst = (dflt, f = (v) => v) => (rest) => { const v = f(rest[0] ?? dflt); return { key: String(v), args: [v], rate: 1 }; };
const pitched = (rest) => ({ key: "", args: [], rate: rest[0] ?? 1 }); // (sp, p)
const speedK = byFirst(8, (v) => q(Math.min(15, Math.max(0, v)), 3)), SPEEDS = [0, 3, 6, 9, 12, 15].map((v) => [v]); // every key: rendered at start
const S = (fn, o) => oneShot(fn, o);
const M = (fn, o) => oneShot(fn, { sp: -1, ...o }); // to the master: no spatial argument

export const W = {
  footstep: S(footstep, { variants: 4 }), jump: M(jump), launch: S(launch), land: M(land, { key: speedK, warm: SPEEDS }),
  splash: M(splash, { key: speedK, warm: SPEEDS }), hookFire: S(hookFire), hookMiss: S(hookMiss), hookRelease: S(hookRelease), gravFlip: S(gravFlip),
  carBeam: S(carBeam), carRocket: S(carRocket, { key: byFirst(false, Boolean), warm: [[false], [true]] }), carOrb: S(carOrb),
  carDrop: S(carDrop, { key: byFirst("mine"), warm: [["mine"], ["spikes"], ["oil"]] }), carBoom: S(carBoom), carWreck: S(carWreck), carRam: S(carRam),
  segfault: S(segfault, { seconds: 2 }),
  carSkid: S(carSkid), carBoostOn: S(carBoostOn), carPadOn: S(carPadOn, { seconds: 3 }), carPit: S(carPit),
  carPickup: S(carPickup, { key: byFirst("bonus"), warm: ["bonus", "hotfix", "reorg", "caffeine", "freeze", "flag"].map((k) => [k]) }),
  pew: S(pew, { variants: 3 }), click: M(click), reload: M(reload, { key: byFirst(1.6, (v) => q(v, 0.05)), warm: [] }), bonk: M(bonk),
  stubShot: S(stubShot), promptShot: S(promptShot), linterShot: S(linterShot), reviewShot: S(reviewShot), keyboardSwing: S(keyboardSwing), deploy: M(deploy),
  boltCycle: M(boltCycle, { key: byFirst(1.1, (v) => q(v, 0.05)), warm: [] }), duckShot: S(duckShot), hotfixShot: S(hotfixShot),
  autocompleteShot: S(autocompleteShot), copypasteShot: S(copypasteShot), tokenShot: S(tokenShot), contextShot: S(contextShot),
  honk: M(honk), hurtFlesh: M(hurtFlesh, { variants: 3 }), hurtArmor: M(hurtArmor, { variants: 3 }), heartbeat: M(heartbeat),
  hitBody: M(hitBody), hitHead: M(hitHead), hitArmor: M(hitArmor), killConfirm: M(killConfirm, { key: byFirst(false, Boolean), warm: [[false], [true]] }),
  plantClick: S(plantClick), ciBeep: S(ciBeep, { key: byFirst(0, (v) => q(v, 0.1)), warm: [[0]] }), revertTick: S(revertTick), reverted: M(reverted, { seconds: 3 }),
  mergeBoom: S(mergeBoom, { seconds: 3 }), roundEnd: M(roundEnd, { key: byFirst(true, Boolean), warm: [[true], [false]], seconds: 3 }),
  nadeThrow: S(nadeThrow), nadeBounce: S(nadeBounce, { variants: 3 }), heBlast: S(heBlast, { seconds: 3 }), flashBang: S(flashBang, { seconds: 3 }),
  flashRing: M(flashRing, { key: byFirst(3, (v) => q(v, 0.25)), warm: [], seconds: 4 }), smokePop: S(smokePop, { seconds: 3 }), fireBurst: S(fireBurst),
  fireCrackle: S(fireCrackle, { variants: 3 }), fireOut: S(fireOut),
  impactStone: S(impactStone, { key: pitched, variants: 3 }), impactMetal: S(impactMetal, { variants: 3, key: (r) => ({ key: String(r[1] ?? "r"), args: r[1] === undefined ? [] : [1, r[1]], rate: r[0] ?? 1 }), warm: [[], [1, false], [1, true]] }),
  impactWood: S(impactWood, { key: pitched, variants: 3 }), impactGlass: S(impactGlass, { key: pitched, variants: 3 }), impactDirt: S(impactDirt, { key: pitched, variants: 3 }),
  impactCardboard: S(impactCardboard, { key: pitched, variants: 3 }),
  casingBrass: S(casingBrass, { variants: 3, key: (r) => ({ key: String(r[0] ?? true), args: [r[0] ?? true], rate: r[1] ?? 1 }), warm: [[true], [false]] }),
  casingShell: S(casingShell, { variants: 3, key: (r) => ({ key: String(r[0] ?? true), args: [r[0] ?? true], rate: r[1] ?? 1 }), warm: [[true], [false]] }),
  gpuGrab: S(gpuGrab), gpuRestock: S(gpuRestock), gpuSecure: S(gpuSecure), paChime: S(paChime, { seconds: 3 }), scannerBeep: S(scannerBeep),
};
const IMPACT = { stone: W.impactStone, metal: W.impactMetal, wood: W.impactWood, glass: W.impactGlass, dirt: W.impactDirt, cardboard: W.impactCardboard };
// The impact for a sound surface (impactsfx.js impactSound).
export const bulletImpact = (surface, sp, p) => (IMPACT[surface] || W.impactStone)(sp, p);

// The loops are handles (update, stop): synthesised, their parameters follow the game.
export { outboard, carEngine, escalatorHum, PA_CHIME_SECONDS };
const {
  footstep: footstepW, jump: jumpW, launch: launchW, land: landW, splash: splashW, hookFire: hookFireW,
  hookMiss: hookMissW, hookRelease: hookReleaseW, gravFlip: gravFlipW, carBeam: carBeamW,
  carRocket: carRocketW, carOrb: carOrbW, carDrop: carDropW, carBoom: carBoomW, carWreck: carWreckW,
  carRam: carRamW, carSkid: carSkidW, carBoostOn: carBoostOnW, carPadOn: carPadOnW, carPit: carPitW,
  carPickup: carPickupW, pew: pewW, click: clickW, reload: reloadW, bonk: bonkW, stubShot: stubShotW,
  promptShot: promptShotW, linterShot: linterShotW, reviewShot: reviewShotW, keyboardSwing: keyboardSwingW,
  deploy: deployW, boltCycle: boltCycleW, duckShot: duckShotW, hotfixShot: hotfixShotW,
  autocompleteShot: autocompleteShotW, copypasteShot: copypasteShotW, tokenShot: tokenShotW,
  contextShot: contextShotW, honk: honkW, hurtFlesh: hurtFleshW, hurtArmor: hurtArmorW, heartbeat: heartbeatW,
  hitBody: hitBodyW, hitHead: hitHeadW, hitArmor: hitArmorW, killConfirm: killConfirmW,
  plantClick: plantClickW, ciBeep: ciBeepW, revertTick: revertTickW, reverted: revertedW,
  mergeBoom: mergeBoomW, roundEnd: roundEndW, nadeThrow: nadeThrowW, nadeBounce: nadeBounceW,
  heBlast: heBlastW, flashBang: flashBangW, flashRing: flashRingW, smokePop: smokePopW, fireBurst: fireBurstW,
  fireCrackle: fireCrackleW, fireOut: fireOutW, impactStone: impactStoneW, impactMetal: impactMetalW,
  impactWood: impactWoodW, impactGlass: impactGlassW, impactDirt: impactDirtW,
  impactCardboard: impactCardboardW, casingBrass: casingBrassW, casingShell: casingShellW, gpuGrab: gpuGrabW,
  gpuRestock: gpuRestockW, gpuSecure: gpuSecureW, paChime: paChimeW, scannerBeep: scannerBeepW
} = W;
export { footstepW as footstep, jumpW as jump, launchW as launch, landW as land, splashW as splash, hookFireW as hookFire, hookMissW as hookMiss, hookReleaseW as hookRelease, gravFlipW as gravFlip, carBeamW as carBeam, carRocketW as carRocket, carOrbW as carOrb, carDropW as carDrop, carBoomW as carBoom, carWreckW as carWreck, carRamW as carRam, carSkidW as carSkid, carBoostOnW as carBoostOn, carPadOnW as carPadOn, carPitW as carPit, carPickupW as carPickup, pewW as pew, clickW as click, reloadW as reload, bonkW as bonk, stubShotW as stubShot, promptShotW as promptShot, linterShotW as linterShot, reviewShotW as reviewShot, keyboardSwingW as keyboardSwing, deployW as deploy, boltCycleW as boltCycle, duckShotW as duckShot, hotfixShotW as hotfixShot, autocompleteShotW as autocompleteShot, copypasteShotW as copypasteShot, tokenShotW as tokenShot, contextShotW as contextShot, honkW as honk, hurtFleshW as hurtFlesh, hurtArmorW as hurtArmor, heartbeatW as heartbeat, hitBodyW as hitBody, hitHeadW as hitHead, hitArmorW as hitArmor, killConfirmW as killConfirm, plantClickW as plantClick, ciBeepW as ciBeep, revertTickW as revertTick, revertedW as reverted, mergeBoomW as mergeBoom, roundEndW as roundEnd, nadeThrowW as nadeThrow, nadeBounceW as nadeBounce, heBlastW as heBlast, flashBangW as flashBang, flashRingW as flashRing, smokePopW as smokePop, fireBurstW as fireBurst, fireCrackleW as fireCrackle, fireOutW as fireOut, impactStoneW as impactStone, impactMetalW as impactMetal, impactWoodW as impactWood, impactGlassW as impactGlass, impactDirtW as impactDirt, impactCardboardW as impactCardboard, casingBrassW as casingBrass, casingShellW as casingShell, gpuGrabW as gpuGrab, gpuRestockW as gpuRestock, gpuSecureW as gpuSecure, paChimeW as paChime, scannerBeepW as scannerBeep };

const { segfault: segfaultW } = W;
export { segfaultW as segfault };

// Catalog for the dev gallery: name -> play with representative arguments.
export const CATALOG = {
  hurtFlesh: () => hurtFlesh(), hurtArmor: () => hurtArmor(), heartbeat: () => heartbeat(),
  hitBody: () => hitBody(), hitHead: () => hitHead(), hitArmor: () => hitArmor(), killConfirm: () => killConfirm(), killConfirmHead: () => killConfirm(true),
  footstep: () => footstep(), jump: () => jump(), launch: () => launch(), land: () => land(14), splash: () => splash(12), pew: () => pew(),
  hookFire: () => hookFire(), hookMiss: () => hookMiss(), hookRelease: () => hookRelease(), gravFlip: () => gravFlip(),
  click: () => click(), reload: () => reload(1.6), bonk: () => bonk(), honk: () => honk(),
  stubShot: () => stubShot(), promptShot: () => promptShot(), linterShot: () => linterShot(),
  reviewShot: () => reviewShot(), keyboardSwing: () => keyboardSwing(), deploy: () => deploy(), boltCycle: () => boltCycle(1.1),
  plantClick: () => plantClick(), ciBeep: () => ciBeep(undefined, 0.5), revertTick: () => revertTick(), reverted: () => reverted(),
  nadeThrow: () => nadeThrow(), nadeBounce: () => nadeBounce(), heBlast: () => heBlast(), flashBang: () => flashBang(),
  flashRing: () => flashRing(2), smokePop: () => smokePop(), fireBurst: () => fireBurst(), fireCrackle: () => fireCrackle(), fireOut: () => fireOut(),
  scannerBeep: () => scannerBeep(),
  mergeBoom: () => mergeBoom(), roundWin: () => roundEnd(true), roundLoss: () => roundEnd(false),
  duckShot: () => duckShot(), hotfixShot: () => hotfixShot(), autocompleteShot: () => autocompleteShot(),
  copypasteShot: () => copypasteShot(), tokenShot: () => tokenShot(), contextShot: () => contextShot(),
  impactStone: () => impactStone(), impactMetal: () => impactMetal(undefined, 1, false), impactRicochet: () => impactMetal(undefined, 1, true),
  impactWood: () => impactWood(), impactGlass: () => impactGlass(), impactDirt: () => impactDirt(), impactCardboard: () => impactCardboard(),
  casingBrass: () => casingBrass(), casingBrassCarpet: () => casingBrass(undefined, false), casingShell: () => casingShell(), casingShellCarpet: () => casingShell(undefined, false),
  gpuGrab: () => gpuGrab(), gpuRestock: () => gpuRestock(), gpuSecure: () => gpuSecure(), paChime: () => paChime(),
  carBeam: () => carBeam(), carRocket: () => carRocket(), carRocketHeavy: () => carRocket(undefined, true), carOrb: () => carOrb(),
  carSpikes: () => carDrop(undefined, "spikes"), carOil: () => carDrop(undefined, "oil"), carMine: () => carDrop(undefined, "mine"),
  carBoom: () => carBoom(), carWreck: () => carWreck(), carRam: () => carRam(), carSkid: () => carSkid(), carBoostOn: () => carBoostOn(), carPadOn: () => carPadOn(), carPit: () => carPit(),
  segfault: () => segfault(),
  ...Object.fromEntries(["bonus", "hotfix", "reorg", "caffeine", "freeze", "flag"].map((k) => [`pickup_${k}`, () => carPickup(undefined, k)])),
  ...Object.fromEntries(["buggy", "racecar", "tank", "hovercraft"].map((k) => [`engine_${k}`, () => { // idle, up to the top, a boost, back down
    const h = carEngine({ pan: 0, gain: 0.45, rev: 0, boost: 0 }, k);
    [[0.3, 0], [0.7, 0], [1, 0], [1, 1], [0.5, 0], [0.1, 0]].forEach(([rev, boost], i) => setTimeout(() => h?.update({ pan: 0, gain: 0.45, rev, boost }), 500 * (i + 1)));
    setTimeout(() => h?.stop(), 3700);
  }])),
  outboard: () => { const h = outboard({ pan: 0, gain: 0.45, rev: 0 }); [0.3, 0.7, 1, 0.5, 0.1].forEach((rev, i) => setTimeout(() => h?.update({ pan: 0, gain: 0.45, rev }), 500 * (i + 1))); setTimeout(() => h?.stop(), 3200); }, // idle up to full ahead and back
  escalatorHum: () => { const h = escalatorHum(); h?.update({ pan: 0.6, gain: 0.4 }); setTimeout(() => h?.stop(), 3000); }, // 3 s, panning right
};
