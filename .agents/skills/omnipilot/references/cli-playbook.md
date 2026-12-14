# OmniPilot CLI Playbook for AI Agents

All examples assume `--json` for deterministic machine parsing.

## 1. Multi-Device Setup & Inspection

```bash
# Start background daemon (127.0.0.1:8765 by default)
omnic serve --daemon --idle-timeout 3600 --json

# Mint another single-use pairing URL (/?code=XXXX-XXXX)
omnic pair --json

# Inspect connected devices & capabilities
omnic devices --json
omnic status --json
omnic device-info --target windows --json
```

## 2. Capture & UI Inspection

```bash
# Paired PNG + UI JSON in ./screenshots_omniC/
omnic screenshot --target android --out-dir ./screenshots_omniC --json
omnic screenshot --target browser --json
omnic screenshot --target windows --no-ui --name desktop_shot --json

# UI tree only (write to stdout or file)
omnic ui-tree --target browser --stdout
omnic ui-tree --target android --include-all --json

# Record 5s WAV clip to ./audio_omniC/ (Android & Desktop; unsupported on Browser)
omnic audio --duration 5 --source internal --target windows --json
```

## 3. Pointer, Touch, Keyboard & Gaming Recipes

```bash
# Click / Tap
omnic tap --x 540 --y 1200 --human --target android --json
omnic click --x 420 --y 310 --button right --clicks 1 --target windows --json

# Smooth pointer trajectory (Desktop & Browser Extension)
omnic move --waypoints '[[100,200],[280,260],[460,340]]' --duration 400 --human --target browser --json

# Scroll
omnic scroll --x 600 --y 500 --direction down --amount 5 --human --target browser --json

# Swipe / Drag & Drop
omnic swipe --x1 540 --y1 1700 --x2 540 --y2 500 --duration 350 --curve 120 --human --target android --json
omnic drag --x1 200 --y1 300 --x2 650 --y2 300 --duration 400 --target windows --json

# Type & Key / Hotkey
omnic type --text "OmniPilot v1.0.0" --clear --submit --mode step --human --target browser --json
omnic hotkey --keys CTRL+SHIFT+T --target browser --json
omnic key --key BACK --target android --json

# Virtual Joystick + Concurrent Action Buttons (0=right, 90=up)
omnic joystick --x 260 --y 1650 --angle 45 --distance 140 --move-ms 120 --hold-ms 700 \
  --buttons '[{"x":950,"y":1700,"atMs":200,"durationMs":60}]' --human --target android --json

# Choreographed Combo (max 50 steps, --repeat 1..20, 60s cap)
omnic combo --steps '[{"type":"tap","x":500,"y":900},{"type":"wait","durationMs":150},{"type":"type","text":"hello","submit":true}]' --target android --json
```

## 4. Windows, Browser Tabs, Files & Gated Shell

```bash
# Desktop windows / Browser extension tabs
omnic windows list --target windows --json
omnic windows focus --title "Visual Studio Code" --target windows --json

# Browser tabs (Browser Extension only)
omnic browser tabs --target browser --json
omnic browser new-tab --url "https://example.com" --target browser --json
omnic browser close-tab --tab-id 2 --target browser --json
omnic browser reload --target browser --json

# Clipboard
omnic clipboard get --target macos --json
omnic clipboard set --text "https://example.com" --target android --json

# Root-jailed / granted file transfer (Android & Desktop)
omnic files ls --path "Downloads" --target windows --json
omnic files read --path "Downloads/report.pdf" --out-dir ./files_omniC --target windows --json
omnic files write --in ./local.txt --path "Downloads/local.txt" --target windows --json
omnic files mkdir --path "Downloads/omnipilot" --target windows --json

# Gated Desktop Shell (Desktop only; requires --allow-shell on omnipilot-agent)
omnic shell --cmd "uname -a" --target linux --json
```
