# OmniPilot Error Recovery Playbook

Always parse `error.code` from CLI `--json` output (`{ "ok": false, "error": { "code": "...", "message": "...", "details": ... } }`) or MCP `structuredContent.error` (`isError: true`).

| Error Code | Meaning | Exact Recovery Action |
| :--- | :--- | :--- |
| **`ERR_PAUSED_BY_USER`** | User pressed Pause on Android notification/UI, Browser popup, or Desktop (`p` / `Ctrl+Alt+P`). | **Stop immediately.** Tell the user remote control is paused and wait until they Resume. Do not poll/retry actions. |
| **`ERR_USER_DENIED`** | User denied confirmation prompt, `shell` called without `--allow-shell`, `eval` called with `allowEval: false`, or blocked URL scheme (`javascript:`, `vbscript:`, `data:`). | Do **not** circumvent. Ask the user if they want to opt in, or fall back to standard UI/DOM actions. For URLs, use `http://` or `https://` only. |
| **`ERR_AMBIGUOUS_TARGET`** | Multiple connected devices without `target`, **or** semantic selector matched >1 UI element without `nth`/`ref`. | For devices: run `omni_devices` / `omnic devices --json` and pass exact `deviceId`. For selectors: inspect `details.candidates` and retry with `selector.ref` or `selector.nth`. |
| **`ERR_TARGET_NOT_FOUND`** | `target` device, `tabId`, window ID, macro name, or selector did not match. | Refresh state with `omni_observe` / `omni_devices` / `omnic browser tabs --json` / `omnic windows list --json` / `omnic workflow --list-macros --json`. |
| **`ERR_TIMEOUT`** | Device, IPC, or `wait_for` did not complete before timeout. | If an `actionId` was used: **call `omni_action_status` / `omnic action-status --action-id <id>` FIRST.** If `status === "unknown"`, **do NOT blind-retry** mutating actions — call `omni_observe` to inspect whether it landed. Only increase timeout for read-only/large transfers. |
| **`ERR_ACCESSIBILITY_DISABLED`** | Android Accessibility Service is OFF. | Ask the user to enable **OmniPilot Automation Bridge** in Android Accessibility settings (using Android 13+ **Allow restricted settings** if sideloaded). |
| **`ERR_MEDIA_PROJECTION_REQUIRED`** | Android `< API 30` screenshot, `--method projection`, or internal audio capture without active `MediaProjection` grant. | Use `--method auto`/`accessibility` on Android 11+; otherwise ask the user to tap **Grant** on **Screen & Internal Audio** in the OmniPilot app. |
| **`ERR_STORAGE_PERMISSION`** | Android storage grant missing (`github` All Files or `play` SAF) or Desktop path escapes `--root-dir`. | Ask the user to grant storage on Android, or keep paths cleanly inside Desktop `--root-dir` without `..` or escaping symlinks. |
| **`ERR_DEVICE_OFFLINE`** | No companion device is currently authenticated to `serve`. | Check `omni_status` / `omnic status --json`; ask the user to tap **Connect** (issue `omnic pair --json` if a fresh pairing code is needed). |
| **`ERR_DAEMON_NOT_RUNNING`** | Local `omnipilot serve` daemon is not running. | Start `omnic serve --daemon --idle-timeout 3600 --json` and share the pairing URL if no device is paired yet. |
| **`ERR_UNSUPPORTED`** | Command/flag unsupported on target platform (`windows`/`browser`/`shell` on Android, `files`/`audio`/`shell` on Browser, `highlight` on headless Desktop, `chrome://` pages in Extension, CSP-blocked `eval`). | Check `omni_device_info` / `omnic device-info --json` capabilities and switch to a supported command or target. |
| **`ERR_INVALID_PAYLOAD`** | Bad flags/args, invalid selector, malformed OmniScript/draw op, out-of-range coords, bad macro name (path traversal), or non-HTTP(S) URL. | Fix argument syntax/bounds (`omnic script --lint` / `omnic draw --dry-run`; `x,y` in `0..100000`; macro names `^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`) and retry. |
| **`ERR_AUDIO_BLOCKED_BY_APP`** | App opts out of `AudioPlaybackCapture` / DRM or desktop loopback device is missing. | Inform the user; `--source mic` or a virtual loopback device (e.g. BlackHole/Soundflower on macOS) may be needed. |

## MCP Protocol Errors (JSON-RPC)
- `-32700` Parse error: ensure each stdin line is valid single-line UTF-8 JSON.
- `-32601` Method not found: server supports `initialize`, `notifications/initialized`, `notifications/cancelled`, `ping`, `tools/list`, `tools/call`.
- `-32602` Invalid params: check `tools/list` for exact tool name.

## Anti-Stale-Ref & Replay Safety
- **Prefer semantic selectors** over cached `ref`s (`e1..eN`) after screen transitions or `BACK` presses; if `ERR_TARGET_NOT_FOUND` fires on a stale ref, call `omni_observe` (`format:"dense"`) once to rebind.
- Use `checkpoint` / `diff_since` / `assert_changed` (or `expectHash`) in OmniScript / `omni_region` so loops halt immediately if the screen stops changing.

## CAPTCHA / Anti-Bot Checkpoints (Mandatory Stop)

If `observe` or `screenshot` shows a CAPTCHA, Cloudflare Turnstile, reCAPTCHA, hCaptcha, or "verify you are human" gate:
1. **Stop automation immediately.**
2. Report the URL/screen and ask the user to complete verification directly on their device or browser.
3. Resume only after explicit user confirmation.
