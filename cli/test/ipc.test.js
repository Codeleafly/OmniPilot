import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeAuthHmac, deriveSessionSecret } from '../src/auth/hmac.js';
import { startDaemonInstance } from '../src/commands/serve.js';
import { sendIpcCommand } from '../src/ipc/client.js';
import { ERROR_CODES, decodeBinaryFrame, encodeBinaryFrame } from '../src/protocol/schema.js';
import {
  FrameParser,
  encodeBinaryFrame as wsEncodeBinaryFrame,
  encodeCloseFrame,
  encodePongFrame,
  encodeTextFrame,
} from '../src/ws/frames.js';

const execFileAsync = promisify(execFile);
const CLI_BIN = fileURLToPath(new URL('../bin/omnipilot.js', import.meta.url));

/**
 * Minimal pure-Node RFC 6455 test client acting as an Android or Desktop companion agent.
 */
async function connectMockClient(
  connectUrl,
  {
    deviceId = 'mock-pixel-9',
    deviceName = 'Pixel 9 Pro',
    platform = 'android',
    sdkInt = 35,
    osVersion = undefined,
    arch = undefined,
    capabilities = undefined,
    sessionTokenOverride = null,
    handler,
  } = {},
) {
  const parsed = new URL(connectUrl);
  const code = parsed.searchParams.get('code');
  const secret = sessionTokenOverride ? deriveSessionSecret(sessionTokenOverride) : code;

  const wsKey = crypto.randomBytes(16).toString('base64');
  const req = http.request({
    host: parsed.hostname,
    port: Number(parsed.port),
    path: '/ws',
    headers: {
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': wsKey,
    },
  });

  const socket = await new Promise((resolve, reject) => {
    req.on('upgrade', (res, sock, head) => {
      sock.setNoDelay?.(true);
      resolve({ sock, head });
    });
    req.on('error', reject);
    req.end();
  });

  const parser = new FrameParser({ requireMasked: false });
  const pendingUploads = new Map();
  let authResolve;
  let authReject;
  const authPromise = new Promise((resolve, reject) => {
    authResolve = resolve;
    authReject = reject;
  });

  // Prevent late ECONNRESET/EPIPE on socket teardown from escaping as uncaughtException.
  socket.sock.on('error', (err) => {
    authReject(err);
  });

  const sendText = (obj) => socket.sock.write(encodeTextFrame(JSON.stringify(obj), { masked: true }));
  const sendBinary = (meta, payload) => {
    const proto = encodeBinaryFrame(meta, payload);
    socket.sock.write(wsEncodeBinaryFrame(proto, { masked: true }));
  };

  const processChunk = async (chunk) => {
    const frames = parser.push(chunk);
    for (const f of frames) {
      if (f.type === 'ping') {
        socket.sock.write(encodePongFrame(f.data, { masked: true }));
        continue;
      }
      if (f.type === 'close') {
        authReject(new Error(`Closed by server: ${f.code} ${f.reason}`));
        continue;
      }
      if (f.type === 'binary') {
        const { metadata, payload } = decodeBinaryFrame(f.data);
        const existing = pendingUploads.get(metadata.id) || [];
        existing[metadata.chunkIndex ?? 0] = payload;
        pendingUploads.set(metadata.id, existing);
        continue;
      }
      if (f.type !== 'text') continue;

      const msg = JSON.parse(f.data);
      if (msg.type === 'auth_challenge') {
        const hmac = computeAuthHmac(secret, msg.nonce, deviceId, msg.serverTs);
        sendText({
          type: 'auth_response',
          deviceId,
          deviceName,
          platform,
          ...(sdkInt != null ? { sdkInt } : {}),
          ...(osVersion ? { osVersion } : {}),
          ...(arch ? { arch } : {}),
          ...(capabilities ? { capabilities } : {}),
          appVersion: '1.0.0',
          hmac,
        });
      } else if (msg.type === 'auth_ok') {
        authResolve({ sessionToken: msg.sessionToken });
      } else if (msg.type === 'auth_error') {
        authReject(new Error(`${msg.code}: ${msg.message}`));
      } else if (msg.type === 'cmd_request') {
        const uploadChunks = pendingUploads.get(msg.id);
        const uploadedBuffer = uploadChunks ? Buffer.concat(uploadChunks) : null;
        pendingUploads.delete(msg.id);
        await handler({ msg, uploadedBuffer, sendText, sendBinary });
      }
    }
  };

  socket.sock.on('data', (chunk) => {
    processChunk(chunk).catch((err) => {
      authReject(err);
      throw err;
    });
  });
  if (socket.head?.length) {
    await processChunk(socket.head);
  }

  const authResult = await authPromise;
  return {
    sessionToken: authResult.sessionToken,
    sendText,
    destroy: () => socket.sock.destroy(),
    close: () => {
      if (!socket.sock.destroyed) {
        socket.sock.write(encodeCloseFrame(1000, 'bye', { masked: true }));
        socket.sock.end();
      }
    },
  };
}

