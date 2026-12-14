# AGENTS.md — OmniPilot

## Project Overview

OmniPilot is an open-source cross-platform remote automation bridge built for shell-capable AI coding agents (e.g., Antigravity, Claude Code, Codex) and developers across **Android, Windows, Linux, macOS, and Chromium Browsers**:
- **`cli/` (`omnipilot`, alias `omnic`)**: Pure Node.js ESM CLI hosting an RFC 6455 WebSocket server (`serve` multi-device daemon + local IPC) and flag-driven one-shot commands. Saves screenshots and paired UI coordinate maps to `./screenshots_omniC/` (audio clips to `./audio_omniC/`, downloaded files to `./files_omniC/`) by default.
- **`extension/` (OmniPilot Browser Bridge)**: Zero-dependency Manifest V3 browser extension (`platform: "browser"`) connecting Chrome/Edge/Brave/Opera/Vivaldi tabs to the daemon with DOM UI coordinate mapping, HiDPI-normalized viewport screenshots, pointer/keyboard dispatch, tab navigation (`windows` & `browser`), popup safety toggles (`allowInsecureWs`, `allowEval`, `confirmSensitive`), and an instant Pause/Disconnect kill-switch.
- **`desktop/` (`omnipilot-agent`)**: Zero-dependency Go companion agents for **Windows**, **Linux**, and **macOS** sharing a pure-stdlib WebSocket/HMAC/binary-protocol core with native OS automation, safety dialogs, and gated shell support.
- **`android/`**: Kotlin Android companion app (`dev.omnipilot.app`) providing **Native OS Automation** (`AccessibilityService` UI hierarchy + exact coordinates + multi-touch gestures + Android 11+ screenshots, optional `InputMethodService` IME keyboard, `MediaProjection` + `AudioPlaybackCapture`, and flavor-aware file system access).
- **`.agents/skills/omnipilot/` & `docs/`**: Standard `agentskills.io` Agent Skill (`SKILL.md` + Markdown `references/`, strictly zero `.py` files) and multi-file user/agent documentation (`docs/*.md`).
- **`.github/workflows/`**: CI/CD pipelines building and testing CLI + Extension, Go desktop binaries (`windows-latest`, `ubuntu-latest`, `macos-latest`), and Android APK (`github` flavor) / AAB (`play` flavor) on GitHub runners.

Read [PLAN.md](PLAN.md) before modifying architecture, wire protocol, or build flavors.

## Setup, Build & Self-Verification Commands

### CLI (`cli/`) & Browser Extension (`extension/`) — Run Locally on Termux / Linux / macOS / VPS (Offline, 0 Data)
- Syntax check all JS modules (`cli/` and `extension/`):
  ```bash
  find cli extension -name "*.js" -print0 | xargs -0 -n1 node --check
  ```
- Run full unit & protocol test suite (Node built-in test runner):
  ```bash
  node --test cli/test/*.test.js extension/test/*.test.js
  ```
- Smoke check CLI help & version:
  ```bash
  node cli/bin/omnipilot.js --help && node cli/bin/omnipilot.js --version
  ```

### Desktop (`desktop/`) — Run Locally on Termux / Host OS (Offline, 0 Data) & Cross-Check
- Run Go vet, unit & protocol tests locally:
  ```bash
  cd desktop && go vet ./... && go test ./...
  ```
- Cross-compile verify Windows & Linux pure-Go binaries offline:
  ```bash
  cd desktop && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/omnipilot-agent
  cd desktop && GOOS=linux GOARCH=amd64 CGO_ENABLED=0 go build ./cmd/omnipilot-agent
  ```
- Full native desktop binaries & macOS CGo/framework builds run on GitHub Actions (`windows-latest`, `ubuntu-latest`, `macos-latest`).

### Android (`android/`) — Run in GitHub Actions CI ONLY
- Debug lint, unit tests, and APK builds (run inside `android/` via CI `setup-gradle`):
  ```bash
  gradle :app:lintGithubDebug :app:lintPlayDebug :app:testGithubDebugUnitTest :app:testPlayDebugUnitTest :app:assembleGithubDebug :app:assemblePlayDebug --no-daemon
  ```
- Release artifacts (CI release tags `v*`):
  ```bash
  gradle :app:assembleGithubRelease :app:bundlePlayRelease --no-daemon
  ```

## Must-Follow Rules (Hard Constraints)

1. **Zero External Runtime Dependencies in `cli/`, `extension/`, and `desktop/`**:
   - **`cli/`**: Use strictly pure Node.js ESM (`"type": "module"`) and built-in `node:*` modules (`node:http`, `node:crypto`, `node:net`, `node:fs/promises`, `node:util`, `node:test`, etc.). Never add third-party `npm` runtime dependencies.
   - **`extension/`**: Use strictly Web/WebExtension/WebCrypto browser APIs and pure ESM (`manifest_version: 3`, zero npm dependencies; no `extension/package.json` or `node_modules/`).
   - **`desktop/`**: Use strictly Go standard library + native OS syscalls / system frameworks (`CGO_ENABLED=0` where possible; Apple system frameworks only on `darwin`). Keep `go.mod` free of external `require` dependencies.
