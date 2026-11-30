// The touch controls' layer (phones, tablets; cl_touch): the floating stick,
// the look area and the buttons over the game. The gestures are
// engine/touch.js's pad; every button is a game command, so a tap here is what
// its key does (main.js presses TOUCH + cmd through engine/input.js).
import { h } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import htm from "htm";
import { menuWantsCursor } from "./cursor.js";
import { SPECTATOR } from "../assets/teams.js";

const html = htm.bind(h);

// Whether the touch controls are up: in play, no menu, console or chat taking the screen.
export const touchShown = (s) => !!s.touch && s.screen === "playing" && !menuWantsCursor(s) && !s.console && !s.chatOpen && !s.replay;

// One button: data-cmd/-mode/-aim are what the pad reads (buttonOf).
function Btn({ pad, cmd, mode = "hold", aim = false, cls, label, on = false }) {
  if (mode === "hold" && pad?.held().includes(cmd)) on = true; // lit while a finger holds it
  return html`<div class=${`tbtn ${cls}${on ? " on" : ""}`} data-cmd=${cmd} data-mode=${mode} data-aim=${aim ? "1" : ""}><span>${label}</span></div>`;
}

// The button a pointer event landed on, as the pad takes it, or null (the free area).
export function buttonOf(target) {
  const el = target?.closest?.("[data-cmd]");
  return el ? { cmd: el.dataset.cmd, mode: el.dataset.mode || "hold", aim: el.dataset.aim === "1" } : null;
}

// Short names for the weapon strip (the HUD's slot list, a tap each).
const short = (name) => (name.length > 12 ? name.slice(0, 11) + "…" : name);

export function TouchControls({ s, pad, menu }) {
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
  const ev = (f) => (e) => { e.preventDefault(); f(e); draw(); };
  const down = ev((e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const b = buttonOf(e.target);
    pad.down(e.pointerId, e.clientX, e.clientY, b);
    if (b) redraw((n) => n + 1);
  });
  const move = ev((e) => pad.move(e.pointerId, e.clientX, e.clientY));
  const up = ev((e) => { pad.up(e.pointerId); redraw((n) => n + 1); });
  const spec = s.myTeam === SPECTATOR || !!s.observe;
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
      <${Btn} pad=${pad} cmd="+attack" aim=${true} cls="t-fire" label="FIRE" />
      <${Btn} pad=${pad} cmd="+jump" cls="t-jump" label="JUMP" />
      <${Btn} pad=${pad} cmd="+duck" mode="toggle" cls="t-duck" label="DUCK" on=${crouched} />
      <${Btn} pad=${pad} cmd="+zoom" cls="t-zoom" label="SCOPE" on=${!!s.scoped} />
      <${Btn} pad=${pad} cmd="reload" mode="tap" cls="t-reload" label="R" />
      <${Btn} pad=${pad} cmd="+use" cls="t-use" label="USE" />
      <div class="t-slots">${slots.map((x) => html`<${Btn} key=${x.slot} cmd=${`slot${x.key}`} mode="tap" cls=${`t-slot${x.cur ? " cur" : ""}`}
        label=${html`<b>${x.key}</b> ${short(x.items ? x.items.find((n) => n.cur)?.name || x.items[0].name : x.name)}`} />`)}</div>`}
    ${spec && html`
      <${Btn} pad=${pad} cmd="+attack" cls="t-fire" label="NEXT" />
      <${Btn} pad=${pad} cmd="+jump" cls="t-jump" label="CAM" />`}
  </div>`;
}
