# OmniPilot

**Zero-dependency cross-platform remote automation bridge for AI coding agents and developers across Android, Windows, Linux, macOS, and Chromium Browsers.**

Repository: [https://github.com/Codeleafly/OmniPilot](https://github.com/Codeleafly/OmniPilot)

OmniPilot separates **eyes and hands** from agent reasoning across five target platforms (`android`, `windows`, `linux`, `macos`, `browser`):
- **`cli/` (`omnipilot` / `omnic` & `omnipilot-mcp`)**: Pure Node.js ESM CLI with **zero external npm dependencies**, hosting a multi-device RFC 6455 WebSocket server (`serve`), single-use pairing URL generation (`pair`), HMAC-SHA256 challenge-response authentication, local IPC (`~/.omnipilot`), **46** one-shot flag commands over **38** wire `DEVICE_COMMANDS`, flat zero-AST **OmniScript** micro-DSL (**67** instructions), batched **`draw`** engine (**20** geometry primitives), parameterized macros, `cli/scripts/benchmark.mjs`, and a zero-dependency stdio MCP server (`omnipilot-mcp`, **24** annotated tools, protocol `2025-11-25`).
- **`extension/` (OmniPilot Browser Bridge)**: Zero-dependency Chromium **Manifest V3** browser extension (`platform: "browser"`, `v1.0.2`) for Chrome, Edge, Brave, Opera, and Vivaldi with a polished dark/light popup, DOM UI coordinate extraction, HiDPI viewport screenshots, pointer/keyboard dispatch, batched `draw`, `fill_form`, `region_hash`, `highlight`, tab & navigation controls (`windows` and `browser`), opt-in gated page `eval`, and an on-popup kill-switch.
- **`desktop/` (`omnipilot-agent`)**: Zero-dependency Go (`1.24`) companion agent (`v1.0.2`) for **Windows**, **Linux**, and **macOS** sharing a pure-stdlib WebSocket/HMAC/binary core with native screen capture, UI tree inspection, mouse/keyboard/touch automation, batched `draw`, `region_hash`, `fill_form`, WAV audio recording, root-jailed file transfer, window management, native OS approval dialogs, and gated shell execution.
- **`android/` (`dev.omnipilot.app`)**: Kotlin + Jetpack Compose **Material You / Material 3** companion app (`v1.0.2`, `versionCode = 5`) featuring dynamic color, **25** crisp VectorDrawable UI icons, live telemetry & permission progress, collapsible security settings, polished Android 13+ Restricted Settings sheet, and **Native Android OS Automation** (`AccessibilityService` UI coordinates, multi-touch gestures, batched `draw`, `highlight`, `region_hash`, `fill_form`, Android 11+ screenshots; optional `OmniPilotImeService` `InputMethodService`; `MediaProjection` + `AudioPlaybackCapture`; flavor-isolated storage).
- **`.agents/skills/omnipilot/` (`agentskills.io` Agent Skill)**: Portable, Markdown-only skill package ([`SKILL.md`](.agents/skills/omnipilot/SKILL.md) + `references/`) teaching Antigravity, Claude Code, OpenAI Codex CLI, and Gemini CLI how to run OmniPilot's observe-first MCP/CLI loop, **OmniScript & batched Draw recipes**, Android Native & IME control, and error recovery safely.

---

## Documentation Index

- **[Getting Started](docs/GETTING_STARTED.md)** — Install CLI, start `omnic serve`, pair Android/Desktop/Browser, install the Agent Skill, and configure VPS `wss://` TLS proxies.
- **[AI Agent Guide](docs/AI_AGENT_GUIDE.md)** — End-to-end guide for Antigravity, Claude Code, OpenAI Codex CLI, Gemini CLI, and MCP clients (`omnipilot-mcp` **24** tools, `SKILL.md` installation, OmniScript, observe-first loop, parameterized macros, CAPTCHA checkpoints).
- **[CLI Reference](docs/CLI_REFERENCE.md)** — Complete command-by-command and flag-by-flag reference across all **46** CLI commands, **38** wire methods, **67** OmniScript instructions, **20** draw primitives, and **24** MCP tools.
- **[Android Guide](docs/ANDROID_GUIDE.md)** — Material You UI redesign (**25** VectorDrawables), Native Android OS automation (`AccessibilityService`, `OmniPilotImeService`, `MediaProjection`, `KeepAwakeManager`), Permission Matrix, Android 13+ Restricted Settings, `versionCode 5`, and `github` vs `play` flavors.
- **[Desktop & Browser Guide](docs/DESKTOP_AND_BROWSER_GUIDE.md)** — Windows, Linux (X11/Wayland), and macOS agent flags, hotkeys & OS prerequisites, plus Chromium MV3 Extension setup (dark/light popup), HiDPI normalization, `observe`/`wait_for`/`draw`/`region_hash`/`fill_form`, and boundaries.
- **[Troubleshooting & Security](docs/TROUBLESHOOTING_AND_SECURITY.md)** — Security architecture, all **17** `ERR_*` codes with fixes, and FAQ.
- **[Agent Skill (`SKILL.md`)](.agents/skills/omnipilot/SKILL.md)** — Standard `agentskills.io` skill for AI coding agents ([MCP Playbook](.agents/skills/omnipilot/references/mcp-playbook.md), [OmniScript & Draw](.agents/skills/omnipilot/references/omniscript-and-draw.md), [Mobile Control](.agents/skills/omnipilot/references/mobile-control.md), [CLI Playbook](.agents/skills/omnipilot/references/cli-playbook.md), [Error Recovery](.agents/skills/omnipilot/references/error-recovery.md)).
- **[Architecture Blueprint (`PLAN.md`)](PLAN.md)** — Protocol framing, wire schemas, repository layout, and subsystem design.

---

## Architecture

```text
AI Agent / Terminal ──(CLI flags + --target)──► omnic (IPC client)
                                                     │
                                              Unix domain socket
                                             (~/.omnipilot/ipc.sock)
                                                     │
   ┌─────────────────────────────────────────────────▼───────────────────────────────────────────────────────┐
   │    omnic serve (Multi-Device RFC 6455 WS Server + HMAC Auth + Router, up to 32 connected targets)       │
   └──────┬─────────────────────────────┬─────────────────────────────┬────────────────────────────┬─────────┘
          │ (ws:// or wss://)           │ (ws:// or wss://)           │ (ws:// or wss://)          │ (ws:// or wss://)
          ▼                             ▼                             ▼                            ▼
 Android App (APK/AAB)       Windows / Linux Agent (Go)     macOS Agent (Go + CGo)      Browser Extension (MV3)
 - Accessibility + IME       - Win32 SendInput/UIA/WASAPI   - CGEvent / AXUIElement     - DOM UI Tree + Shadow DOM
 - MediaProjection + Audio   - X11/Wayland/AT-SPI2          - screencapture / AudioQueue- HiDPI Screenshot + Tabs
 - github (All) / play (SAF) - Jailed files + gated shell   - Jailed files + gated shell- Gated eval + Pause popup
```

---

## Quickstart

### 1. Install the CLI Globally (Node.js >= 20)

Works natively on Termux, Linux, macOS, Windows, and VPS hosts with zero external npm dependencies.

**From a cloned repository:**

```bash
git clone https://github.com/Codeleafly/OmniPilot.git
cd OmniPilot
npm install -g ./cli
```

**Or directly from a GitHub Release CLI archive** (`omnipilot-cli-v*.tar.gz`):

```bash
npm install -g ./omnipilot-cli-v1.0.2.tar.gz
```

*(Note: `npm link` inside `cli/` also works for local development. On Termux, `#!/usr/bin/env node` works out of the box via `termux-exec`; if running an older Termux environment without `termux-exec` after a tarball install, run `termux-fix-shebang "$(command -v omnipilot)"`.)*

Verify `omnipilot` and `omnic` work globally from any directory (e.g., `$HOME`):

```bash
cd ~
command -v omnipilot omnic
omnipilot --version
omnic --help
```

### 2. Start the Multi-Device Daemon (`serve`)

Local testing on the same host (or Termux + Android / Desktop / Browser):

```bash
omnic serve
```

Example output:

```text
OmniPilot WebSocket server listening on 127.0.0.1:8765
Connect URL (paste into OmniPilot Android/Desktop/Browser agent):
  ws://127.0.0.1:8765/?code=K9M4-P2X7
Run "omnipilot pair" to issue additional single-use device pairing URLs.
Press Ctrl+C or run "omnipilot stop" to shut down.
```

Background daemon mode:

```bash
omnic serve --daemon --idle-timeout 3600
```

To pair additional devices while `serve` is running:

```bash
omnic pair
omnic devices
```

When more than one target is connected, direct commands with `--target <deviceId|platform|name>` (e.g., `--target android`, `--target windows`, `--target linux`, `--target macos`, `--target browser`, or a device ID / name substring).

### 3. Connect Companion Targets

#### Android (`dev.omnipilot.app`)
Install `app-github-release.apk` (or debug build) from [Releases](https://github.com/Codeleafly/OmniPilot/releases), open **OmniPilot**, paste the smart URL, and tap **Connect**.

**Native OS Permissions:**
- **Accessibility Service** (*OmniPilot Automation Bridge*, needed for UI trees, tapping, swiping, multi-touch pinch, `launch`, and Android 11+ screenshots)
- **Screen & Internal Audio** (`MediaProjection`, optional on Android 11+ unless using `--method projection` or recording internal playback audio)
- **File Access** (optional unless using `files` subcommands; All Files in `github` flavor or SAF folder picker in `play` flavor)
- **Persistent Notification** (on-device Pause/Resume & Disconnect kill-switch)
- **OmniPilot Keyboard (Optional IME)** — enable & select *OmniPilot Keyboard* for full modifier combos (`CTRL+W`, `CTRL+SHIFT+T`, `ALT+TAB`, `F1..F24`, `down`/`up` key holds) and direct `InputConnection` typing across WhatsApp, Chrome, Compose fields, and games. Without the IME selected, `key` falls back to Accessibility global actions, media keys, `ENTER`/`ESCAPE`/`TAB`/`DPAD_*`/arrows, and `CTRL+A`/`CTRL+C`/`CTRL+V`/`CTRL+X` (press only).

#### Browser Extension (`extension/` — OmniPilot Browser Bridge)
Compatible with **Chrome, Edge, Brave, Opera, and Vivaldi** (Manifest V3).

**Install unpacked:**
1. Clone the repo (`extension/`) or download & unzip `omnipilot-browser-extension-v1.0.2.zip` from GitHub Releases.
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `extension/` folder.

**Connect & configure:**
1. Click the **OmniPilot Browser Bridge** toolbar icon.
2. Paste the smart URL from `omnic serve` or `omnic pair` (or click **Paste**).
3. For local or direct IP `ws://` URLs, check **Allow insecure ws:// (local / VPS testing)** (`allowInsecureWs`, off by default).
4. Click **Connect**. The extension strips `?code=`, authenticates via WebCrypto `HMAC-SHA256`, stores a rotated `sessionToken` per endpoint in `chrome.storage.local`, maintains MV3 keepalive alarms while active, and shows its toolbar badge (`OFF`, `...`, `ON`, `PAUSED`).

**Extension Safety Toggles & Controls:**
- **Pause Control / Resume Control & Disconnect**: Instant on-popup kill-switch canceling active remote access (`ERR_PAUSED_BY_USER`).
- **Confirm sensitive actions** (default **ON**): Opens an Allow/Deny approval card in the popup (25s timeout) before `browser eval` executes.
- **Allow remote page JS (eval)** (default **OFF**): Required opt-in toggle to permit `omnic browser eval --script`.
- **Include non-interactive DOM nodes** (default **OFF**): Includes text and layout nodes in `ui-tree` output.

#### Desktop (`omnipilot-agent` on Windows, Linux, and macOS)
Download a prebuilt binary from [GitHub Releases](https://github.com/Codeleafly/OmniPilot/releases) (`omnipilot-agent-<os>-<arch>`) or build from `desktop/`:

```bash
# Windows / Linux (pure Go, CGO_ENABLED=0)
cd desktop && go build -o omnipilot-agent ./cmd/omnipilot-agent

# macOS (requires CGo + Apple ApplicationServices/CoreGraphics/CoreFoundation/AudioToolbox)
cd desktop && CGO_ENABLED=1 go build -o omnipilot-agent ./cmd/omnipilot-agent
```

*(Note: Compiling `desktop/` on Darwin with `CGO_ENABLED=0` uses a build stub `driver_darwin_nocgo.go` for portability checks only; runtime native macOS automation requires a `CGO_ENABLED=1` build, as published on GitHub Releases.)*

Connect to the daemon:

```bash
# Over TLS wss:// (recommended)
omnipilot-agent --url "wss://pilot.yourdomain.com/?code=K9M4-P2X7"

# Local or direct ws:// testing (requires explicit --allow-insecure-ws)
omnipilot-agent --url "ws://127.0.0.1:8765/?code=K9M4-P2X7" --allow-insecure-ws

# Opt-in to remote shell execution (protected by native OS approval prompt unless --confirm-sensitive=false)
omnipilot-agent --url "wss://pilot.yourdomain.com/?code=K9M4-P2X7" --allow-shell
```

**Desktop Agent Flags:**
- `--url <url>` (or positional first argument): Smart connect URL from `omnipilot serve` or `omnipilot pair`
- `--allow-insecure-ws`: Allow cleartext `ws://` connections (default `false`)
- `--allow-shell`: Enable remote `shell` command execution (default `false`)
- `--confirm-sensitive`: Require native OS approval dialog (`MessageBoxW` on Windows, `zenity`/`kdialog`/`yad` on Linux, `osascript` on macOS) before `files.write` and `shell` (default `true`)
- `--include-all`: Include non-interactive container nodes in UI tree dumps (default `false`)
- `--root-dir <path>`: Root directory accessible to `files` commands (default: user home directory)
- `--name <name>`: Custom device display name (default: system hostname)
- `--state-dir <path>`: Directory to persist `agent_device_id` (default: `~/.omnipilot`)
- `--version`: Print agent version (`omnipilot-agent v1.0.2 (<platform>)`) and exit

**Desktop Safety Controls:**
- Interactive terminal kill-switch (all desktop platforms): type `p` + Enter to Pause/Resume, `q` + Enter (or `Ctrl+C` / `SIGTERM`) to Disconnect.
- Global OS hotkeys (Windows `RegisterHotKey` and macOS `CGEventTap`): `Ctrl+Alt+P` to Pause/Resume, `Ctrl+Alt+Q` to Disconnect (`Ctrl+Option+P` / `Ctrl+Option+Q` on macOS). Linux uses terminal + `SIGINT`/`SIGTERM`.

**Desktop OS Prerequisites & Permissions:**
- **Windows**: Works out of the box via built-in Win32/COM DLLs (Per-Monitor DPI v2 aware, GDI PNG capture, UI Automation + `EnumChildWindows` fallback, `SendInput`, `InjectTouchInput` with `Ctrl+Wheel` pinch fallback, WASAPI loopback & `waveIn` mic audio).
- **Linux (X11 & Wayland)**: Pure Go (`CGO_ENABLED=0`) shelling out to standard desktop utilities when installed — X11 input/windows/clipboard (`xdotool`, `wmctrl`, `xwininfo`, `xprop`, `xclip`/`xsel`), Wayland input/compositors (`ydotool`/`wtype`, `swaymsg`/`hyprctl`, `wl-copy`/`wl-paste`), screenshots (`grim`, `scrot`, `import`, `maim`, `gnome-screenshot`, `spectacle`), AT-SPI2 UI tree via `gdbus`, audio (`parec`+`pactl`, `pw-record`, `arecord`, `ffmpeg`), and dialogs (`zenity`, `kdialog`, `yad`).
- **macOS**: Grant **Accessibility** (for `CGEvent` input, `AXUIElement` UI trees/window focus, and `CGEventTap` hotkeys), **Screen Recording** (for `/usr/sbin/screencapture`), and **Microphone** (for CoreAudio `AudioQueue` mic capture). Internal playback audio (`--source internal`) on macOS requires a virtual loopback audio device (such as BlackHole, Soundflower, or Loopback) alongside `ffmpeg`.

---

## VPS & Reverse Proxy Setup (`wss://`)

For remote control across networks, run `omnic serve` bound to localhost behind a TLS reverse proxy and pass `--public-url`:

```bash
omnic serve --host 127.0.0.1 --port 8765 --public-url wss://pilot.yourdomain.com
```

### Caddy Example (`Caddyfile`)

```caddyfile
pilot.yourdomain.com {
    reverse_proxy 127.0.0.1:8765
}
```

### Nginx Example

```nginx
server {
    listen 443 ssl http2;
    server_name pilot.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/live/pilot.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/pilot.yourdomain.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
```

> **Direct IP `ws://` testing:** If testing over plain `ws://<VPS_IP>:8765`, run `omnic serve --host 0.0.0.0 --port 8765 --public-url ws://<VPS_IP>:8765` and explicitly enable **"Allow insecure ws://"** in the Android app / Browser Extension or pass `--allow-insecure-ws` to `omnipilot-agent`. Always prefer `wss://` in production.

---

## CLI Command Reference

All action commands accept `--target <id|platform|name>` (for multi-device routing), `--json` for structured machine output, and `--timeout <ms>` (default `15000`; `30000` for `files read`, `files write`, and `shell`; `audio`, `screenshot --frames`, `workflow`, and long gestures auto-scale above `15000`). OmniPilot exposes **46 CLI commands** (5 daemon/IPC commands + 41 device/automation commands & shorthands over **38** wire `DEVICE_COMMANDS`), **67** OmniScript DSL instructions, **20** batched `draw` primitives, plus the zero-dependency **`omnipilot-mcp`** stdio MCP server (**24** annotated tools).

### Daemon & Multi-Device
- `omnic serve [--host 127.0.0.1] [--port 8765] [--public-url <url>] [--out-dir ./screenshots_omniC] [--daemon] [--idle-timeout <sec>] [--json]`
- `omnic pair [--timeout <ms>] [--json]`
- `omnic devices [--timeout <ms>] [--json]`
- `omnic status [--timeout <ms>] [--json]`
- `omnic stop [--timeout <ms>] [--json]`

### Capture, Fast Perception & Automation Control
- `omnic observe [--compact | --full-tree] [--diff] [--interactive-only] [--screenshot none|thumb|full] [--max-elements <1..500>] [--format json|text|dense] [--watch] [--interval-ms <100..5000>] [--max-events <1..1000>] [--out-dir ./screenshots_omniC] [--target <dev>] [--json]`
- `omnic script (--file <path> | --code <text> | --run <name> | --save <name> | --list | --show <name> | --delete <name> | --export <name> --out <file> | --import <name> --in <file>) [--var <key=value>]... [--dry-run | --lint] [--profile] [--target <dev>] [--json]` *(flat zero-AST OmniScript `.omni` DSL with **67** instructions)*
- `omnic draw (--ops '<json>' | --ops-file <path>) [--width <px>] [--height <px>] [--batch-size <1..10>] [--gap-ms <0..500>] [--dry-run] [--target <dev>] [--json]` *(batched native drawing engine with **20** geometry primitives)*
- `omnic form --fields '<json>' [--submit] [--submit-selector '<json>'] [--target <dev>] [--json]` *(multi-field focus-verified form fill)*
- `omnic region --x <px> --y <px> --w <px> --h <px> [--prev-hash <hex>] [--watch] [--timeout-ms <ms>] [--target <dev>] [--json]` *(fast cropped region hash / change watch)*
- `omnic highlight --x <px> --y <px> [--radius <px>] [--duration-ms <ms>] [--color <hex>] [--target <dev>] [--json]` *(click-through target highlight ring; `ERR_UNSUPPORTED` on headless desktop)*
- `omnic query <find|exists|count|extract-text|dump-table> [--text <s>] [--content-desc <s>] [--resource-id <s>] [--class-name <s>] [--contains] [--target <dev>] [--json]` *(System 1 local UI query & extractor)*
- `omnic history [--limit <n>] [--to-script] [--save-script <name>] [--clear] [--json]` *(inspect recent daemon actions or export as reusable `.omni` script)*
- `omnic workflow (--steps-file <path> | --steps '<json>' | --run <name> | --list-macros | --delete-macro <name>) [--save <name>] [--description <text>] [--var <key=value>]... [--stop-on-error | --continue-on-error] [--keep-screen-on-minutes <0..120>] [--no-final-observe] [--speed fast|normal|human] [--action-id <id>] [--target <dev>] [--json]`
- `omnic wait-for [--text <str>] [--text-contains <str>] [--text-gone <str>] [--content-desc <str>] [--content-desc-contains <str>] [--content-desc-gone <str>] [--resource-id <str>] [--package <str>] [--class-name <str>] [--timeout-ms <100..300000>] [--interval-ms <60..2000>] [--target <dev>] [--json]`
- `omnic action-status [--action-id <id> | <id>] [--target <dev>] [--json]`
- `omnic screen-keep-awake <on|off|status> [--timeout-min <1..120>] [--target <dev>] [--json]`
- `omnic screenshot [--target <dev>] [--out-dir ./screenshots_omniC] [--name <prefix>] [--no-ui] [--method auto|accessibility|projection|desktop|browser] [--max-width <64..4096>] [--quality <1..100>] [--format png|jpeg] [--crop <x,y,w,h>] [--frames <1..12>] [--interval-ms <50..5000>] [--contact-sheet] [--json]`
- `omnic ui-tree [--target <dev>] [--out-dir ./screenshots_omniC] [--name <prefix>] [--stdout] [--include-all] [--json]`
- `omnic audio [--target <dev>] [--duration <1..60>] [--source internal|mic] [--out-dir ./audio_omniC] [--name <prefix>] [--json]` *(Android & Desktop; returns `ERR_UNSUPPORTED` on Browser)*

### Pointer, Touch, Mouse & Gaming Input
- `omnic tap (--x <int> --y <int> | --text <str> | --content-desc <str> | --resource-id <str> | --class-name <str> | --ref <eN>) [--nth <n>] [--duration 50] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic click (--x <int> --y <int> | --text <str> | --content-desc <str> | --resource-id <str> | --class-name <str> | --ref <eN>) [--nth <n>] [--button left|right|middle] [--clicks <1..5>] [--duration 50] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic move (--x <int> --y <int> | --waypoints '[[x,y],...]') [--duration 250] [--curve <-2000..2000>] [--human] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic scroll [--x <int> --y <int>] (--direction up|down|left|right [--amount <1..100>] | --dx <-100..100> --dy <-100..100>) [--duration 200] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--target <dev>] [--json]`
- `omnic long-press (--x <int> --y <int> | --text <str> | --content-desc <str> | --resource-id <str> | --class-name <str> | --ref <eN>) [--nth <n>] [--duration 600] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration 300] [--hold-start-ms 0] [--hold-end-ms 0] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--curve <-2000..2000>] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic drag --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration 300] [--hold-start-ms 150] [--hold-end-ms 100] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--curve <-2000..2000>] [--jitter <0..200>] [--target <dev>] [--json]` *(drag & drop alias for `swipe` with precision start/end holds)*
- `omnic pinch --x <int> --y <int> --scale <0.05..20> [--spread 250] [--duration 350] [--human] [--target <dev>] [--json]`
- `omnic gesture (--strokes '<json>' | --segments '<json>') [--smooth] [--target <dev>] [--json]` *(Android supports up to 10 concurrent strokes, 20 chained segments with `willContinue`/`continuesFrom` on API 26+, and `--smooth`; Desktop & Browser execute stroke/segment sequences via mouse/DOM pointer emulation)*
- `omnic multi-tap (--points '[[x1,y1],[x2,y2],...]' | --point x,y --point x,y ...) [--duration 50] [--stagger-ms 0] [--human] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic joystick --x <int> --y <int> (--angle <deg> --distance <px> | --dx <int> --dy <int> | --waypoints '[[x,y],...]') [--move-ms 120] [--hold-ms 500] [--buttons '[{"x":900,"y":1800,"atMs":150,"durationMs":60}]'] [--human] [--jitter <0..200>] [--target <dev>] [--json]` *(`--angle`: `0`=right, `90`=up, `180`=left, `270`=down)*
- `omnic two-finger-swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--spacing 140] [--duration 350] [--human] [--jitter <0..200>] [--target <dev>] [--json]`
- `omnic rotate --x <int> --y <int> --angle <-720..720> [--radius 200] [--start-angle 0] [--duration 400] [--human] [--target <dev>] [--json]`
- `omnic combo (--steps '<json>' | --x <int> --y <int> --count <1..50> [--interval-ms 40] [--duration-ms 30] [--jitter <0..200>] [--human]) [--repeat <1..20>] [--target <dev>] [--json]` *(sequence of `tap`, `click`, `move`, `scroll`, `swipe`, `multi_tap`, `wait`, `key`, `type`, `joystick`; max 50 steps, `--repeat 1..20`, 60s total duration cap, instant pause/disconnect abort)*
- `omnic rapid-tap --x <int> --y <int> [--count 5] [--interval-ms 40] [--duration-ms 30] [--jitter <0..200>] [--human] [--target <dev>] [--json]`
- `omnic type --text "<string>" [--into-text <str> | --into-desc <str> | --into-id <str> | --into-class <str> | --into-ref <eN>] [--into-nth <n>] [--clear] [--submit] [--mode auto|paste|step] [--delay-ms <0..2000>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--target <dev>] [--json]`
- `omnic key --key <KEY|MOD+KEY> [--action press|down|up] [--repeat <1..50>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--target <dev>] [--json]`
- `omnic hotkey --keys <MOD+KEY> [--action press|down|up] [--repeat <1..50>] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--target <dev>] [--json]`

Supported `key` / `hotkey` tokens (up to 5 keys, modifiers `CTRL`/`LCTRL`/`RCTRL`, `ALT`/`LALT`/`RALT`, `SHIFT`/`LSHIFT`/`RSHIFT`, `META`/`LWIN`/`RWIN` plus aliases `CONTROL`, `OPTION`, `WIN`, `SUPER`, `CMD`, `COMMAND`, `ESC`, `RETURN`, `DEL`, `INS`, `PGUP`, `PGDN`, `PRTSC`):
- **Navigation & System**: `HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `POWER_DIALOG`, `ENTER`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`, `DPAD_UP`, `DPAD_DOWN`, `DPAD_LEFT`, `DPAD_RIGHT`, `DPAD_CENTER`, `TAB`, `ESCAPE`, `UP`, `DOWN`, `LEFT`, `RIGHT`, `SPACE`, `BACKSPACE`, `DELETE`, `INSERT`, `END`, `PAGE_UP`, `PAGE_DOWN`, `CAPS_LOCK`, `NUM_LOCK`, `SCROLL_LOCK`, `PRINT_SCREEN`, `PAUSE`, `MENU`, `APPS`
- **Alphanumeric, Numpad & Function Keys**: `A`..`Z`, `0`..`9`, `F1`..`F24` (`F1`..`F20` mapped on macOS), `NUMPAD_0`..`NUMPAD_9`, `NUMPAD_ADD`, `NUMPAD_SUB`, `NUMPAD_MUL`, `NUMPAD_DIV`, `NUMPAD_DECIMAL`, `NUMPAD_ENTER`
- **Punctuation & Media**: `MINUS` (`-`), `EQUALS` (`=`), `PLUS`, `LEFT_BRACKET` (`[`), `RIGHT_BRACKET` (`]`), `BACKSLASH` (`\`), `SEMICOLON` (`;`), `APOSTROPHE` (`'`), `GRAVE` (`` ` ``), `COMMA` (`,`), `PERIOD` (`.`), `SLASH` (`/`), `VOLUME_UP`, `VOLUME_DOWN`, `VOLUME_MUTE`, `MEDIA_PLAY_PAUSE`, `MEDIA_NEXT`, `MEDIA_PREV`, `MEDIA_STOP`

### Apps, Windows, Browser, Shell & Files
- `omnic launch (--package <pkg> | --component <pkg/activity> | --app <name_or_path>) [--args '["..."]'] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--target <dev>] [--json]` *(launches Android app/activity, Desktop executable/app, or focuses/opens matching Browser tab)*
- `omnic open-url --url "<https://...>" [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--target <dev>] [--json]` *(enforces `http://`/`https://` on Android & rejects `javascript:`, `vbscript:`, `data:` on Browser with `ERR_USER_DENIED`)*
- `omnic windows list [--target <dev>] [--json]` *(Desktop windows or Browser tabs; returns `ERR_UNSUPPORTED` on Android)*
- `omnic windows focus (--id <id> | --title "<substr>" | --pid <int>) [--target <dev>] [--json]` *(Desktop window or Browser tab focus; returns `ERR_UNSUPPORTED` on Android)*
- `omnic browser tabs [--target <dev>] [--json]` *(Browser Extension only; returns `ERR_UNSUPPORTED` on Android)*
- `omnic browser new-tab [--url "<url>"] [--target <dev>] [--json]` *(Browser Extension only)*
- `omnic browser close-tab [--tab-id <int>] [--target <dev>] [--json]` *(Browser Extension only)*
- `omnic browser back [--tab-id <int>] [--target <dev>] [--json]` *(Browser Extension only)*
- `omnic browser forward [--tab-id <int>] [--target <dev>] [--json]` *(Browser Extension only)*
- `omnic browser reload [--tab-id <int>] [--target <dev>] [--json]` *(Browser Extension only)*
- `omnic browser eval --script "<js>" [--tab-id <int>] [--target <dev>] [--json]` *(Browser Extension only; requires **Allow remote page JS (eval)** in Extension popup plus user confirmation when **Confirm sensitive actions** is ON; blocked on CSP-restricted pages with `ERR_UNSUPPORTED`)*
- `omnic shell --cmd "<command>" [--cwd "<dir>"] [--shell <name>] [--target <dev>] [--timeout 30000] [--json]` *(Desktop only and requires `--allow-shell` on `omnipilot-agent`; returns `ERR_UNSUPPORTED` on Android and Browser, and `ERR_USER_DENIED` if `--allow-shell` is off or denied)*
- `omnic clipboard <get|set> [--text "<string>"] [--target <dev>] [--json]`
- `omnic device-info [--target <dev>] [--json]`
- `omnic files ls [--path "<dir>"] [--target <dev>] [--json]` *(Android & Desktop; returns `ERR_UNSUPPORTED` on Browser)*
- `omnic files read --path "<remote_file>" [--out <local_path>] [--out-dir ./files_omniC] [--target <dev>] [--json]` *(Android & Desktop; returns `ERR_UNSUPPORTED` on Browser)*
- `omnic files write --in <local_file> --path "<remote_file>" [--target <dev>] [--json]` *(Android & Desktop; returns `ERR_UNSUPPORTED` on Browser)*
- `omnic files mkdir --path "<dir>" [--target <dev>] [--json]` *(Android & Desktop; returns `ERR_UNSUPPORTED` on Browser)*

### Platform Behavior & Boundaries
- **`move`, `swipe` & `drag`**: On Windows/Linux/macOS, moves or drags the OS cursor along a straight, quadratic Bezier (`--curve`), or Catmull-Rom (`--waypoints`) path (`--human` adds `EaseInOutCubic` pacing, bell-shaped non-uniform step timing, tapered micro-tremor, gentle curved bow, and subtle overshoot+settle on `>= 180px` moves). `swipe --hold-start-ms` / `--hold-end-ms` (`0..30000`ms, defaulted to `150`/`100`ms by `drag`) hold the press before/after dragging (native button down/up on Desktop, chained `drag_start`/`drag_move` Accessibility segments on Android, synthetic pointer holds on Browser). On Android (no OS-wide cursor), `move` focuses the deepest visible UI node at `(x, y)` via `ACTION_ACCESSIBILITY_FOCUS`.
- **`scroll`**: On Desktop, moves the cursor to `(x, y)` and emits wheel events (`--human` wheel-inertia deceleration). On Browser, scrolls the target scrollable element or `window`. On Android, dispatches a touchscreen swipe around `(x, y)` (or screen center).
- **`click`**: On Desktop and Browser, dispatches `left`/`right`/`middle` clicks (`1..5`). On Android, dispatches Accessibility taps (`button=right` maps to a `>= 600ms` long-press).
- **`pinch`**: On Android, executes a true 2-finger gesture. On Windows, uses `InjectTouchInput` when touch injection is active and falls back to `Ctrl+MouseWheel`. On Linux/macOS, sends `Ctrl+ScrollWheel`. On Browser, dispatches synthetic in-page `TouchEvent`s + `Ctrl+WheelEvent` (does not zoom browser UI chrome).
- **`type` & `key` / `hotkey`**: Android IME/Accessibility fallback, Desktop native input, and Browser `type` support `--human` step cadence (auto-defaulting base delay to `42ms` unless `--mode paste` is set). Note that Browser content-script input events are synthetic (`isTrusted: false`), whereas browser-level tab shortcuts (`CTRL/META+W/T/R`, `CTRL/META+SHIFT+R`, `F5`, `ALT+LEFT/RIGHT`, `BACK`, `CTRL+TAB`, `CTRL+SHIFT+TAB`, `CTRL/META+1..9`) execute natively via `chrome.tabs`/`chrome.windows`.
- **Multi-touch gaming inputs (`multi-tap`, `two-finger-swipe`, `rotate`, `gesture`, `joystick`)**: On Android, all execute as native multi-stroke / chained Accessibility gestures (with up to 9 concurrent buttons on `joystick`). On Desktop, Windows uses `InjectTouchInput` for `multi-tap` and `joystick` when touch injection is available, while Linux/macOS/non-touch Windows emulate via cursor clicks/drags (`joystick` temporarily clicks action buttons while re-holding stick on fallback desktops). On Browser, the DOM bridge (`content.js`) dispatches multi-touch synthetic `TouchEvent` / `PointerEvent` sequences inside web pages.
- **Browser Restricted Pages & Unsupported Wire Methods**: Privileged extension browser URLs (`chrome://`, `chrome-extension://`, `edge://`, `brave://`, `opera://`, `vivaldi://`, `about:`, `devtools://`, `view-source:`, Chrome Web Store, Edge Add-ons) reject page inspection/input with `ERR_UNSUPPORTED`. Cross-origin iframes are not traversed (`all_frames: false`), though open Shadow DOM roots inside top-level pages are inspected.
- **`screenshot --method`**: Android uses `auto` (Accessibility on API 30+ or `MediaProjection`), `accessibility`, or `projection` (rejects `desktop`, `browser`, and `webview` with `ERR_INVALID_PAYLOAD`). Desktop captures natively (`captureMethod: "desktop"`, rejects `browser`/`webview` with `ERR_INVALID_PAYLOAD`). Browser Extension accepts `auto` or `browser` only (`captureVisibleTab` normalized to CSS viewport pixels via `OffscreenCanvas`, `captureMethod: "browser"`; rejects `desktop`, `accessibility`, `projection`, and `webview` with `ERR_INVALID_PAYLOAD`).

---

## Paired Screenshot Output Format (`./screenshots_omniC/`)

Running `omnic screenshot --json` writes two paired files in `./screenshots_omniC/` (relative to the caller's current working directory):

1. `shot_<timestamp>.png` — Screenshot (`viewport CSS pixels` on Browser; physical/display pixels on Android & Desktop)
2. `shot_<timestamp>.json` — Paired UI coordinate map:

```json
{
  "timestamp": "2026-11-28T18:05:01.420Z",
  "screen": { "width": 1080, "height": 2400, "densityDpi": 420, "rotation": 0 },
  "activePackage": "com.android.settings",
  "activeWindow": null,
  "screenshotFile": "shot_20261128_180501_001.png",
  "captureMethod": "accessibility",
  "elementCount": 1,
  "elements": [
    {
      "index": 0,
      "text": "Network & internet",
      "contentDesc": "",
      "resourceId": "android:id/title",
      "className": "android.widget.TextView",
      "bounds": { "left": 180, "top": 420, "right": 920, "bottom": 510 },
      "center": { "x": 550, "y": 465 },
      "clickable": true,
      "longClickable": false,
      "editable": false,
      "scrollable": false,
      "checkable": false,
      "checked": false,
      "focused": false,
      "enabled": true
    }
  ]
}
```

---

## Android 13+ "Allow Restricted Settings" Guide

When sideloading the APK on Android 13 or newer, the OS disables Accessibility switches for sideloaded apps by default. OmniPilot includes an inline helper sheet, or follow these three steps:

1. Open Android **Settings -> Apps -> OmniPilot** (or tap **Open App Info** inside OmniPilot's Accessibility sheet).
2. Tap the **3-dot menu (`⋮`)** in the top-right corner -> **"Allow restricted settings"**.
3. Return to OmniPilot -> tap **Accessibility** -> enable **OmniPilot Automation Bridge**.

---

## Build Flavors (`github` vs `play`) & Release Artifacts

| Flavor | Artifact | File Access Permission | Implementation |
| :--- | :--- | :--- | :--- |
| **`github`** | `.apk` | `MANAGE_EXTERNAL_STORAGE` (All Files `/sdcard/`) | `android/app/src/github/` |
| **`play`** | `.aab` | **None** — Scoped Storage / SAF (`ACTION_OPEN_DOCUMENT_TREE`) | `android/app/src/play/` |

Android builds default to `versionCode = 5` (overridable via `ANDROID_VERSION_CODE`) and `versionName = "1.0.2"`. Release builds in `.github/workflows/release.yml` require persistent signing secrets (`ANDROID_KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`), and CI debug builds in `.github/workflows/ci.yml` optionally apply `ANDROID_DEBUG_KEYSTORE_BASE64` (`DEBUG_KEYSTORE_PASSWORD`, `DEBUG_KEY_ALIAS`, `DEBUG_KEY_PASSWORD`) so debug APKs preserve a stable signing certificate across runs.

GitHub Releases (`v*` tags via `.github/workflows/release.yml`) publish **10 artifacts**:
- `app-github-release.apk` and `app-play-release.aab`
- `omnipilot-cli-v*.tar.gz`
- `omnipilot-browser-extension-v*.zip`
- `omnipilot-agent-windows-amd64.exe`
- `omnipilot-agent-linux-amd64` and `omnipilot-agent-linux-arm64`
- `omnipilot-agent-darwin-arm64` and `omnipilot-agent-darwin-amd64`
- `SHA256SUMS.txt`

---

## Security Model

- **Default Localhost Bind:** `omnic serve` binds to `127.0.0.1` by default. Plaintext `ws://` requires explicit opt-in on Desktop (`--allow-insecure-ws`), Android (**Allow insecure ws://**), and Browser Extension (**Allow insecure ws://**).
- **Zero-Plaintext-Reuse Auth:** All companion clients (Android, Desktop Go, Browser Extension) strip `?code=` from the HTTP upgrade URL before connecting, normalize `/` to `/ws`, sign an ephemeral server nonce (`nonce:deviceId:serverTs`) with HMAC-SHA256, and rotate to a per-device 256-bit `sessionToken` (`SHA256(sessionToken)` used on reconnects). Each pairing code is invalidated immediately after first use; `omnic pair` mints additional single-use codes on demand (up to 32 active connections).
- **Local IPC Token:** One-shot CLI commands authenticate to the local daemon via a per-run random token over a `0600` Unix domain socket (with `127.0.0.1` TCP fallback).
- **Gated Desktop Shell, Gated Browser Eval, Android URL Checks & Root-Jailed Storage:** `omnipilot-agent` disables `shell` by default (`--allow-shell` required), jails all `files` access inside `--root-dir` (blocking `..` traversal and escaping/dangling symlinks), and prompts for native OS approval before `files.write` and `shell` when `--confirm-sensitive` is active (`true` by default). The Browser Extension disables `browser eval` by default (`allowEval: false`) and requires user confirmation when `confirmSensitive` is `true`. On Android, `open-url` permits only `http://` and `https://` URLs.
- **On-Device Kill-Switches:** Persistent Android foreground notification + `HomeScreen` (**Pause/Resume** and **Disconnect**), Browser Extension popup (**Pause Control/Resume Control** and **Disconnect**), and Desktop interactive terminal (`p`/`q`) plus `Ctrl+Alt+P`/`Ctrl+Alt+Q` global hotkeys on Windows and macOS. Triggering Pause aborts in-flight commands immediately (`ERR_PAUSED_BY_USER`).
- **Safety Boundaries:** Never implements CAPTCHA solving or anti-bot bypass.

---

## Development & Testing

### CLI (`cli/`) & Browser Extension (`extension/`) (Local, Offline)

```bash
find cli extension \( -name "*.js" -o -name "*.mjs" \) -print0 | xargs -0 -n1 node --check
node --test cli/test/*.test.js extension/test/*.test.js
node cli/bin/omnipilot.js --help && node cli/bin/omnipilot.js --version
node cli/bin/omnipilot-mcp.js --help && node cli/bin/omnipilot-mcp.js --version
node cli/scripts/benchmark.mjs --target android --json
```

### Desktop Go Agent (`desktop/`) (Local, Offline & Cross-Compile)

```bash
cd desktop && go vet ./... && go test ./...
cd desktop && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/omnipilot-agent
cd desktop && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/omnipilot-agent
```

### Android & Multi-OS Native Builds (GitHub Actions CI)

CLI + Extension checks, Windows/Linux/macOS Go builds (`CGO_ENABLED=1` on macOS), and Android lint/unit tests/APK/AAB builds run automatically via `.github/workflows/ci.yml` and `.github/workflows/release.yml`.

---

## Post-v1.0.2 Roadmap

The following items are **not** included in `v1.0.2` and are planned for future releases:
- Cross-origin iframe UI/input coordination in `extension/` (`all_frames` coordinator) and dedicated Firefox / Safari WebExtension packaging
- Optional npm registry publication for `omnipilot` / Homebrew tap for `omnipilot-agent` alongside GitHub Release archives
- Native Linux X11/Wayland AT-SPI2 / input integration and global hotkey listener without relying on external CLI helpers
- Play Store / Chrome Web Store store-signed submissions and automated end-to-end device farm smoke suites
