# Getting Started with OmniPilot (`v1.0.2`)

This guide walks through installing the **OmniPilot CLI (`omnipilot` / `omnic`)**, starting the multi-device WebSocket daemon, pairing your devices (**Android**, **Windows/Linux/macOS**, and **Chromium Browsers**), and setting up a production **VPS `wss://` TLS reverse proxy**.

---

## 1. Install the CLI (`omnipilot` / `omnic`)

**Requirement:** Node.js `>= 20.0.0` (zero external `npm` runtime dependencies). Works on Linux, macOS, Windows, VPS servers, and Termux.

### Option A — From a Cloned Repository

```bash
git clone https://github.com/Codeleafly/OmniPilot.git
cd OmniPilot
npm install -g ./cli
```

*(For local development, `npm link` inside `cli/` also registers `omnipilot` and `omnic` globally.)*

### Option B — From a GitHub Release Archive

Download `omnipilot-cli-v1.0.2.tar.gz` from [GitHub Releases](https://github.com/Codeleafly/OmniPilot/releases) and install globally:

```bash
npm install -g ./omnipilot-cli-v1.0.2.tar.gz
```

*(On older Termux environments without `termux-exec`, run `termux-fix-shebang "$(command -v omnipilot)"` if the shebang needs patching.)*

### Verify Installation

```bash
command -v omnipilot omnic
omnipilot --version   # prints: 1.0.2
omnic --help
```

---

## 2. Start the Multi-Device Daemon (`serve`)

### Foreground Mode (Local Testing)

```bash
omnic serve
```

Example output:

```text
OmniPilot WebSocket server listening on 127.0.0.1:8765
Connect URL (paste into OmniPilot Android/Desktop/Browser agent):
  ws://127.0.0.1:8765/?code=K9M4-P2X7
Run "omnipilot pair" to issue additional single-use device pairing URLs.
Press Ctrl+C or run "omnipilot stop" to shut down.
```

### Background Daemon Mode

```bash
omnic serve --daemon --idle-timeout 3600
```

- Stores daemon metadata (`0600`) and Unix IPC socket in `~/.omnipilot/` (override directory with `OMNIPILOT_HOME`).
- Background logs are written to `~/.omnipilot/daemon.log`.
- Issue extra single-use pairing URLs (`/?code=XXXX-XXXX`) anytime:
  ```bash
  omnic pair
  ```
- Inspect active connections and stop the daemon:
  ```bash
  omnic devices
  omnic status
  omnic stop
  ```

---

## 3. Connect Your Companion Targets

### A. Android (`dev.omnipilot.app`)

1. Download `app-github-release.apk` (All-Files storage) from [GitHub Releases](https://github.com/Codeleafly/OmniPilot/releases) or install the `play` flavor build (Scoped Storage / SAF).
2. Open **OmniPilot**, paste the smart URL from `omnic serve` / `omnic pair` (or tap **Paste**).
3. If connecting over plaintext `ws://` (localhost, USB/LAN IP, or direct VPS IP testing), check **Allow insecure ws:// (VPS IP / local testing)**.
4. Tap **Connect** and grant the native permissions you need:
   - Enable **Accessibility Service** (*OmniPilot Automation Bridge*, using Android 13+ **Allow restricted settings** if sideloaded) for UI trees, gestures, `launch`, and Android 11+ screenshots.
   - Optionally enable **OmniPilot Keyboard** IME for full modifier chords (`CTRL+W`, `ALT+TAB`, `F1..F24`) and direct typing.
   - Optionally grant **Screen & Internal Audio** (`MediaProjection`) for Android 8–10 screenshots, `--method projection`, or internal audio capture, and **File Access** (`github` All Files / `play` SAF) for `files` commands.

See [ANDROID_GUIDE.md](./ANDROID_GUIDE.md) for the full Android permission matrix and `github` vs `play` flavor details.

### B. Desktop Agent (`omnipilot-agent` on Windows, Linux, macOS)

Download the prebuilt binary for your OS/architecture from [GitHub Releases](https://github.com/Codeleafly/OmniPilot/releases):
- `omnipilot-agent-windows-amd64.exe`
- `omnipilot-agent-linux-amd64` / `omnipilot-agent-linux-arm64`
- `omnipilot-agent-darwin-arm64` / `omnipilot-agent-darwin-amd64`

Or build from `desktop/` (Go `1.24`, zero external `go.mod` dependencies):

```bash
# Windows / Linux (pure Go)
cd desktop && CGO_ENABLED=0 go build -o omnipilot-agent ./cmd/omnipilot-agent

# macOS (requires CGo + Apple system frameworks)
cd desktop && CGO_ENABLED=1 go build -o omnipilot-agent ./cmd/omnipilot-agent
```

Connect the agent:

```bash
# Recommended: TLS wss://
omnipilot-agent --url "wss://pilot.yourdomain.com/?code=K9M4-P2X7"

# Local / direct ws:// testing (requires explicit opt-in)
omnipilot-agent --url "ws://127.0.0.1:8765/?code=K9M4-P2X7" --allow-insecure-ws

# Optional: allow gated remote shell execution
omnipilot-agent --url "wss://pilot.yourdomain.com/?code=K9M4-P2X7" --allow-shell
```

See [DESKTOP_AND_BROWSER_GUIDE.md](./DESKTOP_AND_BROWSER_GUIDE.md) for OS-specific permissions, Linux X11/Wayland utilities, and global hotkeys.

### C. Chromium Browser Extension (`extension/` — OmniPilot Browser Bridge)

Works on **Chrome, Edge, Brave, Opera, and Vivaldi** (Manifest V3, zero dependencies):

1. Clone the repository (`extension/`) or download & unzip `omnipilot-browser-extension-v1.0.2.zip`.
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, click **Load unpacked**, and select the `extension/` folder.
3. Click the **OmniPilot Browser Bridge** toolbar icon, paste the connect URL, enable **Allow insecure ws://** if using `ws://`, and click **Connect**.

---

## 4. Install the Agent Skill (`.agents/skills/omnipilot`)

If you use an AI coding agent (**Antigravity, Claude Code, OpenAI Codex, Gemini CLI, Cursor**), install the repository's built-in `agentskills.io` skill so the agent automatically knows OmniPilot's perceive-act loop, Android Native & IME controls, and safety rules:

```bash
# Universal / Codex / Antigravity user-level skills directory
mkdir -p ~/.agents/skills
cp -r ./OmniPilot/.agents/skills/omnipilot ~/.agents/skills/omnipilot

# Claude Code user-level skills directory
mkdir -p ~/.claude/skills
cp -r ./OmniPilot/.agents/skills/omnipilot ~/.claude/skills/omnipilot
```

*(If running inside the cloned `OmniPilot` repo directory, agents that scan `.agents/skills/` discover `.agents/skills/omnipilot/SKILL.md` automatically.)*

---

## 5. Production VPS Setup (`wss://` Reverse Proxy)

Keep `omnic serve` bound to `127.0.0.1` and terminate TLS at Caddy or Nginx:

```bash
omnic serve --host 127.0.0.1 --port 8765 --public-url wss://pilot.yourdomain.com --daemon --idle-timeout 0
```

### Caddy (`Caddyfile`)

```caddyfile
pilot.yourdomain.com {
    reverse_proxy 127.0.0.1:8765
}
```

### Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name pilot.yourdomain.com;

    ssl_certificate     /etc/letsencrypt/live/pilot.yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/pilot.yourdomain.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 3600s;
    }
}
```

> **Direct IP `ws://` Testing:** If you must expose plain `ws://<VPS_IP>:8765` temporarily without TLS, pass `--host 0.0.0.0 --port 8765 --public-url ws://<VPS_IP>:8765` and explicitly opt in on each client (`Allow insecure ws://` or `--allow-insecure-ws`). Always prefer `wss://` in production.

---

## 6. First Smoke Test (and Optional MCP Setup)

```bash
omnic devices --json
omnic observe --compact --format text
omnic screenshot --json
```

This saves `./screenshots_omniC/shot_<timestamp>.png` and `./screenshots_omniC/shot_<timestamp>.json` in your current working directory. For MCP-capable AI agents (Claude Code, Antigravity, Cursor, Codex), point your client at `omnipilot-mcp` (**24** annotated stdio tools reusing the same daemon). Next, read [AI_AGENT_GUIDE.md](./AI_AGENT_GUIDE.md), [CLI_REFERENCE.md](./CLI_REFERENCE.md), [`.agents/skills/omnipilot/references/mcp-playbook.md`](../.agents/skills/omnipilot/references/mcp-playbook.md), or [`.agents/skills/omnipilot/references/omniscript-and-draw.md`](../.agents/skills/omnipilot/references/omniscript-and-draw.md).
