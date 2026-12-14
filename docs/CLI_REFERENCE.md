# OmniPilot CLI Reference (`omnipilot` / `omnic` v1.0.0)

OmniPilot exposes **34 CLI commands** (5 daemon/IPC commands and 29 device action commands/shorthands backed by 29 wire `DEVICE_COMMANDS`).

---

## Global Flags & Exit Codes

Available across commands:
- `--target <id|platform|name>`: Route command to a specific connected device (`android`, `windows`, `linux`, `macos`, `browser`, exact `deviceId`, `deviceId` prefix, or `deviceName` substring).
- `--json`: Emit machine-readable JSON (`{ "ok": true, ... }` or `{ "ok": false, "error": { "code", "message" } }`).
- `--timeout <ms>`: Override command timeout (`100..900000`, default `15000`; `30000` for `files read`, `files write`, `shell`; `audio` and long gestures auto-scale above `15000`).
- `-v, --version`: Print CLI version (`1.0.0`).
- `-h, --help`: Print help (`omnic <cmd> --help` works on every subcommand).

**Process Exit Codes:**
- `0`: Success
- `2`: `ERR_INVALID_PAYLOAD` or `ERR_UNKNOWN_COMMAND` (bad CLI arguments / malformed JSON)
- `1`: Runtime/device/IPC error (e.g., `ERR_PAUSED_BY_USER`, `ERR_DEVICE_OFFLINE`, `ERR_UNSUPPORTED`, `ERR_TIMEOUT`)

---

## 1. Daemon & Multi-Device Commands

### `omnic serve`
Start the RFC 6455 WebSocket server and local IPC server (`~/.omnipilot/ipc.sock`, `0600`).
```bash
omnic serve [--host 127.0.0.1] [--port 8765] [--public-url <ws://|wss://>] [--out-dir ./screenshots_omniC] [--daemon] [--idle-timeout <0..86400>] [--json]
```
- `--daemon`: Detach into background; writes logs to `~/.omnipilot/daemon.log` (JSON stdout includes `pid`, `wsHost`, `wsPort`, `connectUrl`, `logPath`).

### `omnic pair`
Mint a new single-use `XXXX-XXXX` pairing code and connect URL while `serve` is running.
```bash
omnic pair [--timeout <ms>] [--json]
# JSON: { "ok": true, "pairingCode": "K9M4-P2X7", "connectUrl": "ws://..." }
```

### `omnic devices`
List all connected targets, platforms, capabilities, and ping latencies.
```bash
omnic devices [--timeout <ms>] [--json]
# JSON: { "ok": true, "devices": [ { "deviceId", "deviceName", "platform", "sdkInt", "osVersion", "arch", "appVersion", "capabilities", "latencyMs", "status" } ] }
```

### `omnic status`
Report daemon PID, WS host/port, and connected targets.
```bash
omnic status [--timeout <ms>] [--json]
```

### `omnic stop`
Gracefully shut down the running daemon and clean up `~/.omnipilot/ipc.sock` and `daemon.json`.
```bash
omnic stop [--timeout <ms>] [--json]
```

---

## 2. Capture & Inspection Commands

### `omnic screenshot`
Capture a PNG screenshot and its paired UI coordinate JSON file.
```bash
omnic screenshot [--out-dir ./screenshots_omniC] [--name <prefix>] [--no-ui] [--method auto|accessibility|projection|desktop|browser] [--target <dev>] [--timeout <ms>] [--json]
```
- Writes `<out-dir>/<name>.png` and `<out-dir>/<name>.json` (default `shot_<UTC_timestamp>`).
- `--method`:
  - `auto` (default): Chooses the native capture backend for the target platform.
  - `accessibility`: Android 11+ (`API 30+`) `AccessibilityService.takeScreenshot()`.
  - `projection`: Android `MediaProjection` capture.
  - `browser`: Chromium Extension `captureVisibleTab` (normalized to CSS viewport pixels).
  - `desktop`: Desktop OS native capture.
  - Platform validation: Browser Extension accepts `auto` or `browser` only (rejects `desktop`, `accessibility`, `projection`, and `webview` with `ERR_INVALID_PAYLOAD`); Android accepts `auto`, `accessibility`, or `projection` (rejects `desktop`, `browser`, `webview`); Desktop captures natively (`captureMethod: "desktop"`, rejects `browser`, `webview`).