test('E2E daemon + multi-device pairing + --target routing + screenshot into ./screenshots_omniC/ + files + audio + stop', async (t) => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omnipilot-e2e-'));
  const stateDir = path.join(workDir, '.state');
  const recordedAndroid = [];
  const recordedWindows = [];
  const uploadedFiles = new Map();

  t.after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const daemon = await startDaemonInstance({
    host: '127.0.0.1',
    port: 0,
    stateDir,
    heartbeatIntervalMs: 0,
  });

  t.after(async () => {
    await daemon.stop('test_cleanup');
  });

  const offlineRes = await sendIpcCommand({ action: 'device_info', stateDir });
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.error.code, ERROR_CODES.ERR_DEVICE_OFFLINE);

  const fakePng = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
    'hex',
  );
  const fakeWavHeader = Buffer.from('524946462400000057415645666d7420100000000100010044ac000088580100020010006461746100000000', 'hex');

  const createHandler = (logArr) => async ({ msg, uploadedBuffer, sendText, sendBinary }) => {
    logArr.push({ command: msg.command, params: msg.params });

    if (msg.command === 'screenshot') {
      const sha256 = crypto.createHash('sha256').update(fakePng).digest('hex');
      sendBinary(
        { id: msg.id, kind: 'screenshot', mime: 'image/png', chunkIndex: 0, totalChunks: 1, sha256 },
        fakePng,
      );
      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: {
          timestamp: '2026-11-28T18:05:01.420Z',
          screen: { width: 1080, height: 2400, densityDpi: 420, rotation: 0 },
          activePackage: 'com.android.settings',
          captureMethod: 'accessibility',
          hasBinary: true,
          totalChunks: 1,
          sha256,
          elements: [
            {
              index: 0,
              text: 'Network & internet',
              contentDesc: '',
              resourceId: 'android:id/title',
              className: 'android.widget.TextView',
              bounds: { left: 180, top: 420, right: 920, bottom: 510 },
              center: { x: 550, y: 465 },
              clickable: true,
              longClickable: false,
              editable: false,
              scrollable: false,
              checkable: false,
              checked: false,
              focused: false,
              enabled: true,
            },
          ],
        },
      });
      return;
    }

    if (msg.command === 'audio') {
      const sha256 = crypto.createHash('sha256').update(fakeWavHeader).digest('hex');
      sendBinary(
        { id: msg.id, kind: 'audio', mime: 'audio/wav', chunkIndex: 0, totalChunks: 1, sha256 },
        fakeWavHeader,
      );
      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: {
          durationSec: msg.params.durationSec,
          source: msg.params.source,
          sampleRate: 44100,
          drmOrOptOutWarning: false,
          hasBinary: true,
          totalChunks: 1,
          sha256,
        },
      });
      return;
    }

    if (msg.command === 'files.write') {
      uploadedFiles.set(msg.params.path, uploadedBuffer);
      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: { path: msg.params.path, bytesWritten: uploadedBuffer.length },
      });
      return;
    }

    if (msg.command === 'files.read') {
      const buf = uploadedFiles.get(msg.params.path) || Buffer.from('missing');
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      sendBinary(
        { id: msg.id, kind: 'file_download', mime: 'application/octet-stream', chunkIndex: 0, totalChunks: 1, sha256 },
        buf,
      );
      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: { path: msg.params.path, byteLength: buf.length, hasBinary: true, totalChunks: 1, sha256 },
      });
      return;
    }

    if (msg.command === 'windows' && msg.params.action === 'list') {
      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: {
          windows: [{ id: '0x1024', pid: 4242, title: 'Notepad', focused: true }],
        },
      });
      return;
    }

    if (msg.command === 'shell') {
      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: { exitCode: 0, stdout: 'hello windows\n', stderr: '', durationMs: 12 },
      });
      return;
    }

    sendText({
      type: 'cmd_response',
      id: msg.id,
      ok: true,
      data: { executed: msg.command, params: msg.params },
    });
  };

  const androidHandler = createHandler(recordedAndroid);
  const windowsHandler = createHandler(recordedWindows);

  // Pair mock Android client using initial smart connect URL
  const client1 = await connectMockClient(daemon.smartUrl, { handler: androidHandler });
  assert.match(client1.sessionToken, /^[0-9a-f]{64}$/);

  // Verify another device cannot reuse the consumed pairing code
  await assert.rejects(
    () => connectMockClient(daemon.smartUrl, { deviceId: 'rogue-device', handler: androidHandler }),
    /ERR_AUTH_FAILED|Closed by server/,
  );

  // Reconnect SAME device using sessionToken
  client1.close();
  await new Promise((r) => setTimeout(r, 40));
  const client2 = await connectMockClient(daemon.smartUrl, {
    sessionTokenOverride: client1.sessionToken,
    handler: androidHandler,
  });
  t.after(() => client2.close());

  const runCli = (args) =>
    execFileAsync(process.execPath, [CLI_BIN, ...args], {
      cwd: workDir,
      env: { ...process.env, OMNIPILOT_HOME: stateDir },
    });

  // Single device connected: auto-selects without --target
  const shotRun = await runCli(['screenshot', '--json']);
  const shotJson = JSON.parse(shotRun.stdout);
  assert.equal(shotJson.ok, true);
  assert.equal(shotJson.element_count, 1);
  assert.ok(shotJson.screenshot_path.startsWith(path.join(workDir, 'screenshots_omniC')));
  assert.ok(shotJson.ui_json_path.startsWith(path.join(workDir, 'screenshots_omniC')));
  assert.equal(Buffer.compare(await fs.readFile(shotJson.screenshot_path), fakePng), 0);

  // Issue second pairing URL via `pair` and connect a mock Windows desktop client simultaneously!
  const pairRun = await runCli(['pair', '--json']);
  const pairJson = JSON.parse(pairRun.stdout);
  assert.ok(pairJson.connectUrl.includes('?code='));

  const winClient = await connectMockClient(pairJson.connectUrl, {
    deviceId: 'win-workstation-1',
    deviceName: 'DESKTOP-DEV',
    platform: 'windows',
    sdkInt: null,
    osVersion: 'Windows 11',
    arch: 'amd64',
    capabilities: ['screenshot', 'ui_tree', 'mouse', 'keyboard', 'hotkey', 'windows', 'shell', 'files', 'clipboard', 'audio'],
    handler: windowsHandler,
  });
  t.after(() => winClient.close());

  const devicesRun = await runCli(['devices', '--json']);
  const devicesJson = JSON.parse(devicesRun.stdout);
  assert.equal(devicesJson.deviceCount, 2);

  // Without --target when 2 devices are connected -> ERR_AMBIGUOUS_TARGET
  await assert.rejects(
    () => runCli(['device-info', '--json']),
    (err) => JSON.parse(err.stdout).error.code === ERROR_CODES.ERR_AMBIGUOUS_TARGET,
  );

  // With --target unknown -> ERR_TARGET_NOT_FOUND
  await assert.rejects(
    () => runCli(['device-info', '--target', 'nonexistent', '--json']),
    (err) => JSON.parse(err.stdout).error.code === ERROR_CODES.ERR_TARGET_NOT_FOUND,
  );

  // Target Windows specifically for desktop commands
  const clickRun = await runCli(['click', '--target', 'windows', '--x', '450', '--y', '320', '--button', 'right', '--clicks', '2', '--human', '--json']);
  assert.equal(JSON.parse(clickRun.stdout).ok, true);

  const moveRun = await runCli(['move', '--target', 'windows', '--x', '800', '--y', '500', '--human', '--curve', '35', '--json']);
  assert.equal(JSON.parse(moveRun.stdout).ok, true);

  const scrollRun = await runCli(['scroll', '--target', 'windows', '--direction', 'down', '--amount', '4', '--json']);
  assert.equal(JSON.parse(scrollRun.stdout).ok, true);

  const hotkeyRun = await runCli(['hotkey', '--target', 'windows', '--keys', 'CTRL+SHIFT+T', '--json']);
  assert.equal(JSON.parse(hotkeyRun.stdout).ok, true);

  const windowsListRun = await runCli(['windows', 'list', '--target', 'windows', '--json']);
  assert.equal(JSON.parse(windowsListRun.stdout).windows[0].title, 'Notepad');

  const shellRun = await runCli(['shell', '--target', 'windows', '--cmd', 'echo hello', '--json']);
  assert.equal(JSON.parse(shellRun.stdout).stdout, 'hello windows\n');

  // Target Android specifically for mobile & gaming commands
  const uiAllRun = await runCli(['ui-tree', '--target', 'android', '--include-all', '--name', 'custom_ui', '--json']);
  const uiAllJson = JSON.parse(uiAllRun.stdout);
  assert.ok(uiAllJson.ui_json_path.endsWith(path.join('screenshots_omniC', 'custom_ui.json')));

  const pinchRun = await runCli(['pinch', '--target', 'android', '--x', '540', '--y', '1200', '--scale', '1.8', '--json']);
  assert.equal(JSON.parse(pinchRun.stdout).ok, true);

  const joystickRun = await runCli([
    'joystick', '--target', 'android', '--x', '240', '--y', '1800', '--angle', '90', '--distance', '150',
    '--buttons', '[{"x":920,"y":1750,"atMs":150,"durationMs":60}]', '--json',
  ]);
  assert.equal(JSON.parse(joystickRun.stdout).ok, true);

  const keyRun = await runCli(['key', '--target', 'android', '--key', 'CTRL+W', '--json']);
  assert.equal(JSON.parse(keyRun.stdout).ok, true);

  const audioRun = await runCli(['audio', '--target', 'android', '--duration', '2', '--json']);
  const audioJson = JSON.parse(audioRun.stdout);
  assert.ok(audioJson.audio_path.startsWith(path.join(workDir, 'audio_omniC')));
  assert.equal(Buffer.compare(await fs.readFile(audioJson.audio_path), fakeWavHeader), 0);

  const localUpload = path.join(workDir, 'sample.txt');
  await fs.writeFile(localUpload, 'hello from agent', 'utf8');
  const writeRun = await runCli(['files', 'write', '--target', 'android', '--in', localUpload, '--path', 'Docs/sample.txt', '--json']);
  assert.equal(JSON.parse(writeRun.stdout).ok, true);

  const readRun = await runCli(['files', 'read', '--target', 'android', '--path', 'Docs/sample.txt', '--json']);
  assert.equal(await fs.readFile(JSON.parse(readRun.stdout).local_path, 'utf8'), 'hello from agent');

  // Verify HTTP /health
  const healthRes = await fetch(`http://127.0.0.1:${daemon.wsAddress.port}/health`);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.service, 'omnipilot');
  assert.equal(healthJson.deviceCount, 2);

  // Verify routing separation
  assert.equal(recordedWindows.some((c) => c.command === 'click' && c.params.button === 'right' && c.params.clicks === 2), true);
  assert.equal(recordedWindows.some((c) => c.command === 'key' && c.params.key === 'CTRL+SHIFT+T'), true);
  assert.equal(recordedAndroid.some((c) => c.command === 'click'), false);
  assert.equal(recordedAndroid.some((c) => c.command === 'key' && c.params.key === 'CTRL+W'), true);

  const stopRun = await runCli(['stop', '--json']);
  assert.equal(JSON.parse(stopRun.stdout).stopping, true);
  await daemon.waitUntilStopped();
});

