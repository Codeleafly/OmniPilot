export const ERROR_CODES = Object.freeze({
  ERR_AUTH_FAILED: 'ERR_AUTH_FAILED',
  ERR_DEVICE_OFFLINE: 'ERR_DEVICE_OFFLINE',
  ERR_DEVICE_BUSY: 'ERR_DEVICE_BUSY',
  ERR_TARGET_NOT_FOUND: 'ERR_TARGET_NOT_FOUND',
  ERR_AMBIGUOUS_TARGET: 'ERR_AMBIGUOUS_TARGET',
  ERR_PAUSED_BY_USER: 'ERR_PAUSED_BY_USER',
  ERR_USER_DENIED: 'ERR_USER_DENIED',
  ERR_ACCESSIBILITY_DISABLED: 'ERR_ACCESSIBILITY_DISABLED',
  ERR_MEDIA_PROJECTION_REQUIRED: 'ERR_MEDIA_PROJECTION_REQUIRED',
  ERR_AUDIO_BLOCKED_BY_APP: 'ERR_AUDIO_BLOCKED_BY_APP',
  ERR_STORAGE_PERMISSION: 'ERR_STORAGE_PERMISSION',
  ERR_INVALID_PAYLOAD: 'ERR_INVALID_PAYLOAD',
  ERR_UNKNOWN_COMMAND: 'ERR_UNKNOWN_COMMAND',
  ERR_UNSUPPORTED: 'ERR_UNSUPPORTED',
  ERR_TIMEOUT: 'ERR_TIMEOUT',
  ERR_DAEMON_NOT_RUNNING: 'ERR_DAEMON_NOT_RUNNING',
  ERR_INTERNAL: 'ERR_INTERNAL',
});

export const SUPPORTED_PLATFORMS = new Set(['android', 'windows', 'linux', 'macos', 'browser']);

export const WS_MESSAGE_TYPES = Object.freeze({
  AUTH_CHALLENGE: 'auth_challenge',
  AUTH_RESPONSE: 'auth_response',
  AUTH_OK: 'auth_ok',
  AUTH_ERROR: 'auth_error',
  CMD_REQUEST: 'cmd_request',
  CMD_RESPONSE: 'cmd_response',
  DEVICE_STATUS: 'device_status',
  PING: 'ping',
  PONG: 'pong',
});

export const DEVICE_COMMANDS = new Set([
  'screenshot',
  'ui_tree',
  'tap',
  'click',
  'move',
  'scroll',
  'long_press',
  'swipe',
  'pinch',
  'gesture',
  'multi_tap',
  'joystick',
  'two_finger_swipe',
  'rotate',
  'combo',
  'draw',
  'region_hash',
  'fill_form',
  'highlight',
  'type',
  'key',
  'launch',
  'open_url',
  'audio',
  'files.ls',
  'files.read',
  'files.write',
  'files.mkdir',
  'clipboard',
  'windows',
  'browser',
  'shell',
  'device_info',
  'observe',
  'workflow',
  'wait_for',
  'action_status',
  'screen_keep_awake',
]);

export const MODIFIER_KEYS = new Set([
  'CTRL',
  'LCTRL',
  'RCTRL',
  'ALT',
  'LALT',
  'RALT',
  'SHIFT',
  'LSHIFT',
  'RSHIFT',
  'META',
  'LWIN',
  'RWIN',
]);

export const KEY_ALIASES = Object.freeze({
  CONTROL: 'CTRL',
  OPTION: 'ALT',
  WIN: 'META',
  SUPER: 'META',
  CMD: 'META',
  COMMAND: 'META',
  ESC: 'ESCAPE',
  RETURN: 'ENTER',
  DEL: 'DELETE',
  INS: 'INSERT',
  PGUP: 'PAGE_UP',
  PGDN: 'PAGE_DOWN',
  PRTSC: 'PRINT_SCREEN',
  PRINTSCREEN: 'PRINT_SCREEN',
  '-': 'MINUS',
  '=': 'EQUALS',
  '[': 'LEFT_BRACKET',
  ']': 'RIGHT_BRACKET',
  '\\': 'BACKSLASH',
  ';': 'SEMICOLON',
  "'": 'APOSTROPHE',
  '`': 'GRAVE',
  ',': 'COMMA',
  '.': 'PERIOD',
  '/': 'SLASH',
});

export const ALLOWED_KEYS = new Set([
  // Android & OS navigation/global keys
  'HOME',
  'BACK',
  'RECENTS',
  'NOTIFICATIONS',
  'QUICK_SETTINGS',
  'POWER_DIALOG',
  'ENTER',
  'LOCK_SCREEN',
  'TAKE_SCREENSHOT',
  'DPAD_UP',
  'DPAD_DOWN',
  'DPAD_LEFT',
  'DPAD_RIGHT',
  'DPAD_CENTER',
  'TAB',
  'ESCAPE',
  // Standard keyboard navigation, editing & locks
  'UP',
  'DOWN',
  'LEFT',
  'RIGHT',
  'SPACE',
  'BACKSPACE',
  'DELETE',
  'INSERT',
  'END',
  'PAGE_UP',
  'PAGE_DOWN',
  'CAPS_LOCK',
  'NUM_LOCK',
  'SCROLL_LOCK',
  'PRINT_SCREEN',
  'PAUSE',
  'MENU',
  'APPS',
  // Modifiers (usable standalone or in combos like CTRL+W)
  ...MODIFIER_KEYS,
  // Function keys F1..F24
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  // Letters A..Z
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)),
  // Digits 0..9
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  // Numpad
  ...Array.from({ length: 10 }, (_, i) => `NUMPAD_${i}`),
  'NUMPAD_ADD',
  'NUMPAD_SUB',
  'NUMPAD_MUL',
  'NUMPAD_DIV',
  'NUMPAD_DECIMAL',
  'NUMPAD_ENTER',
  // Punctuation
  'MINUS',
  'EQUALS',
  'PLUS',
  'LEFT_BRACKET',
  'RIGHT_BRACKET',
  'BACKSLASH',
  'SEMICOLON',
  'APOSTROPHE',
  'GRAVE',
  'COMMA',
  'PERIOD',
  'SLASH',
  // Media keys
  'VOLUME_UP',
  'VOLUME_DOWN',
  'VOLUME_MUTE',
  'MEDIA_PLAY_PAUSE',
  'MEDIA_NEXT',
  'MEDIA_PREV',
  'MEDIA_STOP',
]);

