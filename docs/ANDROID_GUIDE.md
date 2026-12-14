# Android Companion Guide (`dev.omnipilot.app` v1.0.1)

OmniPilot for Android (`minSdk = 26` / Android 8.0, `targetSdk = 35` / Android 15) provides **Native Android OS Automation without ADB, Shizuku, or root** via `AccessibilityService`, an optional `OmniPilotImeService` keyboard, `MediaProjection` + `AudioPlaybackCapture`, and flavor-isolated file access.

---

## 1. Permission Matrix

| Feature | Native Android OS Requirement |
| :--- | :--- |
| **Background Execution & Kill-Switch** | Foreground Service + Persistent Notification (`POST_NOTIFICATIONS` on Android 13+) |
| **Screen Capture (`screenshot`)** | `AccessibilityService` on Android 11+ (`API 30+`); `MediaProjection` on Android 8–10 or `--method projection` |
| **UI Coordinates (`ui-tree`)** | `AccessibilityService` (`PilotAccessibilityService`) |
| **Taps, Swipes, Multi-Touch, Joystick** | `AccessibilityService.dispatchGesture()` (up to 10 concurrent strokes, 20 chained segments) |
| **Keyboard Combos (`CTRL+W`, `F1..F24`)** | Optional **OmniPilot Keyboard** (`OmniPilotImeService`); Accessibility fallback covers global keys, media keys, `ENTER`/`ESCAPE`/`TAB`/`DPAD_*`/arrows, and `CTRL+A/C/V/X` |
| **Internal Audio (`audio --source internal`)** | `MediaProjection` + `RECORD_AUDIO` (`AudioPlaybackCapture`) |
| **Microphone Audio (`audio --source mic`)** | `RECORD_AUDIO` |
| **Files (`files ls/read/write/mkdir`)** | `github`: `MANAGE_EXTERNAL_STORAGE`; `play`: SAF folder picker |

Desktop/browser-only commands (`windows`, `browser`, `shell`) return `ERR_UNSUPPORTED` on Android. `open-url` enforces `http://` and `https://` URLs and launches via `Intent.ACTION_VIEW`.

---

## 2. Optional OmniPilot Keyboard (`OmniPilotImeService`)

Enable and select **OmniPilot Keyboard** in Android Language & Input settings when you need:
- Full hardware-equivalent modifier combos (`CTRL+W`, `CTRL+SHIFT+T`, `ALT+TAB`, `F1..F24`, `down`/`up` key holds)
- Direct `InputConnection` grapheme typing across Chrome, WhatsApp, Compose inputs, and games

Without the IME active, `type` uses Accessibility `ACTION_SET_TEXT` / clipboard paste fallback, and `key` supports system global actions (`HOME`, `BACK`, `RECENTS`, `NOTIFICATIONS`, `QUICK_SETTINGS`, `POWER_DIALOG`, `LOCK_SCREEN`, `TAKE_SCREENSHOT`), media keys, `ENTER`/`ESCAPE`/`TAB`/`DPAD_*`/arrows, and `CTRL+A/C/V/X` (`press` only).

---

## 3. Android 13+ "Allow Restricted Settings" Guide

When sideloading `app-github-release.apk` on Android 13+, the OS hides the Accessibility toggle until restricted settings are unlocked:

1. Open **Settings -> Apps -> OmniPilot** (or tap **Android 13+ Restricted Settings Guide -> Open App Info** in the app).
2. Tap the **3-dot menu (`⋮`)** at the top right -> **Allow restricted settings**.
3. Return to OmniPilot -> tap **Accessibility Service** -> enable **OmniPilot Automation Bridge**.

---

## 4. Build Flavors (`github` vs `play`)

| Flavor | Output Artifact | Storage Permission | Implementation |
| :--- | :--- | :--- | :--- |
| **`github`** | `app-github-release.apk` | `MANAGE_EXTERNAL_STORAGE` (full `/sdcard/` access) | `android/app/src/github/` |
| **`play`** | `app-play-release.aab` | **None** — Scoped Storage / SAF (`ACTION_OPEN_DOCUMENT_TREE`) | `android/app/src/play/` |
