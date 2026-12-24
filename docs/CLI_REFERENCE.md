# OmniPilot CLI Reference (`omnipilot` / `omnic` & `omnipilot-mcp`)

OmniPilot exposes **46 CLI commands** (5 daemon/IPC commands and 41 device/automation commands & shorthands backed by **38** wire `DEVICE_COMMANDS`), **67** OmniScript instructions, **20** batched `draw` primitives, **17** protocol `ERROR_CODES`, and the zero-dependency stdio MCP server **`omnipilot-mcp`** (**24** annotated tools, protocol `2025-11-25`).

---

## Global Flags & Exit Codes

Available across commands:
- `--target <id|platform|name>`: Route command to a specific connected device (`android`, `windows`, `linux`, `macos`, `browser`, exact `deviceId`, `deviceId` prefix, or `deviceName` substring).
- `--json`: Emit machine-readable JSON (`{ "ok": true, ... }` or `{ "ok": false, "error": { "code", "message" } }`).
- `--timeout <ms>`: Override command timeout (`100..900000`, default `15000`; `30000` for `files read`, `files write`, `shell`; `audio` and long gestures auto-scale above `15000`).
- `-v, --version`: Print CLI version (`1.0.2`).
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

## 2. Capture, Fast Perception & Automation Control Commands

### `omnic observe`
Fast compact UI tree perception with deterministic refs (`e1..eN`), optional structural diffs, optional thumbnails, and live NDJSON delta watching.
```bash
omnic observe [--compact | --full-tree] [--diff] [--interactive-only] [--screenshot none|thumb|full] [--max-elements <1..500>] [--format json|text|dense] [--watch] [--interval-ms <100..5000>] [--max-events <1..1000>] [--out-dir ./screenshots_omniC] [--target <dev>] [--timeout <ms>] [--json]
```
- `--format text` reduces token usage by 5x–10x compared to full JSON bounds trees; `--format dense` strips verbose class prefixes to save ~60–80% further tokens.
- `--diff` returns only `added`/`changed`/`removed` elements vs the last cached observation.
- `--watch` streams NDJSON deltas whenever the screen hash changes (default `--interval-ms 250`, `--max-events 20`).

### `omnic script`
Run, lint, profile, and manage flat zero-AST **OmniScript** (`.omni`) micro-DSL automation scripts (**67** instructions, zero `eval`, stored in `~/.omnipilot/scripts/<name>.omni`).
```bash
omnic script (--file <path> | --code <text> | --run <name> | --save <name> | --list | --show <name> | --delete <name> | --export <name> --out <file> | --import <name> --in <file>) [--var <key=value>]... [--dry-run | --lint] [--profile] [--target <dev>] [--timeout <ms>] [--json]
```

### `omnic draw`
Execute high-speed native batched drawing/painting strokes with zero LLM round-trip per stroke (**20** geometry primitives: `line`, `polyline`, `rect`, `fill_rect`, `triangle`, `polygon`, `fill_poly`, `circle`, `fill_circle`, `ellipse`, `arc`, `bezier`, `cross`, `star`, `dot`, `scatter_dots`, `grid`, `spiral`, `svg_path`, `stroke_batch`).
```bash
omnic draw (--ops '<json>' | --ops-file <path>) [--width <px>] [--height <px>] [--batch-size <1..10>] [--gap-ms <0..500>] [--dry-run] [--target <dev>] [--timeout <ms>] [--json]
```

### `omnic form`
Sequentially focus, verify, clear/type multiple semantic `(selector, text)` fields in one call with optional submit.
```bash
omnic form --fields '<json>' [--submit] [--submit-selector '<json>'] [--target <dev>] [--json]
```

### `omnic region`
Compute a fast cropped pixel/DOM region hash (or watch until change) without sending full PNGs.
```bash
omnic region --x <px> --y <px> --w <px> --h <px> [--prev-hash <hex>] [--watch] [--timeout-ms <ms>] [--target <dev>] [--json]
```

### `omnic highlight`
Flash a click-through visual target highlight ring on screen (screenshot-excluded on Android overlay; returns `ERR_UNSUPPORTED` on headless Desktop).
```bash
omnic highlight --x <px> --y <px> [--radius <px>] [--duration-ms <ms>] [--color <hex>] [--target <dev>] [--json]
```

