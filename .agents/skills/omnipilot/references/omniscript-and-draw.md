# OmniScript DSL & Batched Draw Engine Playbook

Use **OmniScript** (`omni_script` / `omnic script`) and the **Batched Draw Engine** (`omni_draw` / `omnic draw`) to turn 15–50 slow LLM turns into **1–2 deterministic calls** with zero AST evaluation risk (`eval` is never used).

---

## 1. Choose the Right Execution Primitive

| Task Pattern | Fastest Tool | Why |
|---|---|---|
| Single read / check screen | `omni_observe` (`format: "dense"`) | Strips class prefixes, saves ~60–80% tokens vs JSON |
| Single tap / scroll / key | `omni_tap` / `omni_scroll` / `omni_key` (`observeDiff: true`) | Single-call act + smart-settle diff |
| Multi-field login / note / settings form | `omni_form` / `omnic form` | Sequential focus-verified typing + optional submit in 1 call |
| Linear sequence + simple branching/retry | `omni_workflow` (v2, up to 50 steps) | Runs agent-side on Android/Desktop/Browser |
| Loops, variables, assertions, `try/catch`, reflexes, drawing | **`omni_script`** (`67` flat instructions, `.omni`) | Full control flow, `{{var=default}}`, `--lint` & `--profile` |
| Painting, diagrams, signatures, canvas scenes | **`omni_draw`** (`20` geometry primitives) | Compiles shapes to batched native strokes — **zero LLM round-trips per stroke** |
| Watching a canvas/game area for pixel change | `omni_region` / `omnic region --watch` | Cropped region hash with zero full-PNG cost |
| Finding/counting/extracting UI data | `omni_query` / `omnic query` | Local System 1 query (`find`, `exists`, `count`, `extract_text`, `dump_table`) |
| Recording repeated manual flows | `omnic history --save-script <name>` | Exports recent daemon actions as reusable `.omni` script |

---

## 2. Recipe 1 — 1-Call Google Keep Note (Android)

Always focus-verify multi-field notes (`Title` + `Note`) so text never concatenates into the wrong field. Save once and replay with `--var`:

```text
# keep-note.omni
launch com.google.android.keep
wait_stable --timeoutMs 2500
tap --desc "New text note" --contains
wait_stable --timeoutMs 2000
fill_form [{"selector":{"text":"Title","contains":true},"text":"{{title=Quick Note}}","clear":true},{"selector":{"text":"Note","contains":true},"text":"{{body}}","clear":true}]
key BACK
assert_text "{{title=Quick Note}}"
```

Run in **one call**:
```bash
omnic script --file ./keep-note.omni \
  --var title="Launch Checklist" \
  --var body="Ship v1.0.2, verify 10 release artifacts, update notes." \
  --profile --target android --json
```

Lint before running (zero device touches):
```bash
omnic script --file ./keep-note.omni --lint --json
```

Via MCP (`omni_script`):
```json
{
  "tool": "omni_script",
  "arguments": {
    "target": "android",
    "action": "run",
    "source": "launch com.google.android.keep\nwait_stable --timeoutMs 2500\ntap --desc \"New text note\" --contains\nwait_stable --timeoutMs 2000\nfill_form [{\"selector\":{\"text\":\"Title\",\"contains\":true},\"text\":\"{{title}}\",\"clear\":true},{\"selector\":{\"text\":\"Note\",\"contains\":true},\"text\":\"{{body}}\",\"clear\":true}]\nkey BACK",
    "vars": { "title": "Sprint Plan", "body": "Finish final audit and release v1.0.2." }
  }
}
```

---

## 3. Recipe 2 — Fast Space & Rocket Canvas Painting (`omni_draw`)

Never paint pixel-by-pixel with individual LLM `tap`/`swipe` calls (which can take hours). Select your brush/color once, then send **1 batched `omni_draw` call per color layer** (`fill_rect` zigzag scanlines + `scatter_dots` stars + `cross` sparkles + `circle`/`fill_circle` planets + `polygon`/`fill_poly` rocket).

Preview stroke count & estimated duration first with `--dry-run`:
```bash
omnic draw --ops-file ./space_bg.json --dry-run --json
```

### Layer A — Deep Space Sky + Starfield Background (`1` call)
```json
{
  "tool": "omni_draw",
  "arguments": {
    "target": "android",
    "width": 1080,
    "height": 2400,
    "batchSize": 8,
    "gapMs": 10,
    "ops": [
      { "op": "fill_rect", "x": 60, "y": 420, "w": 960, "h": 1100, "spacing": 18, "zigzag": true, "rowsPerStroke": 12, "durationMs": 220 }
    ]
  }
}
```

