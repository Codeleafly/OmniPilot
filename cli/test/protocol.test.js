import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALLOWED_KEYS,
  BROWSER_ACTIONS,
  ERROR_CODES,
  ProtocolError,
  SCREENSHOT_METHODS,
  SUPPORTED_PLATFORMS,
  decodeBinaryFrame,
  encodeBinaryFrame,
  parseKeyCombo,
  validateCommandParams,
  validateIpcRequest,
  validateWsMessage,
} from '../src/protocol/schema.js';

test('encodes and decodes binary protocol frame header + payload', () => {
  const rawBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const meta = {
    id: 'req-123',
    kind: 'screenshot',
    mime: 'image/png',
    sha256: 'a'.repeat(64),
  };

  const frame = encodeBinaryFrame(meta, rawBytes);
  const declaredLen = frame.readUInt32BE(0);
  assert.ok(declaredLen > 10);

  const decoded = decodeBinaryFrame(frame);
  assert.equal(decoded.metadata.id, 'req-123');
  assert.equal(decoded.metadata.kind, 'screenshot');
  assert.equal(decoded.metadata.chunkIndex, 0);
  assert.equal(decoded.metadata.totalChunks, 1);
  assert.equal(Buffer.compare(decoded.payload, rawBytes), 0);
});

test('decodeBinaryFrame rejects truncated or malformed metadata frames', () => {
  assert.throws(() => decodeBinaryFrame(Buffer.from([0, 0])), ProtocolError);

  const badLen = Buffer.alloc(8);
  badLen.writeUInt32BE(999, 0);
  assert.throws(() => decodeBinaryFrame(badLen), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);

  const badJson = Buffer.alloc(8);
  badJson.writeUInt32BE(4, 0);
  badJson.write('{no}', 4, 'utf8');
  assert.throws(() => decodeBinaryFrame(badJson), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
});

test('validateCommandParams validates core, desktop, keyboard combo, and gaming commands cleanly', () => {
  assert.doesNotThrow(() => validateCommandParams('tap', { x: 100, y: 200, human: true, jitter: 5 }));
  assert.doesNotThrow(() => validateCommandParams('click', { x: 400, y: 300, button: 'right', clicks: 2, human: true }));
  assert.doesNotThrow(() => validateCommandParams('move', { x: 800, y: 600, durationMs: 250, human: true, curve: 30 }));
  assert.doesNotThrow(() => validateCommandParams('move', { waypoints: [[100, 100], [300, 200], [500, 250]], durationMs: 300 }));
  assert.doesNotThrow(() => validateCommandParams('scroll', { x: 500, y: 500, direction: 'down', amount: 5, human: true }));
  assert.doesNotThrow(() => validateCommandParams('scroll', { dx: -2, dy: 4 }));
  assert.doesNotThrow(() => validateCommandParams('long_press', { x: 100, y: 200, durationMs: 650, human: true, jitter: 3 }));
  assert.doesNotThrow(() => validateCommandParams('swipe', { x1: 100, y1: 1500, x2: 100, y2: 500, durationMs: 320, human: true, curve: -45, jitter: 4 }));
  assert.doesNotThrow(() => validateCommandParams('pinch', { x: 540, y: 1200, scale: 1.5, spread: 250, durationMs: 350 }));
  assert.doesNotThrow(() => validateCommandParams('gesture', { strokes: [{ points: [[10, 20], [30, 40], [50, 20]], startMs: 0, durationMs: 250, smooth: true }] }));
  assert.doesNotThrow(() =>
    validateCommandParams('gesture', {
      segments: [
        { strokes: [{ id: 's1', points: [[100, 100], [300, 100]], durationMs: 150, willContinue: true }] },
        { strokes: [{ continuesFrom: 's1', points: [[300, 100], [300, 300]], durationMs: 150 }] },
      ],
    }),
  );
  assert.doesNotThrow(() => validateCommandParams('multi_tap', { points: [[200, 1600], [900, 1800]], durationMs: 50, staggerMs: 10, human: true, jitter: 3 }));
  assert.doesNotThrow(() =>
    validateCommandParams('joystick', {
      x: 240,
      y: 1800,
      angle: 90,
      distance: 140,
      moveMs: 120,
      holdMs: 800,
      buttons: [{ x: 950, y: 1750, atMs: 150, durationMs: 60 }],
    }),
  );
  assert.doesNotThrow(() => validateCommandParams('joystick', { x: 240, y: 1800, dx: -100, dy: 40, holdMs: 400 }));
  assert.doesNotThrow(() => validateCommandParams('joystick', { x: 240, y: 1800, waypoints: [[300, 1750], [350, 1700]], holdMs: 0 }));
  assert.doesNotThrow(() => validateCommandParams('two_finger_swipe', { x1: 540, y1: 1400, x2: 540, y2: 600, spacing: 140, durationMs: 350, human: true }));
  assert.doesNotThrow(() => validateCommandParams('rotate', { x: 540, y: 1200, angle: -90, radius: 200, durationMs: 400 }));
  assert.doesNotThrow(() => validateCommandParams('combo', { x: 900, y: 1800, count: 10, intervalMs: 30, durationMs: 25, jitter: 4 }));
  assert.doesNotThrow(() =>
    validateCommandParams('combo', {
      steps: [
        { type: 'tap', x: 500, y: 500 },
        { type: 'click', x: 550, y: 520, button: 'right', clicks: 1 },
        { type: 'move', x: 700, y: 400, durationMs: 150, human: true },
        { type: 'scroll', direction: 'down', amount: 3 },
        { type: 'wait', durationMs: 100 },
        { type: 'swipe', x1: 200, y1: 1000, x2: 200, y2: 400, curve: 30 },
        { type: 'multi_tap', points: [[100, 100], [200, 200]] },
        { type: 'joystick', x: 240, y: 1800, angle: 45, distance: 120, holdMs: 300 },
        { type: 'key', key: 'CTRL+W' },
      ],
    }),
  );
  assert.doesNotThrow(() => validateCommandParams('type', { text: 'hello', clear: true, submit: true, mode: 'step', delayMs: 25 }));
  for (const key of ALLOWED_KEYS) {
    assert.doesNotThrow(() => validateCommandParams('key', { key: key.toLowerCase() }));
  }
  assert.deepEqual(parseKeyCombo('ctrl+shift+w'), { canonical: 'CTRL+SHIFT+W', tokens: ['CTRL', 'SHIFT', 'W'] });
  assert.deepEqual(parseKeyCombo('cmd+space'), { canonical: 'META+SPACE', tokens: ['META', 'SPACE'] });
  assert.doesNotThrow(() => validateCommandParams('key', { key: 'ALT+F4', action: 'press', repeat: 2, human: true }));
  assert.doesNotThrow(() => validateCommandParams('launch', { app: 'notepad.exe', args: ['readme.txt'] }));
  assert.doesNotThrow(() => validateCommandParams('windows', { action: 'list' }));
  assert.doesNotThrow(() => validateCommandParams('windows', { action: 'focus', title: 'Notepad' }));
  assert.doesNotThrow(() => validateCommandParams('shell', { command: 'echo hello', timeoutMs: 5000 }));
  assert.doesNotThrow(() => validateCommandParams('clipboard', { action: 'set', text: 'hello' }));
});

test('validateCommandParams rejects invalid inputs and enforces desktop/gaming bounds', () => {
  assert.throws(() => validateCommandParams('bogus', {}), (err) => err.code === ERROR_CODES.ERR_UNKNOWN_COMMAND);
  assert.throws(() => validateCommandParams('tap', { x: -5, y: 10 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('click', { x: 10, y: 10, button: 'thumb' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('move', { x: 10, y: 10, waypoints: [[1, 2]] }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('scroll', { direction: 'diagonal' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('tap', { x: 10, y: 10, jitter: 250 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('swipe', { x1: 1, y1: 1, x2: 2, y2: 2, curve: 5000 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('key', { key: 'ALT_F4' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('key', { key: 'CTRL+' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('key', { key: 'CTRL+A+B' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('windows', { action: 'focus' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('shell', { command: '   ' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('type', { text: 'hi', mode: 'telepathy' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('type', { text: 'hi', delayMs: 5000 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('audio', { durationSec: 99 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('clipboard', { action: 'set' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('gesture', { strokes: [{ points: [[-1, 10]] }] }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(
    () => validateCommandParams('gesture', { strokes: [{ points: [[10, 10]], startMs: 40_000, durationMs: 30_000 }] }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('gesture', { strokes: [{ points: [[10, 10]], willContinue: true }] }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () =>
      validateCommandParams('gesture', {
        segments: [{ strokes: [{ id: 'a', points: [[10, 10]], willContinue: true }] }],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () =>
      validateCommandParams('gesture', {
        segments: [
          { strokes: [{ id: 'a', points: [[10, 10]], willContinue: true }] },
          { strokes: [{ continuesFrom: 'missing', points: [[10, 10]] }] },
        ],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () =>
      validateCommandParams('gesture', {
        segments: [
          { strokes: [{ id: 'a', points: [[10, 10]], willContinue: true }] },
          { strokes: [{ continuesFrom: 'a', startMs: 20, points: [[10, 10]] }] },
        ],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(() => validateCommandParams('multi_tap', { points: [[100, 100]] }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(
    () => validateCommandParams('multi_tap', { points: Array.from({ length: 11 }, (_, i) => [i * 10, 100]) }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('joystick', { x: 200, y: 1800, angle: 90, distance: 100, dx: 50, dy: 50 }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () =>
      validateCommandParams('joystick', {
        x: 200,
        y: 1800,
        dx: 50,
        dy: 0,
        moveMs: 100,
        holdMs: 100,
        buttons: [{ x: 900, y: 1700, atMs: 180, durationMs: 60 }],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(() => validateCommandParams('two_finger_swipe', { x1: 0, y1: 0, x2: 100, y2: 100, spacing: 5 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('rotate', { x: 500, y: 500, angle: 0 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(
    () => validateCommandParams('combo', { steps: Array.from({ length: 51 }, () => ({ type: 'tap', x: 10, y: 10 })) }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('combo', { steps: [{ type: 'wait', durationMs: 30_000 }, { type: 'wait', durationMs: 30_000 }, { type: 'tap', x: 1, y: 1 }] }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('combo', { x: 100, y: 100, count: 51 }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(() => validateCommandParams('launch', { component: 'no.slash' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('open_url', { url: 'example.com' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('files.read', { path: 'bad\0file.txt' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
});

test('validateWsMessage and validateIpcRequest validate shapes cleanly', () => {
  assert.doesNotThrow(() => validateWsMessage({ type: 'cmd_response', id: '1', ok: true, data: {} }));
  assert.doesNotThrow(() => validateWsMessage({ type: 'auth_response', deviceId: 'w1', hmac: 'a'.repeat(64), platform: 'windows' }));
  assert.throws(() => validateWsMessage({ type: 'auth_response', deviceId: 'w1', hmac: 'a'.repeat(64), platform: 'plan9' }), ProtocolError);
  assert.throws(() => validateWsMessage({ type: 'unknown' }), ProtocolError);
  assert.doesNotThrow(() => validateIpcRequest({ token: 'tok', action: 'daemon.status' }));
  assert.doesNotThrow(() => validateIpcRequest({ token: 'tok', action: 'daemon.devices' }));
  assert.doesNotThrow(() => validateIpcRequest({ token: 'tok', action: 'daemon.pair' }));
  assert.throws(() => validateIpcRequest({ token: '', action: 'daemon.status' }), ProtocolError);
});

test('gesture segments enforce continuation completeness and reject sentinel ids', () => {
  assert.throws(
    () =>
      validateCommandParams('gesture', {
        segments: [
          { strokes: [{ id: 's1', points: [[100, 100], [200, 200]], willContinue: true }] },
          { strokes: [{ points: [[200, 200], [300, 300]] }] },
        ],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );

  assert.throws(
    () =>
      validateCommandParams('gesture', {
        segments: [
          { strokes: [{ id: '__anonymous__', points: [[100, 100]], willContinue: true }] },
          { strokes: [{ continuesFrom: '__anonymous__', points: [[100, 100]] }] },
        ],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );

  assert.doesNotThrow(() =>
    validateCommandParams('gesture', {
      segments: [
        { strokes: [{ points: [[100, 100], [200, 200]], willContinue: true }] },
        { strokes: [{ points: [[200, 200], [300, 300]] }] },
      ],
    }),
  );

  assert.throws(
    () =>
      validateCommandParams('gesture', {
        segments: [
          { strokes: [{ points: [[100, 100], [200, 200]], willContinue: true }] },
          { strokes: [{ points: [[200, 200]] }, { points: [[400, 400]] }] },
        ],
      }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );

  assert.throws(
    () => validateCommandParams('combo', { steps: [{ type: 'key', key: 'INVALID_KEY' }] }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
});

test('supports swipe holds, pinch/type human flags, combo type step & repeat, and macos handshake', () => {
  assert.doesNotThrow(() =>
    validateCommandParams('swipe', { x1: 10, y1: 20, x2: 300, y2: 400, durationMs: 300, holdStartMs: 150, holdEndMs: 100, human: true }),
  );
  assert.throws(
    () => validateCommandParams('swipe', { x1: 10, y1: 20, x2: 300, y2: 400, durationMs: 300, holdStartMs: 30001 }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('swipe', { x1: 10, y1: 20, x2: 300, y2: 400, durationMs: 20000, holdStartMs: 25000, holdEndMs: 20000 }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );

  assert.doesNotThrow(() => validateCommandParams('pinch', { x: 500, y: 500, scale: 1.5, human: true }));
  assert.doesNotThrow(() => validateCommandParams('type', { text: 'hello', human: true }));

  assert.doesNotThrow(() =>
    validateCommandParams('combo', {
      steps: [
        { type: 'tap', x: 50, y: 60 },
        { type: 'type', text: 'gg', human: true, submit: true },
        { type: 'key', key: 'CTRL+W' },
      ],
      repeat: 3,
    }),
  );
  assert.throws(
    () => validateCommandParams('combo', { steps: [{ type: 'type', text: 'abc', mode: 'invalid' }] }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('combo', { steps: [{ type: 'wait', durationMs: 100 }], repeat: 21 }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );
  assert.throws(
    () => validateCommandParams('combo', { steps: [{ type: 'wait', durationMs: 20000 }], repeat: 4 }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );

  assert.doesNotThrow(() =>
    validateWsMessage({ type: 'auth_response', deviceId: 'mac-mini', hmac: 'b'.repeat(64), platform: 'macos' }),
  );
});

test('supports browser platform, browser screenshot method, and browser command schemas', () => {
  assert.equal(SUPPORTED_PLATFORMS.has('browser'), true);
  assert.equal(SCREENSHOT_METHODS.has('browser'), true);
  assert.equal(SCREENSHOT_METHODS.has('webview'), false);
  assert.deepEqual(
    Array.from(BROWSER_ACTIONS),
    ['tabs', 'new-tab', 'close-tab', 'back', 'forward', 'reload', 'eval'],
  );

  assert.doesNotThrow(() =>
    validateWsMessage({ type: 'auth_response', deviceId: 'chrome-1', hmac: 'c'.repeat(64), platform: 'browser' }),
  );
  assert.doesNotThrow(() => validateCommandParams('screenshot', { method: 'browser', includeUi: true }));
  assert.throws(
    () => validateCommandParams('screenshot', { method: 'webview', includeUi: true }),
    (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD,
  );

  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'tabs' }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'new-tab' }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'new-tab', url: 'https://example.com' }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'close-tab', tabId: 42 }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'back' }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'forward', tabId: 7 }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'reload' }));
  assert.doesNotThrow(() => validateCommandParams('browser', { action: 'eval', script: 'document.title', tabId: 7 }));

  assert.throws(() => validateCommandParams('browser', { action: 'cookies' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('browser', { action: 'new-tab', url: 'example.com' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('browser', { action: 'eval', script: '   ' }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
  assert.throws(() => validateCommandParams('browser', { action: 'close-tab', tabId: 0 }), (err) => err.code === ERROR_CODES.ERR_INVALID_PAYLOAD);
});