test('returns ERR_DAEMON_NOT_RUNNING and cleans stale daemon.json when PID is dead', async () => {
  const staleState = await fs.mkdtemp(path.join(os.tmpdir(), 'omnipilot-stale-'));
  try {
    const stateFile = path.join(staleState, 'daemon.json');
    await fs.writeFile(
      stateFile,
      JSON.stringify({ pid: 999999, ipcTcpPort: 59999, ipcToken: 'dead' }),
    );
    const res = await sendIpcCommand({ action: 'daemon.status', stateDir: staleState });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, ERROR_CODES.ERR_DAEMON_NOT_RUNNING);
    await assert.rejects(() => fs.access(stateFile));
  } finally {
    await fs.rm(staleState, { recursive: true, force: true });
  }
});

test('fails pending commands immediately on abrupt disconnect without breaking other connected devices', async (t) => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omnipilot-abrupt-'));
  const stateDir = path.join(workDir, '.state');
  t.after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const daemon = await startDaemonInstance({
    host: '127.0.0.1',
    port: 0,
    stateDir,
    heartbeatIntervalMs: 0,
  });
  t.after(async () => {
    await daemon.stop('test_cleanup');
  });

  let clientRef;
  clientRef = await connectMockClient(daemon.smartUrl, {
    deviceId: 'flaky-android',
    platform: 'android',
    handler: async ({ msg, sendBinary }) => {
      if (msg.command === 'screenshot') {
        sendBinary({ id: msg.id, kind: 'screenshot', mime: 'image/png', chunkIndex: 99, totalChunks: 1 }, Buffer.from('bad'));
        setTimeout(() => clientRef.destroy(), 20);
      }
    },
  });

  const code2 = daemon.authManager.issuePairingCode();
  const winUrl = new URL(daemon.smartUrl);
  winUrl.searchParams.set('code', code2);
  const stableWin = await connectMockClient(winUrl.toString(), {
    deviceId: 'stable-win',
    platform: 'windows',
    sdkInt: null,
    handler: async ({ msg, sendText }) => {
      sendText({ type: 'cmd_response', id: msg.id, ok: true, data: { alive: true } });
    },
  });
  t.after(() => stableWin.close());

  const [failRes, okRes] = await Promise.all([
    daemon.wsServer.sendCommand('screenshot', { includeUi: false, method: 'auto' }, { target: 'flaky-android', timeoutMs: 5000 }),
    daemon.wsServer.sendCommand('device_info', {}, { target: 'stable-win', timeoutMs: 5000 }),
  ]);

  assert.equal(failRes.ok, false);
  assert.equal(failRes.error.code, ERROR_CODES.ERR_DEVICE_OFFLINE);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.alive, true);
});

