#!/usr/bin/env node

import { VERSION } from '../src/config.js';
import { ERROR_CODES, ProtocolError } from '../src/protocol/schema.js';

const MAIN_HELP = `OmniPilot CLI v${VERSION} (omnipilot / omnic)
Zero-dependency cross-platform remote automation bridge (Android, Windows, Linux, macOS, Browser).

Usage: omnipilot <command> [options]

Daemon & Multi-Device:
  serve              Start WebSocket + local IPC multi-device daemon
  pair               Issue a new single-use pairing URL for another device
  devices            List all connected Android/Windows/Linux/macOS/Browser targets
  status             Show daemon status, connected devices, and latency
  stop               Gracefully shut down running daemon

Capture & Fast Perception:
  observe            Fast compact UI tree + refs + diff + watch delta stream (default for agents)
  screenshot         Save screen PNG/JPEG (or crop/frame series) + paired UI map to ./screenshots_omniC/
  ui-tree            Dump Accessibility / UI Automation tree with bounds and centers
  audio              Record internal system playback audio (or mic) to ./audio_omniC/

Automation & Safety Control:
  script             Run, lint, profile & manage flat zero-AST OmniScript (.omni) DSL scripts
  draw               High-speed native batched drawing/painting engine (20 geometry primitives)
  form               Fast multi-field form fill with focus verification + optional submit
  region             Compute cropped region hash / watch region for change (gaming/canvas)
  highlight          Flash click-through target highlight ring overlay on screen
  query              Instant System 1 UI query (find|exists|count|extract-text|dump-table)
  history            Inspect recent daemon actions or export them as reusable OmniScript
  workflow           Execute multi-step workflow in one call (agent-side + CLI fallback)
  wait-for           Wait for UI text/desc/package/id without screenshot polling
  action-status      Check idempotency cache status for an action ID
  screen-keep-awake  Control reversible session wake-lock lease (on|off|status)

Pointer, Touch & Gaming Input:
  tap                Tap/left-click by (x, y) or semantic selector (--text/--content-desc/--ref)
  click              Mouse/pointer click by (x, y) or selector (--button left|right|middle, --clicks 1..5)
  move               Smooth Bezier pointer movement (--x --y | --waypoints)
  scroll             Scroll wheel / viewport (--direction up|down|left|right | --dx --dy)
  long-press         Long-press by (x, y) or semantic selector
  swipe              Swipe/drag between (x1, y1) and (x2, y2) (--human, --curve, --hold-start-ms, --hold-end-ms)
  drag               Drag & drop alias for swipe with precision start/end holds
  pinch              2-finger pinch/zoom centered at (x, y) (--human)
  gesture            Multi-stroke / chained multi-segment gesture JSON (--strokes | --segments)
  multi-tap          Simultaneous 2..10 finger taps (--points | --point)
  joystick           Virtual thumbstick move + hold with concurrent action buttons
  two-finger-swipe   Parallel 2-finger swipe for camera/map/system gestures
  rotate             2-finger simultaneous rotational arc around (x, y)
  combo              Choreographed input sequence or burst (--steps | --x --y --count, --repeat 1..20)
  rapid-tap          High-speed burst tap/click shorthand
  type               Type text (optional --into-* selector, --mode auto|paste|step, --observe)
  key                Send keyboard key or combo (HOME, BACK, UP, F5, CTRL+W, ALT+TAB, ...)
  hotkey             Send keyboard combination shorthand (--keys CTRL+SHIFT+T)

Apps, Windows, Browser, Shell & Files:
  launch             Launch app by package, component, or desktop app name/path
  open-url           Open URL via OS default handler
  windows            List or focus desktop windows or browser tabs (list | focus)
  browser            Control browser tabs, navigation, and gated page eval
  clipboard          Get or set device clipboard
  device-info        Show device hardware, OS, battery, keep-awake, and lock state
  files              List, read, write, or mkdir on granted device storage
  shell              Execute command on desktop agent (requires --allow-shell on agent)

Global Flags:
  --target <dev>     Target device ID, platform (android|windows|linux|macos|browser), or name
  --json             Structured JSON output
  --timeout <ms>     Request timeout in milliseconds (default: 15000)
  -v, --version      Print CLI version
  -h, --help         Show help (works per command, e.g. "omnic observe --help")
`;

