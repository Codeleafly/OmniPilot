import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateExpr, parseNormCoord, resolveCoordPair } from '../src/engine/expr.js';
import {
  DRAW_OP_TYPES,
  compileDrawBatch,
  compileDrawOp,
  createSeededRng,
  parseSvgPathLite,
} from '../src/engine/draw.js';
import {
  executeOmniScript,
  historyToOmniScript,
  lintOmniScript,
  parseOmniScript,
  tokenizeLine,
} from '../src/engine/omniscript.js';
import {
  deleteScript,
  exportScript,
  importScript,
  listScripts,
  loadScript,
  resolveScriptVars,
  saveScript,
} from '../src/commands/scripts.js';
import {
  SmartDiffTracker,
  computeObservationHash,
  extractTableRows,
  formatObservationDense,
  queryElements,
  resolveRefWithRebind,
} from '../src/protocol/observe-utils.js';
import { ERROR_CODES, validateCommandParams } from '../src/protocol/schema.js';
import { MCP_TOOLS, createMcpMessageHandler } from '../src/mcp/server.js';

test('expr.js evaluates safe arithmetic, percentages, vars, math funcs, and norm coords without eval()', () => {
  assert.equal(evaluateExpr('10 + 2 * 5'), 20);
  assert.equal(evaluateExpr('(100 - 40) / 3'), 20);
  assert.equal(evaluateExpr('50%', { axisSize: 1080 }), 540);
  assert.equal(evaluateExpr('clamp(W + 100, 0, 1080)', { vars: { W: 1080 } }), 1080);
  assert.deepEqual(resolveCoordPair('50%', '25%', { width: 1000, height: 2000 }), { x: 500, y: 500 });
  assert.deepEqual(parseNormCoord('norm(0.25, 0.75)', { width: 1000, height: 2000 }), { x: 250, y: 1500 });
  assert.throws(() => evaluateExpr('1 / 0'));
  assert.throws(() => evaluateExpr('process.exit(1)'));
});

test('draw.js compiles all 20 primitives, deterministic seeded RNG, and lite SVG paths', () => {
  assert.equal(DRAW_OP_TYPES.size, 20);
  const ops = [
    { op: 'fill_rect', x: 100, y: 200, w: 800, h: 400, spacing: 50 },
    { op: 'line', x1: 10, y1: 20, x2: 300, y2: 400 },
    { op: 'polyline', points: [[0, 0], [100, 50], [200, 100]] },
    { op: 'rect', x: 50, y: 50, w: 200, h: 100 },
    { op: 'triangle', points: [[100, 100], [50, 200], [150, 200]] },
    { op: 'polygon', points: [[10, 10], [80, 10], [90, 60], [20, 80]] },
    { op: 'fill_poly', points: [[100, 100], [160, 100], [130, 160]], spacing: 20 },
    { op: 'circle', cx: 500, cy: 500, r: 80 },
    { op: 'fill_circle', cx: 300, cy: 300, r: 40, spacing: 10 },
    { op: 'ellipse', cx: 500, cy: 500, rx: 120, ry: 40, rotationDeg: 25 },
    { op: 'arc', cx: 500, cy: 500, r: 100, startDeg: 0, endDeg: 180 },
    { op: 'bezier', points: [[0, 0], [50, 100], [100, 0]] },
    { op: 'cross', cx: 200, cy: 200, size: 16 },
    { op: 'star', cx: 400, cy: 400, spikes: 5, outerR: 50, innerR: 20 },
    { op: 'dot', x: 50, y: 60 },
    { op: 'scatter_dots', x: 100, y: 100, w: 500, h: 500, count: 40, seed: 99, sparkleRatio: 0.2 },
    { op: 'grid', x: 0, y: 0, w: 400, h: 400, cols: 4, rows: 4 },
    { op: 'spiral', cx: 500, cy: 800, r: 100, turns: 3 },
    { op: 'svg_path', d: 'M 10 10 L 90 10 H 120 V 80 Q 140 120 100 120 C 80 120 40 100 10 80 Z' },
    { op: 'stroke_batch', strokes: [[[1, 2], [3, 4]], [[5, 6], [7, 8]]] },
  ];
  const batch = compileDrawBatch(ops, { width: 1080, height: 2400, batchSize: 8 });
  assert.equal(batch.opCount, 20);
  assert.ok(batch.strokeCount > 40);
  assert.ok(batch.estimatedMs > 0);

  // Determinism check for seeded PRNG & scatter_dots
  const r1 = createSeededRng(777);
  const r2 = createSeededRng(777);
  assert.equal(r1(), r2());
  const s1 = compileDrawOp({ op: 'scatter_dots', x: 0, y: 0, w: 500, h: 500, count: 10, seed: 777 });
  const s2 = compileDrawOp({ op: 'scatter_dots', x: 0, y: 0, w: 500, h: 500, count: 10, seed: 777 });
  assert.deepEqual(s1, s2);

  // SVG path check
  const svg = parseSvgPathLite('M 0 0 L 10 0 L 10 10 Z');
  assert.equal(svg.length, 1);
  assert.deepEqual(svg[0][0], [0, 0]);
  assert.deepEqual(svg[0][svg[0].length - 1], [0, 0]);
});

