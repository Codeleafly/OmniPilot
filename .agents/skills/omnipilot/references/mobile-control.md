# Android Mobile Control Reference (Native OS)

Use this reference when controlling an Android target (`--target android`).

## 1. Check Capabilities & Permissions First

```bash
omnic device-info --target android --json
```

Inspect `permissions.accessibility`, `permissions.mediaProjection`, `permissions.storage`, `permissions.imeEnabled`, and `permissions.imeActive`:
- `permissions.accessibility: true` is required for `ui-tree`, touch/gesture commands (`tap`, `click`, `swipe`, `pinch`, `joystick`, etc.), and Android 11+ (`API 30+`) `--method auto` / `accessibility` screenshots.
- `permissions.mediaProjection: true` is required for Android 8–10 (`< API 30`) screenshots, `--method projection`, and `audio --source internal`.
- `windows`, `browser`, and `shell` are unsupported on Android (`ERR_UNSUPPORTED`).

## 2. Native Android OS Playbook (`AccessibilityService` + Optional IME)

1. Capture current screen:
   ```bash
   omnic screenshot --target android --json
   ```
   - On Android 11+ (API 30+), `auto` uses `AccessibilityService.takeScreenshot()`. On Android 8–10 (`< API 30`), `MediaProjection` must be granted by the user (`--method projection`).
2. Launch an app or open an `http://`/`https://` URL:
   ```bash
   omnic launch --package com.android.settings --target android --json
   omnic open-url --url "https://example.com" --target android --json
   ```
3. Input text & keys reliably:
   - **With `OmniPilot Keyboard` IME active (`imeActive: true`):** Full hardware-equivalent key combos (`CTRL+W`, `CTRL+SHIFT+T`, `ALT+TAB`, `F1..F24`, `down`/`up` holds) and direct `InputConnection` typing work in Chrome, WhatsApp, Compose inputs, and games.
   - **Without IME active (`imeActive: false`):** `type` uses Accessibility `ACTION_SET_TEXT` (or clipboard paste fallback for `clear=false` / `mode=paste`); `key` supports global actions (`HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `POWER_DIALOG`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`), media keys, `ENTER`, `ESCAPE`, `TAB`, `DPAD_*`, arrow keys, and `CTRL+A`/`CTRL+C`/`CTRL+V`/`CTRL+X` (`press` only).
4. Multi-touch gestures & gaming:
   - `swipe --hold-start-ms 150 --hold-end-ms 100` (or `omnic drag`) chains smooth Accessibility segments for drag-and-drop.
   - `joystick`, `multi-tap`, `pinch`, `two-finger-swipe`, `rotate`, and `gesture` (`--strokes` / `--segments` / `--smooth`) execute native multi-stroke gestures (up to 10 concurrent strokes, 20 chained segments, 60s total cap).

## 3. Storage & Audio on Android

- **Files (`github` vs `play` flavor):**
  - `github` flavor uses `MANAGE_EXTERNAL_STORAGE` (paths relative to `/sdcard/`, e.g. `Download/file.txt`).
  - `play` flavor uses Scoped Storage / SAF (paths relative to the user-granted folder tree).
- **Audio:** `omnic audio --duration 5 --source internal --target android --json` requires `MediaProjection` on Android (`AudioPlaybackCapture`); `--source mic` requires microphone permission.
