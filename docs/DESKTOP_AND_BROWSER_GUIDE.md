# Desktop (`omnipilot-agent`) & Browser Extension (`extension/`) Guide

---

## 1. Desktop Companion Agent (`desktop/` — `omnipilot-agent` v1.0.2)

Built purely with Go `1.24` stdlib and native OS frameworks/syscalls (zero external `require` entries in `desktop/go.mod`).

### CLI Flags

```text
omnipilot-agent --url "<ws_or_wss_url>" [options]
```

| Flag | Default | Purpose |
| :--- | :--- | :--- |
| `--url <url>` | *(or arg 0)* | Smart connect URL printed by `omnipilot serve` or `omnipilot pair` |
| `--allow-insecure-ws` | `false` | Required opt-in to allow cleartext `ws://` connections |
| `--allow-shell` | `false` | Required opt-in to enable `omnic shell --cmd ...` |
| `--confirm-sensitive` | `true` | Require native OS approval dialog (`25s` timeout) before `files.write` and `shell` |
| `--include-all` | `false` | Include non-interactive container nodes in UI tree dumps |
| `--root-dir <path>` | User home | Root directory jail for `files` commands (`ls`, `read`, `write`, `mkdir`) |
| `--name <name>` | Hostname | Custom device display name reported in `devices` |
| `--state-dir <path>` | `~/.omnipilot` | Directory storing `agent_device_id` (`0600`) |
| `--version` | — | Print `omnipilot-agent v1.0.2 (<platform>)` and exit |

### Kill-Switches & Hotkeys
- **Interactive Terminal (Windows, Linux, macOS):** Type `p` + Enter to Pause/Resume (`ERR_PAUSED_BY_USER`), `q` + Enter (or `Ctrl+C` / `SIGTERM`) to Disconnect.
- **Global OS Hotkeys:**
  - **Windows (`RegisterHotKey`):** `Ctrl+Alt+P` (Pause/Resume), `Ctrl+Alt+Q` (Disconnect).
  - **macOS (`CGEventTap`):** `Ctrl+Option+P` (Pause/Resume), `Ctrl+Option+Q` (Disconnect).
  - **Linux:** Uses terminal listener (`p`/`q`) and `SIGINT`/`SIGTERM`.

### OS Capabilities & Prerequisites

- **Desktop Superfast Loop (`internal/agent/superfast.go`):** Supports `observe` (with `compact`, `interactiveOnly`, `diff`, `format: "json"|"text"|"dense"`, `screenshot: "thumb"|"full"`), semantic selectors (`text`, `contentDesc`, `resourceId`, `className`, `ref`, `nth`), `wait_for`, `workflow` (up to `50` steps, pause-aware, `actionId` replay), `draw` (batched native strokes with gesture-to-swipe fallback and accurate dispatch error tracking), `region_hash` (fast strided SHA-1 crop sampling + mean luminance), `fill_form` (sequential focus-verified form fill + validated `submitSelector`), `action_status` (bounded LRU+TTL cache storing successes and failures), `screen_keep_awake` (software lease), `returnObserve` on input/launch/open_url commands, and stdlib `screenshot` transforms (`--max-width`, `--quality`, `--format jpeg`, `--crop`, `--frames` series fallback). `highlight` honestly returns `ERR_UNSUPPORTED` on headless Desktop builds.

#### Windows (`CGO_ENABLED=0`)
- Works out of the box using built-in Win32 & COM DLLs (Per-Monitor DPI v2 aware):
  - **Screenshots:** GDI `BitBlt` -> PNG (`captureMethod: "desktop"`).
  - **UI Tree:** COM UI Automation (`uia_windows.go`) with `EnumChildWindows` fallback.
  - **Input:** `SendInput` mouse/UTF-16 keyboard/virtual keys + `InjectTouchInput` (`pinch`, `multi-tap`, concurrent `joystick`, with `Ctrl+MouseWheel` / cursor fallback).
  - **Windows & Shell:** `EnumWindows` / `SetForegroundWindow`; default shell `powershell.exe` (or `--shell cmd`).
  - **Audio:** WASAPI loopback (`--source internal`) & `waveIn` (`--source mic`) -> 44.1 kHz mono PCM16 WAV.
  - **Dialogs:** `MessageBoxW` (`MB_YESNO | MB_TOPMOST`).

#### Linux (`CGO_ENABLED=0`)
- Supports both **X11** and **Wayland** via standard desktop CLI tools when installed:
  - **Screenshots:** Wayland (`grim`, `gnome-screenshot`, `spectacle`); X11 (`scrot`, `import`, `maim`, `gnome-screenshot`, `spectacle`).
  - **UI Tree:** AT-SPI2 via `gdbus`, Sway (`swaymsg`), Hyprland (`hyprctl`), X11 (`xwininfo`/`wmctrl`).
  - **Input:** X11 (`xdotool`) / Wayland (`ydotool`, `wtype`); `Ctrl+ScrollWheel` pinch; synchronized cursor fallback for `joystick` buttons.
  - **Clipboard & Windows:** `wl-copy`/`wl-paste` or `xclip`/`xsel`; `wmctrl`/`xdotool`/`swaymsg`/`hyprctl`.
  - **Audio:** `pactl` monitor + `parec` / `pw-record` / `ffmpeg` (`internal`), plus `arecord` (`mic`).
  - **Dialogs & Shell:** `zenity` / `kdialog` / `yad`; default shell `sh`.