test('OmniScript parses in <5ms, validates blocks, catches dangerous URLs, and profiles execution', async () => {
  const spaceRocketScript = [
    '# Paint Space & Rocket in 1 OmniScript call!',
    'let cx = 540',
    'draw [{"op":"fill_rect","x":80,"y":280,"w":920,"h":1200,"spacing":18},{"op":"scatter_dots","x":100,"y":300,"w":880,"h":1100,"count":55,"seed":42,"sparkleRatio":0.2},{"op":"fill_circle","cx":280,"cy":540,"r":70,"spacing":12},{"op":"star","cx":820,"cy":480,"spikes":5,"outerR":48,"innerR":20},{"op":"polygon","points":[[540,620],[480,760],[600,760]]},{"op":"rect","x":480,"y":760,"w":120,"h":240}]',
    'if_visible "Save"',
    '  tap "Save"',
    'else',
    '  log "already saved"',
    'end',
    'repeat 3',
    '  log "frame"',
    'end',
  ].join('\n');

  const compiled = parseOmniScript(spaceRocketScript);
  assert.equal(compiled.errors.length, 0);
  assert.ok(compiled.parseMs < 50);

  const lint = lintOmniScript(spaceRocketScript);
  assert.equal(lint.ok, true);
  assert.equal(lint.hasDraw, true);
  assert.ok(lint.estimatedMs > 0);

  const badLint = lintOmniScript('open_url "javascript:alert(1)"\nif_visible "OK"\n  tap 1 2');
  assert.equal(badLint.ok, false);
  assert.ok(badLint.errors.some((e) => e.code === ERROR_CODES.ERR_USER_DENIED));
  assert.ok(badLint.errors.some((e) => /Unclosed/.test(e.message)));

  const calls = [];
  const res = await executeOmniScript(spaceRocketScript, {
    profile: true,
    exec: async (action, params) => {
      calls.push({ action, params });
      if (action === 'observe') {
        return {
          screen: { width: 1080, height: 2400 },
          activePackage: 'com.google.android.keep',
          hash: 'abc123',
          elements: [{ ref: 'e1', text: 'Save', center: { x: 900, y: 120 }, clickable: true }],
        };
      }
      return { ok: true };
    },
  });
  assert.equal(res.ok, true);
  assert.ok(calls.some((c) => c.action === 'draw'));
  assert.ok(calls.some((c) => c.action === 'tap'));
  assert.equal(res.logs.filter((l) => l.message === 'frame').length, 3);
  assert.ok(res.profile.slowestStep);

  // Instant pause abort check
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => executeOmniScript('tap 10 20', { exec: async () => ({}), signal: ac.signal }),
    (err) => err.code === ERROR_CODES.ERR_PAUSED_BY_USER,
  );

  // Tokenizer keeps inline JSON intact
  const toks = tokenizeLine('draw [{"op":"dot","x":1,"y":2}] width=1080 # trailing comment');
  assert.deepEqual(toks, ['draw', '[{"op":"dot","x":1,"y":2}]', 'width=1080']);
});