// Lazy-load command modules so only the invoked command is imported (instant startup).
const COMMANDS = {
  serve: async (args) => (await import('../src/commands/serve.js')).runServeCommand(args),
  pair: async (args) => (await import('../src/commands/device.js')).runPairCommand(args),
  devices: async (args) => (await import('../src/commands/device.js')).runDevicesCommand(args),
  status: async (args) => (await import('../src/commands/device.js')).runStatusCommand(args),
  stop: async (args) => (await import('../src/commands/device.js')).runStopCommand(args),
  observe: async (args) => (await import('../src/commands/superfast.js')).runObserveCommand(args),
  script: async (args) => (await import('../src/commands/omniscript-cli.js')).runScriptCommand(args),
  draw: async (args) => (await import('../src/commands/omniscript-cli.js')).runDrawCommand(args),
  form: async (args) => (await import('../src/commands/omniscript-cli.js')).runFormCommand(args),
  region: async (args) => (await import('../src/commands/omniscript-cli.js')).runRegionCommand(args),
  highlight: async (args) => (await import('../src/commands/omniscript-cli.js')).runHighlightCommand(args),
  query: async (args) => (await import('../src/commands/omniscript-cli.js')).runQueryCommand(args),
  history: async (args) => (await import('../src/commands/omniscript-cli.js')).runHistoryCommand(args),
  workflow: async (args) => (await import('../src/commands/superfast.js')).runWorkflowCommand(args),
  'wait-for': async (args) => (await import('../src/commands/superfast.js')).runWaitForCommand(args),
  'action-status': async (args) => (await import('../src/commands/superfast.js')).runActionStatusCommand(args),
  'screen-keep-awake': async (args) => (await import('../src/commands/superfast.js')).runScreenKeepAwakeCommand(args),
  screenshot: async (args) => (await import('../src/commands/capture.js')).runScreenshotCommand(args),
  'ui-tree': async (args) => (await import('../src/commands/capture.js')).runUiTreeCommand(args),
  audio: async (args) => (await import('../src/commands/capture.js')).runAudioCommand(args),
  tap: async (args) => (await import('../src/commands/input.js')).runTapCommand(args, { isLongPress: false }),
  click: async (args) => (await import('../src/commands/input.js')).runClickCommand(args),
  move: async (args) => (await import('../src/commands/input.js')).runMoveCommand(args),
  scroll: async (args) => (await import('../src/commands/input.js')).runScrollCommand(args),
  'long-press': async (args) => (await import('../src/commands/input.js')).runTapCommand(args, { isLongPress: true }),
  swipe: async (args) => (await import('../src/commands/input.js')).runSwipeCommand(args, { isDrag: false }),
  drag: async (args) => (await import('../src/commands/input.js')).runSwipeCommand(args, { isDrag: true }),
  pinch: async (args) => (await import('../src/commands/input.js')).runPinchCommand(args),
  gesture: async (args) => (await import('../src/commands/input.js')).runGestureCommand(args),
  'multi-tap': async (args) => (await import('../src/commands/input.js')).runMultiTapCommand(args),
  joystick: async (args) => (await import('../src/commands/input.js')).runJoystickCommand(args),
  'two-finger-swipe': async (args) => (await import('../src/commands/input.js')).runTwoFingerSwipeCommand(args),
  rotate: async (args) => (await import('../src/commands/input.js')).runRotateCommand(args),
  combo: async (args) => (await import('../src/commands/input.js')).runComboCommand(args, { isRapidTap: false }),
  'rapid-tap': async (args) => (await import('../src/commands/input.js')).runComboCommand(args, { isRapidTap: true }),
  type: async (args) => (await import('../src/commands/input.js')).runTypeCommand(args),
  key: async (args) => (await import('../src/commands/input.js')).runKeyCommand(args, { isHotkey: false }),
  hotkey: async (args) => (await import('../src/commands/input.js')).runKeyCommand(args, { isHotkey: true }),
  launch: async (args) => (await import('../src/commands/device.js')).runLaunchCommand(args),
  'open-url': async (args) => (await import('../src/commands/device.js')).runOpenUrlCommand(args),
  windows: async (args) => (await import('../src/commands/device.js')).runWindowsCommand(args),
  browser: async (args) => (await import('../src/commands/device.js')).runBrowserCommand(args),
  clipboard: async (args) => (await import('../src/commands/device.js')).runClipboardCommand(args),
  'device-info': async (args) => (await import('../src/commands/device.js')).runDeviceInfoCommand(args),
  files: async (args) => (await import('../src/commands/files.js')).runFilesCommand(args),
  shell: async (args) => (await import('../src/commands/device.js')).runShellCommand(args),
};

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    process.stdout.write(MAIN_HELP);
    return;
  }
  if (argv[0] === '--version' || argv[0] === '-v') {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const [cmd, ...rest] = argv;
  const handler = COMMANDS[cmd];
  if (!handler) {
    throw new ProtocolError(ERROR_CODES.ERR_UNKNOWN_COMMAND, `Unknown command "${cmd}". Run "omnipilot --help" for usage.`);
  }

  await handler(rest);
}

