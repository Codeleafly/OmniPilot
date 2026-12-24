# Changelog

All notable changes to OmniPilot are documented in this file.

## [1.0.2] - 2026-12-24

### Added
- **Flat Zero-AST OmniScript Micro-DSL (`cli/src/engine/omniscript.js`, `expr.js`)**: Zero-eval scripting language with **67** instructions (`launch`, `open_url`, `tap`, `click`, `type`, `fill_form`, `select_all_replace`, `type_batch`, `burst_tap`, `aim_drag`, `scroll_to`, `swipe_to_text`, `pinch_zoom`, `hold_until`, `dismiss_if`, `dismiss_keyboard`, `back_until_pkg`, `find`, `exists`, `count`, `extract_text`, `get_attr`, `dump_table`, `checkpoint`, `diff_since`, `assert*`, `if_visible`/`if_not_visible`/`else`, `repeat`, `while_visible`, `until_visible`, `try`/`catch`/`break`/`end`, `draw`/`paint`, `region_hash`, `watch_region`, `highlight`, `let`/`var`/`log`). Managed via `omnic script` (`--file`, `--code`, `--run`, `--save`, `--list`, `--show`, `--delete`, `--export`, `--import`, `--dry-run`/`--lint`, `--profile`, `--var`) and `omni_script` MCP tool.
- **High-Speed Batched Drawing / Painting Engine (`cli/src/engine/draw.js`)**: Zero-LLM-round-trip native stroke batching with **20** geometry primitives (`line`, `polyline`, `rect`, `fill_rect`, `triangle`, `polygon`, `fill_poly`, `circle`, `fill_circle`, `ellipse`, `arc`, `bezier`, `cross`, `star`, `dot`, `scatter_dots`, `grid`, `spiral`, `svg_path`, `stroke_batch`), SVG path-lite parser, seeded PRNG, and cost estimator. Exposed via `omnic draw`, `omni_draw`, and wire command `draw` across Android, Desktop, and Browser.
- **New Cross-Platform Wire Commands & CLI/MCP Tools**:
  - `draw` (batched native strokes), `region_hash` (fast cropped pixel/DOM change hash), `fill_form` (sequential focus-verified multi-field fill + optional submit), and `highlight` (click-through target highlight ring on Android & Browser; honest `ERR_UNSUPPORTED` on headless Desktop).
  - CLI commands: `script`, `draw`, `form`, `region`, `highlight`, `query` (System 1 local UI query & extractor), and `history` (daemon action recorder with `--to-script` / `--save-script` export).
  - **24** annotated MCP tools in `omnipilot-mcp` (up from 18): added `omni_script`, `omni_draw`, `omni_form`, `omni_region`, `omni_highlight`, and `omni_query`.
- **Workflow v2 & Token-Saving Perception**:
  - Added branching/looping/reflex workflow steps (`if_visible`, `if_not_visible`, `repeat_until`, `retry`, `scroll_to`, `dismiss_if`, `wait_stable`, `burst_tap`, `dismiss_keyboard`, `select_all_replace`, `type_batch`, `assert_text`, `assert_not_text`, `assert_pkg`, `assert_changed`, `back_until_pkg`, `draw`, `region_hash`, `fill_form`, `highlight`).
  - Added `--format dense` on `observe` / `omni_observe` to strip verbose class prefixes and save ~60–80% tokens, plus stale `ref` auto-rebind and `SmartDiffTracker` helpers.
- **Zero-dependency MCP stdio server (`omnipilot-mcp`)**: JSON-RPC 2.0 server (`2025-11-25`, compatible with `2025-06-18`, `2025-03-26`, `2024-11-05`) reusing the running `omnipilot serve` daemon.
- **Fast observe-first loop (`observe`, `wait-for`, `workflow`, `action-status`, `screen-keep-awake`)**: Compact UI trees with deterministic refs (`e1..eN`), `--format text|dense`, structural `--diff`, live NDJSON `--watch` delta stream, zero-PNG condition waiting (Android `uiEventSeq`, Browser `MutationObserver`, Desktop polling), semantic selectors, idempotent `--action-id`, and parameterized macros (`~/.omnipilot/macros/<name>.json`).
- **Enhanced `screenshot` options**: Optional `--max-width`, `--quality`, `--format jpeg`, `--crop x,y,w,h`, `--frames`, `--interval-ms`, and Android `--contact-sheet` grid stitching while preserving default full-resolution PNG + paired JSON output.
- **Material You / Material 3 Android UI Redesign (`android/`)**: Full Jetpack Compose Material You redesign with dynamic color, edge-to-edge dashboard, live connection telemetry (real auth RTT, keep-awake mode), permission progress indicator, collapsible security settings, polished `RestrictedSettingsSheet` & dialogs, and **25** crisp VectorDrawable UI icons (`res/drawable/ic_*.xml`), removing the unused `material-icons-extended` dependency.
- **Polished Browser Extension Dark/Light Popup (`extension/`)**: Refined Manifest V3 popup UI with dark/light theme support, debounced URL/toggle saves, and clearer status/safety affordances.
- **Upgraded Agent Skill (`.agents/skills/omnipilot/`)**: Added `references/omniscript-and-draw.md` and refreshed `SKILL.md` + all references with 1-call OmniScript, batched `draw` canvas painting, form fill, Slides/Docs, and gaming/region-hash recipes (strictly zero `.py` files).
- **Zero-dependency benchmark runner (`cli/scripts/benchmark.mjs`)**.
- **Exact protocol surface**: **46** CLI commands, **38** wire `DEVICE_COMMANDS`, **24** MCP tools, **17** `ERROR_CODES`, **67** OmniScript instructions, **20** draw primitives, and **25** new Android VectorDrawable icons.