test('rejects inconsistent binary totalChunks and unwritable socket writes immediately', async (t) => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omnipilot-chunks-'));
  const stateDir = path.join(workDir, '.state');
  t.after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const daemon = await startDaemonInstance({
    host: '127.0.0.1',
    port: 0,
    stateDir,
    heartbeatIntervalMs: 0,
  });
  t.after(async () => {
    await daemon.stop('test_cleanup');
  });

  const client = await connectMockClient(daemon.smartUrl, {
    deviceId: 'chunk-device',
    platform: 'linux',
    sdkInt: null,
    handler: async ({ msg, sendBinary }) => {
      if (msg.command === 'screenshot') {
        sendBinary({ id: msg.id, kind: 'screenshot', mime: 'image/png', chunkIndex: 0, totalChunks: 2 }, Buffer.from('a'));
        sendBinary({ id: msg.id, kind: 'screenshot', mime: 'image/png', chunkIndex: 1, totalChunks: 3 }, Buffer.from('b'));
      }
    },
  });
  t.after(() => client.close());

  daemon.wsServer.on('protocol_error', () => {});
  const badChunksRes = await daemon.wsServer.sendCommand(
    'screenshot',
    { includeUi: false, method: 'auto' },
    { target: 'chunk-device', timeoutMs: 4000 },
  );
  assert.equal(badChunksRes.ok, false);
  assert.equal(badChunksRes.error.code, ERROR_CODES.ERR_INVALID_PAYLOAD);

  // Simulate half-closed/destroyed socket before cleanup fires
  const active = daemon.wsServer.activeSessions.get('chunk-device');
  active.socket.destroy();
  const offlineRes = await daemon.wsServer.sendCommand('device_info', {}, { target: 'chunk-device', timeoutMs: 4000 });
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.error.code, ERROR_CODES.ERR_DEVICE_OFFLINE);
});