function wantsJsonFlag(argv) {
  const valueFlags = new Set([
    '--host', '--port', '--public-url', '--out-dir', '--idle-timeout', '--timeout', '--target',
    '--name', '--method', '--duration', '--source', '--x', '--y', '--x1', '--y1',
    '--x2', '--y2', '--scale', '--spread', '--strokes', '--segments', '--text', '--key', '--keys',
    '--action', '--repeat', '--button', '--clicks', '--direction', '--amount',
    '--package', '--component', '--app', '--args', '--url', '--path', '--out', '--in',
    '--id', '--title', '--pid', '--cmd', '--cwd', '--shell',
    '--jitter', '--curve', '--points', '--point', '--stagger-ms', '--hold-start-ms', '--hold-end-ms',
    '--angle', '--distance', '--dx', '--dy', '--waypoints', '--move-ms', '--hold-ms', '--buttons',
    '--spacing', '--radius', '--start-angle', '--count', '--interval-ms', '--duration-ms',
    '--steps', '--steps-file', '--mode', '--delay-ms', '--tab-id', '--script',
    '--save', '--run', '--var', '--delete-macro', '--description',
    '--content-desc', '--content-desc-contains', '--content-desc-gone', '--text-contains', '--text-gone',
    '--resource-id', '--class-name', '--ref', '--nth',
    '--into-text', '--into-desc', '--into-id', '--into-class', '--into-ref', '--into-nth',
    '--action-id', '--timeout-ms', '--timeout-min', '--keep-screen-on-minutes',
    '--max-width', '--quality', '--format', '--crop', '--frames', '--max-elements', '--max-events',
    '--screenshot', '--settle-ms', '--speed',
    '--file', '--code', '--show', '--delete', '--export', '--import',
    '--ops', '--ops-file', '--width', '--height', '--batch-size', '--gap-ms',
    '--fields', '--submit-selector', '--w', '--h', '--prev-hash', '--color',
    '--limit', '--save-script',
  ]);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') break;
    if (arg === '--json') return true;
    if (valueFlags.has(arg)) {
      i += 1;
    }
  }
  return false;
}

main().catch((err) => {
  const wantJson = wantsJsonFlag(process.argv.slice(2));
  const code = err instanceof ProtocolError ? err.code : ERROR_CODES.ERR_INTERNAL;
  const message = err?.message || String(err);

  if (wantJson) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: { code, message } }, null, 2)}\n`);
  } else {
    process.stderr.write(`Error [${code}]: ${message}\n`);
  }
  process.exitCode = code === ERROR_CODES.ERR_INVALID_PAYLOAD || code === ERROR_CODES.ERR_UNKNOWN_COMMAND ? 2 : 1;
});
