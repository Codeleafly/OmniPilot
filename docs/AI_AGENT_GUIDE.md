# AI Agent Integration Guide (Antigravity, Claude Code, Codex, Gemini CLI)

OmniPilot is designed specifically for **shell-capable AI coding agents**. Rather than embedding an LLM inside your phone or desktop binary, OmniPilot runs a persistent multi-device daemon (`omnic serve`) and exposes deterministic, flag-driven CLI commands with `--json` structured output and paired visual + coordinate artifacts (`./screenshots_omniC/`).

---

## 1. Installing & Loading the `omnipilot` Agent Skill

OmniPilot ships a portable **`agentskills.io`-compliant skill** at [`.agents/skills/omnipilot/SKILL.md`](../.agents/skills/omnipilot/SKILL.md) with progressive-disclosure reference sheets in [`.agents/skills/omnipilot/references/`](../.agents/skills/omnipilot/references/):

```text
.agents/skills/omnipilot/
├── SKILL.md                      # Lightweight YAML frontmatter + MCP/CLI/OmniScript fast loop
└── references/
    ├── mcp-playbook.md           # omnipilot-mcp setup & all 24 annotated tools
    ├── omniscript-and-draw.md    # Flat OmniScript DSL (67 ops), batched draw (20 primitives) & recipes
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
- Prefer `omnipilot-mcp` (24 stdio MCP tools) when your client supports MCP, or `omnic <cmd> --json` in shell loops.
- Run `omni_devices` / `omnic devices --json` first; pass `target` / `--target <deviceId|platform|name>` whenever >1 target is connected.
- Default to `omni_observe` / `omnic observe --compact --format dense` (or `text` + `--diff` / `observeDiff: true`) + semantic selectors; use `omni_script` (67 ops), `omni_draw` (20 primitives), `omni_form`, and `omni_region` to collapse multi-turn tasks into 1–2 calls; use `screenshot --max-width 540 --format jpeg` only for visual/canvas/proof needs.
- Batch multi-step sequences with `omni_script` or `omni_workflow`, and wait with `wait-for` / `omni_region` instead of polling screenshots.
- Never attempt to solve or bypass CAPTCHAs/anti-bot gates; stop and ask the user to complete them on-device.
```

---

## 2. How the AI Agent Perception-Action Loop Works

### Option A — Zero-Dependency MCP Server (`omnipilot-mcp`, 24 Tools)

For MCP-capable clients (Claude Code, Antigravity, Cursor, Codex), configure `omnipilot-mcp` (stdio JSON-RPC 2.0, protocol `2025-11-25`) reusing the local `omnic serve` daemon:

```json
{
  "mcpServers": {
    "omnipilot": {
      "command": "omnipilot-mcp",
      "env": { "OMNIPILOT_TARGET": "android" }
    }
  }
}
```

Mutating tools (`omni_tap`, `omni_click`, `omni_type`, `omni_key`, `omni_scroll`, `omni_swipe`, `omni_launch`, `omni_open_url`) default to `returnObserve: true`, smart-settling the UI hash and returning the updated compact text tree in a single round-trip. See [`.agents/skills/omnipilot/references/mcp-playbook.md`](../.agents/skills/omnipilot/references/mcp-playbook.md) for the complete 24-tool inventory, macro save/replay, and cancellation semantics, and [`.agents/skills/omnipilot/references/omniscript-and-draw.md`](../.agents/skills/omnipilot/references/omniscript-and-draw.md) for 1-call OmniScript & batched `draw` recipes.

### Option B — Fast CLI Loop (`omnic`)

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
      "appVersion": "1.0.2",
      "capabilities": ["screenshot", "ui_tree", "tap", "click", "...", "ime"],
      "latencyMs": 14
    }
  ]
}
```

- If `ERR_DAEMON_NOT_RUNNING` occurs, launch `omnic serve --daemon --idle-timeout 3600 --json` and share `connectUrl` with the user.
- If `devices` is empty, share a fresh pairing URL via `omnic pair --json`.
- If `devices.length > 1`, **always** pass `--target <deviceId|platform|name>` on every command (e.g. `--target android`, `--target windows`, `--target browser`).

### Step 2 — Perceive (`observe --format text`, `wait-for`, or `screenshot --json`)

Start with zero-PNG compact text observation (5x–10x fewer tokens than full JSON bounds):

```bash
omnic observe --compact --format text --target android
omnic observe --compact --diff --format text --target android
omnic wait-for --text-contains "Done" --timeout-ms 15000 --target android --json
```

When visual context, canvas/game content, or final proof is needed:

```bash
omnic screenshot --target android --out-dir ./screenshots_omniC --json
# Or fast downscaled JPEG preview:
omnic screenshot --max-width 540 --format jpeg --quality 75 --target android --json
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

### Step 3 — Act (`tap`, `click`, `type`, `scroll`, `swipe`, `key`, `workflow`)

Prefer semantic selectors (`--text`, `--content-desc`, `--resource-id`, `--ref`, `--nth`) with `--observe` / `--observe-diff` and `--action-id`:

```bash
# Semantic selector tap + settled diff in one CLI call
omnic tap --text "Send" --speed fast --observe-diff --action-id tap-send-1 --target android --json

# Type directly into a targeted input field, clear, submit, and observe
omnic type --into-desc "Message" --text "wireless earbuds" --clear --submit --speed fast --observe --target android --json

# Multi-step workflow / parameterized macro
omnic workflow --save open_search --steps '[{"type":"tap_selector","selector":{"contentDesc":"Search"}},{"type":"type","text":"{{query}}","submit":true}]' --json
omnic workflow --run open_search --var query=weather --speed fast --target android --json

# Scroll down to load more items
omnic scroll --direction down --amount 5 --speed fast --observe-diff --target android --json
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