test('authenticates macos platform session and routes drag, type --human, pinch --human, and combo --repeat', async (t) => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omnipilot-macos-e2e-'));
  const stateDir = path.join(workDir, '.state');
  t.after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const daemon = await startDaemonInstance({
    host: '127.0.0.1',
    port: 0,
    stateDir,
    heartbeatIntervalMs: 0,
  });
  t.after(async () => {
    await daemon.stop('test_cleanup');
  });

  const recorded = [];
  const macClient = await connectMockClient(daemon.smartUrl, {
    deviceId: 'macbook-pro',
    platform: 'macos',
    osVersion: 'macOS 15.3.1',
    sdkInt: null,
    handler: async ({ msg, sendText }) => {
      recorded.push({ command: msg.command, params: msg.params });
      sendText({ type: 'cmd_response', id: msg.id, ok: true, data: { platform: 'macos', command: msg.command } });
    },
  });
  t.after(() => macClient.close());

  const runCliCmd = async (args) => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_BIN, ...args], {
      cwd: workDir,
      env: { ...process.env, OMNIPILOT_HOME: stateDir },
    });
    return JSON.parse(stdout);
  };

  const dragRes = await runCliCmd(['drag', '--target', 'macos', '--x1', '100', '--y1', '200', '--x2', '400', '--y2', '500', '--human', '--json']);
  assert.equal(dragRes.ok, true);
  assert.equal(recorded[0].command, 'swipe');
  assert.equal(recorded[0].params.holdStartMs, 150);
  assert.equal(recorded[0].params.holdEndMs, 100);
  assert.equal(recorded[0].params.human, true);

  await runCliCmd(['type', '--target', 'macbook-pro', '--text', 'hi mac', '--human', '--json']);
  assert.equal(recorded[1].command, 'type');
  assert.equal(recorded[1].params.human, true);

  await runCliCmd(['pinch', '--target', 'macos', '--x', '500', '--y', '400', '--scale', '1.5', '--human', '--json']);
  assert.equal(recorded[2].command, 'pinch');
  assert.equal(recorded[2].params.human, true);

  await runCliCmd(['combo', '--target', 'macos', '--steps', '[{"type":"type","text":"ok","human":true},{"type":"wait","durationMs":10}]', '--repeat', '2', '--json']);
  assert.equal(recorded[3].command, 'combo');
  assert.equal(recorded[3].params.repeat, 2);
  assert.equal(recorded[3].params.steps[0].type, 'type');
});