export const MOUSE_BUTTONS = new Set(['left', 'right', 'middle']);
export const KEY_ACTIONS = new Set(['press', 'down', 'up']);
export const SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right']);
export const TYPE_MODES = new Set(['auto', 'paste', 'step']);
export const COMBO_STEP_TYPES = new Set(['tap', 'click', 'move', 'scroll', 'swipe', 'multi_tap', 'wait', 'key', 'joystick', 'type']);
export const SCREENSHOT_METHODS = new Set(['auto', 'accessibility', 'projection', 'desktop', 'browser']);
export const SCREENSHOT_FORMATS = new Set(['png', 'jpeg']);
export const OBSERVE_SCREENSHOT_MODES = new Set(['none', 'thumb', 'full']);
export const OBSERVE_FORMATS = new Set(['json', 'text', 'dense']);
export const SPEED_TIERS = new Set(['fast', 'normal', 'human']);
export const SCREEN_KEEP_AWAKE_ACTIONS = new Set(['on', 'off', 'status']);
export const WORKFLOW_STEP_TYPES = new Set([
  'launch',
  'observe',
  'tap_selector',
  'type_selector',
  'tap',
  'type',
  'type_batch',
  'select_all_replace',
  'fill_form',
  'key',
  'hotkey',
  'swipe',
  'scroll',
  'scroll_to',
  'dismiss_if',
  'dismiss_keyboard',
  'wait_for',
  'wait_ms',
  'wait_stable',
  'burst_tap',
  'draw',
  'region_hash',
  'highlight',
  'if_visible',
  'if_not_visible',
  'repeat_until',
  'retry',
  'assert_changed',
  'assert_text',
  'assert_not_text',
  'assert_pkg',
  'back_until_pkg',
  'screenshot',
  'open_url',
  'clipboard',
  'capture_series',
]);
export const BROWSER_ACTIONS = new Set(['tabs', 'new-tab', 'close-tab', 'back', 'forward', 'reload', 'eval']);
export const AUDIO_SOURCES = new Set(['internal', 'mic']);
export const MAX_BINARY_META_BYTES = 1024 * 1024;
export const MAX_COMBO_STEPS = 50;
export const MAX_WORKFLOW_STEPS = 50;
export const MAX_OBSERVE_ELEMENTS = 500;
export const MAX_GESTURE_SEGMENTS = 20;
export const MAX_GESTURE_DURATION_MS = 60_000;

export class ProtocolError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.details = details;
  }
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parses and normalizes a key or key-combination string (e.g. "HOME", "CTRL+W", "ctrl+shift+t").
 */
export function parseKeyCombo(rawKey, prefix = '') {
  if (typeof rawKey !== 'string' || rawKey.trim().length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}key must be a non-empty string.`);
  }
  const rawParts = rawKey.trim().split('+');
  if (rawParts.some((p) => p.trim().length === 0)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid ${prefix}key syntax "${rawKey}".`);
  }
  if (rawParts.length > 5) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}key combination supports at most 5 keys.`);
  }

  const tokens = rawParts.map((part) => {
    const upper = part.trim().toUpperCase();
    const mapped = KEY_ALIASES[upper] || upper;
    if (!ALLOWED_KEYS.has(mapped)) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `Invalid ${prefix}key "${rawKey}" (unknown token "${part.trim()}").`,
      );
    }
    return mapped;
  });

  const nonModifiers = tokens.filter((t) => !MODIFIER_KEYS.has(t));
  if (nonModifiers.length > 1) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid ${prefix}key combination "${rawKey}": combine modifiers (CTRL/ALT/SHIFT/META) with at most one primary key.`,
    );
  }

  // Deduplicate modifiers while preserving primary key last
  const seenMods = new Set();
  const ordered = [];
  for (const t of tokens) {
    if (MODIFIER_KEYS.has(t)) {
      if (!seenMods.has(t)) {
        seenMods.add(t);
        ordered.push(t);
      }
    }
  }
  if (nonModifiers.length === 1) {
    ordered.push(nonModifiers[0]);
  }

  return {
    canonical: ordered.join('+'),
    tokens: ordered,
  };
}

/**
 * Encodes a binary protocol frame:
 * [4-byte uint32 BE metadataLength][UTF-8 JSON metadata][raw payload bytes]
 */
export function encodeBinaryFrame(metadata, payload = Buffer.alloc(0)) {
  if (!isPlainObject(metadata)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata must be a plain object.');
  }
  if (typeof metadata.id !== 'string' || metadata.id.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata requires non-empty "id".');
  }
  if (typeof metadata.kind !== 'string' || metadata.kind.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata requires non-empty "kind".');
  }

  const normalizedMeta = {
    chunkIndex: 0,
    totalChunks: 1,
    mime: 'application/octet-stream',
    ...metadata,
  };
  const metaBuf = Buffer.from(JSON.stringify(normalizedMeta), 'utf8');
  if (metaBuf.length > MAX_BINARY_META_BYTES) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata exceeds maximum size.');
  }

  const bodyBuf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const frame = Buffer.allocUnsafe(4 + metaBuf.length + bodyBuf.length);
  frame.writeUInt32BE(metaBuf.length, 0);
  metaBuf.copy(frame, 4);
  bodyBuf.copy(frame, 4 + metaBuf.length);
  return frame;
}

/**
 * Decodes a binary protocol frame into { metadata, payload }.
 */
export function decodeBinaryFrame(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary frame shorter than 4-byte header.');
  }
  const metaLen = buffer.readUInt32BE(0);
  if (metaLen === 0 || metaLen > MAX_BINARY_META_BYTES || 4 + metaLen > buffer.length) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid binary metadata length: ${metaLen}.`);
  }

  let metadata;
  try {
    metadata = JSON.parse(buffer.subarray(4, 4 + metaLen).toString('utf8'));
  } catch (err) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Malformed binary metadata JSON: ${err.message}`);
  }

  if (!isPlainObject(metadata) || typeof metadata.id !== 'string' || !metadata.id) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary frame metadata missing valid "id".');
  }

  const payload = buffer.subarray(4 + metaLen);
  return { metadata, payload };
}

function assertInt(val, name, min = -1_000_000, max = 1_000_000) {
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Parameter "${name}" must be an integer in [${min}, ${max}].`);
  }
}

function assertNumber(val, name, min = 0, max = 1_000_000) {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Parameter "${name}" must be a finite number in [${min}, ${max}].`);
  }
}

function assertOptionalBoolean(val, name) {
  if (val !== undefined && typeof val !== 'boolean') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `"${name}" must be boolean.`);
  }
}

function assertPointList(points, name, { minPoints = 1, maxPoints = 500 } = {}) {
  if (!Array.isArray(points) || points.length < minPoints || points.length > maxPoints) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `"${name}" must be an array of ${minPoints}..${maxPoints} [x, y] points.`,
    );
  }
  for (const pt of points) {
    if (
      !Array.isArray(pt) ||
      pt.length !== 2 ||
      !Number.isFinite(pt[0]) ||
      !Number.isFinite(pt[1]) ||
      pt[0] < 0 ||
      pt[0] > 100_000 ||
      pt[1] < 0 ||
      pt[1] > 100_000
    ) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `"${name}" contains invalid [x, y] point.`);
    }
  }
}

function assertValidUrl(rawUrl, fieldName = 'url') {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Requires non-empty "${fieldName}".`);
  }
  try {
    const parsed = new URL(rawUrl.trim());
    if (!parsed.protocol) {
      throw new Error('missing scheme');
    }
  } catch {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid URL "${rawUrl}". Include a scheme such as https://`);
  }
}

function assertHumanJitter(params, prefix = '') {
  assertOptionalBoolean(params.human, `${prefix}human`);
  if (params.returnObserve !== undefined) assertOptionalBoolean(params.returnObserve, `${prefix}returnObserve`);
  if (params.observeDiff !== undefined) assertOptionalBoolean(params.observeDiff, `${prefix}observeDiff`);
  if (params.settleMs !== undefined) assertInt(params.settleMs, `${prefix}settleMs`, 0, 5000);
  if (params.expectHash !== undefined && (typeof params.expectHash !== 'string' || params.expectHash.length > 64)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}expectHash must be a string (<= 64 chars).`);
  }
  if (params.speed !== undefined && (typeof params.speed !== 'string' || !SPEED_TIERS.has(params.speed))) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid ${prefix}speed "${params.speed}". Allowed: fast, normal, human.`);
  }
  if (params.jitter !== undefined) {
    assertInt(params.jitter, `${prefix}jitter`, 0, 200);
  }
}

