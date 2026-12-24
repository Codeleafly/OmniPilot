import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_SCREENSHOT_DIR,
  DEFAULT_TIMEOUT_MS,
  VERSION,
  getStateDir,
  resolveOutDir,
} from '../config.js';
import { deleteMacro, listMacros, loadMacro, saveMacro } from '../commands/macros.js';
import {
  deleteScript,
  exportScript,
  importScript,
  listScripts,
  loadScript,
  saveScript,
} from '../commands/scripts.js';
import { compileDrawBatch } from '../engine/draw.js';
import { executeOmniScript, lintOmniScript } from '../engine/omniscript.js';
import { sendIpcCommand } from '../ipc/client.js';
import {
  applyTemplateVars,
  compactElements,
  computeObservationHash,
  diffObservations,
  extractTableRows,
  formatObservationDense,
  formatObservationText,
  formatWorkflowSummaryLines,
  matchSelectorOnElements,
  queryElements,
} from '../protocol/observe-utils.js';
import {
  ERROR_CODES,
  KEY_ACTIONS,
  MOUSE_BUTTONS,
  OBSERVE_FORMATS,
  OBSERVE_SCREENSHOT_MODES,
  ProtocolError,
  SCREENSHOT_FORMATS,
  SCREENSHOT_METHODS,
  SCREEN_KEEP_AWAKE_ACTIONS,
  SCROLL_DIRECTIONS,
  SPEED_TIERS,
  TYPE_MODES,
  parseKeyCombo,
  validateCommandParams,
} from '../protocol/schema.js';

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
]);
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

const JSONRPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

const MAX_STDIO_LINE_BYTES = 16 * 1024 * 1024;

const SERVER_INSTRUCTIONS = [
  'OmniPilot controls paired Android, Windows, Linux, macOS, and Chromium browser targets via local IPC.',
  'Prefer fast text observation (omni_observe) over screenshots unless UI tree is empty, visual/canvas/game, or final proof is needed.',
  'Mutating tools default to returnObserve=true so one call acts AND returns updated state (pass observeDiff=true to save tokens, or returnObserve=false when batching).',
  'Use omni_workflow for multi-step sequences or saved parameterized macros, and omni_wait_for instead of sleep/screenshot polling.',
  'On ERR_TIMEOUT with an actionId, call omni_action_status first — never blind-retry unknown mutating actions.',
  'On ERR_PAUSED_BY_USER or ERR_USER_DENIED, stop and wait for the user. Never attempt to solve CAPTCHAs or anti-bot challenges.',
].join(' ');

const SELECTOR_SCHEMA = {
  type: 'object',
  description: 'Semantic UI selector (prefer over raw x/y coordinates).',
  properties: {
    text: { type: 'string', description: 'Exact or substring element text.' },
    contentDesc: { type: 'string', description: 'Accessibility content description or label.' },
    resourceId: { type: 'string', description: 'Native resource ID (full or suffix).' },
    className: { type: 'string', description: 'Element class name or ARIA role.' },
    ref: { type: 'string', description: 'Short ref from last omni_observe (e.g. "e3").' },
    nth: { type: 'integer', minimum: 0, maximum: 1000, description: '0-based index when multiple elements match.' },
    contains: { type: 'boolean', description: 'Match substring instead of preferring exact match.' },
  },
  additionalProperties: false,
};

const TARGET_PROP = {
  type: 'string',
  description: 'Target device ID, platform (android|windows|linux|macos|browser), or name. Omit when only one device is connected.',
};

const SPEED_OPTIONS_PROPS = {
  speed: { type: 'string', enum: ['fast', 'normal', 'human'], description: 'Execution speed tier (default: normal).' },
  actionId: { type: 'string', description: 'Optional idempotency key for safe timeout checks via omni_action_status.' },
  returnObserve: { type: 'boolean', description: 'Return settled compact observation after action (default: true).' },
  observeDiff: { type: 'boolean', description: 'When returnObserve is true, return compact diff vs previous snapshot (default: false).' },
  settleMs: { type: 'integer', minimum: 0, maximum: 5000, description: 'Max smart-settle wait budget in ms.' },
  timeoutMs: { type: 'integer', minimum: 100, maximum: 300000, description: 'Request timeout in ms.' },
};

const BASE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    observation: { type: 'object' },
  },
  required: ['ok'],
  additionalProperties: true,
};

function makeAnnotations({ title, readOnly = false, destructive = false, idempotent = false, openWorld = false }) {
  return {
    title,
    readOnlyHint: readOnly,
    destructiveHint: destructive,
    idempotentHint: idempotent,
    openWorldHint: openWorld,
  };
}

