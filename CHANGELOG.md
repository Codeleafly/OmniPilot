# Changelog

All notable changes to OmniPilot are documented in this file.

## [1.0.2] - 2026-12-20

### Added
- **Zero-dependency MCP stdio server (`omnipilot-mcp`)**: JSON-RPC 2.0 server (`2025-11-25`, compatible with `2025-06-18`, `2025-03-26`, `2024-11-05`) reusing the running `omnipilot serve` daemon with **18** annotated tools (`omni_status`, `omni_devices`, `omni_observe`, `omni_tap`, `omni_click`, `omni_type`, `omni_key`, `omni_scroll`, `omni_swipe`, `omni_launch`, `omni_open_url`, `omni_workflow`, `omni_wait_for`, `omni_screenshot`, `omni_action_status`, `omni_screen_keep_awake`, `omni_clipboard`, `omni_device_info`).
- **Fast observe-first loop (`observe`, `wait-for`, `workflow`, `action-status`, `screen-keep-awake`)**: Compact UI trees with deterministic refs (`e1..eN`), token-saving `--format text`, structural `--diff`, live NDJSON `--watch` delta stream, and zero-PNG condition waiting (Android `uiEventSeq`, Browser `MutationObserver`, Desktop polling).
- **Semantic selectors & idempotency**: Target UI elements by `--text`, `--content-desc`, `--resource-id`, `--class-name`, `--ref`, and `--nth` (`selector.*` on wire/MCP) with `ERR_AMBIGUOUS_TARGET` candidate reporting; track actions with `--action-id` and inspect uncertain timeouts via `action-status`.
- **Parameterized macros**: Save, list, run, and delete reusable workflows in `~/.omnipilot/macros/<name>.json` with `{{var}}` substitution and strict name sanitization.
- **Enhanced `screenshot` options**: Optional `--max-width`, `--quality`, `--format jpeg`, `--crop x,y,w,h`, `--frames`, `--interval-ms`, and Android `--contact-sheet` grid stitching while preserving default full-resolution PNG + paired JSON output.
- **Android `KeepAwakeManager`**: Reversible `WAKE_LOCK` session lease (capped at 15 min; auto-released on pause/disconnect/timeout).
- **Upgraded Agent Skill (`.agents/skills/omnipilot/`)** including `references/mcp-playbook.md`, plus zero-dependency benchmark runner (`cli/scripts/benchmark.mjs`).
- Expanded protocol surface: **39** CLI commands, **34** wire `DEVICE_COMMANDS`, **18** MCP tools, and **17** `ERROR_CODES`.

### Faster
- Single-call act+verify via `--observe` / `--observe-diff` / `--settle-ms` / `--speed fast|normal|human` across mutating CLI commands and MCP tools (smart UI hash settling replaces blind sleeps).
- Agent-side batch execution in `workflow` (up to 50 steps in a single round-trip) with CLI sequential fallback for older agents.
- Token usage lowered via compact text observations and structural diffs instead of repeated full PNGs.

### Fixed
- **Desktop (`desktop/`)**: Fixed `screenshot` JPEG/PNG MIME mismatch on fallback; added `actionId` failure caching, workflow-level `actionId`, `click` (coordinate path) caching, stale `actionOrder` deduplication, pause checks in `workflow`, `computeObserveDiff`, and `returnObserve` across input/launch/open_url handlers.
- **Browser Extension (`extension/`)**: Fixed stale `selector.ref` matching the whole DOM in `content.js`; made `wait_for` abort on Pause with case-insensitive matching; preserved `error.details` (`candidates`) over the wire; added `OffscreenCanvas` screenshot `maxWidth`/`crop`/`format: "jpeg"` transforms, `long_press` selector/observe support, failure caching, pause-aware `workflow`, and `observe` hash/diff.
- **Android (`android/`)**: Implemented missing `workflow` step handlers (`long_press`, `click`, `move`, `open_url`, `clipboard`, `scroll`, `observe`, `screenshot`/`capture_series`), pause-aware workflow/wait delays, structured step error codes, failure caching + `action_status` errors, `click` selector support, `compact`/`interactiveOnly` filtering in `observe`, and `returnObserve` across core actions.
- **CLI & MCP**: Fixed `smartSettleObserve` / `smartSettle` so `--observe-diff` / `observeDiff: true` computes actual diffs against the pre-action snapshot; corrected `workflow --help` wording for `--save`.

### Notes
- **Keep-awake platform scope**: Android holds a reversible hardware `WAKE_LOCK` (capped at 15 min, never modifies `SCREEN_OFF_TIMEOUT` or bypasses a secure lockscreen). Desktop currently uses a software lease (OS display sleep inhibition is best-effort per platform). Browser reports `supported: false` because extensions cannot control OS screen timeout.
- **Android `versionCode`**: Bumped from `3` to `4` (`versionName = "1.0.2"`).

## [1.0.0] - 2026-12-15

- Initial cross-platform release with zero-dependency CLI (`omnipilot` / `omnic`), Chromium MV3 Browser Extension, Go desktop agents (Windows, Linux, macOS), and native Android companion app (`github` APK / `play` AAB flavors).