function validateStrokeSpec(stroke, label, { allowContinuations = false, prevContinuedIds = null, usedContinuations = null } = {}) {
  if (!isPlainObject(stroke)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${label} must be an object.`);
  }
  assertPointList(stroke.points, `${label}.points`, { minPoints: 1, maxPoints: 500 });

  const startMs = stroke.startMs ?? 0;
  const durationMs = stroke.durationMs ?? 300;
  if (stroke.startMs !== undefined) assertInt(stroke.startMs, `${label}.startMs`, 0, MAX_GESTURE_DURATION_MS - 1);
  if (stroke.durationMs !== undefined) assertInt(stroke.durationMs, `${label}.durationMs`, 1, MAX_GESTURE_DURATION_MS);
  if (startMs + durationMs > MAX_GESTURE_DURATION_MS) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${label} startMs + durationMs exceeds ${MAX_GESTURE_DURATION_MS}ms.`);
  }

  assertOptionalBoolean(stroke.smooth, `${label}.smooth`);
  assertOptionalBoolean(stroke.willContinue, `${label}.willContinue`);

  if (stroke.id !== undefined && (typeof stroke.id !== 'string' || stroke.id.trim().length === 0 || stroke.id.length > 64 || stroke.id === '__anonymous__')) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${label}.id must be a non-empty string (<= 64 chars).`);
  }
  if (
    stroke.continuesFrom !== undefined &&
    (typeof stroke.continuesFrom !== 'string' || stroke.continuesFrom.trim().length === 0 || stroke.continuesFrom.length > 64 || stroke.continuesFrom === '__anonymous__')
  ) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${label}.continuesFrom must be a non-empty string.`);
  }

  if (!allowContinuations) {
    if (stroke.willContinue === true || stroke.continuesFrom !== undefined) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `${label} cannot use willContinue or continuesFrom outside multi-segment "segments".`,
      );
    }
  } else if (stroke.continuesFrom !== undefined) {
    if (!prevContinuedIds || !prevContinuedIds.has(stroke.continuesFrom)) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `${label}.continuesFrom ("${stroke.continuesFrom}") does not match a willContinue stroke id from the previous segment.`,
      );
    }
    if (usedContinuations?.has(stroke.continuesFrom)) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `${label}.continuesFrom ("${stroke.continuesFrom}") cannot be continued by multiple strokes.`,
      );
    }
    usedContinuations?.add(stroke.continuesFrom);
    if (stroke.startMs !== undefined && stroke.startMs !== 0) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${label}.startMs must be 0 when continuing a previous stroke.`);
    }
  }

  return startMs + durationMs;
}

function assertActionId(val, prefix = '') {
  if (val === undefined) return;
  if (typeof val !== 'string' || val.trim().length === 0 || val.length > 128) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}actionId must be a non-empty string (<= 128 chars).`);
  }
}

export function validateSelector(selector, prefix = '') {
  if (!isPlainObject(selector)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}selector must be an object.`);
  }
  const stringFields = ['text', 'contentDesc', 'resourceId', 'className', 'ref'];
  let fieldCount = 0;
  for (const field of stringFields) {
    const v = selector[field];
    if (v !== undefined) {
      if (typeof v !== 'string' || v.trim().length === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}selector.${field} must be a non-empty string.`);
      }
      fieldCount += 1;
    }
  }
  if (fieldCount === 0) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `${prefix}selector requires at least one of: text, contentDesc, resourceId, className, ref.`,
    );
  }
  if (selector.nth !== undefined) {
    assertInt(selector.nth, `${prefix}selector.nth`, 0, 1000);
  }
  assertOptionalBoolean(selector.contains, `${prefix}selector.contains`);
}

function validateWaitForParams(params, prefix = '') {
  const stringFields = [
    'text',
    'textContains',
    'textGone',
    'contentDesc',
    'contentDescContains',
    'contentDescGone',
    'resourceId',
    'packageName',
    'className',
  ];
  let condCount = 0;
  for (const field of stringFields) {
    const v = params[field];
    if (v !== undefined) {
      if (typeof v !== 'string' || v.trim().length === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}${field} must be a non-empty string.`);
      }
      condCount += 1;
    }
  }
  if (condCount === 0) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `${prefix}wait_for requires at least one condition (text, textContains, textGone, contentDesc, contentDescContains, contentDescGone, resourceId, packageName, or className).`,
    );
  }
  if (params.timeoutMs !== undefined) {
    assertInt(params.timeoutMs, `${prefix}timeoutMs`, 100, 300_000);
  }
}

function validateScreenshotOptions(params, prefix = '') {
  const method = params.method ?? 'auto';
  if (!SCREENSHOT_METHODS.has(method)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid ${prefix}screenshot method: ${method}`);
  }
  assertOptionalBoolean(params.includeUi, `${prefix}includeUi`);
  if (params.maxWidth !== undefined) assertInt(params.maxWidth, `${prefix}maxWidth`, 64, 4096);
  if (params.quality !== undefined) assertInt(params.quality, `${prefix}quality`, 1, 100);
  if (params.format !== undefined && (typeof params.format !== 'string' || !SCREENSHOT_FORMATS.has(params.format))) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid ${prefix}format "${params.format}". Allowed: png, jpeg.`);
  }
  if (params.crop !== undefined) {
    if (!isPlainObject(params.crop)) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}crop must be an object {x, y, w, h}.`);
    }
    assertInt(params.crop.x, `${prefix}crop.x`, 0, 100_000);
    assertInt(params.crop.y, `${prefix}crop.y`, 0, 100_000);
    assertInt(params.crop.w, `${prefix}crop.w`, 1, 100_000);
    assertInt(params.crop.h, `${prefix}crop.h`, 1, 100_000);
  }
  if (params.frames !== undefined) assertInt(params.frames, `${prefix}frames`, 1, 12);
  if (params.intervalMs !== undefined) assertInt(params.intervalMs, `${prefix}intervalMs`, 50, 5000);
  assertOptionalBoolean(params.contactSheet, `${prefix}contactSheet`);
}

function validateTapParams(params, prefix = '') {
  const hasXY = params.x !== undefined || params.y !== undefined;
  const hasSelector = params.selector !== undefined;
  if (hasXY && hasSelector) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}tap accepts either (x, y) or selector, not both.`);
  }
  if (hasSelector) {
    validateSelector(params.selector, prefix);
  } else {
    assertInt(params.x, `${prefix}x`, 0, 100_000);
    assertInt(params.y, `${prefix}y`, 0, 100_000);
  }
  if (params.durationMs !== undefined) assertInt(params.durationMs, `${prefix}durationMs`, 1, MAX_GESTURE_DURATION_MS);
  assertHumanJitter(params, prefix);
  assertActionId(params.actionId, prefix);
}

function validateClickParams(params, prefix = '') {
  validateTapParams(params, prefix);
  if (params.button !== undefined && (typeof params.button !== 'string' || !MOUSE_BUTTONS.has(params.button))) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid ${prefix}button "${params.button}". Allowed: ${Array.from(MOUSE_BUTTONS).join(', ')}`,
    );
  }
  if (params.clicks !== undefined) assertInt(params.clicks, `${prefix}clicks`, 1, 5);
}

