# Troubleshooting, Error Codes & Security Model

---

## 1. OmniPilot Security Architecture

- **Localhost-First Daemon:** `omnic serve` binds to `127.0.0.1:8765` by default. Public/VPS exposure requires explicit `--host 0.0.0.0` (recommended behind a TLS `wss://` Caddy/Nginx reverse proxy). Plaintext `ws://` is rejected by default on Android, Desktop (`--allow-insecure-ws`), and Browser Extension (**Allow insecure ws://**).
- **Zero-Plaintext-Reuse Pairing & Session Rotation:**
  1. Clients strip `?code=XXXX-XXXX` from the WebSocket upgrade URL and normalize `/` to `/ws`.
  2. Server sends a 32-byte random `nonce` + `serverTs` (`5s` auth window, `15s` clock-drift bound).
  3. Client signs `"${nonce}:${deviceId}:${serverTs}"` with `HMAC-SHA256`, verified via `crypto.timingSafeEqual` with replay protection (`2048` recent nonces) and exponential rate-limit backoff (up to `30s` after `>= 3` failures).
  4. On success, the single-use `XXXX-XXXX` code is deleted immediately and rotated to a 256-bit `sessionToken` (`SHA256(sessionToken)` used for reconnects).
- **0600 Local IPC Socket:** CLI commands talk to `omnipilot serve` over `~/.omnipilot/ipc.sock` (`0600`, or `127.0.0.1` TCP fallback) guarded by a per-run random `ipcToken`.
- **Gated High-Risk Surfaces & Jail Boundaries:**
  - **Desktop `shell`:** Disabled by default (`--allow-shell` required) and gated by native confirmation unless `--confirm-sensitive=false`.
  - **Desktop `files`:** Strictly jailed inside `--root-dir`; resolves path segments and parent symlinks to block `..` traversal and escaping or dangling symlinks.
  - **Browser `eval`:** Disabled by default in the Browser Extension (`allowEval: false`) and gated by confirmation when `confirmSensitive` is `true`.
  - **Android `open-url`:** Restricts URLs to `http://` and `https://`, blocking `file://`, `content://`, `intent://`, `javascript:`, `vbscript:`, and `data:`.
- **Anti-Bot / CAPTCHA Policy:** OmniPilot never implements CAPTCHA solving or anti-bot bypass.

---

## 2. Complete Error Code Reference & Troubleshooting

All 17 protocol error codes defined in `cli/src/protocol/schema.js`:

| Error Code | Root Cause | How to Fix |
| :--- | :--- | :--- |
| **`ERR_AUTH_FAILED`** | Invalid/already-used pairing code, clock drift `>15s`, stale session token, or bad IPC token. | Run `omnic pair` for a fresh single-use URL and reconnect. Check system clock sync on VPS/client. |
| **`ERR_DEVICE_OFFLINE`** | No companion target is connected to `omnic serve`. | Open the Android app, Desktop agent, or Browser Extension and connect. Check `omnic status --json`. |
| **`ERR_DEVICE_BUSY`** | Daemon reached `maxDevices = 32` concurrent sessions. | Disconnect an idle device or restart `omnic serve`. |
| **`ERR_TARGET_NOT_FOUND`** | `--target` did not match any connected device, or `--tab-id`/window `--id` does not exist. | Run `omnic devices --json`, `omnic browser tabs --json`, or `omnic windows list --json` to get valid IDs. |
| **`ERR_AMBIGUOUS_TARGET`** | Multiple devices connected without `--target`, `--target` matched multiple devices, **or** semantic selector matched `>1` UI element without `--nth`/`--ref`. | For devices: pass a unique `--target <deviceId>` (or unique platform/name). For selectors: inspect `details.candidates` and retry with `--ref` or `--nth` (`selector.ref` / `selector.nth`). |
| **`ERR_PAUSED_BY_USER`** | User activated Pause on Android, Browser Extension, or Desktop. | Wait for the user to click **Resume** (or press `p` / `Ctrl+Alt+P`). |
| **`ERR_USER_DENIED`** | User declined confirmation, `shell` called without `--allow-shell`, `eval` called with eval disabled, or blocked URL scheme (`javascript:`, `vbscript:`, `data:`). | Enable the opt-in flag/toggle if intended (and approve the prompt), or use safe `http://`/`https://` URLs and standard UI actions. |
| **`ERR_ACCESSIBILITY_DISABLED`** | Android Accessibility Service is OFF while running native UI/input/capture commands. | Enable **OmniPilot Automation Bridge** in Android Accessibility settings (unlock Android 13+ **Restricted settings** first). |
| **`ERR_MEDIA_PROJECTION_REQUIRED`** | Android `< API 30` screenshot, `--method projection`, or `audio --source internal` missing `MediaProjection` grant. | Tap **Grant** on **Screen & Internal Audio** in OmniPilot Android, or use Android 11+ `--method auto` / `accessibility`. |
| **`ERR_AUDIO_BLOCKED_BY_APP`** | Android app blocks `AudioPlaybackCapture` / DRM, mic permission missing, or macOS lacks virtual loopback device. | Use `--source mic` (grant Microphone permission), or install BlackHole/Soundflower on macOS for internal capture. |
| **`ERR_STORAGE_PERMISSION`** | Android storage permission missing (`github` All Files / `play` SAF) or Desktop path violates `--root-dir`. | Grant file access in the Android app, or keep Desktop paths inside `--root-dir` without `..` or escaping symlinks. |
| **`ERR_INVALID_PAYLOAD`** | Bad CLI flags, out-of-range numeric bounds, malformed OmniScript/draw ops, invalid `--method` for OS, or non-HTTP(S) `open-url` scheme on Android. | Run `omnic <cmd> --help` (or `omnic script --lint` / `omnic draw --dry-run`) to check required flags, ranges, and `http://`/`https://` URL requirements. |
| **`ERR_UNKNOWN_COMMAND`** | Unknown CLI/wire command name (e.g., `browser` sent to Desktop). | Run `omnic --help` for valid command names and target support. |
| **`ERR_UNSUPPORTED`** | Feature unsupported on target platform (e.g., `windows`/`browser`/`shell` on Android, `files`/`audio`/`shell` on Browser, `chrome://` pages in Extension, missing Linux helper tool). | Check `omnic device-info --json` `capabilities` and switch to a supported command or target. |
| **`ERR_TIMEOUT`** | Command or IPC exceeded `--timeout`. | Check connection latency (`omnic devices --json`) and pass a larger `--timeout <ms>`. |
| **`ERR_DAEMON_NOT_RUNNING`** | No active `omnipilot serve` daemon found at `~/.omnipilot`. | Run `omnic serve` or `omnic serve --daemon`. |
| **`ERR_INTERNAL`** | Unexpected runtime or OS driver error. | Inspect `~/.omnipilot/daemon.log`, Android Recent Commands log, or Desktop terminal output. |

---

## 3. Frequently Asked Questions (FAQ)

**Q: Do I need ADB, root, or Shizuku for Android?**
No. Native OS automation uses Android's public `AccessibilityService` + optional `InputMethodService` IME + `MediaProjection`.

**Q: Why is `omnic browser eval` failing with `ERR_USER_DENIED`?**
`eval` is disabled by default for safety. Enable **Allow remote page JS (eval)** in the Browser Extension popup, and approve the confirmation prompt if **Confirm sensitive actions** is ON.

**Q: Why can't I enable Accessibility Service on Android 13/14/15 after installing the APK?**
Android locks Accessibility for sideloaded APKs by default. Open **Settings -> Apps -> OmniPilot -> `⋮` (top-right) -> Allow restricted settings**, then enable **OmniPilot Automation Bridge**.
