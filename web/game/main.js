import { maxInFlightFor } from "../engine/inflight.js";
import { gpuTimerMode } from "../engine/gputimer.js";
import { nums } from "../engine/nums.js";
import { createRendererFor } from "../engine/renderer.js";
import { rendererLoadView, rendererLoadWhy } from "./rendererload.js";
import { isSoftwareGpu } from "../engine/gpuclass.js";
import { capsText } from "../engine/glcaps.js";
import { lampShadowText } from "../engine/lightstate.js";
import { accelText } from "../engine/bvh.js";
import { chain, translate, scale, rotY } from "../engine/math.js";
import { hexRgb } from "../gen/color.js";
import { PALETTE } from "../assets/palette.js";
import { MATERIALS } from "../assets/materials/index.js";
import { SKY, SKIES, SUN_DIR, skyAt } from "../assets/sky.js";
import { createMapCatalog } from "./maps.js";
import { muzzlePose, MUZZLE } from "./muzzle.js";
import { playerParts, hitParts, PLAYER } from "../assets/models/player.js";
import { newGait, gaitStep, gaitMove, resetGait, lerpGait, gaitFromWire } from "../gen/gait.js";
import { rayModel } from "../gen/boxmodel.js";
import { viewmodelParts, itemParts } from "../assets/models/weapons.js";
import { gpuHandParts } from "../assets/models/gpu.js";
import { spawnMarks } from "../assets/models/spawnmarks.js";
import { padArcs, padArcParts } from "./padarcs.js";
import { pickupParts, PICKUP_NAMES } from "./pickups.js";
import { createGhost, ghostParts, FOOT as G_FOOT, CAR as G_CAR, BOAT as G_BOAT } from "./ghost.js";
import { createArsenal, shotAngles, recoilOffset, recoilAngles, applySpeeds } from "./arsenal.js";
import { shotCone, createCrosshair } from "./crosshair.js";
import { listenerFor, spatialize } from "./spatial.js";
import { effectiveCvars, moveRules } from "./rules.js";
import { createPredictor, peersFrom, peersAt, coresAhead, placePeers } from "./predict.js";
import { applyPatches } from "./mappatch.js";
import { pickTags, segPointDist } from "./tags.js";
import { ropeParts } from "./rope.js";
import { corpsePose, corpseParts, bodyRests, deathAge, landedBetween } from "./corpse.js";
import { createNetDebug } from "./netdebug.js";
import { team as teamInfo, SPECTATOR, setTeamMode } from "../assets/teams.js";
import { createDeploy } from "./tickets.js";
import { createCrew, createScannerGag, createVoiceSpots, departureHud, signValues } from "./ships.js";
import { signBoxes, signSolids } from "../assets/models/signs.js";
import { createPhysics, newBody, R, H, H_CROUCH, EYE, EYE_CROUCH } from "../engine/physics.js";
import { BTN } from "../engine/cmd.js";
import { keyFor as keyForBind, keyName, ACTIONS, bindKey, CAR } from "../ui/binds.js";
import { createInput } from "../engine/input.js";
import { createScreenMode, launchedAs, exitKind, fullscreenKey, EXIT_FALLBACK_MS, APP_PARAM } from "../engine/screenmode.js";
import { TOUCH, createTouchPad, createTilt, lookCounts, createGyro, createAutoFire } from "../engine/touch.js";
import { createNet, createRemotes, unpackPoses } from "../engine/net.js";
import { createLink, linkView, sameView, STALL_MS } from "./link.js";
import { mountHud } from "../ui/hud.js";
import { hasKeyboardLock, needsCrouchNotice } from "../engine/browser.js";
import { escClosedOverlay, menuClosesOnMapChange, menuWantsCursor, touchRecaptures, unlockOpensMenu, wantsAim } from "../ui/cursor.js";
import { basis, zoomSensitivity, lerpAngle } from "../engine/math.js";
import { createRoll, frameOf, above, turn } from "../engine/gravity.js";
import * as sfxRecipes from "../assets/sounds/index.js";
import { prof, formatProf, verdict, gpuPlausible } from "../engine/prof.js";
import { createHums } from "./hum.js";
import * as voice from "../assets/voice/index.js";
import { chatPrefix } from "../ui/chat.js";
import { createAnnouncer } from "./announcer.js";
import { createMusic, catalog as musicCatalog } from "../assets/music/index.js";
import { createMusicDirector } from "./music.js";
import { stepLocal } from "./localsim.js";
import { createControls } from "./controls.js";
import { settings, radPerCount, M_YAW, PHONE_DEFAULTS } from "../ui/settings.js";
import { createLoop, createOverlay } from "../engine/loop.js";
import { createProfOverlay } from "../ui/profview.js";
import { createConsole } from "../ui/console.js";
import { installTestApi } from "./testapi.js";
import { wireBox, wireBoxIn } from "../engine/debugdraw.js";
import { WEAPONS, FIRE_SOUND, muzzleLight as muzzleLightOf } from "../assets/weapons/index.js";
import { AimedItemG, ShotView, WallTraceIn, WallRoad, WallStop, MapBounds, SeatWorld, SeatDeck, CarBoardReach, SeatEye, CarFwdSpeed } from "./shared.gen.js";
import { createObserver, MODE_NAMES } from "./observer.js";
import { gunzip, readReplay } from "../engine/replay.js";
import { NET_SCHEMA_HASH } from "../engine/netdelta.js";
import { createReplayer, replayNotes, roundLabel } from "./replayer.js";
import { createRecorder } from "./recorder.js";
import { createRounds } from "./rounds.js";
import { createNades } from "./nades.js";
import { createCarGear } from "./cargear.js";
import { createSegfault } from "./segfault.js";
import { chaseEye, chaseAim as chaseAimOf, stuntFrame, frameHeading, followView, FOLLOW_PITCH, roadFramesOf, roadUpAt, unoccluded, carFrame } from "./carcam.js";
import { createBoats } from "./boats.js";
import { boatHud } from "./boatseat.js";
import { createCars, carHud, leaveRefused, carSpec, carItem, carFxOf, seatGapProbe, seatPose } from "./cars.js";
import { carAim, reticlePx } from "./carreticle.js";
import { padScreen } from "./padfx.js";
import { catchUp, CATCHUP_BUDGET_MS, CATCHUP_BEHIND_BUDGET_MS } from "./catchup.js";
import { garageAllowed, garageView, pitWanted } from "./garage.js";
import { createGarageScene } from "./garagescene.js";
import { createEditor } from "./editor.js";
import { RaySolid, FaceNormal, DeckWorld, MoverOffset, QRot, BoxTree, MoveRules_GravK } from "../engine/sim.gen.js";
import { roadHulls } from "../engine/roadmesh.js";
import { createRadar } from "./radar.js";
import { createDebris } from "./debris.js";
import { createCasingCasters } from "./casingcast.js";
import { buildAction, nextAttempt, bustURL } from "./build.js";
import { hitSeed, slopBurst, stepBurst, burstSize, relAngle, flinch, vignette, vignetteCss, lowHpEdge, VIGNETTE_S, FLINCH_S } from "./hitfx.js";
import { deathCaption } from "../ui/deathcaption.js";
import { hudPlayers } from "../ui/scoreorder.js";
import { createLoadReporter, loadView, ownProgress } from "./loading.js";
// The sounds, each call timed as section "audio" while the profiler is on (WebAudio graph building).
const sfxPlays = {}; // TEST: how often each sound of the catalog was played (testapi sfxPlays)
const sfx = Object.fromEntries(Object.entries(sfxRecipes).map(([k, f]) => [k, typeof f === "function" ? (...a) => { sfxPlays[k] = (sfxPlays[k] || 0) + 1; return prof.on ? prof.scope("audio", () => f(...a)) : f(...a); } : f]));

const SEND_HZ = 30, BASE_FOV = 1.3; // vertical fov (radians) unzoomed, as gl.js

let canvas = document.getElementById("gl"); // a failed WebGPU start replaces it (engine/renderer.js)
const tagLayer = document.createElement("div");
tagLayer.className = "tags";
document.body.appendChild(tagLayer);

// Context flags: asked for when a context is made. antialias: the browser's MSAA on the canvas,
// only for r_aa auto (every other mode renders offscreen, engine/aa.js). Changing r_renderer or
// one of these swaps the renderer live (swapRenderer below).
const ctxFlagsOf = (s) => ({ desynchronized: !!s.r_desynchronized, powerPreference: s.r_power_preference, antialias: s.r_aa === "auto" });
let ctxFlags = ctxFlagsOf(settings.get());
const look = { palette: PALETTE, materials: MATERIALS, sky: SKY, skies: SKIES, sun: SUN_DIR };
// syncLoad: a lockstep test page (the virtual clock) builds a map on the frame it
// arrives, so when it is ready (and says so to the server) never depends on the wall clock.
// r_renderer: WebGPU by default where it starts (else WebGL, legacy, and the console and Options say why), or WebGL 2 by choice.
let gfxWanted = settings.get().r_renderer;
// A lost WebGPU device (docs/webgpu.md "A lost device"): count, last reason, recoveries,
// the times of the recent losses and, after GPU_LOSS_MAX of them within GPU_LOSS_WINDOW_MS,
// why the page runs WebGL now (fallback: until r_renderer is changed).
const GPU_LOSS_MAX = 3, GPU_LOSS_WINDOW_MS = 60000;
const gpuLost = { count: 0, recovered: 0, last: null, fallback: null, times: [], pending: false };
// A lost WebGL context (watchContext below): count, restored, last reason; pending: a restore's renderer not made yet.
const gfxLost = { count: 0, restored: 0, last: null, pending: false };
let recoverGpu = null; // set with the live switch below (a loss before then waits for it)
function onGpuLost(device, reason) {
  if (device !== gfx?.device) return; // a renderer already swapped out (or not adopted yet: the swap counts its loss at the handover)
  countGpuLoss(reason);
  recoverGpu?.();
}
// One loss of the WebGPU device in play: counted, and after GPU_LOSS_MAX within the window
// the page runs WebGL (gpuLost.fallback); pending: a recovery is due.
function countGpuLoss(reason) {
  gpuLost.count++;
  gpuLost.last = reason;
  const now = performance.now();
  gpuLost.times = [...gpuLost.times.filter((t) => now - t < GPU_LOSS_WINDOW_MS), now];
  if (gpuLost.times.length >= GPU_LOSS_MAX) gpuLost.fallback = `WebGPU device lost ${gpuLost.times.length}x in ${GPU_LOSS_WINDOW_MS / 1000} s (last: ${reason})`;
  gpuLost.pending = true;
}
const gfxCtx = () => ({ ...ctxFlags, syncLoad: !!globalThis.__vclock, onLost: onGpuLost });
let gfxStart = await createRendererFor(canvas, look, gfxCtx(), gfxWanted);
let gfx = gfxStart.gfx;
canvas = gfxStart.canvas;
let gfxBackend = gfxStart.backend; // what runs (r_renderer says what was asked for)
// Previews and the garage: the ray tracer's backend rasterises them (WebGPU). They keep the
// backend the page started with (renderers of their own; a live switch leaves them be).
const rasterBackend = gfxBackend === "pathtrace" ? "webgpu" : gfxBackend;
// A CPU rasteriser (SwiftShader, llvmpipe): muzzle lights default off, and only the lamps a
// map flags get shadow maps (each shadowed lamp is 4 shadow taps a lit pixel: +22-150% of a
// SwiftShader frame on de_stack, he_merge_hell, de_rackmount in perf-lamp-shadows); the
// player can turn them on.
if (isSoftwareGpu(gfx.info().gpu)) settings.setDefaults({ r_muzzle_light: 0, r_lamp_shadows: "flagged" });
// A phone or a tablet (a finger is the main pointer): lighter graphics by default (ui/settings.js PHONE_DEFAULTS).
if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) settings.setDefaults(PHONE_DEFAULTS);
// Map previews: each one onto its card the moment it is ready (ui/hud.js
// Preview asks for the ones in view). previewStarts (tests): at each start,
// finished previews whose card is on screen without its picture (none, ever),
// and how many cards say "rendering…" (at most the one before: only the card
// being drawn says so).
const previewStarts = [];
const mapCatalog = createMapCatalog(look, {
  build: document.querySelector('meta[name="cs-build"]')?.content || "",
  backend: rasterBackend, // previews drawn by the renderer the game runs
  onPreview: (name, url) => hud.set({ mapPreviews: { ...hud.get().mapPreviews, [name]: url } }),
  onStart: (name) => (hud.set({ previewBusy: name }), previewStarts.push([name, [...document.querySelectorAll(".map-card[data-map], .mv-card[data-map]")]
    .filter((c) => hud.get().mapPreviews?.[c.dataset.map] && !c.querySelector("img.map-preview-img")).map((c) => c.dataset.map), document.querySelectorAll(".map-preview.pending span").length])),
});
const phys = createPhysics();
const input = createInput(canvas, () => settings.get().m_rawinput);
const remotes = createRemotes();
// Frames of reference (docs/physics.md): riders of a mover are placed where we
// draw that mover (its offset on the movers' clock at moverTime).
remotes.setFrames({ offset: (fr, t) => { const m = map?.movers?.[fr - 1]; return m ? MoverOffset(m, t) : null; }, time: (now) => moverTime(now, 0) });

let replay = null; // the replay playing (playReplay), or null: the server's game
let map = null, me = null, myId = 0, myColor = "#fff", myTeam = "", spawnSeq = 0, wantPlay = false;
const known = new Map(); // id -> {name, team}, for join/leave/switch feed
const joinedText = (name, t) => t === SPECTATOR ? `${name} is spectating` : `${name} joined the ${teamInfo(t)?.name ?? "server"}`;
const spectating = () => myTeam === SPECTATOR;
let marksFor = null, arcsK = 1, marks = [], arcs = []; // spawnMarks(map) and the pads' arcs (padArcs), rebuilt on a map change
const friendlyFire = () => serverCvars.mp_friendlyfire === "1"; // server cvar (rcon mp_friendlyfire 1)
const bodies = (list) => list.filter((r) => r.team !== SPECTATOR); // spectators have no body
const alive = (list) => bodies(list).filter((r) => !r.dead); // the dead are corpses (corpse.js): drawn, never hit
const corpseAge = new Map(); // id -> death age last frame (s), for the dust puff on landing
let myCorpse = null; // our own body while we're dead, from our entry in the snapshot
// Watching instead of playing: spectating, or dead (the death cam, then following someone).
const observing = () => spectating() || !!me?.dead;
const remoteFx = new Map(); // id -> {flash, last, stride, speed, crouch}
const puffs = [];
const damageNumbers = [];
const bursts = []; // slop burst particles at confirmed hits (hitfx.js)
// Hits we took, for the vignette and the flinch: {at (fxClock s), dmg, p (attacker eye), a0}.
const hurtHits = [];
let fxClock = 0; // seconds, advanced by frame dt (so stepped test frames are exact)
// Our recent shots by command seq (client-predicted hit), matched with the server's "fired".
const shotLog = new Map();
// sv_showimpacts: per shot, what we saw (red) and what the server traced (blue), for 2 s.
const impacts = [];
const HITBOX_COLORS = { head: [1, 0.2, 0.2], body: [1, 0.85, 0.2], legs: [0.3, 0.8, 1], gun: [0.6, 0.6, 0.6] };
let items = []; // weapons lying on the map, from snapshots
let mapLo = [0, 0, 0], mapHi = [0, 0, 0]; // MapBounds of the map (WallTrace: its shell is never shot through)
let mapTree = null; // a BVH over the map's boxes (BoxTree: WallTraceIn, as the server traces a shot)
let clickView = null; // [yaw, pitch] at the last fire press, until its command takes it (subtick shots)
const announcer = createAnnouncer();
const music = createMusic();
const musicDir = createMusicDirector({ music });
let warmedUp = false;
function startAudio() {
  sfx.initAudio();
  if (!warmedUp) { warmedUp = true; voice.warmup(); }
}
// One AudioContext per page; browsers only start (or resume) it in a user
// gesture. Every gesture anywhere on the page does it, so audio comes back
// after any reload (new version, renderer restart: the page auto-rejoins
// without the Play button) or a suspension, whatever gets clicked first. On a
// phone a touch starts (touchstart) before it counts as a gesture: only its end
// (touchend, pointerup, click) lets a context run, so those resume it too; the
// first tap's start alone left it suspended until the next (tk_4483937f).
for (const ev of ["pointerdown", "keydown", "touchstart", "touchend", "pointerup", "click"]) {
  addEventListener(ev, () => { if (sfx.audioState() !== "running") startAudio(); }, { capture: true });
}
let serverCvars = {}; // mp_*/sv_* from the server, plus openAdmin

// Touch controls (phones, tablets: cl_touch; engine/touch.js, ui/touch.js): the
// pad's commands go in as the input's touch codes, its look as mouse counts.
const touchPad = createTouchPad({
  hold: (cmd, on) => input.touchHold(cmd, on),
  tap: (cmd) => input.touchTap(cmd),
  look: (dx, dy) => { const v = settings.get(); input.addLook(...lookCounts(dx, dy, v.touch_sensitivity, v.sensitivity * M_YAW)); },
  width: () => innerWidth,
  height: () => innerHeight,
  radius: () => Math.max(40, Math.min(innerWidth, innerHeight) * 0.16),
  drive: () => touchDrive,
  fireTap: () => settings.get().touch_fire_mode === "tap", // double-tap-hold on the look half fires
  now: () => performance.now(),
  // A weapon slot's long press dropped (the drop went as G's): a haptic tick and a word, if there was a gun to drop.
  onLong: (cmd) => {
    if (cmd !== "drop") return;
    const name = arsenal.cur !== "melee" && WEAPONS[arsenal.slots[arsenal.cur]?.id]?.name;
    if (!name) return;
    try { navigator.vibrate?.(30); } catch { /* not on iOS */ }
    hud.feed(`Dropped ${name}`);
  },
});
// Driving with the touch controls (docs/touch.md "Driving"): the steer mode
// (touch_steer) while we drive, else null; the tilt steering's calibration.
let touchDrive = null;
const tilt = createTilt();
const screenAngle = () => screen.orientation?.angle ?? globalThis.orientation ?? 0;
// Where the game runs (a tab, the installed app, iOS's), decided once at load: a fullscreen
// desktop tab matches the app's display-mode too (engine/screenmode.js launchedAs, tk_994759ba).
const session = (() => { try { return sessionStorage; } catch { return null; } })();
const detectLaunch = () => launchedAs({ search: location.search, storage: session, matchMedia: (q) => globalThis.matchMedia?.(q), nav: navigator, fullscreenElement: document.fullscreenElement });
let launched = detectLaunch();
// The start_url's mark out of the address (the session keeps it): a link copied from the app,
// or the app's page opened in the browser, is the plain one.
try {
  const u = new URL(location.href);
  if (u.searchParams.has(APP_PARAM)) { u.searchParams.delete(APP_PARAM); history.replaceState(history.state, "", u); }
} catch { /* no history here */ }
// Fullscreen and the orientation lock: a browser tab's own, or the installed app's manifest (engine/screenmode.js).
const screenMode = createScreenMode({
  installed: () => launched === "app",
  orientation: screen.orientation,
  fullscreen: { element: () => document.fullscreenElement, enter: () => input.enterFullscreen(), exit: () => document.exitFullscreen().catch(() => {}) },
});
// Every frame: in a car or out of it, the drive layer and the screen's lock follow.
function updateTouchDrive() {
  const mode = input.touch && me && me.car && !me.dead ? settings.get().touch_steer : null;
  if (mode === touchDrive) return;
  const was = touchDrive;
  touchDrive = mode;
  touchPad.reset(); // the layout swaps: nothing held carries over
  tilt.reset(); // calibrates on the next reading (boarding)
  hud.set({ drive: mode });
  document.body.classList.toggle("touch-drive", !!mode); // the HUD makes room for the pedals and the steering (style.css)
  // Seated: the screen keeps the landscape it has (tilting to steer must not turn it; Android
  // locks in fullscreen, the request is refused otherwise); out: the game's landscape again.
  // (The installed app: landscape again, never unlocked: screenmode.js.)
  if (mode && !was) screenMode.seated(true);
  else if (!mode && was) screenMode.seated(false);
}
// Gyro aiming (touch_gyro): the phone's turn while the touch controls have the screen.
// DeviceMotionEvent.interval is ms (older Safari: s); the screen's angle says which axis is yaw.
const gyro = createGyro(); // gyro aiming (touch_gyro): the phone's turn in the screen's current axes
addEventListener("devicemotion", (e) => {
  const v = settings.get();
  if (input.touch && touchDrive === "tilt") { // tilt steering: the phone's roll in the screen's plane, no gyro aiming
    const r = playing() && e.accelerationIncludingGravity ? tilt.sample(e.accelerationIncludingGravity, screenAngle()) : 0;
    touchPad.tilt(r);
    if (r !== hud.get().tiltSteer) hud.set({ tiltSteer: r }); // the wheel drawn turns
    return;
  }
  if (!input.touch || !playing() || !v.touch_gyro || !e.rotationRate) { gyro.reset(); return; } // in play, no menu up
  const iv = e.interval || 16, dt = iv > 0.5 ? iv / 1000 : iv;
  const [dx, dy] = gyro.sample(e.rotationRate, Math.min(dt, 0.1), screenAngle(), v.touch_gyro_sensitivity); // the screen's angle now: it may turn mid-game
  const k = 1 / (v.sensitivity * M_YAW); // degrees -> mouse counts
  input.addLook(dx * k, dy * k);
});
// iOS asks for motion access, from a tap only (the Options checkbox, PLAY).
function askGyro() {
  const D = globalThis.DeviceMotionEvent;
  if (!(settings.get().touch_gyro || settings.get().touch_steer === "tilt") || typeof D?.requestPermission !== "function") return;
  D.requestPermission().then((r) => { if (r !== "granted") hud.feed("Gyro aiming / tilt steering: motion access was refused (Settings → Safari → Motion & Orientation Access)"); }).catch(() => {});
}
const coarse = typeof matchMedia === "function" ? matchMedia("(pointer: coarse)") : null;
const touchWanted = () => { const v = settings.get().cl_touch; return v === "on" || (v === "auto" && !!coarse?.matches); };
function applyTouch() {
  const on = touchWanted();
  if (on === input.touch) return;
  input.setTouch(on);
  document.body.classList.toggle("touch", on);
  hud.set({ touch: on });
  if (on && wantPlay && hud.get().screen === "playing") input.lock(); // switched in play: the touch capture takes over
}