function validateMoveParams(params, prefix = '') {
  const hasXY = params.x !== undefined || params.y !== undefined;
  const hasWaypoints = params.waypoints !== undefined;
  if (hasXY === hasWaypoints) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}move requires either (x, y) or waypoints, not both.`);
  }
  if (hasXY) {
    assertInt(params.x, `${prefix}x`, 0, 100_000);
    assertInt(params.y, `${prefix}y`, 0, 100_000);
  } else {
    assertPointList(params.waypoints, `${prefix}waypoints`, { minPoints: 1, maxPoints: 100 });
  }
  if (params.durationMs !== undefined) assertInt(params.durationMs, `${prefix}durationMs`, 0, MAX_GESTURE_DURATION_MS);
  if (params.curve !== undefined) assertInt(params.curve, `${prefix}curve`, -2_000, 2_000);
  assertHumanJitter(params, prefix);
}

function validateScrollParams(params, prefix = '') {
  if (params.x !== undefined || params.y !== undefined) {
    assertInt(params.x, `${prefix}x`, 0, 100_000);
    assertInt(params.y, `${prefix}y`, 0, 100_000);
  }
  const hasDirection = params.direction !== undefined;
  const hasDelta = params.dx !== undefined || params.dy !== undefined;
  if (!hasDirection && !hasDelta) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}scroll requires --direction or --dx/--dy.`);
  }
  if (hasDirection) {
    if (typeof params.direction !== 'string' || !SCROLL_DIRECTIONS.has(params.direction)) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `Invalid ${prefix}direction "${params.direction}". Allowed: up, down, left, right.`,
      );
    }
    if (params.amount !== undefined) assertInt(params.amount, `${prefix}amount`, 1, 100);
  }
  if (params.dx !== undefined) assertInt(params.dx, `${prefix}dx`, -100, 100);
  if (params.dy !== undefined) assertInt(params.dy, `${prefix}dy`, -100, 100);
  if (params.durationMs !== undefined) assertInt(params.durationMs, `${prefix}durationMs`, 0, MAX_GESTURE_DURATION_MS);
  assertOptionalBoolean(params.human, `${prefix}human`);
}

function validateSwipeParams(params, prefix = '') {
  assertInt(params.x1, `${prefix}x1`, 0, 100_000);
  assertInt(params.y1, `${prefix}y1`, 0, 100_000);
  assertInt(params.x2, `${prefix}x2`, 0, 100_000);
  assertInt(params.y2, `${prefix}y2`, 0, 100_000);
  const durationMs = params.durationMs ?? 300;
  const holdStartMs = params.holdStartMs ?? 0;
  const holdEndMs = params.holdEndMs ?? 0;
  if (params.durationMs !== undefined) assertInt(params.durationMs, `${prefix}durationMs`, 1, MAX_GESTURE_DURATION_MS);
  if (params.holdStartMs !== undefined) assertInt(params.holdStartMs, `${prefix}holdStartMs`, 0, 30_000);
  if (params.holdEndMs !== undefined) assertInt(params.holdEndMs, `${prefix}holdEndMs`, 0, 30_000);
  if (holdStartMs + durationMs + holdEndMs > MAX_GESTURE_DURATION_MS) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `${prefix}swipe holdStartMs + durationMs + holdEndMs (${holdStartMs + durationMs + holdEndMs}ms) exceeds ${MAX_GESTURE_DURATION_MS}ms.`,
    );
  }
  if (params.curve !== undefined) assertInt(params.curve, `${prefix}curve`, -2_000, 2_000);
  assertHumanJitter(params, prefix);
  return holdStartMs + durationMs + holdEndMs;
}

function validateMultiTapParams(params, prefix = '') {
  assertPointList(params.points, `${prefix}points`, { minPoints: 2, maxPoints: 10 });
  const durationMs = params.durationMs ?? 50;
  const staggerMs = params.staggerMs ?? 0;
  if (params.durationMs !== undefined) assertInt(params.durationMs, `${prefix}durationMs`, 1, MAX_GESTURE_DURATION_MS);
  if (params.staggerMs !== undefined) assertInt(params.staggerMs, `${prefix}staggerMs`, 0, 5_000);
  assertHumanJitter(params, prefix);
  const totalSpan = (params.points.length - 1) * staggerMs + durationMs;
  if (totalSpan > MAX_GESTURE_DURATION_MS) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}multi_tap total span exceeds ${MAX_GESTURE_DURATION_MS}ms.`);
  }
  return totalSpan;
}

function validateJoystickParams(params, prefix = '') {
  assertInt(params.x, `${prefix}x`, 0, 100_000);
  assertInt(params.y, `${prefix}y`, 0, 100_000);

  const hasAngle = params.angle !== undefined;
  const hasDistance = params.distance !== undefined;
  const hasDx = params.dx !== undefined;
  const hasDy = params.dy !== undefined;
  const hasWaypoints = params.waypoints !== undefined;

  const modeCount = Number(hasAngle || hasDistance) + Number(hasDx || hasDy) + Number(hasWaypoints);
  if (modeCount !== 1) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `${prefix}joystick requires exactly one target mode: (angle + distance), (dx + dy), or waypoints.`,
    );
  }

  if (hasAngle || hasDistance) {
    if (!hasAngle || !hasDistance) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}joystick polar mode requires both "angle" and "distance".`);
    }
    assertNumber(params.angle, `${prefix}angle`, -3_600, 3_600);
    assertInt(params.distance, `${prefix}distance`, 1, 5_000);
  } else if (hasDx || hasDy) {
    if (!hasDx || !hasDy) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}joystick delta mode requires both "dx" and "dy".`);
    }
    assertInt(params.dx, `${prefix}dx`, -5_000, 5_000);
    assertInt(params.dy, `${prefix}dy`, -5_000, 5_000);
  } else {
    assertPointList(params.waypoints, `${prefix}waypoints`, { minPoints: 1, maxPoints: 20 });
  }

  const defaultMoveMs = hasWaypoints ? Math.max(120, params.waypoints.length * 80) : 120;
  const moveMs = params.moveMs ?? defaultMoveMs;
  const holdMs = params.holdMs ?? 500;
  if (params.moveMs !== undefined) assertInt(params.moveMs, `${prefix}moveMs`, 1, 30_000);
  if (params.holdMs !== undefined) assertInt(params.holdMs, `${prefix}holdMs`, 0, 55_000);

  const totalMs = moveMs + holdMs;
  if (totalMs > MAX_GESTURE_DURATION_MS) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}joystick moveMs + holdMs exceeds ${MAX_GESTURE_DURATION_MS}ms.`);
  }

  assertHumanJitter(params, prefix);

  if (params.buttons !== undefined) {
    if (!Array.isArray(params.buttons) || params.buttons.length > 9) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}buttons must be an array of at most 9 action buttons.`);
    }
    for (const [bIdx, btn] of params.buttons.entries()) {
      if (!isPlainObject(btn)) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}buttons[${bIdx}] must be an object.`);
      }
      assertInt(btn.x, `${prefix}buttons[${bIdx}].x`, 0, 100_000);
      assertInt(btn.y, `${prefix}buttons[${bIdx}].y`, 0, 100_000);
      const atMs = btn.atMs ?? 0;
      const btnDur = btn.durationMs ?? 50;
      if (btn.atMs !== undefined) assertInt(btn.atMs, `${prefix}buttons[${bIdx}].atMs`, 0, MAX_GESTURE_DURATION_MS - 1);
      if (btn.durationMs !== undefined) assertInt(btn.durationMs, `${prefix}buttons[${bIdx}].durationMs`, 1, 10_000);
      if (atMs + btnDur > totalMs) {
        throw new ProtocolError(
          ERROR_CODES.ERR_INVALID_PAYLOAD,
          `${prefix}buttons[${bIdx}] atMs + durationMs (${atMs + btnDur}ms) exceeds joystick duration (${totalMs}ms).`,
        );
      }
    }
  }

  return totalMs;
}