### `omnic query`
Instant System 1 local UI query & extractor over compact observe snapshot.
```bash
omnic query <find|exists|count|extract-text|dump-table> [--text <s>] [--content-desc <s>] [--resource-id <s>] [--class-name <s>] [--contains] [--target <dev>] [--json]
```

### `omnic history`
Inspect recent daemon actions or export them as a reusable OmniScript (`.omni`) script.
```bash
omnic history [--limit <n>] [--to-script] [--save-script <name>] [--clear] [--json]
```

### `omnic workflow`
Execute a multi-step sequence in one call (agent-side primary, CLI sequential fallback for older agents), or manage parameterized macros stored in `~/.omnipilot/macros/<name>.json`.
```bash
omnic workflow (--steps-file <path> | --steps '<json>' | --run <name> | --list-macros | --delete-macro <name>) [--save <name>] [--description <text>] [--var <key=value>]... [--stop-on-error | --continue-on-error] [--keep-screen-on-minutes <0..120>] [--no-final-observe] [--speed fast|normal|human] [--action-id <id>] [--target <dev>] [--timeout <ms>] [--json]
```
- Supported step types (max `50` steps): `launch`, `observe`, `tap_selector`, `type_selector`, `tap`, `type`, `key`, `hotkey`, `swipe`, `scroll`, `wait_for`, `wait_ms`, `screenshot`, `open_url`, `clipboard`, `capture_series`, `fill_form`, `select_all_replace`, `type_batch`, `burst_tap`, `scroll_to`, `dismiss_if`, `dismiss_keyboard`, `wait_stable`, `draw`, `region_hash`, `highlight`, `if_visible`, `if_not_visible`, `repeat_until`, `retry`, `assert_text`, `assert_not_text`, `assert_pkg`, `assert_changed`, `back_until_pkg`.
- Text summary output includes failed step details (`type`, error `code`/`message`, candidate count on `ERR_AMBIGUOUS_TARGET`) and formatted `finalObserve` text when present.
- `--save <name>` saves steps without executing; `--var key=value` substitutes `{{key}}` placeholders. Macro names match `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$` (blocks path traversal).

### `omnic wait-for`
Wait until UI state matches without polling screenshots (zero PNG overhead).
```bash
omnic wait-for [--text <str>] [--text-contains <str>] [--text-gone <str>] [--content-desc <str>] [--content-desc-contains <str>] [--content-desc-gone <str>] [--resource-id <str>] [--package <str>] [--class-name <str>] [--timeout-ms <100..300000>] [--interval-ms <60..2000>] [--target <dev>] [--json]
```
- At least one condition is required. Uses event-driven waiting on Android (`uiEventSeq`) and `MutationObserver` on Browser Extension, with polling fallback for Desktop/older agents.

### `omnic action-status`
Query the daemon (and optionally device agent) idempotency cache for an `actionId` after `ERR_TIMEOUT`.
```bash
omnic action-status [--action-id <id> | <id>] [--target <dev>] [--json]
```
- Never blind-retry mutating actions when `status` is `unknown`; call `omnic observe` to verify screen state first.

### `omnic screen-keep-awake`
Control the reversible session keep-awake lease (never modifies system `SCREEN_OFF_TIMEOUT` or bypasses a secure lockscreen).
```bash
omnic screen-keep-awake <on|off|status> [--timeout-min <1..120>] [--target <dev>] [--json]
```
- Android caps individual keep-awake leases at `15` minutes, prefers a 1x1 invisible `TYPE_ACCESSIBILITY_OVERLAY` (`FLAG_KEEP_SCREEN_ON`) with `PARTIAL_WAKE_LOCK` fallback (reporting `mode`: `accessibility_overlay` | `partial_wakelock` | `none`), and releases on pause, disconnect, expiry, or service timeout. Desktop maintains a software lease; Browser reports `supported: false`.