const hud = mountHud(document.getElementById("hud"), {
  touchPad,
  touchMenu() { input.unlock(); openMenu(); }, // the touch controls' ☰: the Esc menu
  touchTap(cmd) { input.touchTap(cmd); }, // a HUD element that is a touch button (the buy badge)
  // Options → Touch → EDIT LAYOUT: back in play with the layer in its editor (drag the buttons), DONE ends it.
  touchEdit() { hud.set({ touchEdit: true, screen: "playing" }); input.lock(); },
  touchEditDone() { hud.set({ touchEdit: false }); },
  askGyro() { askGyro(); }, // gyro aiming turned on (a tap: iOS may ask for motion access)

  play(name) {
    startAudio();
    if (input.touch) askGyro();
    // Leave the main menu whatever the lock does; without it the crosshair says "click to aim".
    hud.set({ screen: "playing" });
    startPlay(name); // may open team select at once (the observer socket is up): then no lock
    lockIn();
  },
  aim() { lockIn(); },
  replayFiles(files) { replayFiles(files); },
  replayList() { hud.set({ myRecordings: recorder.list() }); replayList(); },
  playRecording(i) { playRecording(i); },
  saveRecording(i) { saveRecording(i); },
  replayServerRound(match, ri) { replayServerRound(match, ri); },
  get replay() { return replayCtl; }, // the bar's buttons (defined below)
  crouchNotice(moveToC) { answerCrouchNotice(moveToC); },
  leave() { if (replay) stopReplay(); else leaveMatch(); },
  // EXIT (the installed app on Android, tk_c0a17029): out of the match the way Leave goes, then
  // the window closes; still here after EXIT_FALLBACK_MS (the platform wouldn't), a goodbye.
  exitApp() {
    if (replay) stopReplay(); else if (me || wantPlay) leaveMatch();
    try { window.close(); } catch { /* not allowed here */ }
    setTimeout(() => hud.set({ bye: true }), EXIT_FALLBACK_MS);
  },
  byeBack() { hud.set({ bye: false }); },
  // The connection-lost overlay's buttons.
  retryNow() { net.retryNow(); },
  teamMenu() { openTeamMenu(); },
  pickTeam(t) { joinTeam(t); hud.set({ teamMenu: false, screen: "playing" }); lockIn(); },
  closeTeamMenu() { hud.set({ teamMenu: false, overlayClosedAt: performance.now() }); },
  buy(item) { net.send({ t: "buy", item }); },
  buyAmmo(item) { buyAmmo(item); }, // the buy menu's ammo cards: = , and .
  closeBuyMenu() { closeBuyMenu(); },
  // The race garage's panel (ui/garage.js): its own state (preview, focus, hover), buys, leaving.
  garage: { set(ui) { hud.set({ garageUi: ui }); }, buy(item) { hud.set({ buyMsg: "", buyOk: "" }); net.send({ t: "buy", item }); }, close() { closeGarage(); }, guns() { garageGuns(); }, state: () => hud.get() },
  // Tickets mode's spawn screen: pick a spawn point ("auto") or a kit.
  deploy(pt) { deploy.choose(pt); if (lastSelf) deploy.sync(lastSelf); },
  kit(id) { if (deploy.setKit(id) && lastSelf) deploy.sync(lastSelf); },
  currentMap: () => map,
  say(text, team) { net.send({ t: "say", text, tm: !!team }); },
  closeChat() { hud.set({ chatOpen: false }); input.lock(); },
  radio(rid) { net.send({ t: "radio", rid }); },
  closeRadio() { hud.set({ radioOpen: false }); },
  // Back to the running match. Esc isn't user activation, so pointer lock may be
  // refused here; then the crosshair says "click to aim" until the next click.
  closeMenu() {
    hud.set({ screen: "playing" });
    input.lock();
  },
  // Maps screen: the catalog, then each preview as it renders.
  async maps() {
    try {
      await mapCatalog.refresh(); // custom maps come and go (--maps-dir)
      hud.set({ mapCards: await mapCatalog.cards() }); // the cards ask for their previews as they come into view
    } catch { hud.set({ mapCards: [] }); }
  },
  // A preview card scrolled into view (prio: lower first) / out of it.
  wantPreview(name, prio) {
    mapCatalog.want(name, prio);
    if (!hud.get().mapHolders || !(name in hud.get().mapHolders)) {
      mapCatalog.placeholder(name).then((url) => hud.set({ mapHolders: { ...hud.get().mapHolders, [name]: url } })).catch(() => {});
    }
  },
  dropPreview(name) { mapCatalog.drop(name); },
  // Picked with no connection at all (the server is down or restarting):
  // remembered and sent on the next welcome.
  changeLevel(name) {
    if (net.open) return con.exec(`changelevel ${name}`);
    hud.set({ pendingMap: name });
  },
  vote(name) { castVote(name); },
  // Server settings: one rcon cvar command (the server checks admin, applies and announces it).
  rcon(cmd, value) { net.send({ t: "rcon", cmd, args: [String(value)] }); },
  // The map names for the rotation checklist (no previews).
  async mapList() {
    if (hud.get().mapCards?.length) return;
    try { hud.set({ mapCards: await mapCatalog.cards() }); } catch { hud.set({ mapCards: [] }); }
  },
  loop: () => loop,
  latency: () => ({ lines: latencyReadout(), info: gfx.info(), requested: ctxFlags }),
  gfxInfo: () => ({ info: gfx.info(), requested: ctxFlags, backend: gfxBackend, wanted: gfxWanted, fallback: gfxStart.fallback, swapping: !!gfxSwap.busy }),
  // The connection-lost / stuck-loading overlay's reload: back into the match (the leave prompt is skipped).
  reloadPage() {
    try { sessionStorage.setItem("cs.rejoin", JSON.stringify({ name: hud.get().name, inGame: wantPlay })); } catch {}
    skipLeaveConfirm = true;
    location.reload();
  },
});

// Vote by map name or option number (1-3); false when there's no such option.
function castVote(v) {
  const vote = hud.get().vote;
  if (!vote || vote.done) return false;
  const name = vote.options[+v - 1] || v;
  if (!vote.options.includes(name)) return false;
  net.send({ t: "vote", map: name });
  return true;
}

// The menus' EXIT: only where it can close the window (the installed app on Android; screenmode.js exitKind).
const exitNow = () => exitKind(launched);
hud.set({ exit: exitNow() });
// The test API's fakeInstalled: where the game runs, decided again as at load.
const relaunch = () => { launched = detectLaunch(); return launched; };

// Capture the mouse, first going fullscreen with keyboard lock if that option is on.
let warnedNoKbLock = false;
// Pointer lock is requested first, synchronously inside the click: requestFullscreen
// consumes the click's user activation, so asking for the lock after it (as we
// used to) was refused on the first Play and bounced back to the menu.
let lockingUntil = 0; // the fullscreen switch may drop the lock briefly; don't treat that as Esc
// Without keyboard lock (Firefox, Safari) Ctrl+W, T and N belong to the browser
// even in fullscreen, so crouch-walking on Ctrl closes the tab (it asks first).
// Entering play there with crouch on Ctrl asks once: move crouch to C, or keep
// Ctrl (remembered in this browser). The buttons' click captures the mouse.
const KEEP_CTRL = "cs.keepCtrlCrouch";
const kbLockMissing = () => testCtl.noKbLock ?? !hasKeyboardLock();
function crouchNoticeDue() {
  let kept = false;
  try { kept = localStorage.getItem(KEEP_CTRL) === "1"; } catch { /* private window: ask again next time */ }
  return !input.touch && !menuWantsCursor(hud.get()) && needsCrouchNotice({ kbLock: !kbLockMissing(), duckKey: keyFor("+duck"), kept: kept || crouchNoticeAnswered });
}
let crouchNoticeAnswered = false;
function answerCrouchNotice(moveToC) {
  crouchNoticeAnswered = true;
  if (moveToC) settings.set({ binds: bindKey(settings.get().binds, "KeyC", "+duck").binds });
  else try { localStorage.setItem(KEEP_CTRL, "1"); } catch { /* this page only */ }
  hud.set({ crouchNotice: false });
  lockIn();
}
function lockIn() {
  if (crouchNoticeDue()) { hud.set({ crouchNotice: true }); return; }
  input.lock();
  const going = screenMode.play({ touch: input.touch, wantFullscreen: settings.get().cl_fullscreen }); // the installed app: the manifest's fullscreen and landscape (screenmode.js)
  if (!going) return;
  lockingUntil = performance.now() + 1500;
  going.then(({ kbLock: ok }) => {
    if (input.touch) return;
    if (!ok && !warnedNoKbLock) {
      warnedNoKbLock = true;
      hud.feed(`No fullscreen keyboard lock: Ctrl+W asks before leaving${/^Control/.test(keyFor("+duck")) ? " (Options → Controls: crouch on another key)" : ""}`);
    }
  }).finally(() => input.lock()); // fullscreen documents may lock without a fresh gesture
}
document.addEventListener("fullscreenchange", () => { if (wantPlay && hud.get().screen === "playing") input.lock(); });
// F11 in a desktop tab (tk_994759ba; screenmode.js fullscreenKey): in our fullscreen the Keyboard
// Lock gives the page every key, F11 too, so the browser's F11 never ran. The game toggles the
// document's fullscreen (LEAVE can leave it) and play goes on (the pointer stays or comes back
// as when Play entered it); elsewhere the browser's own F11.
let relockUntil = 0;
addEventListener("keydown", (e) => { if (e.code === "Escape") lockingUntil = relockUntil = 0; }, true); // Esc lets the mouse go: the menu, as always
input.onFullscreenKey = () => {
  const what = fullscreenKey({
    installed: screenMode.installed(), touch: input.touch, element: !!document.fullscreenElement,
    playing: wantPlay && hud.get().screen === "playing",
    browserFullscreen: !!globalThis.matchMedia?.("(display-mode: fullscreen)")?.matches,
  });
  if (!what) return false;
  lockingUntil = relockUntil = performance.now() + 1500; // the switch drops the pointer lock: not Esc, take it again
  if (what === "exit") document.exitFullscreen().catch(() => {});
  else input.enterFullscreen().finally(() => input.lock());
  return true;
};

// Closing, reloading or navigating away always asks first, on every screen, for
// the page's whole life (Ctrl+W in a window can't be blocked any other way).
// Only the auto-reload skips it. Browsers show the prompt only after sticky user
// activation (a click or key press in this document), so a fresh page, including
// one just auto-reloaded, is unprotected until the first click; the PLAY / click
// to aim click is that first interaction.
let skipLeaveConfirm = false;
addEventListener("beforeunload", (e) => {
  if (skipLeaveConfirm) return;
  e.preventDefault(); // Firefox
  e.returnValue = ""; // Chrome
});

// Join the match: say hello on the observer socket the menus already hold
// (or connect, if it isn't up), which makes us a player (team select next).
function startPlay(name) {
  const joining = !wantPlay;
  wantPlay = true;
  if (!net.open) return net.connect(name);
  net.hello(name);
  if (joining && me && spectating()) openTeamMenu();
}

// In the menus the client stays connected as a hidden observer (no hello:
// the server leaves it out of snapshots, teams and rounds), so the Maps
// screen's changelevel, the current map and the admin state work before PLAY.
function observeFromMenu() {
  if (!wantPlay && !net.open) net.connect(hud.get().name || "slopper", false);
}

// observe: back to a hidden observer (the menus' Leave); false = off the
// server entirely (console disconnect, a kick).
function leaveMatch(observe = true) {
  wantPlay = false;
  net.disconnect();
  screenMode.leave(); // a tab's fullscreen; the installed app's stays the manifest's
  input.unlock();
  me = null; myId = 0;
  hud.set({ screen: "menu", connected: false, players: [] });
  if (observe) observeFromMenu(); // the menus still reach the server
}

// ---- replays (docs/replays.md): a recorded round, played through the game's own handler ----
// A replay leaves the server (the menus' observer socket too) and plays as a
// spectator would see the round: the observer cameras, HUD, kill feed and
// sounds, with the remotes drawn at the replay's playhead. list: the rounds to
// step through with prev/next, [{name, load: () => Promise<bytes of .cstv.gz>}].
async function playReplay(list, index = 0) {
  const entry = list[index];
  if (!entry) return false;
  let rep;
  try {
    const { bytes, complete } = await gunzip(await entry.load());
    rep = readReplay(bytes);
    rep.complete = rep.complete && complete;
    if (!rep.snaps.length) throw new Error("no snapshots in it (the round had just started)");
  } catch (e) {
    const why = `${entry.name}: ${e.message || e}`;
    hud.set({ replayError: why });
    con.print(`replay ${why}`, "warn");
    return false;
  }
  if (!replay) { // from the menus or a match: off the server for the replay
    wantPlay = false;
    net.disconnect();
  }
  replay = { list, index, player: null, key: "" };
  myId = -1; myTeam = SPECTATOR; spawnSeq = 0; myCorpse = null; lastRound = null;
  me = newBody([0, 0, 0]);
  loadMap(rep.header.map);
  simDt = 1 / (rep.header.simHz || 100); simAcc = 0;
  const notes = replayNotes(rep.header, { complete: rep.complete, schemaHash: NET_SCHEMA_HASH, clientVersion });
  replay.player = createReplayer(rep, { deliver: onServerMsg, reset: replayReset });
  remotes.setPlayhead(replay.player.tick);
  observer.reset();
  if (rep.header.pov) { observer.setMode("first"); observer.target = rep.header.pov; } // a client's recording: through its player's eyes
  const names = new Map((rep.header.players || []).map((p) => [p.id, p]));
  const p = replay.player, span = Math.max(1, p.last - p.first);
  replay.marks = p.markers().map((m) => ({ ...m, at: (m.tick - p.first) / span,
    kname: names.get(m.k)?.name ?? "", vname: names.get(m.v)?.name ?? "", kteam: names.get(m.k)?.team ?? "", vteam: names.get(m.v)?.team ?? "" }));
  hud.set({ screen: "playing", myId, myTeam, map: map.name, players: [], teamMenu: false, buyMenu: false, scoreboard: false, replayError: null,
    replayMarks: replay.marks, replayNotes: notes, replay: replayView() });
  for (const n of notes) hud.feed(n);
  con.print(`replay ${roundLabel(rep.header)} (${entry.name})${notes.length ? ": " + notes.join("; ") : ""}`, "dim");
  return true;
}
// What the HUD shows from the round being watched: gone on a seek (the
// snapshots and events bring back what applies) and when the replay ends.
const ROUND_HUD = { feed: [], roundEnd: null, dmgReport: null, halftime: null, matchEnd: null, shout: null, subtitle: null, work: null };
// A seek: the world is rebuilt from the snapshots before the target.
function replayReset() {
  lastSnapTick = testCtl.snapTick = -1; lastRound = null;
  remotes.clear(); cars.clear(); boats.clear(); known.clear();
  bursts.length = 0; damageNumbers.length = 0; impacts.length = 0; items = [];
  hud.set(ROUND_HUD);
}
function stopReplay(toMenu = true) {
  if (!replay) return;
  replay = null;
  remotes.setPlayhead(null); remotes.clear(); cars.clear(); boats.clear(); known.clear();
  me = null; myId = 0; myTeam = ""; lastSnapTick = testCtl.snapTick = -1;
  if (input.locked) input.unlock();
  hud.set({ ...ROUND_HUD, replay: null, replayMarks: null, replayNotes: null, players: [], observe: null, ...(toMenu ? { screen: "menu" } : {}) });
  if (toMenu) observeFromMenu(); // back to the server for the menus
}
// The bar's state (hud ReplayBar): time, speed, paused, which round of the list.
function replayView() {
  const p = replay.player;
  return { label: roundLabel(p.header), name: replay.list[replay.index].name, index: replay.index, count: replay.list.length,
    t: p.time, len: p.length, speed: p.speed, paused: p.paused, ended: p.ended, cam: observer.mode };
}
// Per frame: run the playhead, draw there, and refresh the bar (10 Hz of its clock).
function tickReplay(dt) {
  const p = replay.player;
  p.update(dt);
  remotes.setPlayhead(p.tick);
  if (p.paused && lastRound) rounds.ingest(lastRound, performance.now()); // the round clock holds too
  const v = replayView(), key = `${Math.floor(v.t * 10)}|${v.speed}|${v.paused}|${v.index}|${v.cam}|${v.ended}`;
  if (key !== replay.key) { replay.key = key; hud.set({ replay: v }); }
}
// The bar's buttons, the replay keys and the console's replay command.
const replayCtl = {
  pause() { replay?.player.togglePause(); },
  seek(frac) { if (replay) { const p = replay.player; p.seek(p.first + frac * (p.last - p.first)); } },
  skip(s) { replay?.player.skip(s); },
  speed(dir) { replay?.player.stepSpeed(dir); },
  round(dir) { if (replay && replay.list[replay.index + dir]) playReplay(replay.list, replay.index + dir); },
  cam() { observer.cycleMode(); },
  next(dir) { const ps = remotes.sample(performance.now()); dir > 0 ? observer.next(ps) : observer.prev(ps); },
  stop() { stopReplay(); },
};
// Files dropped on the page or picked in the Replays screen, in name order
// (a match's rounds: round-01, round-02, ...).
function replayFiles(files) {
  const list = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
    .map((f) => ({ name: f.name, load: async () => new Uint8Array(await f.arrayBuffer()) }));
  if (list.length) { startAudio(); playReplay(list, 0); }
}
addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) e.preventDefault(); });
addEventListener("drop", (e) => {
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  replayFiles(e.dataTransfer.files);
});
// The server's recorded rounds (/replays.json, docs/replays.md): matches,
// newest first, each with its rounds. tv_access admin: our admin token.
let tvToken = "";
const withToken = (url) => (tvToken ? `${url}${url.includes("?") ? "&" : "?"}token=${encodeURIComponent(tvToken)}` : url);
async function replayList() {
  hud.set({ replayMatches: null, replayListError: null });
  try {
    const r = await fetch(withToken("/replays.json"), { cache: "no-store" });
    if (r.status === 401 || r.status === 403) throw new Error("this server's replays are for admins (admin_login in the console)");
    if (r.status === 404) throw new Error("this server records no replays");
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    hud.set({ replayMatches: (await r.json()).matches || [] });
  } catch (e) {
    hud.set({ replayMatches: [], replayListError: e.message || String(e) });
  }
}
// Play round ri of a listed match; prev/next step through its other rounds.
function replayServerRound(match, ri) {
  startAudio();
  playReplay(match.rounds.map((r) => replayURL(withToken(r.url), `${match.map} ${match.id} round ${r.round}${r.live ? " (live)" : ""}`)), ri);
}
// From a URL (the console's replay open, the server's list).
const replayURL = (url, name = decodeURIComponent(url.split("?")[0].split("/").pop() || url)) => ({ name, load: async () => {
  const r = await fetch(url, { cache: "no-store" }); // a live round grows: always the newest
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return new Uint8Array(await r.arrayBuffer());
} });
// The replay keys (fixed, not binds: they only mean something in a replay).
const REPLAY_KEYS = { KeyP: () => replayCtl.pause(), ArrowLeft: () => replayCtl.skip(-5), ArrowRight: () => replayCtl.skip(5),
  ArrowUp: () => replayCtl.speed(1), ArrowDown: () => replayCtl.speed(-1), PageUp: () => replayCtl.round(-1), PageDown: () => replayCtl.round(1),
  Home: () => replayCtl.seek(0), End: () => replayCtl.seek(1) };

