# PLAN.md — OmniPilot Architecture & Implementation Blueprint

> **Goal:** Build **OmniPilot** (`v1.0.0`), an open-source, zero-dependency cross-platform remote automation bridge across **Android, Windows, Linux, macOS, and Chromium Browsers**, engineered so shell-capable AI coding agents (e.g., Antigravity, Claude Code, Codex) and developers can inspect screens and DOM trees, extract exact UI coordinates, dispatch mouse/keyboard/multi-touch/browser gestures, manage desktop windows and browser tabs, capture audio, access root-jailed/scoped files, and run gated desktop commands over `ws://` or VPS `wss://`.

---

## 1. System Topology & Workflow

Unlike agents that embed an LLM inside each client, OmniPilot cleanly separates **Eyes & Hands** from reasoning across a single multi-device daemon:

```text
+-----------------------+        one-shot CLI flags        +---------------------------------+
| AI Agent / Shell User |  ----------------------------->  | omnipilot / omnic CLI (`cli/`)  |
| (Termux, Local, VPS)  |  <-- ./screenshots_omniC/*.png   | (Pure Node.js ESM, 0 runtime    |
|                       |      ./screenshots_omniC/*.json  |  npm deps, targets via --target)|
+-----------------------+                                  +----------------+----------------+
                                                                            |
                                                                 Local IPC Unix Socket
                                                             (~/.omnipilot/ipc.sock, 0600)
                                                                            |
+-----------------------+      ws://127.0.0.1:8765         +----------------v----------------+
| `Android App` (`dev.omnipilot.app`) | <============================>  | `omnipilot serve` Daemon        |
| - Accessibility + IME       |      OR `wss://vps.domain.com`   | - Custom RFC 6455 WS Server     |
| - MediaProjection + Audio   |      (HMAC-SHA256 + Binary)      | - Multi-Device Router (max 32)  |
|                             |                                  | - Single-Use Pair + Token Auth  |
                                                               |             |
                  +--------------------------------------------+             +------------------------------------+
                  | (ws:// or wss://)                                                                             | (ws:// or wss://)
+-----------------v-----------------+                                                                +------------v--------------------+
| Desktop Agent (`desktop/`, Go)    |                                                                | Browser Extension (`extension/`)  |
| - Windows (`CGO=0`): Win32/UIA    |                                                                | - Chromium MV3 (`platform=browser`|
| - Linux (`CGO=0`): X11/Wayland/AT |                                                                | - DOM + Open Shadow DOM UI tree   |
| - macOS (`CGO=1`): CGEvent/AX/AV  |                                                                | - OffscreenCanvas HiDPI shots     |
+-----------------------------------+                                                                | - Tabs, `windows`, gated `eval`   |
                                                                                                     +---------------------------------+
```

### Typical Multi-Device AI Agent Loop
1. Start the daemon once: `omnic serve` (prints the first smart pairing URL).
2. Connect one or more targets:
   - First target uses the URL printed by `omnic serve`.
   - Additional devices/browsers run `omnic pair` to mint a fresh single-use pairing URL (`/?code=XXXX-XXXX`).
3. Inspect connected targets with `omnic devices --json` (optional when only 1 target is connected; required to choose `--target <deviceId|platform|name>` when multiple targets are active).
4. Capture visual + structural state: `omnic screenshot --target android --json`, `omnic screenshot --target windows --json`, or `omnic screenshot --target browser --json`, writing paired files:
   - `./screenshots_omniC/shot_<ts>.png`
   - `./screenshots_omniC/shot_<ts>.json`
5. Read the PNG image and UI coordinate JSON, then dispatch target-appropriate actions (`tap`, `click`, `move`, `scroll`, `swipe`, `pinch`, `type`, `key`, `hotkey`, `windows`, `browser`, `files`, `audio`, `shell`).

---

## 2. Repository Structure & Naming

- **Project Name:** `OmniPilot` (`v1.0.0`)
- **Repository:** `https://github.com/Codeleafly/OmniPilot`
- **CLI Binary Names:** `omnipilot` and short alias `omnic`
- **Browser Extension Name:** `OmniPilot Browser Bridge` (`extension/`, MV3, `platform: "browser"`)
- **Desktop Companion Binary:** `omnipilot-agent`
- **Android Application ID:** `dev.omnipilot.app` (`minSdk = 26`, `targetSdk = 35`, `versionCode = 3` / `ANDROID_VERSION_CODE`, `versionName = "1.0.0"`)
- **State Directory:** `~/.omnipilot/` (override via `OMNIPILOT_HOME` for CLI, `--state-dir` for `omnipilot-agent`)
- **Default Output Directories (relative to CWD, overridable via `--out-dir`):**
  - Screenshots + UI JSONs: `./screenshots_omniC/`
  - Audio clips (`.wav`): `./audio_omniC/`
  - Downloaded device files: `./files_omniC/`

```text
OmniPilot/
├── AGENTS.md                         # AI engineering rules, build/test policy & safety invariants
├── PLAN.md                           # This architectural & protocol blueprint
├── README.md                         # Quickstart, doc index, CLI overview & security summary
├── .agents/
│   └── skills/
│       └── omnipilot/                # Portable agentskills.io skill (zero .py files)
│           ├── SKILL.md              # Frontmatter metadata + core perceive-act workflow
│           └── references/
│               ├── mobile-control.md # Android Native OS & IME reference
│               ├── cli-playbook.md   # Multi-platform CLI automation recipes
│               └── error-recovery.md # ERR_* recovery matrix & CAPTCHA safety rules
├── docs/
│   ├── GETTING_STARTED.md            # Install, daemon setup, device pairing & VPS wss:// proxy
│   ├── AI_AGENT_GUIDE.md             # End-to-end guide for Antigravity, Claude Code, Codex, Gemini CLI
│   ├── CLI_REFERENCE.md              # Full 34-command & flag-by-flag reference
│   ├── ANDROID_GUIDE.md              # Native permissions, IME keyboard & build flavors
│   ├── DESKTOP_AND_BROWSER_GUIDE.md  # Win/Linux/macOS agent & Chromium MV3 Extension guide
│   └── TROUBLESHOOTING_AND_SECURITY.md # Security model, 17 error codes & FAQ
├── .gitignore                        # Ignores .omnipilot/, capture/output dirs, keystores, Gradle outputs
├── .github/
│   └── workflows/
│       ├── ci.yml                    # Push/PR: cli-test (CLI + Extension, Node lts/*), desktop-check, android-check
│       └── release.yml               # Tag v*: verify + 5 desktop targets + APK + AAB + CLI tarball + ext zip
├── cli/
│   ├── package.json                  # "type": "module", "dependencies": {}, bin: omnipilot & omnic
│   ├── bin/
│   │   └── omnipilot.js              # Entrypoint parsing global/subcommand flags across 34 commands
│   ├── src/
│   │   ├── config.js                 # Version, timeouts, limits, ~/.omnipilot/OMNIPILOT_HOME & *_omniC defaults
│   │   ├── auth/
│   │   │   └── hmac.js               # Single-use XXXX-XXXX codes, HMAC-SHA256 verify, replay/backoff, session tokens
│   │   ├── ws/
│   │   │   ├── frames.js             # Pure RFC 6455 frame parser/serializer (text, binary, ping/pong, close)
│   │   │   └── server.js             # Custom node:http WS server (/ and /ws, /health), multi-device router (max 32)
│   │   ├── ipc/
│   │   │   ├── framing.js            # Incremental NDJSON socket reader/writer
│   │   │   ├── server.js             # 0600 Unix socket (or 127.0.0.1 TCP fallback), daemon.json & token auth
│   │   │   └── client.js             # One-shot CLI IPC client with dead-PID cleanup
│   │   ├── protocol/
│   │   │   └── schema.js             # 17 ERROR_CODES, 5 SUPPORTED_PLATFORMS, 29 DEVICE_COMMANDS, codecs & validators
│   │   └── commands/
│   │       ├── helpers.js            # Flag parsing, JSON/point validation, smart URL builder, IPC dispatch
│   │       ├── serve.js              # WS + IPC daemon lifecycle, --daemon spawn, --idle-timeout, signals
│   │       ├── capture.js            # screenshot, ui-tree, audio
│   │       ├── input.js              # tap, click, move, scroll, swipe, drag, pinch, gesture, gaming, combo, type, key, hotkey
│   │       ├── device.js             # pair, devices, status, stop, launch, open-url, windows, browser, clipboard, device-info, shell
│   │       └── files.js              # files ls / read / write / mkdir
│   └── test/
│       ├── ws-frames.test.js         # RFC 6455 masking, fragmentation, 16-bit/64-bit lengths, ping/pong
│       ├── auth.test.js              # HMAC challenge-response, single-use codes, replay/rate-limit, rotation
│       ├── protocol.test.js          # Binary frame codec + multi-platform schema & key-combo validation
│       ├── ipc.test.js               # Multi-device daemon <-> IPC <-> mock WS routing, browser & pairing tests
│       └── cli-args.test.js          # Flag validation, --target, --json, help output
├── extension/
│   ├── manifest.json                 # Manifest V3 config (module service worker, content script, popup, permissions)
│   ├── icons/                        # icon16.png, icon48.png, icon128.png
│   ├── src/
│   │   ├── protocol.js               # Pure WebCrypto HMAC-SHA256, binary frame codec, smart URL & key mapper
│   │   ├── background.js             # MV3 WS client, session token rotation, alarms keepalive, tabs/screenshot/eval
│   │   └── content.js                # DOM + open shadow DOM UI tree extractor, synthetic pointer/key/gesture engine
│   ├── popup/
│   │   ├── popup.html                # Single-panel popup (URL, allowInsecureWs, confirmSensitive, allowEval, pause)
│   │   ├── popup.js                  # Popup state sync, clipboard paste, approval card & kill-switch controls
│   │   └── popup.css                 # Dark Material-inspired popup styling
│   └── test/
│       ├── protocol.test.js          # WebCrypto HMAC, binary codec, restricted URL & key-mapping tests
│       ├── background.test.js        # Mock Chrome APIs: WS pairing, HiDPI screenshots, eval gate, tab controls
│       └── content.test.js           # Mock DOM: UI bounds/shadow DOM, synthetic pointer/key/type dispatch tests
├── desktop/
│   ├── go.mod                        # module github.com/Codeleafly/OmniPilot/desktop, go 1.24, zero require
│   ├── cmd/
│   │   └── omnipilot-agent/
│   │       └── main.go               # Agent flags, p/q terminal kill-switch, global hotkeys, WS lifecycle
│   └── internal/
│       ├── protocol/
│       │   ├── types.go              # Shared DTOs, app version ("1.0.0"), sentinel errors, 15 error codes
│       │   ├── binary.go             # Binary frame encoder/decoder matching cli/src/protocol/schema.js
│       │   ├── validator.go          # Strict Go command parameter parsers + key/combo normalization
│       │   └── *_test.go
│       ├── auth/
│       │   ├── hmac.go               # ParseSmartUrl (?code= strip), HMAC-SHA256 signer, agent_device_id UUID
│       │   └── hmac_test.go
│       ├── ws/
│       │   ├── frames.go             # Pure Go RFC 6455 client frame codec (masked client -> server frames)
│       │   ├── client.go             # Auto-reconnecting WS client, 512 KiB binary chunker, session rotation
│       │   └── *_test.go
│       ├── safety/
│       │   ├── gate.go               # Pause lock, --allow-shell flag, 25s mutex-serialized confirmation gate, logs
│       │   └── gate_test.go
│       ├── files/
│       │   ├── storage.go            # Root-jailed file bridge blocking .. traversal and escaping/dangling symlinks
│       │   └── storage_test.go
│       ├── human/
│       │   ├── motion.go             # Bezier/Catmull-Rom trajectories, easing/tremor/overshoot, wheel inertia, type cadence, WAV PCM16
│       │   └── motion_test.go
│       ├── agent/
│       │   ├── dispatcher.go         # Command router bridging protocol -> Driver/Gate/Files -> CmdResponse/Binary
│       │   └── dispatcher_test.go
│       └── platform/
│           ├── driver.go             # Cross-platform Driver Go interface
│           ├── driver_other.go       # Fallback stub for unsupported OS build targets
│           ├── helpers_unix.go       # Shared Unix path planning, WAV normalization & shell helpers
│           ├── helpers_darwin.go     # macOS launch, open-url, pbpaste/pbcopy, avfoundation/sox, osascript
│           ├── joystick_scheduler.go # Shared joystick trajectory planner & concurrent stick/button scheduler
│           ├── joystick_scheduler_test.go
│           ├── driver_windows.go     # Win32 SendInput, InjectTouchInput, GDI PNG, windows list/focus, hotkeys
│           ├── uia_windows.go        # Windows UI Automation COM walker + EnumChildWindows fallback
│           ├── audio_windows.go      # WASAPI loopback (`internal`) & waveIn (`mic`) -> 44.1 kHz mono WAV
│           ├── keys_windows.go       # Windows VK keycode & scan/extended key table
│           ├── driver_windows_test.go
│           ├── driver_linux.go       # X11/Wayland input, grim/scrot/import, AT-SPI2 gdbus, parec/pw-record, dialogs
│           ├── keys_linux.go         # X11 KeySym + ydotool/evdev + wtype key mapping tables
│           ├── driver_linux_test.go
│           ├── driver_darwin.go      # CGo macOS Driver + CGWindowList + global CGEventTap hotkeys
│           ├── driver_darwin_nocgo.go# Fallback stub when built on darwin without CGo
│           ├── darwin_bridge.h       # C ABI declarations for Quartz / AXUIElement / AudioToolbox bridge
│           ├── darwin_bridge.c       # Objective-C/C implementation using Apple frameworks
│           ├── keys_darwin.go        # macOS CGKeyCode & modifier flags (F1..F20) + loopback device parser
│           └── driver_darwin_test.go
└── android/
    ├── settings.gradle.kts
    ├── build.gradle.kts
    ├── gradle.properties
    └── app/
        ├── build.gradle.kts          # Flavors: `github` (MANAGE_EXTERNAL_STORAGE) vs `play` (SAF only)
        ├── proguard-rules.pro
        └── src/
            ├── main/
            │   ├── AndroidManifest.xml
            │   ├── res/
            │   │   ├── drawable/     # Launcher & notification vector icons
            │   │   ├── mipmap-anydpi-v26/ # Adaptive icons
            │   │   ├── values/       # App strings & dark Material 3 theme
            │   │   └── xml/
            │   │       ├── accessibility_service_config.xml
            │   │       ├── ime_method.xml
            │   │       └── network_security_config.xml
            │   └── java/dev/omnipilot/app/
            │       ├── MainActivity.kt
            │       ├── ui/
            │       │   ├── Theme.kt
            │       │   ├── HomeScreen.kt
            │       │   └── RestrictedSettingsSheet.kt
            │       ├── service/
            │       │   └── PilotForegroundService.kt
            │       ├── protocol/
            │       │   ├── Messages.kt
            │       │   └── CommandValidator.kt
            │       ├── accessibility/
            │       │   ├── PilotAccessibilityService.kt
            │       │   ├── UiTreeSerializer.kt
            │       │   ├── UiNavigator.kt
            │       │   ├── GestureEngine.kt
            │       │   └── ComboEngine.kt
            │       ├── ime/
            │       │   ├── KeyCodeMapper.kt
            │       │   └── OmniPilotImeService.kt
            │       ├── capture/
            │       │   ├── ScreenCaptureManager.kt
            │       │   └── InternalAudioRecorder.kt
            │       ├── network/
            │       │   └── PilotWsClient.kt
            │       ├── security/
            │       │   ├── HmacAuth.kt
            │       │   └── SafetyGate.kt
            │       └── files/
            │           └── StorageBridge.kt
            ├── github/
            │   ├── AndroidManifest.xml
            │   └── java/dev/omnipilot/app/files/FlavorStorageImpl.kt
            ├── play/
            │   ├── AndroidManifest.xml
            │   └── java/dev/omnipilot/app/files/FlavorStorageImpl.kt
            └── test/java/dev/omnipilot/app/
                ├── CommandValidatorTest.kt
                ├── GamingInputAndComboTest.kt
                ├── GestureAndUiTest.kt
                ├── HmacAuthTest.kt
                ├── KeyCodeMapperTest.kt
                ├── ProtocolCodecTest.kt
                └── SafetyGateTest.kt
```

---

## 3. Technology Stack — What To Use & What NOT To Use

| Layer | Technology TO USE | Technology NOT To Use (Forbidden) | Reason |
| :--- | :--- | :--- | :--- |
| **CLI Runtime** | Pure Node.js ESM (`>=20`, `node:*` stdlib only) | `ws`, `express`, `commander`, `yargs`, Python, TS compile step | Zero external npm dependencies, instant startup, Termux & VPS compatible |
| **WebSocket Server** | Custom RFC 6455 server on `node:http` + `node:crypto` | Third-party WS libraries | Exact control over upgrade auth, binary chunking, multi-device routing |
| **Daemon <-> CLI IPC** | NDJSON over `0600` Unix domain socket (or `127.0.0.1` TCP fallback) | Starting a new WS server per CLI invocation | Keeps targets persistently connected while AI agents run stateless CLI flags |
| **Browser Extension** | Chromium MV3 (`src/background.js` ESM, `src/content.js`, `src/protocol.js`, WebCrypto, `OffscreenCanvas`) | `extension/package.json`, `node_modules/`, Puppeteer/Playwright CDP hacks | Zero dependencies, works directly inside user's live browser profile with interactive kill-switch |
| **Desktop Companion** | Pure Go `1.24` stdlib (`desktop/`): Win32/COM lazy DLLs (Windows), standard OS CLI + AT-SPI2 `gdbus` (Linux), CGo Apple frameworks (macOS) | Third-party Go modules in `go.mod`, Python scripts | Zero `require` supply-chain surface; native OS fidelity across all 3 desktop OSes |
| **Android App UI & Net** | Kotlin + Jetpack Compose Material 3 (`HomeScreen`), OkHttp WS, coroutines, `kotlinx.serialization` | Multi-fragment XML bloat, raw `Socket` WS in APK, React Native / Flutter | Clean TLS `wss://` handling, auto-reconnect, small native footprint |
| **Android Automation** | `AccessibilityService` (`dispatchGesture`, `takeScreenshot` API 30+), optional `OmniPilotImeService` (`InputMethodService`), `MediaProjection` + `AudioPlaybackCapture` | `adb`, Shizuku (`rish`), Root (`su`) | Zero PC/ADB setup; full multi-touch gestures + IME combos |
| **CI / Release Builds** | GitHub Actions (`ci.yml`, `release.yml`) for Android & native Win/Linux/macOS; local offline Node/Go checks in Termux | Installing JDK/Gradle/Android SDK in Termux | Respects 1GB/day mobile data cap while keeping full matrix verification in CI |

---

## 4. Authentication, Transport, Pairing & Multi-Device Routing

### 4.1 Smart Single URL Format
- **Localhost (Default):** `omnic serve` binds to `127.0.0.1:8765` and prints:
  ```text
  ws://127.0.0.1:8765/?code=K9M4-P2X7
  ```
- **VPS / Public Domain (Behind TLS Reverse Proxy):**
  `omnic serve --host 127.0.0.1 --port 8765 --public-url wss://pilot.yourdomain.com`
  prints `wss://pilot.yourdomain.com/?code=K9M4-P2X7`.
- **Direct VPS IP (`ws://` testing):**
  `omnic serve --host 0.0.0.0 --port 8765 --public-url ws://<VPS_IP>:8765`
  Android (`Allow insecure ws://`), `omnipilot-agent` (`--allow-insecure-ws`), and the Browser Extension (`Allow insecure ws://`) all reject plaintext `ws://` by default unless explicitly opted in.

### 4.2 Zero-Plaintext-Reuse HMAC Challenge-Response & Pairing
Even though one smart URL contains `?code=XXXX-XXXX`, the pairing code never crosses the wire as a header or query parameter:
1. **URL Parse (Client):** Android (`HmacAuth.parseSmartUrl`), Desktop (`auth.ParseSmartUrl`), and Browser Extension (`parseSmartUrl` in `extension/src/protocol.js`) extract `code`, delete `?code=` from the upgrade URL, and normalize empty or `/` paths to `/ws`.
2. **WS Upgrade:** Client connects to `/ws` (server accepts `/` and `/ws`; `GET /health` returns `{ ok: true, service: "omnipilot", connected, deviceCount }`).
3. **Challenge (`Server -> Client`):** Immediately upon upgrade, server generates `nonce = 32 random hex bytes` and sends `{ "type": "auth_challenge", "nonce": "<hex>", "serverTs": <unix_sec> }`. Authentication must finish within `5s` (`AUTH_TIMEOUT_MS`), and `serverTs` drift must stay within `15s` (`maxChallengeAgeSec`).
4. **Proof (`Client -> Server`):** Client computes `HMAC_SHA256(secret, "${nonce}:${deviceId}:${serverTs}")` and sends `auth_response`:
   `{ "type": "auth_response", "deviceId", "deviceName", "platform", "sdkInt?", "osVersion?", "arch?", "appVersion", "capabilities", "hmac" }`.
5. **Verify & Session Token Rotation (`Server -> Client`):**
   - Server checks `crypto.timingSafeEqual`, rejects replayed nonces (tracking the last `2048` nonces), and applies exponential rate-limit backoff up to `30s` after `>= 3` failed attempts.
   - Server checks optional `platform` against `SUPPORTED_PLATFORMS = {'android', 'windows', 'linux', 'macos', 'browser'}`.
   - On pairing-code success: server deletes the used `XXXX-XXXX` code immediately, generates a 256-bit random `sessionToken`, stores `sessionSecret = SHA256(sessionToken)` per `deviceId`, and replies `{ "type": "auth_ok", "sessionToken": "<hex>" }`.
   - On reconnect: client signs new server nonces with `SHA256(sessionToken)` without needing a new pairing code.
   - Additional targets: run `omnic pair` (IPC `daemon.pair`) to add another single-use `XXXX-XXXX` code while `serve` stays running.

### 4.3 Multi-Device Capacity & `--target` Resolution
- `PilotWsServer` supports up to `maxDevices = 32` concurrent authenticated sessions (returning `ERR_DEVICE_BUSY` / close `4003` when full; replacing a reconnecting `deviceId` closes the previous socket cleanly).
- `#resolveTargetSession(target)` resolves commands deterministically:
  - No live target -> `ERR_DEVICE_OFFLINE`.
  - No `--target` passed and `1` target connected -> auto-routes to that target.
  - No `--target` passed and `> 1` targets connected -> `ERR_AMBIGUOUS_TARGET` listing connected targets.
  - With `--target <dev>`:
    1. Exact `deviceId` match
    2. Unique exact `platform` match (case-insensitive: `android`, `windows`, `linux`, `macos`, `browser`)
    3. Unique `deviceId` prefix or case-insensitive `deviceName` substring match
    - Multiple matches at step 2 or 3 -> `ERR_AMBIGUOUS_TARGET`; zero matches -> `ERR_TARGET_NOT_FOUND`.

---

## 5. CLI Design (`cli/` — `omnipilot` / `omnic`)

### 5.1 Daemon & Local IPC Lifecycle
- `omnipilot serve` (`omnic serve`):
  - Flags: `--host <ip>` (`127.0.0.1`), `--port <num>` (`8765`), `--public-url <url>`, `--out-dir <path>` (`./screenshots_omniC`), `--daemon` (detached child with `daemon.log`), `--idle-timeout <sec>` (`0`..`86400`), `--json`, `-h/--help`.
  - Persists `~/.omnipilot/daemon.json` (`0600`, path override via `OMNIPILOT_HOME`): `{ pid, ipcSocketPath, ipcTcpPort, ipcToken, wsHost, wsPort, publicUrl, outDir, startedAt, connectedDevice, connectedDevices }`.
  - Creates a `0600` Unix domain socket at `~/.omnipilot/ipc.sock` (switching to `${os.tmpdir()}/op-<sha256_12>.sock` if path length exceeds `96` bytes, or ephemeral `127.0.0.1` TCP fallback). All IPC requests require constant-time verification of `ipcToken`.
  - IPC control actions: `daemon.status`, `daemon.devices`, `daemon.pair`, `daemon.stop`.

### 5.2 Complete CLI Command Reference (34 Commands -> 29 Wire Methods)

Global flags supported across action commands: `--target <id|platform|name>`, `--timeout <ms>` (default `15000`; `30000` for `files read`, `files write`, and `shell`; auto-scales above `15000` for `audio` and long gestures), `--json`, `-v/--version`, `-h/--help`.

| Command | Key Flags & Arguments | Behavior |
| :--- | :--- | :--- |
| **`serve`** | `[--host 127.0.0.1] [--port 8765] [--public-url <url>] [--out-dir ./screenshots_omniC] [--daemon] [--idle-timeout <sec>]` | Starts multi-device WS + IPC daemon and prints initial smart URL |
| **`pair`** | `[--timeout <ms>] [--json]` | Issues a new single-use pairing code & connect URL via IPC `daemon.pair` |
| **`devices`** | `[--timeout <ms>] [--json]` | Lists all connected Android/Windows/Linux/macOS/Browser targets and latencies |
| **`status`** | `[--timeout <ms>] [--json]` | Reports daemon PID, WS host/port, pairing state, and connected targets |
| **`stop`** | `[--timeout <ms>] [--json]` | Gracefully closes WS server, IPC socket, and `daemon.json` |
| **`screenshot`** | `[--out-dir ./screenshots_omniC] [--name <prefix>] [--no-ui] [--method auto\|accessibility\|projection\|desktop\|browser]` | Captures PNG + paired UI coordinate JSON (`activePackage`, `activeWindow`, `captureMethod`) |
| **`ui-tree`** | `[--out-dir ./screenshots_omniC] [--name <prefix>] [--stdout] [--include-all]` | Dumps Accessibility / UIA / AT-SPI2 / AX / DOM tree without image capture |
| **`audio`** | `[--duration 1..60] [--source internal\|mic] [--out-dir ./audio_omniC] [--name <prefix>]` | Records 44.1 kHz mono PCM16 WAV clip (Android & Desktop; `ERR_UNSUPPORTED` on Browser) |
| **`tap`** | `--x <int> --y <int> [--duration 50] [--human] [--jitter 0..200]` | Single tap / primary click / DOM tap with optional human variance |
| **`click`** | `--x <int> --y <int> [--button left\|right\|middle] [--clicks 1..5] [--duration 50] [--human] [--jitter 0..200]` | Desktop & Browser multi-button click; maps to tap (`>=600ms` long-press for right) on Android |
| **`move`** | `(--x <int> --y <int> \| --waypoints '<json>') [--duration 250] [--curve -2000..2000] [--human] [--jitter 0..200]` | Desktop/Browser Bezier/Catmull-Rom pointer move; Android `ACTION_ACCESSIBILITY_FOCUS` at coordinates |
| **`scroll`** | `[--x --y] (--direction up\|down\|left\|right [--amount 1..100] \| --dx -100..100 --dy -100..100) [--duration 200] [--human]` | Desktop wheel / Browser container scroll / Android directional swipe |
| **`long-press`** | `--x <int> --y <int> [--duration 600] [--human] [--jitter 0..200]` | Sustained press at `(x, y)` |
| **`swipe`** | `--x1 --y1 --x2 --y2 [--duration 300] [--hold-start-ms 0..30000] [--hold-end-ms 0..30000] [--human] [--curve -2000..2000] [--jitter 0..200]` | Straight or quadratic Bezier swipe / drag with optional start/end holds (`total <= 60000ms`) |
| **`drag`** | `--x1 --y1 --x2 --y2 [--duration 300] [--hold-start-ms 150] [--hold-end-ms 100] [--human] [--curve -2000..2000] [--jitter 0..200]` | Drag & drop alias dispatching `swipe` with default precision start/end holds |
| **`pinch`** | `--x --y --scale 0.05..20 [--spread 250] [--duration 350] [--human]` | 2-finger zoom on Android / Win32 touch; `Ctrl+Wheel` on fallback Desktop; synthetic touch + `Ctrl+Wheel` in Browser page |
| **`gesture`** | `(--strokes '<json>' \| --segments '<json>') [--smooth]` | Up to 10 concurrent strokes / 20 segments on Android; mouse drag / DOM pointer sequence on Desktop/Browser |
| **`multi-tap`** | `(--points '<json>' \| --point x,y ...) [--duration 50] [--stagger-ms 0] [--human] [--jitter 0..200]` | Simultaneous 2..10 taps (Android, Win32 touch, Browser touch); sequential clicks on fallback Desktop |
| **`joystick`** | `--x --y (--angle --distance \| --dx --dy \| --waypoints) [--move-ms 120] [--hold-ms 500] [--buttons '<json>'] [--human] [--jitter 0..200]` | Thumbstick drag+hold (`0`=right, `90`=up) + up to 9 concurrent buttons (Android, Win32 touch, Browser touch, synchronized Desktop fallback) |
| **`two-finger-swipe`** | `--x1 --y1 --x2 --y2 [--spacing 140] [--duration 350] [--human] [--jitter 0..200]` | Parallel 2-finger swipe on Android & Browser; primary drag on Desktop |
| **`rotate`** | `--x --y --angle -720..720 [--radius 200] [--start-angle 0] [--duration 400] [--human]` | Simultaneous 2-finger arc on Android & Browser; primary circular drag on Desktop |
| **`combo`** | `(--steps '<json>' \| --x --y --count 1..50 [--interval-ms 40] [--duration-ms 30] [--jitter] [--human]) [--repeat 1..20]` | Sequence (`tap`, `click`, `move`, `scroll`, `swipe`, `multi_tap`, `wait`, `key`, `type`, `joystick`) or burst (max 50 steps, `--repeat 1..20`, 60s cap) |
| **`rapid-tap`** | `--x --y [--count 5] [--interval-ms 40] [--duration-ms 30] [--jitter 0..200] [--human]` | Burst tap shorthand backed by `combo` |
| **`type`** | `--text "<string>" [--clear] [--submit] [--mode auto\|paste\|step] [--delay-ms 0..2000] [--human]` | Text input via IME/Accessibility (Android), native typing/clipboard paste (Desktop), or DOM input/cadence (Browser) |
| **`key`** | `--key <KEY\|MOD+KEY> [--action press\|down\|up] [--repeat 1..50] [--human]` | Single key or up to 5-key combo (`CTRL`, `ALT`, `SHIFT`, `META`, `F1..F24`, media, nav) |
| **`hotkey`** | `--keys <MOD+KEY> [--action press\|down\|up] [--repeat 1..50] [--human]` | Alias frontend dispatching `key` command |
| **`launch`** | `(--package <pkg> \| --component <pkg/act> \| --app <name_or_path>) [--args '<json>']` | Starts Android activity/package, desktop app/executable, or focuses/opens matching Browser tab |
| **`open-url`** | `--url "<https://...>"` | Opens URL via OS handler (`http://`/`https://` enforced on Android) or Browser tab (Browser blocks `javascript:`, `vbscript:`, `data:`) |
| **`windows`** | `list` or `focus (--id <id> \| --title "<substr>" \| --pid <int>)` | Desktop window OR Browser tab enumeration & focus (`ERR_UNSUPPORTED` on Android) |
| **`browser`** | `<tabs\|new-tab\|close-tab\|back\|forward\|reload\|eval> [--url <url>] [--tab-id <int>] [--script <js>]` | Browser Extension tab management, navigation & gated JS `eval` (`ERR_UNKNOWN_COMMAND` on Desktop; `ERR_UNSUPPORTED` on Android) |
| **`clipboard`** | `<get\|set> [--text "<string>"]` | Reads or sets OS / active-tab clipboard |
| **`device-info`** | `[--target <dev>] [--json]` | Returns OS/SDK/arch/browser/display, battery, active app/window/tab, permissions, capabilities |
| **`files`** | `ls [--path]`, `read --path [--out \| --out-dir ./files_omniC]`, `write --in --path`, `mkdir --path` | Remote storage listing & binary transfer (Android & Desktop; `ERR_UNSUPPORTED` on Browser) |
| **`shell`** | `--cmd "<command>" [--cwd "<dir>"] [--shell <name>]` | Desktop-only gated command execution (`ERR_UNSUPPORTED` on Android and Browser) |

### 5.3 Paired UI Element JSON Schema (`./screenshots_omniC/shot_<ts>.json`)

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

## 6. Desktop Go Companion Agent (`desktop/` — `omnipilot-agent`)

### 6.1 Flags, State & Safety Controls
- **CLI flags (`cmd/omnipilot-agent/main.go`):**
  - `--url <url>` (or positional arg): Smart connect URL from `serve` or `pair`
  - `--allow-insecure-ws` (default `false`): Explicitly permits `ws://` transport
  - `--allow-shell` (default `false`): Enables `shell` command execution
  - `--confirm-sensitive` (default `true`): Prompts via native OS dialog (`25s` timeout, mutex-serialized) before `files.write` and `shell`
  - `--include-all` (default `false`): Includes non-interactive UI tree container nodes
  - `--root-dir <path>` (default user home): Jail directory for `files` subcommands
  - `--name <name>` (default system hostname): Device display name
  - `--state-dir <path>` (default `~/.omnipilot`): Persists `agent_device_id` UUID (`0600`)
  - `--version`: Prints `omnipilot-agent v1.0.0 (<platform>)` and exits
- **Kill-Switch & Gating (`internal/safety/gate.go`, `internal/agent/dispatcher.go`):**
  - Terminal input listener on all OSes: `'p'`/`"pause"` toggles Pause/Resume; `'q'`/`"quit"`/`"exit"` or `SIGINT`/`SIGTERM` disconnects and exits.
  - Global OS hotkeys (`Ctrl+Alt+P` Pause/Resume, `Ctrl+Alt+Q` Disconnect) run on Windows (`RegisterHotKey`) and macOS (`CGEventTap`, Control+Option+P/Q); Linux uses terminal + `SIGINT`/`SIGTERM`.
  - When paused, every command except `device_info` returns `ERR_PAUSED_BY_USER`; toggling pause mid-command closes `Gate.PauseChan()`, cancelling the active `cmdCtx` immediately and returning `ERR_PAUSED_BY_USER` (`internal/human/motion.go` supplies `EaseInOutCubic`, micro-tremor, overshoot+settle, wheel-inertia scroll deceleration, and human typing cadence).
  - When `--allow-shell` is false (default) or user declines dialog, `shell` returns `ERR_USER_DENIED`.
  - `internal/files/storage.go` jails all paths under `--root-dir`, resolving existing segments and parent symlinks to block `..` traversal and escaping or dangling symlinks (`ERR_STORAGE_PERMISSION` / `ERR_INVALID_PAYLOAD`).

### 6.2 Platform Driver Implementations

| Capability | Windows (`driver_windows.go`) | Linux (`driver_linux.go`) | macOS (`driver_darwin.go` + `darwin_bridge.c`) |
| :--- | :--- | :--- | :--- |
| **Screen Capture** | Per-Monitor DPI v2 GDI `BitBlt` -> Go PNG | Wayland (`grim`, `gnome-screenshot`, `spectacle`); X11 (`scrot`, `import`, `maim`, `gnome-screenshot`, `spectacle`) | `/usr/sbin/screencapture -x -t png` (`CGDisplayBounds` screen info) |
| **UI Tree** | COM UI Automation (`uia_windows.go`) + `EnumChildWindows` fallback | AT-SPI2 via `gdbus`, Sway (`swaymsg`), Hyprland (`hyprctl`), X11 (`xwininfo`/`wmctrl`) | `AXUIElement` tree walker via CGo bridge |
| **Mouse & Touch** | `SendInput` mouse + `InjectTouchInput` (`Pinch`, `MultiTap`, concurrent `Joystick`) with `Ctrl+Wheel` / mouse fallback | X11 (`xdotool`) / Wayland (`ydotool`, `wtype`); `Ctrl+ScrollWheel` pinch; synchronized cursor fallback for `joystick` buttons | Quartz `CGEvent` cursor, clicks, scroll wheel (`Ctrl+Scroll` pinch); synchronized cursor fallback for `joystick` buttons |
| **Keyboard** | `SendInput` virtual keys + Unicode UTF-16 `KEYEVENTF_UNICODE`, scan/extended flags | X11 `xdotool` / Wayland `wtype` & `ydotool` keycodes; paste via clipboard tools | `CGEventKeyboardSetUnicodeString` + `CGEventCreateKeyboardEvent` (`F1..F20`) |
| **Windows** | `EnumWindows` / `SetForegroundWindow` + `AttachThreadInput` | `wmctrl` / `xdotool` (X11); `swaymsg` / `hyprctl` (Wayland) | `CGWindowListCopyWindowInfo` + `AXUIElement` / `osascript` / `open -a` |
| **Audio WAV** | WASAPI loopback (`internal`) & `waveIn` (`mic`) -> 44.1 kHz mono WAV | `pactl` monitor + `parec` / `pw-record` / `ffmpeg` (`internal`); `arecord` too for `mic` | CoreAudio `AudioQueue` (`mic`), `ffmpeg`/`sox` fallback; `avfoundation` virtual loopback (BlackHole/Soundflower/Loopback) + `ffmpeg` for `internal` |
| **Clipboard** | Win32 `CF_UNICODETEXT` (`OpenClipboard`/`GetClipboardData`/`SetClipboardData`) | `wl-copy`/`wl-paste` (Wayland), `xclip`/`xsel` (X11) | `pbpaste` / `pbcopy` |
| **Shell Default** | `powershell.exe` (or `cmd.exe` via `--shell cmd`) | `sh` | `zsh` |
| **Dialogs** | `MessageBoxW` (`MB_YESNO \| MB_TOPMOST`) | `zenity` / `kdialog` / `yad` | `osascript` `display dialog` |

*(Note: `driver_darwin_nocgo.go` provides a compile stub when cross-vetting/building macOS with `CGO_ENABLED=0`, returning an explicit error requiring a CGo-enabled darwin build for native input/AX/window control.)*

---

## 7. WebSocket Wire Protocol & Error Codes

### 7.1 Framing & Limits
- **Text Frames (`0x1`):** UTF-8 JSON control messages across 9 `WS_MESSAGE_TYPES`: `auth_challenge`, `auth_response`, `auth_ok`, `auth_error`, `cmd_request`, `cmd_response`, `device_status`, `ping`, `pong`.
- **Binary Frames (`0x2`):** Large payloads (`screenshot`, `audio`, `file_download`, `file_upload`) encoded as:
  `[4-byte uint32 BE metaLength][UTF-8 JSON { id, kind, mime, chunkIndex, totalChunks, sha256 }][raw bytes]`
  chunked at `512 KiB` (`BINARY_CHUNK_SIZE`) with `64 MiB` max frame payload (`MAX_WS_PAYLOAD_BYTES`) and end-to-end SHA-256 verification.
- **Heartbeat:** `20s` server ping interval (`HEARTBEAT_INTERVAL_MS`), `45s` timeout (`HEARTBEAT_TIMEOUT_MS`).

### 7.2 Standard Error Codes (17 Total in CLI & Extension; 15 in Desktop Go; 13 in Android)
- `ERR_AUTH_FAILED` — Challenge verification failed, pairing code expired/used, or invalid IPC token.
- `ERR_DEVICE_OFFLINE` — No authenticated device/browser currently connected to `serve`.
- `ERR_DEVICE_BUSY` — Server reached maximum concurrent devices (`32`).
- `ERR_TARGET_NOT_FOUND` — `--target` (or window/tab selector) did not match any connected target or browser tab.
- `ERR_AMBIGUOUS_TARGET` — Multiple connected targets active without `--target`, or `--target` matched multiple targets.
- `ERR_PAUSED_BY_USER` — User paused control via Android notification/UI, Browser popup, or Desktop `p` / global hotkey.
- `ERR_USER_DENIED` — User declined confirmation prompt, `shell` called while `--allow-shell` is off, `browser eval` called while Extension `allowEval` is off, or blocked URL scheme (`javascript:`, `vbscript:`, `data:`).
- `ERR_ACCESSIBILITY_DISABLED` — Android Accessibility service disabled when required (`ui_tree`, gestures, or API 30+ `screenshot`).
- `ERR_MEDIA_PROJECTION_REQUIRED` — Android `< API 30` native screenshot, `--method projection`, or internal audio without active `MediaProjection` grant.
- `ERR_AUDIO_BLOCKED_BY_APP` — Audio capture unavailable or target app disallows capture (or OS permission missing).
- `ERR_STORAGE_PERMISSION` — Storage grant missing (Android) or path violates `--root-dir` jail (Desktop).
- `ERR_INVALID_PAYLOAD` — Malformed CLI flags, schema error, symlink traversal, non-HTTP(S) `open_url` on Android, or unsupported `--method` / unknown Android command.
- `ERR_UNKNOWN_COMMAND` — Unrecognized protocol/IPC command name (or `browser` command sent to Desktop).
- `ERR_UNSUPPORTED` — Operation unsupported on target OS/platform (e.g., Android `windows`/`browser`/`shell`, Browser `files`/`audio`/`shell` or restricted `chrome://`/webstore pages, CSP-blocked `browser eval`, or missing desktop tool/CGo support).
- `ERR_TIMEOUT` — WebSocket or IPC command exceeded `--timeout`.
- `ERR_DAEMON_NOT_RUNNING` — Local `omnipilot serve` daemon not running or unreachable.
- `ERR_INTERNAL` — Unexpected runtime error.

---

## 8. Android Companion App (`android/` — `dev.omnipilot.app`)

### 8.1 `PilotAccessibilityService`, Gestures & Cross-Platform Action Mappings
- Declared in `accessibility_service_config.xml` with `canRetrieveWindowContent="true"`, `canPerformGestures="true"`, `canTakeScreenshot="true"` (API 30+), `flagDefault|flagReportViewIds|flagRetrieveInteractiveWindows`.
- **`GestureEngine.kt` & `ComboEngine.kt`:**
  - `swipe` / `drag`: `buildSwipeSegments` chains optional `drag_start` -> `drag_move` -> hold-end `StrokeDescription` segments (`willContinue`/`continuesFrom`), with `NonCancellable` `releaseActiveContinuations` cleanup on pause, cancel, or dispatch failure.
  - `pinch`: 2 diagonal symmetric `StrokeDescription` paths around `(x, y)` clamped to screen bounds (`computePinchStrokes` adds center jitter, spread variance, slight quadratic bow, contact stagger, and duration variance when `human` is true).
  - `gesture`: up to 10 concurrent strokes, 20 chained `willContinue`/`continuesFrom` segments, optional Catmull-Rom `--smooth` (60s cap).
  - `combo` / `rapid-tap`: burst or sequenced steps (`tap`, `click`, `move`, `scroll`, `swipe`, `multi_tap`, `wait`, `key`, `type`, `joystick`; max 50 steps, `repeat 1..20`, 60s total cap, instant pause abort).
- **Cross-platform pointer & OS command parity:**
  - `click`: `button=left|middle` dispatches tap; `button=right` dispatches `max(durationMs, 600ms)` long-press.
  - `move`: resolves `(x, y)` (or last waypoint) and runs `focusNodeAt(x, y)` (`ACTION_ACCESSIBILITY_FOCUS`) since Android has no OS-wide mouse cursor.
  - `scroll`: computes centered swipe from `direction`/`amount` or `dx`/`dy`.
  - `windows`, `browser` & `shell`: throw `UnsupportedOperationException` -> `ERR_UNSUPPORTED`.
- **`ScreenCaptureManager.kt`:** `AccessibilityService.takeScreenshot()` on API 30+ (`auto` / `accessibility`); `MediaProjection` + `VirtualDisplay` + `ImageReader` fallback for `< API 30` or `--method projection`; rejects `--method desktop`/`browser`/`webview` with `ERR_INVALID_PAYLOAD`.

### 8.2 `OmniPilotImeService` (`InputMethodService`) & `KeyCodeMapper`
- Optional IME declared via `ime_method.xml` and `BIND_INPUT_METHOD`, enabling hardware-equivalent key combos (`CTRL+W`, `CTRL+SHIFT+T`, `ALT+TAB`, `F1..F24`, `down`/`up` key holds, repeat) and reliable `InputConnection` text entry across WebViews, browsers, chat apps, and games; both IME and Accessibility `type` support `--human` step cadence (`GestureEngine.computeHumanTypeStepDelayMs`).
- **Key dispatch priority (`PilotForegroundService.executeKey`):**
  1. Single `GLOBAL_ACTION_KEYS` with `action=press` (`HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `POWER_DIALOG`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`).
  2. Single `MEDIA_KEYS` (`VOLUME_*`, `MEDIA_*`) via `AudioManager`.
  3. Active `OmniPilotImeService` (`InputConnection.sendKeyEvent` via `KeyCodeMapper` matching CLI `ALLOWED_KEYS` / `KEY_ALIASES`).
  4. `PilotAccessibilityService.performKeyFallback` (`press` only for `ENTER`, `ESCAPE`, `TAB`, `DPAD_*`, `UP`/`DOWN`/`LEFT`/`RIGHT`, and `CTRL+A`/`CTRL+C`/`CTRL+V`/`CTRL+X`); anything else returns `ERR_UNSUPPORTED`.

### 8.3 `InternalAudioRecorder` & Flavor Storage Isolation
- `InternalAudioRecorder.kt` captures `AudioPlaybackCaptureConfiguration` (`USAGE_MEDIA`, `USAGE_GAME`, `USAGE_UNKNOWN`) or `mic` into 44.1 kHz mono PCM16 WAV (up to 60s) with `drmOrOptOutWarning` silence detection.
- `github` flavor (`src/github/`): declares `MANAGE_EXTERNAL_STORAGE` for full `/sdcard/` access.
- `play` flavor (`src/play/`): strictly omits `MANAGE_EXTERNAL_STORAGE`; uses Storage Access Framework (`ACTION_OPEN_DOCUMENT_TREE` + `DocumentFile`).

### 8.4 Android Material 3 UI (`HomeScreen`) & Notification Wireframe

```text
+-------------------------------------------------------+
|  OmniPilot                         [ * Connected ]    |
|  v1.0.0 (github)                                      |
+-------------------------------------------------------+
|  CONNECTION                                           |
|  +-----------------------------------------------+    |
|  | wss://pilot.example.com/?code=K9M4-P2X7 [Paste]|   |
|  +-----------------------------------------------+    |
|  [ ] Allow insecure ws:// (VPS IP / local testing)    |
|                                                       |
|  [  Disconnect  ]              [ Pause Control ]      |
+-------------------------------------------------------+
|  PERMISSIONS STATUS                                   |
|  (*) Accessibility Service        [ Active / Grant ]  |
|      -> If off on Android 13+: [Restricted Settings]  |
|  (*) Screen & Internal Audio      [ Ready / Grant ]   |
|  (*) File Access (github/play)    [ Granted / Manage ]|
|  (*) Persistent Notification      [ Granted / Grant ] |
|  (*) OmniPilot Keyboard (Optional)[ Enable/Select ]   |
+-------------------------------------------------------+
|  SAFETY & AGENT LOG                                   |
|  [x] Confirm sensitive actions (file writes)          |
|  [ ] Include non-interactive layout nodes             |
|                                                       |
|  Recent Commands                                      |
|  18:05:01  screenshot                          [OK]   |
|  18:05:04  click                               [OK]   |
|  18:05:07  key (CTRL+W)                        [OK]   |
+-------------------------------------------------------+
```

- **Foreground Notification Titles (`PilotForegroundService.kt`):** `OmniPilot Active — Connected to <host>`, `OmniPilot Paused`, `OmniPilot Reconnecting...`, `OmniPilot Connecting...`, `OmniPilot Standby` with `[ Pause / Resume ]` and `[ Disconnect ]` actions.
- **Android 13+ Guide (`RestrictedSettingsSheet.kt`):** Direct deep-links to `ACTION_APPLICATION_DETAILS_SETTINGS` ("Allow restricted settings") and `ACTION_ACCESSIBILITY_SETTINGS`.

---

## 9. Browser Extension (`extension/` — OmniPilot Browser Bridge)

### 9.1 Manifest V3 Architecture & Pairing (`src/protocol.js`, `src/background.js`)
- **Manifest V3 (`manifest.json`):** `background.service_worker` (`src/background.js`, `"type": "module"`), `content_scripts` (`src/content.js`, `<all_urls>`, `document_idle`, `all_frames: false`), permissions `tabs`, `activeTab`, `scripting`, `storage`, `alarms`, `clipboardRead`, `clipboardWrite`. Zero npm runtime deps (`extension/package.json` forbidden by CI).
- **WebCrypto HMAC & Reconnect State:** `src/protocol.js` mirrors `cli/src/protocol/schema.js` (`parseSmartUrl`, `signAuthChallenge`, `deriveSessionSecret`, `encodeBinaryFrame`/`decodeBinaryFrame`, `512 KiB` chunks). `background.js` persists `connectUrl`, `deviceId`, `sessionToken`, `sessionEndpoint`, and toggle settings in `chrome.storage.local`, keeps MV3 worker alive via `chrome.alarms` (`omnipilot-keepalive`), and updates toolbar badge (`OFF`, `...`, `ON`, `PAUSED`).
- **Safety Toggles & Kill-Switch (`popup/popup.html`):**
  - `allowInsecureWs` (default `false`): Explicitly permits local/VPS `ws://`.
  - `confirmSensitive` (default `true`): Opens popup approval card / fallback popup window (`25s` timeout) before `browser eval`.
  - `allowEval` (default `false`): Must be toggled ON in popup for `browser eval --script` to execute.
  - `includeAllNodes` (default `false`): Includes non-interactive DOM/text nodes in `ui_tree`.
  - **Pause Control / Resume Control** & **Disconnect**: Immediate popup kill-switch (`ERR_PAUSED_BY_USER`).

### 9.2 Screenshots, DOM UI Tree, Input & Explicit Boundaries (`src/content.js`, `src/background.js`)
- **HiDPI-Normalized Screenshots:** `captureVisibleTab` PNGs are decoded (`createImageBitmap`) and scaled via `OffscreenCanvas` back to CSS viewport pixels (`window.innerWidth x window.innerHeight`) when `devicePixelRatio != 1`, aligning PNG pixel coordinates 1:1 with `getBoundingClientRect()` coordinates (`captureMethod: "browser"`). Accepts `--method auto` or `browser` only (rejects `desktop`, `accessibility`, `projection`, and `webview` with `ERR_INVALID_PAYLOAD`).
- **DOM & Shadow DOM Inspection (`ui_tree`):** Walks visible top-level DOM elements and open `shadowRoot` trees (`all_frames: false`, so cross-origin iframes are excluded).
- **Input & Tab Controls:**
  - Dispatches synthetic DOM pointer/mouse/wheel/touch/keyboard events (`tap`, `click`, `move`, `scroll`, `long_press`, `swipe`, `pinch`, `gesture`, `multi_tap`, `joystick`, `two_finger_swipe`, `rotate`, `combo`, `type`, `key`). Note synthetic page events carry `isTrusted: false`.
  - `key`/`hotkey` intercepts browser shortcuts (`CTRL/META+W/T/R`, `CTRL/META+SHIFT+R`, `F5`, `ALT+LEFT/RIGHT`, `BACK`, `CTRL+TAB`, `CTRL+SHIFT+TAB`, `CTRL/META+1..9`) natively via `chrome.tabs`/`chrome.windows`.
  - `windows list` / `windows focus` list and focus open browser tabs; `browser <tabs|new-tab|close-tab|back|forward|reload|eval>` provides direct tab & navigation control; `launch` activates matching open tabs or opens URLs.
- **Explicit Boundaries:**
  - Privileged pages (`chrome://`, `chrome-extension://`, `edge://`, `brave://`, `opera://`, `vivaldi://`, `about:`, `devtools://`, `view-source:`, Chrome Web Store, Edge Add-ons) return `ERR_UNSUPPORTED`.
  - `open_url` rejects `javascript:`, `vbscript:`, `data:` (`ERR_USER_DENIED`).
  - `files.*`, `audio`, and `shell` return `ERR_UNSUPPORTED`.
  - Pages with strict CSP policies rejecting `new AsyncFunction` inside `browser eval` return `ERR_UNSUPPORTED`.

---

## 10. GitHub Actions CI/CD Workflows (`.github/workflows/`)

### `ci.yml` (`push` on `main`/`feat/**`/`fix/**`/`docs/**` and `pull_request`)
1. **`cli-test` (`ubuntu-latest`, Node.js Latest LTS `lts/*`):**
   - Verifies empty `dependencies` in `cli/package.json`, absence of `extension/package.json` and `node_modules/`, and zero `.py` files.
   - Validates `extension/manifest.json` (`manifest_version === 3`, `background.type === "module"`, icon paths).
   - Runs `node --check` on every `.js` file across `cli/` and `extension/`, runs `cli/test/*.test.js` and `extension/test/*.test.js` via `node --test`, and smoke-checks `--help` / `--version`.
2. **`desktop-check` (`ubuntu-latest`, `windows-latest`, `macos-latest`, Go `1.24`):**
   - Verifies zero `require` directives in `desktop/go.mod`, runs `go vet ./...`, `go test ./...`, and `go build ./cmd/omnipilot-agent`.
3. **`android-check` (`ubuntu-latest`, JDK 17, Gradle 8.10.2):**
   - Verifies `android/app/src/main/` and `android/app/src/play/` omit `MANAGE_EXTERNAL_STORAGE`.
   - Configures the persistent CI debug keystore (`ANDROID_DEBUG_KEYSTORE_BASE64`, `DEBUG_KEYSTORE_PASSWORD`, `DEBUG_KEY_ALIAS`, `DEBUG_KEY_PASSWORD`) when available so CI debug APKs share a stable certificate across builds (falling back to default debug keystore on fork PRs).
   - Runs `gradle :app:lintGithubDebug :app:lintPlayDebug :app:testGithubDebugUnitTest :app:testPlayDebugUnitTest :app:assembleGithubDebug :app:assemblePlayDebug --no-daemon`, verifies the signed APK via `apksigner`, and uploads `app-github-debug` (`app-github-debug.apk`).

### `release.yml` (Tag `v*`)
1. **`verify`:** Runs CLI + Extension verification (Node.js Latest LTS `lts/*`), `play`/`main` manifest check, and Android lint/unit tests (`lintGithubDebug`, `lintPlayDebug`, `testGithubDebugUnitTest`, `testPlayDebugUnitTest`).
2. **`build-desktop` (needs `verify`):** Builds and uploads 5 desktop targets (`-trimpath -ldflags="-s -w"`):
   - `omnipilot-agent-windows-amd64.exe` (`windows-latest`, `CGO_ENABLED=0`)
   - `omnipilot-agent-linux-amd64` (`ubuntu-latest`, `CGO_ENABLED=0`)
   - `omnipilot-agent-linux-arm64` (`ubuntu-latest`, `CGO_ENABLED=0`)
   - `omnipilot-agent-darwin-arm64` (`macos-latest`, `CGO_ENABLED=1`)
   - `omnipilot-agent-darwin-amd64` (`macos-latest`, `CGO_ENABLED=1`)
3. **`build-and-release` (needs `verify`, `build-desktop`):**
   - Requires and validates release signing secrets (`ANDROID_KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`), builds `:app:assembleGithubRelease` (`.apk`) and `:app:bundlePlayRelease` (`.aab`), verifies the release APK signature via `apksigner`, downloads all 5 desktop binaries, packages `omnipilot-cli-<tag>.tar.gz` and `omnipilot-browser-extension-<tag>.zip` (excluding `test/`), computes `SHA256SUMS.txt`, and publishes all 10 artifacts via `gh release create`.

---

## 11. Milestone Status (`v1.0.0`) & Post-v1.0.0 Roadmap

### Implemented in `v1.0.0`
- **CLI (`cli/`):** Pure Node.js ESM multi-device server (`serve`, `pair`, `devices`, `status`, `stop`) and 29 remote CLI commands/shorthands (`34` CLI commands total mapping to `29` wire `DEVICE_COMMANDS` and `17` error codes across `5` `SUPPORTED_PLATFORMS`).
- **Browser Extension (`extension/`):** Zero-dependency Chromium Manifest V3 extension (`OmniPilot Browser Bridge`) with DOM + Shadow DOM coordinate mapping, `OffscreenCanvas` HiDPI viewport normalization, synthetic pointer/keyboard/multi-touch dispatch, native `chrome.tabs` navigation & `windows`/`browser` controls, opt-in `allowEval` + popup approval card, and Pause/Disconnect controls.
- **Desktop (`desktop/`):** Pure Go `1.24` companion agents implementing native Win32/COM, Linux X11/Wayland/AT-SPI2, and macOS CGo/Apple framework automation, human motion/timing (`desktop/internal/human/motion.go`), concurrent joystick button scheduling (`joystick_scheduler.go`), root-jailed files, gated shell (`--allow-shell`), and instant mid-command pause cancellation (`Gate.PauseChan()`).
- **Android Core (`android/`):** Kotlin Jetpack Compose app with `AccessibilityService`, optional `OmniPilotImeService` (`InputMethodService`), `MediaProjection` + `AudioPlaybackCapture`, and `github`/`play` storage flavor separation.
- **CI/CD (`.github/workflows/`):** Automated 5-platform verification and `v*` release packaging across CLI, Browser Extension, Desktop (5 targets), and Android (`.apk` + `.aab`).
- **Agent Skill & Multi-File Docs (`.agents/skills/omnipilot/`, `docs/`):** `agentskills.io`-compliant `SKILL.md` + `references/` (zero `.py` files) alongside dedicated guides for Getting Started, AI Agents, CLI Reference, Android, Desktop/Browser, and Troubleshooting/Security.

### Post-v1.0.0 Roadmap (Not Yet Implemented)
- Cross-origin iframe UI/input coordination (`all_frames` frame bridge) and Firefox / Safari WebExtension distribution for `extension/`.
- Optional npm registry publishing / Homebrew tap packaging alongside GitHub Release archives.
- Native Linux X11/Wayland input/AT-SPI2 integration and global hotkey listener without external desktop CLI tool dependencies.
- Maintainer hardware-signed store releases (Google Play Console / Chrome Web Store) and multi-device E2E lab harness.