2. **Termux Bandwidth & Build Policy (1GB/day Mobile Data Limit)**:
   - Run lightweight `cli/` + `extension/` (Node.js) and `desktop/` (Go) checks/builds **locally on Termux** (offline, fast, 0 MB data).
   - Do **not** run `pkg install` / `apt` / `sdkmanager` for Java/JDK, Gradle, Android SDK, NDK, or heavy packages in Termux.
   - Verify heavy Android builds and OS-native CI runners (`windows-latest`, `ubuntu-latest`, `macos-latest`) via GitHub Actions (`git` push + `gh` CLI). Minimize network usage: trigger CI at key gates, prefer a single `gh run watch <run-id> --exit-status --interval 30` (with a generous timeout) over repetitive 90s/120s polling timers, use lightweight `gh run list` / `gh run view --log-failed`, and do not download large artifacts unless explicitly requested.
   - **Hosted `macos-latest` Queue Rule:** If a post-merge `main` CI run has already passed `android-check`, `cli-test`, and `desktop-check` (`ubuntu-latest` / `windows-latest`), AND the exact pre-merge branch tree (`HEAD^{tree}`) already passed all 6/6 CI jobs including `desktop-check (macos-latest)`, do **not** stall indefinitely in repeated loops if GitHub's hosted `macos-latest` runner pool is capacity-blocked/queued. Cancel the duplicate queued CI run (`gh run cancel <id>`) to free GitHub runner queue slots before triggering `release.yml` (which still validates & builds real CGo `darwin/arm64` and `darwin/amd64` binaries on `macos-latest`).
3. **No Python Code**:
   - This repository uses **Node.js ESM (`cli/`)**, **WebExtension JS (`extension/`)**, **Go (`desktop/`)**, and **Kotlin (`android/`)**. Do not add Python source files.
4. **Accessibility-First Automation (Android) & Safety Boundaries**:
   - Android must not rely on `adb`, `rish`/Shizuku, or root. Native touch gestures use `AccessibilityService.dispatchGesture()`, native screenshots default to Android 11+ `AccessibilityService.takeScreenshot()` (`MediaProjection` fallback for `< API 30` and `AudioPlaybackCapture`), and full native keyboard/modifier combos use an optional `InputMethodService` IME + Accessibility fallback.
   - Browser extension (`extension/`) must stay restricted to non-privileged web pages (`ERR_UNSUPPORTED` on `chrome://`, `chrome-extension://`, `edge://`, `about:`, web stores, etc.) and block dangerous schemes (`javascript:`, `vbscript:`, `data:`).
   - Never implement CAPTCHA solving or anti-bot bypass features.
5. **Dual Build Flavor Isolation (`github` vs `play`)**:
   - `MANAGE_EXTERNAL_STORAGE` must exist **only** in the `github` flavor manifest/code paths.
   - The `play` flavor (`.aab`) must use Scoped Storage / Storage Access Framework (SAF) exclusively.
6. **Agent-Ready File Outputs**:
   - Default capture output directory is `./screenshots_omniC/` in the caller's current working directory (override via `--out-dir`).
   - Every `screenshot` command must write both the PNG image and its paired UI element coordinates JSON file, and support `--json` machine-readable stdout.
7. **Feature Branch Workflow (Mandatory Before Every Update)**:
   - Never commit new features, enhancements, or bug fixes directly onto `main`.
   - Always work on a dedicated branch from `main` (e.g., `feat/<name>`, `fix/<name>`, `docs/<name>`), verify local + GitHub Actions CI pass, and only then merge cleanly into `main`.

## Security & Scope Boundaries

- **Default Localhost Bind**: `omnipilot serve` must bind to `127.0.0.1` by default; public/VPS exposure requires explicit `--host 0.0.0.0` (recommended behind TLS `wss://` reverse proxy). Plaintext `ws://` must require explicit opt-in on Android, Desktop (`--allow-insecure-ws`), and Browser Extension (`Allow insecure ws://`).
- **Mandatory Challenge-Response Auth**: Never accept unauthenticated WebSocket control commands. Verify connections via single-use pairing code + HMAC-SHA256 nonce challenge using constant-time comparison (`crypto.timingSafeEqual`), then rotate to an ephemeral per-device session token.
- **Gated Desktop Shell & Gated Browser Eval**: Desktop `shell` execution must be disabled by default and require explicit `--allow-shell` opt-in at agent startup plus interactive confirmation when sensitive-action confirmation is active. Browser `browser eval` must be disabled by default on the Browser Extension (`allowEval: false`) and require explicit opt-in plus confirmation when `confirmSensitive` is enabled.
- **No Secrets in Git**: Never commit `.jks`/`.keystore` files, signing passwords, `.env` files, or pairing tokens. Release signing relies solely on GitHub Actions Secrets.
- **On-Device Kill-Switch**: Preserve the Android persistent foreground notification + `HomeScreen` (Pause/Disconnect), Browser Extension popup Pause/Resume & Disconnect controls, and desktop interactive terminal (`p`/`q`) + Windows/macOS global hotkey (`Ctrl+Alt+P`/`Ctrl+Alt+Q`) + sensitive-action confirmation controls.

## Code Conventions

- Keep CLI modules small, single-purpose, and cleanly separated (`ws/`, `ipc/`, `commands/`, `protocol/`, `auth/`).
- Keep Go desktop modules cleanly split (`protocol/`, `auth/`, `ws/`, `safety/`, `files/`, `human/`, `agent/`, `platform/`).
- Validate every incoming/outgoing WebSocket and IPC payload against explicit protocol message schemas; return structured error codes rather than crashing the daemon or agent.
- Always run `node --test`, `node --check`, and `go vet ./... && go test ./...` after changes before concluding work.