- JSON stdout keys: `ok`, `screenshot_path`, `ui_json_path`, `element_count`, `screen`, `active_package`, `active_window`, `capture_method`, `bytes`.

### `omnic ui-tree`
Dump the current UI hierarchy (Accessibility / UIA / AT-SPI2 / AXUIElement / DOM + Open Shadow DOM) without capturing an image.
```bash
omnic ui-tree [--out-dir ./screenshots_omniC] [--name <prefix>] [--stdout] [--include-all] [--target <dev>] [--json]
```
- Writes `ui_<UTC_timestamp>.json` unless `--stdout` is passed without `--out-dir`.
- `--include-all`: Include non-interactive layout/text container nodes.

### `omnic audio`
Record a 44.1 kHz mono PCM16 `.wav` clip (`./audio_omniC/` by default). Supported on **Android** and **Desktop** (`ERR_UNSUPPORTED` on Browser).
```bash
omnic audio [--duration <1..60>] [--source internal|mic] [--out-dir ./audio_omniC] [--name <prefix>] [--target <dev>] [--json]
```
- Default: `--duration 5`, `--source internal`.
- JSON stdout keys: `ok`, `audio_path`, `duration_sec`, `source`, `sample_rate`, `drm_or_opt_out_warning`, `bytes`.

---

## 3. Pointer, Touch, Keyboard & Gaming Input Commands