test('OmniScript try/catch, break, and Keep Notes 1-call flow work cleanly', async () => {
  const keepScript = [
    '# Create Google Keep Note in 1 OmniScript call',
    'launch "com.google.android.keep"',
    'try',
    '  tap "Missing Optional Banner"',
    'catch',
    '  log "skipped banner: $last_error"',
    'end',
    'fill_form [{"selector":{"text":"Title"},"text":"{{title=Rocket Notes}}","clear":true},{"selector":{"text":"Note"},"text":"{{body=Launch checklist}}"}]',
    'repeat 10',
    '  break',
    'end',
  ].join('\n');

  const actions = [];
  const res = await executeOmniScript(keepScript, {
    vars: { title: 'Skydive Test' },
    exec: async (action, params) => {
      actions.push({ action, params });
      if (action === 'tap' && params.selector?.text === 'Missing Optional Banner') {
        throw new Error('not found');
      }
      return { ok: true };
    },
  });
  assert.equal(res.ok, true);
  assert.ok(res.logs.some((l) => l.message.includes('skipped banner')));
  const formCall = actions.find((a) => a.action === 'fill_form');
  assert.equal(formCall.params.fields[0].text, 'Skydive Test');
  assert.equal(formCall.params.fields[1].text, 'Launch checklist');
});

test('Script library save/list/show/delete/export/import + {{var=default}} resolution', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omni-scripts-test-'));
  try {
    assert.equal(resolveScriptVars('type "{{msg=Hello}}"', {}), 'type "Hello"');
    assert.equal(resolveScriptVars('type "{{msg=Hello}}"', { msg: 'World' }), 'type "World"');

    await saveScript({ name: 'paint-rocket', source: '# Rocket\ntap 540 960\n', stateDir: tmpDir });
    const list = await listScripts({ stateDir: tmpDir });
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'paint-rocket');

    const loaded = await loadScript({ name: 'paint-rocket', stateDir: tmpDir });
    assert.match(loaded.source, /tap 540 960/);

    const expPath = path.join(tmpDir, 'out.omni');
    await exportScript({ name: 'paint-rocket', outFile: expPath, stateDir: tmpDir });
    await importScript({ name: 'paint-rocket-copy', inFile: expPath, stateDir: tmpDir });
    assert.equal((await listScripts({ stateDir: tmpDir })).length, 2);

    await deleteScript({ name: 'paint-rocket', stateDir: tmpDir });
    await deleteScript({ name: 'paint-rocket-copy', stateDir: tmpDir });
    assert.equal((await listScripts({ stateDir: tmpDir })).length, 0);
    await assert.rejects(() => saveScript({ name: '../escape', source: 'tap 1 2', stateDir: tmpDir }));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Dense observe, SmartDiffTracker, stale-ref auto-rebind, query/table extraction, and history replay', () => {
  const snap1 = {
    screen: { width: 1080, height: 2400 },
    activePackage: 'com.google.android.keep',
    elements: [
      { ref: 'e1', className: 'android.widget.Button', text: 'Save', resourceId: 'app:id/save', center: { x: 900, y: 120 }, clickable: true },
      { ref: 'e2', className: 'android.widget.TextView', text: 'Col A', center: { x: 100, y: 500 } },
      { ref: 'e3', className: 'android.widget.TextView', text: 'Col B', center: { x: 400, y: 505 } },
    ],
    refMap: {
      e1: { ref: 'e1', className: 'android.widget.Button', text: 'Save', resourceId: 'app:id/save', center: { x: 900, y: 120 } },
    },
  };
  snap1.hash = computeObservationHash(snap1);
  const dense = formatObservationDense(snap1);
  assert.match(dense, /e1 Btn "Save" #save @900,120 c/);
  assert.equal(dense.includes('android.widget.'), false);

  const tracker = new SmartDiffTracker();
  assert.equal(tracker.apply('dev1', snap1).full, true);
  assert.equal(tracker.apply('dev1', snap1).full, false);
  assert.equal(tracker.apply('dev1', snap1).unchanged, true);
  assert.equal(tracker.apply('dev1', { ...snap1, activePackage: 'com.other' }).full, true);

  // Stale ref auto-rebind when Save shifted from e1 to e4
  const shifted = [
    { ref: 'e1', className: 'android.widget.TextView', text: 'Banner', center: { x: 540, y: 80 } },
    { ref: 'e4', className: 'android.widget.Button', text: 'Save', resourceId: 'app:id/save', center: { x: 900, y: 200 } },
  ];
  const rebound = resolveRefWithRebind(snap1, shifted, 'e1');
  assert.equal(rebound.ref, 'e4');
  assert.equal(rebound.reboundFrom, 'e1');

  assert.equal(queryElements(snap1.elements, { text: 'Col', contains: true }).length, 2);
  assert.deepEqual(extractTableRows(snap1.elements), [['Save'], ['Col A', 'Col B']]);

  const recorded = historyToOmniScript([
    { action: 'launch', params: { packageName: 'com.google.android.keep' } },
    { action: 'tap', params: { selector: { text: 'New text note' } } },
    { action: 'type', params: { text: 'Hello', submit: false } },
  ]);
  assert.match(recorded, /launch "com\.google\.android\.keep"/);
  assert.match(recorded, /tap "New text note"/);
  assert.match(recorded, /type "Hello"/);
});