### `omnic screenshot`
Capture a PNG (or scaled JPEG / crop / frame series) screenshot and its paired UI coordinate JSON file.
```bash
omnic screenshot [--out-dir ./screenshots_omniC] [--name <prefix>] [--no-ui] [--method auto|accessibility|projection|desktop|browser] [--max-width <64..4096>] [--quality <1..100>] [--format png|jpeg] [--crop <x,y,w,h>] [--frames <1..12>] [--interval-ms <50..5000>] [--contact-sheet] [--target <dev>] [--timeout <ms>] [--json]
```
- Default behavior (no extra flags) writes `<out-dir>/<name>.png` and `<out-dir>/<name>.json` (default `shot_<UTC_timestamp>`).
- `--max-width`, `--quality`, `--format jpeg`, `--crop`, `--frames`, `--interval-ms`, and `--contact-sheet` optimize bandwidth for visual/canvas/motion loops (`--contact-sheet` stitches frames into a single numbered grid on Android; Desktop returns `frames[]` series).
- `--method`:
  - `auto` (default): Chooses the native capture backend for the target platform.
  - `accessibility`: Android 11+ (`API 30+`) `AccessibilityService.takeScreenshot()`.
  - `projection`: Android `MediaProjection` capture.
  - `browser`: Chromium Extension `captureVisibleTab` (normalized to CSS viewport pixels).
  - `desktop`: Desktop OS native capture.
  - Platform validation: Browser Extension accepts `auto` or `browser` only (rejects `desktop`, `accessibility`, `projection`, and `webview` with `ERR_INVALID_PAYLOAD`); Android accepts `auto`, `accessibility`, or `projection` (rejects `desktop`, `browser`, `webview`); Desktop captures natively (`captureMethod: "desktop"`, rejects `browser`, `webview`).
- JSON stdout keys: `ok`, `screenshot_path`, `ui_json_path`, `element_count`, `screen`, `active_package`, `active_window`, `capture_method`, `bytes` (plus optional `capture_transform`, `contact_sheet`, `frame_paths`, `series_fallback`).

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
omnic tap (--x <0..100000> --y <0..100000> | --text <str> | --content-desc <str> | --resource-id <str> | --class-name <str> | --ref <eN>) [--nth <0..1000>] [--duration <1..60000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
omnic long-press (--x <0..100000> --y <0..100000> | --text <str> | --content-desc <str> | --resource-id <str> | --class-name <str> | --ref <eN>) [--nth <0..1000>] [--duration <1..60000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Default `--duration`: `50` ms (`tap`), `600` ms (`long-press`).
- Pass either `(x, y)` or semantic selector flags (not both). Ambiguous matches return `ERR_AMBIGUOUS_TARGET` with `details.candidates`.

### `omnic click`
```bash
omnic click (--x <0..100000> --y <0..100000> | --text <str> | --content-desc <str> | --resource-id <str> | --class-name <str> | --ref <eN>) [--nth <0..1000>] [--button left|right|middle] [--clicks <1..5>] [--duration <1..60000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Defaults: `--button left`, `--clicks 1`, `--duration 50`. On Android, `right` maps to a `>= 600ms` long-press.

### `omnic move`
```bash
omnic move (--x <int> --y <int> | --waypoints '[[x,y],...]') [--duration <0..60000>] [--curve <-2000..2000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]
```
- Default `--duration`: `250` ms. On Desktop and Browser, moves smoothly along straight/Bezier/Catmull-Rom trajectories; on Android, focuses the Accessibility node at the target coordinates (`ACTION_ACCESSIBILITY_FOCUS`).

### `omnic scroll`
```bash
omnic scroll [--x <int> --y <int>] (--direction up|down|left|right [--amount <1..100>] | --dx <-100..100> --dy <-100..100>) [--duration <0..60000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--target <dev>] [--json]
```
- Defaults: `--amount 3`, `--duration 200` ms.

### `omnic swipe` & `omnic drag`
```bash
omnic swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration <1..60000>] [--hold-start-ms <0..30000>] [--hold-end-ms <0..30000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--curve <-2000..2000>] [--jitter <0..200>] [--target <dev>] [--json]
omnic drag  --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration 300] [--hold-start-ms 150] [--hold-end-ms 100] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--curve <-2000..2000>] [--jitter <0..200>] [--target <dev>] [--json]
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
omnic type --text "<string>" [--into-text <str> | --into-desc <str> | --into-id <str> | --into-class <str> | --into-ref <eN>] [--into-nth <0..1000>] [--clear] [--submit] [--mode auto|paste|step] [--delay-ms <0..2000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--target <dev>] [--json]
```
- Default `--delay-ms`: `35` when `--mode step`, `42` when `--human` (non-`paste`), otherwise `0`.

### `omnic key` & `omnic hotkey`
```bash
omnic key    --key  <KEY|MOD+KEY> [--action press|down|up] [--repeat <1..50>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--target <dev>] [--json]
omnic hotkey --keys <MOD+KEY>     [--action press|down|up] [--repeat <1..50>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--human] [--target <dev>] [--json]
```
- Up to 5 keys per chord. Supported modifiers & aliases: `CTRL`/`LCTRL`/`RCTRL` (`CONTROL`), `ALT`/`LALT`/`RALT` (`OPTION`), `SHIFT`/`LSHIFT`/`RSHIFT`, `META`/`LWIN`/`RWIN` (`WIN`, `SUPER`, `CMD`, `COMMAND`).
- Supported primary keys: `A`..`Z`, `0`..`9`, `F1`..`F24` (`F1`..`F20` on macOS), `NUMPAD_0`..`NUMPAD_9`, `NUMPAD_ADD`/`SUB`/`MUL`/`DIV`/`DECIMAL`/`ENTER`, `HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `POWER_DIALOG`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`, `ENTER` (`RETURN`), `ESCAPE` (`ESC`), `TAB`, `SPACE`, `BACKSPACE`, `DELETE` (`DEL`), `INSERT` (`INS`), `END`, `PAGE_UP` (`PGUP`), `PAGE_DOWN` (`PGDN`), `UP`, `DOWN`, `LEFT`, `RIGHT`, `DPAD_UP`/`DOWN`/`LEFT`/`RIGHT`/`CENTER`, `CAPS_LOCK`, `NUM_LOCK`, `SCROLL_LOCK`, `PRINT_SCREEN` (`PRTSC`/`PRINTSCREEN`), `PAUSE`, `MENU`, `APPS`, punctuation (`MINUS`, `EQUALS`, `PLUS`, `LEFT_BRACKET`, `RIGHT_BRACKET`, `BACKSLASH`, `SEMICOLON`, `APOSTROPHE`, `GRAVE`, `COMMA`, `PERIOD`, `SLASH`), and media keys (`VOLUME_UP`, `VOLUME_DOWN`, `VOLUME_MUTE`, `MEDIA_PLAY_PAUSE`, `MEDIA_NEXT`, `MEDIA_PREV`, `MEDIA_STOP`).

---

## 4. Apps, Windows, Browser, Shell & Files

### `omnic launch`
```bash
omnic launch (--package <pkg> | --component <pkg/activity> | --app <name_or_path>) [--args '["..."]'] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--target <dev>] [--json]
```
- Launches Android app/activity, Desktop executable/app, or focuses/opens matching Browser tab.

### `omnic open-url`
```bash
omnic open-url --url "<https://...>" [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <0..5000>] [--action-id <id>] [--target <dev>] [--json]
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