### `omnic tap` & `omnic long-press`
```bash
omnic tap --x <0..100000> --y <0..100000> [--duration <1..60000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
omnic long-press --x <0..100000> --y <0..100000> [--duration <1..60000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Default `--duration`: `50` ms (`tap`), `600` ms (`long-press`).

### `omnic click`
```bash
omnic click --x <0..100000> --y <0..100000> [--button left|right|middle] [--clicks <1..5>] [--duration <1..60000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Defaults: `--button left`, `--clicks 1`, `--duration 50`. On Android, `right` maps to a `>= 600ms` long-press.

### `omnic move`
```bash
omnic move (--x <int> --y <int> | --waypoints '[[x,y],...]') [--duration <0..60000>] [--curve <-2000..2000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Default `--duration`: `250` ms. On Desktop and Browser, moves smoothly along straight/Bezier/Catmull-Rom trajectories; on Android, focuses the Accessibility node at the target coordinates (`ACTION_ACCESSIBILITY_FOCUS`).

### `omnic scroll`
```bash
omnic scroll [--x <int> --y <int>] (--direction up|down|left|right [--amount <1..100>] | --dx <-100..100> --dy <-100..100>) [--duration <0..60000>] [--human] [--target <dev>] [--json]
```
- Defaults: `--amount 3`, `--duration 200` ms.

### `omnic swipe` & `omnic drag`
```bash
omnic swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration <1..60000>] [--hold-start-ms <0..30000>] [--hold-end-ms <0..30000>] [--human] [--curve <-2000..2000>] [--jitter <0..200>] [--target <dev>] [--json]
omnic drag  --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration 300] [--hold-start-ms 150] [--hold-end-ms 100] [--human] [--curve <-2000..2000>] [--jitter <0..200>] [--target <dev>] [--json]
```
- `drag` is an alias for `swipe` with default precision holds (`150ms` start, `100ms` end). Total span `holdStartMs + durationMs + holdEndMs <= 60000`.

### `omnic pinch`
```bash
omnic pinch --x <int> --y <int> --scale <0.05..20> [--spread <10..10000>] [--duration <10..60000>] [--human] [--target <dev>] [--json]
```
- Defaults: `--spread 250`, `--duration 350` ms.

### `omnic gesture`
```bash
omnic gesture (--strokes '<json>' | --segments '<json>') [--smooth] [--target <dev>] [--json]
```
- Supports up to 10 concurrent strokes, up to 20 chained segments (`willContinue`/`continuesFrom`, `id`), optional `--smooth` Catmull-Rom interpolation, `60000` ms total span cap.

### `omnic multi-tap`
```bash
omnic multi-tap (--points '[[x1,y1],[x2,y2],...]' | --point x,y --point x,y ...) [--duration <1..60000>] [--stagger-ms <0..5000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Supports `2..10` simultaneous points; defaults: `--duration 50`, `--stagger-ms 0`.

### `omnic joystick`
```bash
omnic joystick --x <int> --y <int> (--angle <-3600..3600> --distance <1..5000> | --dx <-5000..5000> --dy <-5000..5000> | --waypoints '[[x,y],...]') [--move-ms <1..30000>] [--hold-ms <0..55000>] [--buttons '[{"x":950,"y":1800,"atMs":150,"durationMs":60}]'] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Angle convention: `0` = right, `90` = up, `180` = left, `270` = down. Default `--hold-ms 500`, `--move-ms 120` (or `max(120, waypoints.length * 80)`). Up to 9 concurrent buttons.

### `omnic two-finger-swipe` & `omnic rotate`
```bash
omnic two-finger-swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--spacing <10..2000>] [--duration <1..60000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
omnic rotate --x <int> --y <int> --angle <-720..720> [--radius <10..5000>] [--start-angle <-3600..3600>] [--duration <10..60000>] [--human] [--target <dev>] [--json]
```
- Defaults: `two-finger-swipe` `--spacing 140`, `--duration 350`; `rotate` `--radius 200`, `--start-angle 0`, `--duration 400`.

### `omnic combo` & `omnic rapid-tap`
```bash
omnic combo (--steps '<json>' | --x <int> --y <int> --count <1..50> [--interval-ms <0..10000>] [--duration-ms <1..5000>] [--jitter <0..200>] [--human]) [--repeat <1..20>] [--target <dev>] [--json]
omnic rapid-tap --x <int> --y <int> [--count <1..50>] [--interval-ms 40] [--duration-ms 30] [--jitter <0..200>] [--human] [--target <dev>] [--json]
```
- Allowed step `type`s: `tap`, `click`, `move`, `scroll`, `swipe`, `multi_tap`, `wait`, `key`, `type`, `joystick` (max 50 steps, `--repeat 1..20`, 60s total cap).

### `omnic type`
```bash
omnic type --text "<string>" [--clear] [--submit] [--mode auto|paste|step] [--delay-ms <0..2000>] [--human] [--target <dev>] [--json]
```
- Default `--delay-ms`: `35` when `--mode step`, `42` when `--human` (non-`paste`), otherwise `0`.

### `omnic key` & `omnic hotkey`
```bash
omnic key    --key  <KEY|MOD+KEY> [--action press|down|up] [--repeat <1..50>] [--human] [--target <dev>] [--json]
omnic hotkey --keys <MOD+KEY>     [--action press|down|up] [--repeat <1..50>] [--human] [--target <dev>] [--json]
```
- Up to 5 keys per chord. Supported modifiers & aliases: `CTRL`/`LCTRL`/`RCTRL` (`CONTROL`), `ALT`/`LALT`/`RALT` (`OPTION`), `SHIFT`/`LSHIFT`/`RSHIFT`, `META`/`LWIN`/`RWIN` (`WIN`, `SUPER`, `CMD`, `COMMAND`).
- Supported primary keys: `A`..`Z`, `0`..`9`, `F1`..`F24` (`F1`..`F20` on macOS), `NUMPAD_0`..`NUMPAD_9`, `NUMPAD_ADD`/`SUB`/`MUL`/`DIV`/`DECIMAL`/`ENTER`, `HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `POWER_DIALOG`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`, `ENTER` (`RETURN`), `ESCAPE` (`ESC`), `TAB`, `SPACE`, `BACKSPACE`, `DELETE` (`DEL`), `INSERT` (`INS`), `END`, `PAGE_UP` (`PGUP`), `PAGE_DOWN` (`PGDN`), `UP`, `DOWN`, `LEFT`, `RIGHT`, `DPAD_UP`/`DOWN`/`LEFT`/`RIGHT`/`CENTER`, `CAPS_LOCK`, `NUM_LOCK`, `SCROLL_LOCK`, `PRINT_SCREEN` (`PRTSC`/`PRINTSCREEN`), `PAUSE`, `MENU`, `APPS`, punctuation (`MINUS`, `EQUALS`, `PLUS`, `LEFT_BRACKET`, `RIGHT_BRACKET`, `BACKSLASH`, `SEMICOLON`, `APOSTROPHE`, `GRAVE`, `COMMA`, `PERIOD`, `SLASH`), and media keys (`VOLUME_UP`, `VOLUME_DOWN`, `VOLUME_MUTE`, `MEDIA_PLAY_PAUSE`, `MEDIA_NEXT`, `MEDIA_PREV`, `MEDIA_STOP`).

---

## 4. Apps, Windows, Browser, Shell & Files

### `omnic launch`
```bash
omnic launch (--package <pkg> | --component <pkg/activity> | --app <name_or_path>) [--args '["..."]'] [--target <dev>] [--json]
```
- Launches Android app/activity, Desktop executable/app, or focuses/opens matching Browser tab.

### `omnic open-url`
```bash
omnic open-url --url "<https://...>" [--target <dev>] [--json]
```
- Enforces `http://` / `https://` on Android (`ERR_INVALID_PAYLOAD` otherwise); rejects `javascript:`, `vbscript:`, `data:` on Browser (`ERR_USER_DENIED`).

### `omnic windows`
```bash
omnic windows list [--target <dev>] [--json]
omnic windows focus (--id <id> | --title "<substr>" | --pid <int>) [--target <dev>] [--json]
```
- Supported on Desktop and Browser Extension (`ERR_UNSUPPORTED` on Android).

### `omnic browser`
Supported on **Browser Extension (`--target browser`)** (`ERR_UNSUPPORTED` on Android):
```bash
omnic browser tabs [--target <dev>] [--json]
omnic browser new-tab [--url "<url>"] [--target <dev>] [--json]
omnic browser close-tab [--tab-id <int>] [--target <dev>] [--json]
omnic browser back [--tab-id <int>] [--target <dev>] [--json]
omnic browser forward [--tab-id <int>] [--target <dev>] [--json]
omnic browser reload [--tab-id <int>] [--target <dev>] [--json]
omnic browser eval --script "<js>" [--tab-id <int>] [--target <dev>] [--json]
```
- `eval` is **disabled by default** on the Browser Extension (`allowEval: false`) and triggers confirmation when `confirmSensitive` is ON.

### `omnic clipboard`
```bash
omnic clipboard get [--target <dev>] [--json]
omnic clipboard set --text "<string>" [--target <dev>] [--json]
```

### `omnic device-info`
```bash
omnic device-info [--target <dev>] [--json]
```
- Returns platform, OS/SDK, screen dimensions, battery (Android), active app/window/URL, `paused`, `permissions`, and `capabilities`.

### `omnic files`
Supported on **Android** (`github` All Files / `play` SAF) and **Desktop** (`--root-dir` root jail). Returns `ERR_UNSUPPORTED` on Browser Extension.
```bash
omnic files ls    [--path "<dir>"] [--target <dev>] [--json]
omnic files read  --path "<remote_file>" [--out <local_path>] [--out-dir ./files_omniC] [--target <dev>] [--json]
omnic files write --in <local_file> --path "<remote_file>" [--target <dev>] [--json]
omnic files mkdir --path "<dir>" [--target <dev>] [--json]
```
- `files write` enforces a `64 MiB` (`MAX_WS_PAYLOAD_BYTES`) limit with SHA-256 verification and prompts for on-device confirmation when `confirmSensitive` is enabled.

### `omnic shell`
**Desktop only** (`ERR_UNSUPPORTED` on Android and Browser Extension). Requires `--allow-shell` on `omnipilot-agent`.
```bash
omnic shell --cmd "<command>" [--cwd "<dir>"] [--shell <name>] [--target <dev>] [--timeout 30000] [--json]
```
