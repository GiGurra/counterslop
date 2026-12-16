# counterslop

A browser parody of a certain tactical shooter. Everything you see is shaders and
flat colours on boxes (no textures), everything you hear is synthesized with WebAudio
(no sound files), and the guns are toys.

One Go binary serves the client (embedded `web/`, no JS build: Preact + htm via an
import map) and a websocket game server at `/ws`.

## Install

```sh
brew install gigurra/tap/counterslop   # macOS / Linux (Homebrew)
counterslop                            # then open http://localhost:8080
```

Prebuilt binaries (linux/darwin, amd64/arm64) are on the
[releases page](https://github.com/GiGurra/counterslop/releases). With Go:
`go install github.com/gigurra/counterslop@latest`.

## Run from source

```sh
go run . --addr 127.0.0.1:8080             # embedded client
go run . --addr 127.0.0.1:8080 --dev web   # serve web/ from disk for live edits
go run . --help                            # every flag and its env var (two dashes: --addr, --bots, ...)
go run . --maps-dir ./maps                  # custom maps from <name>.json files, hot-reloaded (docs/custom-maps.md)
go run . map export de_slop --as de_mine --out ./maps   # a built-in map as a file to edit; `map check` validates one
go build -ldflags "-X main.version=$(git rev-parse --short HEAD)" -o counterslop .
```

Endpoints: `/` client, `/ws` game socket, `/map.json`, `/healthz`, `/version`.

## Controls

WASD move · Shift sneak (silent) · Space jump · Mouse aim/shoot · R reload · Tab scores · Esc pause · F11 fullscreen

On a phone or a tablet (landscape) the touch controls come up by themselves: a stick where your
left thumb lands (a light push sneaks), drag on the right to look, FIRE (hold and drag to spray),
JUMP, DUCK, SCOPE, R, USE (plant, defuse; with nothing to use, the Gravity Override's hook where you wear it: hold and drag to steer), the weapon strip, the buy badge to buy, ☰ for the menu.
Options → Controls → Touch: on/off, look speed, gyro aiming (turn the phone to aim).
Install it as an app: Chrome's menu → Add to Home screen → Install (Android; Safari: Share → Add to
Home Screen). It then opens fullscreen in its own window, in landscape.

## Graphics

WebGPU is the renderer: the game picks it by itself wherever the browser gives it a GPU
adapter and device. Where it can't (no WebGPU in the browser, no adapter), the game runs
WebGL 2, the legacy renderer, and says why in the console and under Options → Renderer.
Options → Renderer (or `r_renderer webgpu|webgl|pathtrace` in the console) switches live,
without leaving the match; a choice you made is kept. The ray tracer (`pathtrace`, on
WebGPU) is experimental. Details: `docs/webgpu.md`.

Release note: WebGPU is now the default renderer on every device (before: WebGL, with
WebGPU opt-in and experimental); WebGL stays selectable as "WebGL 2 (legacy)", for browsers
without WebGPU.

## Layout

- `internal/game` – the authoritative game server: 100 Hz sim ticks; clients send their input
  commands at 100 Hz (each packet repeats the unacknowledged ones) and get a snapshot every
  3rd tick (~33 Hz). Rounds, economy, bots, grenades, GPU Drop.
- `internal/sim` – movement and collision, written once in Go; the client runs the same code
  translated to JS (`cmd/gojs`) to predict its own player.
- `internal/content` – maps built from prefabs, sent to the client as data.
- `web/engine` – the renderers: WebGPU (the default: `docs/webgpu.md`), WebGL 2 (legacy, the
  fallback) and an experimental ray tracer on WebGPU behind `r_renderer pathtrace` (`docs/raytrace.md`), input, audio, the socket and remote-player interpolation.
- `web/game` – client glue: prediction and reconciliation, weapons, HUD wiring.
- `web/ui` – Preact HUD, menus and console. `web/gen`, `web/assets` – procedural shaders,
  models, synthesized sounds and voice.

Contributor notes: `CLAUDE.md` (architecture, rules), `TESTING.md`, `docs/`.

## Deploy

Run the binary (a release, or `go build`) behind any HTTPS reverse proxy that passes
websockets through, and keep the `Host` header: the game socket only accepts its own origin.

```sh
COUNTERSLOP_ADMIN_PASSWORD=... counterslop --addr 127.0.0.1:8080
```

- No admin password (neither `--admin-password-file` nor `$COUNTERSLOP_ADMIN_PASSWORD`) means
  every player is an admin.
- `curl /version` shows what a server runs; `/healthz` is the health check.
- Deploy only commits whose `ci` check is green; every green push to `main` is also released
  (tag, binaries, Homebrew).
- Never pass `--test` to a public server: it turns off the speed checks.
