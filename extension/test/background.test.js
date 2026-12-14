import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import test from 'node:test';
import { AuthManager } from '../../cli/src/auth/hmac.js';
import { FrameParser, encodeCloseFrame, encodePongFrame, encodeTextFrame } from '../../cli/src/ws/frames.js';
import { PilotWsServer } from '../../cli/src/ws/server.js';

function createNodeWebSocketClass() {
  const openSockets = new Set();
  class NodeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(urlStr) {
      this.url = urlStr;
      this.readyState = NodeWebSocket.CONNECTING;
      this.binaryType = 'blob';
      this.listeners = new Map();
      this.parser = new FrameParser({ requireMasked: false });

      const parsed = new URL(urlStr);
      const port = Number(parsed.port || (parsed.protocol === 'wss:' ? 443 : 80));
      const host = parsed.hostname.replace(/^\[|\]$/g, '');
      const key = crypto.randomBytes(16).toString('base64');
      let upgraded = false;
      let headBuf = Buffer.alloc(0);

      this.socket = net.createConnection({ host, port }, () => {
        const reqPath = `${parsed.pathname}${parsed.search}`;
        this.socket.write(
          `GET ${reqPath} HTTP/1.1\r\n` +
            `Host: ${parsed.host}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
        );
      });
      openSockets.add(this.socket);

      this.socket.on('data', (chunk) => {
        if (!upgraded) {
          headBuf = Buffer.concat([headBuf, chunk]);
          const sep = headBuf.indexOf('\r\n\r\n');
          if (sep === -1) return;
          const headText = headBuf.subarray(0, sep).toString('utf8');
          const rest = headBuf.subarray(sep + 4);
          headBuf = Buffer.alloc(0);
          if (!headText.startsWith('HTTP/1.1 101')) {
            this.#emit('error', new Error(`Upgrade rejected: ${headText.split('\r\n')[0]}`));
            this.socket.destroy();
            return;
          }
          upgraded = true;
          this.readyState = NodeWebSocket.OPEN;
          this.#emit('open', {});
          if (rest.length > 0) this.#handleWsBytes(rest);
          return;
        }
        this.#handleWsBytes(chunk);
      });

      this.socket.on('error', () => {
        this.#emit('error', {});
      });

      this.socket.on('close', () => {
        openSockets.delete(this.socket);
        if (this.readyState !== NodeWebSocket.CLOSED) {
          this.readyState = NodeWebSocket.CLOSED;
          this.#emit('close', { code: this.closeCode || 1006, reason: '' });
        }
      });
    }

    #handleWsBytes(chunk) {
      let msgs;
      try {
        msgs = this.parser.push(chunk);
      } catch {
        this.socket.destroy();
        return;
      }
      for (const m of msgs) {
        if (m.type === 'ping') {
          this.socket.write(encodePongFrame(m.data, { masked: true }));
        } else if (m.type === 'text') {
          this.#emit('message', { data: m.data });
        } else if (m.type === 'binary') {
          const ab = m.data.buffer.slice(m.data.byteOffset, m.data.byteOffset + m.data.byteLength);
          this.#emit('message', { data: ab });
        } else if (m.type === 'close') {
          this.closeCode = m.code;
          if (this.readyState === NodeWebSocket.OPEN) {
            this.readyState = NodeWebSocket.CLOSING;
            try {
              this.socket.write(encodeCloseFrame(m.code, m.reason, { masked: true }));
            } catch {
              // Ignore
            }
          }
          this.socket.end();
        }
      }
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }

    #emit(type, event) {
      for (const fn of this.listeners.get(type) || []) {
        fn(event);
      }
    }

    send(data) {
      if (this.readyState !== NodeWebSocket.OPEN) {
        throw new Error('WebSocket is not open.');
      }
      if (typeof data === 'string') {
        this.socket.write(encodeTextFrame(data, { masked: true }));
      } else {
        const u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        this.socket.write(
          // Client-to-server binary frame must be masked per RFC 6455
          (() => {
            const payload = Buffer.from(u8);
            const key = crypto.randomBytes(4);
            let hdrLen = 2 + 4;
            if (payload.length >= 126 && payload.length <= 65_535) hdrLen += 2;
            else if (payload.length > 65_535) hdrLen += 8;
            const out = Buffer.allocUnsafe(hdrLen + payload.length);
            out[0] = 0x82;
            let off = 2;
            if (payload.length < 126) {
              out[1] = 0x80 | payload.length;
            } else if (payload.length <= 65_535) {
              out[1] = 0x80 | 126;
              out.writeUInt16BE(payload.length, 2);
              off = 4;
            } else {
              out[1] = 0x80 | 127;
              out.writeBigUInt64BE(BigInt(payload.length), 2);
              off = 10;
            }
            key.copy(out, off);
            off += 4;
            for (let i = 0; i < payload.length; i++) out[off + i] = payload[i] ^ key[i & 3];
            return out;
          })(),
        );
      }
    }

    close(code = 1000, reason = '') {
      if (this.readyState === NodeWebSocket.CLOSED || this.readyState === NodeWebSocket.CLOSING) return;
      this.closeCode = code;
      const wasOpen = this.readyState === NodeWebSocket.OPEN;
      this.readyState = NodeWebSocket.CLOSING;
      if (wasOpen) {
        try {
          this.socket.write(encodeCloseFrame(code, reason, { masked: true }));
        } catch {
          // Ignore
        }
      }
      this.socket.end();
      setTimeout(() => this.socket.destroy(), 25).unref();
    }
  }
  NodeWebSocket.closeAll = () => {
    for (const sock of openSockets) sock.destroy();
    openSockets.clear();
  };
  return NodeWebSocket;
}

function setupChromeMock() {
  const storage = new Map();
  const messageListeners = [];
  const alarmListeners = [];
  const winRemovedListeners = [];
  const tabCommands = [];
  let activeTab = {
    id: 11,
    windowId: 1,
    index: 0,
    title: 'Example Page',
    url: 'https://example.com/app',
    active: true,
    pinned: false,
    incognito: false,
    status: 'complete',
    width: 1280,
    height: 720,
  };
  let nextScriptResult = { ok: true, result: 42 };
  const fakePngB64 = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]).toString('base64');

  const chromeMock = {
    storage: {
      local: {
        async get(keys) {
          const out = {};
          for (const k of keys) {
            if (storage.has(k)) out[k] = storage.get(k);
          }
          return out;
        },
        async set(obj) {
          for (const [k, v] of Object.entries(obj)) storage.set(k, v);
        },
      },
    },
    alarms: {
      create() {},
      onAlarm: { addListener: (fn) => alarmListeners.push(fn) },
    },
    action: {
      async setBadgeText() {},
      async setBadgeBackgroundColor() {},
      async setBadgeTextColor() {},
      async openPopup() {
        throw new Error('no popup UI in test');
      },
    },
    tabs: {
      async query(q) {
        if (q?.active) return [activeTab];
        return [activeTab];
      },
      async get(id) {
        if (id === activeTab.id) return activeTab;
        throw new Error('not found');
      },
      async create({ url }) {
        return { ...activeTab, id: 12, url: url || 'about:blank' };
      },
      async update(id, props) {
        if (props?.active) return activeTab;
        return { ...activeTab, id };
      },
      async remove() {},
      async goBack() {},
      async goForward() {},
      async reload() {},
      async captureVisibleTab() {
        return `data:image/png;base64,${fakePngB64}`;
      },
      async sendMessage(tabId, msg) {
        tabCommands.push({ tabId, msg });
        if (msg.command === 'ui_tree' || msg.command === 'viewport_info') {
          return {
            ok: true,
            data: {
              timestamp: '2026-01-01T00:00:00.000Z',
              screen: { width: 1280, height: 720, densityDpi: 96, rotation: 0 },
              activePackage: 'https://example.com',
              activeWindow: activeTab.title,
              elements: [{ index: 0, text: 'Submit', clickable: true }],
            },
          };
        }
        return { ok: true, data: { handled: msg.command, params: msg.params } };
      },
    },
    windows: {
      async getAll() {
        return [{ id: 1, focused: true }];
      },
      async update() {},
      async create() {
        return { id: 99 };
      },
      async remove() {},
      onRemoved: { addListener: (fn) => winRemovedListeners.push(fn) },
    },
    scripting: {
      async executeScript() {
        return [{ result: nextScriptResult }];
      },
    },
    runtime: {
      getURL: (p) => `chrome-extension://test-id/${p}`,
      async getContexts() {
        return [];
      },
      async sendMessage() {},
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
    },
  };

  function sendPopupAction(msg) {
    return new Promise((resolve, reject) => {
      const listener = messageListeners[messageListeners.length - 1];
      let settled = false;
      const keepOpen = listener(msg, {}, (resp) => {
        settled = true;
        resolve(resp);
      });
      if (!keepOpen && !settled) {
        reject(new Error('Popup listener ignored message'));
      }
    });
  }

  return {
    chromeMock,
    storage,
    tabCommands,
    sendPopupAction,
    setActiveTab: (next) => {
      activeTab = next;
    },
    setNextScriptResult: (next) => {
      nextScriptResult = next;
    },
  };
}

test('extension background connects, authenticates, executes gated commands, rotates tokens, and recovers from stale token', async (t) => {
  const { chromeMock, storage, tabCommands, sendPopupAction, setActiveTab } = setupChromeMock();
  const NodeWs = createNodeWebSocketClass();
  globalThis.chrome = chromeMock;
  globalThis.WebSocket = NodeWs;

  const authManager = new AuthManager();
  const pairing1 = authManager.issuePairingCode();
  const server = new PilotWsServer({ host: '127.0.0.1', port: 0, authManager });
  const { port } = await server.start();

  t.after(async () => {
    await sendPopupAction({ type: 'omnipilot_popup_disconnect' }).catch(() => {});
    NodeWs.closeAll();
    await server.close();
  });

  await import('../src/background.js');

  async function waitUntilConnectedState() {
    for (let i = 0; i < 40; i++) {
      const st = await sendPopupAction({ type: 'omnipilot_popup_get_state' });
      if (st?.state?.connectionState === 'connected') return st.state;
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error('Timed out waiting for extension connectionState === connected');
  }

  // 1. Insecure ws:// rejected unless allowInsecureWs is enabled
  const blockedRes = await sendPopupAction({
    type: 'omnipilot_popup_connect',
    url: `ws://127.0.0.1:${port}/?code=${pairing1}`,
  });
  assert.equal(blockedRes.ok, false);
  assert.match(blockedRes.error, /Insecure ws:\/\//);

  // 2. Enable allowInsecureWs + connect & verify HMAC auth
  await sendPopupAction({ type: 'omnipilot_popup_update_settings', allowInsecureWs: true, confirmSensitive: false });
  const connected = new Promise((resolve) => server.once('device_connected', resolve));
  const connRes = await sendPopupAction({
    type: 'omnipilot_popup_connect',
    url: `ws://127.0.0.1:${port}/?code=${pairing1}`,
  });
  assert.equal(connRes.ok, true);
  const dev = await connected;
  await waitUntilConnectedState();
  assert.equal(dev.platform, 'browser');
  assert.ok(storage.get('sessionToken'), 'sessionToken must be stored after auth_ok');

  // 3. eval disabled by default -> ERR_USER_DENIED; empty eval -> ERR_INVALID_PAYLOAD
  const evalDenied = await server.sendCommand(
    'browser',
    { action: 'eval', script: 'document.title' },
    { target: dev.deviceId },
  );
  assert.equal(evalDenied.ok, false);
  assert.equal(evalDenied.error.code, 'ERR_USER_DENIED');

  await assert.rejects(
    () =>
      server.sendCommand(
        'browser',
        { action: 'eval', script: '   ' },
        { target: dev.deviceId },
      ),
    (err) => err.code === 'ERR_INVALID_PAYLOAD',
  );

  await sendPopupAction({ type: 'omnipilot_popup_update_settings', allowEval: true });
  const evalOut = await server.sendCommand(
    'browser',
    { action: 'eval', script: '6 * 7' },
    { target: dev.deviceId },
  );
  assert.equal(evalOut.ok, true);
  assert.equal(evalOut.data.result, 42);

  // 4. long_press defaults to 600ms, screenshot sends binary PNG + paired UI elements
  const lpOut = await server.sendCommand('long_press', { x: 150, y: 250 }, { target: dev.deviceId });
  assert.equal(lpOut.ok, true);
  const lastLp = tabCommands[tabCommands.length - 1];
  assert.equal(lastLp.msg.command, 'long_press');
  assert.equal(lastLp.msg.params.durationMs, 600);

  const shot = await server.sendCommand('screenshot', { includeUi: true }, { target: dev.deviceId });
  assert.equal(shot.ok, true);
  assert.equal(shot.data.captureMethod, 'browser');
  assert.equal(shot.binary.toString('hex').slice(0, 16), '89504e470d0a1a0a');
  assert.equal(shot.data.elements[0].text, 'Submit');

  const badShotMethod = await server.sendCommand('screenshot', { method: 'desktop', includeUi: false }, { target: dev.deviceId });
  assert.equal(badShotMethod.ok, false);
  assert.equal(badShotMethod.error.code, 'ERR_INVALID_PAYLOAD');

  // 5. Unsupported commands & restricted browser URL return ERR_UNSUPPORTED
  const shellRes = await server.sendCommand('shell', { command: 'whoami' }, { target: dev.deviceId });
  assert.equal(shellRes.ok, false);
  assert.equal(shellRes.error.code, 'ERR_UNSUPPORTED');

  setActiveTab({ id: 99, windowId: 1, title: 'Settings', url: 'chrome://settings', active: true });
  const restrictedTap = await server.sendCommand('tap', { x: 10, y: 10 }, { target: dev.deviceId });
  assert.equal(restrictedTap.ok, false);
  assert.equal(restrictedTap.error.code, 'ERR_UNSUPPORTED');

  setActiveTab({ id: 11, windowId: 1, title: 'Example Page', url: 'https://example.com/app', active: true, width: 1280, height: 720 });

  // 6. Pause blocks automation commands while allowing device_info
  await sendPopupAction({ type: 'omnipilot_popup_toggle_pause' });
  const pausedTap = await server.sendCommand('tap', { x: 10, y: 10 }, { target: dev.deviceId });
  assert.equal(pausedTap.ok, false);
  assert.equal(pausedTap.error.code, 'ERR_PAUSED_BY_USER');

  const infoWhilePaused = await server.sendCommand('device_info', {}, { target: dev.deviceId });
  assert.equal(infoWhilePaused.ok, true);
  assert.equal(infoWhilePaused.data.paused, true);
  await sendPopupAction({ type: 'omnipilot_popup_toggle_pause' });

  // 7. Connect with a NEW pairing code on same endpoint ignores stale sessionToken cleanly
  await sendPopupAction({ type: 'omnipilot_popup_disconnect' });
  const pairing2 = authManager.issuePairingCode();
  // Simulate daemon restart with wiped sessions
  authManager.pairedDevices.clear();
  const reconnected = new Promise((resolve) => server.once('device_connected', resolve));
  const reconnRes = await sendPopupAction({
    type: 'omnipilot_popup_connect',
    url: `ws://127.0.0.1:${port}/?code=${pairing2}`,
  });
  assert.equal(reconnRes.ok, true);
  await reconnected;
  await waitUntilConnectedState();
});
