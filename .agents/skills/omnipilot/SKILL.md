---
name: omnipilot
description: Remotely inspect screens/DOM trees and automate Android devices (Native OS), Windows/Linux/macOS desktops, and Chromium browsers using the omnipilot (omnic) CLI. Use when an AI agent needs to see a live screen, read UI element coordinates, tap/click/type/swipe/scroll, manage browser tabs or desktop windows, transfer files, or record audio across paired devices.
license: MIT
compatibility: Requires Node.js >= 20 with omnipilot (omnic) CLI installed and a running daemon paired with Android (dev.omnipilot.app), Desktop (omnipilot-agent), or Chromium Browser Bridge.
metadata:
  author: OmniPilot
  version: "1.0.0"
  homepage: https://github.com/Codeleafly/OmniPilot
---

# OmniPilot Remote Automation Skill

OmniPilot separates **Eyes & Hands** from agent reasoning across 5 platforms (`android`, `windows`, `linux`, `macos`, `browser`) over authenticated `ws://` / `wss://`.

## 1. Check Daemon & Connected Targets First

Before issuing any device action, verify the daemon and active targets:

```bash
omnic status --json
omnic devices --json
```

- If `ERR_DAEMON_NOT_RUNNING` is returned, start the daemon (or ask the user to start it and pair their device):
  ```bash
  omnic serve --daemon --idle-timeout 3600 --json
  ```
- To pair an additional device while `serve` is running:
  ```bash
  omnic pair --json
  ```
- When **more than one** target is connected, always pass `--target <deviceId|platform|name>` (for example `--target android`, `--target windows`, `--target macos`, `--target linux`, `--target browser`), otherwise commands fail with `ERR_AMBIGUOUS_TARGET`.

## 2. Fast Perceive -> Act -> Verify Loop (Skydive-Inspired)

Default to compact text observation and single-call action+observe loops so tasks finish in seconds with minimal round-trips:

| Situation | Best Tool |
|---|---|
| UI tree has labelled buttons/fields (settings, chats, forms, web apps) | `omnic observe --compact --format text` (or `--diff`) |
| Perform action AND immediately read updated screen | `omnic tap --text "Send" --speed fast --observe` |
| Multi-step flow (launch -> type -> tap -> wait) | `omnic workflow --steps-file ./steps.json --speed fast --json` |
| Wait for text/element/app transition | `omnic wait-for --text-contains "Done" --timeout-ms 30000` (zero screenshots!) |
| Screen changed continuously (watch mode) | `omnic observe --watch --interval-ms 250 --format text` |
| UI tree empty / Canvas / WebGL / Game / Animation / Final visual proof | `omnic screenshot --max-width 540 --format jpeg` or `--frames 6 --interval-ms 200 --contact-sheet` (or plain `omnic screenshot` for full PNG + paired JSON) |

1. **Fast Observe (Default, Zero PNG Overhead):**
   ```bash
   omnic observe --compact --format text --target android
   omnic observe --compact --diff --format text --target android
   ```
   Returns short stable refs (`[e1]`, `[e4]`, ...), labels, coordinates, `screenOn`, `keyguardLocked`, and `keepAwake`.
2. **Semantic Act + Instant Settle Observe:**
   ```bash
   omnic tap --text "Send" --speed fast --observe-diff --target android --json
   omnic type --into-desc "Message" --text "hello" --submit --observe --target android --json
   ```
   - Never guess coordinates when a selector (`--text`, `--content-desc`, `--resource-id`, `--ref`) works.
   - If multiple elements match without `--nth`, OmniPilot returns `ERR_AMBIGUOUS_TARGET` with candidates instead of tapping blindly.
   - On timeout when an `--action-id` was supplied, run `omnic action-status --action-id <id> --json` FIRST. **Never blind-retry `unknown` mutating actions!**
3. **Full Screenshot (Human Review & Visual/Game Tasks):**
   ```bash
   omnic screenshot --target android --out-dir ./screenshots_omniC --json
   omnic screenshot --max-width 540 --format jpeg --crop 0,200,1080,1400 --target android --json
   omnic screenshot --frames 6 --interval-ms 200 --contact-sheet --target android --json
   ```