### Faster
- Single-call act+verify via `--observe` / `--observe-diff` / `--settle-ms` / `--speed fast|normal|human` across mutating CLI commands and MCP tools (smart UI hash settling replaces blind sleeps).
- Zero-LLM-round-trip painting and scripting via `omni_draw` / `omni_script` / `workflow v2` (up to 50 workflow steps or batched draw strokes per round-trip).
- `--format dense` and `--diff` cut observation token overhead dramatically compared to full JSON bounds or repeated full PNGs.

### Fixed
- **Live QA & Cross-Platform Parity (Agent 1)**: Fixed focus-verified `type` preventing Title+Body concatenation in Google Keep across Android, Desktop, and Browser; added context-change settle after `launch`/`open_url`; retried transient empty frames after `BACK`.
- **Android UI & Runtime Fixes (Agent 3)**: Fixed real auth RTT reporting, dangling foreground notification lifecycle on disconnect, dismissible error banners & log clearing, accurate keep-awake mode telemetry (`accessibility_overlay` | `partial_wakelock` | `none`), persisted UI preferences, and Browser Extension popup keystroke debounce.
- **Final Audit & Parity Fixes (Agent 4)**:
  - Advertised `draw`, `region_hash`, `fill_form`, and `highlight` in Android `Capabilities.BASE_ANDROID` and Browser Extension `CAPABILITIES`, and advertised `observe`, `wait_for`, `workflow`, `action_status`, `screen_keep_awake`, `draw`, `region_hash`, `fill_form` in Desktop `desktopCapabilities()` / `WindowsDriver.Capabilities()`.
  - **Android (`PilotForegroundService.kt`)**: Fixed `fill_form` silently returning `submitted: true` when `submitSelector` failed to match or was ambiguous (now throws `ERR_TARGET_NOT_FOUND` / `ERR_AMBIGUOUS_TARGET` and reports actual tap result); implemented `submit` / `submitSelector` in workflow `fill_form` steps; checked pause signal on `burst_tap` delay.
  - **Browser Extension (`extension/src/content.js`)**: Fixed `fill_form` ignoring failed `submitSelector` / `ENTER` submit results.
  - **Desktop (`desktop/internal/protocol/superfast.go`, `desktop/internal/agent/superfast.go`)**: Accepted `format: "dense"` in `ParseObserve`; validated `submitSelector` in `ParseFillForm`; clamped `batchSize` (`<= 10`) and `gapMs` (`<= 500`) in `ParseDraw`; checked `Tap` / `Swipe` errors in `executeDraw` instead of silently inflating `dispatched`.
- **Earlier v1.0.2 Hardening**: Fixed Desktop screenshot JPEG/PNG MIME mismatch, `actionId` failure caching & pause checks; Browser stale `selector.ref`, `wait_for` pause abort, `error.details` forwarding, and `OffscreenCanvas` transforms; Android workflow step handlers & `KeepAwakeManager` overlay/wakelock lifecycle; CLI `smartSettleObserve` diff computation.

### Notes
- **Keep-awake platform scope**: Android holds a reversible `TYPE_ACCESSIBILITY_OVERLAY` (`FLAG_KEEP_SCREEN_ON`) with `PARTIAL_WAKE_LOCK` fallback (capped at 15 min, never modifies `SCREEN_OFF_TIMEOUT` or bypasses a secure lockscreen). Desktop uses a software lease. Browser reports `supported: false`.
- **Android `versionCode`**: Bumped from `4` to `5` (`versionName = "1.0.2"`) so devices cleanly upgrade over the earlier `v1.0.2` APK.