---

## 5. MCP Stdio Server (`omnipilot-mcp`)

Zero-dependency JSON-RPC 2.0 stdio server reusing the local `omnipilot serve` daemon (protocol `2025-11-25`, compatible with `2025-06-18`, `2025-03-26`, `2024-11-05`).

```bash
omnipilot-mcp [--target <dev>] [--out-dir ./screenshots_omniC] [-v|--version] [-h|--help]
```
- Environment overrides: `OMNIPILOT_HOME`, `OMNIPILOT_TARGET`, `OMNIPILOT_OUT_DIR`.
- Exposes **24** annotated tools: `omni_status`, `omni_devices`, `omni_observe`, `omni_tap`, `omni_click`, `omni_type`, `omni_key`, `omni_scroll`, `omni_swipe`, `omni_launch`, `omni_open_url`, `omni_workflow`, `omni_wait_for`, `omni_screenshot`, `omni_action_status`, `omni_screen_keep_awake`, `omni_clipboard`, `omni_device_info`, `omni_script`, `omni_draw`, `omni_form`, `omni_region`, `omni_highlight`, `omni_query`.
- See [`.agents/skills/omnipilot/references/mcp-playbook.md`](../.agents/skills/omnipilot/references/mcp-playbook.md) for client config JSON and tool schemas.

---

## 6. Benchmark Runner (`cli/scripts/benchmark.mjs`)

Zero-dependency benchmark script measuring cold compact observe, diff observe, full PNG screenshot, scaled JPEG thumbnail screenshot, and keep-awake status latency/bytes against a live target:
```bash
node cli/scripts/benchmark.mjs [--target android] [--json]
```