export const MCP_TOOLS = Object.freeze([
  {
    name: 'omni_status',
    title: 'Daemon Status',
    description: 'Show running OmniPilot daemon status, WebSocket bind info, connected devices, and latency.',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        pid: { type: 'integer' },
        wsHost: { type: 'string' },
        wsPort: { type: 'integer' },
        connectedDevices: { type: 'array' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Daemon Status', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_devices',
    title: 'List Devices',
    description: 'List all connected Android, Windows, Linux, macOS, and Chromium browser targets.',
    inputSchema: {
      type: 'object',
      properties: {
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        devices: { type: 'array' },
      },
      required: ['ok', 'devices'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'List Devices', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_observe',
    title: 'Observe Screen UI',
    description: 'Fast compact UI tree perception with stable refs (e1..eN), optional diff, and optional thumbnail. Zero PNG overhead by default.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        compact: { type: 'boolean', description: 'Keep interactive/labelled elements only (default: true).' },
        diff: { type: 'boolean', description: 'Return only added/changed/removed elements vs last snapshot (default: false).' },
        interactiveOnly: { type: 'boolean', description: 'Keep only clickable/editable/scrollable/checkable elements.' },
        maxElements: { type: 'integer', minimum: 1, maximum: 500, description: 'Cap returned elements (default: 200).' },
        format: { type: 'string', enum: ['text', 'dense', 'json'], description: 'Primary text output format (default: text; dense strips class prefixes to save ~60-80% tokens).' },
        screenshot: { type: 'string', enum: ['none', 'thumb', 'full'], description: 'Optional visual capture mode (default: none).' },
        includeImage: { type: 'boolean', description: 'Embed captured image as MCP image content block (default: false).' },
        outDir: { type: 'string', description: 'Optional directory to save captured thumbnail/image.' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 120000 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        hash: { type: 'string' },
        activePackage: { type: ['string', 'null'] },
        activeWindow: { type: ['string', 'null'] },
        elements: { type: 'array' },
        full: { type: 'boolean' },
        unchanged: { type: 'boolean' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Observe Screen UI', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_tap',
    title: 'Tap Element or Coordinates',
    description: 'Tap screen by semantic selector (preferred) or (x, y) coordinates. Defaults to returnObserve=true for single-call act+verify.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        selector: SELECTOR_SCHEMA,
        x: { type: 'integer', minimum: 0, maximum: 100000 },
        y: { type: 'integer', minimum: 0, maximum: 100000 },
        durationMs: { type: 'integer', minimum: 1, maximum: 60000, description: 'Touch hold duration in ms (default: 50; use 600+ for long-press).' },
        human: { type: 'boolean' },
        jitter: { type: 'integer', minimum: 0, maximum: 200 },
        ...SPEED_OPTIONS_PROPS,
      },
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Tap Element or Coordinates' }),
  },
  {
    name: 'omni_click',
    title: 'Mouse Click',
    description: 'Click pointer by semantic selector or (x, y) with left/right/middle button and click count.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        selector: SELECTOR_SCHEMA,
        x: { type: 'integer', minimum: 0, maximum: 100000 },
        y: { type: 'integer', minimum: 0, maximum: 100000 },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default: left).' },
        clicks: { type: 'integer', minimum: 1, maximum: 5, description: 'Number of clicks (default: 1).' },
        durationMs: { type: 'integer', minimum: 1, maximum: 60000 },
        human: { type: 'boolean' },
        jitter: { type: 'integer', minimum: 0, maximum: 200 },
        ...SPEED_OPTIONS_PROPS,
      },
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Mouse Click' }),
  },
  {
    name: 'omni_type',
    title: 'Type Text',
    description: 'Type text into the focused field or an optional semantic target selector, with optional clear and submit.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        text: { type: 'string', description: 'Text to enter.' },
        selector: SELECTOR_SCHEMA,
        clear: { type: 'boolean', description: 'Clear field before typing (default: false).' },
        submit: { type: 'boolean', description: 'Press Enter/submit after typing (default: false).' },
        mode: { type: 'string', enum: ['auto', 'paste', 'step'], description: 'Typing mode (default: auto).' },
        delayMs: { type: 'integer', minimum: 0, maximum: 2000 },
        human: { type: 'boolean' },
        ...SPEED_OPTIONS_PROPS,
      },
      required: ['text'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Type Text' }),
  },
  {
    name: 'omni_key',
    title: 'Send Key or Hotkey',
    description: 'Send a navigation key or modifier chord (e.g. HOME, BACK, ENTER, CTRL+W, CTRL+SHIFT+T, ALT+TAB, F5).',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        key: { type: 'string', description: 'Key or chord string (up to 5 keys joined by +).' },
        action: { type: 'string', enum: ['press', 'down', 'up'], description: 'Key event action (default: press).' },
        repeat: { type: 'integer', minimum: 1, maximum: 50 },
        human: { type: 'boolean' },
        ...SPEED_OPTIONS_PROPS,
      },
      required: ['key'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Send Key or Hotkey' }),
  },
  {
    name: 'omni_scroll',
    title: 'Scroll Viewport',
    description: 'Scroll viewport by direction+amount or raw dx/dy delta at optional (x, y).',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        x: { type: 'integer', minimum: 0, maximum: 100000 },
        y: { type: 'integer', minimum: 0, maximum: 100000 },
        direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] },
        amount: { type: 'integer', minimum: 1, maximum: 100, description: 'Scroll ticks (default: 3).' },
        dx: { type: 'integer', minimum: -100, maximum: 100 },
        dy: { type: 'integer', minimum: -100, maximum: 100 },
        durationMs: { type: 'integer', minimum: 0, maximum: 60000 },
        human: { type: 'boolean' },
        ...SPEED_OPTIONS_PROPS,
      },
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Scroll Viewport' }),
  },
  {
    name: 'omni_swipe',
    title: 'Swipe or Drag',
    description: 'Swipe or drag from (x1, y1) to (x2, y2) with optional start/end holds, curve, and humanization.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        x1: { type: 'integer', minimum: 0, maximum: 100000 },
        y1: { type: 'integer', minimum: 0, maximum: 100000 },
        x2: { type: 'integer', minimum: 0, maximum: 100000 },
        y2: { type: 'integer', minimum: 0, maximum: 100000 },
        durationMs: { type: 'integer', minimum: 1, maximum: 60000 },
        holdStartMs: { type: 'integer', minimum: 0, maximum: 30000 },
        holdEndMs: { type: 'integer', minimum: 0, maximum: 30000 },
        curve: { type: 'integer', minimum: -2000, maximum: 2000 },
        jitter: { type: 'integer', minimum: 0, maximum: 200 },
        human: { type: 'boolean' },
        ...SPEED_OPTIONS_PROPS,
      },
      required: ['x1', 'y1', 'x2', 'y2'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Swipe or Drag' }),
  },
  {
    name: 'omni_launch',
    title: 'Launch App',
    description: 'Launch an Android app by package/component or a desktop app by name/path.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        packageName: { type: 'string' },
        component: { type: 'string' },
        app: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
        ...SPEED_OPTIONS_PROPS,
      },
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Launch App' }),
  },
  {
    name: 'omni_open_url',
    title: 'Open URL',
    description: 'Open an http:// or https:// URL via the OS default handler (dangerous schemes blocked).',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        url: { type: 'string', description: 'URL to open (http:// or https://).' },
        ...SPEED_OPTIONS_PROPS,
      },
      required: ['url'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Open URL', openWorld: true }),
  },
  {
    name: 'omni_workflow',
    title: 'Execute Workflow or Macro',
    description: 'Run a multi-step workflow in one call, or save/list/delete/replay parameterized macros with {{var}} substitution.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        steps: { type: 'array', description: 'Inline workflow step array.', items: { type: 'object' } },
        macro: { type: 'string', description: 'Name of a saved macro in ~/.omnipilot/macros/ to run.' },
        saveAs: { type: 'string', description: 'Save provided steps as a reusable macro (does not execute).' },
        description: { type: 'string', description: 'Optional description when saving a macro.' },
        listMacros: { type: 'boolean', description: 'List all saved macros.' },
        deleteMacro: { type: 'string', description: 'Delete a saved macro by name.' },
        vars: { type: 'object', description: 'Template variables for {{key}} substitution.' },
        stopOnError: { type: 'boolean', description: 'Stop immediately on step failure (default: true).' },
        finalObserve: { type: 'boolean', description: 'Return trailing compact observation (default: true).' },
        keepScreenOnMinutes: { type: 'integer', minimum: 0, maximum: 120 },
        speed: { type: 'string', enum: ['fast', 'normal', 'human'] },
        actionId: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 300000 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        completed: { type: 'boolean' },
        stoppedAt: { type: ['integer', 'null'] },
        steps: { type: 'array' },
        macros: { type: 'array' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Execute Workflow or Macro', openWorld: true }),
  },
  {
    name: 'omni_wait_for',
    title: 'Wait for UI Condition',
    description: 'Wait until UI text, contentDesc, resourceId, packageName, or className appears/disappears (zero screenshot polling).',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        text: { type: 'string' },
        textContains: { type: 'string' },
        textGone: { type: 'string' },
        contentDesc: { type: 'string' },
        contentDescContains: { type: 'string' },
        contentDescGone: { type: 'string' },
        resourceId: { type: 'string' },
        packageName: { type: 'string' },
        className: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 300000, description: 'Max wait time in ms (default: 15000).' },
        intervalMs: { type: 'integer', minimum: 60, maximum: 2000, description: 'Fallback poll interval in ms (default: 120).' },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        found: { type: 'boolean' },
        elapsedMs: { type: 'integer' },
      },
      required: ['ok', 'found'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Wait for UI Condition', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_screenshot',
    title: 'Capture Screenshot',
    description: 'Capture screen PNG/JPEG (optional downscale/crop/frame series), save image + paired UI JSON, and return MCP image block.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        includeUi: { type: 'boolean', description: 'Include paired UI hierarchy JSON (default: true).' },
        includeImage: { type: 'boolean', description: 'Return MCP image content block (default: true).' },
        method: { type: 'string', enum: ['auto', 'accessibility', 'projection', 'desktop', 'browser'] },
        maxWidth: { type: 'integer', minimum: 64, maximum: 4096 },
        quality: { type: 'integer', minimum: 1, maximum: 100 },
        format: { type: 'string', enum: ['png', 'jpeg'] },
        crop: {
          type: 'object',
          properties: {
            x: { type: 'integer', minimum: 0, maximum: 100000 },
            y: { type: 'integer', minimum: 0, maximum: 100000 },
            w: { type: 'integer', minimum: 1, maximum: 100000 },
            h: { type: 'integer', minimum: 1, maximum: 100000 },
          },
          required: ['x', 'y', 'w', 'h'],
          additionalProperties: false,
        },
        frames: { type: 'integer', minimum: 1, maximum: 12 },
        intervalMs: { type: 'integer', minimum: 50, maximum: 5000 },
        contactSheet: { type: 'boolean' },
        outDir: { type: 'string', description: 'Output directory (default: ./screenshots_omniC).' },
        name: { type: 'string', description: 'Optional base filename without extension.' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 120000 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        imagePath: { type: 'string' },
        uiPath: { type: 'string' },
        mimeType: { type: 'string' },
        elementCount: { type: 'integer' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Capture Screenshot', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_action_status',
    title: 'Check Action Status',
    description: 'Query daemon and device idempotency cache for an actionId after a timeout. Never blind-retry unknown mutating actions.',
    inputSchema: {
      type: 'object',
      properties: {
        actionId: { type: 'string', description: 'Action ID to inspect.' },
        target: TARGET_PROP,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
      },
      required: ['actionId'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        actionId: { type: 'string' },
        status: { type: 'string' },
      },
      required: ['ok', 'actionId', 'status'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Check Action Status', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_screen_keep_awake',
    title: 'Control Screen Keep-Awake Lease',
    description: 'Control the reversible session keep-awake lease (on|off|status). Never modifies system SCREEN_OFF_TIMEOUT or lockscreen.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['on', 'off', 'status'] },
        timeoutMin: { type: 'integer', minimum: 1, maximum: 120 },
        target: TARGET_PROP,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
      },
      required: ['action'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        active: { type: 'boolean' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Control Screen Keep-Awake Lease', idempotent: true }),
  },
  {
    name: 'omni_clipboard',
    title: 'Get or Set Clipboard',
    description: 'Read or write device clipboard text.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['get', 'set'] },
        text: { type: 'string', description: 'Text to copy (required when action="set").' },
        target: TARGET_PROP,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
      },
      required: ['action'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        text: { type: 'string' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Get or Set Clipboard' }),
  },
  {
    name: 'omni_device_info',
    title: 'Device Info & Capabilities',
    description: 'Inspect target OS/platform, screen dimensions, battery, permissions, keep-awake, lock state, and pause state.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 30000 },
      },
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      properties: {
        ok: { type: 'boolean' },
        platform: { type: 'string' },
        deviceName: { type: 'string' },
      },
      required: ['ok'],
      additionalProperties: true,
    },
    annotations: makeAnnotations({ title: 'Device Info & Capabilities', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_script',
    title: 'Run or Manage OmniScript DSL',
    description: 'Execute flat, zero-AST, zero-eval OmniScript micro-DSL (launch, tap, type, draw, loops, if_visible, try/catch, assertions, System 1 reflexes), dry-run lint/cost estimate, profile per-step ms, or save/list/show/delete/export/import scripts with {{var=default}}.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        action: { type: 'string', enum: ['run', 'lint', 'save', 'list', 'show', 'delete', 'export', 'import'], description: 'Action (default: run).' },
        source: { type: 'string', description: 'Inline OmniScript source code.' },
        name: { type: 'string', description: 'Saved script name (~/.omnipilot/scripts/<name>.omni).' },
        vars: { type: 'object', description: 'Template variables for {{key}} / {{key=default}}.' },
        filePath: { type: 'string', description: 'Local file path for export/import.' },
        profile: { type: 'boolean', description: 'Include per-step timing profiler and slowest-step bottleneck.' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 300000 },
      },
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Run or Manage OmniScript DSL', openWorld: true }),
  },
  {
    name: 'omni_draw',
    title: 'High-Speed Batched Draw Engine',
    description: 'Paint complex vector/raster scenes in 1–3 calls using native batched strokes with zero LLM round-trip per stroke (line, polyline, rect, fill_rect, triangle, polygon, fill_poly, circle, fill_circle, ellipse, arc, bezier, cross, star, dot, scatter_dots, grid, spiral, svg_path, stroke_batch).',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        ops: { type: 'array', description: 'Array of draw op objects.', items: { type: 'object' } },
        width: { type: 'integer', minimum: 1, maximum: 100000 },
        height: { type: 'integer', minimum: 1, maximum: 100000 },
        batchSize: { type: 'integer', minimum: 1, maximum: 10, description: 'Strokes per native gesture batch (default: 8).' },
        gapMs: { type: 'integer', minimum: 0, maximum: 500, description: 'Pause between batches in ms (default: 12).' },
        dryRun: { type: 'boolean', description: 'Estimate strokes & duration without executing.' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 300000 },
      },
      required: ['ops'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'High-Speed Batched Draw Engine' }),
  },
  {
    name: 'omni_form',
    title: 'Fill Multi-Field Form',
    description: 'Sequentially focus, verify, clear/type multiple semantic (selector, text) fields in a single fast call with optional submit.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        fields: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              selector: SELECTOR_SCHEMA,
              text: { type: 'string' },
              clear: { type: 'boolean' },
            },
            required: ['selector', 'text'],
            additionalProperties: false,
          },
        },
        submit: { type: 'boolean' },
        submitSelector: SELECTOR_SCHEMA,
        timeoutMs: { type: 'integer', minimum: 100, maximum: 300000 },
      },
      required: ['fields'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Fill Multi-Field Form' }),
  },
  {
    name: 'omni_region',
    title: 'Region Hash & Change Watcher',
    description: 'Fast cropped region hash or wait-until-changed detector for games, canvases, and animations without full PNG round-trips.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        x: { type: 'integer', minimum: 0, maximum: 100000 },
        y: { type: 'integer', minimum: 0, maximum: 100000 },
        w: { type: 'integer', minimum: 1, maximum: 100000 },
        h: { type: 'integer', minimum: 1, maximum: 100000 },
        prevHash: { type: 'string' },
        watch: { type: 'boolean', description: 'Poll briefly until region hash changes.' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
      },
      required: ['x', 'y', 'w', 'h'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Region Hash & Change Watcher', readOnly: true, idempotent: true }),
  },
  {
    name: 'omni_highlight',
    title: 'Flash Target Highlight Ring',
    description: 'Flash a click-through visual ring at (x, y) on screen (screenshot-excluded where supported).',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        x: { type: 'integer', minimum: 0, maximum: 100000 },
        y: { type: 'integer', minimum: 0, maximum: 100000 },
        radius: { type: 'integer', minimum: 6, maximum: 300 },
        durationMs: { type: 'integer', minimum: 50, maximum: 5000 },
        color: { type: 'string' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 15000 },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'Flash Target Highlight Ring' }),
  },
  {
    name: 'omni_query',
    title: 'System 1 UI Query & Extractor',
    description: 'Instant local UI query over compact observe snapshot: find, exists, count, extract_text, get_attr, or dump_table.',
    inputSchema: {
      type: 'object',
      properties: {
        target: TARGET_PROP,
        op: { type: 'string', enum: ['find', 'exists', 'count', 'extract_text', 'get_attr', 'dump_table'], description: 'Query operation (default: find).' },
        selector: SELECTOR_SCHEMA,
        attr: { type: 'string', description: 'Attribute name when op="get_attr".' },
        timeoutMs: { type: 'integer', minimum: 100, maximum: 60000 },
      },
      additionalProperties: false,
    },
    outputSchema: BASE_OUTPUT_SCHEMA,
    annotations: makeAnnotations({ title: 'System 1 UI Query & Extractor', readOnly: true, idempotent: true }),
  },
]);

const TOOL_BY_NAME = new Map(MCP_TOOLS.map((t) => [t.name, t]));