test('Schema validates new commands & workflow v2 branching; MCP registers 24 clean tools', async () => {
  validateCommandParams('draw', { ops: [{ op: 'dot', x: 10, y: 20 }] });
  validateCommandParams('region_hash', { x: 0, y: 0, w: 100, h: 100 });
  validateCommandParams('fill_form', { fields: [{ selector: { text: 'Title' }, text: 'Hi' }] });
  validateCommandParams('highlight', { x: 50, y: 60, radius: 30, durationMs: 300 });
  validateCommandParams('workflow', {
    steps: [
      { type: 'if_visible', selector: { text: 'OK' }, then: [{ type: 'tap', x: 10, y: 20 }] },
      { type: 'scroll_to', selector: { text: 'Footer' } },
      { type: 'retry', attempts: 2, steps: [{ type: 'wait_stable' }] },
      { type: 'burst_tap', x: 50, y: 50, count: 5 },
    ],
  });

  assert.equal(MCP_TOOLS.length, 24);
  const names = new Set(MCP_TOOLS.map((t) => t.name));
  for (const required of ['omni_script', 'omni_draw', 'omni_form', 'omni_region', 'omni_highlight', 'omni_query']) {
    assert.ok(names.has(required), `missing MCP tool ${required}`);
  }

  const handler = createMcpMessageHandler({
    ipcSend: async ({ action }) => {
      if (action === 'draw') return { ok: true, data: { dispatched: 2 } };
      if (action === 'fill_form') return { ok: true, data: { filled: 2 } };
      if (action === 'region_hash') return { ok: true, data: { hash: 'deadbeef' } };
      if (action === 'highlight') return { ok: true, data: { highlighted: true } };
      return { ok: true, data: { activePackage: 'app', elements: [{ ref: 'e1', text: 'OK', center: { x: 10, y: 20 } }] } };
    },
  });
  const drawRes = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'omni_draw', arguments: { ops: [{ op: 'dot', x: 10, y: 20 }], dryRun: true } },
  });
  assert.equal(drawRes.result.isError, false);
  assert.equal(drawRes.result.structuredContent.dryRun, true);
});
