# OmniPilot CLI Playbook for AI Agents

Always pass `--json` in automated scripts for deterministic machine parsing.

## 1. Daemon, Pairing & Multi-Device Inspection

```bash
# Start background daemon (127.0.0.1:8765 by default)
omnic serve --daemon --idle-timeout 3600 --json

# Mint a single-use pairing URL (/?code=XXXX-XXXX)
omnic pair --json

# Inspect connected devices & capabilities
omnic devices --json
omnic status --json
omnic device-info --target windows --json
```

## 2. Fast Perception (Observe-First)

```bash
# Ultra-compact dense snapshot (strips class prefixes, saves ~60-80% tokens)
omnic observe --compact --format dense --target android

# Compact text snapshot (5x-10x fewer tokens than raw JSON bounds)
omnic observe --compact --format text --target android

# Return only added/changed/removed elements vs last cached snapshot
omnic observe --compact --diff --format text --target android

# Interactive elements only + tiny JPEG thumbnail saved to disk
omnic observe --interactive-only --screenshot thumb --target android --json

# Stream NDJSON deltas whenever UI hash changes
omnic observe --watch --interval-ms 250 --max-events 20 --format text --target android

# Wait for condition without screenshot polling
omnic wait-for --text-contains "Done" --timeout-ms 30000 --target android --json
omnic wait-for --text-gone "Loading" --package com.example.app --timeout-ms 15000 --json

# Instant System 1 local UI query / region hash watch
omnic query count --text "Item" --contains --target android --json
omnic region --x 200 --y 600 --w 400 --h 260 --watch --timeout-ms 5000 --target android --json
```

## 2b. OmniScript (`.omni`), Batched Draw, Multi-Field Form & History

See [`omniscript-and-draw.md`](./omniscript-and-draw.md) for copy-paste Google Keep, Space & Rocket painting, Slides/Docs, and gaming recipes.

```bash
# Lint, run & profile flat zero-AST OmniScript (67 instructions)
omnic script --file ./task.omni --lint --json
omnic script --file ./task.omni --var title="Notes" --profile --target android --json

# Batched native drawing engine (20 primitives; zero LLM round-trip per stroke)
omnic draw --ops-file ./scene.json --dry-run --json
omnic draw --ops-file ./scene.json --batch-size 8 --gap-ms 10 --target android --json

# Multi-field focus-verified form fill & optional submit
omnic form --fields '[{"selector":{"text":"Title","contains":true},"text":"Hello","clear":true},{"selector":{"text":"Note","contains":true},"text":"World","clear":true}]' --target android --json

# Visual target highlight ring (Android & Browser) & action history export
omnic highlight --x 540 --y 960 --radius 36 --duration-ms 450 --target android --json
omnic history --limit 20 --to-script --json
omnic history --save-script my_flow --json
```

## 3. Screenshots & Audio (Visual / Game / Final Proof)

```bash
# Full PNG + paired UI JSON in ./screenshots_omniC/
omnic screenshot --target android --out-dir ./screenshots_omniC --json

# Fast downscaled JPEG crop
omnic screenshot --max-width 540 --format jpeg --quality 75 --crop 0,200,1080,1400 --target android --json

# Multi-frame motion capture stitched into a contact sheet
omnic screenshot --frames 6 --interval-ms 200 --contact-sheet --target android --json

# Raw UI tree dump
omnic ui-tree --target browser --stdout
omnic ui-tree --target android --include-all --json

# Record 5s WAV clip to ./audio_omniC/ (Android & Desktop; unsupported on Browser)
omnic audio --duration 5 --source internal --target windows --json
```

## 4. Act + Smart-Settle Observe (`--observe` / `--observe-diff`)

All core mutating commands (`tap`, `click`, `long-press`, `type`, `key`, `hotkey`, `scroll`, `swipe`, `drag`, `launch`, `open-url`) support `--observe`, `--observe-diff`, `--settle-ms <ms>`, `--speed fast|normal|human`, and `--action-id <id>`:

