// Drop-down developer console on the toggleconsole key, by default the key left
// of 1 (event.code "Backquote": ` on US layouts, § on Swedish). cvars are the
// shared settings store, binds the shared bind store (ui/binds.js).
import { settings, CVARS, coerce, rendererGate } from "./settings.js";
import { xhairCode, parseXhairCode } from "./xhair.js";
import { ACTIONS, bindKey } from "./binds.js";
import { copyText, copyFailure, pasteLines, lastLines } from "./clipboard.js";

const HIST_KEY = "cs.history", MAX_LINES = 400;

export function createConsole(ctx) {
  const root = document.createElement("div");
  root.className = "console";
  // The log takes focus when clicked (tabindex -1) so Ctrl+A selects the log, not the page;
  // data-native-menu keeps the browser's context menu (Copy) there (engine/input.js).
  root.innerHTML = `<div class="console-log" tabindex="-1" data-native-menu></div><div class="console-line"><span>]</span><input spellcheck="false" autocomplete="off" data-native-menu><button class="console-copy" title="copy the console log (or the text selected in it) to the clipboard">copy</button></div>`;
  document.body.appendChild(root);
  const logEl = root.querySelector(".console-log"), inp = root.querySelector("input"), copyBtn = root.querySelector(".console-copy");

  let open = false, hist = loadHist(), hi = hist.length;

  // A help table row: name (highlighted), args (dim), current value, description
  // (wraps within its column; the name never wraps).
  function printRow({ name, args = "", value, desc = "" }) {
    const d = document.createElement("div");
    d.className = "help-row";
    for (const [cls, text] of [["n", name], ["a", args], ["v", value === undefined ? "" : `= ${value}`], ["d", desc]]) {
      const span = document.createElement("span");
      span.className = cls;
      span.textContent = text;
      d.appendChild(span);
    }
    logEl.appendChild(d);
    logEl.scrollTop = logEl.scrollHeight;
  }
  function printHeader(text) { print(text.toUpperCase(), "help-head"); }
  // "name <x> [y]: description" -> {args, desc}; plain text is all description.
  function splitHelp(name, h) {
    const i = h.indexOf(": ");
    if (h.startsWith(name) && i >= name.length) return { args: h.slice(name.length, i).trim(), desc: h.slice(i + 2) };
    return { args: "", desc: h };
  }

  const cvarArgs = (c) => (c.enum ? c.enum.join("|") : c.bool ? "0|1" : c.key ? "<key>" : c.color ? "#rrggbb" : c.min !== undefined ? `${c.min}..${c.max}` : "<value>");
  function printCvars() {
    printHeader("cvars (name to show, name + value to set)");
    for (const k of Object.keys(CVARS)) {
      const v = settings.get()[k];
      printRow({ name: k, args: cvarArgs(CVARS[k]), value: typeof v === "object" ? "…" : v, desc: CVARS[k].help });
    }
  }
  // Server help sections ({t:"help", sections:[{title, rows:[{name,args,value,desc}]}]}).
  function printSections(sections) {
    for (const s of sections) { printHeader(s.title); for (const r of s.rows) printRow(r); }
  }

  function print(text, kind = "") {
    for (const line of String(text).split("\n")) {
      const d = document.createElement("div");
      if (kind) d.className = kind;
      d.textContent = line;
      logEl.appendChild(d);
    }
    while (logEl.childElementCount > MAX_LINES) logEl.firstChild.remove();
    logEl.scrollTop = logEl.scrollHeight;
  }

  function toggle(want = !open) {
    open = want;
    root.classList.toggle("open", open);
    ctx.onToggle?.(open);
    if (open) {
      document.exitPointerLock?.();
      setTimeout(() => inp.focus(), 0);
    } else inp.blur();
  }

  // Capture phase, before the game's own key handling; preventDefault keeps § / ` out of the input.
  addEventListener("keydown", (e) => {
    if (e.code === (ctx.consoleKey?.() || "Backquote")) {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) toggle();
      return;
    }
    if (!open) return;
    if (e.code === "Escape") { e.preventDefault(); toggle(false); }
  }, true);

  // Run a line typed (or pasted) at the prompt: echo it, keep it in the history.
  let echoEl = null; // the echo of the line running now (copy leaves it out)
  function submit(line) {
    line = line.trim();
    if (!line) return;
    print("] " + line, "echo");
    echoEl = logEl.lastElementChild;
    if (hist[hist.length - 1] !== line) { hist.push(line); hist = hist.slice(-100); saveHist(hist); }
    hi = hist.length;
    try { exec(line); } finally { echoEl = null; }
  }

  inp.addEventListener("keydown", (e) => {
    e.stopPropagation(); // typing must never move the player
    if (e.key === "Enter") {
      const line = inp.value;
      inp.value = "";
      submit(line);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (hi > 0) inp.value = hist[--hi];
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      hi = Math.min(hist.length, hi + 1);
      inp.value = hist[hi] ?? "";
    } else if (e.key === "Tab") {
      e.preventDefault();
      complete();
    }
  });

  // Paste (Ctrl/Cmd+V, Shift+Insert, right-click > Paste: the browser's own paste
  // event, which works over plain http too). One line pastes as usual; text with
  // line breaks runs its complete lines: a pasted config line by line, a copied
  // log only its echoed "] " commands, never its output (pasteLines).
  inp.addEventListener("paste", (e) => {
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!/[\r\n]/.test(text)) return;
    e.preventDefault();
    const a = inp.selectionStart ?? inp.value.length, b = inp.selectionEnd ?? a;
    // copy is never run from a paste: it would overwrite the clipboard being pasted.
    const isCmd = (w) => (w = w.toLowerCase()) !== "copy" && (!!COMMANDS[w] || !!CVARS[w]);
    const { run, skipped, keep, caret } = pasteLines(inp.value.slice(0, a), text, inp.value.slice(b), isCmd);
    inp.value = keep;
    inp.setSelectionRange(caret, caret);
    for (const line of run) submit(line);
    if (skipped) print(`pasted ${run.length + skipped} lines: skipped ${skipped} that aren't commands`, "dim");
  });

  // Ctrl/Cmd+A in the log selects the log only (not the whole page); Ctrl/Cmd+C
  // then copies it (the browser's own copy).
  logEl.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyA") {
      e.preventDefault();
      getSelection()?.selectAllChildren(logEl);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) inp.focus(); // typing goes back to the prompt
  });

  // The log as text, one entry per line (a help row's columns joined by spaces).
  // skip: an element left out (the echo of the copy command itself).
  function logLines(skip) {
    return [...logEl.children].filter((d) => d !== skip).map((d) =>
      d.classList.contains("help-row") ? [...d.children].map((c) => c.textContent).filter(Boolean).join("  ") : d.textContent);
  }
  // The text selected inside the log, or "".
  function logSelection() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !logEl.contains(sel.anchorNode) || !logEl.contains(sel.focusNode)) return "";
    return sel.toString();
  }
  // Copy text, then say how it went. Call it from the gesture (no await before).
  function copyOut(text, what) {
    return copyText(text).then((ok) => { ok ? print(`copied ${what} to the clipboard`, "dim") : print(copyFailure(), "warn"); return ok; });
  }
  copyBtn.addEventListener("mousedown", (e) => e.preventDefault()); // keep the selection and the input's focus
  copyBtn.addEventListener("click", () => {
    const sel = logSelection();
    if (sel) return copyOut(sel, "the selection");
    const lines = logLines();
    copyOut(lines.join("\n"), `${lines.length} lines`);
  });

  function names() { return [...Object.keys(COMMANDS), ...Object.keys(CVARS)].sort(); }

  function complete() {
    const v = inp.value.trimStart();
    if (v.includes(" ")) return;
    const m = names().filter((n) => n.startsWith(v.toLowerCase()));
    if (!m.length) return;
    if (m.length === 1) { inp.value = m[0] + " "; return; }
    let pre = m[0];
    for (const n of m) while (!n.startsWith(pre)) pre = pre.slice(0, -1);
    inp.value = pre;
    print(m.join("  "), "dim");
  }

  function fmt(k) {
    const v = settings.get()[k];
    return `"${k}" = "${v}"  (${CVARS[k].help})`;
  }

  function setCvar(k, raw) {
    if (k === "fps_max") { // CS semantics: fps_max 0 = uncapped
      const n = parseFloat(raw);
      if (n === 0) { settings.set({ fps_limit: "off" }); return print("fps_max 0: frame cap off"); }
      const v = coerce(k, raw);
      if (v === undefined) return print(`bad value for ${k}: ${raw}`, "warn");
      settings.set({ fps_max: v, fps_limit: "custom" });
      return print(fmt(k));
    }
    if (CVARS[k].key) raw = keyCode(raw);
    const v = coerce(k, raw);
    if (v === undefined) {
      const c = CVARS[k];
      return print(`bad value for ${k}: ${raw}${c.enum ? ` (one of: ${c.enum.join(", ")})` : ""}`, "warn");
    }
    settings.set({ [k]: v });
    print(fmt(k));
    // Set either way (it applies on a renderer switch); say so when the running renderer ignores it.
    const b = ctx.renderer?.(), why = rendererGate(k, b, settings.get());
    if (why) print(`note: the running renderer (${b}) doesn't use ${k}: ${why}`, "dim");
  }

  const COMMANDS = {
    help: ["list commands and cvars", () => {
      const server = new Set(SERVER_CMDS);
      const rows = (pick) => Object.entries(COMMANDS).filter(([n]) => pick(n)).map(([n, [h]]) => ({ name: n, ...splitHelp(n, h) }));
      printHeader("commands");
      rows((n) => !server.has(n) && !n.startsWith("bot_")).forEach(printRow);
      printHeader("server / admin (also: rcon help)");
      rows((n) => server.has(n) || n.startsWith("bot_")).forEach(printRow);
      printCvars();
    }],
    cvarlist: ["show every cvar and its value", () => printCvars()],
    echo: ["print text", (a) => print(a.join(" "))],
    clear: ["clear the console", () => { logEl.textContent = ""; }],
    copy: ["copy [n]: copy the console log (or its last n lines) to the clipboard (also: select text and Ctrl+C, or the copy button)", (a) => {
      const lines = lastLines(logLines(echoEl), a[0]);
      copyOut(lines.join("\n"), `${lines.length} line${lines.length === 1 ? "" : "s"}`);
    }],
    name: ["name <x>: change your name", (a) => {
      const n = a.join(" ").trim().slice(0, 16);
      if (!n) return print(`name is "${ctx.getName()}"`);
      ctx.setName(n);
      print(`name changed to "${n}"`);
    }],
    connect: ["(re)connect to the server", () => { ctx.connect(); print("connecting…"); }],
    disconnect: ["leave the server", () => { ctx.disconnect(); print("disconnected"); }],
    replay: ["replay [pause|play|speed <x>|seek <s|+s|-s>|next|prev|cam|stop|open <url>]: the replay player (docs/replays.md)", (a) => print(ctx.replay(a))],
    retry: ["same as connect", () => COMMANDS.connect[1]([])],
    status: ["players and ping", () => {
      const s = ctx.status();
      print(`map: ${s.map}   connected: ${s.connected ? "yes" : "no"}   ping: ${s.ping ?? "-"} ms   friendly fire: ${s.friendlyFire ? "on" : "off"}`);
      if (s.openAdmin) print("No admin password set: everyone is admin on this experimental server", "warn");
      print(`# id   team      name`, "dim");
      for (const p of s.players) print(`# ${String(p.id).padEnd(4)} ${(p.team || "-").padEnd(9)} ${p.name}${p.me ? "  (you)" : ""}`);
    }],
    version: ["client and server build", async () => {
      print(`client: ${ctx.clientVersion}`);
      try { print(`server: ${(await (await fetch("/version", { cache: "no-store" })).text()).trim()}`); }
      catch { print("server: unreachable", "warn"); }
    }],
    jointeam: ["jointeam vibe|artisan|auto|spec: switch sides (respawns you)", (a) => {
      let t = (a[0] || "").toLowerCase();
      if (t === "spectate" || t === "spectator") t = "spec";
      if (!ctx.joinTeam || !["vibe", "artisan", "auto", "spec"].includes(t)) return print("jointeam vibe|artisan|auto|spec", "dim");
      ctx.joinTeam(t);
      print(`switching to ${t}…`);
    }],
    crosshair_code: ["crosshair_code [SLOP-…]: print your crosshair's share code, or apply one (Options → Crosshair has the same)", (a) => {
      if (!a.length) return print(xhairCode(settings.get()));
      const p = parseXhairCode(a.join(""));
      if (!p) return print(`not a crosshair code: ${a.join(" ")}`, "warn");
      settings.set(p);
      print(`crosshair set: ${xhairCode(settings.get())}`);
    }],
    buy: ["buy <item>: buy by id, as the buy menu does (CS: buy ak47), e.g. buy hotfix, buy vest, buy mergeconflict", (a) => {
      const item = (a[0] || "").toLowerCase();
      if (!item || !ctx.buy) return print("buy <item>   e.g. buy prompt, buy hotfix, buy vest, buy helmet, buy kit, buy mergeconflict (ids: the buy menu's weapons and gear)", "dim");
      ctx.buy(item); // the server says why not ({t: "bought"}); the state comes in the snapshots
    }],
    deploy: ["deploy <point|auto>: tickets mode: respawn at this capture point (one your team holds; auto: the one nearest the action)", (a) => {
      if (!a[0] || !ctx.deploy) return print("deploy <point id|auto>   e.g. deploy B (the spawn screen's points)", "dim");
      ctx.deploy(a[0]);
    }],
    kit: ["kit <id>: tickets mode: the kit you respawn with (intern, senior, staff, pm)", (a) => {
      if (!a[0] || !ctx.kit) return print("kit <id>   intern, senior, staff, pm", "dim");
      if (!ctx.kit(a[0].toLowerCase())) print(`no kit ${a[0]}`, "warn");
    }],
    bind: ["bind <key> <command>: e.g. bind f slop, bind mwheeldown +jump, bind mouse4 reload (actions: Options → Controls)", (a) => {
      if (!a.length) return print("bind <key> [command]   e.g. bind f slop · keys: a-z 0-9 space ctrl shift mouse1-5 mwheelup mwheeldown or a KeyboardEvent.code", "dim");
      const code = keyCode(a[0]), binds = settings.get().binds;
      if (a.length === 1) return print(binds[code] ? `"${a[0]}" = "${binds[code]}"` : `"${a[0]}" is not bound`);
      if (code === "Escape") return print("Esc is the menu key", "warn");
      const { binds: next, moved } = bindKey(binds, code, a.slice(1).join(" "));
      settings.set({ binds: next });
      print(`bound ${code} → ${next[code]}${moved ? ` (was ${moved}, now unbound)` : ""}`);
    }],
    unbind: ["unbind <key>", (a) => {
      const binds = { ...settings.get().binds };
      delete binds[keyCode(a[0] || "")];
      settings.set({ binds });
    }],
    unbindall: ["remove every bind", () => settings.set({ binds: {} })],
    bot_add: ["add a target-practice bot (wanders, never shoots, never dies; admin)", () => ctx.bot("add")],
    bot_kick: ["remove all bots (admin)", () => ctx.bot("kick")],
    bot_freeze: ["bot_freeze 0|1: stop the bots where they stand", (a) => ctx.bot("freeze", a[0] === "0" ? "0" : "1")],
    bot_crouch: ["bot_crouch 0|1: keep the bots crouched", (a) => ctx.bot("crouch", a[0] === "0" ? "0" : "1")],
    say_announcer: ["say_announcer <line>: play an announcer line (no argument lists them)", (a) => {
      const lines = ctx.announcerLines();
      if (!a.length) return print(Object.entries(lines).map(([id, l]) => `  ${id.padEnd(18)} ${l.text}`).join("\n"));
      if (!lines[a[0]]) return print(`no line "${a[0]}"; say_announcer lists them`, "warn");
      ctx.vox({ line: a[0] });
    }],
    play_music: ["play_music <id>: play one pass of a music loop or stinger (no argument lists them; cl_music 0 mutes music)", (a) => {
      const c = ctx.musicCatalog();
      const all = { ...c.loops, ...c.stingers };
      if (!a.length) {
        const row = ([id, m]) => `  ${id.padEnd(14)} ${m.name} (${m.seconds} s)`;
        return print(["loops:", ...Object.entries(c.loops).map(row), "stingers:", ...Object.entries(c.stingers).map(row)].join("\n"));
      }
      if (!all[a[0]] && !a[0].startsWith("mvp:")) return print(`no music "${a[0]}"; play_music lists them`, "warn");
      print(`playing ${ctx.playMusic(a[0])}`);
    }],
    vox: ["vox [@voice] <phonemes>: speak ARPAbet with SlopVox, e.g. vox HH EH1 L OW1 _ W ER1 L D", (a) => {
      let voice;
      if (a[0]?.startsWith("@")) voice = a.shift().slice(1);
      const ph = a.join(" ").replace(/["']/g, "").trim();
      if (!ph) return print("vox [@announcer|@monster|@taunt] <phonemes>  (~3 before a syllable stutters it)", "dim");
      ctx.vox({ ph, voice });
    }],
    prof_dump: ["prof_dump: print the frame-time profile (what cl_showprof 2 shows: sections, CPU and GPU ms)", () => {
      const t = ctx.profDump?.();
      if (t == null) return print("the profiler is off: cl_showprof 1 (or 2, or cl_showfps 1) turns it on", "warn");
      print(t);
    }],
    prof_reset: ["prof_reset: clear the frame-time profile's window (start measuring afresh)", () => { ctx.profReset?.(); print("profile reset"); }],
    slop: ["release the slop", () => { ctx.slop(); print("*squelch*"); }],
    admin_login: ["admin_login <password>: unlock admin commands for this session", (a) => ctx.send({ t: "admin_login", pw: a.join(" ") })],
    admin_logout: ["drop admin rights", () => ctx.send({ t: "admin_logout" })],
    say: ["say <text>: chat to everyone", (a) => ctx.send({ t: "say", text: a.join(" "), tm: false })],
    say_team: ["say_team <text>: chat to your team", (a) => ctx.send({ t: "say", text: a.join(" "), tm: true })],
    rcon: ["rcon <command> [args]: run an admin command on the server (rcon help)", (a) => ctx.send({ t: "rcon", cmd: a[0] || "help", args: a.slice(1) })],
    maps: ["list the maps (Esc → MAPS shows them with previews)", async () => {
      try {
        const cur = ctx.status().map;
        for (const m of await ctx.maps()) print(`  ${m.name === cur ? "*" : " "} ${m.name.padEnd(13)} ${String(m.maxPlayers).padStart(2)}p  ${m.desc}`, m.name === cur ? "" : "dim");
        print("changelevel <map> to switch (admin)", "dim");
      } catch { print("couldn't load the map list", "warn"); }
    }],
    vote: ["vote <1-3|map>: vote in the map vote (also F1-F3)", (a) => {
      if (!ctx.vote(a[0] || "")) print("no map vote running, or no such option", "warn");
    }],
    noclip: ["no", () => print("you are already clipping. emotionally.")],
    quit: ["you can't quit slop", () => print("there is no escape from de_slop. (close the tab)")],
  };

  // Typed without "rcon": forwarded to the server as admin commands.
  const SERVER_CMDS = ["give", "setpos", "bot_teleport", "car_hp", "kick", "ban", "changelevel", "mapvote", "mp_maprotation", "restart", "say_admin", "mp_friendlyfire", "mp_wallbang", "mp_roundtime", "mp_freezetime", "mp_respawntime", "mp_respawn", "mp_c4timer", "mp_c4_show_timer", "mp_gpus_to_win", "mp_tickets", "mp_race_laps", "mp_race_races", "mp_startmoney", "mp_race_combat", "mp_respawn_delay", "mp_round_restart_delay", "mp_maxrounds", "mp_overtime_enable", "mp_overtime_maxrounds", "mp_halftime_duration", "mp_match_restart_delay", "mp_warmup_time", "mp_warmup_end", "sv_load_wait", "sv_gravity", "sv_cheats", "bot_add_vibe", "bot_add_artisan", "bot_patrol", "bot_ammo", "bot_quota", "bot_difficulty", "bot_autonav", "mp_buytime", "mp_afk_rounds", "mp_autoteambalance", "mp_limitteams", "mp_gravityboots", "mp_loadout", "mp_nade_refill", "mp_buy_guns",
    "map_edit", "map_op", "map_undo", "map_redo", "map_playtest", "map_save", "sv_prof"];
  const SERVER_HELP = {
    give: ["<weapon>", "give yourself a weapon"], setpos: ["x y z [yaw]", "move yourself there"], bot_teleport: ["x y z [yaw]", "move every bot (tests)"],
    kick: ["<name|id>", "kick a player"], ban: ["<name|id> [minutes]", "ban by IP (in memory)"],
    changelevel: ["<map>", "change the map (maps lists them)"], mapvote: ["[seconds|end]", "vote on the next map (end: count it now)"],
    mp_maprotation: ["<map,map,...>|all", "maps the vote offers"], restart: ["", "restart the match"], say_admin: ["<msg>", "announce as admin"],
    mp_friendlyfire: ["0|1", "team damage"], mp_wallbang: ["0|1", "bullets through thin walls and props"], mp_roundtime: ["<seconds>", "round length"], mp_freezetime: ["<seconds>", "buy time"],
    sv_gravity: ["<m/s²>", "gravity"], sv_cheats: ["0|1", "cheats for everyone"],
    mp_gpus_to_win: ["<n>", "GPU Drop: GPUs to secure for a round win"],
    mp_tickets: ["<n>", "tickets mode: each team's ticket backlog (every death closes one; 0 loses)"],
    mp_startmoney: ["<$>", "money at the match start (-1: the economy's $800)"],
    mp_race_laps: ["<n>", "race mode: laps to drive (every gate in order; docs/racing.md)"],
    mp_race_combat: ["0|1", "race mode: 1 racers hurt each other; 0 nobody hurts anybody (parkour)"],
    mp_respawn_delay: ["<seconds>", "tickets mode: time dead before respawning"],
    bot_patrol: ["x0 z0 x1 z1 | off", "target bots walk back and forth (tests)"],
    bot_ammo: ["<mag> [reserve]", "set the playing bots' guns to this much ammo (0 0: the keyboard)"],
    bot_add_vibe: ["", "add a playing bot to the Vibe Coders"], bot_add_artisan: ["", "add a playing bot to the Artisans"],
    bot_quota: ["<n>", "playing bots fill the teams up to n players"], bot_difficulty: ["0-3", "playing bots' skill"], bot_autonav: ["0|1", "1: bots route on a nav graph built from the map (next map load)"],
    mp_buytime: ["<seconds>", "buy time after the freeze"],
    mp_afk_rounds: ["<n>|auto", "idle rounds before a player goes to spectators (0 = never)"],
    mp_autoteambalance: ["0|1|auto", "move the newest players off a side 2+ bigger at round start"],
    mp_limitteams: ["<n>", "a side may have at most n more players than the other after a join (0 = no limit)"],
    mp_loadout: ["default|nades", "a spawn's weapons: nades = the keyboard and one of every grenade"],
    mp_nade_refill: ["<seconds>", "a thrown grenade comes back after this (0: never)"],
    mp_buy_guns: ["0|1", "guns for sale (0: grenades and gear only)"],
    map_edit: ["new <name> | clone <map> [<name>] | stop | log [n]", "edit the map live: admins fly through walls, bots stand (no args: the session)"],
    map_op: ["<json op> | help", "one map edit: box_add, box_move, box_material, spawn_add, zone_set, nav_set, rule_set, ... (help lists them)"],
    map_undo: ["", "undo the last map edit"],
    map_redo: ["", "redo the last undone map edit"],
    map_playtest: ["[0|1]", "play the edited map as it is (bots on, no noclip); again: back to editing"],
    map_save: ["[name]", "check the edited map and save it to the server's maps dir"],
    mp_gravityboots: ["0|1|2", "1: sell the Gravity Override (boots + grappling hook); 2: everyone wears it, free; a map may pin it"],
    sv_prof: ["[reset]", "where the server's 100 Hz tick goes, step by step (ms over the last 2 s); reset: measure afresh"],
  };
  for (const c of SERVER_CMDS) {
    const [args, desc] = SERVER_HELP[c] || ["", ""];
    COMMANDS[c] = [`${c}${args ? " " + args : ""}: ${desc} (admin)`, (a) => ctx.send({ t: "rcon", cmd: c, args: a })];
  }
  // Every plain bindable action (reload, slot1..3, drop, lastinv, ...) is a
  // console command too: binds run them through exec. Without these, every
  // non-"+" key bind silently does nothing.
  for (const x of ACTIONS) if (x.cmd[0] !== "+" && !COMMANDS[x.cmd]) COMMANDS[x.cmd] = [x.label.toLowerCase(), () => ctx.action?.(x.cmd)];

  // Runs each ;-separated command of line; returns the ones it didn't know
  // (each printed as Unknown command): the test API fails a step on them.
  function exec(line) {
    const unknown = [];
    for (const part of line.split(";")) {
      const [cmd, ...args] = part.trim().split(/\s+/);
      if (!cmd) continue;
      const k = cmd.toLowerCase();
      if (COMMANDS[k]) { try { COMMANDS[k][1](args); } catch (e) { print(String(e), "warn"); } }
      else if (CVARS[k]) args.length ? setCvar(k, args.join(" ")) : print(fmt(k));
      else { print(`Unknown command "${cmd}"`, "warn"); unknown.push(cmd); }
    }
    return unknown;
  }

  // Mirror the browser console into the scrollback.
  for (const [lvl, kind] of [["log", ""], ["info", ""], ["warn", "warn"], ["error", "warn"]]) {
    const orig = console[lvl].bind(console);
    console[lvl] = (...a) => { orig(...a); print(a.map((x) => (typeof x === "string" ? x : safeJson(x))).join(" "), kind); };
  }
  addEventListener("error", (e) => print(`error: ${e.message}`, "warn"));

  print("counterslop console. type help. the key left of 1 closes it.", "dim");
  return { print, printSections, exec, toggle, get open() { return open; }, has: (c) => !!COMMANDS[c] || !!CVARS[c],
    commands: () => Object.keys(COMMANDS), serverCommands: () => [...SERVER_CMDS] };
}

// "w" -> KeyW, "5" -> Digit5, "space" -> Space, anything else as given (F1, ShiftLeft, ...).
export function keyCode(name) {
  if (/^[a-z]$/i.test(name)) return "Key" + name.toUpperCase();
  if (/^[0-9]$/.test(name)) return "Digit" + name;
  if (/^mouse\d+$/i.test(name)) return "Mouse" + name.slice(5); // raw event.button: mouse0 = primary, mouse2 = secondary
  const special = { mwheelup: "MWheelUp", mwheeldown: "MWheelDown", space: "Space", tab: "Tab", ctrl: "ControlLeft", shift: "ShiftLeft", alt: "AltLeft", enter: "Enter" };
  return special[name.toLowerCase()] || name;
}

function safeJson(x) { try { return JSON.stringify(x); } catch { return String(x); } }
function loadHist() { try { return JSON.parse(localStorage.getItem(HIST_KEY) || "[]"); } catch { return []; } }
function saveHist(h) { try { localStorage.setItem(HIST_KEY, JSON.stringify(h)); } catch {} }