4. **Screen Keep-Awake (Reversible Lease):**
   Connected sessions hold a temporary wake-lock lease (never modifies system `SCREEN_OFF_TIMEOUT`, never bypasses a secure lockscreen):
   ```bash
   omnic screen-keep-awake status --target android --json
   ```

## 3. Android Native OS Control

The Android app (`dev.omnipilot.app`) automates Android natively via `AccessibilityService`, optional `OmniPilotImeService` keyboard, and `MediaProjection`. For web links, `omnic open-url --url "https://..." --target android --json` opens the URL via Android's external browser (`http://` and `https://` only).

See [mobile-control.md](references/mobile-control.md) for Accessibility vs IME keyboard setup, storage flavors, and Android caveats.

## 4. Reliable Text Input & Key Combos

- Tap/focus the target input field first (check `editable: true` in UI JSON), then type:
  ```bash
  omnic type --text "hello world" --clear --submit --human --target android --json
  ```
- `--mode auto|paste|step`: Use `paste` for long strings/URLs (`--mode paste`); use `step --human` for realistic per-character typing (`42ms` default human cadence).
- Key chords & navigation (`up to 5 keys`, modifiers `CTRL`, `ALT`, `SHIFT`, `META`):
  ```bash
  omnic key --key HOME --target android --json
  omnic hotkey --keys CTRL+W --target browser --json
  ```
- On Android without `OmniPilot Keyboard` IME active, only global keys (`HOME`, `BACK`, `RECENTS`), media keys, `ENTER`/`ESCAPE`/`TAB`/`DPAD_*`/arrows, and `CTRL+A`/`CTRL+C`/`CTRL+V`/`CTRL+X` (press only) work via Accessibility fallback; full combos (`CTRL+W`, `F1..F24`, `down`/`up`) require **OmniPilot Keyboard IME**.

## 5. Scrolling, Dragging & Multi-Touch Gaming Inputs

- **Scroll:** `omnic scroll --direction down --amount 5 --human --target android --json`
- **Swipe / Drag:** `omnic swipe --x1 500 --y1 1600 --x2 500 --y2 400 --duration 350 --human --target android --json` (or `omnic drag` for `150ms`/`100ms` precision holds).
- **Pinch / Rotate / Multi-Tap / Two-Finger Swipe / Joystick / Combo:**
  - `pinch --x <int> --y <int> --scale <0.05..20> --human`
  - `joystick --x <int> --y <int> --angle <deg> --distance <px> --hold-ms 800 --buttons '[{"x":950,"y":1800,"atMs":150,"durationMs":60}]'` (`0`=right, `90`=up, `180`=left, `270`=down)
  - `combo --steps '[...]' --repeat 1..20` (max 50 steps, 60s cap)

See [cli-playbook.md](references/cli-playbook.md) for complete Desktop (`windows`, `shell`, `files`), Browser Extension, and multi-touch JSON recipes.

## 6. Error Recovery & Safety Rules (Mandatory)

- **Always pass `--json`** in agent automation so errors return structured `{ "ok": false, "error": { "code": "...", "message": "..." } }`.
- Consult [error-recovery.md](references/error-recovery.md) whenever an error code occurs (`ERR_PAUSED_BY_USER`, `ERR_ACCESSIBILITY_DISABLED`, `ERR_TARGET_NOT_FOUND`, `ERR_MEDIA_PROJECTION_REQUIRED`, `ERR_STORAGE_PERMISSION`, `ERR_UNSUPPORTED`, etc.).
- **Safety Boundaries:**
  1. **NEVER solve or bypass CAPTCHAs, Turnstile, reCAPTCHA, hCaptcha, or anti-bot gates.** Stop immediately and ask the user to complete verification manually on the device.
  2. **Respect Kill-Switches (`ERR_PAUSED_BY_USER`):** If the user pauses control, stop sending actions and wait for explicit user confirmation to resume.
  3. **Respect Gated Capabilities:** Never attempt to force `shell` (`--allow-shell` on Desktop) or `browser eval` (`allowEval` in Browser Extension) if disabled or denied (`ERR_USER_DENIED`); use standard UI/DOM interactions instead.