```bash
# Semantic selector tap + instant diff
omnic tap --text "Send" --speed fast --observe-diff --action-id tap-send-1 --target android --json

# Focus target input, clear, type, submit, and return settled screen
omnic type --into-desc "Message" --text "hello" --clear --submit --speed fast --observe --target android --json

# Launch app / open URL and wait for initial UI settle
omnic launch --package com.android.settings --speed fast --observe --target android --json
omnic open-url --url "https://example.com" --speed fast --observe --target browser --json

# Scroll / swipe / drag / hotkey + instant observe
omnic scroll --direction down --amount 5 --speed fast --observe-diff --target browser --json
omnic swipe --x1 540 --y1 1700 --x2 540 --y2 500 --duration 350 --observe-diff --target android --json
omnic drag --x1 200 --y1 300 --x2 650 --y2 300 --duration 400 --observe --target windows --json
omnic hotkey --keys CTRL+SHIFT+T --speed fast --observe --target browser --json

# Timeout safety check (NEVER blind-retry unknown mutating actions)
omnic action-status --action-id tap-send-1 --target android --json

# Reversible keep-awake session lease
omnic screen-keep-awake on --timeout-min 15 --target android --json
omnic screen-keep-awake status --target android --json
omnic screen-keep-awake off --target android --json
```

## 5. Multi-Step Workflows & Parameterized Macros

Macros are saved in `~/.omnipilot/macros/<name>.json` with strict name sanitization (no path traversal) and `{{var}}` substitution:

```bash
# Run inline workflow
omnic workflow --steps '[{"type":"launch","packageName":"com.android.settings"},{"type":"wait_for","textContains":"Network","timeoutMs":8000}]' --speed fast --json

# Save a parameterized macro (does not execute)
omnic workflow --save open_search --description "Search in current app" \
  --steps '[{"type":"tap_selector","selector":{"contentDesc":"Search"}},{"type":"type","text":"{{query}}","submit":true}]' --json

# List / replay / delete macros
omnic workflow --list-macros --json
omnic workflow --run open_search --var query=weather --speed fast --target android --json
omnic workflow --delete-macro open_search --json
```

## 6. Gaming & Multi-Touch Recipes

```bash
# Smooth pointer trajectory (Desktop & Browser)
omnic move --waypoints '[[100,200],[280,260],[460,340]]' --duration 400 --human --target browser --json

# Pinch / Rotate / Multi-Tap / Two-Finger Swipe
omnic pinch --x 540 --y 1100 --scale 1.6 --human --target android --json
omnic rotate --x 540 --y 1100 --angle 45 --radius 200 --human --target android --json
omnic multi-tap --point 300,1500 --point 800,1500 --duration 60 --human --target android --json
omnic two-finger-swipe --x1 540 --y1 1500 --x2 540 --y2 700 --spacing 160 --human --target android --json

# Virtual Joystick + Concurrent Action Buttons (0=right, 90=up, 180=left, 270=down)
omnic joystick --x 260 --y 1650 --angle 45 --distance 140 --move-ms 120 --hold-ms 700 \
  --buttons '[{"x":950,"y":1700,"atMs":200,"durationMs":60}]' --human --target android --json

# Choreographed Combo (max 50 steps, --repeat 1..20, 60s cap)
omnic combo --steps '[{"type":"tap","x":500,"y":900},{"type":"wait","durationMs":150},{"type":"type","text":"hello","submit":true}]' --target android --json
omnic rapid-tap --x 700 --y 1600 --count 8 --interval-ms 40 --human --target android --json
```

## 7. Windows, Browser Tabs, Clipboard, Files & Gated Shell

```bash
# Desktop windows / Browser tabs
omnic windows list --target windows --json
omnic windows focus --title "Visual Studio Code" --target windows --json
omnic browser tabs --target browser --json
omnic browser new-tab --url "https://example.com" --target browser --json
omnic browser close-tab --tab-id 2 --target browser --json
omnic browser back --target browser --json
omnic browser forward --target browser --json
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