function validateKeyParams(params, prefix = '') {
  parseKeyCombo(params.key, prefix);
  if (params.action !== undefined && (typeof params.action !== 'string' || !KEY_ACTIONS.has(params.action))) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid ${prefix}action "${params.action}". Allowed: press, down, up.`,
    );
  }
  if (params.repeat !== undefined) assertInt(params.repeat, `${prefix}repeat`, 1, 50);
  assertOptionalBoolean(params.human, `${prefix}human`);
}

function validateTypeParams(params, prefix = '') {
  if (typeof params.text !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix ? `${prefix}text` : '"text"'} must be a string.`);
  }
  if (params.selector !== undefined) {
    validateSelector(params.selector, prefix);
  }
  assertActionId(params.actionId, prefix);
  assertOptionalBoolean(params.clear, `${prefix}clear`);
  assertOptionalBoolean(params.submit, `${prefix}submit`);
  if (params.mode !== undefined && (typeof params.mode !== 'string' || !TYPE_MODES.has(params.mode))) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid ${prefix}type mode "${params.mode}". Allowed: ${Array.from(TYPE_MODES).join(', ')}`,
    );
  }
  if (params.delayMs !== undefined) assertInt(params.delayMs, `${prefix}delayMs`, 0, 2_000);
  assertOptionalBoolean(params.human, `${prefix}human`);

  const mode = params.mode ?? 'auto';
  const human = Boolean(params.human);
  const effDelay = params.delayMs !== undefined
    ? params.delayMs
    : mode === 'step'
      ? 35
      : human && mode !== 'paste'
        ? 42
        : 0;
  return Array.from(params.text).length * effDelay;
}

/**
 * Validates command name and parameters before sending over WebSocket or IPC.
 */
export function validateCommandParams(command, params = {}) {
  if (typeof command !== 'string' || !DEVICE_COMMANDS.has(command)) {
    throw new ProtocolError(ERROR_CODES.ERR_UNKNOWN_COMMAND, `Unknown device command: ${String(command)}`);
  }
  if (!isPlainObject(params)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Command params must be an object.');
  }

  switch (command) {
    case 'screenshot': {
      validateScreenshotOptions(params);
      break;
    }
    case 'observe': {
      assertOptionalBoolean(params.compact, 'compact');
      assertOptionalBoolean(params.diff, 'diff');
      assertOptionalBoolean(params.interactiveOnly, 'interactiveOnly');
      assertOptionalBoolean(params.includeAll, 'includeAll');
      if (params.format !== undefined && (typeof params.format !== 'string' || !OBSERVE_FORMATS.has(params.format))) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid observe format "${params.format}". Allowed: json, text.`);
      }
      if (params.screenshot !== undefined && (typeof params.screenshot !== 'string' || !OBSERVE_SCREENSHOT_MODES.has(params.screenshot))) {
        throw new ProtocolError(
          ERROR_CODES.ERR_INVALID_PAYLOAD,
          `Invalid observe screenshot mode "${params.screenshot}". Allowed: none, thumb, full.`,
        );
      }
      if (params.maxElements !== undefined) {
        assertInt(params.maxElements, 'maxElements', 1, MAX_OBSERVE_ELEMENTS);
      }
      break;
    }
    case 'wait_for': {
      validateWaitForParams(params);
      break;
    }
    case 'action_status': {
      if (typeof params.actionId !== 'string' || params.actionId.trim().length === 0 || params.actionId.length > 128) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'action_status requires non-empty "actionId".');
      }
      break;
    }
    case 'screen_keep_awake': {
      if (typeof params.action !== 'string' || !SCREEN_KEEP_AWAKE_ACTIONS.has(params.action)) {
        throw new ProtocolError(
          ERROR_CODES.ERR_INVALID_PAYLOAD,
          `screen_keep_awake action must be one of: ${Array.from(SCREEN_KEEP_AWAKE_ACTIONS).join(', ')}.`,
        );
      }
      if (params.timeoutMin !== undefined) {
        assertInt(params.timeoutMin, 'timeoutMin', 1, 120);
      }
      break;
    }
    case 'workflow': {
      if (!Array.isArray(params.steps) || params.steps.length === 0 || params.steps.length > MAX_WORKFLOW_STEPS) {
        throw new ProtocolError(
          ERROR_CODES.ERR_INVALID_PAYLOAD,
          `workflow "steps" must be an array of 1..${MAX_WORKFLOW_STEPS} steps.`,
        );
      }
      assertOptionalBoolean(params.stopOnError, 'stopOnError');
      assertOptionalBoolean(params.finalObserve, 'finalObserve');
      if (params.keepScreenOnMinutes !== undefined) {
        assertInt(params.keepScreenOnMinutes, 'keepScreenOnMinutes', 0, 120);
      }
      assertActionId(params.actionId);
      for (const [idx, step] of params.steps.entries()) {
        if (!isPlainObject(step) || typeof step.type !== 'string' || !WORKFLOW_STEP_TYPES.has(step.type)) {
          throw new ProtocolError(
            ERROR_CODES.ERR_INVALID_PAYLOAD,
            `workflow steps[${idx}].type must be one of: ${Array.from(WORKFLOW_STEP_TYPES).join(', ')}`,
          );
        }
        const prefix = `steps[${idx}].`;
        assertActionId(step.actionId, prefix);
        switch (step.type) {
          case 'launch': {
            const hasPkg = typeof step.packageName === 'string' && step.packageName.trim().length > 0;
            const hasComp = typeof step.component === 'string' && step.component.trim().length > 0;
            const hasApp = typeof step.app === 'string' && step.app.trim().length > 0;
            if (!hasPkg && !hasComp && !hasApp) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}launch requires packageName, component, or app.`);
            }
            break;
          }
          case 'observe':
            assertOptionalBoolean(step.compact, `${prefix}compact`);
            assertOptionalBoolean(step.diff, `${prefix}diff`);
            assertOptionalBoolean(step.interactiveOnly, `${prefix}interactiveOnly`);
            if (step.maxElements !== undefined) assertInt(step.maxElements, `${prefix}maxElements`, 1, MAX_OBSERVE_ELEMENTS);
            break;
          case 'tap_selector':
            validateSelector(step.selector, prefix);
            if (step.durationMs !== undefined) assertInt(step.durationMs, `${prefix}durationMs`, 1, MAX_GESTURE_DURATION_MS);
            assertHumanJitter(step, prefix);
            break;
          case 'type_selector':
            validateSelector(step.selector, prefix);
            validateTypeParams(step, prefix);
            break;
          case 'tap':
            validateTapParams(step, prefix);
            break;
          case 'type':
            validateTypeParams(step, prefix);
            break;
          case 'key':
          case 'hotkey':
            validateKeyParams(step, prefix);
            break;
          case 'swipe':
            validateSwipeParams(step, prefix);
            break;
          case 'scroll':
            validateScrollParams(step, prefix);
            break;
          case 'wait_for':
            validateWaitForParams(step, prefix);
            break;
          case 'wait_ms':
            assertInt(step.durationMs, `${prefix}durationMs`, 1, 60_000);
            break;
          case 'screenshot':
          case 'capture_series':
            validateScreenshotOptions(step, prefix);
            break;
          case 'open_url':
            assertValidUrl(step.url, `${prefix}url`);
            break;
          case 'clipboard':
            if (step.action !== 'get' && step.action !== 'set') {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}clipboard action must be "get" or "set".`);
            }
            if (step.action === 'set' && typeof step.text !== 'string') {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}clipboard set requires string "text".`);
            }
            break;
          case 'type_batch':
            if (!Array.isArray(step.items) || step.items.length === 0) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}type_batch requires non-empty "items" array.`);
            }
            break;
          case 'select_all_replace':
            validateTypeParams(step, prefix);
            break;
          case 'fill_form':
            if (!Array.isArray(step.fields) || step.fields.length === 0) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}fill_form requires non-empty "fields" array.`);
            }
            break;
          case 'scroll_to':
          case 'dismiss_if':
            validateSelector(step.selector, prefix);
            break;
          case 'dismiss_keyboard':
          case 'assert_changed':
            break;
          case 'wait_stable':
            if (step.timeoutMs !== undefined) assertInt(step.timeoutMs, `${prefix}timeoutMs`, 50, 30_000);
            break;
          case 'burst_tap':
            assertInt(step.x, `${prefix}x`, 0, 100_000);
            assertInt(step.y, `${prefix}y`, 0, 100_000);
            assertInt(step.count, `${prefix}count`, 1, MAX_COMBO_STEPS);
            break;
          case 'draw':
            if ((!Array.isArray(step.ops) || step.ops.length === 0) && (!Array.isArray(step.strokes) || step.strokes.length === 0)) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}draw requires non-empty "ops" or "strokes" array.`);
            }
            break;
          case 'region_hash':
            assertInt(step.x, `${prefix}x`, 0, 100_000);
            assertInt(step.y, `${prefix}y`, 0, 100_000);
            assertInt(step.w, `${prefix}w`, 1, 100_000);
            assertInt(step.h, `${prefix}h`, 1, 100_000);
            break;
          case 'highlight':
            assertInt(step.x, `${prefix}x`, 0, 100_000);
            assertInt(step.y, `${prefix}y`, 0, 100_000);
            break;
          case 'if_visible':
          case 'if_not_visible':
            validateSelector(step.selector, prefix);
            if (!Array.isArray(step.then)) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}${step.type} requires "then" array.`);
            }
            break;
          case 'repeat_until':
            validateSelector(step.selector, prefix);
            if (!Array.isArray(step.steps) || step.steps.length === 0) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}repeat_until requires non-empty "steps" array.`);
            }
            if (step.maxIters !== undefined) assertInt(step.maxIters, `${prefix}maxIters`, 1, 100);
            break;
          case 'retry':
            if (!Array.isArray(step.steps) || step.steps.length === 0) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}retry requires non-empty "steps" array.`);
            }
            if (step.attempts !== undefined) assertInt(step.attempts, `${prefix}attempts`, 1, 10);
            break;
          case 'assert_text':
          case 'assert_not_text':
            if (typeof step.text !== 'string' || step.text.length === 0) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}${step.type} requires non-empty "text".`);
            }
            break;
          case 'assert_pkg':
          case 'back_until_pkg':
            if (typeof step.packageName !== 'string' || step.packageName.length === 0) {
              throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}${step.type} requires non-empty "packageName".`);
            }
            break;
        }
      }
      break;
    }
    case 'ui_tree': {
      assertOptionalBoolean(params.includeAll, 'includeAll');
      break;
    }
    case 'tap':
    case 'long_press': {
      validateTapParams(params);
      break;
    }
    case 'click': {
      validateClickParams(params);
      break;
    }
    case 'move': {
      validateMoveParams(params);
      break;
    }
    case 'scroll': {
      validateScrollParams(params);
      break;
    }
    case 'swipe': {
      validateSwipeParams(params);
      break;
    }
    case 'pinch': {
      assertInt(params.x, 'x', 0, 100_000);
      assertInt(params.y, 'y', 0, 100_000);
      assertNumber(params.scale, 'scale', 0.05, 20);
      if (params.spread !== undefined) assertInt(params.spread, 'spread', 10, 10_000);
      if (params.durationMs !== undefined) assertInt(params.durationMs, 'durationMs', 10, MAX_GESTURE_DURATION_MS);
      assertOptionalBoolean(params.human, 'human');
      break;
    }
    case 'gesture': {
      const hasStrokes = params.strokes !== undefined;
      const hasSegments = params.segments !== undefined;
      if (hasStrokes === hasSegments) {
        throw new ProtocolError(
          ERROR_CODES.ERR_INVALID_PAYLOAD,
          'gesture requires either "strokes" or "segments" (and not both).',
        );
      }
      if (hasStrokes) {
        if (!Array.isArray(params.strokes) || params.strokes.length === 0 || params.strokes.length > 10) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '"strokes" must be an array of 1..10 strokes.');
        }
        for (const [idx, stroke] of params.strokes.entries()) {
          validateStrokeSpec(stroke, `Stroke[${idx}]`, { allowContinuations: false });
        }
      } else {
        if (!Array.isArray(params.segments) || params.segments.length === 0 || params.segments.length > MAX_GESTURE_SEGMENTS) {
          throw new ProtocolError(
            ERROR_CODES.ERR_INVALID_PAYLOAD,
            `"segments" must be an array of 1..${MAX_GESTURE_SEGMENTS} segments.`,
          );
        }
        let prevContinuedIds = new Set();
        let totalDurationMs = 0;
        for (const [sIdx, seg] of params.segments.entries()) {
          if (!isPlainObject(seg) || !Array.isArray(seg.strokes) || seg.strokes.length === 0 || seg.strokes.length > 10) {
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Segment[${sIdx}].strokes must be an array of 1..10 strokes.`);
          }
          const segmentIds = new Set();
          const nextContinuedIds = new Set();
          const usedContinuations = new Set();
          let segmentMaxEnd = 0;
          const isLast = sIdx === params.segments.length - 1;

          for (const [idx, stroke] of seg.strokes.entries()) {
            const label = `Segment[${sIdx}].strokes[${idx}]`;
            const strokeEnd = validateStrokeSpec(stroke, label, {
              allowContinuations: true,
              prevContinuedIds,
              usedContinuations,
            });
            segmentMaxEnd = Math.max(segmentMaxEnd, strokeEnd);

            if (
              sIdx > 0 &&
              prevContinuedIds.has('__anonymous__') &&
              stroke.continuesFrom === undefined &&
              seg.strokes.length === 1 &&
              (stroke.startMs ?? 0) === 0
            ) {
              usedContinuations.add('__anonymous__');
            }

            if (stroke.id !== undefined) {
              if (segmentIds.has(stroke.id)) {
                throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Segment[${sIdx}] has duplicate stroke id "${stroke.id}".`);
              }
              segmentIds.add(stroke.id);
            }
            if (stroke.willContinue === true) {
              if (isLast) {
                throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${label} cannot set willContinue=true on the final segment.`);
              }
              if (stroke.id !== undefined) {
                nextContinuedIds.add(stroke.id);
              } else {
                if (nextContinuedIds.has('__anonymous__')) {
                  throw new ProtocolError(
                    ERROR_CODES.ERR_INVALID_PAYLOAD,
                    `Segment[${sIdx}] has multiple willContinue strokes; assign unique "id" values.`,
                  );
                }
                nextContinuedIds.add('__anonymous__');
              }
            }
          }
          if (sIdx > 0 && usedContinuations.size !== prevContinuedIds.size) {
            const missing = Array.from(prevContinuedIds).filter((id) => !usedContinuations.has(id));
            throw new ProtocolError(
              ERROR_CODES.ERR_INVALID_PAYLOAD,
              `Segment[${sIdx}] must continue all willContinue strokes from Segment[${sIdx - 1}] (missing: ${missing.join(', ')}).`,
            );
          }
          totalDurationMs += segmentMaxEnd;
          if (totalDurationMs > MAX_GESTURE_DURATION_MS) {
            throw new ProtocolError(
              ERROR_CODES.ERR_INVALID_PAYLOAD,
              `gesture total duration across segments exceeds ${MAX_GESTURE_DURATION_MS}ms.`,
            );
          }
          prevContinuedIds = nextContinuedIds;
        }
      }
      break;
    }
    case 'multi_tap': {
      validateMultiTapParams(params);
      break;
    }
    case 'joystick': {
      validateJoystickParams(params);
      break;
    }
    case 'two_finger_swipe': {
      assertInt(params.x1, 'x1', 0, 100_000);
      assertInt(params.y1, 'y1', 0, 100_000);
      assertInt(params.x2, 'x2', 0, 100_000);
      assertInt(params.y2, 'y2', 0, 100_000);
      if (params.spacing !== undefined) assertInt(params.spacing, 'spacing', 10, 2_000);
      if (params.durationMs !== undefined) assertInt(params.durationMs, 'durationMs', 1, MAX_GESTURE_DURATION_MS);
      assertHumanJitter(params);
      break;
    }
    case 'rotate': {
      assertInt(params.x, 'x', 0, 100_000);
      assertInt(params.y, 'y', 0, 100_000);
      assertNumber(params.angle, 'angle', -720, 720);
      if (params.angle === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Parameter "angle" for rotate must be non-zero.');
      }
      if (params.radius !== undefined) assertInt(params.radius, 'radius', 10, 5_000);
      if (params.startAngle !== undefined) assertNumber(params.startAngle, 'startAngle', -3_600, 3_600);
      if (params.durationMs !== undefined) assertInt(params.durationMs, 'durationMs', 10, MAX_GESTURE_DURATION_MS);
      assertOptionalBoolean(params.human, 'human');
      break;
    }
    case 'combo': {
      const hasSteps = params.steps !== undefined;
      const hasBurst = params.x !== undefined || params.y !== undefined || params.count !== undefined;
      if (hasSteps && hasBurst) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'combo accepts either "steps" or burst shorthand (x, y, count), not both.');
      }
      if (!hasSteps && !hasBurst) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'combo requires either "steps" or burst shorthand (x, y, count).');
      }
      const repeat = params.repeat ?? 1;
      if (params.repeat !== undefined) assertInt(params.repeat, 'repeat', 1, 20);

      if (hasSteps) {
        if (!Array.isArray(params.steps) || params.steps.length === 0 || params.steps.length > MAX_COMBO_STEPS) {
          throw new ProtocolError(
            ERROR_CODES.ERR_INVALID_PAYLOAD,
            `combo "steps" must be an array of 1..${MAX_COMBO_STEPS} steps.`,
          );
        }
        let totalDurationMs = 0;
        for (const [idx, step] of params.steps.entries()) {
          if (!isPlainObject(step) || typeof step.type !== 'string' || !COMBO_STEP_TYPES.has(step.type)) {
            throw new ProtocolError(
              ERROR_CODES.ERR_INVALID_PAYLOAD,
              `steps[${idx}].type must be one of: ${Array.from(COMBO_STEP_TYPES).join(', ')}`,
            );
          }
          const prefix = `steps[${idx}].`;
          switch (step.type) {
            case 'tap':
              validateTapParams(step, prefix);
              totalDurationMs += step.durationMs ?? 50;
              break;
            case 'click':
              validateClickParams(step, prefix);
              totalDurationMs += step.durationMs ?? 50;
              break;
            case 'move':
              validateMoveParams(step, prefix);
              totalDurationMs += step.durationMs ?? 200;
              break;
            case 'scroll':
              validateScrollParams(step, prefix);
              totalDurationMs += step.durationMs ?? 150;
              break;
            case 'swipe':
              totalDurationMs += validateSwipeParams(step, prefix);
              break;
            case 'multi_tap':
              totalDurationMs += validateMultiTapParams(step, prefix);
              break;
            case 'wait':
              assertInt(step.durationMs, `${prefix}durationMs`, 1, 30_000);
              totalDurationMs += step.durationMs;
              break;
            case 'key':
              validateKeyParams(step, prefix);
              break;
            case 'type':
              totalDurationMs += validateTypeParams(step, prefix);
              break;
            case 'joystick':
              totalDurationMs += validateJoystickParams(step, prefix);
              break;
          }
          if (totalDurationMs * repeat > MAX_GESTURE_DURATION_MS) {
            throw new ProtocolError(
              ERROR_CODES.ERR_INVALID_PAYLOAD,
              `combo total estimated duration exceeds ${MAX_GESTURE_DURATION_MS}ms.`,
            );
          }
        }
      } else {
        assertInt(params.x, 'x', 0, 100_000);
        assertInt(params.y, 'y', 0, 100_000);
        assertInt(params.count, 'count', 1, MAX_COMBO_STEPS);
        const intervalMs = params.intervalMs ?? 40;
        const durationMs = params.durationMs ?? 30;
        if (params.intervalMs !== undefined) assertInt(params.intervalMs, 'intervalMs', 0, 10_000);
        if (params.durationMs !== undefined) assertInt(params.durationMs, 'durationMs', 1, 5_000);
        assertHumanJitter(params);
        const singleBurstMs = params.count * durationMs + (params.count - 1) * intervalMs;
        const totalBurstMs = repeat * singleBurstMs + (repeat - 1) * intervalMs;
        if (totalBurstMs > MAX_GESTURE_DURATION_MS) {
          throw new ProtocolError(
            ERROR_CODES.ERR_INVALID_PAYLOAD,
            `combo burst total duration (${totalBurstMs}ms) exceeds ${MAX_GESTURE_DURATION_MS}ms.`,
          );
        }
      }
      break;
    }
    case 'type': {
      validateTypeParams(params);
      break;
    }
    case 'key': {
      validateKeyParams(params);
      break;
    }
    case 'launch': {
      const hasPkg = typeof params.packageName === 'string' && params.packageName.trim().length > 0;
      const hasComp = typeof params.component === 'string' && params.component.trim().length > 0;
      const hasApp = typeof params.app === 'string' && params.app.trim().length > 0;
      if (!hasPkg && !hasComp && !hasApp) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'launch requires non-empty "packageName", "component", or "app".');
      }
      if (params.packageName != null && typeof params.packageName !== 'string') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '"packageName" must be a string.');
      }
      if (params.component != null && (typeof params.component !== 'string' || !params.component.includes('/'))) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '"component" must be in "<package>/<activity>" format.');
      }
      if (params.args !== undefined && (!Array.isArray(params.args) || params.args.some((a) => typeof a !== 'string'))) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '"args" must be an array of strings.');
      }
      break;
    }
    case 'open_url': {
      assertValidUrl(params.url, 'url');
      break;
    }
    case 'browser': {
      if (typeof params.action !== 'string' || !BROWSER_ACTIONS.has(params.action)) {
        throw new ProtocolError(
          ERROR_CODES.ERR_INVALID_PAYLOAD,
          `browser action must be one of: ${Array.from(BROWSER_ACTIONS).join(', ')}.`,
        );
      }
      if (params.tabId !== undefined) {
        assertInt(params.tabId, 'tabId', 1, 2_147_483_647);
      }
      if (params.action === 'new-tab' && params.url !== undefined) {
        assertValidUrl(params.url, 'url');
      }
      if (params.action === 'eval') {
        if (typeof params.script !== 'string' || params.script.trim().length === 0) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'browser eval requires non-empty "script".');
        }
        if (params.script.length > 256_000) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'browser eval "script" exceeds 256000 characters.');
        }
      }
      break;
    }
    case 'audio': {
      assertInt(params.durationSec, 'durationSec', 1, 60);
      const source = params.source ?? 'internal';
      if (!AUDIO_SOURCES.has(source)) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid audio source: ${source}`);
      }
      break;
    }
    case 'files.ls':
    case 'files.read':
    case 'files.mkdir': {
      if (typeof params.path !== 'string' || params.path.includes('\0')) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '"path" must be a valid string.');
      }
      if (command !== 'files.ls' && params.path.trim().length === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '"path" must not be empty.');
      }
      break;
    }
    case 'files.write': {
      if (typeof params.path !== 'string' || params.path.includes('\0') || params.path.trim().length === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'files.write requires non-empty valid "path".');
      }
      break;
    }
    case 'clipboard': {
      if (params.action !== 'get' && params.action !== 'set') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'clipboard action must be "get" or "set".');
      }
      if (params.action === 'set' && typeof params.text !== 'string') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'clipboard set requires string "text".');
      }
      break;
    }
    case 'windows': {
      if (params.action !== 'list' && params.action !== 'focus') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'windows action must be "list" or "focus".');
      }
      if (params.action === 'focus') {
        const hasId = typeof params.id === 'string' && params.id.trim().length > 0;
        const hasTitle = typeof params.title === 'string' && params.title.trim().length > 0;
        const hasPid = Number.isInteger(params.pid) && params.pid > 0;
        if (!hasId && !hasTitle && !hasPid) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'windows focus requires "id", "title", or "pid".');
        }
      }
      break;
    }
    case 'shell': {
      if (typeof params.command !== 'string' || params.command.trim().length === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'shell requires non-empty "command".');
      }
      if (params.cwd !== undefined && typeof params.cwd !== 'string') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'shell "cwd" must be a string.');
      }
      if (params.shell !== undefined && typeof params.shell !== 'string') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'shell "shell" must be a string.');
      }
      if (params.timeoutMs !== undefined) assertInt(params.timeoutMs, 'timeoutMs', 100, 300_000);
      break;
    }
    case 'device_info':
      break;
    case 'draw': {
      const hasOps = Array.isArray(params.ops) && params.ops.length > 0;
      const hasStrokes = Array.isArray(params.strokes) && params.strokes.length > 0;
      if (!hasOps && !hasStrokes) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'draw requires non-empty "ops" or "strokes" array.');
      }
      if (params.batchSize !== undefined) assertInt(params.batchSize, 'batchSize', 1, 10);
      if (params.gapMs !== undefined) assertInt(params.gapMs, 'gapMs', 0, 500);
      if (params.width !== undefined) assertInt(params.width, 'width', 1, 100_000);
      if (params.height !== undefined) assertInt(params.height, 'height', 1, 100_000);
      break;
    }
    case 'region_hash': {
      assertInt(params.x, 'x', 0, 100_000);
      assertInt(params.y, 'y', 0, 100_000);
      assertInt(params.w, 'w', 1, 100_000);
      assertInt(params.h, 'h', 1, 100_000);
      if (params.prevHash !== undefined && typeof params.prevHash !== 'string') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'region_hash "prevHash" must be a string.');
      }
      break;
    }
    case 'fill_form': {
      if (!Array.isArray(params.fields) || params.fields.length === 0 || params.fields.length > 40) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'fill_form requires "fields" array of 1..40 entries.');
      }
      for (const [idx, field] of params.fields.entries()) {
        if (!isPlainObject(field)) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `fill_form fields[${idx}] must be an object.`);
        }
        validateSelector(field.selector, `fields[${idx}].`);
        if (typeof field.text !== 'string') {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `fill_form fields[${idx}].text must be a string.`);
        }
        assertOptionalBoolean(field.clear, `fields[${idx}].clear`);
      }
      assertOptionalBoolean(params.submit, 'submit');
      if (params.submitSelector !== undefined) validateSelector(params.submitSelector, 'submitSelector.');
      break;
    }
    case 'highlight': {
      assertInt(params.x, 'x', 0, 100_000);
      assertInt(params.y, 'y', 0, 100_000);
      if (params.radius !== undefined) assertInt(params.radius, 'radius', 6, 300);
      if (params.durationMs !== undefined) assertInt(params.durationMs, 'durationMs', 50, 5000);
      if (params.color !== undefined && typeof params.color !== 'string') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'highlight "color" must be a string.');
      }
      break;
    }
  }
}

/**
 * Validates an incoming WebSocket JSON control message.
 */
export function validateWsMessage(msg) {
  if (!isPlainObject(msg) || typeof msg.type !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'WS message must be a JSON object with string "type".');
  }

  switch (msg.type) {
    case WS_MESSAGE_TYPES.AUTH_RESPONSE:
      if (typeof msg.deviceId !== 'string' || !msg.deviceId || typeof msg.hmac !== 'string' || !msg.hmac) {
        throw new ProtocolError(ERROR_CODES.ERR_AUTH_FAILED, 'auth_response requires "deviceId" and "hmac".');
      }
      if (msg.platform !== undefined) {
        if (typeof msg.platform !== 'string' || !SUPPORTED_PLATFORMS.has(msg.platform.toLowerCase())) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unsupported platform "${msg.platform}".`);
        }
      }
      break;
    case WS_MESSAGE_TYPES.CMD_RESPONSE:
      if (typeof msg.id !== 'string' || !msg.id || typeof msg.ok !== 'boolean') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'cmd_response requires "id" and boolean "ok".');
      }
      break;
    case WS_MESSAGE_TYPES.DEVICE_STATUS:
    case WS_MESSAGE_TYPES.PING:
    case WS_MESSAGE_TYPES.PONG:
      break;
    default:
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unsupported WS message type: ${msg.type}`);
  }
  return msg;
}

/**
 * Validates an incoming local IPC request from the CLI client.
 */
export function validateIpcRequest(req) {
  if (!isPlainObject(req)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'IPC request must be a JSON object.');
  }
  if (typeof req.token !== 'string' || !req.token) {
    throw new ProtocolError(ERROR_CODES.ERR_AUTH_FAILED, 'IPC request missing token.');
  }
  if (typeof req.action !== 'string' || !req.action) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'IPC request missing action.');
  }
  if (req.target !== undefined && req.target !== null && typeof req.target !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'IPC request "target" must be a string.');
  }
  if (
    req.action !== 'daemon.status' &&
    req.action !== 'daemon.stop' &&
    req.action !== 'daemon.devices' &&
    req.action !== 'daemon.pair' &&
    req.action !== 'daemon.action_status' &&
    req.action !== 'daemon.observe_cache' &&
    req.action !== 'daemon.history' &&
    req.action !== 'daemon.observe_wait'
  ) {
    validateCommandParams(req.action, req.params ?? {});
  }
  if (req.actionId !== undefined && (typeof req.actionId !== 'string' || req.actionId.trim().length === 0 || req.actionId.length > 128)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'IPC request "actionId" must be a non-empty string (<= 128 chars).');
  }
  return req;
}
