/**
 * Pure Web/ESM protocol, framing, URL, WebCrypto auth, and key-mapping utilities
 * shared between the MV3 extension service worker and Node unit tests.
 */

export const APP_VERSION = '1.0.0';
export const BINARY_CHUNK_SIZE = 512 * 1024;
export const MAX_BINARY_META_BYTES = 1024 * 1024;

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

export class ExtensionProtocolError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = 'ExtensionProtocolError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (typeof input === 'string') return textEncoder.encode(input);
  throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Expected Uint8Array, ArrayBuffer, or string.');
}

/**
 * Parses an OmniPilot connect URL, stripping ?code=, normalizing / to /ws,
 * and detecting insecure ws:// endpoints.
 */
export function parseSmartUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Connection URL is empty.');
  }
  let url;
  try {
    url = new URL(rawUrl.trim());
  } catch (err) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid URL: ${err.message}`);
  }

  const scheme = url.protocol.toLowerCase();
  if (scheme !== 'ws:' && scheme !== 'wss:') {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'URL must start with ws:// or wss://');
  }
  if (!url.hostname) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Connection URL missing host.');
  }

  const pairingCode = (url.searchParams.get('code') || '').trim();
  url.searchParams.delete('code');

  if (!url.pathname || url.pathname === '/') {
    url.pathname = '/ws';
  }

  return {
    wsEndpointUrl: url.toString(),
    pairingCode,
    isInsecureWs: scheme === 'ws:',
    host: url.hostname,
  };
}

export function bytesToHex(bytes) {
  const arr = toUint8Array(bytes);
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha256Hex(input) {
  const bytes = toUint8Array(input);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret, message) {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_AUTH_FAILED, 'HMAC secret must be a non-empty string.');
  }
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    textEncoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await globalThis.crypto.subtle.sign('HMAC', key, textEncoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function deriveSessionSecret(sessionToken) {
  return sha256Hex(sessionToken);
}

export async function signAuthChallenge(secret, nonce, deviceId, serverTs) {
  return hmacSha256Hex(secret, `${nonce}:${deviceId}:${serverTs}`);
}

/**
 * Encodes a binary protocol frame:
 * [4B uint32 BE metaLen][UTF-8 JSON metadata][raw payload bytes]
 */
export function encodeBinaryFrame(metadata, payload = new Uint8Array(0)) {
  if (!isPlainObject(metadata)) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata must be a plain object.');
  }
  if (typeof metadata.id !== 'string' || metadata.id.length === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata requires non-empty "id".');
  }
  if (typeof metadata.kind !== 'string' || metadata.kind.length === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata requires non-empty "kind".');
  }

  const normalizedMeta = {
    chunkIndex: 0,
    totalChunks: 1,
    mime: 'application/octet-stream',
    ...metadata,
  };
  const metaBytes = textEncoder.encode(JSON.stringify(normalizedMeta));
  if (metaBytes.length > MAX_BINARY_META_BYTES) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary metadata exceeds maximum size.');
  }

  const bodyBytes = toUint8Array(payload);
  const frame = new Uint8Array(4 + metaBytes.length + bodyBytes.length);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, metaBytes.length, false);
  frame.set(metaBytes, 4);
  frame.set(bodyBytes, 4 + metaBytes.length);
  return frame;
}

/**
 * Decodes a binary protocol frame into { metadata, payload }.
 */
export function decodeBinaryFrame(input) {
  const bytes = toUint8Array(input);
  if (bytes.byteLength < 4) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary frame shorter than 4-byte header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(0, false);
  if (metaLen === 0 || metaLen > MAX_BINARY_META_BYTES || 4 + metaLen > bytes.byteLength) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid binary metadata length: ${metaLen}.`);
  }

  let metadata;
  try {
    const metaStr = textDecoder.decode(bytes.subarray(4, 4 + metaLen));
    metadata = JSON.parse(metaStr);
  } catch (err) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Malformed binary metadata JSON: ${err.message}`);
  }

  if (!isPlainObject(metadata) || typeof metadata.id !== 'string' || !metadata.id) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Binary frame metadata missing valid "id".');
  }

  return {
    metadata,
    payload: bytes.subarray(4 + metaLen),
  };
}

export function splitBinaryChunks(input, chunkSize = BINARY_CHUNK_SIZE) {
  const bytes = toUint8Array(input);
  if (bytes.byteLength === 0) return [new Uint8Array(0)];
  const chunks = [];
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize)));
  }
  return chunks;
}

export const BinaryFrameCodec = Object.freeze({
  CHUNK_SIZE: BINARY_CHUNK_SIZE,
  encode: encodeBinaryFrame,
  decode: decodeBinaryFrame,
  splitChunks: splitBinaryChunks,
});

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
  ...MODIFIER_KEYS,
  ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
  ...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)),
  ...Array.from({ length: 10 }, (_, i) => String(i)),
  ...Array.from({ length: 10 }, (_, i) => `NUMPAD_${i}`),
  'NUMPAD_ADD',
  'NUMPAD_SUB',
  'NUMPAD_MUL',
  'NUMPAD_DIV',
  'NUMPAD_DECIMAL',
  'NUMPAD_ENTER',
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
  'VOLUME_UP',
  'VOLUME_DOWN',
  'VOLUME_MUTE',
  'MEDIA_PLAY_PAUSE',
  'MEDIA_NEXT',
  'MEDIA_PREV',
  'MEDIA_STOP',
]);

/**
 * Parses and normalizes a key or key-combination string matching cli/src/protocol/schema.js.
 */
export function parseKeyCombo(rawKey, prefix = '') {
  if (typeof rawKey !== 'string' || rawKey.trim().length === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}key must be a non-empty string.`);
  }
  const rawParts = rawKey.trim().split('+');
  if (rawParts.some((p) => p.trim().length === 0)) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid ${prefix}key syntax "${rawKey}".`);
  }
  if (rawParts.length > 5) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `${prefix}key combination supports at most 5 keys.`);
  }

  const tokens = rawParts.map((part) => {
    const upper = part.trim().toUpperCase();
    const mapped = KEY_ALIASES[upper] || upper;
    if (!ALLOWED_KEYS.has(mapped)) {
      throw new ExtensionProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `Invalid ${prefix}key "${rawKey}" (unknown token "${part.trim()}").`,
      );
    }
    return mapped;
  });

  const nonModifiers = tokens.filter((t) => !MODIFIER_KEYS.has(t));
  if (nonModifiers.length > 1) {
    throw new ExtensionProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid ${prefix}key combination "${rawKey}": combine modifiers with at most one primary key.`,
    );
  }

  const seenMods = new Set();
  const ordered = [];
  for (const t of tokens) {
    if (MODIFIER_KEYS.has(t) && !seenMods.has(t)) {
      seenMods.add(t);
      ordered.push(t);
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

export function normalizeCanonicalModifier(token) {
  if (token === 'LCTRL' || token === 'RCTRL') return 'CTRL';
  if (token === 'LALT' || token === 'RALT') return 'ALT';
  if (token === 'LSHIFT' || token === 'RSHIFT') return 'SHIFT';
  if (token === 'LWIN' || token === 'RWIN') return 'META';
  return token;
}

export function normalizeKeyRequest(params = {}) {
  if (typeof params.key === 'string' && params.key.trim().length > 0) {
    const parsed = parseKeyCombo(params.key);
    return buildKeyDescriptor(parsed.tokens);
  }
  if (Array.isArray(params.keys) && params.keys.length > 0) {
    const parsed = parseKeyCombo(params.keys.join('+'));
    return buildKeyDescriptor(parsed.tokens);
  }
  throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'key command requires "key" or "keys".');
}

function buildKeyDescriptor(tokens) {
  const modifiers = new Set();
  let primary = null;
  const canonicalTokens = [];
  for (const token of tokens) {
    if (MODIFIER_KEYS.has(token)) {
      const norm = normalizeCanonicalModifier(token);
      modifiers.add(norm);
      if (!canonicalTokens.includes(norm)) canonicalTokens.push(norm);
    } else {
      primary = token;
      canonicalTokens.push(token);
    }
  }
  return {
    canonical: canonicalTokens.join('+'),
    rawCanonical: tokens.join('+'),
    tokens,
    modifiers,
    primary,
  };
}

const DOM_KEY_MAP = Object.freeze({
  ENTER: { key: 'Enter', code: 'Enter', keyCode: 13 },
  NUMPAD_ENTER: { key: 'Enter', code: 'NumpadEnter', keyCode: 13, location: 3 },
  ESCAPE: { key: 'Escape', code: 'Escape', keyCode: 27 },
  BACKSPACE: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  TAB: { key: 'Tab', code: 'Tab', keyCode: 9 },
  SPACE: { key: ' ', code: 'Space', keyCode: 32 },
  DELETE: { key: 'Delete', code: 'Delete', keyCode: 46 },
  INSERT: { key: 'Insert', code: 'Insert', keyCode: 45 },
  HOME: { key: 'Home', code: 'Home', keyCode: 36 },
  END: { key: 'End', code: 'End', keyCode: 35 },
  PAGE_UP: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PAGE_DOWN: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  UP: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  DOWN: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  LEFT: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  RIGHT: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  DPAD_UP: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  DPAD_DOWN: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  DPAD_LEFT: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  DPAD_RIGHT: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  DPAD_CENTER: { key: 'Enter', code: 'Enter', keyCode: 13 },
  CAPS_LOCK: { key: 'CapsLock', code: 'CapsLock', keyCode: 20 },
  NUM_LOCK: { key: 'NumLock', code: 'NumLock', keyCode: 144 },
  SCROLL_LOCK: { key: 'ScrollLock', code: 'ScrollLock', keyCode: 145 },
  PRINT_SCREEN: { key: 'PrintScreen', code: 'PrintScreen', keyCode: 44 },
  PAUSE: { key: 'Pause', code: 'Pause', keyCode: 19 },
  MENU: { key: 'ContextMenu', code: 'ContextMenu', keyCode: 93 },
  APPS: { key: 'ContextMenu', code: 'ContextMenu', keyCode: 93 },
  MINUS: { key: '-', code: 'Minus', keyCode: 189 },
  EQUALS: { key: '=', code: 'Equal', keyCode: 187 },
  PLUS: { key: '+', code: 'Equal', keyCode: 187 },
  LEFT_BRACKET: { key: '[', code: 'BracketLeft', keyCode: 219 },
  RIGHT_BRACKET: { key: ']', code: 'BracketRight', keyCode: 221 },
  BACKSLASH: { key: '\\', code: 'Backslash', keyCode: 220 },
  SEMICOLON: { key: ';', code: 'Semicolon', keyCode: 186 },
  APOSTROPHE: { key: "'", code: 'Quote', keyCode: 222 },
  GRAVE: { key: '`', code: 'Backquote', keyCode: 192 },
  COMMA: { key: ',', code: 'Comma', keyCode: 188 },
  PERIOD: { key: '.', code: 'Period', keyCode: 190 },
  SLASH: { key: '/', code: 'Slash', keyCode: 191 },
  NUMPAD_ADD: { key: '+', code: 'NumpadAdd', keyCode: 107, location: 3 },
  NUMPAD_SUB: { key: '-', code: 'NumpadSubtract', keyCode: 109, location: 3 },
  NUMPAD_MUL: { key: '*', code: 'NumpadMultiply', keyCode: 106, location: 3 },
  NUMPAD_DIV: { key: '/', code: 'NumpadDivide', keyCode: 111, location: 3 },
  NUMPAD_DECIMAL: { key: '.', code: 'NumpadDecimal', keyCode: 110, location: 3 },
  CTRL: { key: 'Control', code: 'ControlLeft', keyCode: 17, location: 1, isModifier: true },
  LCTRL: { key: 'Control', code: 'ControlLeft', keyCode: 17, location: 1, isModifier: true },
  RCTRL: { key: 'Control', code: 'ControlRight', keyCode: 17, location: 2, isModifier: true },
  ALT: { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1, isModifier: true },
  LALT: { key: 'Alt', code: 'AltLeft', keyCode: 18, location: 1, isModifier: true },
  RALT: { key: 'Alt', code: 'AltRight', keyCode: 18, location: 2, isModifier: true },
  SHIFT: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, isModifier: true },
  LSHIFT: { key: 'Shift', code: 'ShiftLeft', keyCode: 16, location: 1, isModifier: true },
  RSHIFT: { key: 'Shift', code: 'ShiftRight', keyCode: 16, location: 2, isModifier: true },
  META: { key: 'Meta', code: 'MetaLeft', keyCode: 91, location: 1, isModifier: true },
  LWIN: { key: 'Meta', code: 'MetaLeft', keyCode: 91, location: 1, isModifier: true },
  RWIN: { key: 'Meta', code: 'MetaRight', keyCode: 92, location: 2, isModifier: true },
});

