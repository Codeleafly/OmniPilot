---
name: omnipilot
description: Remotely observe UI trees/screenshots and automate Android (Native OS), Windows, Linux, macOS desktops, and Chromium browsers via omnipilot (omnic) CLI or the omnipilot-mcp stdio MCP server. Use when an AI agent needs live screen state, semantic tap/click/type/scroll/swipe, multi-step workflows/macros, wait-for conditions, tab/window management, file transfer, or audio capture across paired devices.
license: MIT
compatibility: Requires Node.js >= 20 with omnipilot (omnic) and omnipilot-mcp installed, plus a running daemon paired with Android (dev.omnipilot.app), Desktop (omnipilot-agent), or Chromium Browser Bridge.
metadata:
  author: OmniPilot
  version: "1.0.2"
  homepage: https://github.com/Codeleafly/OmniPilot
---

# OmniPilot Remote Automation Skill

OmniPilot separates **Eyes & Hands** from agent reasoning across 5 platforms (`android`, `windows`, `linux`, `macos`, `browser`) over authenticated `ws://` / `wss://` with a fast local IPC daemon and zero-dependency MCP server (`omnipilot-mcp`).

## 1. Choose Interface: MCP vs CLI

| Environment | Best Entrypoint | Why |
|---|---|---|
| MCP-capable agent (Claude Code, Antigravity, Cursor, Codex) | `omnipilot-mcp` (stdio JSON-RPC 2.0) | Single-call act+verify (`returnObserve: true` default), typed `structuredContent`, native `image` blocks only on demand, `notifications/cancelled` |
| Shell-only agent or CI/scripting | `omnic <cmd> --json` | Fast lazy-loaded ESM CLI, NDJSON `--watch` stream, macro files, full multi-touch/files/audio flags |

**Both reuse the same running daemon** (`omnic serve`). Never start a second WebSocket server.

## 2. Preflight (Always Run First)

- **MCP:** call `omni_status` (or `omni_devices`).
- **CLI:**
  ```bash
  omnic status --json
  omnic devices --json
  ```
- If `ERR_DAEMON_NOT_RUNNING`, start the daemon:
  ```bash
  omnic serve --daemon --idle-timeout 3600 --json
  ```
- Pair another device: `omnic pair --json`.
- When **more than one** device is connected, always pass `target` / `--target <deviceId|platform|name>` (`android`, `windows`, `linux`, `macos`, `browser`) to avoid `ERR_AMBIGUOUS_TARGET`.

## 3. Fast Perceive -> Act -> Verify Decision Table

Default to **zero-PNG compact text observation** and **single-call act+observe** to finish tasks 5x–10x faster:

| Goal | Fast MCP Tool | Fast CLI Command |
|---|---|---|
| Read UI with short refs (`[e1]..[eN]`) | `omni_observe` (`format:"text"`) | `omnic observe --compact --format text` |
| Read only what changed | `omni_observe` (`diff:true`) | `omnic observe --compact --diff --format text` |
| Tap/click/type/scroll/swipe/key + updated screen | `omni_tap` / `omni_type` (`returnObserve:true`, default) | `omnic tap --text "Send" --speed fast --observe-diff` |
| Multi-step flow in 1 round-trip | `omni_workflow` (`steps:[...]`) | `omnic workflow --steps-file ./steps.json --speed fast --json` |
| Save / replay parameterized macro | `omni_workflow` (`saveAs` / `macro` + `vars`) | `omnic workflow --save login --steps-file ./s.json` / `--run login --var user=alice` |
| Wait for UI text/desc/package/id | `omni_wait_for` (`textContains:"Done"`) | `omnic wait-for --text-contains "Done" --timeout-ms 30000` |
| Stream live UI deltas | — | `omnic observe --watch --interval-ms 250 --format text` |
| Visual / Canvas / WebGL / Game / Final proof | `omni_screenshot` (`maxWidth:540, format:"jpeg"`) | `omnic screenshot --max-width 540 --format jpeg --json` |
| Check reversible keep-awake lease (`mode`) | `omni_screen_keep_awake` (`action:"status"`) | `omnic screen-keep-awake status --json` |
| Recover after timeout with `actionId` | `omni_action_status` (`actionId:"..."`) | `omnic action-status --action-id <id> --json` |

### Core Speed & Accuracy Rules
1. **Prefer semantic selectors over coordinates:** use `selector: { text, contentDesc, resourceId, className, ref, nth }` (`--text`, `--content-desc`, `--resource-id`, `--ref`, `--nth`). Never guess `(x,y)` when a selector exists.
2. **Use `observeDiff: true` on repetitive loops** to shrink token cost by 5x–10x.
3. **Never sleep-poll screenshots:** use `omni_wait_for` / `omnic wait-for`.
4. **Never blind-retry unknown mutating actions:** pass `actionId` / `--action-id`, and after `ERR_TIMEOUT` check `omni_action_status` / `omnic action-status` first.
5. **Respect disambiguation:** if a selector matches multiple elements without `nth`, OmniPilot fails with `ERR_AMBIGUOUS_TARGET` and returns `details.candidates` — pick the right `ref` or `nth`.

## 4. Platform Quick Reference

- **Android (`android`):** Native `AccessibilityService` + optional `OmniPilot Keyboard` IME. For full key chords (`CTRL+W`, `F1..F24`, `down`/`up`), IME must be active; otherwise global keys, arrows, and `CTRL+A/C/V/X` (`press` only) work via Accessibility fallback. `windows`/`browser`/`shell` return `ERR_UNSUPPORTED`.
- **Desktop (`windows`, `linux`, `macos`):** Native OS input, `windows list|focus`, `files`, `audio`, and gated `shell` (disabled unless agent started with `--allow-shell`).
- **Chromium Browser (`browser`):** DOM UI coordinate mapping, `browser tabs|new-tab|close-tab|back|forward|reload`, and gated `browser eval` (disabled unless `allowEval` toggle is ON in extension popup). Restricted on `chrome://`, `edge://`, `about:`, web stores (`ERR_UNSUPPORTED`).

## 5. Mandatory Safety Boundaries

1. **NO CAPTCHA / Anti-Bot Bypass:** If any screen shows reCAPTCHA, hCaptcha, Cloudflare Turnstile, or "verify you are human", **stop immediately** and ask the user to complete it directly on the device.
2. **Respect Kill-Switches (`ERR_PAUSED_BY_USER`):** Stop all actions immediately and wait until the user resumes.
3. **Respect Gated Capabilities (`ERR_USER_DENIED`):** Never force `shell` (`--allow-shell`), `browser eval` (`allowEval`), or blocked schemes (`javascript:`, `vbscript:`, `data:`).
4. **Keep-Awake Safety:** `screen-keep-awake` holds only a temporary reversible lease — it never alters system `SCREEN_OFF_TIMEOUT` or bypasses a secure lockscreen.

## 6. Progressive References (Load Only When Needed)

- [MCP Playbook](references/mcp-playbook.md) — `omnipilot-mcp` setup, all 18 tools, `returnObserve`/`observeDiff`, macro & cancellation patterns.
- [CLI Playbook](references/cli-playbook.md) — Full `omnic` recipes: observe/diff/watch, macros, gaming multi-touch, windows/browser/files/shell.
- [Android Mobile Control](references/mobile-control.md) — Accessibility vs IME matrix, Android 11+ vs `< API 30` capture, `github` vs `play` storage flavors.
- [Error Recovery](references/error-recovery.md) — Complete `error.code` matrix, candidate disambiguation, `action-status` timeout protocol, CAPTCHA checklist.