test('authenticates browser platform session and routes screenshot, browser subcommands, and gated eval', async (t) => {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'omnipilot-browser-e2e-'));
  const stateDir = path.join(workDir, '.state');
  t.after(async () => {
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const daemon = await startDaemonInstance({
    host: '127.0.0.1',
    port: 0,
    stateDir,
    heartbeatIntervalMs: 0,
  });
  t.after(async () => {
    await daemon.stop('test_cleanup');
  });

  const fakePng = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360606060000000050001a5f645400000000049454e44ae426082',
    'hex',
  );
  const recorded = [];
  let evalAllowed = false;

  const browserClient = await connectMockClient(daemon.smartUrl, {
    deviceId: 'chrome-ext-1',
    deviceName: 'Chrome (Linux)',
    platform: 'browser',
    osVersion: 'Linux',
    sdkInt: null,
    capabilities: ['screenshot', 'ui_tree', 'click', 'type', 'key', 'browser', 'windows', 'clipboard'],
    handler: async ({ msg, sendText, sendBinary }) => {
      recorded.push({ command: msg.command, params: msg.params });

      if (msg.command === 'screenshot') {
        const sha256 = crypto.createHash('sha256').update(fakePng).digest('hex');
        sendBinary(
          { id: msg.id, kind: 'screenshot', mime: 'image/png', chunkIndex: 0, totalChunks: 1, sha256 },
          fakePng,
        );
        sendText({
          type: 'cmd_response',
          id: msg.id,
          ok: true,
          data: {
            timestamp: '2026-11-29T09:00:00.000Z',
            screen: { width: 1280, height: 720, densityDpi: 96, rotation: 0 },
            activePackage: 'https://example.com',
            activeWindow: 'Example Domain',
            captureMethod: 'browser',
            hasBinary: true,
            totalChunks: 1,
            sha256,
            elements: [
              {
                index: 0,
                text: 'More information...',
                contentDesc: '',
                resourceId: 'a',
                className: 'a',
                bounds: { left: 10, top: 20, right: 180, bottom: 45 },
                center: { x: 95, y: 32 },
                clickable: true,
                longClickable: true,
                editable: false,
                scrollable: false,
                checkable: false,
                checked: false,
                focused: false,
                enabled: true,
              },
            ],
          },
        });
        return;
      }

      if (msg.command === 'browser') {
        if (msg.params.action === 'tabs') {
          sendText({
            type: 'cmd_response',
            id: msg.id,
            ok: true,
            data: {
              tabs: [{ id: 101, windowId: 1, index: 0, title: 'Example Domain', url: 'https://example.com', active: true }],
              activeTabId: 101,
              windowCount: 1,
            },
          });
          return;
        }
        if (msg.params.action === 'new-tab') {
          sendText({
            type: 'cmd_response',
            id: msg.id,
            ok: true,
            data: { tab: { id: 102, windowId: 1, url: msg.params.url || 'chrome://newtab', active: true } },
          });
          return;
        }
        if (msg.params.action === 'eval') {
          if (!evalAllowed) {
            sendText({
              type: 'cmd_response',
              id: msg.id,
              ok: false,
              error: { code: ERROR_CODES.ERR_USER_DENIED, message: 'Eval disabled.' },
            });
            return;
          }
          sendText({
            type: 'cmd_response',
            id: msg.id,
            ok: true,
            data: { tabId: msg.params.tabId ?? 101, result: 'Example Domain' },
          });
          return;
        }
        sendText({
          type: 'cmd_response',
          id: msg.id,
          ok: true,
          data: { tabId: msg.params.tabId ?? 101, closedTabId: msg.params.tabId ?? 101 },
        });
        return;
      }

      sendText({
        type: 'cmd_response',
        id: msg.id,
        ok: true,
        data: { platform: 'browser', command: msg.command },
      });
    },
  });
  t.after(() => browserClient.close());

  const runCliCmd = async (args) => {
    const { stdout } = await execFileAsync(process.execPath, [CLI_BIN, ...args], {
      cwd: workDir,
      env: { ...process.env, OMNIPILOT_HOME: stateDir },
    });
    return JSON.parse(stdout);
  };

  const devicesRes = await runCliCmd(['devices', '--json']);
  assert.equal(devicesRes.devices[0].platform, 'browser');

  const shotRes = await runCliCmd(['screenshot', '--target', 'browser', '--method', 'browser', '--json']);
  assert.equal(shotRes.ok, true);
  assert.equal(shotRes.capture_method, 'browser');
  assert.equal(shotRes.element_count, 1);

  const tabsRes = await runCliCmd(['browser', 'tabs', '--target', 'browser', '--json']);
  assert.equal(tabsRes.tabs[0].id, 101);

  const newTabRes = await runCliCmd(['browser', 'new-tab', '--target', 'browser', '--url', 'https://example.org', '--json']);
  assert.equal(newTabRes.tab.id, 102);

  await runCliCmd(['browser', 'reload', '--target', 'browser', '--tab-id', '101', '--json']);
  await runCliCmd(['browser', 'back', '--target', 'browser', '--tab-id', '101', '--json']);
  await runCliCmd(['browser', 'forward', '--target', 'browser', '--tab-id', '101', '--json']);
  await runCliCmd(['browser', 'close-tab', '--target', 'browser', '--tab-id', '102', '--json']);

  await assert.rejects(
    () => execFileAsync(process.execPath, [CLI_BIN, 'browser', 'eval', '--target', 'browser', '--script', 'document.title', '--json'], {
      cwd: workDir,
      env: { ...process.env, OMNIPILOT_HOME: stateDir },
    }),
    (err) => JSON.parse(err.stdout).error.code === ERROR_CODES.ERR_USER_DENIED,
  );

  evalAllowed = true;
  const evalOk = await runCliCmd(['browser', 'eval', '--target', 'browser', '--tab-id', '101', '--script', 'document.title', '--json']);
  assert.equal(evalOk.result, 'Example Domain');

  assert.equal(recorded.some((r) => r.command === 'browser' && r.params.action === 'tabs'), true);
  assert.equal(recorded.some((r) => r.command === 'browser' && r.params.action === 'eval' && r.params.tabId === 101), true);
});
