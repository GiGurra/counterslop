# counterslop

A browser parody of a certain tactical shooter: Vibe Coders against Artisans, a bomb called
The Big Diff, and guns named after developer habits. It runs in a browser tab, on phones too, served by one Go binary.
Nothing in it is drawn or recorded by hand: every surface is a shader on boxes, every sound
is synthesized.

![A live round on de_slop](docs/screenshots/firefight.jpg)

## What's in it

- **Game modes:**
  - bomb defuse (the `de_` maps: plant The Big Diff at site A or B, or defuse it);
  - races and stunt racing in cars (`rc_`) and a parkour race on foot (`pk_happy_path`);
  - surf (`surf_scope_creep`);
  - Star Slop, Earth against the Moon in a tickets (conquest) mode: Earth boards rockets,
    launches and storms the Moon's fortress (`cq_moonshot`);
  - GPU Drop, where scalpers try to carry graphics cards out of a store (`gs_`);
  - a grenades-only map (`he_merge_hell`).
- **22 maps**, a map vote at the end of a match, and a Maps screen with previews drawn in the
  browser.
- **Bots** that buy, walk to the sites and fight (`bot_quota`, `bot_difficulty`), and drive the
  races.
- **Procedural everything:** no textures, models or sound files. Materials are GLSL, models are
  boxes built in code, sounds and the announcer's voice are synthesized with WebAudio.
- **Renderers:**
  - WebGPU, the default;
  - WebGL 2, the fallback;
  - an experimental ray tracer (`r_renderer pathtrace`).
- **Phones and tablets:** touch controls, gyro aiming, and an installable app.
- **Maps as files:** custom maps load from a directory and reload when the files change. A live
  map editor lets admins build a map together in a running match.
- **Replays:** a server can record every round to watch again.

## Screenshots

| | |
|---|---|
| ![The buy menu](docs/screenshots/buy-menu.jpg) the buy menu | ![Surfing on surf_scope_creep](docs/screenshots/surf.jpg) surf_scope_creep, mid-slide |
| ![The grid on rc_infinite_loop](docs/screenshots/stunt-race.jpg) a race start on rc_infinite_loop | ![Earth over the Moon on cq_moonshot](docs/screenshots/star-slop.jpg) Star Slop on cq_moonshot |
| ![GPU Drop on gs_kiosk](docs/screenshots/gpu-drop.jpg) GPU Drop: a dropped GPU and its beacon | ![Lamp shadows on de_rackmount](docs/screenshots/lamps.jpg) lamp shadows on de_rackmount |
| ![The touch layout on a phone](docs/screenshots/phone.jpg) on a phone | |

The screenshots are generated: `make readme-shots` plays scripted scenes (`sim/scenarios/readme-shots*.json`)
in headless Chrome on this machine's GPU and writes them to `docs/screenshots/`.

## Install

```sh
brew install gigurra/tap/counterslop   # macOS / Linux (Homebrew)
counterslop                            # then open http://localhost:8080
```

