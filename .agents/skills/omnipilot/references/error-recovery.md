# OmniPilot Error Recovery Playbook

Always parse `error.code` from `--json` output (`{ "ok": false, "error": { "code": "...", "message": "..." } }`) and follow the exact recovery action below.

| Error Code | Meaning | Agent Recovery Action |
| :--- | :--- | :--- |
| **`ERR_PAUSED_BY_USER`** | User pressed Pause on Android notification/UI, Browser popup, or Desktop (`p` / `Ctrl+Alt+P`). | **Stop immediately.** Inform the user that remote control is paused and wait until they tap **Resume** (or press `p` / `Ctrl+Alt+P`). Do not retry in a tight loop. |
| **`ERR_USER_DENIED`** | User clicked Deny on approval prompt, `shell` called without `--allow-shell`, `eval` called with eval toggle OFF, or blocked URL scheme (`javascript:`, `vbscript:`, `data:`). | Do **not** circumvent. For `eval`/`shell`, ask the user if they want to opt in, or fall back to standard `ui-tree` + `tap`/`click`/`type` actions. For blocked URLs, use valid `http://` or `https://` URLs. |
| **`ERR_ACCESSIBILITY_DISABLED`** | Android Accessibility Service is OFF while running native UI, input, or API 30+ screenshot commands. | Ask the user to enable **OmniPilot Automation Bridge** in Android Accessibility settings (using Android 13+ **Allow restricted settings** if sideloaded). |
| **`ERR_MEDIA_PROJECTION_REQUIRED`** | Android `< API 30` native screenshot, `--method projection`, or internal audio capture without active `MediaProjection` grant. | For Android 11+ screenshots use `--method auto`/`accessibility`; otherwise ask the user to tap **Grant** on **Screen & Internal Audio** in the OmniPilot app. |
| **`ERR_STORAGE_PERMISSION`** | Android storage grant missing (`github` All Files or `play` SAF folder) or Desktop path escapes `--root-dir` / dangling symlink. | Ask the user to grant storage in the Android app, or fix the path to stay cleanly inside the Desktop `--root-dir` root jail without `..` or escaping symlinks. |
| **`ERR_TARGET_NOT_FOUND`** | `--target` did not match a connected device, or `--tab-id` / window ID does not exist. | Run `omnic devices --json` (or `omnic browser tabs --json` / `omnic windows list --json`) to refresh valid IDs before retrying. |
| **`ERR_AMBIGUOUS_TARGET`** | Multiple devices connected without `--target`, or `--target` matched more than one device. | Run `omnic devices --json` and pass an exact `--target <deviceId>` (or unique platform/name). |
| **`ERR_DEVICE_OFFLINE`** | No companion target is currently authenticated to `serve`. | Run `omnic status --json`; ask the user to open OmniPilot on their device/browser and tap **Connect** (issue `omnic pair --json` if a new pairing code is needed). |
| **`ERR_DAEMON_NOT_RUNNING`** | Local `omnipilot serve` daemon is not running. | Start `omnic serve --daemon --idle-timeout 3600 --json` and give the pairing URL to the user if no device is connected yet. |
| **`ERR_UNSUPPORTED`** | Command or flag is unsupported on the target platform (e.g., `windows`/`browser`/`shell` on Android, `files`/`audio`/`shell` on Browser, `chrome://` pages in Extension, or CSP-blocked `eval`). | Check `omnic device-info --target <dev> --json` capabilities and switch to a supported command or target. Never attempt to bypass restricted browser schemes. |
| **`ERR_INVALID_PAYLOAD`** | Bad CLI flags, out-of-range coordinates, invalid `--method`, or non-HTTP(S) `open-url` URL on Android. | Fix the parameter syntax/bounds (for example, `http://` or `https://` URLs only; coordinates in `0..100000`) and retry. |
| **`ERR_TIMEOUT`** | Device or IPC did not respond within `--timeout`. | Check target connectivity with `omnic devices --json`, increase `--timeout <ms>` for slow pages/large files, and retry once. |
| **`ERR_AUDIO_BLOCKED_BY_APP`** | Target Android app opts out of `AudioPlaybackCapture` / DRM or desktop loopback device is missing. | Inform the user; on Android/macOS, `--source mic` or a virtual loopback device (macOS BlackHole/Soundflower) may be required. |

## CAPTCHA / Anti-Bot Checkpoints

If a screenshot or `ui-tree` shows a CAPTCHA, Turnstile, reCAPTCHA, hCaptcha, or "verify you are human" challenge:
1. **Stop automation immediately.**
2. Report the URL/screen to the user and ask them to complete the check directly on their device or browser.
3. Resume only after the user confirms completion.