### Layer B — Stars, Sparkles & Ringed Planet (`1` call after selecting white/cyan)
```json
{
  "tool": "omni_draw",
  "arguments": {
    "target": "android",
    "width": 1080,
    "height": 2400,
    "batchSize": 10,
    "gapMs": 8,
    "ops": [
      { "op": "scatter_dots", "x": 80, "y": 440, "w": 920, "h": 1040, "count": 55, "seed": 42, "sparkleRatio": 0.2, "durationMs": 18 },
      { "op": "cross", "cx": 260, "cy": 610, "size": 24, "durationMs": 24 },
      { "op": "cross", "cx": 860, "cy": 560, "size": 20, "durationMs": 24 },
      { "op": "fill_circle", "cx": 820, "cy": 720, "r": 78, "spacing": 12 },
      { "op": "ellipse", "cx": 820, "cy": 720, "rx": 145, "ry": 36, "rotationDeg": -22, "segments": 32, "durationMs": 180 }
    ]
  }
}
```

### Layer C — Rocket Body, Nosecone, Fins & Flame (`1` call per color)
```json
{
  "tool": "omni_draw",
  "arguments": {
    "target": "android",
    "width": 1080,
    "height": 2400,
    "ops": [
      { "op": "fill_poly", "points": [[490, 960], [540, 820], [590, 960]], "spacing": 12 },
      { "op": "polygon", "points": [[490, 960], [590, 960], [590, 1210], [490, 1210]] },
      { "op": "triangle", "x1": 490, "y1": 1110, "x2": 430, "y2": 1230, "x3": 490, "y3": 1210 },
      { "op": "triangle", "x1": 590, "y1": 1110, "x2": 650, "y2": 1230, "x3": 590, "y3": 1210 },
      { "op": "circle", "cx": 540, "cy": 1040, "r": 26, "segments": 20 },
      { "op": "svg_path", "d": "M 510 1210 Q 540 1350 570 1210 Z", "curveSteps": 12 }
    ]
  }
}
```

> **Tip:** All `draw` ops support `normalized: true` (`0..1`) or `%` strings when targeting multiple screen sizes, plus `spiral`, `grid`, `arc`, `bezier`, `star`, `polyline`, and `stroke_batch`. Always take **one** `omni_screenshot` (`maxWidth: 540, format: "jpeg"`) after each major layer to verify placement.

---

## 4. Recipe 3 — Google Slides / Docs Rapid Deck Building

Combine `omni_script` + `fill_form` / `type_batch` + `key` shortcuts instead of bouncing back to the LLM for every bullet point:

```text
# add-slide.omni
launch com.google.android.apps.docs.editors.slides
wait_stable --timeoutMs 2500
dismiss_if --text "Got it" --contains
tap --desc "Add slide" --contains
wait_stable --timeoutMs 1500
tap --text "Title and body" --contains
wait_stable --timeoutMs 1500
tap --text "Double-tap to add title" --contains
type "{{heading}}"
tap --text "Double-tap to add text" --contains
type_batch "{{b1}}" "{{b2}}" "{{b3}}" --newline true
dismiss_keyboard
```

Run once per slide with `--var heading="..." --var b1="..." --var b2="..." --var b3="..."` (or save with `omnic script --save add_slide`).

---

## 5. Recipe 4 — Gaming & Visual Canvas Loop (Zero Full-PNG Polling)

For games, WebGL, animations, or canvas apps where UI trees are sparse:

1. **Hash the region of interest** (`omni_region`) instead of fetching full PNGs:
   ```bash
   omnic region --x 200 --y 600 --w 400 --h 260 --watch --timeout-ms 5000 --target android --json
   ```
2. **Use `burst_tap` and `aim_drag`** inside `omni_script` for fast reflexes:
   ```text
   region_hash 200 600 400 260
   watch_region 200 600 400 260 --timeoutMs 4000
   burst_tap 540 1650 --count 6 --intervalMs 35
   aim_drag 300 1400 760 1120 --ms 140
   ```
3. **Inspect motion cheaply** with JPEG contact sheets:
   ```bash
   omnic screenshot --frames 6 --interval-ms 150 --contact-sheet --max-width 540 --format jpeg --target android --json
   ```

---

## 6. Safe Recovery & Anti-Stale-Ref Rules

1. **Prefer semantic selectors over cached `ref`s** across navigation or app switches; when using `ref`, refresh `omni_observe` (`format: "dense"`) after transitions. Stale refs auto-rebind only when unambiguously matched; otherwise expect `ERR_TARGET_NOT_FOUND` or `ERR_AMBIGUOUS_TARGET` (`details.candidates`).
2. **Use `checkpoint` / `diff_since` / `assert_changed`** inside OmniScript scripts to fail fast when a screen stalls instead of blindly tapping onward.
3. **Always pass `actionId` on risky mutations** and check `omni_action_status` after `ERR_TIMEOUT` — never blind-retry when `status === "unknown"`.
4. **Honest platform limits:** `highlight` is click-through on Android & Browser, and returns `ERR_UNSUPPORTED` on headless Desktop. `screen-keep-awake` reports `supported: false` on Browser.
5. **Respect safety gates:** Stop immediately on `ERR_PAUSED_BY_USER`, `ERR_USER_DENIED`, or any CAPTCHA / anti-bot challenge — **never** attempt to solve or bypass CAPTCHAs.
