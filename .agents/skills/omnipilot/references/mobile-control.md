# Android Mobile Control Reference (Native OS)

Use this reference when controlling an Android target (`target: "android"` / `--target android`).

## 1. Check Capabilities & Screen State First

```bash
omnic device-info --target android --json
```

Key fields to inspect:
- `permissions.accessibility: true` — required for `observe`, `ui-tree`, touch/gesture commands, and Android 11+ (`API 30+`) `--method auto` / `accessibility` screenshots.
- `permissions.mediaProjection: true` — required for Android 8–10 (`< API 30`) screenshots, `--method projection`, and `audio --source internal`.
- `permissions.imeEnabled` / `permissions.imeActive` — determines full keyboard chord & direct input support.
- `permissions.storage` — indicates granted `github` All Files or `play` SAF folder access.
- `screenOn`, `keyguardLocked`, `keepAwake` — also returned in `observe` snapshots. Android `keepAwake.mode` reports `accessibility_overlay` (1x1 invisible `FLAG_KEEP_SCREEN_ON` overlay), `partial_wakelock` (fallback when Accessibility isn't bound or overlay fails), or `none`. If `keyguardLocked: true`, ask the user to unlock; OmniPilot never bypasses a secure lockscreen.
- `windows`, `browser`, and `shell` are unsupported on Android (`ERR_UNSUPPORTED`).

## 2. Fastest Native Android Loop

1. Observe ultra-compact dense/text tree (zero PNG cost):
   ```bash
   omnic observe --compact --format dense --target android
   ```
   Use `omnic form` for multi-field inputs (e.g., Google Keep Title + Note) so focus is verified before typing, `omnic draw` for batched canvas painting (20 primitives), `omnic region --watch` for canvas/game pixel changes, and `omnic highlight` for click-through debug rings (`TYPE_ACCESSIBILITY_OVERLAY`).
2. Act semantically and return settled diff in one call:
   ```bash
   omnic tap --text "Wi-Fi" --speed fast --observe-diff --target android --json
   ```
3. Wait for screen transitions without screenshot polling:
   ```bash
   omnic wait-for --package com.android.settings --text-contains "Connected" --timeout-ms 10000 --target android --json
   ```
4. Capture full screenshot only when UI tree is empty (games/canvas/WebGL) or proof is needed:
   - Android 11+ (`API 30+`): `--method auto` uses `AccessibilityService.takeScreenshot()`.
   - Android 8–10 (`< API 30`): requires `MediaProjection` grant (`--method projection`).
   - Fast visual preview: `--max-width 540 --format jpeg --quality 75`.

## 3. Text Input & Key Combos Matrix

| Capability | `OmniPilot Keyboard` IME Active (`imeActive: true`) | Accessibility Fallback (`imeActive: false`) |
|---|---|---|
| Plain typing (`mode: auto|paste|step`) | Direct `InputConnection` (works in Chrome, WhatsApp, Compose, games) | `ACTION_SET_TEXT` or clipboard paste fallback (`clear=false` / `mode=paste`) |
| Global keys (`HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`) | Supported | Supported |
| Navigation & media (`ENTER`, `ESCAPE`, `TAB`, `DPAD_*`, arrows, media keys) | Supported | Supported |
| Edit shortcuts (`CTRL+A/C/V/X`) | Supported | Supported (`press` only) |
| Full chords & holds (`CTRL+W`, `CTRL+SHIFT+T`, `ALT+TAB`, `F1..F24`, `down`/`up`) | Supported | Requires IME (ask user to enable & select OmniPilot Keyboard) |

## 4. Multi-Touch Gestures, Apps & URLs

- `omnic launch --package com.android.settings --speed fast --observe --target android --json`
- `omnic open-url --url "https://example.com" --target android --json` (`http://` and `https://` only)
- `omnic drag` uses `150ms` start / `100ms` end holds for reliable drag-and-drop.
- `joystick`, `multi-tap`, `pinch`, `two-finger-swipe`, `rotate`, and `gesture` support up to 10 concurrent strokes, 20 chained segments, and 60s total cap.

## 5. Storage & Audio

- **`github` flavor:** `MANAGE_EXTERNAL_STORAGE` (paths relative to `/sdcard/`, e.g. `Download/file.txt`).
- **`play` flavor:** Scoped Storage / SAF exclusively (paths relative to the user-granted folder tree).
- **Audio:** `omnic audio --duration 5 --source internal --target android --json` uses `AudioPlaybackCapture` (`MediaProjection` required); `--source mic` requires mic permission.