Prebuilt binaries (linux/darwin, amd64/arm64) are on the
[releases page](https://github.com/GiGurra/counterslop/releases). With Go:
`go install github.com/gigurra/counterslop@latest`.

## Try it

**A server with bots.** Start it, open the page, and in the console (the key under Esc: `` ` ``):

```sh
counterslop --addr :8080
```

```
bot_quota 8          // playing bots fill both teams up to 8 players (you replace one)
bot_difficulty 2     // 0-3
changelevel de_legacy
```

`counterslop --bots 4` starts with target-practice bots instead. `counterslop --help` lists every
flag with its environment variable (`--addr` is `COUNTERSLOP_ADDR`, and so on).

**A few console commands.** `help` lists them all; `rcon help` lists the server's.

```
changelevel rc_infinite_loop   // another map (or pick one on the Maps screen)
mp_roundtime 60                // round length in seconds; mp_freezetime, mp_warmup_end, ...
r_renderer webgl               // webgpu | webgl | pathtrace, switched live
cl_showprof 1                  // the frame profiler
vote 2                         // the end-of-match map vote (also F1-F3)
```

**A custom map.** Export a built-in map as JSON, edit it, and let the server pick it up:

```sh
mkdir maps
counterslop map export de_slop --as de_mine --out ./maps
counterslop map check ./maps/de_mine.json      # what the server would say about it
counterslop --maps-dir ./maps                  # loads every <name>.json; edits reload live
```

Then `changelevel de_mine`. To build one in the game instead, use `map_edit new de_mine`, then
`map_playtest`, then `map_save` (`docs/map-editor.md`). The format is in `docs/custom-maps.md`.

**A LAN party.** Run it on one machine, and everyone opens `http://<that machine's LAN address>:8080`:

```sh
COUNTERSLOP_ADMIN_PASSWORD=pick-one counterslop --addr :8080 --replays
```

- Players who know the password type `admin_login <password>` to change maps and settings.
  Without a password, everyone is an admin.
- `--replays` records every round under `./replays`; `/replays` on the server lists them for
  download.
- Over plain http on a LAN address, browsers withhold WebGPU, gyro aiming and installing the
  app. Add `--tls` to get them back: see [HTTPS without a proxy](#https-without-a-proxy).

## HTTPS without a proxy

**Why HTTPS.** Browsers give some features only to a secure origin: HTTPS, or the machine's own
localhost. Over plain http from another machine (a LAN party, a phone), the game loses:
- WebGPU, the intended renderer; it falls back to WebGL 2 and says why;
- gyro aiming and tilt steering, because the motion sensors are off;
- installing the app on a phone;
- the clipboard API. The console's copy falls back to an older method, and paste still works
  through the browser.

Sound is plain WebAudio and works either way. `--tls` exists so that a LAN game gets all of these
without setting up a proxy.

`--tls` serves HTTPS on `--addr` with certificates the server makes itself:

```sh
counterslop --addr :8443 --tls                                  # then open the https:// URLs it prints
counterslop --addr :8443 --tls --tls-host game.lan --tls-host 192.168.1.20
```

- **The first start** makes a local CA (`ca.pem`, valid 10 years), then a server certificate
  signed by it for the `--tls-host` names and IPs.
  - Without `--tls-host`, it covers localhost, this machine's hostname and its network
    addresses.
  - Later starts reuse it. They issue a new one from the same CA when a host is new or the
    certificate has 30 days left.
- **Changing the hosts:** restart with the new `--tls-host` list. Only the server certificate is
  reissued, from the same CA, so devices that trust `ca.pem` keep working; the old certificate
  is kept as `server.pem.prev`. The CA is never replaced: if one of `ca.pem` and `ca-key.pem` is
  missing, or they don't match, the server refuses to start.
- **The files** live in `~/.config/counterslop/certs` (the user config directory on macOS and
  Windows; `--tls-dir` to change it). The keys never leave that directory.
- **Your own certificate:** `--tls-cert` and `--tls-key` use it instead, for example from
  Let's Encrypt or mkcert. They are never modified; a `--tls-host` they don't cover gets a
  warning in the log.
- **Environment variables:** `COUNTERSLOP_TLS=true`, `COUNTERSLOP_TLS_HOSTS=game.lan,192.168.1.20`.

Trust `ca.pem` once on each device. The server log prints its path and SHA-256 fingerprint, and
phones can download it from `https://<server>:8443/ca.pem` (tap past the warning that one time):

- **Chrome, Edge:** Settings → Privacy and security → Security → Manage certificates. Import it as
  a trusted root (authority). On Windows and macOS this opens the system's store.
- **Firefox:** Settings → Privacy & Security → Certificates → View Certificates → Authorities →
  Import, then tick "Trust this CA to identify websites".
- **macOS:** open it in Keychain Access, open the certificate, then Trust → When using this
  certificate: Always Trust.
- **Android:** Settings → Security & privacy → More security settings → Encryption &
  credentials → Install a certificate → CA certificate, and pick the downloaded file. The menu
  names vary by phone; search Settings for "CA certificate".
- **iPhone, iPad:** open /ca.pem in Safari and allow the profile. Then Settings → General → VPN
  & Device Management → install it. Then Settings → General → About → Certificate Trust
  Settings → turn on full trust for it.

The CA can vouch for any site to a device that trusts it, so keep `ca-key.pem` private (the
server refuses to start if others can read it). For a public server, use a reverse proxy with
a real certificate (Deploy).

## Run from source

```sh
go run . --addr 127.0.0.1:8080             # embedded client
go run . --addr 127.0.0.1:8080 --dev web   # serve web/ from disk for live edits
go build -ldflags "-X main.version=$(git rev-parse --short HEAD)" -o counterslop .
```

Endpoints: `/` client, `/ws` game socket, `/map.json`, `/healthz`, `/version`.

## Controls

WASD move · Shift sneak (silent) · Space jump · Mouse aim/shoot · R reload · B buy · Tab scores · `` ` `` console · Esc pause · F11 fullscreen

On a phone or tablet in landscape, the touch controls come up by themselves:
- a stick where your left thumb lands (a light push sneaks), and drag on the right to look;
- FIRE (hold and drag to spray), JUMP, DUCK, SCOPE, R and USE;
- the weapon strip, the buy badge, and ☰ for the menu.

Options → Controls → Touch sets them on or off, the look speed, and gyro aiming (turn the
phone to aim).

To install it as an app: Chrome's menu → Add to Home screen → Install (on iPhone, Safari: Share →
Add to Home Screen). On Android it then opens fullscreen in landscape.

## Graphics

The game uses WebGPU wherever the browser offers it, and WebGL 2 otherwise; Options → Renderer
says which and why. Browsers offer WebGPU only on a secure origin: over plain http from another
machine, use [`--tls`](#https-without-a-proxy).
`r_renderer webgpu|webgl|pathtrace` switches live, without leaving the
match. The ray tracer (`pathtrace`) is experimental. Details: `docs/webgpu.md`,
`docs/raytrace.md`.

## Deploy

For a public server, run the binary behind any HTTPS reverse proxy with a real certificate that
passes websockets through, and keep the `Host` header: the game socket only accepts its own
origin. (`--tls` with `--tls-cert`/`--tls-key` also works without a proxy.)

```sh
COUNTERSLOP_ADMIN_PASSWORD=... counterslop --addr 127.0.0.1:8080
```

- Without an admin password (`--admin-password-file` or `$COUNTERSLOP_ADMIN_PASSWORD`), every
  player is an admin.
- `/version` shows what a server runs; `/healthz` is the health check.
- Never pass `--test` to a public server: it turns off the speed checks.

## How it's built

One Go binary: an authoritative game server (100 Hz ticks) and the embedded client (`web/`,
Preact + htm, no JS build step). Movement and the weapon rules are written once in Go, and the
client runs the same code translated to JS to predict its own player. Maps are Go, sent to the
client as data. The architecture and the house rules are in `CLAUDE.md`. Tests are in
`TESTING.md`, design notes in `docs/`.
