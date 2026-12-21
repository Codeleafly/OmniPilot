import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActionIdCache,
  ObserveCache,
  applyTemplateVars,
  compactElements,
  computeObservationHash,
  diffObservations,
  formatObservationText,
  formatWorkflowSummaryLines,
  matchSelectorOnElements,
} from '../src/protocol/observe-utils.js';
import { ERROR_CODES, ProtocolError, validateCommandParams, validateIpcRequest } from '../src/protocol/schema.js';

test('schema validates observe, wait_for, workflow, action_status, screen_keep_awake', () => {
  assert.doesNotThrow(() => validateCommandParams('observe', { compact: true, diff: true, format: 'text', screenshot: 'thumb', maxElements: 100 }));
  assert.throws(() => validateCommandParams('observe', { screenshot: 'video' }), ProtocolError);
  assert.throws(() => validateCommandParams('observe', { format: 'yaml' }), ProtocolError);

  assert.doesNotThrow(() => validateCommandParams('wait_for', { textContains: 'Ready', timeoutMs: 5000 }));
  assert.throws(() => validateCommandParams('wait_for', { timeoutMs: 5000 }), ProtocolError);

  assert.doesNotThrow(() => validateCommandParams('action_status', { actionId: 'abc-123' }));
  assert.throws(() => validateCommandParams('action_status', {}), ProtocolError);

  assert.doesNotThrow(() => validateCommandParams('screen_keep_awake', { action: 'on', timeoutMin: 15 }));
  assert.throws(() => validateCommandParams('screen_keep_awake', { action: 'forever' }), ProtocolError);

  assert.doesNotThrow(() =>
    validateCommandParams('workflow', {
      steps: [
        { type: 'launch', packageName: 'com.android.settings' },
        { type: 'tap_selector', selector: { text: 'Network' } },
        { type: 'type_selector', selector: { contentDesc: 'Search' }, text: 'wifi' },
        { type: 'wait_for', textContains: 'Wi-Fi', timeoutMs: 5000 },
        { type: 'wait_ms', durationMs: 200 },
        { type: 'capture_series', frames: 3, intervalMs: 200, contactSheet: true },
      ],
      stopOnError: true,
      keepScreenOnMinutes: 10,
    }),
  );
  assert.throws(() => validateCommandParams('workflow', { steps: [] }), ProtocolError);
});

test('schema validates semantic selectors, actionId, returnObserve, speed, and screenshot extras', () => {
  assert.doesNotThrow(() => validateCommandParams('tap', { selector: { text: 'Send' }, returnObserve: true, speed: 'fast', actionId: 'a1' }));
  assert.throws(() => validateCommandParams('tap', { x: 10, y: 20, selector: { text: 'Send' } }), ProtocolError);
  assert.throws(() => validateCommandParams('tap', { selector: {} }), ProtocolError);
  assert.doesNotThrow(() => validateCommandParams('type', { text: 'hello', selector: { contentDesc: 'Message' }, actionId: 't1' }));
  assert.doesNotThrow(() =>
    validateCommandParams('screenshot', {
      maxWidth: 540,
      quality: 75,
      format: 'jpeg',
      crop: { x: 0, y: 0, w: 400, h: 600 },
      frames: 4,
      intervalMs: 150,
      contactSheet: true,
    }),
  );
  assert.doesNotThrow(() => validateIpcRequest({ token: 'tok', action: 'daemon.action_status', params: { actionId: 'x' } }));
  assert.doesNotThrow(() => validateIpcRequest({ token: 'tok', action: 'daemon.observe_cache', params: { action: 'get' } }));
});

test('compactElements, hash, diff, and text formatter work cleanly', () => {
  const raw = [
    { className: 'android.widget.FrameLayout', bounds: { left: 0, top: 0, right: 1080, bottom: 2400 } },
    { className: 'android.widget.EditText', contentDesc: 'Message', editable: true, center: { x: 540, y: 2100 } },
    { className: 'android.widget.Button', text: 'Send', clickable: true, center: { x: 980, y: 2100 } },
  ];
  const c1 = compactElements(raw, { compact: true });
  assert.equal(c1.elements.length, 2);
  assert.equal(c1.elements[0].ref, 'e1');
  assert.equal(c1.elements[1].ref, 'e2');

  const h1 = computeObservationHash({ activePackage: 'com.test', elements: c1.elements });
  const h2 = computeObservationHash({ activePackage: 'com.test', elements: c1.elements });
  assert.equal(h1, h2);

  const unchanged = diffObservations(
    { activePackage: 'com.test', elements: c1.elements, hash: h1 },
    { activePackage: 'com.test', elements: c1.elements, hash: h2 },
  );
  assert.equal(unchanged.full, false);
  assert.equal(unchanged.unchanged, true);

  const ctxChanged = diffObservations(
    { activePackage: 'com.a', elements: c1.elements, hash: h1 },
    { activePackage: 'com.b', elements: c1.elements, hash: h1 },
  );
  assert.equal(ctxChanged.full, true);

  const textOut = formatObservationText({
    screen: { width: 1080, height: 2400 },
    activePackage: 'com.test',
    elements: c1.elements,
    hash: h1,
  });
  assert.match(textOut, /\[e1\] EditText "Message"/);
  assert.match(textOut, /\[e2\] Button "Send" \(980,2100\) \[click\]/);
});

