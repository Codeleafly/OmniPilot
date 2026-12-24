import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  deleteMacro,
  listMacros,
  loadMacro,
  parseMacroVars,
  sanitizeMacroName,
  saveMacro,
} from '../src/commands/macros.js';
import {
  LATEST_PROTOCOL_VERSION,
  MCP_TOOLS,
  createMcpMessageHandler,
} from '../src/mcp/server.js';
import { ERROR_CODES } from '../src/protocol/schema.js';

const execFileAsync = promisify(execFile);
const CLI_DIR = path.resolve(import.meta.dirname, '..');
const MCP_BIN = path.join(CLI_DIR, 'bin', 'omnipilot-mcp.js');
const CLI_BIN = path.join(CLI_DIR, 'bin', 'omnipilot.js');

async function makeTempDir(prefix = 'omnic-mcp-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

function sendStdioRequests(requests, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_BIN], {
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
    for (const req of requests) {
      child.stdin.write(`${typeof req === 'string' ? req : JSON.stringify(req)}\n`);
    }
    child.stdin.end();
  });
}

test('package.json registers omnipilot-mcp with zero runtime dependencies and executable LF script', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(CLI_DIR, 'package.json'), 'utf8'));
  assert.equal(pkg.bin['omnipilot-mcp'], './bin/omnipilot-mcp.js');
  assert.deepEqual(pkg.dependencies, {});

  const stat = await fs.stat(MCP_BIN);
  assert.equal((stat.mode & 0o111) !== 0, true, 'omnipilot-mcp.js must be executable');

  const raw = await fs.readFile(MCP_BIN, 'utf8');
  assert.ok(raw.startsWith('#!/usr/bin/env node\n'), 'must start with node shebang and LF');
  assert.equal(raw.includes('\r\n'), false, 'must use LF line endings');
});

test('omnipilot-mcp --help and --version exit cleanly', async () => {
  const help = await execFileAsync(process.execPath, [MCP_BIN, '--help']);
  assert.match(help.stdout, /OmniPilot MCP Server/);
  assert.equal(help.stderr, '');

  const ver = await execFileAsync(process.execPath, [MCP_BIN, '--version']);
  assert.match(ver.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('stdio JSON-RPC lifecycle: initialize, initialized, ping, tools/list, error handling, zero stdout pollution', async () => {
  const tmpHome = await makeTempDir();
  try {
    const { code, stdout, stderr } = await sendStdioRequests(
      [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
          },
        },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'ping' },
        { jsonrpc: '2.0', id: 3, method: 'tools/list' },
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'omni_status', arguments: {} } },
        { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'omni_nonexistent', arguments: {} } },
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: { name: 'omni_tap', arguments: { selector: { text: 'OK' }, x: 10, y: 20 } },
        },
        { jsonrpc: '2.0', id: 7, method: 'unknown/method' },
        '{bad json',
      ],
      { OMNIPILOT_HOME: tmpHome },
    );

    assert.equal(code, 0);
    assert.equal(stderr, '');

    const lines = stdout.trim().split('\n').filter(Boolean);
    // 8 responses expected (notifications/initialized emits no response)
    assert.equal(lines.length, 8);
    const msgs = lines.map((l) => JSON.parse(l));
    const byId = new Map(msgs.map((m) => [m.id, m]));

    // 1: initialize
    const init = byId.get(1);
    assert.equal(init.result.protocolVersion, LATEST_PROTOCOL_VERSION);
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.equal(init.result.serverInfo.name, 'omnipilot-mcp');
    assert.ok(typeof init.result.instructions === 'string' && init.result.instructions.length > 20);

    // 2: ping
    assert.deepEqual(byId.get(2).result, {});

    // 3: tools/list
    const tools = byId.get(3).result.tools;
    assert.equal(tools.length, 24);
    const expectedNames = [
      'omni_status', 'omni_devices', 'omni_observe', 'omni_tap', 'omni_click',
      'omni_type', 'omni_key', 'omni_scroll', 'omni_swipe', 'omni_launch',
      'omni_open_url', 'omni_workflow', 'omni_wait_for', 'omni_screenshot',
      'omni_action_status', 'omni_screen_keep_awake', 'omni_clipboard', 'omni_device_info',
      'omni_script', 'omni_draw', 'omni_form', 'omni_region', 'omni_highlight', 'omni_query',
    ];
    for (const n of expectedNames) {
      const tool = tools.find((t) => t.name === n);
      assert.ok(tool, `missing tool ${n}`);
      assert.equal(tool.inputSchema.type, 'object');
      assert.equal(tool.outputSchema.type, 'object');
      assert.equal(typeof tool.annotations.readOnlyHint, 'boolean');
      assert.equal(typeof tool.annotations.destructiveHint, 'boolean');
      assert.equal(typeof tool.annotations.idempotentHint, 'boolean');
      assert.equal(typeof tool.annotations.openWorldHint, 'boolean');
    }

    // 4: daemon not running -> structured tool error
    const st = byId.get(4).result;
    assert.equal(st.isError, true);
    assert.equal(st.structuredContent.ok, false);
    assert.equal(st.structuredContent.error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);

    // 5: unknown tool -> JSON-RPC -32602
    assert.equal(byId.get(5).error.code, -32602);

    // 6: invalid args -> structured tool error
    const badTap = byId.get(6).result;
    assert.equal(badTap.isError, true);
    assert.equal(badTap.structuredContent.error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    // 7: unknown method -> -32601
    assert.equal(byId.get(7).error.code, -32601);

    // parse error -> -32700 with id: null
    assert.equal(byId.get(null).error.code, -32700);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('initialize negotiates supported older version and falls back to latest for unknown version', async () => {
  const handler = createMcpMessageHandler();
  const r1 = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2024-11-05' },
  });
  assert.equal(r1.result.protocolVersion, '2024-11-05');

  const r2 = await handler.handleMessage({
    jsonrpc: '2.0',
    id: 2,
    method: 'initialize',
    params: { protocolVersion: '2099-01-01' },
  });
  assert.equal(r2.result.protocolVersion, LATEST_PROTOCOL_VERSION);
});

