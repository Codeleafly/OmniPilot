# AI Agent Integration Guide (Antigravity, Claude Code, Codex, Gemini CLI)

OmniPilot is designed specifically for **shell-capable AI coding agents**. Rather than embedding an LLM inside your phone or desktop binary, OmniPilot runs a persistent multi-device daemon (`omnic serve`) and exposes deterministic, flag-driven CLI commands with `--json` structured output and paired visual + coordinate artifacts (`./screenshots_omniC/`).

---

## 1. Installing & Loading the `omnipilot` Agent Skill

OmniPilot ships a portable **`agentskills.io`-compliant skill** at [`.agents/skills/omnipilot/SKILL.md`](../.agents/skills/omnipilot/SKILL.md) with progressive-disclosure reference sheets in [`.agents/skills/omnipilot/references/`](../.agents/skills/omnipilot/references/):

```text
.agents/skills/omnipilot/
├── SKILL.md                      # Lightweight YAML frontmatter + core workflow
└── references/
    ├── mobile-control.md         # Android Native OS & IME playbook
    ├── cli-playbook.md           # Copy-pasteable recipes for all 5 platforms
    └── error-recovery.md         # Exact ERR_* recovery decision tree & CAPTCHA rules
```

### Discovery Paths by AI CLI / IDE

| AI Agent Tool | Project-Level Discovery | User-Global Install Path |
| :--- | :--- | :--- |
| **Antigravity** | `.agents/skills/omnipilot/` | `cp -r .agents/skills/omnipilot ~/.agents/skills/omnipilot` (or `~/.gemini/antigravity/skills/omnipilot`) |
| **OpenAI Codex CLI** | `.agents/skills/omnipilot/` | `cp -r .agents/skills/omnipilot ~/.agents/skills/omnipilot` |
| **Claude Code** | `.claude/skills/omnipilot/` | `cp -r .agents/skills/omnipilot ~/.claude/skills/omnipilot` |
| **Gemini CLI** | `.agents/skills/omnipilot/` | `cp -r .agents/skills/omnipilot ~/.gemini/skills/omnipilot` |

*(You can also symlink `.agents/skills/omnipilot` into `~/.claude/skills/omnipilot` or `.claude/skills/omnipilot` on Linux/macOS/Termux so updates stay in sync.)*

### Minimal `AGENTS.md` / `CLAUDE.md` Snippet for External Workspaces

If you want an AI agent working in *another* project repo to use OmniPilot seamlessly, add these lines to that project's `AGENTS.md` or `CLAUDE.md`:

```markdown
## Remote Device & Browser Automation (OmniPilot)
- Always pass `--json` to `omnic` commands and parse `{ ok, error, ... }` before acting.
- Run `omnic devices --json` first; pass `--target <deviceId|platform|name>` whenever >1 target is connected.
- Before clicking or tapping, capture `./screenshots_omniC/` via `omnic screenshot --json` and read the paired JSON `elements[].center` and PNG image.
- Never attempt to solve or bypass CAPTCHAs/anti-bot gates; stop and ask the user to complete them on-device.
```

---

## 2. How the AI Agent Perception-Action Loop Works

### Step 1 — Preflight (`status` & `devices`)

```bash
omnic status --json
omnic devices --json
```

Example `omnic devices --json` response:

```json
{
  "ok": true,
  "devices": [
    {
      "deviceId": "8f31c2e4-...",
      "deviceName": "Google Pixel 9",
      "platform": "android",
      "sdkInt": 35,
      "osVersion": "15",
      "appVersion": "1.0.0",
      "capabilities": ["screenshot", "ui_tree", "tap", "click", "...", "ime"],
      "latencyMs": 14
    }
  ]
}
```

- If `ERR_DAEMON_NOT_RUNNING` occurs, launch `omnic serve --daemon --idle-timeout 3600 --json` and share `connectUrl` with the user.
- If `devices` is empty, share a fresh pairing URL via `omnic pair --json`.
- If `devices.length > 1`, **always** pass `--target <deviceId|platform|name>` on every command (e.g. `--target android`, `--target windows`, `--target browser`).

### Step 2 — Perceive (`screenshot --json` or `ui-tree --stdout`)

```bash
omnic screenshot --target android --out-dir ./screenshots_omniC --json
```

Output on stdout:

```json
{
  "ok": true,
  "screenshot_path": "/path/to/screenshots_omniC/shot_20261202_160500_123.png",
  "ui_json_path": "/path/to/screenshots_omniC/shot_20261202_160500_123.json",
  "element_count": 24,
  "screen": { "width": 1080, "height": 2400, "densityDpi": 420, "rotation": 0 },
  "active_package": "com.android.settings",
  "active_window": null,
  "capture_method": "accessibility",
  "bytes": 184220
}
```

The agent reads:
1. **`ui_json_path`** to locate exact interactive nodes (`text`, `contentDesc`, `resourceId`, `clickable`, `editable`, `scrollable`, `bounds`, and `center: { x, y }`).
2. **`screenshot_path`** (with a multimodal model) to inspect visual context, images, icons, or verify whether a CAPTCHA / login screen is present.

> **Token-Saving Tip:** Once the agent knows the layout, use `omnic ui-tree --target android --stdout` between rapid steps to refresh DOM/Accessibility coordinates without transferring PNG bytes, then take a final `screenshot` to confirm visual state.

### Step 3 — Act (`tap`, `click`, `type`, `scroll`, `swipe`, `key`, `browser`)

Always target `elements[i].center.x` and `elements[i].center.y`, and enable `--human` for natural timing/motion:

```bash
# Tap an input box found at center (540, 620)
omnic tap --x 540 --y 620 --human --target android --json

# Type text with human cadence and press Enter/Submit
omnic type --text "wireless earbuds" --clear --submit --human --target android --json

# Scroll down to load more items
omnic scroll --direction down --amount 5 --human --target android --json
```

### Step 4 — Verify & Recover

Check `{ "ok": true }` on every command. If `"ok": false`, read `error.code`:
- `ERR_PAUSED_BY_USER` -> Stop immediately and wait for the user to resume.
- `ERR_ACCESSIBILITY_DISABLED` -> Ask the user to enable **OmniPilot Automation Bridge** in Android Accessibility settings.
- `ERR_TARGET_NOT_FOUND` -> Refresh `omnic devices --json` or `omnic browser tabs --json`.

See [`.agents/skills/omnipilot/references/error-recovery.md`](../.agents/skills/omnipilot/references/error-recovery.md) for the complete decision table.

---

## 3. End-to-End Playbooks by Platform

### Playbook A — Android Native App Automation (`AccessibilityService` + IME)

When `AccessibilityService` is active:

```bash
# Launch Android Settings
omnic launch --package com.android.settings --target android --json

# Inspect screen + Accessibility nodes
omnic screenshot --target android --json

# Scroll & tap an option
omnic scroll --direction down --amount 4 --human --target android --json
omnic tap --x 540 --y 980 --human --target android --json

# Return Home or Back
omnic key --key BACK --target android --json
omnic key --key HOME --target android --json
```

### Playbook B — Desktop & Browser Extension Multi-Target Workflow

```bash
# Focus a desktop window on Windows/Linux/macOS
omnic windows list --target windows --json
omnic windows focus --title "Firefox" --target windows --json

# Capture desktop screen + UI Automation tree
omnic screenshot --target windows --json

# Drag a file/element with precision hold
omnic drag --x1 240 --y1 380 --x2 780 --y2 380 --duration 450 --human --target windows --json

# Switch to Browser Extension target to manage tabs directly
omnic browser tabs --target browser --json
omnic screenshot --target browser --json
```

---

## 4. Human-in-the-Loop Safety & Boundaries

- **CAPTCHA / Anti-Bot Checkpoints:** OmniPilot **never** solves or bypasses CAPTCHAs, Cloudflare Turnstile, reCAPTCHA, hCaptcha, or proof-of-work gates. When an agent sees one in a screenshot or `ui-tree`, it must pause, tell the user what is on screen, and wait for the user to solve it manually.
- **Gated `shell` and `browser eval`:** Both are **disabled by default** (`--allow-shell` on Desktop; `allowEval` on Browser Extension) and prompt for user approval when confirmation is enabled. Agents should prefer standard UI/DOM commands (`tap`, `click`, `type`, `ui-tree`, `files`) over `eval`/`shell` unless explicitly authorized.
- **Kill-Switch Respect:** Users can pause or disconnect at any moment from the Android notification/`HomeScreen`, Browser Extension popup, or Desktop terminal (`p`/`q`) and global hotkeys (`Ctrl+Alt+P`/`Ctrl+Alt+Q`).
