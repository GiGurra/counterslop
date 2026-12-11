// The touch controls' layer (phones, tablets; cl_touch): the floating stick,
// the look area and the buttons over the game. The gestures are
// engine/touch.js's pad; every button is a game command, so a tap here is what
// its key does (main.js presses TOUCH + cmd through engine/input.js).
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import { menuWantsCursor } from "./cursor.js";
import { SPECTATOR } from "../assets/teams.js";
import { DRIVE, parseLayout, layoutText, orientOf, placeButton } from "../engine/touch.js";
import { settings } from "./settings.js";

const html = htm.bind(h);

// Whether the touch controls are up: in play, no menu, console or chat taking the screen.
export const touchShown = (s) => !!s.touch && s.screen === "playing" && !menuWantsCursor(s) && !s.console && !s.chatOpen && !s.replay;

// One button: data-cmd/-mode/-aim are what the pad reads (buttonOf).
// mv: its name in the layout (touch_layout), pos: where the player moved it ([x, y]: its centre, fractions of the screen).
function Btn({ pad, cmd, mode = "hold", aim = false, cls, label, on = false, mv, pos, long }) {
  if (mode === "hold" && pad?.held().includes(cmd)) on = true; // lit while a finger holds it
  const style = pos ? { left: `${pos[0] * 100}%`, top: `${pos[1] * 100}%`, right: "auto", bottom: "auto", transform: "translate(-50%, -50%)" } : undefined;
  return html`<div class=${`tbtn ${cls}${on ? " on" : ""}${pos ? " moved" : ""}`} data-cmd=${cmd} data-mode=${mode} data-aim=${aim ? "1" : ""} data-long=${long} data-move=${mv} style=${style}><span>${label}</span></div>`;
}

// The button a pointer event landed on, as the pad takes it, or null (the free area).
export function buttonOf(target) {
  const el = target?.closest?.("[data-cmd]");
  return el ? { cmd: el.dataset.cmd, mode: el.dataset.mode || "hold", aim: el.dataset.aim === "1", long: el.dataset.long || null } : null;
}

// Short names for the weapon strip (the HUD's slot list, a tap each).
const short = (name) => (name.length > 12 ? name.slice(0, 11) + "…" : name);

// The drive layer (in a car; s.drive the steer mode, touch_steer): the pedals on
// the left (boost, gas, brake: one finger slides between them), the steering
// on the right (arrows, the slider or the tilt's wheel), the handbrake by the
// pedals, the car's weapons and the gun up the right side, the camera and
// getting out with the menu at the top: the road ahead stays clear. The
// pedals and the steering are drawn where the pad reads them (DRIVE).
// The car's charges on its controls (the car badge's item line is the keyboard's).
const charges = (it) => (it && it.kind !== "ram" ? html` <em>×${it.n}</em>` : "");
function DriveControls({ s, pad, menu }) {
  const v = pad.driveView(), mode = s.drive, car = s.car?.role === "driver" ? s.car : null;
  const vars = { "--boost": DRIVE.boostSplit * 100 + "%", "--pedal": DRIVE.pedalSplit * 100 + "%", "--steer": DRIVE.steerSplit * 100 + "%" };
  const lit = (on) => (on ? " on" : "");
  let steer;
  if (mode === "arrows") steer = html`<div class=${`t-arrow t-left${lit(v.arrow === "left")}`}><span>◀</span></div><div class=${`t-arrow t-right${lit(v.arrow === "right")}`}><span>▶</span></div>`;
  else if (mode === "slider") {
    const sl = v.slide;
    steer = html`<div class=${`t-slider${lit(sl && sl.r)}`}><i class="t-slide-mid"></i><b class="t-slide-knob" style=${{ left: `${50 + (sl ? sl.r : 0) * 45}%` }}></b><span>◀ drag ▶</span></div>`;
  } else steer = html`<div class=${`t-wheel${lit(v.tilt)}`}><b style=${{ transform: `rotate(${v.tilt * 90}deg)` }}>⊕</b><span>tilt</span></div>`;
  return html`<div class="t-drive" style=${vars}>
    <div class=${`t-pedal t-boost${lit(v.pedal === "boost")}`}><span>BOOST${car && car.boost !== undefined ? html` <em>${car.boost.toFixed(1)}s</em>` : ""}</span></div>
    <div class=${`t-pedal t-gas${lit(v.pedal === "gas" || v.pedal === "boost")}`}><span>GAS</span></div>
    <div class=${`t-pedal t-brake${lit(v.pedal === "brake")}`}><span>BRAKE</span></div>
    ${steer}
    <div class="t-sys t-sys-row">
      <div class="tbtn t-menu" onPointerDown=${(e) => { e.stopPropagation(); e.preventDefault(); menu(); }}><span>☰</span></div>
      <${Btn} pad=${pad} cmd="+showscores" cls="t-score" label="TAB" />
      <${Btn} pad=${pad} cmd="carcam" mode="tap" cls="t-cam" label="CAM" />
      <${Btn} pad=${pad} cmd="+use" cls=${`t-out${car?.locked ? " t-locked" : ""}`} label="OUT" />
    </div>
    <${Btn} pad=${pad} cmd="carreset" mode="tap" cls="t-reset" label="RESET" />
    <${Btn} pad=${pad} cmd="+jump" cls="t-hand" label="HAND­BRAKE" />
    <${Btn} pad=${pad} cmd="+attack" aim=${true} cls="t-fire t-dfire" label="FIRE" />
    <${Btn} pad=${pad} cmd="+carfront" cls="t-front" label=${html`FRONT${charges(car?.front)}`} />
    <${Btn} pad=${pad} cmd="+carrear" cls="t-rear" label=${html`REAR${charges(car?.rear)}`} />
    <${Btn} pad=${pad} cmd="reload" mode="tap" cls="t-dreload" label="R" />
  </div>`;
}