test('MCP mutating tool defaults to returnObserve=true and preserves safety errors & candidates', async () => {
  const tmpHome = await makeTempDir();
  const calls = [];
  const fakeElements = [
    { className: 'android.widget.Button', text: 'Send', clickable: true, center: { x: 900, y: 2000 } },
  ];

  const handler = createMcpMessageHandler({
    stateDir: tmpHome,
    ipcSend: async (req) => {
      calls.push(req);
      if (req.action === 'daemon.observe_cache') {
        return { ok: true, data: { snapshot: null } };
      }
      if (req.action === 'tap') {
        if (req.params?.selector?.text === 'Paused') {
          return { ok: false, error: { code: ERROR_CODES.ERR_PAUSED_BY_USER, message: 'Paused on device.' } };
        }
        if (req.params?.selector?.text === 'Denied') {
          return { ok: false, error: { code: ERROR_CODES.ERR_USER_DENIED, message: 'User denied.' } };
        }
        if (req.params?.selector?.text === 'Item') {
          return {
            ok: false,
            error: {
              code: ERROR_CODES.ERR_AMBIGUOUS_TARGET,
              message: 'Matched 2 elements.',
              details: {
                candidates: [
                  { ref: 'e1', text: 'Item', center: { x: 100, y: 200 } },
                  { ref: 'e2', text: 'Item', center: { x: 100, y: 400 } },
                ],
              },
            },
          };
        }
        return { ok: true, data: { tapped: true } };
      }
      if (req.action === 'observe') {
        return { ok: true, data: { activePackage: 'com.test', elements: fakeElements } };
      }
      return { ok: false, error: { code: ERROR_CODES.ERR_UNKNOWN_COMMAND, message: 'unknown' } };
    },
  });

  try {
    // 1. Default returnObserve=true returns action + settled observation in one call
    const okRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'omni_tap', arguments: { selector: { text: 'Send' }, speed: 'fast', settleMs: 0 } },
    });
    assert.equal(okRes.result.isError, false);
    assert.equal(okRes.result.structuredContent.ok, true);
    assert.ok(okRes.result.structuredContent.observation);
    assert.match(okRes.result.content[0].text, /\[e1\] Button "Send"/);

    // 2. ERR_PAUSED_BY_USER
    const paused = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'omni_tap', arguments: { selector: { text: 'Paused' }, returnObserve: false } },
    });
    assert.equal(paused.result.isError, true);
    assert.equal(paused.result.structuredContent.error.code, ERROR_CODES.ERR_PAUSED_BY_USER);
    assert.match(paused.result.content[0].text, /paused by the user/i);

    // 3. ERR_USER_DENIED
    const denied = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'omni_tap', arguments: { selector: { text: 'Denied' }, returnObserve: false } },
    });
    assert.equal(denied.result.isError, true);
    assert.equal(denied.result.structuredContent.error.code, ERROR_CODES.ERR_USER_DENIED);

    // 4. ERR_AMBIGUOUS_TARGET preserves candidates cleanly
    const amb = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'omni_tap', arguments: { selector: { text: 'Item' }, returnObserve: false } },
    });
    assert.equal(amb.result.isError, true);
    assert.equal(amb.result.structuredContent.error.code, ERROR_CODES.ERR_AMBIGUOUS_TARGET);
    assert.equal(amb.result.structuredContent.error.details.candidates.length, 2);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('MCP omni_screenshot returns image block and saves files; omni_observe omits image by default', async () => {
  const tmpHome = await makeTempDir();
  const outDir = path.join(tmpHome, 'shots');
  const fakePng = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const handler = createMcpMessageHandler({
    stateDir: tmpHome,
    defaultOutDir: outDir,
    ipcSend: async (req) => {
      if (req.action === 'daemon.observe_cache') return { ok: true, data: {} };
      if (req.action === 'observe') {
        return {
          ok: true,
          data: { activePackage: 'com.demo', elements: [{ text: 'Play', clickable: true, center: { x: 50, y: 60 } }] },
          binary: fakePng,
          binaryMeta: { mime: 'image/png' },
        };
      }
      if (req.action === 'screenshot') {
        return {
          ok: true,
          data: { screen: { width: 1080, height: 2400 }, activePackage: 'com.demo', elements: [{ text: 'Play' }] },
          binary: fakePng,
          binaryMeta: { mime: 'image/png' },
        };
      }
      return { ok: false, error: { code: ERROR_CODES.ERR_INTERNAL, message: 'unexpected' } };
    },
  });

  try {
    const obsRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'omni_observe', arguments: { screenshot: 'thumb' } },
    });
    assert.equal(obsRes.result.isError, false);
    assert.equal(obsRes.result.content.some((c) => c.type === 'image'), false);

    const obsImgRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'omni_observe', arguments: { screenshot: 'thumb', includeImage: true } },
    });
    assert.equal(obsImgRes.result.content.some((c) => c.type === 'image'), true);

    const shotRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'omni_screenshot', arguments: { name: 'cap_test' } },
    });
    assert.equal(shotRes.result.isError, false);
    const imgBlock = shotRes.result.content.find((c) => c.type === 'image');
    assert.ok(imgBlock);
    assert.equal(imgBlock.mimeType, 'image/png');
    assert.equal(imgBlock.data, fakePng.toString('base64'));
    await fs.access(shotRes.result.structuredContent.imagePath);
    await fs.access(shotRes.result.structuredContent.uiPath);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('macros: sanitizeMacroName rejects traversal, save/list/load with {{var}}/delete work end-to-end', async () => {
  const tmpHome = await makeTempDir();
  try {
    for (const bad of ['', '../evil', '..\\evil', 'dir/file', 'dir\\file', '.hidden', 'a..b', 'bad name', 'foo\0bar']) {
      assert.throws(() => sanitizeMacroName(bad), `should reject ${JSON.stringify(bad)}`);
    }
    assert.equal(sanitizeMacroName('login_flow.json'), 'login_flow');
    assert.equal(sanitizeMacroName('app-search.v2'), 'app-search.v2');

    assert.deepEqual(parseMacroVars(['query=hello world', 'env=prod']), { query: 'hello world', env: 'prod' });
    assert.throws(() => parseMacroVars(['noequals']));

    const saved = await saveMacro({
      name: 'search_flow',
      description: 'Search template',
      steps: [
        { type: 'tap_selector', selector: { contentDesc: 'Search' } },
        { type: 'type', text: '{{query}}', submit: true },
      ],
      stateDir: tmpHome,
    });
    assert.equal(saved.stepCount, 2);

    const list = await listMacros({ stateDir: tmpHome });
    assert.equal(list.length, 1);
    assert.equal(list[0].name, 'search_flow');

    const loaded = await loadMacro({ name: 'search_flow', vars: { query: 'OmniPilot' }, stateDir: tmpHome });
    assert.equal(loaded.steps[1].text, 'OmniPilot');

    // Verify via MCP omni_workflow too
    const wfHandler = createMcpMessageHandler({
      stateDir: tmpHome,
      ipcSend: async (req) => {
        if (req.action === 'workflow') {
          return { ok: true, data: { completed: true, stoppedAt: null, steps: req.params.steps } };
        }
        return { ok: false, error: { code: ERROR_CODES.ERR_INTERNAL, message: 'unexpected' } };
      },
    });
    const wfRes = await wfHandler.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'omni_workflow',
        arguments: { macro: 'search_flow', vars: { query: 'superfast' } },
      },
    });
    assert.equal(wfRes.result.isError, false);
    assert.equal(wfRes.result.structuredContent.steps[1].text, 'superfast');

    const badMacroRes = await wfHandler.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: {
        name: 'omni_workflow',
        arguments: { saveAs: '../escape', steps: [{ type: 'wait_ms', durationMs: 10 }] },
      },
    });
    assert.equal(badMacroRes.result.isError, true);
    assert.equal(badMacroRes.result.structuredContent.error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

    const del = await deleteMacro({ name: 'search_flow', stateDir: tmpHome });
    assert.equal(del.deleted, true);
    assert.equal((await listMacros({ stateDir: tmpHome })).length, 0);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('MCP notifications/cancelled aborts in-flight wait_for promptly', async () => {
  const tmpHome = await makeTempDir();
  let abortedObserved = false;
  const handler = createMcpMessageHandler({
    stateDir: tmpHome,
    ipcSend: async ({ signal }) => {
      return new Promise((resolve) => {
        const onAbort = () => {
          abortedObserved = true;
          resolve({ ok: false, error: { code: ERROR_CODES.ERR_TIMEOUT, message: 'cancelled' } });
        };
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  });

  try {
    const p = handler.handleMessage({
      jsonrpc: '2.0',
      id: 99,
      method: 'tools/call',
      params: { name: 'omni_wait_for', arguments: { text: 'Never', timeoutMs: 30000 } },
    });
    await new Promise((r) => setTimeout(r, 20));
    const notif = await handler.handleMessage({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 99, reason: 'user aborted' },
    });
    assert.equal(notif, null);
    const res = await p;
    assert.equal(abortedObserved, true);
    assert.equal(res.result.isError, true);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('CLI help reflects --observe on key/scroll/swipe/drag/launch/open-url and macro flags on workflow', async () => {
  for (const cmd of ['scroll', 'swipe', 'drag', 'key', 'hotkey', 'launch', 'open-url']) {
    const { stdout } = await execFileAsync(process.execPath, [CLI_BIN, cmd, '--help']);
    assert.match(stdout, /--observe/, `${cmd} --help should advertise --observe`);
  }
  const wf = await execFileAsync(process.execPath, [CLI_BIN, 'workflow', '--help']);
  assert.match(wf.stdout, /--save/);
  assert.match(wf.stdout, /--run/);
  assert.match(wf.stdout, /--var/);
  assert.match(wf.stdout, /--list-macros/);
  assert.match(wf.stdout, /--delete-macro/);

  assert.equal(MCP_TOOLS.length, 24);
});

test('omni_workflow includes failed step error details and finalObserve snapshot text', async () => {
  const tmpHome = await makeTempDir();
  try {
    const handler = createMcpMessageHandler({
      stateDir: tmpHome,
      ipcSend: async (req) => {
        if (req.action === 'workflow') {
          const mode = req.params.steps[0]?.selector?.text;
          if (mode === 'Ambiguous') {
            return {
              ok: true,
              data: {
                completed: false,
                stoppedAt: 1,
                stepCount: 2,
                steps: [
                  { index: 0, type: 'tap_selector', status: 'ok', ms: 12 },
                  {
                    index: 1,
                    type: 'tap_selector',
                    status: 'error',
                    ms: 15,
                    error: {
                      code: ERROR_CODES.ERR_AMBIGUOUS_TARGET,
                      message: 'Selector matched 2 elements.',
                      details: {
                        candidates: [
                          { ref: 'm1', text: 'Next' },
                          { ref: 'm2', text: 'Next' },
                        ],
                      },
                    },
                  },
                ],
                finalObserve: {
                  activePackage: 'com.android.chrome',
                  elements: [
                    { ref: 'e1', className: 'android.widget.Button', text: 'Next', center: { x: 200, y: 500 }, clickable: true },
                  ],
                },
              },
            };
          }
          if (mode === 'Snapshot') {
            return {
              ok: true,
              data: {
                completed: true,
                stoppedAt: null,
                stepCount: 1,
                steps: [{ index: 0, type: 'tap_selector', status: 'ok', ms: 10 }],
                finalObserve: {
                  snapshotText: 'pkg:com.demo | hash:abc\n[e1] Button "Done" (500,900) [click]',
                },
              },
            };
          }
          return {
            ok: true,
            data: {
              completed: true,
              stoppedAt: null,
              stepCount: 1,
              steps: [{ index: 0, type: 'tap_selector', status: 'ok', ms: 9 }],
              finalObserve: {
                activePackage: 'com.native',
                elements: [
                  { ref: 'e1', className: 'android.widget.TextView', text: 'Saved', center: { x: 300, y: 400 } },
                ],
              },
            },
          };
        }
        return { ok: false, error: { code: ERROR_CODES.ERR_INTERNAL, message: 'unexpected' } };
      },
    });

    const failRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'omni_workflow',
        arguments: {
          steps: [
            { type: 'tap_selector', selector: { text: 'Ambiguous' } },
            { type: 'tap_selector', selector: { text: 'Next' } },
          ],
        },
      },
    });
    assert.equal(failRes.result.isError, false);
    const failText = failRes.result.content[0].text;
    assert.match(failText, /Workflow stopped at step 1 \(2\/2 steps\)/);
    assert.match(failText, /Failed step 1 \(tap_selector\) \[ERR_AMBIGUOUS_TARGET\]: Selector matched 2 elements\. \(2 candidates\)/);
    assert.match(failText, /pkg:com\.android\.chrome/);
    assert.match(failText, /\[e1\] Button "Next"/);

    const snapRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: {
        name: 'omni_workflow',
        arguments: { steps: [{ type: 'tap_selector', selector: { text: 'Snapshot' } }] },
      },
    });
    const snapText = snapRes.result.content[0].text;
    assert.match(snapText, /Workflow completed \(1\/1 steps\)/);
    assert.match(snapText, /\[e1\] Button "Done"/);

    const nativeRes = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'omni_workflow',
        arguments: { steps: [{ type: 'tap_selector', selector: { text: 'Native' } }] },
      },
    });
    const nativeText = nativeRes.result.content[0].text;
    assert.match(nativeText, /Workflow completed \(1\/1 steps\)/);
    assert.match(nativeText, /pkg:com\.native/);
    assert.match(nativeText, /\[e1\] TextView "Saved"/);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('MCP omni_launch waits for foreground package change and skips transient empty frames', async () => {
  const tmpHome = await makeTempDir();
  let obsCalls = 0;
  const prevSnap = {
    activePackage: 'com.termux',
    activeWindow: 'Termux',
    elements: [{ ref: 'e1', text: 'shell', center: { x: 100, y: 100 } }],
    hash: 'prev-termux-hash',
  };

  const handler = createMcpMessageHandler({
    stateDir: tmpHome,
    ipcSend: async (req) => {
      if (req.action === 'daemon.observe_cache') {
        if (req.params?.action === 'get') return { ok: true, data: { snapshot: prevSnap } };
        return { ok: true, data: {} };
      }
      if (req.action === 'launch') {
        return { ok: true, data: { launched: req.params.packageName } };
      }
      if (req.action === 'observe') {
        obsCalls += 1;
        // Poll 1: still old package (empty transition frame)
        if (obsCalls === 1) {
          return { ok: true, data: { activePackage: 'com.termux', elements: [] } };
        }
        // Poll 2: still old package (empty transition frame again — must NOT settle!)
        if (obsCalls === 2) {
          return { ok: true, data: { activePackage: 'com.termux', elements: [] } };
        }
        // Poll 3: new app switching in, still 0 elements
        if (obsCalls === 3) {
          return { ok: true, data: { activePackage: 'com.google.android.keep', elements: [] } };
        }
        // Poll 4+: new app fully rendered
        return {
          ok: true,
          data: {
            activePackage: 'com.google.android.keep',
            elements: [{ text: 'Create note', contentDesc: 'New text note', clickable: true, center: { x: 900, y: 2000 } }],
          },
        };
      }
      return { ok: false, error: { code: ERROR_CODES.ERR_INTERNAL, message: `unexpected ${req.action}` } };
    },
  });

  try {
    const res = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'omni_launch', arguments: { packageName: 'com.google.android.keep', speed: 'fast' } },
    });
    assert.equal(res.result.isError, false);
    assert.equal(res.result.structuredContent.observation.activePackage, 'com.google.android.keep');
    assert.equal(res.result.structuredContent.observation.elementCount, 1);
    assert.ok(obsCalls >= 4, `expected at least 4 observe polls, got ${obsCalls}`);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});