export function keyTokenToDomSpec(token, shiftActive = false) {
  if (Object.hasOwn(DOM_KEY_MAP, token)) {
    return { location: 0, isModifier: false, ...DOM_KEY_MAP[token] };
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(token)) {
    const n = Number.parseInt(token.slice(1), 10);
    return { key: token, code: token, keyCode: 111 + n, location: 0, isModifier: false };
  }
  if (/^[A-Z]$/.test(token)) {
    return {
      key: shiftActive ? token : token.toLowerCase(),
      code: `Key${token}`,
      keyCode: token.charCodeAt(0),
      location: 0,
      isModifier: false,
    };
  }
  if (/^[0-9]$/.test(token)) {
    return {
      key: token,
      code: `Digit${token}`,
      keyCode: token.charCodeAt(0),
      location: 0,
      isModifier: false,
    };
  }
  if (/^NUMPAD_[0-9]$/.test(token)) {
    const d = Number.parseInt(token.slice(7), 10);
    return { key: String(d), code: `Numpad${d}`, keyCode: 96 + d, location: 3, isModifier: false };
  }
  return { key: token, code: token, keyCode: 0, location: 0, isModifier: false };
}

const RESTRICTED_PREFIXES = [
  'chrome://',
  'chrome-extension://',
  'edge://',
  'brave://',
  'opera://',
  'vivaldi://',
  'about:',
  'devtools://',
  'view-source:',
  'https://chrome.google.com/webstore',
  'https://chromewebstore.google.com',
  'https://microsoftedge.microsoft.com/addons',
];