export function TouchControls({ s, pad, menu, editDone = () => {} }) {
  const stickEl = useRef(null), knobEl = useRef(null);
  const [, redraw] = useState(0); // a toggle flipped (crouch): its button lights up
  const draw = () => {
    const st = pad.stick(), base = stickEl.current, knob = knobEl.current;
    if (!base || !knob) return;
    base.classList.toggle("live", !!st);
    if (!st) { base.style.transform = ""; knob.style.transform = ""; return; }
    base.style.transform = `translate(${st.ox}px, ${st.oy}px)`;
    knob.style.transform = `translate(${st.x - st.ox}px, ${st.y - st.oy}px)`;
  };
  useEffect(() => () => pad.reset(), []); // hidden (a menu opened): nothing stays held
  const [fireLeft, setFireLeft] = useState(!!settings.get().touch_fire_left); // the left FIRE (touch_fire_left), from the console too
  const [layoutStr, setLayoutStr] = useState(settings.get().touch_layout); // where the player moved the buttons (touch_layout)
  useEffect(() => settings.subscribe((v) => { setFireLeft(!!v.touch_fire_left); setLayoutStr(v.touch_layout); }), []);
  const drag = useRef(null); // editing: {id, mv, dx, dy, w, h}: the button a finger moves, grabbed dx, dy off its centre
  const [dragPos, setDragPos] = useState(null); // editing: {mv, pos}: where the dragged button is now
  const ev = (f) => (e) => { e.preventDefault(); f(e); draw(); };
  const down = ev((e) => {
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* a pointer the browser doesn't know (a synthetic one) */ }
    const b = buttonOf(e.target);
    pad.down(e.pointerId, e.clientX, e.clientY, b);
    if (b) redraw((n) => n + 1);
  });
  const move = ev((e) => { pad.move(e.pointerId, e.clientX, e.clientY); if (s.drive) redraw((n) => n + 1); }); // driving: the pedal, arrow or slider lit follows the finger
  const up = ev((e) => { pad.up(e.pointerId); redraw((n) => n + 1); });
  const spec = s.myTeam === SPECTATOR || !!s.observe;
  if (s.drive && !spec) return html`<div class="touch-layer driving" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}
      onTouchStart=${(e) => e.preventDefault()} onContextMenu=${(e) => e.preventDefault()}><${DriveControls} s=${s} pad=${pad} menu=${menu} /></div>`;
  const edit = !!s.touchEdit;
  const o = orientOf(innerWidth, innerHeight), layout = parseLayout(layoutStr);
  const at = (mv) => (dragPos?.mv === mv ? dragPos.pos : layout[o][mv]);
  if (edit) {
    // The layout editor (Options → Controls → Touch → EDIT LAYOUT): a finger drags a button; nothing is pressed.
    const edown = (e) => {
      e.preventDefault();
      const el = e.target?.closest?.("[data-move]");
      if (!el || drag.current) return;
      try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* synthetic */ }
      const r = el.getBoundingClientRect();
      drag.current = { id: e.pointerId, mv: el.dataset.move, dx: e.clientX - (r.left + r.width / 2), dy: e.clientY - (r.top + r.height / 2), w: r.width, h: r.height };
    };
    const emove = (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      e.preventDefault();
      setDragPos({ mv: d.mv, pos: placeButton(e.clientX - d.dx, e.clientY - d.dy, d.w, d.h, innerWidth, innerHeight) });
    };
    const eup = (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      drag.current = null;
      setDragPos((p) => {
        if (p?.mv === d.mv) { const l = parseLayout(settings.get().touch_layout); l[o][d.mv] = p.pos; settings.set({ touch_layout: layoutText(l) }); }
        return null;
      });
    };
    const reset = (e) => { e.stopPropagation(); e.preventDefault(); const l = parseLayout(settings.get().touch_layout); l[o] = {}; settings.set({ touch_layout: layoutText(l) }); };
    const done = (e) => { e.stopPropagation(); e.preventDefault(); editDone(); };
    return html`<div class="touch-layer editing" onPointerDown=${edown} onPointerMove=${emove} onPointerUp=${eup} onPointerCancel=${eup}
        onTouchStart=${(e) => e.preventDefault()} onContextMenu=${(e) => e.preventDefault()}>
      <div class="t-edit-bar"><span>Drag a button to move it (${o === "L" ? "landscape" : "portrait"})</span>
        <button type="button" class="t-edit-reset" onPointerDown=${reset}>RESET</button>
        <button type="button" class="t-edit-done" onPointerDown=${done}>DONE</button></div>
      <${Btn} cmd="+attack" cls="t-fire" label="FIRE" mv="fire" pos=${at("fire")} />
      ${fireLeft && html`<${Btn} cmd="+attack" cls="t-fire t-fire-left" label="FIRE" mv="fireleft" pos=${at("fireleft")} />`}
      <${Btn} cmd="+jump" cls="t-jump" label="JUMP" mv="jump" pos=${at("jump")} />
      <${Btn} cmd="+duck" cls="t-duck" label="DUCK" mv="duck" pos=${at("duck")} />
      <${Btn} cmd="+zoom" cls="t-zoom" label="SCOPE" mv="zoom" pos=${at("zoom")} />
      <${Btn} cmd="reload" cls="t-reload" label="R" mv="reload" pos=${at("reload")} />
      <${Btn} cmd="+usehook" cls="t-use" label="USE" mv="use" pos=${at("use")} />
    </div>`;
  }
  const crouched = pad.toggled("+duck");
  const slots = (s.slots || []).filter((x) => x.name);
  return html`<div class="touch-layer" onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}
      onTouchStart=${(e) => e.preventDefault()} onContextMenu=${(e) => e.preventDefault()}>
    <div class="t-stick" ref=${stickEl}><i class="t-knob" ref=${knobEl}></i></div>
    <div class="t-sys">
      <div class="tbtn t-menu" onPointerDown=${(e) => { e.stopPropagation(); e.preventDefault(); menu(); }}><span>☰</span></div>
      <${Btn} pad=${pad} cmd="+showscores" cls="t-score" label="TAB" />
      ${spec ? html`<${Btn} pad=${pad} cmd="teammenu" mode="tap" cls="t-team" label="TEAM" />` : null}
    </div>
    ${!spec && html`
      <${Btn} pad=${pad} cmd="+attack" aim=${true} cls="t-fire" label="FIRE" pos=${at("fire")} />
      ${fireLeft && html`<${Btn} pad=${pad} cmd="+attack" aim=${true} cls="t-fire t-fire-left" label="FIRE" pos=${at("fireleft")} />`}
      <${Btn} pad=${pad} cmd="+jump" cls="t-jump" label="JUMP" pos=${at("jump")} />
      <${Btn} pad=${pad} cmd="+duck" mode="toggle" cls="t-duck" label="DUCK" on=${crouched} pos=${at("duck")} />
      <${Btn} pad=${pad} cmd="+zoom" cls="t-zoom" label="SCOPE" on=${!!s.scoped} pos=${at("zoom")} />
      <${Btn} pad=${pad} cmd="reload" mode="tap" cls="t-reload" label="R" pos=${at("reload")} />
      <${Btn} pad=${pad} cmd="+usehook" aim=${true} cls="t-use" label="USE" pos=${at("use")} />
      ${s.take && html`<${Btn} pad=${pad} cmd="+use" mode="tap" cls="t-swap" label=${html`${s.take.swap ? "SWAP" : "TAKE"} <b>${short(s.take.name)}</b>`} />`}
      <div class=${`t-slots${slots.length > 3 ? " many" : ""}`}>${slots.map((x) => html`<${Btn} key=${x.slot} cmd=${`slot${x.key}`} mode="tap" long="drop" cls=${`t-slot${x.cur ? " cur" : ""}`}
        label=${html`<b>${x.key}</b> ${short(x.items ? x.items.find((n) => n.cur)?.name || x.items[0].name : x.name)}`} />`)}</div>`}
    ${spec && html`
      <${Btn} pad=${pad} cmd="+attack" cls="t-fire" label="NEXT" />
      <${Btn} pad=${pad} cmd="+jump" cls="t-jump" label="CAM" />`}
  </div>`;
}