// Every message from the server, and in a replay from the file (replayer.js):
// the same handler, so a replay draws exactly what a spectator saw.
function onServerMsg(m) {
  const now = performance.now();
  switch (m.t) {
    case "open": hud.set({ connected: true }); con.print(`connected to ${location.host}`, "dim"); break;
    case "close":
      hud.set({ connected: false, admin: false }); // admin_login lasts one connection; the next cvars message says again
      if (replay) break; // the socket a replay closed: the replay's world stays
      con.print("connection lost", "warn");
      remotes.clear(); cars.clear(); boats.clear(); known.clear();
      break;
    case "welcome":
      lastSnapTick = testCtl.snapTick = -1; lastAck = -1; // a new connection (maybe a restarted server): ticks start over
      if (checkBuild(m)) return;
      myId = m.id; myColor = m.color; myTeam = m.team; spawnSeq = 0;
      loadMap(m.map);
      me = newBody(m.spawn);
      me.yaw = Math.atan2(m.spawn[0], m.spawn[2]); // face the middle
      if (m.simHz > 0) simDt = 1 / m.simHz;
      simAcc = 0; vmCur = vmPrev = null; snapView();
      hud.set({ myId, myColor, myTeam, map: map.name });
      con.print(`map ${map.name}, you are #${myId}`, "dim");
      { const pm = hud.get().pendingMap; if (pm) { hud.set({ pendingMap: null }); if (pm !== map.name) con.exec(`changelevel ${pm}`); } }
      if (spectating() && wantPlay) openTeamMenu(); // the team-select screen on join
      break;
    case "inv":
      arsenal.setInv(m.inv);
      break;
    case "snap": {
      // Snapshots are full state: an older one than we have is just dropped.
      if (m.tick !== undefined) { if (m.tick <= lastSnapTick) break; lastSnapTick = testCtl.snapTick = m.tick; } // snapTick: lockstep cases wait for it
      // A pose snapshot (two of every three): the players' poses and our own
      // full state only; everyone's status, items and the round come with the full ones.
      if (m.pose) m.players = unpackPoses(m.players);
      else {
        if (m.round?.ph === "live" && lastRound?.ph === "freeze" && hud.get().garageOpen) closeGarage(); // GO pulls you out of the garage (open it again for a pit stop)
        lastRound = m.round;
        for (const p of m.players || []) if (p.name !== undefined) playerNames[p.id] = p.name; // the loading screen's "waiting for"
        if (m.round?.load && map && map.name !== m.round.load.map) askMap(); // a load of a map we don't have (its {t:"map"} went missing)
        if (m.round?.load) updateLoad(); // our progress goes back at once, not on the next frame
      }
      link.snap(linkNow());
      prof.begin("remotes"); remotes.ingest(m, myId, now); prof.end();
      predictor.setPeers(peersFrom(m.players, myId, serverCvars.mp_solid_players !== "0"));
      netDebug.snap(m, performance.now());
      if (m.me && (m.me.mr || 0) !== mapRev) askMap(); // the map was edited past what we have (a lost mapdelta)
      if (m.me && me && !spectating()) { // the server's word on our own body
        testCtl.lastMe = m.me;
        if (m.me.ack !== undefined) lastAck = m.me.ack;
        prof.begin("reconcile");
        if (!m.pose) predictor.setBoats(m.boats || []); // to land on (localsim moveCmd)
        if (!m.pose) { cars.ingest(m.cars, now, m.tick); predictor.setCars(cars.discs(m.me.car || 0)); } // the other cars, to bump into (localsim moveCmd)
        predictor.reconcile(me, m.me, simDt, { watch: !observing() && !(m.me.ride && m.me.seat) }); // a passenger (seated or on the deck) is on the drawn boat (render): nothing to watch
        // A weapon correction can change the replayed commands' speed (the drink): replay the body again.
        if (m.me.w && reconcileWeapons(m.me.ack, m.me.w)) predictor.reconcile(me, m.me, simDt, { watch: !observing() && !(m.me.ride && m.me.seat), replay: true }); // the commands' speeds changed: replay them
        prof.end();
        me.dead = !!m.me.dead;
        if (m.me.hp !== hud.get().hp) hud.set({ hp: m.me.hp });
        if (m.me.team !== undefined && m.me.team !== myTeam) { myTeam = m.me.team; hud.set({ myTeam }); }
        if (m.me.money !== undefined && m.me.money !== hud.get().money) hud.set({ money: m.me.money });
        { // the race shop (ui/carshop.js): on a race map, our garage and the car we sit in
          const raceShop = lastRound?.mode === "race", garage = m.me.gar || null, carType = me.carType || "", hs = hud.get();
          const garageMap = !garageWhy(), pit = !!m.me.pit; // B / H open the garage here (any time, anywhere); in the pit stop now
          if (raceShop !== hs.raceShop || carType !== hs.carType || JSON.stringify(garage) !== JSON.stringify(hs.garage) || garageMap !== hs.garageMap || pit !== hs.pit) hud.set({ raceShop, garage, carType, garageMap, pit });
        }
        const gear = { armor: m.me.armor || 0, helmet: !!m.me.helmet, kit: !!m.me.kit, shades: !!m.me.shades, boots: !!m.me.bt, boost: Math.ceil((m.me.w?.bo || 0) / 100), canBuy: !!m.me.buy, warmup: !lastRound || lastRound.ph === "warmup" };
        const hs = hud.get();
        if (gear.armor !== hs.armor || gear.helmet !== hs.helmet || gear.kit !== hs.kit || gear.shades !== hs.shades || gear.boots !== hs.boots || gear.boost !== hs.boost || gear.canBuy !== hs.canBuy || gear.warmup !== hs.warmup) hud.set(gear);
        if (!gear.canBuy && hs.buyMenu && !hs.garageGuns) closeBuyMenu(); // left the zone or buy time ran out
        if ((hs.garageOpen || hs.garageGuns) && garageWhy()) { hud.set({ garageGuns: false }); closeBuyMenu(); closeGarage(); } // a team switch, another map: out of the garage
        pitSync(m.me.ps || 0);
        nades.flashed(m.me.fl || 0, m.me.fld || 0, now);
        lastSelf = m.me;
        if (lastRound?.mode === "tickets") deploy.sync(m.me); // our spawn / kit choice, until the server shows it
      }
      if (m.pose) break;
      items = m.items || [];
      nades.ingest(m.nades, now, m.tick != null ? m.tick * simDt : undefined);
      boats.ingest(m.boats, now, m.tick);
      cars.ingest(m.cars, now, m.tick);
      segfault.noteCars(m.cars, now); // who drove what: a driver's fall takes the car with them
      carGear.ingest(m.gear, now, m.tick != null ? m.tick * simDt : undefined);
      spot = new Set(m.spot || []);
      if (m.round) rounds.ingest(m.round, now);
      if (m.round?.lim !== undefined && m.round.lim !== hud.get().teamLimit) hud.set({ teamLimit: m.round.lim }); // mp_limitteams in force: the team menu's rule
      const ids = new Set();
      for (const p of m.players) {
        if (p.id === myId) continue;
        ids.add(p.id);
        const k = known.get(p.id);
        if (!k && replay) { /* a replay: who plays is in the bar; no join line per seek */ }
        else if (!k) { hud.feed(p.team === SPECTATOR || !p.team ? `${p.name} slid into the server` : joinedText(p.name, p.team)); sfx.honk(); }
        else if (k.team !== p.team && !replay) hud.feed(joinedText(p.name, p.team));
        known.set(p.id, { name: p.name, team: p.team });
      }
      for (const [id, k] of known) if (!ids.has(id)) { known.delete(id); if (!replay) hud.feed(`${k.name} rage-quit`); }
      roster = m.players; // the first-class seat's name (ships.js signValues)
      const players = hudPlayers(m.players, myId); // id order: the HUD re-renders only when a row changes
      if (JSON.stringify(players) !== JSON.stringify(hud.get().players)) hud.set({ players });
      const mine = m.players.find((p) => p.id === myId);
      myCorpse = mine?.dead && mine.dk ? { id: myId, team: mine.team, color: mine.color, p: mine.p, yaw: mine.yaw, dk: mine.dk, fy: mine.fy || 0, dv: !!mine.dv, db: !!mine.db } : null;
      if (mine && (!!mine.dead !== !!hud.get().myDead || (mine.k || 0) !== hud.get().myK || (mine.d || 0) !== hud.get().myD || (mine.a || 0) !== hud.get().myA || (mine.sp || 0) !== hud.get().mySp)) {
        hud.set({ myDead: !!mine.dead, myK: mine.k || 0, myD: mine.d || 0, myA: mine.a || 0, mySp: mine.sp || 0 });
      }
      break;
    }
    case "hit": { // server-confirmed hit: sound, slop burst, console line (never on a prediction); no hit marker
      testCtl.lastHit = m;
      const head = m.part === "head";
      if (!replay) (head ? sfx.hitHead : m.ar ? sfx.hitArmor : sfx.hitBody)(); // a replay's hits are everyone's: no hit sound
      const vteam = known.get(m.id)?.team;
      const from = me && !spectating() ? eyePos() : m.at.map((v, k) => v - [0, 0, 1][k]);
      bursts.push(...slopBurst(hitSeed(m.id, m.at), m.at, m.at.map((v, k) => v - from[k]), teamInfo(vteam)?.rgb ?? [0.8, 0.8, 0.8], { head }));
      if (bursts.length > 240) bursts.splice(0, bursts.length - 240);
      if (settings.get().cl_damage_numbers) damageNumbers.push({ at: m.at, text: `${m.dmg}`, part: m.part, life: 1.2 });
      { const w = WEAPONS[m.w];
        if (w?.hitGlyph) damageNumbers.push({ at: [m.at[0], m.at[1] + 0.35, m.at[2]], text: w.hitGlyph, part: "glyph", life: 0.9 });
        if (w?.hitText) damageNumbers.push({ at: [m.at[0], m.at[1] + 0.6, m.at[2]], text: w.hitText, part: "review", life: 1.6 }); }
      if (!replay) con.print(`hit ${m.name}: ${m.part} for ${m.dmg}`, "dim");
      break;
    }
    case "notice":
      hud.feed(m.text);
      break;
    case "kicked":
      leaveMatch(false);
      hud.feed("You were kicked by an admin.");
      break;
    case "chat": // someone said something (an event: losing one loses a line, nothing else)
      addChat({ ...m, key: Math.random(), at: performance.now() });
      con.print(`${chatPrefix(m)}${m.name}: ${m.text}`);
      break;
    case "radio": { // a teammate's callout: say it in the radio voice, log it
      const r = voice.RADIO_BY_ID[m.id];
      if (!r) break;
      addChat({ name: m.name, team: myTeam, text: r.text, radio: true, key: Math.random(), at: performance.now() });
      voice.sayPhonemes(r.ph, "radio");
      hud.set({ radioPing: { p: m.p, at: performance.now(), from: m.from } });
      break;
    }
    case "bought": // the server's answer to a buy (the state itself is in the snapshots)
      hud.set({ buyMsg: m.ok ? "" : m.why, buyOk: m.ok ? m.item : "" }); // a line in the menu: bought X / why not
      if (!m.ok) sfx.click?.();
      break;
    case "money": // a reward or penalty, with the reason (the total rides in every snapshot)
      hud.set({ money: m.total, moneyPop: { d: m.d, why: m.why, at: performance.now() } });
      con.print(`${m.d > 0 ? "+" : "−"}$${Math.abs(m.d)} ${m.why}`, "dim");
      break;
    case "fired": // what the server made of one of our shots (cl_netdebug, cl_debug_shots)
      netDebug.fired(m, performance.now());
      if (settings.get().cl_debug_shots) {
        const c = shotLog.get(m.s)?.hit;
        con.print(`shot #${m.s}  client: ${c ? `${c.region} (${c.name}) t=${c.t.toFixed(2)}` : "miss"}  server: ${m.r || "?"}`, c && !String(m.r).includes(c.region) ? "warn" : "dim");
      }
      break;
    case "impacts": // sv_showimpacts: the poses the server traced our shot against (blue)
      testCtl.lastImpacts = m;
      impacts.push({ life: 2, color: [0.3, 0.55, 1], end: m.end, poses: m.poses.map((r) => ({ p: r.p, yaw: r.yaw, pitch: r.pitch, crouch: !!r.c, team: r.team, id: r.id, gait: gaitFromWire(r.g), t: r.t, q: r.q || null })) });
      if (impacts.length > 12) impacts.shift();
      break;
    case "sync": // test harness (lockstep cases): everything sent before this has arrived
      testCtl.sync = m.n;
      break;
    case "help": // rcon help: structured rows
      con.printSections(m.sections);
      break;
    case "print": // server text for the console only (rcon output, motd)
      con.print(m.text);
      break;
    case "cvars": // server cvars (admin-set); sv_gravity etc. apply with the authoritative sim
      serverCvars = { ...m.cvars, openAdmin: m.openAdmin };
      tvToken = m.tvToken || ""; // replay downloads under tv_access admin (the Replays screen)
      applySpeeds(serverCvars); // weapon_speed_<id>: the same move speeds the server runs (prediction stays exact)
      applyRules();
      // admin: this player may change them (the menu's Server settings); help comes with it
      hud.set({ openAdmin: !!m.openAdmin, admin: !!m.admin, cvars: m.cvars, cvarHelp: m.help ?? null });
      break;
    case "map": // changelevel (and the map editor's new/clone)
      if (m.map?.name !== map?.name && hud.get().vote) hud.set({ vote: null }); // a vote (its result too) is this map's: never shown on the next
      hud.set({ roundEnd: null, dmgReport: null, halftime: null, matchEnd: null }); // a load (the same map again too) ends the round: its banner went with it ("ARTISANS WIN!" stayed up until a round started)
      if (m.map?.name !== map?.name && menuClosesOnMapChange(hud.get(), wantPlay)) hud.set({ screen: "playing" });
      loadMap(m.map);
      mapRev = 0;
      break;
    case "mapdelta": // the map editor: one edit as patches on the map (internal/game mapedit.go)
      if (!map || m.rev !== mapRev + 1) { askMap(); break; } // one went missing: the whole map
      try { applyPatches(map, m.patch); } catch (e) { console.warn("mapdelta", e); askMap(); break; }
      mapRev = m.rev;
      loadMap(map, { edit: true });
      editor.mapChanged();
      break;
    case "mapsync": // the whole map at its edit revision (we asked: mapget)
      if (m.map?.name !== map?.name && menuClosesOnMapChange(hud.get(), wantPlay)) hud.set({ screen: "playing" });
      loadMap(m.map, { edit: map?.name === m.map?.name }); // another map: a load whose {t:"map"} we missed

      mapRev = m.rev;
      editor.mapChanged();
      break;
    case "editors": // the map editors' presence (internal/game mapedit.go): drawn by the editor
      editor.setEditors(m.list, myId);
      break;
    case "mapvote": // end-of-match map vote: options + live counts, then the winner
      if (m.done) { // decided: the cards close, the result shows until the winner loads ("map": gone with this map)
        hud.set({ vote: { ...(hud.get().vote || { options: [m.winner] }), votes: m.votes, done: true, winner: m.winner } });
      } else {
        if (!hud.get().vote || hud.get().vote.done) con.print(`map vote: ${m.options.map((o, i) => `${i + 1} ${o}`).join(" · ")} (F1-F3 or vote <n>)`);
        hud.set({ vote: { options: m.options, votes: m.votes, mine: m.mine || "", endsAt: performance.now() + m.endsIn * 1000 } });
        m.options.forEach((o, i) => mapCatalog.want(o, i - 3)); // the vote's cards go first (and stay wanted after it)
      }
      break;
    case "spawn": { // (re)spawn after a death or a team switch; spectators get no body
      const switched = m.team !== undefined && m.team !== myTeam;
      if (m.team !== undefined) myTeam = m.team;
      if (m.sp !== undefined) spawnSeq = m.sp;
      if (me && !spectating()) { me.pos = nums(m.p); me.vel = new Float64Array(3); me.onGround = true; me.grav = 0; roll.snap(0); // = the server respawn (a new body stands in the world's gravity)
         me.yaw = m.yaw ?? Math.atan2(m.p[0], m.p[2]); me.dead = false; predictor.reset(); predictor.setTickBase(m.tb); arsenal.respawned(); prevButtons = 0; snapView(); }
      hud.set({ myTeam, ...(m.hp !== undefined && !spectating() ? { hp: m.hp } : {}) });
      observer.reset(); // alive again (or a fresh spectator): no death cam
      if (switched) hud.feed(joinedText(hud.get().name, myTeam));
      break;
    }
    case "setpos": // admin setpos moved us after command m.ack (= server setPos)
      if (me && !spectating() && !me.dead) { me.yaw = m.yaw; predictor.moved(me, m, simDt); snapView(); }
      break;
    case "teamfull": // the server refused: that side is at the map's cap (m.cap per team), or would be more than mp_limitteams (m.limit) players bigger
      if (!m.team) hud.feed(`Both sides are full: ${m.map} has room for ${m.cap} per team. Spectate until a slot opens.`);
      else if (m.cap) hud.feed(`The ${teamInfo(m.team)?.name ?? m.team} are full: ${m.map} has room for ${m.cap} per team.`);
      else hud.feed(`The ${teamInfo(m.team)?.name ?? m.team} would be more than ${m.limit ?? hud.get().teamLimit ?? 1} bigger than the other side (Team limit). Pick that one${hud.get().admin ? ", or lift it in Server settings: Team limit 0" : ""}.`);
      openTeamMenu();
      break;
    case "hurt": // the server damaged us (optional event: HP itself is in every snapshot)
      hud.set({ hp: m.hp });
      (m.ar ? sfx.hurtArmor : sfx.hurtFlesh)();
      if (m.fp) dmgFrom.push({ p: m.fp, at: performance.now(), dmg: m.dmg });
      if (me && !spectating()) { // the red edge from that side + a view-only flinch
        hurtHits.push({ at: fxClock, dmg: m.dmg, p: m.fp, a0: m.fp ? relAngle(me.pos, me.yaw, m.fp) : Math.PI });
        if (hurtHits.length > 8) hurtHits.shift();
      }
      break;
    case "kill": { // kill feed; real kills drive the announcer
      const nameOf = (id) => (id === 0 ? "" : id === myId ? hud.get().name : known.get(id)?.name ?? `#${id}`); // 0: the world (a blast)
      const teamOf = (id) => (id === myId ? myTeam : known.get(id)?.team);
      const pit = map?.pits?.find((z) => z.name === m.w); // a deadly volume (Map.Pits): he_merge_hell's main
      const wname = WEAPONS[m.w]?.name ?? (m.w === "bigdiff" ? "The Big Diff" : m.w === "crush" ? "crushed" : pit ? `merged into ${pit.name}` : m.w);
      hud.feed(`${m.k ? nameOf(m.k) + " " : ""}[${wname}${m.ns ? " noscope" : ""}${m.pn ? " penetrated" : ""}${m.hs ? " ✚head" : ""}] ${nameOf(m.v)}`, {
        killer: nameOf(m.k), victim: nameOf(m.v), kteam: teamOf(m.k), vteam: teamOf(m.v),
        weapon: m.w, wname, hs: !!m.hs, ns: !!m.ns, pn: !!m.pn, mine: m.k === myId || m.v === myId,
      });
      if (m.v === myId && me) {
        me.dead = true; hud.set({ hp: 0 });
        // Death cam: freeze on the killer, then follow a teammate until the respawn.
        // A fall (a pit): from back and above, looking at the blast (segfault.js), not from inside it.
        const fall = pit ? fallCam(me.pos, me.yaw) : null;
        observer.died({ killer: m.k === myId ? 0 : m.k, eye: fall?.eye ?? eyePos(), yaw: me.yaw, pitch: fall?.pitch ?? me.pitch, weapon: m.w, team: myTeam });
      }
      if (m.v === myId) { announcer.onDeath(); hurtHits.length = 0; } // ends the spree; no red edge on the death cam
      if (m.k === myId && m.v !== myId) sfx.killConfirm(!!m.hs); // our kill, confirmed
      if (m.k === myId && m.v !== myId && teamOf(m.v) !== myTeam) { // a team kill is no streak
        announcer.onKill({ headshot: !!m.hs });
        musicDir.kill({ multi: announcer.state.multi, headshot: !!m.hs });
      }
      break;
    }
    case "nade": // grenade events: throw, bounce, he, flash, smoke (the grenades themselves ride in snapshots)
      nades.event(m, performance.now());
      break;
    case "carhit": // our shot, item or ram hurt a car (its HP is in the snapshot)
      if (TEST) testCtl.lastCarHit = m; // testapi shootPassingCar: our hit, not another's
      if (!replay) { sfx.hitArmor(); con.print(`hit car ${m.car}: ${m.dmg} (${m.hp} left)`, "dim"); }
      break;
    case "segfault": // a blast where nothing died (a parkour fall, out of the world); a death's comes from the state (db)
      segfault.event(m);
      break;
    case "car": // car events: beam, fire, boom, wreck, ram, slip, pickup (the shots and drops ride in snapshots: "gear")
      carGear.event(m);
      if (m.ev === "pickup" && m.by === myId && !replay) { // ours: the caller names it, the feed says what it did
        voice.say(`pu_${m.k}`);
        hud.feed(m.via === "flag" ? `Feature Flag: ${PICKUP_NAMES[m.k] || m.k}` : PICKUP_NAMES[m.k] || m.k);
      }
      break;
    case "dmgreport": { // end of round: our damage given/taken per opponent (optional, like CS's console report)
      const rows = m.rows || [];
      hud.set({ dmgReport: rows.length ? rows : null });
      con.print(`---------- Round ${m.n}: damage ----------`, "dim");
      const hits = (n) => `${n} hit${n === 1 ? "" : "s"}`;
      for (const r of rows) {
        if (r.gh) con.print(`Damage Given to "${r.name}" - ${r.g} in ${hits(r.gh)}`);
        if (r.th) con.print(`Damage Taken from "${r.name}" - ${r.t} in ${hits(r.th)}`);
      }
      if (!rows.length) con.print("No damage given or taken.", "dim");
      break;
    }
    case "round": // round events: start, live, pickup, dropped, planted, defused, exploded, end, warmup, halftime, swap, matchend
      if (m.ev === "swap") { // halftime: everyone changes sides at once; no "joined the ..." line per player
        const other = { vibe: "artisan", artisan: "vibe" };
        for (const k of known.values()) if (other[k.team]) k.team = other[k.team];
        if (other[myTeam]) { myTeam = other[myTeam]; hud.set({ myTeam }); } // our own respawn on the other side isn't a "joined" either
      }
      rounds.event(m, performance.now());
      break;
    case "point": // a capture point neutralised or captured (tickets.go; optional): HR's PA on cq_moonshot
      if (map?.departures?.length) for (const id of crew.point(m, myTeam)) voice.say(id);
      break;
    case "ticket": // a "tickets please" gate scanned a respawn ticket (tickets.go tickGates): ours gets the conductor
      if (m.id === myId) { voice.say("tickets_please"); hud.feed(`Ticket scanned · ${m.left} left in the ${m.team === "artisan" ? "Moon" : "Earth"} backlog`); }
      break;
    case "gpu": // GPU Drop: grab / drop / restock / secure (sounds, lines, feed; the state is in the snapshots)
      rounds.gpuEvent(m);
      break;
    case "correct":
      if (me) { me.pos = nums(m.p); me.vel = new Float64Array(3); snapView(); }
      break;
    case "shot": {
      const fx = fxFor(m.id);
      fx.flash = 0.06;
      prof.begin("light"); remoteMuzzleLight(m.id, m.w); prof.end();
      if (fx.last) (FIRE_SOUND[m.w] || sfx.pew)(spatial(fx.last));
      prof.begin("debris");
      { const t = performance.now(); debris.remoteShot(m, WEAPONS[m.w], seated(remotes.sample(t), t).find((r) => r.id === m.id)); }
      prof.end();
      break;
    }
  }
}
// While a replay plays the server's messages are not the world (the socket is closed; a late one is dropped).
const net = createNet((m) => {
  if (replay && m.t !== "open" && m.t !== "close") return;
  prof.begin(m.t); // net/<type> (engine/prof.js)
  try {
    if (!replay) recordMsg(m);
    onServerMsg(m);
  } finally { prof.end(); }
});
// Client-side recording (recorder.js, cl_autorecord): the rounds we play, from
// what we received, before the handler sees it. Not in the menus (the hidden
// observer), not while watching a replay.
const recorder = createRecorder();
let recordedRounds = 0;
function recordMsg(m) {
  if (!wantPlay || !settings.get().cl_autorecord) { recorder.stop(); return; }
  const ctx = { map, version: clientVersion, myId, simHz: Math.round(1 / simDt) };
  if (m.t === "snap") recorder.snap(m, ctx);
  else if (m.t === "welcome" || m.t === "map" || m.t === "close") recorder.stop(); // a new connection or map: that round's file ends
  else recorder.event(m, ctx);
  const n = recorder.list().length;
  if (n !== recordedRounds) { recordedRounds = n; hud.set({ myRecordings: recorder.list() }); }
}
// Watch one of ours (prev/next: the others), or save it as a .cstv.gz.
function playRecording(i) {
  const list = recorder.list().map((x, j) => ({ name: x.name, load: () => recorder.file(j) }));
  startAudio();
  playReplay(list, i);
}
async function saveRecording(i) {
  const x = recorder.list()[i];
  if (!x) return;
  const gz = await recorder.file(i);
  const url = URL.createObjectURL(new Blob([gz], { type: "application/gzip" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: x.name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  testCtl.lastDownload = { name: x.name, bytes: gz }; // tests: what was saved
  con.print(`saved ${x.name} (${(gz.length / 1024).toFixed(1)} KB)`, "dim");
}
const predictor = createPredictor(phys);
const arsenal = createArsenal({ net, hud, zoomMode: () => settings.get().zoom_mode });
const observer = createObserver({ raycast: (o, d, maxT) => phys.raycast(o, d, maxT), tilt: (pos, air) => tiltRoad(pos, air) });
let gravK = 1; // applyRules: MoveRules_GravK of the rules in force
const nades = createNades({ sfx, spatial, myId: () => myId, light: (f) => fxLight(f), gravK: () => gravK });
const carGear = createCarGear({ sfx, spatial, light: (f) => fxLight(f), own: (by) => !!by && by === myId });
// The death cam after a fall: FALL_CAM[0] m back along the look and FALL_CAM[1] m up
// from the feet, pitched down at the blast's middle.
const FALL_CAM = [14, 12];
function fallCam(p, yaw) {
  const [back, up] = FALL_CAM;
  return { eye: [p[0] + Math.sin(yaw) * back, p[1] + up, p[2] + Math.cos(yaw) * back], pitch: -Math.atan2(up - 1, back) };
}
// A fall out of the map: the body (and its car) gone in a blast (segfault.js): from the state's db, or the event.
const segfault = createSegfault({ sfx, spatial, light: (f) => fxLight(f), reduceFlash: () => settings.get().cl_reduce_flash,
  bodyParts: (r) => { const q = r.team ? r : roster?.find((x) => x.id === r.id); return q ? playerParts({ id: q.id, team: q.team, p: r.p, yaw: q.yaw || 0, pitch: 0, rgb: hexRgb(q.color), time: 0, crouch: 0 }) : []; } });
const cars = createCars({ engine: (sp, kind) => sfx.carEngine(sp, kind), spatial: (p) => spatial(p), sfx, clock: (now) => remotes.drawTick(now), reduceFlash: () => settings.get().cl_reduce_flash }); // the map's cars (cars.js: on the remotes' clock, their drivers in the seats; ours drawn where we predict it; their engines)
const boats = createBoats({ start: (sp) => sfx.outboard(sp), spatial: (p) => spatial(p), clock: (now) => remotes.drawTick(now) }); // on the remotes' clock, their riders in the seats (boats.js)
// Remotes as drawn at now seated: drivers in their cars, riders in their boats (both drawn on the remotes' clock).
const seated = (list, now) => boats.seat(cars.seat(list, now), now);
const radar = createRadar();
// Bullet holes and casings for the round, with their sounds (anyone's, near us).
const casingCasters = createCasingCasters(); // r_casing_shadow_dist / _max: the casings that cast
const debris = createDebris({
  sfx, spatial: (p) => spatial(p), listener: () => ears()?.pos ?? null, cfg: () => settings.get(),
  boxes: () => (map ? phys.solids(moverTime(performance.now(), 0)) : []), raycast: (o, d, maxT) => phys.raycast(o, d, maxT), // casings bounce on the steps we see
});
let spot = new Set(); // enemies our team sees now (the server's list in each snapshot)
// Full-screen tint over the world (not the HUD): the flash whiteout, the inside of a smoke.
const screenFx = document.createElement("div");
screenFx.className = "screenfx";
document.getElementById("hud")?.before(screenFx);
const padFx = document.createElement("div"); // a boost pad's push on our car: the edges' glow and speed lines (style.css .padfx)
padFx.className = "padfx";
document.getElementById("hud")?.before(padFx);
let screenFxKey = "";
// Tickets mode: where we respawn and with which kit (game/tickets.js); the
// last self-snapshot for the spawn screen's countdown.
let lastSelf = null;
const deploy = createDeploy({ send: (msg) => net.send(msg), now: () => performance.now(), store: (() => { try { return localStorage; } catch { return null; } })() });
const rounds = createRounds({
  self: () => lastSelf, deployWant: () => deploy.want,
  hud, sfx, say: (id) => voice.say(id), announcer, spatial, music: musicDir,
  feed: (t) => hud.feed(t),
  touch: () => input.touch, // hints name the touch buttons
  me: () => ({ id: myId, team: myTeam, pos: me && !spectating() ? me.pos : null, dead: !!me?.dead, held: arsenal.cur }),
  nameOf: (id) => (id === myId ? hud.get().name : known.get(id)?.name ?? `#${id}`),
  c4time: () => Number(serverCvars.mp_c4timer) || 40,
  showC4Timer: () => serverCvars.mp_c4_show_timer === "1",
  teamOf: (id) => (id === myId ? myTeam : known.get(id)?.team ?? ""),
  takeName: () => { const it = aimedItem(); return it ? WEAPONS[it.w]?.name || it.w : ""; },
  takeSwap: () => { const it = aimedItem(); return !!(it && arsenal.slots[WEAPONS[it.w]?.slot]); },
});
// The floor weapon E would take (Go AimedItem, as the server picks it), or null.
function aimedItem() {
  if (!me || me.dead || spectating() || !items.length) return null;
  const i = AimedItemG(me.grav | 0, eyePos(), me.yaw, me.pitch, items.map((it) => it.p));
  return i < 0 ? null : items[i];
}

// ---- actions via binds (ui/binds.js): "+cmd" held, plain commands run on press ----
const keyFor = (cmd) => keyForBind(settings.get().binds, cmd);
const controls = createControls({
  binds: () => settings.get().binds, isDown: (code) => input.down(code), arsenal,
  playing: () => playing(), zoomMode: () => settings.get().zoom_mode,
  driving: () => !!(me && me.car && !me.dead), // the car's bind layer (Q front, C rear, Shift boost)
  axes: () => touchPad.axes(), // the touch slider's or tilt's analog steer
});
const down = controls.down;
const playing = () => hud.get().screen === "playing" && !hud.get().teamMenu && !hud.get().buyMenu && !hud.get().garageOpen && !hud.get().chatOpen;
// Plain (run-once) game commands, also typed in the console.
function action(cmd) {
  if (cmd === "teammenu") { if (me && !hud.get().teamMenu) openTeamMenu(); return; }
  if (cmd === "buymenu") { // on a car race map B is the garage (the guns are in it: G)
    if (hud.get().buyMenu) closeBuyMenu();
    else if (!garageWhy()) action("garage");
    else openBuyMenu();
    return;
  }
  if (cmd === "garage") { if (hud.get().garageOpen) closeGarage(); else openGarage(); return; }
  if (cmd === "buyammo1" || cmd === "buyammo2") { buyAmmo(cmd === "buyammo1" ? "ammo1" : "ammo2"); return; }
  if (cmd === "messagemode" || cmd === "messagemode2") { openChat(cmd === "messagemode2" ? "team" : "all"); return; }
  if (cmd === "radio") { if (me && !spectating() && !me.dead) hud.set({ radioOpen: !hud.get().radioOpen, radioKey: keyFor("radio") }); return; }
  if (cmd === "toggleconsole") { con.toggle(); return; }
  if (cmd === "carreset") { if (me && me.car && !me.dead) net.send({ t: "carreset" }); return; } // the server rights it (cars.go carReset; cooldown)
  if (cmd === "carcam") { settings.set({ cl_carcam: settings.get().cl_carcam ? 0 : 1 }); con.print(`cl_carcam ${settings.get().cl_carcam} (${settings.get().cl_carcam ? "chase" : "first person"})`, "dim"); return; }
  controls.action(cmd);
}

// A clickable menu keeps the cursor: no lock while one is up, and a lock that
// lands anyway (asked for just before team select opened, or re-asked after
// the fullscreen switch) is given back at once.
input.mayLock = () => !menuWantsCursor(hud.get());
input.aimOnKey = () => wantsAim(hud.get()); // the browser refused a lock without a gesture: a key aims again
input.onRaw = (raw) => hud.set({ rawInput: raw }); // the Options hint when raw input isn't there
input.onLock = (locked) => {
  if (locked && !input.mayLock()) { input.unlock(); return; }
  hud.set({ aiming: locked });
  if (locked) hud.set({ screen: "playing" });
  else if (wantPlay && performance.now() > lockingUntil && unlockOpensMenu(hud.get(), performance.now())) openMenu();
  // F11's fullscreen switch drops the lock after its change event: take it again (not after Esc).
  else if (wantPlay && hud.get().screen === "playing" && performance.now() <= relockUntil) input.lock();
};

// Tickets mode: dead in a live round, the spawn screen is up (rounds.js sets
// tickets.spawn) and wants the cursor; once we are back, aim again.
let spawnOpen = false;
function spawnScreen() {
  const open = !!hud.get().tickets?.spawn;
  if (open === spawnOpen) return;
  spawnOpen = open;
  if (open) { input.releaseKeys(); input.unlock(); } else if (hud.get().screen === "playing") input.lock();
}

// The Esc menu: an overlay on the running match. Held keys are released so
// nobody keeps walking while in it.
function openMenu() {
  input.releaseKeys();
  hud.set({ screen: "ingame", menuOpenedAt: performance.now(), scoreboard: false });
}

// The buy menu (B): only where and when the server says we may buy (me.buy).
// While it is open the mouse is free and game input is off (playing() is
// false), so we stand still; nothing else stops.
function openBuyMenu(fromGarage = false) {
  if (!me || spectating() || (me.dead && !hud.get().pit)) return;
  if (!hud.get().canBuy && !fromGarage) { con.print("can't buy here: get back to your spawn during buy time", "dim"); hud.set({ buyMsg: "" }); return; }
  input.releaseKeys();
  const key = keyFor("buymenu");
  hud.set({ buyMenu: true, buyMsg: "", buyOk: "", buyKey: key, buyKeyName: keyName(key), ammoKeys: { buyammo1: keyFor("buyammo1"), buyammo2: keyFor("buyammo2") } });
  input.unlock();
}
// CS 1.6's , and . : refill the primary's / the pistol's reserve (the server
// charges economy.json's ammo price and says why not in {t:"bought"}).
function buyAmmo(item) {
  if (!me || spectating() || (me.dead && !hud.get().pit)) return;
  if (!hud.get().canBuy) { con.print("can't buy here: get back to your spawn during buy time", "dim"); return; }
  net.send({ t: "buy", item });
}
function closeBuyMenu() {
  if (!hud.get().buyMenu) return;
  hud.set({ buyMenu: false, overlayClosedAt: performance.now() });
  if (hud.get().garageGuns) { hud.set({ garageGuns: false }); openGarage(); return; } // back into the garage it was opened from
  input.lock();
}

// The race garage (H; game/garage.js, garagescene.js, ui/garage.js): a bay
// drawn by a renderer of its own over the game's (made on first use), with
// your car on a turntable and the shop on it. Presentation only: the body
// stays where it is, game input is off while it is open (as the buy menu),
// and it closes by itself when the garage does (GO, a death, another mode).
const garageScene = createGarageScene({ look, before: document.getElementById("hud"), onPick: garagePick, backend: rasterBackend });
const garageWhy = () => garageAllowed({ mode: lastRound?.mode, team: myTeam, onFoot: !!map?.onFoot });
function openGarage() {
  if (!me || replay) return;
  const why = garageWhy();
  if (why) { con.print(`garage: ${why}`, "dim"); return; }
  if (hud.get().buyMenu) hud.set({ buyMenu: false, garageGuns: false });
  input.releaseKeys();
  const key = keyFor("garage");
  hud.set({ garageOpen: true, garageUi: { preview: "", focus: null, hover: "" }, garageKey: key, garageKeyName: keyName(key), buyMsg: "", buyOk: "" });
  tagLayer.style.display = "none";
  garageScene.show();
  input.unlock();
  pitSync();
}
function closeGarage() {
  if (!hud.get().garageOpen) return;
  hud.set({ garageOpen: false, overlayClosedAt: performance.now() });
  garageScene.hide();
  tagLayer.style.display = "";
  if (!hud.get().garageGuns) input.lock();
  pitSync();
}
// G in the garage: the CS buy menu (guns, gear, grenades) in its place; closing it comes back.
// Still the garage for the pit stop: the car stays in the pit meanwhile.
function garageGuns() {
  if (!hud.get().garageOpen) return;
  hud.set({ garageGuns: true });
  closeGarage();
  openBuyMenu(true);
  if (!hud.get().buyMenu) { hud.set({ garageGuns: false }); openGarage(); }
}
// The pit stop's wish ({t:"pit", c, seq}; internal/game pitstop.go): the
// garage open on a car race map. Sent when it changes, with a new seq, and
// sent again (the same seq) while the server's ack (me.ps) is behind: the
// network may lose it; the server keeps only the newest seq's wish.
let pitWish = false, pitSeq = 0, pitSentAt = -1e9;
function pitSync(acked = null) {
  const hs = hud.get();
  const want = pitWanted({ open: hs.garageOpen || hs.garageGuns, mode: lastRound?.mode, onFoot: !!map?.onFoot });
  const t = performance.now();
  if (want !== pitWish) { pitWish = want; pitSeq++; }
  else if (acked == null || acked >= pitSeq || t - pitSentAt < 250) return;
  if (!pitSeq) return;
  pitSentAt = t;
  net.send({ t: "pit", c: pitWish, seq: pitSeq });
}
// The view the garage shows now (ui/garage.js computes the same from the HUD state).
function garageNow() {
  const s = hud.get();
  return garageView({ gar: s.garage, carType: s.carType, money: s.money, shopOpen: s.canBuy, preview: s.garageUi?.preview || "" });
}
// A click on the bay itself (not on a target): the nearest part or bay.
function garagePick(p) {
  const s = hud.get(), ui = s.garageUi || {}, view = garageNow();
  if (p.kind === "slot") hud.set({ garageUi: { ...ui, preview: "", focus: { row: "options", i: 0, slot: p.id } } });
  else if (p.kind === "bay") {
    const b = view.bays.find((x) => x.id === p.id);
    if (!b) return;
    if (!b.shown) hud.set({ garageUi: { ...ui, preview: b.id === view.own ? "" : b.id, focus: { row: "bays", i: view.bays.indexOf(b), slot: "" } } });
    else if (b.state !== "owned") { hud.set({ buyMsg: "", buyOk: "" }); net.send({ t: "buy", item: b.buy }); }
  }
}
function garageFrame(dt) {
  const s = hud.get(), ui = s.garageUi || {}, f = ui.focus;
  const view = garageNow();
  garageScene.frame(view, { dt, glow: ui.hover || (f?.row === "options" ? f.slot : f?.row === "slots" ? view.slots[f.i]?.id : ""), focusSlot: f?.row === "options" ? f.slot : "", hold: !!ui.hover, noGL: TEST && testCtl.noGL });
}

// Chat (Y / U, or say / say_team in the console) and the chat log.
function openChat(mode) {
  if (!me || hud.get().chatOpen) return;
  input.releaseKeys();
  hud.set({ chatOpen: mode, radioOpen: false });
  input.unlock(); // after: the touch capture's release reports at once (not the player's Esc while chat is up)
}
function addChat(line) { hud.set({ chat: [...(hud.get().chat || []), line].slice(-30) }); }
setInterval(() => { if (hud.get().chat?.length && !hud.get().chatOpen) hud.set({ chat: hud.get().chat }); }, 1000); // fade old lines

// Team select (M, the menu, or 'jointeam' in the console).
function openTeamMenu() {
  hud.set({ teamMenu: true });
  input.unlock(); // after: the touch capture's release reports at once (not the player's Esc while team select is up)
}
function joinTeam(t) {
  if (!["vibe", "artisan", "auto", SPECTATOR].includes(t)) return false;
  net.send({ t: "team", team: t });
  return true;
}
input.onClickLock = () => {
  if (replay) { startAudio(); input.lock(); } // a replay: the mouse looks (free cam), no fullscreen
  else if (wantPlay) { startAudio(); lockIn(); }
};

// ---- auto-reload onto a new client build ----
const PAGE_BUILD = document.querySelector('meta[name="cs-build"]')?.content || "";

// Returns true when this page must not play on: a reload is under way, or the
// page is stale and couldn't get onto the server's build (game/build.js).
function checkBuild(m) {
  let last = null;
  try { last = JSON.parse(sessionStorage.getItem("cs.reloaded") || "null"); } catch {}
  const now = Date.now();
  const action = buildAction(PAGE_BUILD, m.build, last, now);
  if (action === "ok") return false;
  net.disconnect();
  if (action === "stale") {
    const msg = `this page runs client build ${PAGE_BUILD}, the server runs ${m.build} and reloading didn't fix it: refresh the page (Ctrl+Shift+R)`;
    console.error(msg);
    con.print(msg, "warn");
    hud.feed("client out of date: refresh the page (Ctrl+Shift+R)");
    return true;
  }
  try {
    sessionStorage.setItem("cs.reloaded", JSON.stringify(nextAttempt(action, m.build, last, now)));
    sessionStorage.setItem("cs.rejoin", JSON.stringify({ name: hud.get().name, inGame: wantPlay }));
  } catch {}
  hud.feed(`new version (${m.version?.slice(0, 7) || m.build}), reloading…`);
  setTimeout(() => {
    skipLeaveConfirm = true;
    if (action === "bust") location.replace(bustURL(location.href, m.build));
    else location.reload();
    // Still here a moment later? The reload didn't happen: protect the page again.
    setTimeout(() => { skipLeaveConfirm = false; }, 2000);
  }, 600);
  return true;
}

// Coming back from such a reload: rejoin straight away, straight into play.
(() => {
  let r = null;
  try { r = JSON.parse(sessionStorage.getItem("cs.rejoin") || "null"); sessionStorage.removeItem("cs.rejoin"); } catch {}
  if (!r?.inGame) return observeFromMenu(); // the menus connect as an observer
  wantPlay = true;
  hud.set({ name: r.name, screen: "playing" });
  net.connect(r.name || "slopper");
})();
// Esc in play without the mouse captured (after closing the menu) opens the menu.
addEventListener("keydown", (e) => {
  if (e.code === "Escape" && !e.repeat && hud.get().screen === "playing" && !input.locked && !con.open && !escClosedOverlay(hud.get(), performance.now())) openMenu();
});
input.onKey = (code, isDown) => {
  if (con.open) return;
  // The map editor takes its keys and the mouse buttons first (editor.js); flying stays on the binds.
  if (editor.active && playing() && editor.key(code, isDown, { shift: input.down("ShiftLeft") || input.down("ShiftRight"), ctrl: input.down("ControlLeft") || input.down("ControlRight") })) return;
  if (replay && REPLAY_KEYS[code] && hud.get().screen === "playing") { if (isDown) REPLAY_KEYS[code](); return; }
  const binds = settings.get().binds;
  // Driving: a key the car's layer binds does the car's action (binds.js CAR), not its on-foot one.
  const carCmd = me && me.car && !me.dead ? binds[CAR + code] : undefined;
  if (carCmd) { if (isDown) { if (carCmd[0] === "+") controls.pressHeld(carCmd); else con.exec(carCmd); } return; }
  const cmd = code.startsWith(TOUCH) ? code.slice(TOUCH.length) : binds[code]; // a touch control's code names its command (engine/touch.js)
  if (!cmd) return;
  if (cmd[0] === "+") {
    if (cmd === "+showscores") { hud.set({ scoreboard: isDown }); return; }
    // Observing: fire / zoom pick the next / previous player, jump changes the camera.
    if (observing() && inPlay()) {
      if (isDown && cmd === "+attack") observer.next(remotes.sample(performance.now()));
      else if (isDown && cmd === "+zoom") observer.prev(remotes.sample(performance.now()));
      else if (isDown && cmd === "+jump") observer.cycleMode();
      return;
    }
    if (isDown) controls.pressHeld(cmd);
    return;
  }
  // The console's own key handler toggles it for keyboard keys; mouse binds go through here.
  if (cmd === "toggleconsole" && !/^M(ouse|Wheel)/.test(code)) return;
  if (isDown) con.exec(cmd);
};

let clientVersion = "?";
fetch("/version", { cache: "no-store" }).then((r) => r.text()).then((v) => { clientVersion = v.trim(); }).catch(() => {});

const con = createConsole({
  get clientVersion() { return clientVersion; },
  renderer: () => gfxBackend, // the running one: the console notes a cvar it ignores (settings.js rendererGate)
  onToggle(open) { if (open) input.releaseKeys(); hud.set({ console: open }); },
  getName: () => hud.get().name,
  setName(n) {
    hud.set({ name: n });
    try { localStorage.setItem("cs.name", n); } catch {}
    net.send({ t: "hello", name: n });
  },
  connect() { net.connect(hud.get().name || "slopper"); },
  disconnect() { stopReplay(false); leaveMatch(false); },
  // replay [pause|speed <x>|seek <s|+s|-s>|next|prev|cam|stop|open <url>]: the replay player from the console
  replay(a) {
    const [sub = "", arg = ""] = a;
    if (sub === "open") { if (!arg) return "replay open <url of a .cstv.gz>"; startAudio(); playReplay([replayURL(arg)], 0); return `loading ${arg}`; }
    if (!replay) return "no replay playing (drop a .cstv.gz on the page, Replays in the menu, or replay open <url>)";
    const p = replay.player;
    switch (sub) {
      case "": break;
      case "pause": p.setPaused(true); break;
      case "play": p.setPaused(false); break;
      case "speed": if (!(Number(arg) > 0)) return "replay speed <0.25-4>"; p.setSpeed(Number(arg)); break;
      case "seek": {
        const v = Number(arg);
        if (!arg || !Number.isFinite(v)) return "replay seek <seconds> (+s / -s: from here)";
        if (/^[+-]/.test(arg)) p.skip(v); else p.seek(p.first + v * p.header.simHz);
        break;
      }
      case "next": case "prev": replayCtl.round(sub === "next" ? 1 : -1); break;
      case "cam": observer.cycleMode(); break;
      case "stop": stopReplay(); return "replay stopped";
      default: return "replay [pause|play|speed <x>|seek <s|+s|-s>|next|prev|cam|stop|open <url>]";
    }
    return `${roundLabel(p.header)}  ${p.time.toFixed(1)}/${p.length.toFixed(1)} s  ${p.speed}x${p.paused ? "  paused" : ""}  (${replay.index + 1}/${replay.list.length})`;
  },
  status: () => {
    const s = hud.get();
    return { map: s.map, connected: s.connected, ping: s.ping,
      friendlyFire: friendlyFire(),
      players: [{ id: myId, name: s.name, team: myTeam, me: true }, ...s.players], openAdmin: serverCvars.openAdmin };
  },
  joinTeam(t) { joinTeam(t); },
  buy(item) { if (me && !spectating() && (!me.dead || hud.get().pit)) net.send({ t: "buy", item }); },
  deploy(pt) { deploy.choose(pt); if (lastSelf) deploy.sync(lastSelf); },
  kit(id) { const ok = deploy.setKit(id); if (ok && lastSelf) deploy.sync(lastSelf); return ok; },
  slop() { startAudio(); sfx.honk(); sfx.land(14); setTimeout(() => sfx.jump(), 180); },
  announcerLines: () => voice.LINES,
  musicCatalog,
  profDump: () => (prof.on ? formatProf(prof.table(), 2, profEnv()) : null), profReset: () => prof.reset(),
  playMusic(id) { startAudio(); return music.preview(id); },
  vox({ line, ph, voice: v }) {
    startAudio();
    if (line) { voice.say(line); return; }
    voice.sayPhonemes(ph, v && voice.VOICES[v] ? v : "announcer");
  },
  jump: () => controls.queueJump(),
  action,
  consoleKey: () => keyFor("toggleconsole"),
  maps: () => mapCatalog.cards(),
  vote: (v) => castVote(v),
  bot(cmd, arg) { net.send({ t: "bot", cmd, arg: String(arg ?? "") }); },
  send(m) { if (!net.open) return con.print("not connected", "warn"); net.send(m); },
});
function announceRenderer(swapped) {
  if (gfxStart.fallback) con.print(`r_renderer ${gfxWanted}: ${gfxStart.fallback}; running WebGL (legacy)`, "warn");
  else if (gfxBackend === "webgpu") con.print(`renderer: WebGPU (${gfx.info().gpu})`, "dim");
  else if (gfxBackend === "pathtrace") con.print(`renderer: ray traced on WebGPU (${gfx.info().gpu}), experimental`, "dim");
  else if (swapped) con.print(`renderer: WebGL 2, legacy (${gfx.info().gpu})`, "dim");
}
announceRenderer(false);

// Feed lines (joins, leaves, round ends) also go to the console scrollback.
const feed = hud.feed;
hud.feed = (text, kill) => { feed(text, kill); con.print(text, "dim"); };

fetch("/map.json").then((r) => r.json()).then((m) => { if (!map) loadMap(m); });

setInterval(() => {
  hud.set({ ping: net.ping });
}, 1000);
// Movement goes to the server as per-tick commands (simTick); the server moves us.

// A sampled remote's pose state (what the server traces: gen/boxmodel.js st).
const poseOfRemote = (r) => ({ p: r.p, yaw: r.yaw, pitch: r.pitch, crouch: !!r.c, team: r.team, id: r.id, gait: r.g, t: r.t, gv: r.gv | 0, q: r.q || null }); // q: a stunt car's seat as drawn (cars.seat)

function fxFor(id) {
  let fx = remoteFx.get(id);
  if (!fx) remoteFx.set(id, (fx = { flash: 0, last: null, stride: 0, speed: 0, crouch: 0 }));
  return fx;
}

// Map-placed ambient loops (escalator hum), positioned like every other sound.
const hums = createHums({ start: (sp) => sfx.escalatorHum(sp), spatial: (p) => spatial(p) });

// Where a sound is for our ears (game/spatial.js): direction from the view
// (HRTF with snd_hrtf 1, stereo pan without), distance falloff, and muffled
// behind walls (two rays through the map).
// The ears: our body's while we play, the drawn camera's while we observe
// (spectating, dead: following someone, free roam, the death cam; spatial.js listenerFor).
let camEar = null; // the camera drawn last frame: {pos, yaw, pitch, frame}
function ears() {
  const obs = observing();
  const body = me && !obs ? { pos: above(me.pos, me.grav | 0, me.eyeH ?? 1.6), yaw: me.yaw, pitch: me.pitch, frame: frameOf(me.grav) } : null;
  return listenerFor({ observing: obs, body, camera: camEar });
}
function spatial(p) {
  const l = ears();
  if (!l) return { pan: 0, gain: 0.3 };
  const sp = spatialize(l, p, {
    hrtf: !!settings.get().snd_hrtf, raycast: map ? (o, d, t) => phys.raycast(o, d, t) : null,
  });
  if (TEST) testCtl.lastSpatial = { ...sp, at: [...p], ear: [...l.pos] };
  return sp;
}

// The next shot's spread (Go ShotSpread), 0 with weapon_spread 0 (exact shots).
const shotSpread = () => (serverCvars.weapon_spread === "0" ? 0 : arsenal.spread(me));

// The server fires the same shot from the same command: spread is seeded by
// (player id, command seq) exactly like internal/game SpreadSeed.
// A weapon's wallbang power (Go Server.wallPower): its wallPen, 0 under mp_wallbang 0.
const wallPower = (w) => (serverCvars.mp_wallbang === "0" ? 0 : w.wallPen || 0);
function shoot(w, now, wire) {
  testCtl.shots++;
  const [vy, vp] = wire ? ShotView(wire) : [me.yaw, me.pitch]; // the click's view (subtick), as the server shoots
  muzzleLight(w.id, eyePos(), vy, vp, true, frameOf(me.grav));
  const spread = shotSpread();
  const eye = eyePos();
  const seen = alive(seated(remotes.sample(now), now)); // as drawn: drivers in their seats
  const [yaw0, pitch0] = recoilAngles(vy, vp, recoilOffset(w.recoil?.pattern, arsenal.shotIdx), recoilScale());
  const angles = shotAngles(yaw0, pitch0, spread, (Math.imul(myId, 2654435761) ^ cmdSeq) >>> 0, w.pellets);
  let shotRay = null;
  angles.forEach(([yaw, pitch], i) => {
    const b = basis(yaw, pitch, frameOf(me.grav)); // our view's angles are in our gravity's frame (as the server shoots)
    let hit = phys.raycast(eye, b.fwd, 200, moverTime(now, 0)), color = PALETTE.spark; // the steps where we see them
    if (hit && hit.t > w.range) hit = null;
    const ray = { seq: cmdSeq, o: eye, d: b.fwd, hit: null };
    // The walls it goes through (wallbangs, Go WallTrace as the server traces it) and where it stops.
    let passes = map ? WallTraceIn(mapTree, map.boxes, mapLo, mapHi, eye, b.fwd, w.range, wallPower(w)) : [];
    const roadT = map?.roads ? phys.rayRoads(eye, b.fwd, WallStop(passes, w.range)) : w.range; // (Server.ray: a road stops it)
    if (roadT < WallStop(passes, w.range)) passes = WallRoad(passes, roadT);
    const stop = WallStop(passes, w.range);
    if (i === 0) {
      shotRay = ray;
      testCtl.lastShotRay = ray;
      if (serverCvars.sv_showimpacts === "1") { // what we shot at (red); the server's answer is blue
        const end = eye.map((v, k) => v + b.fwd[k] * Math.min(hit?.t ?? w.range, w.range));
        impacts.push({ life: 2, color: [1, 0.25, 0.2], end, poses: seen.map(poseOfRemote) });
        if (impacts.length > 12) impacts.shift();
      }
    }
    // Predicted player hit: the server's own test (rayModel = RayModel) on the
    // pose we see. Only the impact puff is shown now; the hit sound, burst and
    // damage come with the server's confirmation ("hit").
    for (const r of seen) {
      if (!friendlyFire() && r.team === myTeam) continue; // shots pass through teammates
      const h = rayModel(PLAYER, poseOfRemote(r), eye, b.fwd);
      if (h && h.t <= w.range && h.t < Math.min(stop, ray.hit?.t ?? Infinity)) { // through a wall it gets through too
        if (h.t < (hit?.t ?? Infinity)) { hit = { t: h.t, n: [0, 0, 0] }; color = teamInfo(r.team)?.rgb ?? hexRgb(r.color); }
        ray.hit = { id: r.id, region: h.region, name: h.name, t: h.t };
        if (!shotRay.hit) shotRay.hit = ray.hit;
      }
    }
    debris.wallHoles(eye, b.fwd, passes, ray.hit?.t ?? Infinity, w); // bullet holes: in, and out of each wall it went through
    if (hit) {
      const p = eye.map((v, k) => v + b.fwd[k] * hit.t + hit.n[k] * 0.05);
      for (let k = 0; k < (angles.length > 1 ? 2 : 4); k++) {
        puffs.push({ p: [...p], v: [hit.n[0] + rs(), hit.n[1] + rs() + 0.5, hit.n[2] + rs()], life: 0.4, size: 0.12, color });
      }
    }
  });
  debris.localShot(w, eye, yaw0, pitch0, me.vel, frameOf(me.grav));
  shotLog.set(cmdSeq, shotRay);
  if (shotLog.size > 64) shotLog.delete(shotLog.keys().next().value);
}

// weapon_recoil_scale (= Server.recoilScale): 0 with weapon_spread 0 (exact shots).
function recoilScale() {
  if (serverCvars.weapon_spread === "0") return 0;
  const v = parseFloat(serverCvars.weapon_recoil_scale ?? "1");
  return Number.isFinite(v) && v >= 0 ? v : 1;
}

const rs = () => (Math.random() - 0.5) * 2;
const round3 = (v) => Math.round(v * 1000) / 1000;
const round5 = (v) => Math.round(v * 1e5) / 1e5;
// Our eye (= Go sim.EyePos): out of the floor we stand on, in a gravity of our own;
// seated in a stunt car, up the car's up (Go SeatEye, as the server's shots: tk_9875cfbf).
const eyePos = () => {
  const c = me.car && me.carState?.q ? me.carState : null;
  if (c) return SeatEye(c, { pos: me.pos, eyeH: me.eyeH, eyeOff: me.eyeOff, grav: me.grav | 0 });
  return me.grav ? above(me.pos, me.grav, me.eyeH + me.eyeOff) : [me.pos[0], me.pos[1] + me.eyeH + me.eyeOff, me.pos[2]];
};
// The camera's roll to our gravity's frame (engine/gravity.js), eased; snapped on a spawn.
const roll = createRoll();


// Test harness hooks (server -test plus ?test=1): frames are stepped by the
// harness with a fixed dt, the shader clock can be pinned, the camera overridden.
const TEST = document.querySelector('meta[name="cs-test"]')?.content === "1" && new URLSearchParams(location.search).has("test");
// noGL: frames do everything but the GPU work (cmd/sim lockstep pages set __csNoGL before
// boot; a draw the harness asks for lifts it, testapi.js withGL).
const testCtl = { holdLoad: null, holdSwap: false, pinnedTime: null, camera: null, noSpread: false, lastHit: null, shots: 0, lastShout: "", noGL: !!globalThis.__csNoGL }; // lastShout: the last centre caption shown (cases: what was said, whatever the wall clock did since)

// ---- fixed-step simulation + interpolated rendering ----
// The sim (movement, physics, weapons, recoil, remote animation state) advances
// in fixed ticks of 1/simHz seconds (the server announces simHz in welcome).
// Each tick consumes one input command, the shape the authoritative server sim
// will take. Rendering interpolates the local player between the last two ticks;
// mouse look is applied per frame so aiming never waits for a tick.
const MAX_TICKS = 25; // per frame: after a hitch, drop time instead of spiralling
const myGait = newGait(), myGaitPrev = newGait(); // our own body's walk cycle, predicted (drawn in free camera only)
let simDt = 1 / 100, simAcc = 0, cmdSeq = 0, prevButtons = 0;
let ownCarFx = 0; // our car's looks bits from our last command (cars.js carFxOf: flames, fans)
let prevView = null, vmPrev = null, vmCur = null;
let ownBoat = null; // the boat we drive, drawn at its predicted pose (render)

// Interpolation state of the local player before the latest tick.
const viewOf = (b) => ({ pos: [...b.pos], eyeH: b.eyeH, eyeOff: b.eyeOff, boat: b.boat ? { pos: [...b.boat.pos], yaw: b.boat.yaw } : null, deck: b.deck ? [...b.deck.pos] : null,
  car: b.car && b.carState ? { id: b.car, pos: [...b.carState.pos], yaw: b.carState.yaw, pitch: b.carState.pitch, roll: b.carState.roll, steer: b.carState.steer } : null });
let carView = null; // {id, y}: the car we drive, its heading as drawn last frame (our view turns with it)
const ghost = createGhost(); // our best run per race map, in localStorage (ghost.js)
let ghostShown = false; // the ghost was drawn in the last frame (the test API's caseState)
// ghostRecord: our run, sampled on the race clock (every frame, drawn or not).
function ghostRecord(now) {
  const st = rounds.state, race = st?.mode === "race" ? hud.get().race : null;
  const mine = race?.standings?.find((s) => s.me);
  const clock = rounds.raceClock(now);
  let pose = null;
  if (me && !me.dead && !observing()) {
    if (ownCar) pose = { pos: ownCar.car.pos, yaw: ownCar.car.yaw, kind: G_CAR, car: me.carType };
    else if (ownBoat) pose = { pos: ownBoat.p, yaw: ownBoat.y, kind: G_BOAT };
    else pose = { pos: me.pos, yaw: me.yaw, kind: G_FOOT, ground: me.onGround };
  }
  ghost.update(map?.name || "", race && { live: st.ph === "live", racing: !!mine, clock, finished: mine?.place || 0, finishTime: mine?.time || 0 }, pose);
}
// ghostFrame: the best run's ghost to draw at the race clock (cl_ghost).
function ghostFrame(now, time) {
  const st = rounds.state;
  const g = st?.mode === "race" && st.ph === "live" && settings.get().cl_ghost ? ghost.at(rounds.raceClock(now)) : null;
  ghostShown = !!g;
  return g ? ghostParts(g, { time, carSpec }) : [];
}
let ownCar = null; // the car we drive, drawn at its predicted pose (render): {id, fwd, car}
let rideView = null; // {id, y}: the boat we ride, its heading as drawn last frame (our view turns with it)
// After a teleport (spawn, correction, harness set): nothing to interpolate from.
// The safety net re-synced our drawn body onto the server's (predict.js): the
// view jumps there at once (one snap beats a lasting desync). Shown in
// cl_netdebug; a console note in test/dev builds so we see when it fires.
predictor.onResync = (r) => {
  snapView();
  if (TEST || /^(localhost|127\.)/.test(location.hostname)) console.warn(`prediction re-sync (${r.why}, ${r.size} m)`);
};
function snapView() { if (me) prevView = viewOf(me); vmPrev = vmCur; resetGait(myGait); resetGait(myGaitPrev); }

function inPlay() {
  const s = hud.get();
  return s.screen === "playing" && !s.console && !s.teamMenu && !s.buyMenu && !s.garageOpen && !s.chatOpen && s.link?.mode !== "lost";
}

// ---- the link to the server (game/link.js): banner on a blip, overlay when lost ----
// Its clock is wall time. Under the test harness it is the sum of the stepped
// frames' dt, and it only runs while a test cut is on (__cs.cutLink): scenarios
// step many client frames with no server ticks between them (rateCheck, jump
// tests), and a silence the harness made must not read as a dead link and eat
// input. A closed socket and a deliberate disconnect need no clock: unchanged.
const link = createLink();
let linkClock = 0;
const linkNow = () => (TEST ? linkClock : performance.now());
// ---- a map change (game/loading.js; internal/game maploading.go) ----
// Every frame: how far our build of the map is, reported to the server until
// its snapshots show it, and the loading screen: the server's step, ours and
// whoever is still loading.
const loadReporter = createLoadReporter();
const playerNames = {};
let loadViewKey = "";
function updateLoad() {
  const load = replay ? null : lastRound?.load ?? null;
  const gfxStep = gfx.loadStep();
  const mine = ownProgress({ have: !!map && (!load || map.name === load.map), due: !!gfxMapDue, gfxStep });
  if (TEST && testCtl.holdLoad) Object.assign(mine, testCtl.holdLoad); // a scenario: this client stays at a step
  const msg = loadReporter.next(load, mine, myId, performance.now());
  if (msg) net.send(msg);
  // Our line: what we report during a server load (the others see the same);
  // our own build alone (joining, a reconnect) until the map is drawn, its
  // shader compiled (a lockstep page reports ready without that: gl.js loadStep).
  const own = mine.step === "ready" && hud.get().loadingMap ? { step: "shaders", pct: 0 } : mine;
  const building = load ? (mine.step !== "ready" ? mine : null) : hud.get().loadingMap && own.step !== "ready" ? own : null;
  const v = loadView(load, building, playerNames, myId, hud.get().loadingMap || map?.name || "");
  const key = v ? JSON.stringify(v) : "";
  if (key !== loadViewKey) { loadViewKey = key; hud.set({ loadScreen: v }); }
}

function updateLink() {
  const st = link.status(linkNow(), net, performance.now());
  if (st.why === "stall" && st.age >= STALL_MS) net.retryNow(); // a half-dead socket: drop it, reconnect
  const v = linkView(st), was = hud.get().link;
  if (sameView(v, was)) return;
  hud.set({ link: v });
  // Lost: gameplay input stops (inPlay) and the mouse is given back for the buttons.
  if (v?.mode === "lost" && was?.mode !== "lost") {
    input.releaseKeys();
    if (input.locked) input.unlock();
  }
}

// Test probe (testapi specCam): the spectators' chase camera on a driver: its up, and
// the frames (cumulative) its eye was inside a road hull or behind a road from the car
// (a ray from a metre over the car, along its own up, to the eye).
// eyeHidden: a chase camera's eye at eye is in a road or behind one from the car at p
// (orientation q: a metre up along its own up).
function eyeHidden(p, q, eye) {
  const u = q && q.some((v) => v !== 0) ? QRot(q, [0, 1, 0]) : [0, 1, 0];
  const from = p.map((v, i) => v + u[i]), d = eye.map((v, i) => v - from[i]), len = Math.hypot(...d);
  const blocked = len > 1e-3 && phys.rayRoads(from, d.map((v) => v / len), len) < len - 1e-3;
  const inside = roadHulls(map).some((h) => h.p.every((pl) => pl[3] - (pl[0] * eye[0] + pl[1] * eye[1] + pl[2] * eye[2]) > 0));
  return blocked || inside;
}
function specCamProbe(t, first, eye, frame, now) {
  const c = t && cars.drawnAt(now).find((x) => x.d === t.id && !x.boarding);
  if (!c || first || testCtl.camera) { testCtl.specCam = { frames: 0, bad: 0, ...testCtl.specCam, up: null, on: false }; return; }
  const blocked = eyeHidden(c.p, c.q, eye), inside = false;
  const st = testCtl.specCam ?? { frames: 0, bad: 0 };
  testCtl.specCam = { on: true, frames: st.frames + 1, bad: st.bad + (blocked || inside ? 1 : 0),
    up: frame ? [frame[4], frame[5], frame[6]].map((v) => Math.round(v * 1e3) / 1e3) : [0, 1, 0], eye: eye.map((v) => Math.round(v * 100) / 100) };
}

// The chase camera's frame in a stunt car (carcam.js stuntFrame: turned with the car
// through a loop or a roll; null: level) and its state between frames.
let chaseFrame = null;
// seatQ: the car orientation our seated body turns with (null: on foot, a car not stepped yet).
const seatQ = (b) => { const q = b && b.car && !b.dead && b.carState?.q; return q && (q[0] || q[1] || q[2] || q[3]) ? q : null; };
let padKick = 0; // 0..1: a boost pad's FOV kick, eased (render)
let padWas = false, padHitAt = -Infinity, padFxLevel = 0; // our car's pad push last frame; its start (flashClock s); the screen overlay's opacity
const PAD_FOV_KICK = 0.1; // the view widens by this much (of BASE_FOV) at a pad's full push
let chaseAim = null; // [yaw, pitch]: the world aim of our last command under the chase camera (buildCmd)
let seatProbe = null; // TEST: this frame's seatPose of our seated body and of the seated remotes
const stuntCam = {};
const chaseOcc = {};
const fpCam = {}; // first person in a stunt car: the car's orientation, lightly smoothed (carcam.js carFrame)
let fpFrame = null; // its frame this frame (null: not first person in a stunt car)
let camCar = null; // {id, pos}: the car the camera framed last frame (a jump: a respawn or reset, CAM_JUMP)
const CAM_JUMP = 8; // m in a frame: no car drives that (100 m/s at 12 fps) // the chase eye's reach in front of what hides the car (carcam.js unoccluded)
// cl_carcam_tilt road: the stunt chase camera's reference, the road under the car at pos
// (carcam.js roadUpAt) and whether it is in the air; car: undefined (the body's up).
const tiltRoad = (pos, air) => (settings.get().cl_carcam_tilt === "car" ? undefined : { up: roadUpAt(roadFramesOf(map), pos), air });
// cl_carcam_follow (carcam.js followView): seated, the view eases to the car's heading;
// carFollow its state (null: not seated), looked: a look (mouse, drag, gyro) this frame.
let carFollow = null, looked = false;
// The buttons of the last command built (an E press mid-race: leaveRefused).
let lastCmdB = 0;
const LEAVE_REFUSED = "You can't leave the car during a race";
const followOn = () => { const v = settings.get().cl_carcam_follow; return v === "on" || (v === "auto" && input.touch); };

// Auto-fire (touch_fire_mode auto; docs/touch.md): the trigger only, never the aim.
// Is an enemy's hit box (the server's ray test on the pose we see, as a shot
// predicts its hit) under the crosshair, within touch_autofire_range and the
// gun's range, with no wall or smoke before it? w: the gun in hand.
function autoTarget(w) {
  if (!w || !me || me.dead || me.car || spectating() || !playing() || w.action === "throw" || w.action === "plant") return false;
  const now = performance.now(), range = Math.min(settings.get().touch_autofire_range, w.range || 0);
  const eye = eyePos(), fwd = basis(me.yaw, me.pitch, frameOf(me.grav)).fwd;
  const wall = map ? phys.raycast(eye, fwd, range, moverTime(now, 0))?.t ?? Infinity : Infinity;
  const smokes = nades.smokeCores();
  for (const r of alive(seated(remotes.sample(now), now))) {
    if (r.team === myTeam) continue; // never a teammate, friendly fire or not
    const h = rayModel(PLAYER, poseOfRemote(r), eye, fwd);
    if (!h || h.t > range || h.t >= wall) continue;
    const at = eye.map((v, k) => v + fwd[k] * h.t);
    if (smokes.some((sm) => segPointDist(eye, at, sm.c) < sm.r)) continue;
    return true;
  }
  return false;
}
const autoFire = createAutoFire();
function autoFireStep() {
  const v = settings.get();
  if (!input.touch || v.touch_fire_mode !== "auto" || touchDrive) { touchPad.autoFire(false); autoFire.reset(); return; }
  const w = WEAPONS[arsenal.slots[arsenal.cur]?.id];
  touchPad.autoFire(autoFire.step(autoTarget(w), performance.now(), { delay: v.touch_autofire_delay, auto: w?.action === "auto" }));
}

// Sample input into one command (engine/cmd.js has the shape; game/controls.js builds it).
// frozen (round freeze time) also rides on the command for the prediction: it holds the drink's countdown (Go HoldBoost).
const buildCmd = () => {
  autoFireStep(); // touch auto-fire holds or lets go of the trigger for this command
  const frozen = rounds.frozen(), cmd = Object.assign(controls.buildCmd({ play: inPlay(), me, seq: ++cmdSeq, dt: simDt, frozen }), { frozen });
  touchPad.sent(); // a touch press waiting for the next command goes down (JUMP from a toggled DUCK)
  cmd.ut = !!lastSelf?.ut; // something in use range, as the server last said (me.ut): the touch USE hooks only without (Go UseHook); local, for the prediction and its replays
  if (editor.active) cmd.b &= ~(BTN.FIRE | BTN.ALT | BTN.USE | BTN.USEHOOK | BTN.HOOK | BTN.SCOPE | BTN.RELOAD); // the editor has the buttons: we only fly
  if (me && me.car && me.carState && !me.dead && settings.get().cl_carcam && !testCtl.camera) { // the chase camera: aim from the seat at what the crosshair is on (carcam.js)
    const q = me.carState.q, up = q && (q[0] || q[1] || q[2] || q[3]) ? QRot(q, [0, 1, 0]) : [0, 1, 0]; // the camera where it is drawn (pulled out of the roads: chaseAim)
    [cmd.yaw, cmd.pitch] = chaseAimOf(carSpec(me.carType), me.carState.pos, up, me.yaw, me.pitch, chaseFrame, eyePos(), (o, d, m) => phys.raycast(o, d, m), 250);
    chaseAim = [cmd.yaw, cmd.pitch]; // the world aim (the server's p.Yaw/p.Pitch): our body in the seat is drawn with it
  } else if (me && me.car && fpFrame) { // first person in a stunt car: me.yaw/me.pitch are in its frame; the command's aim is the world's
    const f = basis(me.yaw, me.pitch, fpFrame).fwd;
    cmd.yaw = Math.atan2(-f[0], -f[2]); cmd.pitch = Math.asin(Math.max(-1, Math.min(1, f[1])));
    chaseAim = [cmd.yaw, cmd.pitch];
  } else chaseAim = null;
  if (leaveRefused(me, cmd.b, lastCmdB)) hud.feed(LEAVE_REFUSED); // E / OUT mid-race: the server keeps us in; say so
  lastCmdB = cmd.b;
  return cmd;
};

// Damage direction arcs: where recent hits came from (attacker eye at the
// shot), re-aimed every frame as we turn. Low HP: a heartbeat.
const dmgFrom = [];
const DMG_ARC_MS = 1500;
let nextBeat = 0, beatAt = -Infinity; // heartbeat times on fxClock (s): the low-HP rim pulses with it
function updateDamageHud(t) {
  if (testCtl.holdDamageArcs) t = Math.min(t, (dmgFrom.at(-1)?.at ?? t) + DMG_ARC_MS / 2); // tests: freeze them half-faded
  while (dmgFrom.length && t - dmgFrom[0].at > DMG_ARC_MS) dmgFrom.shift();
  const arcs = me ? dmgFrom.map((h) => {
    const dx = h.p[0] - me.pos[0], dz = h.p[2] - me.pos[2];
    // angle clockwise from straight ahead (yaw 0 faces -Z)
    const rel = Math.atan2(-dx, -dz) - me.yaw;
    return { a: -rel, k: 1 - (t - h.at) / DMG_ARC_MS, id: h.at };
  }) : [];
  if (arcs.length || hud.get().dmgArcs?.length) hud.set({ dmgArcs: arcs });
  const hp = hud.get().hp;
  if (me && !me.dead && !spectating() && hp > 0 && hp <= 25 && fxClock >= nextBeat) {
    sfx.heartbeat();
    beatAt = fxClock;
    nextBeat = fxClock + 0.6 + hp * 0.02;
  }
}

let lastSnapTick = -1;
let lastAck = -1; // the newest snapshot's acked command (coresAhead)
let lastRound = null; // the round state of the newest full snapshot (pose snapshots carry none)
// Commands per packet: the new one + up to 15 unacknowledged. Datagrams
// reorder: a packet overtaken by newer ones loses nothing as long as the newer
// ones still carry its commands (4 lost input whenever a packet was overtaken
// by 4+; net_fakereorder 100 cost 51 corrections in 8 s).
const CMD_REDUNDANCY = 16;

// Weapon reconciliation, like the body's: our weapon state after each command,
// compared with the server's at its ack; on a difference, adopt the server's
// and replay the commands it hasn't applied yet (quietly: no sounds, no HUD).
const weaponHist = new Map(); // seq -> {tick, w}
const wkey = (w) => JSON.stringify([Object.keys(w.slots || {}).sort().map((k) => [k, w.slots[k]?.id, w.slots[k]?.ammo, w.slots[k]?.reserve]), w.cur, w.ns, w.ce, w.re, !!w.trig, w.bl || 0, w.bo || 0, w.ri || 0, w.ri ? w.ls || 0 : 0, !!w.ca, w.ub || "", w.pin || 0]);
function recordWeapons(seq) {
  weaponHist.set(seq, { tick: arsenal.tickN, w: arsenal.wstate() });
  if (weaponHist.size > 1100) weaponHist.delete(weaponHist.keys().next().value);
}
const replayBody = { vel: [0, 0, 0], crouched: false, onGround: true };
function reconcileWeapons(ack, server) {
  const rec = weaponHist.get(ack);
  if (!rec || wkey(rec.w) === wkey(server)) return false;
  let speedChanged = false;
  predictor.stats.weaponCorrections = (predictor.stats.weaponCorrections || 0) + 1;
  const keep = {}; // cosmetics and queued input: not part of the replayed state
  for (const k of ["kick", "flash", "bob", "raise", "swing", "cock", "cockLob", "burst", "scoped", "zoomWant", "pendingSwitch", "pendingReload", "last"]) keep[k] = arsenal[k];
  arsenal.quiet = true;
  // The unacknowledged commands run after the snapshot's tick: frozen as its round says.
  const frozen = lastRound?.ph === "freeze" || !!lastRound?.load; // a map load holds the world too
  try {
    arsenal.setWstate(server, rec.tick);
    for (const c of predictor.pendingCmds()) {
      const sp = arsenal.moveSpeed(); // the body replay moves at the corrected speed (a drink the server just sold us)
      if (sp !== c.speed) { c.speed = sp; speedChanged = true; }
      arsenal.tick(simDt, !!(c.b & BTN.FIRE), replayBody, () => {}, false, { w: c.w, reload: !!(c.b & BTN.RELOAD), frozen, use: c.use, alt: !!(c.b & BTN.ALT) });
      weaponHist.set(c.seq, { tick: arsenal.tickN, w: arsenal.wstate() });
    }
  } finally {
    arsenal.quiet = false;
    Object.assign(arsenal, keep);
  }
  arsenal.show();
  return speedChanged;
}

// One sim tick at wall time `now` (ms) for network-interpolated remotes.
function simTick(now) {
  prof.begin("remotefx");
  stepRemoteFx(now); // first: they animate while we're dead too (deathcam)
  prof.end();
  if (me && map && !spectating()) {
    const cmd = buildCmd();
    prevView = viewOf(me);
    const b = cmd.b;
    // Send it (the server runs the same command) and keep it for replay.
    cmd.yaw = round5(cmd.yaw); cmd.pitch = round5(cmd.pitch); // exactly what the server gets
    if (me.dead) { prevButtons = b; vmPrev = vmCur; return; } // dead: no input until the server respawns us
    // Every command says which server tick the other players were drawn at:
    // the server traces its shots and collides its movement with them there
    // (lag compensation), and so does the prediction (cmd.peers, kept for replays).
    // testCtl.viewTick (lockstep cases): the view tick pinned to the server's
    // tick (the wall clock that viewTick reads would make it machine-speed
    // dependent), at most the newest snapshot as viewTick is.
    const view = testCtl.viewTick !== undefined && lastSnapTick >= 0 ? Math.min(testCtl.viewTick, lastSnapTick) : remotes.viewTick(now);
    const vt = Math.round(view * 100) / 100 || undefined;
    // The cores: the newest snapshot's players moved on to when the server runs this command.
    prof.begin("peers");
    // Riders of a mover where the mover is at this command's time (the server's peersOf, peerPos).
    const ft = predictor.cmdTime(cmd.seq), placed = placePeers(predictor.peers, (fr, l) => remotes.place(fr, l, ft));
    const cores = coresAhead(placed, (id) => remotes.velocity(id), lastAck >= 0 ? cmd.seq - lastAck : 0);
    cmd.peers = vt === undefined ? placed : peersAt(remotes.sampleAt(vt, true, ft), myId, serverCvars.mp_solid_players !== "0", cores);
    cmd.cars = vt === undefined ? predictor.cars : cars.discsAt(vt, me.car || 0); // the cars as drawn at vt (= server carDiscsAt), kept for replays
    prof.end();
    cmd.wire = { s: cmd.seq, f: cmd.f, r: cmd.r, y: cmd.yaw, p: cmd.pitch, b, vt, w: cmd.w };
    // The fire press's command: the shot goes where the view was at the click (Go ShotView).
    if (b & BTN.FIRE && !(prevButtons & BTN.FIRE) && clickView) Object.assign(cmd.wire, { sv: true, sy: round5(clickView[0]), sp: round5(clickView[1]) });
    if (b & BTN.FIRE && !(prevButtons & BTN.FIRE)) clickView = null;
    // Each packet also repeats the unacknowledged commands (CMD_REDUNDANCY),
    // so a lost or overtaken packet costs nothing (the server ignores seqs it
    // already has and slots late ones in): the protocol never relies on every
    // packet arriving, or arriving in order.
    prof.begin("send");
    const resend = predictor.pendingCmds().slice(-(CMD_REDUNDANCY - 1)).map((c) => c.wire);
    if (net.open) net.send({ t: "cmd", cmds: [...resend, cmd.wire] });
    prof.end();
    netDebug.sent(cmd.seq, !!(b & BTN.FIRE), performance.now());
    predictor.push(cmd);
    vmPrev = vmCur;
    lastStepSeq = cmd.seq;
    const before = testCtl.onCmd && { pos: [...me.pos], vel: [...me.vel] }; // test API: collideProbe
    prof.begin("step");
    const { ev, vm } = stepLocal({ phys, arsenal, me, cmd, prevB: prevButtons, dt: simDt, t: predictor.cmdTime(cmd.seq), peers: cmd.peers, boats: predictor.boats, cars: cmd.cars, shoot: (w) => shoot(w, now, cmd.wire), zoomHeld: down("+zoom") && inPlay(), sites: map.sites || [], items: items.map((it) => it.p) });
    prof.end();
    vmCur = vm;
    testCtl.onCmd?.({ cmd, vt, before, me, drawn: vt === undefined ? null : remotes.sampleAt(vt) });
    Object.assign(myGaitPrev, myGait);
    // our steps in our frame (a ship's travel off), as the server's (simtick.go runCmd): in a car's or boat's seat none, on a
    // boat's deck only our steps on it (ev.gait, localsim moveCmd): the vehicle's motion isn't walking
    const gt = predictor.cmdTime(cmd.seq), gm = ev.gait ?? gaitMove(map, me, prevView.pos, gt, gt + simDt);
    gaitStep(myGait, gm[0], gm[1], gm[2], { onGround: me.onGround, crouch: me.crouched, id: myId }); // drawn only in free cam
    if (TEST) testCtl.myGaitAmp = Math.max(testCtl.myGaitAmp || 0, myGait.amp || 0); // the most it swung (testapi myGaitAmp; reset there)
    cmd.pos = [...me.pos]; // predicted result, compared with the server's when acked (cl_netdebug)
    predictor.predicted(cmd, me); // its record: a snapshot that agrees needs no replay (predict.js)
    recordWeapons(cmd.seq);
    prevButtons = b;
    ownCarFx = me.car && me.carState ? carFxOf(me.carState, cmd.f, b) : 0;
    if (ev.jumped) sfx.jump();
    if (ev.launched) sfx.launch(); // a launch pad (internal/sim zones.go)
    if (ev.landed) sfx.land(ev.landed);
    if (ev.splash) sfx.splash(ev.splash);
    if (ev.hook) [null, sfx.hookFire, sfx.hookMiss, sfx.hookRelease, sfx.gravFlip][ev.hook]?.(); // the Gravity Override (internal/sim hook.go)
    if (ev.wrapped) { // walked over an edge onto the next face (internal/sim gravity.go edgeWrap): the view turns with the body
      me.yaw += ev.turn;
      roll.twist(ev.turn);
      sfx.gravFlip();
    }
    for (let i = 0; i < ev.steps; i++) sfx.footstep();
  }
  for (const im of impacts) im.life -= simDt;
  while (impacts.length && impacts[0].life <= 0) impacts.shift();
}

function stepRemoteFx(now) {
  // Remote animation state (everyone else: players, bots, whoever we spectate):
  // footsteps from the interpolated movement (the gait itself is replicated: r.g).
  for (const r of alive(remotes.sample(now))) {
    const fx = fxFor(r.id);
    if (fx.last) {
      const d = Math.hypot(r.p[0] - fx.last[0], r.p[2] - fx.last[2]);
      if (fx.speed > 4.2) { fx.stride += d; if (fx.stride > 2.2) { fx.stride = 0; sfx.footstep(spatial(r.p)); } }
    }
    fx.speed += (r.v - fx.speed) * (1 - Math.exp(-simDt * 12));
    fx.last = r.p;
    fx.flash = Math.max(0, fx.flash - simDt);
    fx.crouch += ((r.c ? 1 : 0) - fx.crouch) * (1 - Math.exp(-simDt * 18));
  }
}

const lerp = (a, b, t) => a + (b - a) * t;
const VM_LERP = ["bobX", "bobY", "kick", "raise", "bolt"];
function viewmodelAt(alpha) {
  if (!vmCur) return null;
  if (!vmPrev || vmPrev.id !== vmCur.id) return vmCur;
  const v = { ...vmCur };
  for (const k of VM_LERP) v[k] = lerp(vmPrev[k], vmCur[k], alpha);
  return v;
}

let last = performance.now();
// Muzzle lights run on the frame clock (the harness's fixed dt in lockstep), so a
// snapshot mid-flash is the same every run.
let flashClock = 0;
let sinceDrawn = 0;
let simBehind = false, skippedDraws = 0; // catchUp's backlog carried: frames not drawn for it (testapi state skippedDraws)
const SKIP_DRAW_MAX_S = 0.1;
// A shot's muzzle light: a little ahead of the eye along the aim (pulled back when a
// wall is closer, so the flash floods from our side of it). Weapon class decides the look;
// it casts shadows if it makes the budget (own: our shots rank first).
function muzzleLight(id, eye, yaw, pitch, own = false, frame = null) {
  const ml = muzzleLightOf(id);
  if (!ml || !eye || !settings.get().r_muzzle_light) return;
  prof.begin("raycast");
  const b = basis(yaw, pitch, frame), hit = phys.raycast(eye, b.fwd, MUZZLE.ahead + MUZZLE.wallGap);
  prof.end();
  const { pos, dir } = muzzlePose(eye, yaw, pitch, hit ? hit.t : null, frame); // at the muzzle, shining forward
  prof.begin("add");
  gfx.addDynamicLight({ ...ml, shadow: true, own, pos, dir }, flashClock);
  prof.end();
}
// An effect's light (the cars' weapons: cargear.js GEAR_LIGHT; fires and grenade blasts:
// nades.js NADE_LIGHT; burning cars: models/car.js damageLight): a flash, or a moving
// light (f.key) added again every frame while it lasts. r_fx_lights, under r_muzzle_light.
function fxLight(f) {
  const s = settings.get();
  if (!s.r_muzzle_light || !s.r_fx_lights) return;
  prof.begin("fxlight");
  gfx.addDynamicLight(f, flashClock);
  prof.end();
}
function remoteMuzzleLight(id, w) {
  prof.begin("sample");
  const now = performance.now(), r = seated(remotes.sample(now), now).find((x) => x.id === id);
  prof.end();
  if (r) muzzleLight(w, above(r.p, r.gv | 0, r.c ? EYE_CROUCH : EYE), r.yaw, r.pitch, false, frameOf(r.gv));
}
// Advance by dt seconds (wall clock, or the harness's fixed dt), run the due
// sim ticks, then draw unless draw is false (or the GPU queue is full). Returns whether it drew.
// One frame: a profiler frame (engine/prof.js), its steps in sections.
function frame(now, fixedDt, draw = true) {
  prof.frame();
  prof.begin("frame");
  const t0 = performance.now();
  try { return frameSteps(now, fixedDt, draw); } finally {
    prof.end();
    // A frame over LONG_FRAME_MS (the game near frozen: tk_20e0417d): said on the console with
    // what we drove and where, counted for the tests (testapi longFrames).
    const ms = performance.now() - t0;
    if (ms > LONG_FRAME_MS) {
      longFrames++;
      const c = me?.carState;
      console.error(`long frame: ${Math.round(ms)} ms (map ${map?.name}, car ${me?.car || 0}${c ? `, pos ${Array.from(c.pos, (v) => v.toFixed(1))}, vel ${Array.from(c.vel, (v) => v.toFixed(1))}` : ""}, sim backlog ${simAcc.toFixed(3)} s)`);
    }
  }
}
const LONG_FRAME_MS = 2000;
let longFrames = 0;
function frameSteps(now, fixedDt, draw) {
  prof.begin("link");
  const dt = fixedDt ?? Math.min(0.25, (now - last) / 1000);
  last = now;
  flashClock += dt;
  if (!TEST || net.cut) linkClock += dt * 1000;
  if (replay) tickReplay(dt);
  else updateLink();
  if (touchRecaptures(hud.get(), { touch: input.touch, captured: input.locked, wantPlay })) input.lock(); // touch: no "tap to play" (cursor.js)
  updateTouchDrive();
  prof.end();
  prof.begin("input");
  if (TEST && testCtl.thumb) testCtl.thumb(); // testapi thumbDrive: a scripted thumb on the touch layer
  const latch = performance.now(); // input is sampled from here on

  if (me && map && !observing()) {
    const [mx, my] = input.takeMouse();
    const zoom = arsenal.scoped && arsenal.weapon()?.scope;
    const rpc = radPerCount() * (zoom ? zoomSensitivity(zoom.fov, BASE_FOV, settings.get().zoom_sensitivity_ratio) : 1), inv = settings.get().m_invert_y ? -1 : 1;
    // A fire press since the last frame: the view at that moment (CS2 subtick), for the command
    // that carries the press (simTick): the frame's start plus the counts pending when it went down.
    for (const [code, c] of [...Object.entries(settings.get().binds), [TOUCH + "+attack", "+attack"]]) {
      const at = c === "+attack" && input.takePress(code);
      if (at) clickView = [me.yaw - at[0] * rpc, Math.max(-1.55, Math.min(1.55, me.pitch - at[1] * rpc * inv))];
    }
    me.yaw -= mx * rpc;
    me.pitch = Math.max(-1.55, Math.min(1.55, me.pitch - my * rpc * inv));
    looked = mx !== 0 || my !== 0;
  } else {
    // Observing (or attract mode): the mouse and movement keys drive the observer camera.
    const [mx, my] = input.takeMouse();
    input.pressedAt = {}; clickView = null; // no shot from a click made while not in a body
    looked = false;
    if (observing() && inPlay()) {
      const rpc = radPerCount(), inv = settings.get().m_invert_y ? -1 : 1;
      const d = (cmd) => (down(cmd) ? 1 : 0);
      observer.update(dt, [-mx * rpc, -my * rpc * inv], { f: d("+forward") - d("+back"), r: d("+moveright") - d("+moveleft"), up: 0, fast: !!d("+speed") });
    } else if (observing()) observer.update(dt, [0, 0], { f: 0, r: 0, up: 0, fast: false });
  }
  prof.end();
  prof.begin("predict"); // our commands: built, sent, predicted (simTick)
  simAcc += dt * (testCtl.clockScale ?? 1); // harness: a client clock running fast/slow
  // catchup.js: the ticks owed, within a per-frame budget (a slow tick can't spiral into a
  // frozen game); test pages keep every tick (deterministic) unless testCtl.catchupBudget.
  // Behind (a backlog carried from the last frame): a bigger budget, and the frame isn't drawn
  // while still behind (below: at least one drawn every SKIP_DRAW_MAX_S): the sim's ticks are
  // commands the server runs, drawing is ours to skip (tk_e6e1b1f1).
  const budget = TEST ? testCtl.catchupBudget ?? Infinity : CATCHUP_BUDGET_MS;
  const cu = catchUp(simAcc, simDt, (acc) => simTick(now - acc * 1000), () => performance.now(),
    simBehind ? Math.max(budget, CATCHUP_BEHIND_BUDGET_MS) : budget, MAX_TICKS);
  simAcc = cu.acc; simBehind = cu.behind;
  if (TEST) { testCtl.simTicks = (testCtl.simTicks || 0) + cu.ticks; testCtl.droppedTicks = (testCtl.droppedTicks || 0) + cu.dropped; }
  const alpha = Math.min(1, Math.max(0, simAcc / simDt));
  // The reconciliation offset eases out (and is watched: predict.js re-syncs a
  // stuck one) while we play a body; dead, spectating or observing, it's dropped.
  if (!testCtl.noDecay) predictor.decay(dt, !!me && !observing()); // noDecay: tests of the safety net (the old bug: never eased out)
  prof.end();
  prof.begin("world"); // effects, rounds, nades, debris, sounds of the world

  // Render-only cosmetics: per frame, dt-correct.
  for (let i = puffs.length - 1; i >= 0; i--) {
    const p = puffs[i];
    p.life -= dt;
    if (p.life <= 0) { puffs.splice(i, 1); continue; }
    for (let a = 0; a < 3; a++) p.p[a] += p.v[a] * dt * 2;
    p.v[1] -= dt * 3;
    p.size = 0.14 * (p.life / 0.4);
  }
  stepBurst(bursts, dt);
  fxClock += dt;
  while (hurtHits.length && fxClock - hurtHits[0].at > Math.max(VIGNETTE_S, FLINCH_S)) hurtHits.shift();
  rounds.update(dt, now, map);
  ghostRecord(now); // our run for the ghost (ghost.js)
  spawnScreen();
  hums.update(map, me?.pos ?? null); // escalators hum where the map has them
  boats.sound(me?.pos ?? null, performance.now()); // moving boats' outboards
  cars.sound(me && !me.dead ? me.pos : null, performance.now(), ownCar, !!hud.get().car?.pit); // the cars' engines, the boost, the pit lane's wrench
  editorTick(); // the map editor: on while we fly in an edit session
  nades.update(dt);
  carGear.update(dt);
  segfault.update(dt);
  debris.update(dt, rounds.state, map?.name);
  draw = draw && gfx.canRender(); // r_gpu_fence: keep the sim running, skip the frame
  updateDamageNumbers(dt, draw);
  prof.end();
  prof.begin("mapload");
  loadGfxMap(); // also on frames not drawn (tests step without drawing)
  stepSwap(); // a renderer being made: its map, its compiles, the handover once it is ready
  updateLoad();
  prof.end();
  sinceDrawn += dt; // the crosshair eases over the time since it was last drawn (frames may skip drawing)
  if (draw && simBehind && sinceDrawn < SKIP_DRAW_MAX_S) { draw = false; skippedDraws++; } // the sim first
  if (draw) { prof.begin("render"); render(now, alpha, latch, sinceDrawn); prof.end(); sinceDrawn = 0; }
  return draw;
}

// A new map: the simulation takes it at once; the renderer a frame later, so
// the loading screen paints before the build (light grid, meshes) blocks, and
// the screen stays up until the map's shader has compiled (in the background
// where the driver can) and the map is drawn.
let gfxMapDue = null, gfxMapWait = 0;
function loadMap(m, { edit = false } = {}) {
  map = m; phys.setMap(m);
  setTeamMode(m.mode); // Earth and the Moon in tickets mode (assets/teams.js)
  applyRules();
  [mapLo, mapHi] = MapBounds(m.boxes); // wallbangs: the map's shell
  mapTree = BoxTree(m.boxes);
  // A lockstep page builds at once (gl.js syncLoad: its readiness must not wait for a frame).
  gfxMapDue = m; gfxMapWait = edit || globalThis.__vclock ? 0 : 1;
  if (globalThis.__vclock) loadGfxMap();
  hud.set({ map: m.name, ...(edit ? {} : { loadingMap: m.name }), teamCap: Math.floor((m.maxPlayers || 0) / 2) }); // an edit: no loading screen
  if (!edit) updateLoad(); // the loading screen at once, not on the next frame
}
// ---- the map editor (Custom maps 4: editor.js over the server's edit session) ----
// On while we fly in an edit session (noclip, as an admin): its tools take the
// mouse buttons and their keys, its ops go out as admin commands, its
// selection, handles, previews, zones and the other editors are drawn.
const EDIT_MATERIALS = MATERIALS.map((m) => m.name).filter((n) => n !== "water" && n !== "escalator"); // water volumes and escalators aren't boxes to paint
const editor = createEditor({
  send: (cmd, args) => net.send({ t: "rcon", cmd, args }),
  pick(o, d) { // the nearest map box the view ray hits: its index, distance and face normal
    let best = null;
    (map?.boxes || []).forEach((b, i) => {
      const [t, , face] = RaySolid(o, d, b);
      if (face >= 0 && t <= 200 && t < (best?.t ?? Infinity)) best = { i, t, n: FaceNormal(b, face, d) };
    });
    return best;
  },
  map: () => map, materials: EDIT_MATERIALS, weapons: Object.keys(WEAPONS),
});
let editorPresAt = 0, editorPres = "", editorHud = "";
function editorTick() {
  editor.setActive(!!(me && map && me.noclip && hud.get().admin && !spectating() && !replay));
  if (editor.active) editor.frame(eyePos(), basis(me.yaw, me.pitch, frameOf(me.grav)).fwd);
  const h = editor.hud(), hj = JSON.stringify(h);
  if (hj !== editorHud) { editorHud = hj; hud.set({ editor: h }); }
  if (!editor.active) return;
  // Our presence for the other editors: when it changes (10 Hz at most), and every second.
  const pres = JSON.stringify(editor.presence()), t = performance.now();
  if ((pres !== editorPres && t - editorPresAt >= 100) || t - editorPresAt >= 1000) {
    editorPres = pres; editorPresAt = t;
    net.send({ t: "editpresence", ...editor.presence() });
  }
}

// The map editor's revision of our map (mapdelta, mapsync; 0: not edited),
// and asking for the whole map when it falls behind the snapshots' (once a second at most).
let mapRev = 0, mapAskedAt = -Infinity;
function askMap() {
  const now = performance.now();
  if (now - mapAskedAt < 1000) return;
  mapAskedAt = now;
  net.send({ t: "mapget" });
}
// The rules in force (the map's pins over the server cvars, rules.js) into
// the movement the prediction runs, as the server's moveRules.
function applyRules() {
  const rules = effectiveCvars(serverCvars, map), mr = moveRules(rules);
  phys.setMovement(mr);
  gravK = MoveRules_GravK(mr); // the environment's gravity, a share of the default (grenades drawn between snapshots fall by it)
  hud.set({ mapRules: map?.rules ?? null, rules, energyMax: mr.hook.energy });
}
const gfxMapOf = (m) => (m.signs?.length ? { ...m, boxes: [...m.boxes, ...signBoxes(m.signs)] } : m); // still signs: part of the map's mesh (assets/models/signs.js)
function loadGfxMap() {
  if (gfxMapDue && gfxMapWait-- <= 0) { gfx.setMap(gfxMapOf(gfxMapDue)); gfxMapDue = null; }
  if (!gfxMapDue && hud.get().loadingMap && !gfx.loading()) hud.set({ loadingMap: null });
}

// When to draw the movers (escalator treads): playing, at our own predicted
// command clock between the last two commands (as our drawn body), so what we
// stand on is exactly what we see under us; otherwise on the server's clock
// as the remotes are drawn.
let lastStepSeq = 0;
function moverTime(now, alpha) {
  if (me && !me.dead && !observing() && lastStepSeq) return predictor.cmdTime(lastStepSeq) + alpha * simDt;
  return remotes.viewTick(now) * simDt;
}

// The crosshair's CSS: --gap, the lines' inner tips (px from the screen centre).
// testCtl.crosshair: what was drawn, and where the next shot's cone sits (test API).
const crosshair = createCrosshair();
let crosshairCss = "";
function drawCrosshair(cone, dt) {
  const c = crosshair.update(cone, dt);
  testCtl.crosshair = { gap: c.gap, r: c.r, x: c.x, y: c.y };
  const css = c.gap.toFixed(1) + "px";
  if (css === crosshairCss) return;
  crosshairCss = css;
  document.documentElement.style.setProperty("--gap", css);
}

const scannerGag = createScannerGag(); // the terminal's security scanner beeps at you (ships.js)
const voiceSpots = createVoiceSpots(); // stand at a map's voice spot, hear its line (the monument's sigh)
let departureShown = null; // the HUD's departure board as last set (ships.js departureHud)
const crew = createCrew(); // MVP-1's crew and the Moon's PA (ships.js)
let roster = []; // the last full snapshot's players (signs: the first-class seat)
let carShown = null; // the HUD's car badge as last set (cars.js carHud)
let chaseSelf = null; // the chase camera: draw our own body (where, crouched) this frame
let energyShown = -1; // the HUD's hook meter, whole units (-1: no boots)
let boatShown = null; // the HUD's boat badge as last set (game/boatseat.js)
function render(now, alpha, latch, dt = 0) {
  if (hud.get().garageOpen) { garageFrame(dt); return; } // the garage's own renderer draws instead (garagescene.js)
  prof.begin("view"); // camera, crosshair, damage HUD
  updateDamageHud(performance.now());
  const en = me?.boots && !me.dead && !observing() ? Math.round(me.energy) : -1; // the predicted meter (internal/sim hook.go)
  if (en !== energyShown) { energyShown = en; hud.set({ energy: en }); }
  const time = testCtl.pinnedTime ?? now / 1000;
  chaseSelf = null;
  let eye, yaw, pitch, frame = null, camFar, camHaze, viewmodel = null, watched = null, watchFirst = false; // frame: the view's own (a gravity of our own: engine/gravity.js); camFar, camHaze: a free or overview camera's far plane (m; the renderer's 400 when unset) and fog scale (1 unset)

  if (me && map && !observing()) {
    const pv = prevView || viewOf(me);
    let pos = pv.pos.map((v, i) => lerp(v, me.pos[i], alpha) + predictor.error[i]); // + smoothed reconciliation error
    ownBoat = null;
    if (me.ride && me.boat && !me.dead) {
      if (me.seat === 0) { // driving: our boat where we predict it (as our body), not where the last snapshot had it
        const pb = pv.boat || me.boat;
        ownBoat = { id: me.ride, p: pb.pos.map((v, i) => lerp(v, me.boat.pos[i], alpha) + predictor.error[i]), y: lerpAngle(pb.yaw, me.boat.yaw, alpha), v: me.boat.vel };
      } else { // a passenger: in our seat (or where we stand on its deck) on the boat as drawn
        const b = boats.list.find((x) => x.id === me.ride);
        const drawn = b && { pos: boats.drawnPos(b, now), yaw: b.y };
        if (b && me.seat === SeatDeck && me.deck) pos = DeckWorld(drawn, (pv.deck || me.deck.pos).map((v, i) => lerp(v, me.deck.pos[i], alpha)));
        else if (b) pos = SeatWorld(drawn, me.seat);
      }
      // Our view turns with the boat (as a body carried on it: our heading on board stays).
      const y = ownBoat ? ownBoat.y : boats.list.find((x) => x.id === me.ride)?.y;
      if (y !== undefined && rideView?.id === me.ride) me.yaw += Math.atan2(Math.sin(y - rideView.y), Math.cos(y - rideView.y));
      rideView = y !== undefined ? { id: me.ride, y } : null;
    } else rideView = null;
    ownCar = null;
    if (me.car && me.carState && !me.dead) { // driving: our car where we predict it, between the last two commands
      const c = me.carState, pc = pv.car?.id === me.car ? pv.car : c;
      const y = lerpAngle(pc.yaw, c.yaw, alpha);
      ownCar = { id: me.car, fwd: CarFwdSpeed(c), fx: ownCarFx, // fwd: along its real nose (shared: up a loop's side too)
        car: { ...c, pos: pc.pos.map((v, i) => lerp(v, c.pos[i], alpha) + predictor.error[i]), yaw: y, pitch: lerp(pc.pitch, c.pitch, alpha), roll: lerp(pc.roll, c.roll, alpha), steer: lerp(pc.steer, c.steer, alpha) } };
      // A stunt car under the chase camera: the view's frame turned with it (carcam.js stuntFrame),
      // and its heading taken in that frame (the world heading flips over a loop's top).
      // A new car or the car put somewhere else (a respawn at the last gate, carreset, put home:
      // more than CAM_JUMP in a frame): the camera starts over there, lined up with the car.
      // First person in a stunt car (cl_carcam 0): the view in the car's own frame (carcam.js
      // carFrame: our yaw/pitch a look off its forward; it pitches and rolls with the car).
      const stuntQ = c.q && (c.q[0] || c.q[1] || c.q[2] || c.q[3]), fp = !settings.get().cl_carcam && !testCtl.camera && !!stuntQ;
      const camMode = fp ? "first" : "chase"; // switching: me.yaw changes frame, so the view starts over too
      const jumped = !camCar || camCar.id !== me.car || camCar.mode !== camMode || Math.hypot(...c.pos.map((v, i) => v - camCar.pos[i])) > CAM_JUMP;
      if (jumped) { stuntFrame(stuntCam, null, 0); carFrame(fpCam, null); chaseOcc.reach = null; carView = null; carFollow = null; }
      camCar = { id: me.car, pos: [...c.pos], mode: camMode };
      chaseFrame = settings.get().cl_carcam && !testCtl.camera ? stuntFrame(stuntCam, c.q, dt, tiltRoad(c.pos, !c.onGround)) : null;
      fpFrame = fp ? carFrame(fpCam, c.q, dt) : carFrame(fpCam, null);
      const hy = chaseFrame ? frameHeading(chaseFrame, c.q) : fpFrame ? frameHeading(fpFrame, c.q) : y;
      if (jumped && !testCtl.camera) { me.yaw = hy; me.pitch = FOLLOW_PITCH; }
      // Our view turns with the car (the gun still aims anywhere: the mouse turns it on top).
      if (carView?.id === me.car) me.yaw += Math.atan2(Math.sin(hy - carView.y), Math.cos(hy - carView.y));
      carView = { id: me.car, y: hy };
      // Follow: the view eases round to the car's heading (a look holds it a moment).
      if (carFollow?.id !== me.car) carFollow = { id: me.car };
      if (followOn() && !testCtl.camera) [me.yaw, me.pitch] = followView(carFollow, me.yaw, me.pitch, hy, dt, looked);
      if (TEST) testCtl.carcamOff = Math.round(Math.atan2(Math.sin(me.yaw - hy), Math.cos(me.yaw - hy)) * 180 / Math.PI * 10) / 10;
    } else { carView = null; carFollow = null; camCar = null; chaseFrame = stuntFrame(stuntCam, null, 0); fpFrame = carFrame(fpCam, null); if (TEST) testCtl.carcamOff = null; }
    frame = roll.update(dt, me.grav);
    if (fpFrame) frame = fpFrame; // first person in a stunt car: the car's frame (the eye over the seat along its up, below)
    eye = [pos[0], pos[1] + lerp(pv.eyeH, me.eyeH, alpha) + lerp(pv.eyeOff, me.eyeOff, alpha), pos[2]];
    if (frame) { const u = turn(frame, [0, eye[1] - pos[1], 0]); eye = [pos[0] + u[0], pos[1] + u[1], pos[2] + u[2]]; } // the eye swings round with the roll
    if (TEST) { // first person in a stunt car: the view's forward off the car's (deg), its up, the eye's distance from the car's centre (m)
      if (fpFrame) {
        const f = basis(me.yaw, me.pitch, fpFrame).fwd, cf = QRot(me.carState.q, [0, 0, -1]), cu = QRot(me.carState.q, [0, 1, 0]);
        const ang = (a, b) => Math.round((Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180) / Math.PI * 10) / 10;
        const cc = ownCar?.car.pos ?? me.carState.pos, mid = cc.map((v, i) => v + cu[i] * 0.6);
        testCtl.fpCam = { off: ang(f, cf), upOff: ang([fpFrame[4], fpFrame[5], fpFrame[6]], cu), up: [fpFrame[4], fpFrame[5], fpFrame[6]].map((v) => Math.round(v * 1e3) / 1e3), eyeIn: Math.round(Math.hypot(...eye.map((v, i) => v - mid[i])) * 100) / 100 };
      } else testCtl.fpCam = null;
    }
    const punch = arsenal.viewPunch(arsenal.tickN + alpha, recoilScale(), !!me.crouched);
    const fl = flinch(hurtHits, fxClock); // view only: aim stays me.yaw/me.pitch
    yaw = me.yaw - punch[1] + fl.yaw; pitch = me.pitch + punch[0] + fl.pitch;
    if (TEST) testCtl.view = { eye, yaw: me.yaw, pitch: me.pitch, vel: [...me.vel], t: now, grav: me.grav | 0, rolled: roll.settled };
    if (TEST && testCtl.skipGfx) { prof.end(); return; } // net probes: the view as computed, no GPU work (slow CI runners)
    viewmodel = viewmodelAt(alpha);
    if (viewmodel) viewmodel.frame = frame;
    if (ownCar && settings.get().cl_carcam && !testCtl.camera) { // the chase camera: behind and over the car, looking where we aim
      eye = chaseEye(carSpec(me.carType), ownCar.car.pos, yaw, pitch, chaseFrame);
      { // never behind a road or a wall from the car (carcam.js unoccluded: a look up swung it under a loop's deck)
        const cq = ownCar.car.q, cu = cq && (cq[0] || cq[1] || cq[2] || cq[3]) ? QRot(cq, [0, 1, 0]) : [0, 1, 0];
        eye = unoccluded(chaseOcc, ownCar.car.pos.map((v, i) => v + cu[i]), eye, (o, d, maxT) => phys.raycast(o, d, maxT), dt);
      }
      if (chaseFrame) frame = chaseFrame;
      if (TEST) testCtl.chaseUp = chaseFrame ? [chaseFrame[4], chaseFrame[5], chaseFrame[6]].map((v) => Math.round(v * 1e3) / 1e3) : null;
      if (TEST) { const cc = testCtl.chaseCam ?? { frames: 0, bad: 0 }; testCtl.chaseCam = { frames: cc.frames + 1, bad: cc.bad + (eyeHidden(ownCar.car.pos, ownCar.car.q, eye) ? 1 : 0) }; } // the eye in or behind a road from the car (cumulative)
      viewmodel = null;
      const q = ownCar.car.q, stunt = q && (q[0] || q[1] || q[2] || q[3]);
      chaseSelf = { pos, crouch: 1, q: stunt ? q : null, aim: stunt && chaseAim ? chaseAim : [me.yaw, me.pitch] }; // a stunt car: turned with it, the aim in the world (me.yaw is in the chase frame)
    }
    // The crosshair (crosshair.js): centred, its gap covering the next shot's cone
    // around its true direction (the whole spray offset; the view shows only the punch).
    const [aimYaw, aimPitch] = recoilAngles(me.yaw, me.pitch, arsenal.sprayOffset(arsenal.tickN + alpha, recoilScale(), !!me.crouched), 1);
    const zoom = arsenal.scoped && arsenal.weapon()?.scope;
    drawCrosshair(shotCone({ camYaw: yaw, camPitch: pitch, yaw: aimYaw, pitch: aimPitch, spread: shotSpread(), fov: zoom ? zoom.fov : BASE_FOV, h: canvas.clientHeight || innerHeight }), dt);
  } else if (map && observing()) {
    ({ eye, yaw, pitch, frame = null, follow: watched, first: watchFirst, far: camFar, haze: camHaze } = observer.view(bodies(seated(remotes.sample(now), now)), map, dt));
    if (TEST) specCamProbe(watched, watchFirst, eye, frame, now);
    drawCrosshair({ x: 0, y: 0, r: 0, reach: 0 }, dt); // first-person follow: their spread isn't ours to know; a resting crosshair
  } else {
    // attract mode: slow orbit over the map
    const a = time * 0.08;
    eye = [Math.sin(a) * 34, 16, Math.cos(a) * 34]; yaw = a; pitch = -0.38;
  }
  camEar = { pos: eye, yaw, pitch, frame }; // where we hear from while observing
  showObserverHud(watched, watchFirst);
  const bh = me && map && !observing() ? boatHud(me, boats.list) : null, bk = bh && `${bh.role}${bh.seat}${bh.tiller}`; // the HUD's boat badge
  if (bk !== boatShown) { boatShown = bk; hud.set({ boat: bh }); }
  const ch = me && map && !observing() ? carHud(me, cars.list, CarBoardReach, map.pitLanes) : null, ck = ch && JSON.stringify(ch); // the speedometer, the car's HP, or E to get in
  if (ck !== carShown) { carShown = ck; hud.set({ car: ch }); }
  const dh = me && !me.dead && map?.departures?.length && !observing() ? departureHud(map, me.pos, moverTime(now, 1)) : null, dk = dh && JSON.stringify(dh); // MVP-1's departure board (ships.js); me.pos is at the end of our last command (alpha 1): the cabin a command earlier is up to a metre behind in the cross, and a passenger at its front wall read "not aboard"
  if (map?.scanners?.length && me && !me.dead && !observing() && scannerGag.enter(map, me.pos, time)) { sfx.scannerBeep(); voice.say("security_check"); }
  if (map?.voiceSpots?.length && me && !me.dead && !observing()) { const line = voiceSpots.enter(map, me.pos, time); if (line) voice.say(line); }
  if (dk !== departureShown) { departureShown = dk; hud.set({ departure: dh }); }
  if (map?.departures?.length && me && !me.dead && !observing()) { // the gate agent, the captain, the cabin crew, HR on the Moon (ships.js)
    for (const id of crew.step({ map, pos: me.pos, t: moverTime(now, 1), team: myTeam, sky: skyAt(map, me.pos), now: time, st: rounds.state })) voice.say(id);
  }
  prof.end();

  prof.begin("remotes"); // remote players: positions interpolated by the network clock, animation from the sim
  const sampled = seated(remotes.sample(now, moverTime(now, alpha)), now); // riders of a mover (a ship's cabin): in its frame, where the mover is drawn (net.js frames); drivers in their cars' seats, riders in their boats' as drawn (cars.js, boats.js)
  if (TEST) testCtl.drawn = { t: moverTime(now, alpha), remotes: sampled }; // what was drawn, on which movers' clock (rideStart's watch)
  const players = alive(sampled).map((r) => {
    const fx = fxFor(r.id);
    return { ...r, rgb: hexRgb(r.color), time, gait: r.g, t: r.t, flash: fx.flash, crouch: !!r.c }; // replicated state, gait included: the hit pose
  });

  // First-person follow: you are inside that player, so their body and name tag
  // go and their weapon is drawn as the viewmodel.
  const shown = watchFirst && !testCtl.camera ? players.filter((r) => r.id !== watched.id) : players;
  if (watchFirst && !testCtl.camera) {
    const fx = fxFor(watched.id);
    viewmodel = { id: WEAPONS[watched.w] ? watched.w : "prompt", bobX: 0, bobY: 0, kick: fx.flash * 4, flash: fx.flash, reload: 0, raise: 1, frame };
  }
  prof.end();
  prof.begin("scene"); // every solid to draw: players, corpses, items, nades, effects, debug
  const solids = shown.flatMap(playerParts);
  solids.push(...corpseSolids(sampled, now, time));
  if (observing() && observer.mode === "overview" && !observer.freeze) {
    // Overview: a big glowing dot above every player in their team colour.
    for (const r of players) solids.push({ m: chain(translate(r.p[0], r.p[1] + 4, r.p[2]), scale(2.6, 0.5, 2.6)), color: teamInfo(r.team)?.rgb ?? hexRgb(r.color), emit: 1 });
  }
  for (const r of players) solids.push(...ropeParts(r.p, r.gv, r.hk, r.rgb, time)); // the Gravity Override's hook lines
  if (me && !observing() && me.hook?.on && eye) { // ours, as predicted: from the gun hand (right of and below the eye)
    const b = basis(yaw, pitch, frame), hand = eye.map((v, i) => v + b.right[i] * 0.22 - b.up[i] * 0.25 + b.fwd[i] * 0.4);
    solids.push(...ropeParts(me.pos, me.grav, me.hook.at, hexRgb(myColor), time, testCtl.camera ? null : hand));
  }
  if (marksFor !== map || arcsK !== gravK) { marksFor = map; arcsK = gravK; marks = spawnMarks(map); arcs = padArcs(map, gravK); } // team start pads + buy-zone outlines; where the pads throw
  solids.push(...marks);
  solids.push(...padArcParts(arcs, time));
  solids.push(...pickupParts(lastRound?.pu, time)); // race power-ups (pickups.js)
  solids.push(...ghostFrame(now, time)); // the ghost of our best run on a race map (ghost.js)
  if (testCtl.solids) solids.push(...testCtl.solids); // test API: testSolids (e.g. see-through boxes for the tracer's overlay shadows)
  for (const it of items) solids.push(...itemParts(it.p, it.w, time));
  solids.push(...rounds.solids(players, time, now, watchFirst ? watched?.id : 0, map));
  solids.push(...nades.solids(time, now));
  solids.push(...carGear.solids(time, now));
  solids.push(...segfault.solids());
  for (const l of carGear.lights(now)) fxLight(l); // rockets, orbs, beams in flight: refreshed every frame
  solids.push(...boats.solids(time, now, ownBoat));
  solids.push(...cars.solids(time, now, ownCar, (id) => (id === myId ? me?.yaw : sampled.find((r) => r.id === id)?.yaw ?? null)));
  for (const l of nades.lights(now)) fxLight(l); // fire pools burning
  for (const l of cars.fireLights) fxLight(l); // burning cars and wrecks; boosted cars and their pad hits (padfx.js)
  if (TEST) { seatProbe = { own: null, remotes: [] }; for (const r of shown) if (r.q) seatProbe.remotes.push({ id: r.id, ...seatPose(r, r.q) }); testCtl.seatPoses = seatProbe; } // seated bodies in stunt cars: drawn and hit pose up vs the car's (cars.js seatPose)
  if (TEST && testCtl.seatGap) seatGapProbe(testCtl.seatGap, cars.drawn, shown); // seated remotes vs their cars' seats as drawn (testapi seatGapStart)
  if (chaseSelf && me && !testCtl.camera) { const st = { id: myId, team: myTeam, p: chaseSelf.pos, yaw: chaseSelf.aim[0], pitch: chaseSelf.aim[1], rgb: hexRgb(myColor), time, crouch: 1, gait: lerpGait(myGaitPrev, myGait, alpha), t: time, gv: 0, q: chaseSelf.q }; solids.push(...playerParts(st)); if (TEST) seatProbe.own = chaseSelf.q ? seatPose(st, chaseSelf.q) : null; } // the chase camera sees us in the seat (a stunt car's: turned with it)
  if (map?.signs?.length) { const st = moverTime(now, alpha); solids.push(...signSolids(map, { t: st, now: time, values: signValues(map, st, rounds.state, roster) })); } // signs on the rocket, live counters and clocks
  solids.push(...editor.parts(time));
  for (const p of puffs) solids.push({ m: chain(translate(...p.p), scale(p.size, p.size, p.size)), color: p.color, emit: 1 });
  for (const p of bursts) { const z = burstSize(p); solids.push({ m: chain(translate(...p.p), scale(z, z, z)), color: p.color, emit: p.emit }); }
  if (testCtl.camera) {
    // Free camera: the local player is drawn too, since we're not looking through their eyes.
    ({ eye, yaw, pitch, far: camFar, haze: camHaze } = testCtl.camera);
    if (me && !spectating()) solids.push(...playerParts({ id: myId, team: myTeam, p: me.pos, yaw: me.yaw, pitch: me.pitch, rgb: hexRgb(myColor), time, crouch: me.crouched ? 1 : 0, gait: lerpGait(myGaitPrev, myGait, alpha), t: time, gv: me.grav | 0, q: seatQ(me) }));
    viewmodel = null;
    frame = null;
  }
  for (const im of impacts) {
    for (const st of im.poses) for (const h of hitParts(st)) solids.push(...wireBoxIn(h.m, h.c, h.s, im.color));
    if (im.end) solids.push(...wireBox(im.end.map((v) => v - 0.05), im.end.map((v) => v + 0.05), im.color)); // impact point
  }
  if (settings.get().cl_showhitboxes) {
    // Exactly what the server ray-traces: the hittable model parts, posed from the replicated state.
    const who = players.map(poseOfRemote);
    if (testCtl.camera && me && !spectating()) who.push({ p: me.pos, yaw: me.yaw, pitch: me.pitch, crouch: me.crouched, team: myTeam, id: myId, gait: lerpGait(myGaitPrev, myGait, alpha), t: time });
    for (const st of who) for (const h of hitParts(st)) solids.push(...wireBoxIn(h.m, h.c, h.s, HITBOX_COLORS[h.region] || [1, 1, 1]));
  }


  // Scope state is read live (a toggle is immediate input, not sim state).
  const scoped = !!viewmodel && !watched && arsenal.scoped, scope = scoped && arsenal.weapon()?.scope;
  // A boost pad's push on our car (sim Car.Pad): the view widens a little (eased in fast, out slow).
  const padOn = !!(me && me.car && !me.dead && me.carState?.pad > 0 && !observing());
  if (padOn && !padWas) padHitAt = flashClock; // the push's first frame: the screen's flash (padfx.js padScreen)
  padWas = padOn;
  padKick += ((padOn ? 1 : 0) - padKick) * Math.min(1, dt * (padOn ? 8 : 2.5));
  { // the screen's edges glow lime with speed lines while pushed (padfx.js padScreen; cl_reduce_flash tones it down)
    const v = Math.round(padScreen(padKick, flashClock - padHitAt, !!settings.get().cl_reduce_flash) * 100) / 100;
    if (v !== padFxLevel) { padFxLevel = v; padFx.style.opacity = String(v); padFx.classList.toggle("on", v > 0); }
    if (TEST) testCtl.padScreen = v;
  }
  const viewFov = scope ? scope.fov : padKick > 0.01 ? BASE_FOV * (1 + PAD_FOV_KICK * padKick) : undefined;
  if (TEST) testCtl.padKick = Math.round(padKick * 100) / 100;
  const overlay = viewmodel && !scoped && !(editor.active && !watched) ? viewmodelParts(eye, yaw, pitch, viewmodel, viewmodel.id) : [];
  // GPU Drop: the box you (or the player you watch in first person) carry, under the left arm.
  const handId = watchFirst ? watched?.id : myId;
  if (viewmodel && !scoped && rounds.state?.gpus?.some((g) => g.st === "carried" && g.by === handId)) overlay.push(...gpuHandParts(eye, yaw, pitch, viewmodel, time));
  if (!testCtl.camera) eye = rounds.shakeEye(eye);
  prof.end();
  const castMarks = casingCasters.pick(debris.marks, eye, { dist: +settings.get().r_casing_shadow_dist, max: +settings.get().r_casing_shadow_max });
  if (TEST) testCtl.casingCasters = castMarks?.bits?.count ?? 0; // r_casing_shadow_dist / _max: how many cast
  gfx.frame({ eye, yaw, pitch, frame, time, solids, sky: skyAt(map, eye), overlay, fov: viewFov, far: camFar, haze: camHaze, latch, players: shown.map((r) => r.p), marks: debris.marks, shadowMarks: castMarks, dynNow: flashClock,
    moverTime: moverTime(now, alpha), noGL: TEST && testCtl.noGL });
  gfxCam = { eye, yaw, pitch, frame, fov: viewFov };
  if (!(TEST && testCtl.noGL)) gfxDrawn();
  prof.begin("hud"); // radar, screen effects, name tags (the Preact HUD renders on its own: section ui)
  const hs = hud.get(), cfg = settings.get();
  prof.begin("radar");
  radar.draw({
    map, me: me && !observing() ? { pos: eye, yaw } : null, team: spectating() ? "spec" : myTeam, players, spot,
    bomb: rounds.state?.bomb, gpus: rounds.state?.mode === "gpudrop" ? rounds.state.gpus : null, rotate: !!cfg.cl_radar_rotate, scale: cfg.cl_radar_scale, now,
    enabled: !!cfg.cl_radar && hs.screen === "playing", full: !!hs.scoreboard && hs.screen === "playing",
  });
  prof.end();
  const white = spectating() ? 0 : nades.whiteout(now), smoky = nades.smokeAt(eye);
  const shaded = !!hs.shades && !spectating(); // the sunglasses: a faint cool tint
  const fxKey = white > 0.005 ? `w${white.toFixed(2)}` : smoky > 0.005 ? `s${smoky.toFixed(2)}` : shaded ? "g" : "";
  if (fxKey !== screenFxKey) {
    screenFxKey = fxKey;
    screenFx.style.background = white > 0.005 ? "#fff" : smoky > 0.005 ? "rgb(176, 180, 186)" : "rgb(20, 34, 52)";
    screenFx.style.opacity = String(white > 0.005 ? white : smoky > 0.005 ? smoky * 0.97 : shaded ? 0.1 : 0);
  }
  updateHurtFx(hs);
  prof.begin("tags");
  updateTags(shown, eye, yaw, pitch, frame);
  updateCarReticle(now);
  prof.end();
  prof.end();
}

// The car's front weapon's aim reticle (carreticle.js; tk_258160c3): where a front shot
// from our car (as drawn) would hit, by the server's own ray; a ring sized to the distance,
// red on a car, dimmed when nothing is in range. Driving only, chase and first person.
const carReticle = document.createElement("div");
carReticle.className = "car-reticle";
document.getElementById("hud")?.before(carReticle);
let carReticleKey = "";
function updateCarReticle(now) {
  const c = ownCar?.car, g = me?.carGear;
  const it = c && g?.fi && !observing() && !replay && hud.get().screen === "playing" ? carItem(g.fi) : null;
  const a = it && carAim(carSpec(me.carType), c, it, phys.carShot, cars.drawnAt(now), me.car, (k) => carSpec(k)?.size);
  const s = a && gfx.project(a.at);
  if (TEST) { // the probe: the aim, and the client's own raycast along the same ray (the map: an independent check)
    const r = a && phys.raycast(a.o, a.d, it.range);
    testCtl.carAim = a ? { at: a.at.map((v) => Math.round(v * 100) / 100), t: Math.round(a.t * 100) / 100, hit: a.hit, item: it.id, screen: s ? [Math.round(s[0]), Math.round(s[1])] : null,
      rayOff: a.hit === "world" ? Math.round(Math.abs((r ? r.t : it.range) - a.t) * 1000) / 1000 : null } : null;
  }
  if (!s) { if (carReticleKey) { carReticleKey = ""; carReticle.style.display = "none"; } return; }
  const px = Math.round(reticlePx(s[2], innerHeight, BASE_FOV));
  const key = `${Math.round(s[0])},${Math.round(s[1])},${px},${a.hit}`;
  if (key !== carReticleKey) {
    carReticleKey = key;
    carReticle.style.display = "block";
    carReticle.style.width = carReticle.style.height = `${px}px`;
    carReticle.style.transform = `translate(${Math.round(s[0])}px, ${Math.round(s[1])}px) translate(-50%, -50%)`;
    carReticle.className = `car-reticle${a.hit === "car" ? " lock" : a.hit ? "" : " far"}`;
  }
  if (TEST && testCtl.carAim) { const b = carReticle.getBoundingClientRect(); testCtl.carAim.elOff = Math.round(Math.hypot(b.left + b.width / 2 - s[0], b.top + b.height / 2 - s[1])); testCtl.carAim.px = px; }
}

// Corpses: the dead topple over stiffly and lie there for the round, or shrink
// away in warmup (corpse.js), posed from the death tick in the snapshot.
function corpseSolids(sampled, now, time) {
  const tick = remotes.viewTick(now), out = [], ids = new Set();
  let drawn = 0;
  const dead = bodies(sampled).filter((r) => r.dead && r.dk);
  if (myCorpse && me?.dead && !spectating()) dead.push({ ...myCorpse, p: me.pos ?? myCorpse.p });
  segfault.fromState(dead.map((r) => ({ ...r, age: deathAge(r, tick) })), now); // a fall: the blast, once
  for (const r of dead) {
    const age = testCtl.corpseAge ?? deathAge(r, tick), pose = r.db ? null : corpsePose(age, r.dv); // tests can pin the pose; a fall's body went up in its blast
    ids.add(r.id);
    const before = corpseAge.get(r.id);
    corpseAge.set(r.id, age);
    if (!pose) continue;
    drawn++;
    const upright = playerParts({ id: r.id, team: r.team, p: r.p, yaw: r.yaw, pitch: 0, rgb: hexRgb(r.color), time, crouch: 0 });
    out.push(...corpseParts(upright, r.p, r.fy, pose, bodyRests));
    if (!r.dv && before !== undefined && landedBetween(before, age)) dustPuff(r.p, r.fy);
  }
  for (const id of corpseAge.keys()) if (!ids.has(id)) corpseAge.delete(id);
  testCtl.corpses = drawn;
  return out;
}

// A little cloud of dust along a body that just hit the floor.
function dustPuff(feet, fy) {
  const f = [-Math.sin(fy), -Math.cos(fy)];
  for (let i = 0; i < 10; i++) {
    const d = 0.2 + 1.6 * (i / 9), side = (i % 2 ? 1 : -1) * 0.5;
    const p = [feet[0] + f[0] * d - f[1] * side * 0.4, feet[1] + 0.05, feet[2] + f[1] * d + f[0] * side * 0.4];
    const j = ((i * 0.618) % 1) - 0.5; // a fixed spread per particle, no randomness
    puffs.push({ p, v: [-f[1] * side + j * 0.3, 0.6 + (j + 0.5) * 0.4, f[0] * side - j * 0.3], life: 0.4, size: 0.14, color: PALETTE.sand });
  }
}

// Taking hits: the red vignette on the attacker's side (re-aimed as we turn),
// and at low HP a grey rim that swells on each heartbeat.
const hurtFx = document.createElement("div");
hurtFx.className = "hurtfx";
document.getElementById("hud")?.before(hurtFx);
let hurtFxKey = "";
function updateHurtFx(hs) {
  const live = me && !observing() && hs.screen === "playing";
  const edges = live ? vignette(hurtHits, fxClock, (h) => (h.p ? relAngle(me.pos, me.yaw, h.p) : Math.PI)) : [];
  const low = live ? lowHpEdge(hs.hp, fxClock - beatAt) : 0;
  const bg = vignetteCss(edges, low);
  if (bg !== hurtFxKey) { hurtFxKey = bg; hurtFx.style.background = bg || "none"; }
  if (TEST) testCtl.hurtFx = { edges: edges.length, alpha: edges.reduce((a, e) => Math.max(a, e.a), 0), lowHp: low, flinchDeg: (({ yaw, pitch }) => Math.hypot(yaw, pitch) * 180 / Math.PI)(flinch(hurtHits, fxClock)), bursts: bursts.length };
}

// The observer HUD line: who you watch (name, team, HP, weapon, ammo), the
// camera mode, or the death cam caption. Only pushed to the HUD on change.
function showObserverHud(watched, first) {
  let o = null;
  if (observing()) {
    const f = observer.freeze, k = f && remotes.sample(performance.now()).find((r) => r.id === f.killer);
    const kk = f && f.killer ? k ?? known.get(f.killer) : null; // a dead killer is not in remotes; one who left is in neither
    o = f ? { freeze: true, killer: f.killer ? kk?.name ?? "someone" : "", killerTeam: kk?.team ?? "", weapon: WEAPONS[f.weapon]?.name ?? f.weapon ?? "",
      caption: deathCaption({ killer: f.killer ? kk?.name ?? "someone" : "", killerTeam: kk?.team ?? "", myTeam, weapon: f.weapon,
        weaponName: f.weapon === "bigdiff" ? "" : WEAPONS[f.weapon]?.name ?? f.weapon ?? "", self: !f.killer }) }
      : { mode: observer.mode, modeName: MODE_NAMES[observer.mode], first: !!first, dead: !spectating(),
        name: watched?.name ?? "", team: watched?.team ?? "", hp: watched?.hp ?? 0,
        weapon: watched ? WEAPONS[watched.w]?.name ?? "" : "", ammo: watched?.ammo ?? 0, res: watched?.res ?? 0 };
  }
  if (JSON.stringify(o) !== JSON.stringify(hud.get().observe ?? null)) hud.set({ observe: o });
}

// Floating damage numbers at server-reported hit points: rise and fade.
const dmgLayer = document.createElement("div");
dmgLayer.className = "tags dmg-layer";
document.body.appendChild(dmgLayer);
function updateDamageNumbers(dt, draw = true) {
  for (let i = damageNumbers.length - 1; i >= 0; i--) {
    const d = damageNumbers[i];
    d.life -= dt;
    if (!d.el) {
      d.el = document.createElement("div");
      d.el.className = `dmg dmg-${d.part}`;
      d.el.textContent = d.part === "head" ? `${d.text}!` : d.text;
      dmgLayer.appendChild(d.el);
    }
    if (d.life <= 0) { d.el.remove(); damageNumbers.splice(i, 1); continue; }
    if (!draw) continue;
    const rise = (1.2 - d.life) * 0.6;
    const s = gfx.project([d.at[0], d.at[1] + 0.3 + rise, d.at[2]]);
    d.el.style.display = s ? "" : "none";
    if (s) {
      d.el.style.transform = `translate(${s[0].toFixed(0)}px, ${s[1].toFixed(0)}px) translate(-50%, -100%)`;
      d.el.style.opacity = Math.min(1, d.life * 2).toFixed(2);
    }
  }
}

// Name tags (which ones: tags.js): teammates, an enemy under your crosshair
// and in sight, everyone when observing; overlapping far ones dropped.
function updateTags(players, eye, yaw, pitch, frame) {
  const view = { eye, yaw, pitch, frame, team: myTeam, observing: observing() || !!testCtl.camera };
  const tags = pickTags(view, players, map?.boxes ?? [], (w) => gfx.project(w), nades.smokeCores());
  testCtl.tags = tags.map((t) => t.name);
  const want = new Set(tags.map((t) => t.id));
  for (const [id, e] of tagEls) if (!want.has(id)) { e.el.remove(); tagEls.delete(id); }
  for (const t of tags) {
    let e = tagEls.get(t.id);
    if (!e) {
      const el = document.createElement("div");
      el.dataset.id = t.id;
      tagLayer.appendChild(el);
      tagEls.set(t.id, e = { el, name: null, color: null, opacity: null, transform: null });
    }
    // Only what changed goes to the DOM (each write costs a style recalc).
    const color = teamInfo(t.team)?.color ?? "#fff", opacity = t.alpha.toFixed(2);
    const transform = `translate(${t.x.toFixed(0)}px, ${t.y.toFixed(0)}px) translate(-50%, -100%)`;
    if (e.name !== t.name) e.el.textContent = e.name = t.name;
    if (e.color !== color) e.el.style.color = e.color = color;
    if (e.opacity !== opacity) e.el.style.opacity = e.opacity = opacity;
    if (e.transform !== transform) e.el.style.transform = e.transform = transform;
  }
}
const tagEls = new Map(); // id -> {el, and what was last written to it}

// The harness steps frames itself unless it asks for the live loop (testCtl.live).
const loop = createLoop((now) => (!TEST || testCtl.live ? frame(now) : false), settings);
createOverlay(loop, settings, () => net.ping, () => latencyReadout().join("\n"));

// The frame profiler (engine/prof.js) runs while an overlay shows its numbers
// (cl_showprof, cl_showfps: its pass costs) or a bench asks (testapi: profWant.bench).
const profWant = { bench: false };
const syncProf = (s = settings.get()) => prof.enable(!!(s.cl_showprof || s.cl_showfps || profWant.bench));
syncProf();
settings.subscribe(syncProf);
// What the verdict and the overlay's header need (gfx.info() is read once and cached).
function profEnv() {
  const l = loop.stats(), i = gfx.info();
  return { refreshMs: 1000 / l.hz, capMs: l.capMs, hidden: document.hidden, gpuTimer: i.timerQuery, gpuTimerMode: gfx.stats().gpuTimerMode, gpu: i.gpu, hz: l.hz,
    res: `${canvas.width}×${canvas.height} px (${innerWidth}×${innerHeight} CSS @${+devicePixelRatio.toFixed(2)})` };
}
const profView = createProfOverlay(prof, settings, profEnv);

// Latency / queue readout for the overlay and the Experimental options panel.
function latencyReadout() {
  const r = gfx.stats(), l = loop.stats(), i = gfx.info(), s = settings.get();
  const ms = (v) => (v == null ? "n/a" : `${v.toFixed(1)} ms`);
  const est = r.latchToGpuMs != null ? r.latchToGpuMs + (l.presented.avg || l.avg) : null;
  const shadows = r.shadowQuality ? `shadows q${r.shadowQuality} ${["grid", "tent", "disc"][r.shadowFilter] ?? "grid"} ${r.shadowCascades ?? 1}×${r.shadowSize}² (${(r.shadowTexelsCm || []).join("/")} cm) gpu ${ms(r.shadowGpuMs)}` : "shadows off";
  const lamps = r.lights ? `lights ${r.lightsActive}/${r.lights} in play · ${r.lightEntries} cell entries, ${r.lightGpuKB} KB, built ${r.lightBuildMs.toFixed(0)} ms · `
    + lampShadowText(r, ms)
    : "no map lights";
  const dyn = `dynamic lights (${r.dynFlood ? "flood + mask" : "shadow maps only"}) ${r.dynLights ?? 0} lit · ${r.dynLightsAdded ?? 0} added (${r.dynLightsDropped ?? 0} dropped, ${r.dynLightsUnshadowed ?? 0} without a shadow slot) · add ${ms(r.dynLightAddMs)} (peak ${ms(r.dynLightAddPeakMs)}, worst frame ${ms(r.dynLightFrameMsMax)}) · floods ${r.dynLightFloods ?? 0}, mask hits ${r.dynLightMaskHits ?? 0}, skipped ${r.dynLightMaskSkips ?? 0} · shadows ${r.dynShadows ?? 0}/${r.dynShadowBudget ?? 0} ${r.dynShadowSize ?? 0}², ${r.dynShadowRenders ?? 0} rendered (${r.dynShadowMapDraws ?? 0} map draws), cpu ${ms(r.dynShadowCpuMs)} gpu ${ms(r.dynShadowGpuMs)}`;
  const flag = (req, got) => (req ? (got ? "on" : "REFUSED") : "off");
  return [
    `rendered ${l.renderedFps} fps · shown ${l.presented.fps.toFixed(0)} fps · gpu frame ${ms(r.gpuFrameMs)}${gpuPlausible(r.gpuFrameMs, l.renderedFps > 0 ? 1000 / l.renderedFps : 0) ? "" : " (timer unreliable: more than the frame interval)"} · ${shadows}`,
    `in flight ${r.inFlight}${r.maxInFlight ? `/${r.maxInFlight} (skipped ${r.skipped})` : ""} · latch→gpu ${ms(r.latchToGpuMs)} · est. input→present ${ms(est)}`,
    lamps,
    dyn,
    ...(r.rt?.accel ? [accelText(r.rt.accel)] : []),
    `aa ${r.aa}${r.renderScale !== 1 ? ` · scale ${Math.round(r.renderScale * 100)}% (${r.target.join("×")})` : ""}`,
    `${gfxBackend === "webgl" ? "WebGL 2 (legacy)" : gfxBackend === "webgpu" ? "WebGPU" : "ray traced (WebGPU)"} on ${i.gpu}${gfxStart.fallback ? ` · WebGPU didn't start: ${gfxStart.fallback}` : ""}`,
    ...(i.caps ? [`webgl ${capsText(i.caps)}`] : []),
    ...(gpuLost.count ? [`WebGPU device lost ${gpuLost.count}x (last: ${gpuLost.last}), recovered ${gpuLost.recovered}x${gpuLost.fallback ? " · now WebGL: lost too often" : ""}`] : []),
    ...(r.limits?.length || r.glErrors?.length || gfxLost.count ? [`gl limits: ${r.limits?.join("; ") || "none"} · gl errors: ${r.glErrors?.join("; ") || "none"} · context lost ${gfxLost.count}x${gfxLost.last ? ` (last: ${gfxLost.last})` : ""}, restored ${gfxLost.restored}x`] : []),
    `desync ${flag(ctxFlags.desynchronized, i.desynchronized)} · power ${i.powerPreference} · fence ${r.maxInFlight || "off"}${!s.r_gpu_fence && r.maxInFlight ? " (default)" : ""} · late latch ${s.r_late_input ? "on" : "off"} · finish ${s.r_finish ? "on" : "off"}`,
  ];
}
sfx.setVolume(settings.get().volume);
settings.subscribe((s) => sfx.setVolume(s.volume));
sfx.setCaching(!!settings.get().snd_cache);
settings.subscribe((s) => sfx.setCaching(!!s.snd_cache)); // snd_cache: one-shots cached on first use (tk_76079f44)
// gpuTimer: how WebGL times the GPU for the profiler and the fps overlay (engine/gputimer.js: one
// query a frame on ANGLE-Metal, none for the fps overlay alone there); gpu: the renderer's info().gpu.
const gfxOptions = (s, gfxBackend, gpu) => ({
  gpuTimer: (TEST && testCtl.gpuTimer) || gpuTimerMode({ prof: !!s.cl_showprof || profWant.bench, fps: !!s.cl_showfps }, gpu), // testCtl.gpuTimer: __cs.gpuTimer (scenarios: the ANGLE-Metal mode anywhere)
  shadowQuality: s.r_shadow_quality, shadowSize: 2 ** Math.round(Math.log2(s.r_shadowmap_size)),
  shadowCascades: s.r_shadow_cascades, shadowFilter: { grid: 0, tent: 1, disc: 2 }[s.r_shadow_filter] ?? 1,
  shadowAA: { off: 0, moments: 1, pcss: 2 }[s.r_shadow_aa] ?? 0,
  // The driver's queue by default; 1 on desktop WebGL, and with late latch on WebGPU (engine/inflight.js).
  maxInFlight: maxInFlightFor(s.r_gpu_fence, gfxBackend, !!s.r_late_input, !!globalThis.__vclock, !!coarse?.matches), finish: !!s.r_finish, skipPass: s.r_debug_skip, lights: s.r_debug_skip !== "lights",
  aa: gfxBackend === "pathtrace" ? s.r_pt_antialias : s.r_aa, renderScale: s.r_render_scale / 100, lightShadows: s.r_light_shadows, lampShadows: s.r_lamp_shadows, lampShadowCount: s.r_lamp_shadow_count, lampShadowFilter: s.r_lamp_shadow_filter, dynShadows: s.r_dynlight_shadows,
  dynFlood: !!s.r_dynflood, casingShadows: !!s.r_casing_shadows && !!s.r_casings, aaSharp: s.r_pattern_sharpness / 125, ptAa: s.r_pt_aa, ptShadows: s.r_pt_shadows, ptShadowRays: s.r_pt_shadow_rays, ptDenoiseRays: s.r_pt_denoise_rays, ptShadowDebug: s.r_pt_shadow_debug, ptShadowLights: s.r_pt_shadow_lights, ptShadowRest: s.r_pt_shadow_rest, ptAccel: s.r_pt_accel, ptAccelDyn: s.r_pt_accel_dyn, ptAccelDebug: s.r_pt_accel_debug,
});
const applyGfx = (s) => gfx.setOptions(gfxOptions(s, gfxBackend, gfx.info().gpu));
applyGfx(settings.get());
settings.subscribe(applyGfx);
settings.subscribe(applyTouch);
coarse?.addEventListener?.("change", applyTouch);
applyTouch();

// ---- the renderer, switched live (docs/webgpu.md "Switching live") ----
// r_renderer or a context flag changed: a new renderer on a fresh canvas (a canvas keeps the
// first kind of context it gave) in the old one's place, then the old one destroyed. Only
// drawing changes hands: the game loop, the socket, prediction and all game state carry on
// (the old renderer draws until the new one is up). The new one gets the options, the map
// (rebuilt as a new map would be: mesh, light grid, shaders) and the input's canvas; decals,
// casings and lights are handed over every frame anyway.
// gfxSwap.key: what the running renderer was asked for (a fallback or a failure still counts:
// no retry loop); busy: a swap under way; count/last: tests.
// The canvas's antialias and desynchronized flags mean something to WebGL only (where WebGPU runs, toggling
// them swaps nothing); the GPU power preference picks the adapter on both.
const gfxKeyOf = (s) => {
  const f = ctxFlagsOf(s), gl = s.r_renderer === "webgl" || gfxBackend === "webgl";
  return `${s.r_renderer}|${f.powerPreference}${gl ? `|${f.desynchronized}|${f.antialias}` : ""}`;
};
// retired: the last few renderers swapped out (tests: each one's context or device really ended).
// next: the renderer being made ({r, key, map, phase, ...}: stepSwap); held: a test holds it (testCtl.holdSwap).
const gfxSwap = { key: gfxKeyOf(settings.get()), busy: null, count: 0, last: null, retired: [], next: null, held: false };
// The loading indicator (game/rendererload.js): what is being made and how far, until its first
// real frame (gfxDrawn). The first load counts: from the boot to the first frame.
let gfxLoad = { phase: "frame", backend: gfxBackend, why: rendererLoadWhy({ boot: true, fallback: gfxStart.fallback }), step: null };
let gfxLoadKey = "";
function showGfxLoad() {
  const v = rendererLoadView(gfxLoad), key = v ? JSON.stringify(v) : "";
  if (key !== gfxLoadKey) { gfxLoadKey = key; hud.set({ rendererLoad: v }); }
}
showGfxLoad();
function gfxDrawn() { if (gfxLoad?.phase === "frame") { gfxLoad = null; showGfxLoad(); } }
let gfxCam = null; // the last frame's camera: the renderer being made frames it too (noGL), so it compiles what this view needs
// The old renderer draws until the new one is ready (swap when ready): it is made on a hidden
// canvas next to the old one, gets the options and the map, and is framed without drawing
// (noGL: its compiles start) every frame until loading() ends; then the handover. The
// indicator says what it is doing meanwhile; it hides on the new one's first real frame.
async function swapRenderer() {
  while (gfxKeyOf(settings.get()) !== gfxSwap.key) {
    const s = settings.get(), flags = ctxFlagsOf(s), t0 = performance.now(), key = gfxKeyOf(s), from = gfxBackend;
    const forced = gpuLost.fallback && s.r_renderer !== "webgl" ? gpuLost.fallback : null; // WebGPU lost too often: WebGL
    const want = forced ? "webgl" : s.r_renderer;
    const recovering = gpuLost.pending, lostWhy = recovering ? gpuLost.last : "", restored = gfxLost.pending;
    gpuLost.pending = false; gfxLost.pending = false;
    const why = rendererLoadWhy({ from, lost: lostWhy, restored });
    gfxLoad = { phase: "start", backend: want, why, step: null };
    showGfxLoad();
    const fresh = canvas.cloneNode(false);
    fresh.style.visibility = "hidden"; // shown at the handover
    canvas.after(fresh);
    let r;
    try {
      r = await createRendererFor(fresh, look, { ...flags, syncLoad: !!globalThis.__vclock, onLost: onGpuLost }, want);
      if (forced) r = { ...r, fallback: forced };
    } catch (e) { // even WebGL wouldn't start on a fresh canvas: keep the one that runs
      fresh.remove();
      gfxSwap.key = gfxKeyOf(s);
      con.print(`r_renderer ${want}: ${e?.message || e}; kept the ${gfxBackend} renderer`, "warn");
      gfxSwap.last = { want, backend: gfxBackend, failed: String(e?.message || e) };
      gfxLoad = null; showGfxLoad();
      continue;
    }
    r.canvas.style.visibility = "hidden"; // (a failed WebGPU attempt's replacement too)
    r.gfx.setOptions(gfxOptions(s, r.backend, r.gfx.info().gpu));
    const ready = await new Promise((done) => {
      gfxSwap.next = { r, key, map: null, phase: "map", why: rendererLoadWhy({ from, lost: lostWhy, restored, fallback: r.fallback }), done };
      stepSwap();
      if (globalThis.__vclock) settleSwap(); // a lockstep page: no frames meanwhile (it loads at once)
    });
    gfxSwap.next = null;
    if (!ready) { // asked for something else meanwhile: this one goes, the loop makes that
      r.canvas.remove();
      r.gfx.destroy?.();
      gfxLoad = null; showGfxLoad();
      continue;
    }
    const old = gfx, oldCanvas = canvas, relock = input.locked, built = gfxSwap.built;
    gfx = r.gfx; canvas = r.canvas; gfxStart = r; gfxBackend = r.backend; gfxWanted = s.r_renderer; ctxFlags = flags;
    canvas.style.visibility = "";
    lockingUntil = performance.now() + 500; // the old canvas leaving drops the pointer lock: not a reason to open the menu
    input.setCanvas(canvas);
    watchContext(canvas);
    oldCanvas.remove();
    old.destroy?.();
    if (TEST) gfxSwap.retired = [...gfxSwap.retired.slice(-3), old];
    applyGfx(settings.get());
    if (map && built !== map) { gfxMapDue = map; gfxMapWait = 0; loadGfxMap(); } // (a map that came meanwhile)
    else if (built === map) gfxMapDue = null;
    if (relock) input.lock();
    gfxSwap.key = gfxKeyOf(s); // with the backend that runs now
    gfxSwap.count++;
    gfxSwap.last = { want, backend: r.backend, fallback: r.fallback, ms: Math.round(performance.now() - t0) };
    if (recovering) gpuLost.recovered++;
    // Lost while it was being made (a real browser takes frames to make one: its loss came
    // before the handover, which onGpuLost passed over): a loss like any other, counted, so a
    // GPU that keeps resetting as it starts ends on WebGL too, not in endless restarts (tk_6d6ff614).
    if (gfx.lost?.()) countGpuLoss(gfx.lost());
    if (gpuLost.pending) gfxSwap.key = null;
    gfxLoad = { phase: "frame", backend: r.backend, why: gfxSwap.lastWhy, step: null };
    showGfxLoad();
    announceRenderer(true);
    hud.set({ gfxSwaps: gfxSwap.count }); // the Options readouts (gfxInfo) again
  }
}
// One step of the renderer being made (every frame, and at once on a lockstep page): the map
// on it (a frame after the indicator said "building the map": the BVH blocks), a noGL frame
// (its compiles start), the indicator; ready: done(true). Asked for something else: done(false).
function stepSwap() {
  const n = gfxSwap.next;
  if (!n) return;
  if (gfxKeyOf(settings.get()) !== n.key) return n.done(false);
  if (TEST && testCtl.holdSwap) { // a test holds it before its map: "building the map", the old one drawing
    gfxSwap.held = true;
    gfxLoad = { phase: "map", backend: n.r.backend, why: n.why, step: null };
    return showGfxLoad();
  }
  gfxSwap.held = false;
  const g = n.r.gfx;
  if (g.lost?.()) return n.done(true); // the handover makes it once more
  if (map && n.map !== map) {
    if (n.phase === "map" && n.shown) { g.setMap(gfxMapOf(map)); n.map = map; n.phase = "step"; }
    else { n.phase = "map"; n.shown = true; }
  }
  if (n.phase === "step" || !map) {
    n.phase = "step";
    g.frame({ ...(gfxCam ?? { eye: [0, 2, 0], yaw: 0, pitch: 0 }), noGL: true });
  }
  gfxLoad = { phase: n.phase, backend: n.r.backend, why: n.why, step: n.phase === "step" ? g.loadStep() : null };
  showGfxLoad();
  if (n.phase === "step" && !g.loading()) { gfxSwap.built = n.map; gfxSwap.lastWhy = n.why; n.done(true); }
}
// A lockstep page: the steps at once (its map and shaders load synchronously), unless held.
function settleSwap() {
  for (let i = 0; i < 4 && gfxSwap.next && !gfxSwap.held; i++) stepSwap();
  const n = gfxSwap.next;
  if (n && !gfxSwap.held) { gfxSwap.built = n.map; gfxSwap.lastWhy = n.why; n.done(true); }
}
const kickSwap = () => {
  if (gfxSwap.busy || gfxKeyOf(settings.get()) === gfxSwap.key) return;
  gfxSwap.busy = swapRenderer().finally(() => { gfxSwap.busy = null; kickSwap(); });
};
// Asking for a renderer again (any change of r_renderer) gives WebGPU another chance after a fallback.
let rendererAsked = settings.get().r_renderer;
settings.subscribe((s) => { if (s.r_renderer !== rendererAsked) { rendererAsked = s.r_renderer; gpuLost.fallback = null; } });
settings.subscribe(kickSwap);
// A lost WebGPU device (onGpuLost): the console says so, and a new adapter and device are asked
// for on a fresh canvas (swapRenderer, as a live switch: the match and the player carry on); after
// GPU_LOSS_MAX losses within GPU_LOSS_WINDOW_MS it is WebGL instead, with the notice.
recoverGpu = () => {
  con.print(`WebGPU device lost (${gpuLost.last}): ${gpuLost.fallback ? "falling back to WebGL (legacy)" : "the renderer restarts on a new device"}`, "warn");
  gfxSwap.key = null;
  kickSwap();
};
if (gpuLost.pending) recoverGpu();
// A lost WebGL context (the GPU process crashed or reset, a driver timeout, the browser
// reclaiming memory: mobile GPUs do it most) left a dead canvas: now the browser is asked to
// restore it (preventDefault), and when it is back the renderer is made anew on a fresh
// canvas (swapRenderer, as a live switch: the match and the player carry on). The deliberate
// loss of a renderer swapped out (destroy) is on a canvas no longer in play: ignored.
function watchContext(c) {
  c.addEventListener("webglcontextlost", (e) => {
    if (c !== canvas || gfxBackend !== "webgl") return;
    e.preventDefault();
    gfxLost.count++;
    gfxLost.last = e.statusMessage || "no reason given";
    con.print(`WebGL context lost (${gfxLost.last}): the renderer restarts when the GPU is back`, "warn");
  });
  c.addEventListener("webglcontextrestored", () => {
    if (c !== canvas) return;
    gfxLost.restored++;
    con.print("WebGL context restored: a new renderer", "dim");
    gfxLost.pending = true;
    gfxSwap.key = null; // whatever is asked for, made anew
    kickSwap();
  });
}
watchContext(canvas);
const netDebug = createNetDebug(() => remotes.timing(performance.now()).viewDelayMs);
settings.subscribe((s) => netDebug.show(!!s.cl_netdebug));
netDebug.show(!!settings.get().cl_netdebug);
setInterval(() => { if (settings.get().cl_netdebug) netDebug.render(performance.now(), { ping: net.ping, prediction: predictor.stats, audio: sfx.audioState() }); }, 100);
const applyNetFaults = (s) => { net.fakeLag = s.net_fakelag || 0; net.faults = { loss: s.net_fakeloss || 0, dup: s.net_fakedup || 0, jitter: s.net_fakejitter || 0, reorder: s.net_fakereorder || 0 }; };
settings.subscribe(applyNetFaults);
settings.subscribe((s) => remotes.setInterp((s.cl_interp || 0) * 1000));
applyNetFaults(settings.get());
net.fakeLag = settings.get().net_fakelag || 0;
const syncAnnouncer = (s) => voice.setAnnouncer({ volume: s.announcer_volume, enabled: s.cl_announcer, onLine: showCaption });
function showCaption(l) {
  if (!settings.get().cl_captions || voice.LINES[l.id]?.banner) return; // banner lines: the HUD shows them (round end)
  const kind = l.voice === "taunt" ? "sub" : "shout";
  if (kind === "shout") testCtl.lastShout = l.text;
  hud.caption({ text: l.text, color: l.color, dur: l.dur, kind });
}
syncAnnouncer(settings.get());
settings.subscribe(syncAnnouncer);
const syncMusic = (s) => music.set({ enabled: !!s.cl_music, volume: s.music_volume });
syncMusic(settings.get());
settings.subscribe(syncMusic);

// Debug handle for the console / automated checks.
window.cs = { get me() { return me; }, remotes, net };

if (TEST) {
  installTestApi({
    frame, testCtl, input, touchPad, snapView, latencyReadout, prof, profEnv, profView, profBench(on) { profWant.bench = on; syncProf(); applyGfx(settings.get()); }, applyGfx: () => applyGfx(settings.get()), keyFor, muzzleLight, carGear, get simDt() { return simDt; }, loop,
    resetSim() { simAcc = 0; prevButtons = 0; controls.reset(); vmCur = vmPrev = null; snapView(); }, hud, con, settings, net, remotes, get gfx() { return gfx; }, gfxSwap, settleSwap, gfxLost, gpuLost, announcer, music, musicDir,
    get me() { return me; }, get myId() { return myId; }, get lastSelf() { return lastSelf; }, exitNow, relaunch, get map() { return map; }, get longFrames() { return longFrames; }, get skippedDraws() { return skippedDraws; }, sfxPlays, arsenal, phys, items: () => items, nades, boats, cars, segfault, editor, ghost, get ghostShown() { return ghostShown; }, debris, radar, get spot() { return spot; }, hitParts, observer, rounds, predictor, actions: ACTIONS, wkey: (w) => wkey(w), settingsKey: "cs.settings", audioState: () => sfx.audioState(), restartPage: () => { skipLeaveConfirm = true; location.reload(); }, get netDebug() { return netDebug; }, bumpSeq: () => ++cmdSeq,
    playReplay: (list) => playReplay(list, 0), get replay() { return replay; }, recorder, playRecording, saveRecording,
    moverClock: () => { const now = performance.now(); return { t: moverTime(now, 0), view: remotes.viewTick(now) * simDt, tb: predictor.tickBase }; },
    // What the next command packet would repeat (the unacknowledged commands), without a new one:
    // lockstep cases stand in for the next frame when net_fakeloss dropped a packet.
    resendCmds: () => { const p = predictor.pendingCmds(); if (net.open && p.length) net.send({ t: "cmd", cmds: p.slice(-CMD_REDUNDANCY).map((c) => c.wire) }); return p.length; }, sampleRemotes: () => remotes.sample(performance.now()),
    get spawnSeq() { return spawnSeq; }, get myTeam() { return myTeam; }, movement: () => phys.movement(),
    play: (name) => startPlay(name), resetCrouchNotice: () => { crouchNoticeAnswered = false; }, thumbStats: () => mapCatalog.thumbStats(), garageGfx: () => garageScene.gfxStats(), previewStats: () => ({ ...mapCatalog.previewStats(), late: previewStarts.filter((st) => st[1].length).length, labels: Math.max(0, ...previewStarts.map((st) => st[2])) }),
  });
}