export function isRestrictedBrowserUrl(url) {
  if (typeof url !== 'string' || url.trim().length === 0) return true;
  const lower = url.trim().toLowerCase();
  return RESTRICTED_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function validateNavigableUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'URL must be a non-empty string.');
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid URL "${rawUrl}".`);
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto === 'javascript:' || proto === 'vbscript:' || proto === 'data:') {
    throw new ExtensionProtocolError(
      ERROR_CODES.ERR_USER_DENIED,
      `Blocked potentially unsafe URL scheme "${proto}".`,
    );
  }
  return parsed.toString();
}

export function detectBrowserInfo(userAgent = '') {
  const ua = String(userAgent || '');
  let browserName = 'Chromium';
  if (/Edg\//.test(ua)) browserName = 'Edge';
  else if (/OPR\//.test(ua)) browserName = 'Opera';
  else if (/Brave\//.test(ua)) browserName = 'Brave';
  else if (/Chrome\//.test(ua)) browserName = 'Chrome';
  else if (/Firefox\//.test(ua)) browserName = 'Firefox';

  let osName = 'Browser';
  if (/Windows NT/.test(ua)) osName = 'Windows';
  else if (/Mac OS X|Macintosh/.test(ua)) osName = 'macOS';
  else if (/Android/.test(ua)) osName = 'Android';
  else if (/CrOS/.test(ua)) osName = 'ChromeOS';
  else if (/Linux/.test(ua)) osName = 'Linux';

  return {
    browserName,
    osName,
    deviceName: `${browserName} (${osName})`,
  };
}

export function validateSelector(selector) {
  if (!isPlainObject(selector)) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'selector must be an object.');
  }
  const fields = ['text', 'contentDesc', 'resourceId', 'className', 'ref'];
  let count = 0;
  for (const f of fields) {
    if (selector[f] !== undefined) {
      if (typeof selector[f] !== 'string' || selector[f].trim().length === 0) {
        throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `selector.${f} must be a non-empty string.`);
      }
      count += 1;
    }
  }
  if (count === 0) {
    throw new ExtensionProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      'selector requires at least one of: text, contentDesc, resourceId, className, ref.',
    );
  }
  if (selector.nth !== undefined && (!Number.isInteger(selector.nth) || selector.nth < 0 || selector.nth > 1000)) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'selector.nth must be an integer in [0, 1000].');
  }
  return selector;
}

export function validateWaitForParams(params) {
  if (!isPlainObject(params)) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'wait_for params must be an object.');
  }
  const fields = [
    'text', 'textContains', 'textGone',
    'contentDesc', 'contentDescContains', 'contentDescGone',
    'resourceId', 'packageName', 'className',
  ];
  let count = 0;
  for (const f of fields) {
    if (params[f] !== undefined) {
      if (typeof params[f] !== 'string' || params[f].trim().length === 0) {
        throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `wait_for.${f} must be a non-empty string.`);
      }
      count += 1;
    }
  }
  if (count === 0) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'wait_for requires at least one condition.');
  }
  if (params.timeoutMs !== undefined && (!Number.isInteger(params.timeoutMs) || params.timeoutMs < 100 || params.timeoutMs > 300_000)) {
    throw new ExtensionProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'wait_for.timeoutMs must be in [100, 300000].');
  }
  return params;
}

export function compactDomElements(elements = [], { compact = true, interactiveOnly = false, maxElements = 200 } = {}) {
  const safe = Array.isArray(elements) ? elements : [];
  const filtered = safe.filter((el) => {
    if (!el || typeof el !== 'object') return false;
    if (interactiveOnly) {
      return Boolean(el.clickable || el.editable || el.scrollable || el.checkable);
    }
    if (!compact) return true;
    return Boolean(
      el.clickable || el.editable || el.scrollable || el.checkable ||
      (el.text && String(el.text).trim()) ||
      (el.contentDesc && String(el.contentDesc).trim()),
    );
  });
  const capped = filtered.slice(0, Math.max(1, maxElements));
  const out = [];
  const refMap = {};
  for (let i = 0; i < capped.length; i++) {
    const el = capped[i];
    const ref = `e${i + 1}`;
    const item = { ref, ...el };
    out.push(item);
    refMap[ref] = item;
  }
  return { elements: out, refMap, totalCount: safe.length, truncated: filtered.length > capped.length };
}

export function matchSelectorOnElements(elements = [], selector = {}) {
  if (!Array.isArray(elements) || !selector) return [];
  const norm = (s) => String(s || '').trim().toLowerCase();
  if (selector.ref) {
    return elements.filter((el) => el?.ref === selector.ref);
  }
  const exact = [];
  const partial = [];
  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    let isExact = true;
    let isContains = true;
    if (selector.text !== undefined) {
      const w = norm(selector.text);
      const g = norm(el.text);
      if (g !== w) isExact = false;
      if (!g.includes(w)) isContains = false;
    }
    if (selector.contentDesc !== undefined) {
      const w = norm(selector.contentDesc);
      const g = norm(el.contentDesc);
      if (g !== w) isExact = false;
      if (!g.includes(w)) isContains = false;
    }
    if (selector.resourceId !== undefined) {
      const w = norm(selector.resourceId);
      const g = norm(el.resourceId);
      if (g !== w) isExact = false;
      if (!g.includes(w)) isContains = false;
    }
    if (selector.className !== undefined) {
      const w = norm(selector.className);
      const g = norm(el.className);
      if (g !== w) isExact = false;
      if (!g.includes(w)) isContains = false;
    }
    if (isExact && !selector.contains) exact.push(el);
    else if (isContains) partial.push(el);
  }
  if (selector.contains) return partial;
  return exact.length > 0 ? exact : partial;
}