function sleep(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        resolve();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function speedToSettleMs(speed = 'normal', override = undefined) {
  if (override !== undefined) return override;
  if (speed === 'fast') return 400;
  if (speed === 'human') return 1800;
  return 1000;
}

function timestampSlug(date = new Date()) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}_${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}_${pad(date.getUTCMilliseconds(), 3)}`;
}

function sanitizeFileBase(name) {
  const cleaned = String(name)
    .replace(/\.(png|jpg|jpeg|json)$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  if (!cleaned) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid filename "${name}".`);
  }
  return cleaned;
}

function formatErrorGuidance(code) {
  switch (code) {
    case ERROR_CODES.ERR_PAUSED_BY_USER:
      return 'Control is paused by the user. Stop sending actions and wait until they resume.';
    case ERROR_CODES.ERR_USER_DENIED:
      return 'User denied the action or feature is disabled. Do not circumvent; use standard UI actions or ask the user.';
    case ERROR_CODES.ERR_AMBIGUOUS_TARGET:
      return 'Multiple targets/elements matched. Disambiguate with target deviceId or selector nth/ref from candidates.';
    case ERROR_CODES.ERR_DAEMON_NOT_RUNNING:
      return 'Start the OmniPilot daemon first: omnipilot serve --daemon --idle-timeout 3600';
    default:
      return '';
  }
}

function buildToolError(err) {
  const code = err instanceof ProtocolError ? err.code : (err?.code || ERROR_CODES.ERR_INTERNAL);
  const message = err?.message || String(err);
  const details = err?.details && typeof err.details === 'object' ? err.details : undefined;
  const guidance = formatErrorGuidance(code);
  const errorObj = {
    code,
    message,
    ...(details ? { details } : {}),
  };
  const lines = [`Error [${code}]: ${message}`];
  if (guidance) lines.push(guidance);
  if (details?.candidates) {
    lines.push(`Candidates: ${JSON.stringify(details.candidates)}`);
  }
  return {
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: { ok: false, error: errorObj },
    isError: true,
  };
}

function buildToolSuccess(structured, textLines = [], imageBlock = null) {
  const content = [];
  const text = textLines.filter((l) => l !== undefined && l !== null && l !== '').join('\n');
  content.push({
    type: 'text',
    text: text || JSON.stringify(structured),
  });
  if (imageBlock) {
    content.push(imageBlock);
  }
  return {
    content,
    structuredContent: structured,
    isError: false,
  };
}

function matchesWaitConditions(obs, conds) {
  const activePkg = String(obs.activePackage || '').toLowerCase();
  const elements = Array.isArray(obs.elements) ? obs.elements : [];
  const texts = elements.map((e) => String(e.text || '').trim());
  const descs = elements.map((e) => String(e.contentDesc || e.label || '').trim());
  const ids = elements.map((e) => String(e.resourceId || '').trim());
  const classes = elements.map((e) => String(e.className || e.role || '').trim());

  if (conds.packageName && activePkg !== conds.packageName.toLowerCase()) return false;
  if (conds.text && !elements.some((e) => String(e.text || '').trim() === conds.text)) return false;
  if (conds.textContains && !texts.some((t) => t.toLowerCase().includes(conds.textContains.toLowerCase()))) return false;
  if (conds.textGone && texts.some((t) => t.toLowerCase().includes(conds.textGone.toLowerCase()))) return false;
  if (conds.contentDesc && !descs.some((d) => d === conds.contentDesc)) return false;
  if (conds.contentDescContains && !descs.some((d) => d.toLowerCase().includes(conds.contentDescContains.toLowerCase()))) return false;
  if (conds.contentDescGone && descs.some((d) => d.toLowerCase().includes(conds.contentDescGone.toLowerCase()))) return false;
  if (conds.resourceId) {
    const q = conds.resourceId.toLowerCase();
    if (!ids.some((id) => id.toLowerCase() === q || id.toLowerCase().endsWith(`/${q}`))) return false;
  }
  if (conds.className) {
    const q = conds.className.toLowerCase();
    if (!classes.some((c) => c.toLowerCase() === q || c.toLowerCase().endsWith(`.${q}`))) return false;
  }
  return true;
}

function assertObjectArgs(args) {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Tool arguments must be a JSON object.');
  }
  return args;
}

function assertInt(value, name, { min = -Infinity, max = Infinity, required = false } = {}) {
  if (value === undefined) {
    if (required) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Missing required argument "${name}".`);
    return undefined;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Argument "${name}" must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function assertString(value, name, { required = false, nonEmpty = false } = {}) {
  if (value === undefined) {
    if (required) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Missing required argument "${name}".`);
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Argument "${name}" must be a string.`);
  }
  if (nonEmpty && value.trim().length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Argument "${name}" must be non-empty.`);
  }
  return value;
}

function normalizeSelector(raw) {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'selector must be an object.');
  }
  const sel = {};
  if (raw.text !== undefined) sel.text = assertString(raw.text, 'selector.text');
  if (raw.contentDesc !== undefined) sel.contentDesc = assertString(raw.contentDesc, 'selector.contentDesc');
  if (raw.resourceId !== undefined) sel.resourceId = assertString(raw.resourceId, 'selector.resourceId');
  if (raw.className !== undefined) sel.className = assertString(raw.className, 'selector.className');
  if (raw.ref !== undefined) sel.ref = assertString(raw.ref, 'selector.ref', { nonEmpty: true });
  if (raw.nth !== undefined) sel.nth = assertInt(raw.nth, 'selector.nth', { min: 0, max: 1000 });
  if (raw.contains !== undefined) sel.contains = Boolean(raw.contains);
  return sel;
}