test('MCP omni_key BACK retries transient empty UI frames instead of returning empty immediately', async () => {
  const tmpHome = await makeTempDir();
  let obsCalls = 0;
  const prevSnap = {
    activePackage: 'com.google.android.keep',
    elements: [{ ref: 'e1', text: 'Title', editable: true, center: { x: 200, y: 300 } }],
    hash: 'keep-editor-hash',
  };

  const handler = createMcpMessageHandler({
    stateDir: tmpHome,
    ipcSend: async (req) => {
      if (req.action === 'daemon.observe_cache') {
        if (req.params?.action === 'get') return { ok: true, data: { snapshot: prevSnap } };
        return { ok: true, data: {} };
      }
      if (req.action === 'key') {
        return { ok: true, data: { performed: true, key: 'BACK' } };
      }
      if (req.action === 'observe') {
        obsCalls += 1;
        // Two consecutive empty mid-animation frames must NOT short-circuit smartSettle
        if (obsCalls <= 2) {
          return { ok: true, data: { activePackage: 'com.google.android.keep', elements: [] } };
        }
        return {
          ok: true,
          data: {
            activePackage: 'com.google.android.keep',
            elements: [{ text: 'Saved note', clickable: true, center: { x: 300, y: 500 } }],
          },
        };
      }
      return { ok: false, error: { code: ERROR_CODES.ERR_INTERNAL, message: `unexpected ${req.action}` } };
    },
  });

  try {
    const res = await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'omni_key', arguments: { key: 'BACK', speed: 'normal' } },
    });
    assert.equal(res.result.isError, false);
    assert.equal(res.result.structuredContent.observation.elementCount, 1);
    assert.match(res.result.content[0].text, /Saved note/);
    assert.ok(obsCalls >= 3, `expected at least 3 observe polls, got ${obsCalls}`);
  } finally {
    await fs.rm(tmpHome, { recursive: true, force: true });
  }
});
