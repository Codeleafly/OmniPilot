# OmniPilot MCP Playbook (`omnipilot-mcp`)

Zero-dependency stdio JSON-RPC 2.0 MCP server (protocol `2025-11-25`, compatible with `2025-06-18`, `2025-03-26`, `2024-11-05`). Reuses the running local `omnipilot serve` daemon via IPC — **never starts a second WebSocket server**.

## 1. Client Configuration

Add `omnipilot-mcp` to your MCP client config (Claude Code, Antigravity, Cursor, Codex, etc.):

```json
{
  "mcpServers": {
    "omnipilot": {
      "command": "omnipilot-mcp",
      "args": [],
      "env": {
        "OMNIPILOT_TARGET": "android"
      }
    }
  }
}
```

Or run directly from the repo without global install:

```json
{
  "mcpServers": {
    "omnipilot": {
      "command": "node",
      "args": ["/path/to/OmniPilot/cli/bin/omnipilot-mcp.js", "--out-dir", "./screenshots_omniC"]
    }
  }
}
```

Flags / env overrides:
- `--target <dev>` / `OMNIPILOT_TARGET`: default target device ID, platform, or name.
- `--out-dir <path>` / `OMNIPILOT_OUT_DIR`: screenshot output directory (default `./screenshots_omniC`).
- `OMNIPILOT_HOME`: override state & macros directory (default `~/.omnipilot`).

**Prerequisite:** Start the daemon first (`omnic serve --daemon --idle-timeout 3600`) and pair your device(s).

## 2. Tool Inventory (18 Tools)

| Tool | Read-Only | Default `returnObserve` | Purpose |
|---|---:|---:|---|
| `omni_status` | yes | — | Daemon PID, WS host/port, connected devices & latency |
| `omni_devices` | yes | — | List connected Android/Windows/Linux/macOS/Browser targets |
| `omni_device_info` | yes | — | Platform, screen dims, battery, permissions, keep-awake, lock & pause state |
| `omni_observe` | yes | — | Fast compact UI tree (`format:"text"` default), refs `[e1]..[eN]`, `diff`, optional `screenshot:"thumb"` (`includeImage:false` default) |
| `omni_wait_for` | yes | — | Wait for `text`, `textContains`, `textGone`, `contentDesc*`, `resourceId`, `packageName`, `className` (zero screenshot polling) |
| `omni_screenshot` | yes | — | Capture PNG/JPEG (optional `maxWidth`, `quality`, `format`, `crop`, `frames`, `contactSheet`), save image + paired JSON, return MCP `image` block (`includeImage:true` default) |
| `omni_action_status` | yes | — | Check daemon/device idempotency cache for `actionId` after timeout |
| `omni_tap` | no | `true` | Tap by `selector` (preferred) or `(x,y)`, optional `durationMs` (600+ = long-press), `human`, `jitter` |
| `omni_click` | no | `true` | Mouse click by `selector` or `(x,y)`, `button: left|right|middle`, `clicks: 1..5` |
| `omni_type` | no | `true` | Type `text`, optional target `selector`, `clear`, `submit`, `mode: auto|paste|step`, `delayMs`, `human` |
| `omni_key` | no | `true` | Navigation key or chord (`HOME`, `BACK`, `CTRL+W`, `CTRL+SHIFT+T`, `ALT+TAB`, `F5`), `action: press|down|up`, `repeat` |
| `omni_scroll` | no | `true` | Scroll by `direction`+`amount` or `dx`/`dy` at optional `(x,y)` |
| `omni_swipe` | no | `true` | Swipe/drag `(x1,y1)->(x2,y2)`, optional `holdStartMs`, `holdEndMs`, `curve`, `jitter`, `human` |
| `omni_launch` | no | `true` | Launch app by `packageName`, `component`, or desktop `app` (+ `args`) |
| `omni_open_url` | no | `true` | Open `http://` or `https://` URL (dangerous schemes blocked) |
| `omni_workflow` | no | `finalObserve:true` | Execute inline `steps`, or `saveAs` / `macro` / `vars` / `listMacros` / `deleteMacro`; text output includes failed step error details & `finalObserve` snapshot |
| `omni_screen_keep_awake` | no (idempotent) | — | Reversible keep-awake lease: `on`, `off`, `status`, optional `timeoutMin` (1..120); Android reports `mode`: `accessibility_overlay` \| `partial_wakelock` \| `none` |
| `omni_clipboard` | no | — | `action: "get"` or `action: "set"` with `text` |

## 3. High-Speed Agent Loop Patterns

### Single-Call Act + Verify (Default)
Every mutating tool accepts:
- `speed`: `"fast"` (400ms settle), `"normal"` (1000ms settle, default), `"human"` (1800ms settle + natural timing)
- `returnObserve`: `true` by default — executes action, smart-settles UI hash, and returns updated compact text tree in **one round-trip**
- `observeDiff`: `true` returns only added/changed/removed elements (minimal tokens)
- `actionId`: optional idempotency key for safe timeout checks

```json
{ "tool": "omni_tap", "arguments": { "selector": { "text": "Settings" }, "speed": "fast", "observeDiff": true, "actionId": "open-settings-1" } }
```

### Batch Multi-Step Workflow (Fastest)
```json
{
  "tool": "omni_workflow",
  "arguments": {
    "speed": "fast",
    "steps": [
      { "type": "launch", "packageName": "com.android.settings" },
      { "type": "wait_for", "textContains": "Network", "timeoutMs": 8000 },
      { "type": "tap_selector", "selector": { "text": "Network", "contains": true } }
    ]
  }
}
```

### Parameterized Macro Save & Replay
Stored securely in `~/.omnipilot/macros/<name>.json` (strict name validation blocks path traversal):
```json
{ "tool": "omni_workflow", "arguments": { "saveAs": "search_app", "description": "Open search and type query", "steps": [{ "type": "tap_selector", "selector": { "contentDesc": "Search" } }, { "type": "type", "text": "{{query}}", "submit": true }] } }
```
Replay:
```json
{ "tool": "omni_workflow", "arguments": { "macro": "search_app", "vars": { "query": "weather" }, "speed": "fast" } }
```

### Timeout & Cancellation Semantics
- **In-flight cancel:** sending MCP `notifications/cancelled` with `{ requestId }` aborts active waits and local IPC calls immediately.
- **On `ERR_TIMEOUT` with `actionId`:** call `omni_action_status({ actionId })` first. If `status === "unknown"`, **do NOT blind-retry**; observe the current screen (`omni_observe`) to verify whether the action already landed.
- **Structured errors:** tool failures return `isError: true` with `structuredContent: { ok: false, error: { code, message, details } }` (including `details.candidates` for `ERR_AMBIGUOUS_TARGET`).
- **Stdio discipline:** stdout contains ONLY newline-delimited JSON-RPC 2.0 frames; diagnostics go exclusively to stderr.