function createMcpContext({
  ipcSend = sendIpcCommand,
  defaultTarget = process.env.OMNIPILOT_TARGET || undefined,
  defaultOutDir = process.env.OMNIPILOT_OUT_DIR || DEFAULT_SCREENSHOT_DIR,
  stateDir = getStateDir(),
} = {}) {
  const resolveTarget = (t) => (typeof t === 'string' && t.trim().length > 0 ? t.trim() : defaultTarget);

  async function ipcCall({ action, params = {}, target = undefined, actionId = undefined, timeoutMs = DEFAULT_TIMEOUT_MS, signal = undefined }) {
    const res = await ipcSend({
      action,
      params,
      target: resolveTarget(target),
      actionId,
      timeoutMs,
      signal,
      stateDir,
    });
    return res;
  }

  async function dispatchChecked({ action, params = {}, target = undefined, actionId = undefined, timeoutMs = DEFAULT_TIMEOUT_MS, signal = undefined }) {
    validateCommandParams(action, params);
    const effActionId = actionId || params.actionId || undefined;
    const res = await ipcCall({ action, params, target, actionId: effActionId, timeoutMs, signal });
    if (!res?.ok) {
      const err = res?.error || { code: ERROR_CODES.ERR_INTERNAL, message: `Command "${action}" failed.` };
      if (err.code === ERROR_CODES.ERR_TIMEOUT && effActionId) {
        const stRes = await ipcCall({
          action: 'daemon.action_status',
          params: { actionId: effActionId },
          timeoutMs: 3000,
        }).catch(() => null);
        const status = stRes?.ok ? (stRes.data?.status || 'unknown') : 'unknown';
        throw new ProtocolError(
          err.code,
          `${err.message} (actionId=${effActionId}, status=${status}; call omni_action_status before retrying)`,
          { ...(err.details || {}), actionId: effActionId, actionStatus: status },
        );
      }
      throw new ProtocolError(err.code || ERROR_CODES.ERR_INTERNAL, err.message || 'Command failed.', err.details);
    }
    return res;
  }

  async function fetchObs({
    target,
    compact = true,
    diff = false,
    interactiveOnly = false,
    screenshot = 'none',
    maxElements = 200,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    outDir = defaultOutDir,
    saveImage = false,
    signal = undefined,
  }) {
    const cachedRes = diff
      ? await ipcCall({ action: 'daemon.observe_cache', params: { action: 'get' }, target, timeoutMs: 3000, signal }).catch(() => null)
      : null;
    const prevSnapshot = cachedRes?.ok ? (cachedRes.data?.snapshot || null) : null;

    let res = await ipcCall({
      action: 'observe',
      target,
      params: { compact, diff, interactiveOnly, screenshot, maxElements, includeAll: !compact },
      timeoutMs,
      signal,
    });

    let usedFallback = false;
    if (!res?.ok && res?.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND) {
      usedFallback = true;
      const uiRes = await ipcCall({
        action: 'ui_tree',
        target,
        params: compact ? {} : { includeAll: true },
        timeoutMs,
        signal,
      });
      if (!uiRes?.ok) {
        const err = uiRes?.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'ui_tree fallback failed.' };
        throw new ProtocolError(err.code, err.message, err.details);
      }

      let shotBinary = null;
      let shotMeta = null;
      if (screenshot !== 'none') {
        const shotParams = screenshot === 'thumb'
          ? { includeUi: false, maxWidth: 360, format: 'jpeg', quality: 72 }
          : { includeUi: false };
        const shotRes = await ipcCall({ action: 'screenshot', target, params: shotParams, timeoutMs, signal });
        if (shotRes?.ok && shotRes.binary) {
          shotBinary = shotRes.binary;
          shotMeta = shotRes.data || {};
        }
      }
      res = {
        ok: true,
        data: {
          ...(uiRes.data || {}),
          ...(shotMeta?.captureTransform ? { captureTransform: shotMeta.captureTransform } : {}),
          ...(shotMeta?.screen ? { screen: shotMeta.screen } : {}),
        },
        binary: shotBinary,
        binaryMeta: shotMeta,
      };
    } else if (!res?.ok) {
      const err = res?.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'observe failed.' };
      throw new ProtocolError(err.code, err.message, err.details);
    }

    const rawData = res.data || {};
    const compacted = compactElements(rawData.elements || [], { compact, interactiveOnly, maxElements });
    const hash = rawData.hash || computeObservationHash({
      activePackage: rawData.activePackage,
      activeWindow: rawData.activeWindow,
      elements: compacted.elements,
    });

    const snapshot = {
      timestamp: rawData.timestamp || new Date().toISOString(),
      screen: rawData.screen || null,
      activePackage: rawData.activePackage || null,
      activeWindow: rawData.activeWindow || null,
      ...(rawData.screenOn !== undefined ? { screenOn: rawData.screenOn } : {}),
      ...(rawData.keyguardLocked !== undefined ? { keyguardLocked: rawData.keyguardLocked } : {}),
      ...(rawData.keepAwake !== undefined ? { keepAwake: rawData.keepAwake } : {}),
      ...(rawData.captureTransform ? { captureTransform: rawData.captureTransform } : {}),
      elements: compacted.elements,
      refMap: compacted.refMap,
      elementCount: compacted.elements.length,
      totalCount: compacted.totalCount,
      truncated: compacted.truncated,
      hash,
      ...(usedFallback ? { fallback: true } : {}),
    };

    await ipcCall({
      action: 'daemon.observe_cache',
      target,
      params: { action: 'record', snapshot },
      timeoutMs: 3000,
    }).catch(() => null);

    let imageMime = null;
    if (res.binary && res.binary.length > 0) {
      imageMime = rawData.captureTransform?.format === 'jpeg' || res.binaryMeta?.mime === 'image/jpeg'
        ? 'image/jpeg'
        : 'image/png';
      if (saveImage) {
        const resolvedOut = resolveOutDir(outDir, DEFAULT_SCREENSHOT_DIR);
        await fs.mkdir(resolvedOut, { recursive: true });
        const ext = imageMime === 'image/jpeg' ? 'jpg' : 'png';
        const shotPath = path.join(resolvedOut, `obs_${timestampSlug()}.${ext}`);
        await fs.writeFile(shotPath, res.binary);
        snapshot.screenshotPath = shotPath;
        snapshot.screenshotBytes = res.binary.length;
      }
    }

    if (diff) {
      const computed = rawData.diff && rawData.full === false
        ? { full: false, unchanged: Boolean(rawData.unchanged), ...rawData.diff }
        : diffObservations(prevSnapshot, snapshot);

      if (computed.full) {
        return {
          snapshot: {
            ...snapshot,
            full: true,
            reason: computed.reason,
            snapshotText: formatObservationText({ ...snapshot, full: true }),
          },
          binary: res.binary || null,
          imageMime,
        };
      }
      const diffOut = {
        timestamp: snapshot.timestamp,
        screen: snapshot.screen,
        activePackage: snapshot.activePackage,
        activeWindow: snapshot.activeWindow,
        hash: snapshot.hash,
        full: false,
        unchanged: computed.unchanged,
        diff: {
          added: computed.added,
          removed: computed.removed,
          changed: computed.changed,
        },
        ...(snapshot.screenshotPath ? { screenshotPath: snapshot.screenshotPath, screenshotBytes: snapshot.screenshotBytes } : {}),
        ...(usedFallback ? { fallback: true } : {}),
      };
      diffOut.snapshotText = formatObservationText(diffOut);
      return { snapshot: diffOut, binary: res.binary || null, imageMime };
    }

    snapshot.snapshotText = formatObservationText(snapshot);
    return { snapshot, binary: res.binary || null, imageMime };
  }

  async function smartSettle({
    target,
    prevHash = null,
    prevSnapshot = null,
    diff = false,
    maxWaitMs = 1000,
    expectContextChange = false,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    signal = undefined,
  }) {
    const start = Date.now();
    let lastHash = null;
    let lastObs = null;
    const prevPkg = prevSnapshot?.activePackage || null;
    const prevWin = prevSnapshot?.activeWindow || null;
    const prevHadElements = Array.isArray(prevSnapshot?.elements) && prevSnapshot.elements.length > 0;

    if (maxWaitMs <= 0) {
      return (await fetchObs({ target, compact: true, diff, timeoutMs, signal })).snapshot;
    }

    while (Date.now() - start < maxWaitMs && !signal?.aborted) {
      const { snapshot } = await fetchObs({
        target,
        compact: true,
        diff: false,
        timeoutMs: Math.min(timeoutMs, 5000),
        signal,
      });
      lastObs = snapshot;

      const elapsed = Date.now() - start;
      const elemCount = typeof snapshot.elementCount === 'number'
        ? snapshot.elementCount
        : (Array.isArray(snapshot.elements) ? snapshot.elements.length : 0);
      const isEmpty = elemCount === 0;
      const hasPrevContext = Boolean(prevPkg || prevWin);
      const sameContext = hasPrevContext
        && (snapshot.activePackage || null) === prevPkg
        && (snapshot.activeWindow || null) === prevWin;

      // After launch/open_url, keep polling until foreground package/window actually switches
      // (bounded by maxWaitMs) so callers don't receive the old app's stale observation.
      if (expectContextChange && sameContext && elapsed < Math.min(maxWaitMs, 2200)) {
        lastHash = null;
        await sleep(80, signal);
        continue;
      }

      // Avoid settling on a transient empty frame during window/app transitions (e.g. BACK, HOME, launch).
      const emptyRetryBudget = expectContextChange ? maxWaitMs : Math.min(maxWaitMs, 1200);
      if (isEmpty && (expectContextChange || prevHadElements || elapsed < 600) && elapsed < emptyRetryBudget) {
        lastHash = null;
        await sleep(80, signal);
        continue;
      }

      // Wait briefly if screen hasn't changed yet after an action (up to half budget).
      if (prevHash && snapshot.hash === prevHash && elapsed < Math.min(expectContextChange ? maxWaitMs : 350, maxWaitMs / 2)) {
        await sleep(80, signal);
        continue;
      }
      if (lastHash && snapshot.hash === lastHash) {
        break;
      }
      lastHash = snapshot.hash;
      await sleep(80, signal);
    }

    if (!lastObs) {
      lastObs = (await fetchObs({ target, compact: true, diff, timeoutMs, signal })).snapshot;
    } else if (diff && prevSnapshot) {
      const computedDiff = diffObservations(prevSnapshot, lastObs);
      if (computedDiff.full) {
        lastObs = { ...lastObs, full: true, reason: computedDiff.reason };
      } else {
        lastObs = {
          timestamp: lastObs.timestamp,
          screen: lastObs.screen,
          activePackage: lastObs.activePackage,
          activeWindow: lastObs.activeWindow,
          screenOn: lastObs.screenOn,
          keyguardLocked: lastObs.keyguardLocked,
          keepAwake: lastObs.keepAwake,
          hash: lastObs.hash,
          full: false,
          unchanged: computedDiff.unchanged,
          diff: {
            added: computedDiff.added,
            removed: computedDiff.removed,
            changed: computedDiff.changed,
          },
        };
      }
      lastObs.snapshotText = formatObservationText(lastObs);
    }
    lastObs.settledMs = Date.now() - start;
    return lastObs;
  }

  async function resolveSelectorFallback(target, selector, timeoutMs, signal) {
    if (selector.ref) {
      const cached = await ipcCall({ action: 'daemon.observe_cache', params: { action: 'get' }, target, timeoutMs: 3000, signal }).catch(() => null);
      const cachedEl = cached?.ok ? cached.data?.snapshot?.refMap?.[selector.ref] : null;
      if (cachedEl?.center) return cachedEl;
    }
    const { snapshot } = await fetchObs({ target, compact: true, maxElements: 500, timeoutMs, signal });
    const matches = matchSelectorOnElements(snapshot.elements, selector);
    if (matches.length === 0) {
      throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `No UI element matched selector ${JSON.stringify(selector)}.`);
    }
    if (selector.nth !== undefined) {
      if (selector.nth >= matches.length) {
        throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Selector matched ${matches.length} element(s), out of bounds for nth=${selector.nth}.`);
      }
      return matches[selector.nth];
    }
    if (matches.length > 1) {
      throw new ProtocolError(
        ERROR_CODES.ERR_AMBIGUOUS_TARGET,
        `Selector matched ${matches.length} elements. Pass selector.nth or selector.ref to disambiguate.`,
        {
          candidates: matches.slice(0, 12).map((m) => ({
            ref: m.ref,
            text: m.text,
            contentDesc: m.contentDesc,
            resourceId: m.resourceId,
            className: m.className,
            center: m.center,
          })),
        },
      );
    }
    return matches[0];
  }

  async function runMutatingAction({
    action,
    params,
    args,
    summary,
    defaultSettleOverride = undefined,
    expectContextChange = false,
    signal,
  }) {
    const target = resolveTarget(args.target);
    const speed = args.speed !== undefined ? assertString(args.speed, 'speed') : undefined;
    if (speed !== undefined) {
      if (!SPEED_TIERS.has(speed)) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid speed "${speed}". Use fast, normal, or human.`);
      }
      params.speed = speed;
      if (speed === 'human' && params.human === undefined) params.human = true;
    }
    const actionId = args.actionId !== undefined ? assertString(args.actionId, 'actionId', { nonEmpty: true }) : undefined;
    if (actionId) params.actionId = actionId;
    const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 300000 }) ?? DEFAULT_TIMEOUT_MS;
    const returnObserve = args.returnObserve !== undefined ? Boolean(args.returnObserve) : true;
    const observeDiff = Boolean(args.observeDiff);
    const settleMs = assertInt(args.settleMs, 'settleMs', { min: 0, max: 5000 });

    validateCommandParams(action, params);

    let prevSnapshot = null;
    let prevHash = null;
    if (returnObserve) {
      const cached = await ipcCall({ action: 'daemon.observe_cache', params: { action: 'get' }, target, timeoutMs: 2000, signal }).catch(() => null);
      prevSnapshot = cached?.ok ? (cached.data?.snapshot || null) : null;
      prevHash = prevSnapshot?.hash || null;
    }

    let res;
    if (params.selector && (action === 'tap' || action === 'click' || action === 'long_press' || action === 'type')) {
      const direct = await ipcCall({ action, params, target, actionId, timeoutMs, signal });
      if (direct?.ok) {
        res = direct;
      } else if (direct?.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND || direct?.error?.code === ERROR_CODES.ERR_INVALID_PAYLOAD) {
        const el = await resolveSelectorFallback(target, params.selector, timeoutMs, signal);
        if (!el?.center) {
          throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Matched element ${el?.ref || ''} has no center coordinates.`);
        }
        if (action === 'type') {
          await dispatchChecked({ action: 'tap', params: { x: el.center.x, y: el.center.y, durationMs: 50 }, target, timeoutMs, signal });
          await sleep(speed === 'fast' ? 60 : 120, signal);
          const fallbackParams = { ...params };
          delete fallbackParams.selector;
          res = await dispatchChecked({ action: 'type', params: fallbackParams, target, actionId, timeoutMs, signal });
        } else {
          const fallbackParams = { ...params, x: el.center.x, y: el.center.y };
          delete fallbackParams.selector;
          res = await dispatchChecked({ action, params: fallbackParams, target, actionId, timeoutMs, signal });
        }
        res.data = { ...(res.data || {}), resolvedRef: el.ref, resolvedCenter: el.center, fallback: true };
      } else {
        const err = direct?.error || { code: ERROR_CODES.ERR_INTERNAL, message: `${action} failed.` };
        throw new ProtocolError(err.code, err.message, err.details);
      }
    } else {
      res = await dispatchChecked({ action, params, target, actionId, timeoutMs, signal });
    }

    let obs = null;
    if (returnObserve && !signal?.aborted) {
      obs = await smartSettle({
        target,
        prevHash,
        prevSnapshot,
        diff: observeDiff,
        maxWaitMs: speedToSettleMs(speed || 'normal', settleMs ?? defaultSettleOverride),
        expectContextChange,
        timeoutMs,
        signal,
      }).catch(() => null);
    }

    const structured = {
      ok: true,
      action,
      ...(res.data || {}),
      ...(obs ? { observation: obs } : {}),
    };
    const lines = [summary];
    if (obs?.snapshotText) lines.push(obs.snapshotText);
    return buildToolSuccess(structured, lines);
  }

  async function executeWaitFor({ target, params, intervalMs = 120, timeoutMs, signal }) {
    validateCommandParams('wait_for', params);
    const waitMs = params.timeoutMs ?? 15000;
    const effTimeout = timeoutMs ?? Math.max(DEFAULT_TIMEOUT_MS, waitMs + 5000);

    const res = await ipcCall({ action: 'wait_for', target, params, timeoutMs: effTimeout, signal });
    if (res?.ok) return res.data || { found: true };
    if (res?.error?.code !== ERROR_CODES.ERR_UNKNOWN_COMMAND) {
      const err = res?.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'wait_for failed.' };
      throw new ProtocolError(err.code, err.message, err.details);
    }

    const start = Date.now();
    let lastSeen = null;
    while (Date.now() - start <= waitMs && !signal?.aborted) {
      const { snapshot } = await fetchObs({
        target,
        compact: true,
        maxElements: 200,
        timeoutMs: Math.min(effTimeout, 5000),
        signal,
      });
      lastSeen = snapshot;
      if (matchesWaitConditions(snapshot, params)) {
        return { found: true, elapsedMs: Date.now() - start, fallback: true, lastSeen };
      }
      if (Date.now() - start + intervalMs > waitMs) break;
      await sleep(intervalMs, signal);
    }
    return { found: false, elapsedMs: Date.now() - start, fallback: true, lastSeen };
  }

  async function runWorkflowFallback({ steps, stopOnError, finalObserve, keepScreenOnMinutes, speed, target, timeoutMs, signal }) {
    if (keepScreenOnMinutes > 0) {
      await ipcCall({ action: 'screen_keep_awake', target, params: { action: 'on', timeoutMin: keepScreenOnMinutes }, timeoutMs: 5000, signal }).catch(() => null);
    }
    const results = [];
    let stoppedAt = null;
    let lastObs = null;
    try {
      for (let i = 0; i < steps.length; i++) {
        if (signal?.aborted) {
          stoppedAt = i;
          break;
        }
        const step = steps[i];
        const stepActionId = step.actionId || crypto.randomUUID();
        const t0 = Date.now();
        try {
          let data = null;
          switch (step.type) {
            case 'wait_ms':
              await sleep(step.durationMs, signal);
              data = { waitedMs: step.durationMs };
              break;
            case 'observe':
              lastObs = (await fetchObs({
                target,
                compact: step.compact !== false,
                diff: Boolean(step.diff),
                interactiveOnly: Boolean(step.interactiveOnly),
                maxElements: step.maxElements || 200,
                timeoutMs,
                signal,
              })).snapshot;
              data = lastObs;
              break;
            case 'wait_for': {
              const conds = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type' && k !== 'actionId'));
              data = await executeWaitFor({ target, params: conds, timeoutMs: Math.max(timeoutMs, (step.timeoutMs || 15000) + 5000), signal });
              if (!data.found) throw new ProtocolError(ERROR_CODES.ERR_TIMEOUT, `wait_for step[${i}] timed out.`, { lastSeen: data.lastSeen });
              break;
            }
            case 'tap_selector': {
              const direct = await ipcCall({ action: 'tap', target, actionId: stepActionId, params: { selector: step.selector, ...(speed ? { speed } : {}) }, timeoutMs, signal });
              if (direct?.ok) {
                data = direct.data;
              } else if (direct?.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND || direct?.error?.code === ERROR_CODES.ERR_INVALID_PAYLOAD) {
                const el = await resolveSelectorFallback(target, step.selector, timeoutMs, signal);
                data = (await dispatchChecked({ action: 'tap', target, actionId: stepActionId, params: { x: el.center.x, y: el.center.y, durationMs: step.durationMs ?? 50 }, timeoutMs, signal })).data;
              } else {
                throw new ProtocolError(direct.error.code, direct.error.message, direct.error.details);
              }
              break;
            }
            case 'type_selector': {
              const direct = await ipcCall({
                action: 'type',
                target,
                actionId: stepActionId,
                params: { selector: step.selector, text: step.text, ...(step.clear ? { clear: true } : {}), ...(step.submit ? { submit: true } : {}), ...(step.mode ? { mode: step.mode } : {}) },
                timeoutMs,
                signal,
              });
              if (direct?.ok) {
                data = direct.data;
              } else {
                const el = await resolveSelectorFallback(target, step.selector, timeoutMs, signal);
                await dispatchChecked({ action: 'tap', target, params: { x: el.center.x, y: el.center.y, durationMs: 50 }, timeoutMs, signal });
                await sleep(speed === 'fast' ? 60 : 120, signal);
                data = (await dispatchChecked({
                  action: 'type',
                  target,
                  actionId: stepActionId,
                  params: { text: step.text, ...(step.clear ? { clear: true } : {}), ...(step.submit ? { submit: true } : {}), ...(step.mode ? { mode: step.mode } : {}) },
                  timeoutMs,
                  signal,
                })).data;
              }
              break;
            }
            case 'hotkey': {
              const clean = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type'));
              data = (await dispatchChecked({ action: 'key', target, actionId: stepActionId, params: clean, timeoutMs, signal })).data;
              break;
            }
            case 'capture_series': {
              const clean = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type'));
              data = (await dispatchChecked({ action: 'screenshot', target, actionId: stepActionId, params: clean, timeoutMs, signal })).data;
              break;
            }
            default: {
              const clean = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type'));
              data = (await dispatchChecked({ action: step.type, target, actionId: stepActionId, params: clean, timeoutMs, signal })).data;
              break;
            }
          }
          results.push({ index: i, type: step.type, status: 'ok', ms: Date.now() - t0, actionId: stepActionId, data });
        } catch (err) {
          const code = err instanceof ProtocolError ? err.code : ERROR_CODES.ERR_INTERNAL;
          results.push({
            index: i,
            type: step.type,
            status: 'error',
            ms: Date.now() - t0,
            actionId: stepActionId,
            error: { code, message: err.message, ...(err.details ? { details: err.details } : {}) },
          });
          if (stopOnError) {
            stoppedAt = i;
            break;
          }
        }
      }
      if (finalObserve && stoppedAt === null && !signal?.aborted) {
        lastObs = await smartSettle({ target, maxWaitMs: speedToSettleMs(speed), timeoutMs, signal }).catch(() => lastObs);
      }
    } finally {
      if (keepScreenOnMinutes > 0) {
        await ipcCall({ action: 'screen_keep_awake', target, params: { action: 'off' }, timeoutMs: 3000 }).catch(() => null);
      }
    }
    return {
      completed: stoppedAt === null,
      stoppedAt,
      fallback: true,
      stepCount: results.length,
      steps: results,
      ...(lastObs ? { finalObserve: lastObs } : {}),
    };
  }

  async function callTool(name, rawArgs, { signal } = {}) {
    const args = assertObjectArgs(rawArgs);

    switch (name) {
      case 'omni_status': {
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 60000 }) ?? DEFAULT_TIMEOUT_MS;
        const res = await ipcCall({ action: 'daemon.status', timeoutMs, signal });
        if (!res?.ok) throw new ProtocolError(res?.error?.code || ERROR_CODES.ERR_INTERNAL, res?.error?.message || 'Status failed.');
        const st = res.data || {};
        const devices = Array.isArray(st.connectedDevices) ? st.connectedDevices : (st.connectedDevice ? [st.connectedDevice] : []);
        return buildToolSuccess(
          { ok: true, ...st, connectedDevices: devices },
          [
            `Daemon PID ${st.pid} (${st.wsHost}:${st.wsPort}), ${devices.length} device(s) connected`,
            ...devices.map((d) => `- ${d.deviceName} (${d.deviceId}, ${d.platform || 'android'}${d.latencyMs != null ? `, ${d.latencyMs}ms` : ''})`),
          ],
        );
      }

      case 'omni_devices': {
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 60000 }) ?? DEFAULT_TIMEOUT_MS;
        const res = await ipcCall({ action: 'daemon.devices', timeoutMs, signal });
        if (!res?.ok) throw new ProtocolError(res?.error?.code || ERROR_CODES.ERR_INTERNAL, res?.error?.message || 'Devices failed.');
        const devices = Array.isArray(res.data?.devices) ? res.data.devices : [];
        return buildToolSuccess(
          { ok: true, devices },
          devices.length === 0
            ? ['No devices currently connected.']
            : devices.map((d) => `${d.deviceId} [${d.platform || 'android'}] ${d.deviceName}${d.latencyMs != null ? ` (${d.latencyMs}ms)` : ''}`),
        );
      }

      case 'omni_observe': {
        const compact = args.compact !== undefined ? Boolean(args.compact) : true;
        const diff = Boolean(args.diff);
        const interactiveOnly = Boolean(args.interactiveOnly);
        const maxElements = assertInt(args.maxElements, 'maxElements', { min: 1, max: 500 }) ?? 200;
        const format = args.format !== undefined ? assertString(args.format, 'format') : 'text';
        if (!OBSERVE_FORMATS.has(format)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid format "${format}". Use text or json.`);
        }
        const screenshot = args.screenshot !== undefined ? assertString(args.screenshot, 'screenshot') : 'none';
        if (!OBSERVE_SCREENSHOT_MODES.has(screenshot)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid screenshot "${screenshot}". Use none, thumb, or full.`);
        }
        const includeImage = Boolean(args.includeImage);
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 120000 }) ?? DEFAULT_TIMEOUT_MS;
        const { snapshot, binary, imageMime } = await fetchObs({
          target: args.target,
          compact,
          diff,
          interactiveOnly,
          screenshot,
          maxElements,
          timeoutMs,
          outDir: args.outDir || defaultOutDir,
          saveImage: screenshot !== 'none',
          signal,
        });
        const imageBlock = includeImage && binary && binary.length > 0 && imageMime
          ? { type: 'image', data: binary.toString('base64'), mimeType: imageMime }
          : null;
        const text = format === 'json'
          ? JSON.stringify(snapshot)
          : format === 'dense'
            ? formatObservationDense(snapshot)
            : snapshot.snapshotText;
        return buildToolSuccess({ ok: true, ...snapshot }, [text], imageBlock);
      }

      case 'omni_tap': {
        const selector = normalizeSelector(args.selector);
        const hasXY = args.x !== undefined || args.y !== undefined;
        if (selector && hasXY) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either selector or (x, y), not both.');
        }
        const durationMs = assertInt(args.durationMs, 'durationMs', { min: 1, max: 60000 }) ?? 50;
        const params = { durationMs };
        let label;
        if (selector) {
          params.selector = selector;
          label = JSON.stringify(selector);
        } else {
          params.x = assertInt(args.x, 'x', { min: 0, max: 100000, required: true });
          params.y = assertInt(args.y, 'y', { min: 0, max: 100000, required: true });
          label = `(${params.x}, ${params.y})`;
        }
        if (args.human) params.human = true;
        if (args.jitter !== undefined) params.jitter = assertInt(args.jitter, 'jitter', { min: 0, max: 200 });
        return runMutatingAction({ action: 'tap', params, args, summary: `Tapped ${label} (${durationMs}ms)`, signal });
      }

      case 'omni_click': {
        const selector = normalizeSelector(args.selector);
        const hasXY = args.x !== undefined || args.y !== undefined;
        if (selector && hasXY) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either selector or (x, y), not both.');
        }
        const button = args.button !== undefined ? assertString(args.button, 'button').toLowerCase() : 'left';
        if (!MOUSE_BUTTONS.has(button)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid button "${button}". Use left, right, or middle.`);
        }
        const clicks = assertInt(args.clicks, 'clicks', { min: 1, max: 5 }) ?? 1;
        const durationMs = assertInt(args.durationMs, 'durationMs', { min: 1, max: 60000 }) ?? 50;
        const params = { button, clicks, durationMs };
        let label;
        if (selector) {
          params.selector = selector;
          label = JSON.stringify(selector);
        } else {
          params.x = assertInt(args.x, 'x', { min: 0, max: 100000, required: true });
          params.y = assertInt(args.y, 'y', { min: 0, max: 100000, required: true });
          label = `(${params.x}, ${params.y})`;
        }
        if (args.human) params.human = true;
        if (args.jitter !== undefined) params.jitter = assertInt(args.jitter, 'jitter', { min: 0, max: 200 });
        return runMutatingAction({ action: 'click', params, args, summary: `Clicked ${button} x${clicks} at ${label}`, signal });
      }

      case 'omni_type': {
        const text = assertString(args.text, 'text', { required: true });
        const selector = normalizeSelector(args.selector);
        const mode = args.mode !== undefined ? assertString(args.mode, 'mode').toLowerCase() : 'auto';
        if (!TYPE_MODES.has(mode)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid mode "${mode}". Use auto, paste, or step.`);
        }
        const params = { text, clear: Boolean(args.clear), submit: Boolean(args.submit) };
        if (selector) params.selector = selector;
        if (mode !== 'auto') params.mode = mode;
        if (args.delayMs !== undefined) params.delayMs = assertInt(args.delayMs, 'delayMs', { min: 0, max: 2000 });
        if (args.human) params.human = true;
        return runMutatingAction({
          action: 'type',
          params,
          args,
          summary: `Typed ${text.length} char(s)${selector ? ` into ${JSON.stringify(selector)}` : ''}${args.submit ? ' and submitted' : ''}`,
          signal,
        });
      }

      case 'omni_key': {
        const rawKey = assertString(args.key, 'key', { required: true, nonEmpty: true });
        const parsed = parseKeyCombo(rawKey);
        const keyAction = args.action !== undefined ? assertString(args.action, 'action').toLowerCase() : 'press';
        if (!KEY_ACTIONS.has(keyAction)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid action "${keyAction}". Use press, down, or up.`);
        }
        const repeat = assertInt(args.repeat, 'repeat', { min: 1, max: 50 }) ?? 1;
        const params = {
          key: parsed.canonical,
          keys: parsed.tokens,
          ...(keyAction !== 'press' ? { action: keyAction } : {}),
          ...(repeat > 1 ? { repeat } : {}),
          ...(args.human ? { human: true } : {}),
        };
        return runMutatingAction({
          action: 'key',
          params,
          args,
          summary: `Sent key ${parsed.canonical}${keyAction !== 'press' ? ` (${keyAction})` : ''}${repeat > 1 ? ` x${repeat}` : ''}`,
          signal,
        });
      }

      case 'omni_scroll': {
        const params = {};
        if (args.x !== undefined || args.y !== undefined) {
          params.x = assertInt(args.x, 'x', { min: 0, max: 100000, required: true });
          params.y = assertInt(args.y, 'y', { min: 0, max: 100000, required: true });
        }
        const hasDir = args.direction !== undefined;
        const hasDelta = args.dx !== undefined || args.dy !== undefined;
        if (!hasDir && !hasDelta) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_scroll requires direction or dx/dy.');
        }
        let summary = '';
        if (hasDir) {
          const dir = assertString(args.direction, 'direction').toLowerCase();
          if (!SCROLL_DIRECTIONS.has(dir)) {
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid direction "${dir}". Use up, down, left, or right.`);
          }
          params.direction = dir;
          params.amount = assertInt(args.amount, 'amount', { min: 1, max: 100 }) ?? 3;
          summary = `Scrolled ${dir} x${params.amount}`;
        }
        if (hasDelta) {
          params.dx = assertInt(args.dx, 'dx', { min: -100, max: 100 }) ?? 0;
          params.dy = assertInt(args.dy, 'dy', { min: -100, max: 100 }) ?? 0;
          summary = `Scrolled dx=${params.dx}, dy=${params.dy}`;
        }
        params.durationMs = assertInt(args.durationMs, 'durationMs', { min: 0, max: 60000 }) ?? 200;
        if (args.human) params.human = true;
        return runMutatingAction({ action: 'scroll', params, args, summary, signal });
      }

      case 'omni_swipe': {
        const x1 = assertInt(args.x1, 'x1', { min: 0, max: 100000, required: true });
        const y1 = assertInt(args.y1, 'y1', { min: 0, max: 100000, required: true });
        const x2 = assertInt(args.x2, 'x2', { min: 0, max: 100000, required: true });
        const y2 = assertInt(args.y2, 'y2', { min: 0, max: 100000, required: true });
        const durationMs = assertInt(args.durationMs, 'durationMs', { min: 1, max: 60000 }) ?? 300;
        const params = { x1, y1, x2, y2, durationMs };
        if (args.holdStartMs !== undefined) params.holdStartMs = assertInt(args.holdStartMs, 'holdStartMs', { min: 0, max: 30000 });
        if (args.holdEndMs !== undefined) params.holdEndMs = assertInt(args.holdEndMs, 'holdEndMs', { min: 0, max: 30000 });
        if (args.curve !== undefined) params.curve = assertInt(args.curve, 'curve', { min: -2000, max: 2000 });
        if (args.jitter !== undefined) params.jitter = assertInt(args.jitter, 'jitter', { min: 0, max: 200 });
        if (args.human) params.human = true;
        return runMutatingAction({
          action: 'swipe',
          params,
          args,
          summary: `Swiped (${x1},${y1}) -> (${x2},${y2}) in ${durationMs}ms`,
          signal,
        });
      }

      case 'omni_launch': {
        const packageName = args.packageName !== undefined ? assertString(args.packageName, 'packageName', { nonEmpty: true }) : undefined;
        const component = args.component !== undefined ? assertString(args.component, 'component', { nonEmpty: true }) : undefined;
        const app = args.app !== undefined ? assertString(args.app, 'app', { nonEmpty: true }) : undefined;
        if (!packageName && !component && !app) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_launch requires packageName, component, or app.');
        }
        const params = {
          packageName: packageName || null,
          component: component || null,
          ...(app ? { app } : {}),
          ...(Array.isArray(args.args) ? { args: args.args } : {}),
        };
        return runMutatingAction({
          action: 'launch',
          params,
          args,
          summary: `Launched ${app || component || packageName}`,
          defaultSettleOverride: args.speed === 'fast' ? 2500 : 3000,
          expectContextChange: true,
          signal,
        });
      }

      case 'omni_open_url': {
        const url = assertString(args.url, 'url', { required: true, nonEmpty: true });
        return runMutatingAction({
          action: 'open_url',
          params: { url },
          args,
          summary: `Opened URL: ${url}`,
          defaultSettleOverride: args.speed === 'fast' ? 2500 : 3000,
          expectContextChange: true,
          signal,
        });
      }

      case 'omni_workflow': {
        if (args.listMacros) {
          const macros = await listMacros({ stateDir });
          return buildToolSuccess(
            { ok: true, macros },
            macros.length === 0
              ? ['No saved macros.']
              : macros.map((m) => `${m.name} (${m.stepCount} steps)${m.description ? ` — ${m.description}` : ''}`),
          );
        }
        if (args.deleteMacro) {
          const out = await deleteMacro({ name: assertString(args.deleteMacro, 'deleteMacro', { nonEmpty: true }), stateDir });
          return buildToolSuccess({ ok: true, ...out }, [`Deleted macro "${out.name}".`]);
        }

        const vars = args.vars && typeof args.vars === 'object' && !Array.isArray(args.vars) ? args.vars : {};
        let steps;
        if (args.saveAs) {
          if (!Array.isArray(args.steps) || args.steps.length === 0) {
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'saveAs requires non-empty steps array.');
          }
          const saved = await saveMacro({
            name: assertString(args.saveAs, 'saveAs', { nonEmpty: true }),
            steps: args.steps,
            description: args.description,
            stateDir,
          });
          return buildToolSuccess({ ok: true, saved: true, macro: saved }, [`Saved macro "${saved.name}" (${saved.stepCount} steps).`]);
        }

        if (args.macro) {
          const loaded = await loadMacro({ name: assertString(args.macro, 'macro', { nonEmpty: true }), vars, stateDir });
          steps = loaded.steps;
        } else if (Array.isArray(args.steps) && args.steps.length > 0) {
          steps = Object.keys(vars).length > 0 ? applyTemplateVars(args.steps, vars) : args.steps;
        } else {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_workflow requires steps, macro, saveAs, listMacros, or deleteMacro.');
        }

        const stopOnError = args.stopOnError !== undefined ? Boolean(args.stopOnError) : true;
        const finalObserve = args.finalObserve !== undefined ? Boolean(args.finalObserve) : true;
        const keepScreenOnMinutes = assertInt(args.keepScreenOnMinutes, 'keepScreenOnMinutes', { min: 0, max: 120 }) ?? 0;
        const speed = args.speed !== undefined ? assertString(args.speed, 'speed') : 'normal';
        if (!SPEED_TIERS.has(speed)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid speed "${speed}". Use fast, normal, or human.`);
        }
        const actionId = args.actionId !== undefined ? assertString(args.actionId, 'actionId', { nonEmpty: true }) : undefined;
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 300000 }) ?? Math.max(30000, steps.length * 10000);
        const params = {
          steps,
          stopOnError,
          finalObserve,
          ...(keepScreenOnMinutes > 0 ? { keepScreenOnMinutes } : {}),
          ...(actionId ? { actionId } : {}),
        };
        validateCommandParams('workflow', params);

        const res = await ipcCall({ action: 'workflow', target: args.target, actionId, params, timeoutMs, signal });
        let data;
        if (res?.ok) {
          data = res.data || {};
        } else if (res?.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND) {
          data = await runWorkflowFallback({
            steps,
            stopOnError,
            finalObserve,
            keepScreenOnMinutes,
            speed,
            target: resolveTarget(args.target),
            timeoutMs,
            signal,
          });
        } else {
          const err = res?.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'workflow failed.' };
          throw new ProtocolError(err.code, err.message, err.details);
        }
        const lines = formatWorkflowSummaryLines(data, steps.length);
        return buildToolSuccess({ ok: true, ...data }, lines);
      }

      case 'omni_wait_for': {
        const waitMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 300000 }) ?? 15000;
        const intervalMs = assertInt(args.intervalMs, 'intervalMs', { min: 60, max: 2000 }) ?? 120;
        const params = { timeoutMs: waitMs };
        for (const key of ['text', 'textContains', 'textGone', 'contentDesc', 'contentDescContains', 'contentDescGone', 'resourceId', 'packageName', 'className']) {
          if (args[key] !== undefined) params[key] = assertString(args[key], key);
        }
        const data = await executeWaitFor({
          target: resolveTarget(args.target),
          params,
          intervalMs,
          timeoutMs: Math.max(DEFAULT_TIMEOUT_MS, waitMs + 5000),
          signal,
        });
        return buildToolSuccess(
          { ok: true, ...data },
          [data.found ? `Condition matched in ${data.elapsedMs ?? '?'}ms` : `Condition timed out after ${data.elapsedMs ?? waitMs}ms`],
        );
      }

      case 'omni_screenshot': {
        const method = args.method !== undefined ? assertString(args.method, 'method') : 'auto';
        if (!SCREENSHOT_METHODS.has(method)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid method "${method}".`);
        }
        const includeUi = args.includeUi !== undefined ? Boolean(args.includeUi) : true;
        const includeImage = args.includeImage !== undefined ? Boolean(args.includeImage) : true;
        const params = { includeUi, method };
        if (args.maxWidth !== undefined) params.maxWidth = assertInt(args.maxWidth, 'maxWidth', { min: 64, max: 4096 });
        if (args.quality !== undefined) params.quality = assertInt(args.quality, 'quality', { min: 1, max: 100 });
        if (args.format !== undefined) {
          const fmt = assertString(args.format, 'format');
          if (!SCREENSHOT_FORMATS.has(fmt)) {
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid format "${fmt}". Use png or jpeg.`);
          }
          params.format = fmt;
        }
        if (args.crop !== undefined) params.crop = args.crop;
        const frameCount = assertInt(args.frames, 'frames', { min: 1, max: 12 }) ?? 1;
        const intervalMs = assertInt(args.intervalMs, 'intervalMs', { min: 50, max: 5000 }) ?? 200;
        if (args.frames !== undefined) params.frames = frameCount;
        if (args.intervalMs !== undefined) params.intervalMs = intervalMs;
        if (args.contactSheet) params.contactSheet = true;

        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 120000 }) ?? Math.max(DEFAULT_TIMEOUT_MS, frameCount * (intervalMs + 1500));
        const res = await dispatchChecked({ action: 'screenshot', target: args.target, params, timeoutMs, signal });
        if (!res.binary || res.binary.length === 0) {
          throw new ProtocolError(ERROR_CODES.ERR_INTERNAL, 'Device returned empty screenshot binary payload.');
        }

        const outDir = resolveOutDir(args.outDir || defaultOutDir, DEFAULT_SCREENSHOT_DIR);
        await fs.mkdir(outDir, { recursive: true });
        const baseName = args.name !== undefined ? sanitizeFileBase(args.name) : `shot_${timestampSlug()}`;
        const actualFormat = res.data?.captureTransform?.format || res.data?.format || args.format || (res.binaryMeta?.mime === 'image/jpeg' ? 'jpeg' : 'png');
        const mimeType = actualFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
        const ext = actualFormat === 'jpeg' ? 'jpg' : 'png';
        const imgName = `${baseName}.${ext}`;
        const jsonName = `${baseName}.json`;
        const imgPath = path.join(outDir, imgName);
        const uiPath = path.join(outDir, jsonName);

        const elements = Array.isArray(res.data?.elements) ? res.data.elements : [];
        const uiPayload = {
          timestamp: res.data?.timestamp || new Date().toISOString(),
          screen: res.data?.screen || null,
          activePackage: res.data?.activePackage || null,
          activeWindow: res.data?.activeWindow || null,
          screenshotFile: imgName,
          captureMethod: res.data?.captureMethod || method,
          elementCount: elements.length,
          elements,
        };
        await Promise.all([
          fs.writeFile(imgPath, res.binary),
          fs.writeFile(uiPath, `${JSON.stringify(uiPayload, null, 2)}\n`, 'utf8'),
        ]);

        const imageBlock = includeImage
          ? { type: 'image', data: res.binary.toString('base64'), mimeType }
          : null;
        return buildToolSuccess(
          {
            ok: true,
            imagePath: imgPath,
            uiPath,
            mimeType,
            bytes: res.binary.length,
            screen: res.data?.screen || null,
            activePackage: res.data?.activePackage || null,
            activeWindow: res.data?.activeWindow || null,
            elementCount: elements.length,
          },
          [`Saved screenshot: ${imgPath} (${res.binary.length} bytes, ${elements.length} UI elements)`, `Paired UI JSON: ${uiPath}`],
          imageBlock,
        );
      }

      case 'omni_action_status': {
        const actionId = assertString(args.actionId, 'actionId', { required: true, nonEmpty: true });
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 30000 }) ?? 5000;
        let data = null;
        const daemonRes = await ipcCall({ action: 'daemon.action_status', params: { actionId }, timeoutMs, signal });
        if (daemonRes?.ok) {
          data = daemonRes.data;
        } else if (daemonRes?.error?.code === ERROR_CODES.ERR_DAEMON_NOT_RUNNING) {
          throw new ProtocolError(daemonRes.error.code, daemonRes.error.message);
        }
        if (!data || data.status === 'unknown') {
          const agentRes = await ipcCall({ action: 'action_status', target: args.target, params: { actionId }, timeoutMs, signal }).catch(() => null);
          if (agentRes?.ok && agentRes.data) data = agentRes.data;
        }
        const out = data || { actionId, status: 'unknown' };
        return buildToolSuccess({ ok: true, ...out }, [`Action ${out.actionId}: ${out.status}`]);
      }

      case 'omni_screen_keep_awake': {
        const action = assertString(args.action, 'action', { required: true });
        if (!SCREEN_KEEP_AWAKE_ACTIONS.has(action)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid action "${action}". Use on, off, or status.`);
        }
        const params = { action };
        if (args.timeoutMin !== undefined) {
          params.timeoutMin = assertInt(args.timeoutMin, 'timeoutMin', { min: 1, max: 120 });
        }
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 30000 }) ?? DEFAULT_TIMEOUT_MS;
        const res = await dispatchChecked({ action: 'screen_keep_awake', target: args.target, params, timeoutMs, signal });
        const data = res.data || {};
        return buildToolSuccess(
          { ok: true, ...data },
          [`Keep-awake: ${data.active ? 'active' : 'inactive'}${data.expiresAt ? ` (expires ${data.expiresAt})` : ''}`],
        );
      }

      case 'omni_clipboard': {
        const action = assertString(args.action, 'action', { required: true });
        if (action !== 'get' && action !== 'set') {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_clipboard action must be "get" or "set".');
        }
        const text = action === 'set' ? assertString(args.text, 'text', { required: true }) : undefined;
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 30000 }) ?? DEFAULT_TIMEOUT_MS;
        const res = await dispatchChecked({ action: 'clipboard', target: args.target, params: { action, text }, timeoutMs, signal });
        const data = res.data || {};
        return buildToolSuccess(
          { ok: true, ...data },
          [action === 'get' ? String(data.text ?? '') : 'Clipboard updated.'],
        );
      }

      case 'omni_device_info': {
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 30000 }) ?? DEFAULT_TIMEOUT_MS;
        const res = await dispatchChecked({ action: 'device_info', target: args.target, params: {}, timeoutMs, signal });
        const info = res.data || {};
        return buildToolSuccess(
          { ok: true, ...info },
          [
            `Device: ${info.deviceName || 'unknown'} (${info.platform || 'unknown'}${info.osVersion ? ` ${info.osVersion}` : ''})`,
            `Active: ${info.activeWindow || info.activePackage || 'unknown'} | Paused: ${info.paused ? 'yes' : 'no'}`,
          ],
        );
      }

      case 'omni_script': {
        const action = args.action || 'run';
        const vars = (args.vars && typeof args.vars === 'object' && !Array.isArray(args.vars)) ? args.vars : {};
        if (action === 'list') {
          const scripts = await listScripts({ stateDir });
          return buildToolSuccess(
            { ok: true, count: scripts.length, scripts },
            scripts.length === 0 ? ['No saved scripts.'] : scripts.map((s) => `${s.name} (${s.lines} lines)`),
          );
        }
        if (action === 'show') {
          const loaded = await loadScript({ name: assertString(args.name, 'name', { required: true, nonEmpty: true }), stateDir });
          return buildToolSuccess({ ok: true, ...loaded }, [loaded.rawSource.trimEnd()]);
        }
        if (action === 'delete') {
          const del = await deleteScript({ name: assertString(args.name, 'name', { required: true, nonEmpty: true }), stateDir });
          return buildToolSuccess({ ok: true, ...del }, [`Deleted script "${del.name}".`]);
        }
        if (action === 'save') {
          const saved = await saveScript({
            name: assertString(args.name, 'name', { required: true, nonEmpty: true }),
            source: assertString(args.source, 'source', { required: true, nonEmpty: true }),
            stateDir,
          });
          return buildToolSuccess({ ok: true, ...saved }, [`Saved script "${saved.name}" (${saved.lines} lines).`]);
        }
        if (action === 'export') {
          const exp = await exportScript({
            name: assertString(args.name, 'name', { required: true, nonEmpty: true }),
            outFile: assertString(args.filePath, 'filePath', { required: true, nonEmpty: true }),
            stateDir,
          });
          return buildToolSuccess({ ok: true, ...exp }, [`Exported "${exp.name}" to ${exp.exportedTo}`]);
        }
        if (action === 'import') {
          const imp = await importScript({
            name: assertString(args.name, 'name', { required: true, nonEmpty: true }),
            inFile: assertString(args.filePath, 'filePath', { required: true, nonEmpty: true }),
            stateDir,
          });
          return buildToolSuccess({ ok: true, ...imp }, [`Imported "${imp.name}" (${imp.lines} lines).`]);
        }
        let source = typeof args.source === 'string' && args.source.length > 0 ? args.source : null;
        if (!source && args.name) {
          source = (await loadScript({ name: args.name, vars, stateDir })).source;
        }
        if (!source) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_script requires "source" or saved "name".');
        }
        if (action === 'lint') {
          const lint = lintOmniScript(source, { vars });
          return buildToolSuccess(
            lint,
            [
              `OmniScript lint: ${lint.ok ? 'OK' : 'ERRORS'} (${lint.opCount} ops, parse ${lint.parseMs}ms, est ~${lint.estimatedSec}s)`,
              ...lint.errors.map((e) => `ERR [L${e.line}] ${e.message}`),
              ...lint.warnings.map((w) => `WARN [L${w.line}] ${w.message}`),
            ],
          );
        }
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 300000 }) ?? DEFAULT_TIMEOUT_MS;
        const exec = async (cmd, params = {}) => {
          if (cmd === 'sleep') {
            await sleep(params.durationMs ?? 100, signal);
            return { sleptMs: params.durationMs ?? 100 };
          }
          if (cmd === 'observe') {
            return (await fetchObs({ target: args.target, compact: true, maxElements: 200, timeoutMs, signal })).snapshot;
          }
          const r = await dispatchChecked({ action: cmd, target: args.target, params, timeoutMs, signal });
          return r.data || {};
        };
        const out = await executeOmniScript(source, { vars, exec, profile: Boolean(args.profile), signal });
        return buildToolSuccess(
          out,
          [
            `OmniScript completed: ${out.executedSteps} steps in ${out.totalMs}ms (parse ${out.parseMs}ms, device ${out.deviceMs}ms)`,
            ...(out.profile?.slowestStep ? [`Slowest: L${out.profile.slowestStep.line} ${out.profile.slowestStep.cmd} (${out.profile.slowestStep.ms}ms)`] : []),
            ...out.logs.map((l) => `[L${l.line}] ${l.message}`),
          ],
        );
      }

      case 'omni_draw': {
        if (!Array.isArray(args.ops) || args.ops.length === 0) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_draw requires non-empty "ops" array.');
        }
        const width = assertInt(args.width, 'width', { min: 1, max: 100000 }) ?? 1080;
        const height = assertInt(args.height, 'height', { min: 1, max: 100000 }) ?? 2400;
        const batchSize = assertInt(args.batchSize, 'batchSize', { min: 1, max: 10 }) ?? 8;
        const gapMs = assertInt(args.gapMs, 'gapMs', { min: 0, max: 500 }) ?? 12;
        const compiled = compileDrawBatch(args.ops, { width, height, batchSize, gapMs });
        if (args.dryRun) {
          return buildToolSuccess(
            { ok: true, dryRun: true, opCount: compiled.opCount, strokeCount: compiled.strokeCount, totalPoints: compiled.totalPoints, batchCount: compiled.batchCount, estimatedMs: compiled.estimatedMs },
            [`Draw dry-run: ${compiled.opCount} ops -> ${compiled.strokeCount} strokes (${compiled.batchCount} batches, est ~${(compiled.estimatedMs / 1000).toFixed(2)}s)`],
          );
        }
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 300000 }) ?? Math.max(DEFAULT_TIMEOUT_MS, compiled.estimatedMs + 15000);
        const res = await dispatchChecked({
          action: 'draw',
          target: args.target,
          params: { ops: args.ops, strokes: compiled.strokes, batchSize, gapMs, width, height },
          timeoutMs,
          signal,
        });
        return buildToolSuccess(
          { ok: true, strokeCount: compiled.strokeCount, batchCount: compiled.batchCount, ...(res.data || {}) },
          [`Draw completed: ${compiled.strokeCount} strokes in ${compiled.batchCount} batch(es).`],
        );
      }

      case 'omni_form': {
        if (!Array.isArray(args.fields) || args.fields.length === 0) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'omni_form requires non-empty "fields" array.');
        }
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 300000 }) ?? DEFAULT_TIMEOUT_MS;
        const res = await dispatchChecked({
          action: 'fill_form',
          target: args.target,
          params: {
            fields: args.fields,
            ...(args.submit !== undefined ? { submit: Boolean(args.submit) } : {}),
            ...(args.submitSelector ? { submitSelector: normalizeSelector(args.submitSelector) } : {}),
          },
          timeoutMs,
          signal,
        });
        return buildToolSuccess({ ok: true, ...(res.data || {}) }, [`Filled ${args.fields.length} form field(s).`]);
      }

      case 'omni_region': {
        const x = assertInt(args.x, 'x', { min: 0, max: 100000, required: true });
        const y = assertInt(args.y, 'y', { min: 0, max: 100000, required: true });
        const w = assertInt(args.w, 'w', { min: 1, max: 100000, required: true });
        const h = assertInt(args.h, 'h', { min: 1, max: 100000, required: true });
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 60000 }) ?? DEFAULT_TIMEOUT_MS;
        const first = await dispatchChecked({
          action: 'region_hash',
          target: args.target,
          params: { x, y, w, h, ...(args.prevHash ? { prevHash: args.prevHash } : {}) },
          timeoutMs,
          signal,
        });
        if (!args.watch) {
          return buildToolSuccess(
            { ok: true, ...(first.data || {}) },
            [`Region (${x},${y},${w}x${h}) hash=${first.data?.hash}`],
          );
        }
        const baseHash = first.data?.hash;
        const t0 = Date.now();
        while (Date.now() - t0 < timeoutMs) {
          await sleep(120, signal);
          const next = await dispatchChecked({
            action: 'region_hash',
            target: args.target,
            params: { x, y, w, h, prevHash: baseHash },
            timeoutMs: Math.min(5000, timeoutMs),
            signal,
          });
          if (next.data?.changed || (next.data?.hash && next.data.hash !== baseHash)) {
            return buildToolSuccess(
              { ok: true, changed: true, elapsedMs: Date.now() - t0, ...(next.data || {}) },
              [`Region changed after ${Date.now() - t0}ms (hash=${next.data.hash})`],
            );
          }
        }
        return buildToolSuccess({ ok: true, changed: false, elapsedMs: Date.now() - t0, hash: baseHash }, [`Region unchanged after ${timeoutMs}ms`]);
      }

      case 'omni_highlight': {
        const x = assertInt(args.x, 'x', { min: 0, max: 100000, required: true });
        const y = assertInt(args.y, 'y', { min: 0, max: 100000, required: true });
        const radius = assertInt(args.radius, 'radius', { min: 6, max: 300 }) ?? 36;
        const durationMs = assertInt(args.durationMs, 'durationMs', { min: 50, max: 5000 }) ?? 450;
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 15000 }) ?? 5000;
        const res = await dispatchChecked({
          action: 'highlight',
          target: args.target,
          params: { x, y, radius, durationMs, ...(args.color ? { color: args.color } : {}) },
          timeoutMs,
          signal,
        });
        return buildToolSuccess({ ok: true, ...(res.data || {}) }, [`Highlighted (${x}, ${y}) for ${durationMs}ms.`]);
      }

      case 'omni_query': {
        const op = args.op || 'find';
        const timeoutMs = assertInt(args.timeoutMs, 'timeoutMs', { min: 100, max: 60000 }) ?? DEFAULT_TIMEOUT_MS;
        const { snapshot } = await fetchObs({ target: args.target, compact: true, maxElements: 500, timeoutMs, signal });
        if (op === 'dump_table') {
          const rows = extractTableRows(snapshot.elements || []);
          return buildToolSuccess({ ok: true, rowCount: rows.length, rows }, rows.map((r) => r.join(' | ')));
        }
        const selector = normalizeSelector(args.selector) || {};
        const matches = queryElements(snapshot.elements || [], selector);
        if (op === 'exists') {
          return buildToolSuccess({ ok: true, exists: matches.length > 0, count: matches.length }, [String(matches.length > 0)]);
        }
        if (op === 'count') {
          return buildToolSuccess({ ok: true, count: matches.length }, [String(matches.length)]);
        }
        if (op === 'extract_text') {
          const texts = matches.map((m) => m.text || m.contentDesc || '').filter(Boolean);
          return buildToolSuccess({ ok: true, count: texts.length, texts }, texts);
        }
        if (op === 'get_attr') {
          const attr = assertString(args.attr, 'attr') || 'text';
          const value = matches[0] ? (matches[0][attr] ?? null) : null;
          return buildToolSuccess({ ok: true, attr, value }, [value == null ? '' : String(value)]);
        }
        return buildToolSuccess(
          { ok: true, count: matches.length, matches },
          matches.map((m) => `[${m.ref}] ${m.text || m.contentDesc || m.className} (${m.center?.x},${m.center?.y})`),
        );
      }

      default:
        throw new ProtocolError(ERROR_CODES.ERR_UNKNOWN_COMMAND, `Unknown tool "${name}".`);
    }
  }

  return { callTool };
}

function negotiateProtocolVersion(requested) {
  if (typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)) {
    return requested;
  }
  return LATEST_PROTOCOL_VERSION;
}

/**
 * Creates a reusable JSON-RPC 2.0 MCP message handler (useful for both stdio transport and unit tests).
 */
export function createMcpMessageHandler(options = {}) {
  const ctx = createMcpContext(options);
  const inFlight = new Map();
  let initialized = false;

  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: msg && typeof msg === 'object' && !Array.isArray(msg) && Object.hasOwn(msg, 'id') ? msg.id : null,
        error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: 'Invalid JSON-RPC 2.0 request.' },
      };
    }

    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
    const { id, method, params } = msg;

    // Notifications (no id) never send a response.
    if (!hasId) {
      if (method === 'notifications/initialized') {
        initialized = true;
      } else if (method === 'notifications/cancelled' && params && Object.hasOwn(params, 'requestId')) {
        const controller = inFlight.get(params.requestId);
        if (controller) {
          controller.abort();
          inFlight.delete(params.requestId);
        }
      }
      return null;
    }

    try {
      switch (method) {
        case 'initialize': {
          const protocolVersion = negotiateProtocolVersion(params?.protocolVersion);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion,
              capabilities: {
                tools: {},
              },
              serverInfo: {
                name: 'omnipilot-mcp',
                version: VERSION,
              },
              instructions: SERVER_INSTRUCTIONS,
            },
          };
        }

        case 'ping':
          return { jsonrpc: '2.0', id, result: {} };

        case 'tools/list':
          return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };

        case 'tools/call': {
          const toolName = params?.name;
          if (typeof toolName !== 'string' || !TOOL_BY_NAME.has(toolName)) {
            return {
              jsonrpc: '2.0',
              id,
              error: {
                code: JSONRPC_ERRORS.INVALID_PARAMS,
                message: `Unknown tool: ${String(toolName)}`,
              },
            };
          }
          const controller = new AbortController();
          inFlight.set(id, controller);
          try {
            const result = await ctx.callTool(toolName, params?.arguments, { signal: controller.signal });
            return { jsonrpc: '2.0', id, result };
          } catch (err) {
            return { jsonrpc: '2.0', id, result: buildToolError(err) };
          } finally {
            inFlight.delete(id);
          }
        }

        default:
          return {
            jsonrpc: '2.0',
            id,
            error: {
              code: JSONRPC_ERRORS.METHOD_NOT_FOUND,
              message: `Method not found: ${method}`,
            },
          };
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: JSONRPC_ERRORS.INTERNAL_ERROR,
          message: err?.message || 'Internal server error.',
        },
      };
    }
  }

  return {
    handleMessage,
    isInitialized: () => initialized,
    cancelAll: () => {
      for (const c of inFlight.values()) c.abort();
      inFlight.clear();
    },
  };
}

/**
 * Starts the MCP stdio JSON-RPC 2.0 server loop (newline-delimited UTF-8).
 * Strictly writes ONLY JSON-RPC messages to stdout; diagnostics go to stderr.
 */
export function startMcpStdioServer({
  input = process.stdin,
  output = process.stdout,
  stderr = process.stderr,
  ...options
} = {}) {
  const handler = createMcpMessageHandler(options);
  let buffer = '';
  let closed = false;
  let activeCount = 0;

  const writeResponse = (obj) => {
    if (closed || !obj) return;
    output.write(`${JSON.stringify(obj)}\n`);
  };

  const inFlightPromises = new Set();

  const processLine = async (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: JSONRPC_ERRORS.PARSE_ERROR, message: `Parse error: ${err.message}` },
      });
      return;
    }

    activeCount += 1;
    const p = (async () => {
      try {
        const response = await handler.handleMessage(parsed);
        if (response) writeResponse(response);
      } catch (err) {
        stderr.write(`[omnipilot-mcp] unhandled error: ${err?.message || err}\n`);
      } finally {
        activeCount -= 1;
      }
    })();
    inFlightPromises.add(p);
    try {
      await p;
    } finally {
      inFlightPromises.delete(p);
    }
  };

  input.setEncoding('utf8');
  const onData = (chunk) => {
    buffer += chunk;
    if (Buffer.byteLength(buffer, 'utf8') > MAX_STDIO_LINE_BYTES) {
      stderr.write('[omnipilot-mcp] stdio line exceeded max limit; dropping buffer.\n');
      buffer = '';
      writeResponse({
        jsonrpc: '2.0',
        id: null,
        error: { code: JSONRPC_ERRORS.INVALID_REQUEST, message: 'Message exceeds maximum size limit.' },
      });
      return;
    }
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      void processLine(line);
    }
  };

  const onEnd = () => {
    if (buffer.trim().length > 0) {
      void processLine(buffer);
      buffer = '';
    }
    // Wait for any already-dispatched requests to flush responses before closing.
    Promise.allSettled([...inFlightPromises]).finally(() => {
      closed = true;
      handler.cancelAll();
    });
  };

  input.on('data', onData);
  input.once('end', onEnd);
  input.once('error', (err) => {
    stderr.write(`[omnipilot-mcp] stdin error: ${err?.message || err}\n`);
    onEnd();
  });

  return {
    stop: () => {
      input.off('data', onData);
      input.off('end', onEnd);
      closed = true;
      handler.cancelAll();
    },
    getActiveCount: () => activeCount,
  };
}