#### macOS (`CGO_ENABLED=1` for Native Frameworks)
- Prebuilt GitHub Release binaries (`omnipilot-agent-darwin-arm64`, `omnipilot-agent-darwin-amd64`) are compiled with `CGO_ENABLED=1`.
- **Permissions required in System Settings -> Privacy & Security:**
  - **Accessibility** (`CGEvent` mouse/keyboard input, `AXUIElement` UI trees & window focus, `CGEventTap` global hotkeys)
  - **Screen Recording** (`/usr/sbin/screencapture -x -t png`)
  - **Microphone** (CoreAudio `AudioQueue` `--source mic` capture)
- **Internal Playback Audio (`--source internal`):** Requires a virtual loopback audio driver (BlackHole, Soundflower, or Loopback) + `ffmpeg` (`avfoundation`).
- **Dialogs & Shell:** `osascript` `display dialog`; default shell `zsh`.

---

## 2. Chromium Browser Extension (`extension/` — OmniPilot Browser Bridge)

Zero-dependency Manifest V3 extension (`platform: "browser"`, `v1.0.2`) supporting **Chrome, Edge, Brave, Opera, and Vivaldi**.

### Installation & Connection
1. Clone the repo (`extension/`) or unzip `omnipilot-browser-extension-v1.0.2.zip`.
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `extension/` directory.
3. Click the **OmniPilot Browser Bridge** toolbar icon, paste the smart URL (`ws://.../?code=...` or `wss://.../?code=...`), check **Allow insecure ws://** if using `ws://`, and click **Connect**.
   - Toolbar badge states: `OFF` (disconnected), `...` (connecting/auth), `ON` (connected), `PAUSED` (kill-switch active).

### Popup Controls & Safety Toggles (Dark & Light Themes)
The Manifest V3 popup (`extension/popup/`) supports automatic **dark & light themes** with debounced keystroke persistence so typing URLs never triggers redundant storage writes:
- **Pause Control / Resume Control & Disconnect:** Instant kill-switch (`ERR_PAUSED_BY_USER`).
- **Allow insecure ws://** (default **OFF**): Permits plaintext `ws://` for local or direct-IP testing.
- **Confirm sensitive actions** (default **ON**): Displays an **Allow / Deny** approval card (25s timeout) before `browser eval`.
- **Allow remote page JS (eval)** (default **OFF**): Required opt-in to permit `omnic browser eval --script`.
- **Include non-interactive DOM nodes** (default **OFF**): Includes static text/layout nodes in `ui-tree`.

### Screenshots, DOM Tree, Shortcuts & Explicit Limits
- **HiDPI-Normalized Screenshots (`captureMethod: "browser"`):** Accepts `--method auto` or `browser` only (rejects `desktop`, `accessibility`, `projection`, and `webview` with `ERR_INVALID_PAYLOAD`). Captures the visible tab via `chrome.tabs.captureVisibleTab` and scales via `OffscreenCanvas` back to CSS viewport dimensions (`window.innerWidth x window.innerHeight`) when `devicePixelRatio != 1`, aligning PNG pixels 1:1 with DOM `getBoundingClientRect()`.
- **Open Shadow DOM & Fast Loop (`observe`, `wait_for`, `workflow`, `action_status`, `draw`, `region_hash`, `fill_form`, `highlight`):** `content.js` inspects top-level DOM elements and open `shadowRoot` trees (`all_frames: false`, so cross-origin iframes are excluded), powers event-driven `MutationObserver` `wait_for` (aborts immediately on Pause), resolves semantic selectors & cached refs (`ERR_AMBIGUOUS_TARGET` with `details.candidates`, `ERR_TARGET_NOT_FOUND` on stale refs), dispatches batched canvas/DOM `draw` strokes, computes fast canvas-pixel or DOM `region_hash` values, renders click-through `highlight` rings, verifies `fill_form` submit results, and supports `observe` diffs plus `OffscreenCanvas` screenshot `maxWidth`/`crop`/`format: "jpeg"` transforms. `screen_keep_awake` reports `supported: false` (browsers cannot control OS screen timeout).
- **Native Tab Shortcuts (`key` / `hotkey`):** `CTRL/META+W/T/R`, `CTRL/META+SHIFT+R`, `F5`, `ALT+LEFT/RIGHT`, `BACK`, `CTRL+TAB`, `CTRL+SHIFT+TAB`, and `CTRL/META+1..9` execute natively via `chrome.tabs` / `chrome.windows`. Page-level DOM events dispatched by `content.js` are synthetic (`isTrusted: false`).
- **Boundaries (`ERR_UNSUPPORTED` / `ERR_USER_DENIED`):**
  - Privileged pages (`chrome://`, `chrome-extension://`, `edge://`, `brave://`, `opera://`, `vivaldi://`, `about:`, `devtools://`, `view-source:`, Chrome Web Store, Edge Add-ons) return `ERR_UNSUPPORTED`.
  - `open_url` rejects `javascript:`, `vbscript:`, and `data:` with `ERR_USER_DENIED`.
  - Pages with strict CSP rejecting `new AsyncFunction` return `ERR_UNSUPPORTED` for `browser eval`.
  - `files`, `audio`, and `shell` return `ERR_UNSUPPORTED`.