test('matchSelectorOnElements prefers exact over contains and honors ref', () => {
  const elems = [
    { ref: 'e1', text: 'Send Message', center: { x: 10, y: 10 } },
    { ref: 'e2', text: 'Send', center: { x: 20, y: 20 } },
  ];
  assert.deepEqual(matchSelectorOnElements(elems, { text: 'Send' }).map((e) => e.ref), ['e2']);
  assert.deepEqual(matchSelectorOnElements(elems, { text: 'Send', contains: true }).map((e) => e.ref), ['e1', 'e2']);
  assert.deepEqual(matchSelectorOnElements(elems, { ref: 'e1' }).map((e) => e.ref), ['e1']);
});

test('ActionIdCache deduplicates and caps entries', () => {
  const cache = new ActionIdCache({ maxEntries: 2, ttlMs: 10_000 });
  cache.set('a', { status: 'executed', result: { n: 1 } });
  cache.set('b', { status: 'executed', result: { n: 2 } });
  cache.set('c', { status: 'executed', result: { n: 3 } });
  assert.equal(cache.get('a'), null);
  assert.equal(cache.get('b').result.n, 2);
  assert.equal(cache.get('c').result.n, 3);
});

test('ObserveCache stores latest snapshot and resolves refs', () => {
  const oc = new ObserveCache({ maxPerDevice: 2 });
  oc.record('dev1', { refMap: { e1: { center: { x: 5, y: 6 } } } });
  assert.deepEqual(oc.resolveRef('dev1', 'e1').center, { x: 5, y: 6 });
  assert.equal(oc.resolveRef('dev1', 'e99'), null);
  oc.clear('dev1');
  assert.equal(oc.latest('dev1'), null);
});

test('applyTemplateVars substitutes placeholders', () => {
  const res = applyTemplateVars({ text: 'Hello {{name}}', nested: ['{{count}}'] }, { name: 'World', count: 3 });
  assert.deepEqual(res, { text: 'Hello World', nested: ['3'] });
  assert.equal(ERROR_CODES.ERR_AMBIGUOUS_TARGET, 'ERR_AMBIGUOUS_TARGET');
});

test('formatWorkflowSummaryLines includes step error details and formats native finalObserve', () => {
  const lines = formatWorkflowSummaryLines({
    completed: false,
    stoppedAt: 0,
    steps: [
      {
        index: 0,
        type: 'type_selector',
        status: 'error',
        error: { code: ERROR_CODES.ERR_TARGET_NOT_FOUND, message: 'No UI element matched selector.' },
      },
    ],
    finalObserve: {
      activePackage: 'com.example.app',
      elements: [{ ref: 'e1', className: 'android.widget.EditText', text: 'Title', editable: true, center: { x: 100, y: 200 } }],
    },
  }, 3);
  assert.equal(lines[0], 'Workflow stopped at step 0 (1/3 steps)');
  assert.equal(lines[1], 'Failed step 0 (type_selector) [ERR_TARGET_NOT_FOUND]: No UI element matched selector.');
  assert.match(lines[2], /pkg:com\.example\.app/);
  assert.match(lines[2], /\[e1\] EditText "Title"/);
});

test('formatWorkflowSummaryLines handles null/empty data, missing stoppedAt, string errors, and non-object finalObserve', () => {
  const emptyLines = formatWorkflowSummaryLines(null, 0);
  assert.deepEqual(emptyLines, ['Workflow stopped (0/0 steps)']);

  const missingStopped = formatWorkflowSummaryLines({
    completed: false,
    stoppedAt: null,
    steps: [{ index: 1, type: 'tap', status: 'error', error: 'native boom' }],
    finalObserve: 'not-an-object',
  }, 2);
  assert.deepEqual(missingStopped, [
    'Workflow stopped (1/2 steps)',
    'Failed step 1 (tap) [ERR_INTERNAL]: native boom',
  ]);
});
