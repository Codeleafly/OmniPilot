# Android Companion Guide (`dev.omnipilot.app` v1.0.2)

OmniPilot for Android (`minSdk = 26` / Android 8.0, `targetSdk = 35` / Android 15, `versionCode = 5` / `ANDROID_VERSION_CODE`, `versionName = "1.0.2"`) provides **Native Android OS Automation without ADB, Shizuku, or root** via `AccessibilityService`, an optional `OmniPilotImeService` keyboard, `MediaProjection` + `AudioPlaybackCapture`, and flavor-isolated file access — wrapped in a modern **Material You / Material 3** Jetpack Compose UI.

## Material You UI Highlights (`v1.0.2`)
- **Dynamic Color & Edge-to-Edge Dashboard:** Adapts to system Material You palette on Android 12+ with clean card hierarchy and live connection telemetry (real auth round-trip latency `RTT`, active keep-awake mode).
- **25 Crisp VectorDrawable Icons:** Custom `res/drawable/ic_*.xml` icons across status, controls, permissions, and security rows — eliminating the heavy `material-icons-extended` dependency.
- **Permission Progress & Collapsible Security Settings:** Visual readiness progress bar, collapsible advanced/security controls, dismissible error banners, log clearing, and persisted UI preferences.
- **Polished Android 13+ `RestrictedSettingsSheet`:** Guided inline bottom sheet with direct **Open App Info** action for sideloaded APKs.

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
| **Fast Loop & Superfast Engine (`observe`, `wait_for`, `workflow`, `action_status`, `draw`, `region_hash`, `fill_form`, `highlight`)** | `AccessibilityService` (`uiEventSeq` event-aware `wait_for`, clickable ancestor climbing, batched gesture `draw`, `TYPE_ACCESSIBILITY_OVERLAY` click-through `highlight`, focus-verified `fill_form`, cropped `region_hash`, `actionId` LRU+TTL cache) |
| **Keep-Awake Lease (`screen-keep-awake`)** | `AccessibilityService` 1x1 invisible `TYPE_ACCESSIBILITY_OVERLAY` (`FLAG_KEEP_SCREEN_ON`) with `PARTIAL_WAKE_LOCK` fallback (`KeepAwakeManager`: reports `mode`: `accessibility_overlay` \| `partial_wakelock` \| `none`; reversible lease capped at `15` min; never modifies `SCREEN_OFF_TIMEOUT` or bypasses lockscreen; released on pause/disconnect/expiry) |

Desktop/browser-only commands (`windows`, `browser`, `shell`) return `ERR_UNSUPPORTED` on Android. `screenshot` supports `--max-width`, `--quality`, `--format jpeg`, `--crop`, `--frames`, `--interval-ms`, and `--contact-sheet` (numbered grid bitmap); `--method` accepts `auto`, `accessibility`, or `projection` (rejecting `desktop`, `browser`, and `webview` with `ERR_INVALID_PAYLOAD`). `open-url` enforces `http://` and `https://` URLs and launches via `Intent.ACTION_VIEW`.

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

### Persistent Signing (`ci.yml` & `release.yml`)
- **Versioning (`android/app/build.gradle.kts`):** `versionCode = 5` (overridable via `ANDROID_VERSION_CODE`), `versionName = "1.0.2"`.
- **Release Signing (`.github/workflows/release.yml`):** Requires GitHub Actions Secrets `ANDROID_KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` (wired to `ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`) to sign `:app:assembleGithubRelease` (`.apk`) and `:app:bundlePlayRelease` (`.aab`), and verifies the release APK certificate with `apksigner`.
- **Persistent CI Debug Signing (`.github/workflows/ci.yml`):** When `ANDROID_DEBUG_KEYSTORE_BASE64`, `DEBUG_KEYSTORE_PASSWORD`, `DEBUG_KEY_ALIAS`, and `DEBUG_KEY_PASSWORD` secrets are configured, CI wires `ANDROID_DEBUG_KEYSTORE_*` to Gradle's `ciDebug` signing config so `app-github-debug.apk` keeps a stable certificate across CI builds (falling back to the default debug keystore on fork PRs).
