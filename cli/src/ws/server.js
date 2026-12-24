import crypto from 'node:crypto';
import EventEmitter from 'node:events';
import http from 'node:http';
import {
  AUTH_TIMEOUT_MS,
  BINARY_CHUNK_SIZE,
  DEFAULT_HOST,
  DEFAULT_PORT,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEAT_TIMEOUT_MS,
  MAX_WS_PAYLOAD_BYTES,
} from '../config.js';
import { AuthManager } from '../auth/hmac.js';
import {
  ActionIdCache,
  ObserveCache,
  compactElements,
  computeObservationHash,
} from '../protocol/observe-utils.js';
import {
  ERROR_CODES,
  ProtocolError,
  WS_MESSAGE_TYPES,
  decodeBinaryFrame,
  encodeBinaryFrame as encodeProtoBinaryFrame,
  validateCommandParams,
  validateWsMessage,
} from '../protocol/schema.js';
import {
  FrameParser,
  WsFrameError,
  encodeBinaryFrame as encodeWsBinaryFrame,
  encodeCloseFrame,
  encodePongFrame,
  encodePingFrame,
  encodeTextFrame,
} from './frames.js';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

export class PilotWsServer extends EventEmitter {
  constructor({
    host = DEFAULT_HOST,
    port = DEFAULT_PORT,
    authManager = new AuthManager(),
    authTimeoutMs = AUTH_TIMEOUT_MS,
    heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
    heartbeatTimeoutMs = HEARTBEAT_TIMEOUT_MS,
    maxPayloadBytes = MAX_WS_PAYLOAD_BYTES,
    maxDevices = 32,
    onActivity = null,
  } = {}) {
    super();
    this.host = host;
    this.port = port;
    this.authManager = authManager;
    this.authTimeoutMs = authTimeoutMs;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.heartbeatTimeoutMs = heartbeatTimeoutMs;
    this.maxPayloadBytes = maxPayloadBytes;
    this.maxDevices = maxDevices;
    this.onActivity = onActivity;

    this.httpServer = null;
    this.activeSessions = new Map();
    this.sessions = new Set();
    this.pendingCommands = new Map();
    this.observeCache = new ObserveCache();
    this.actionIdCache = new ActionIdCache();
    this.actionHistory = [];
    this.maxHistoryEntries = 200;
    this.heartbeatTimer = null;
  }

  recordHistoryEvent(event) {
    if (!event || typeof event.action !== 'string') return;
    if (event.action === 'device_info' || event.action === 'action_status') return;
    this.actionHistory.push({
      ts: new Date().toISOString(),
      deviceId: event.deviceId || null,
      action: event.action,
      params: event.params || {},
      ok: Boolean(event.ok),
    });
    while (this.actionHistory.length > this.maxHistoryEntries) {
      this.actionHistory.shift();
    }
  }

  getActionHistory({ limit = 50, clear = false } = {}) {
    const safeLimit = Math.max(1, Math.min(this.maxHistoryEntries, Number(limit) || 50));
    const slice = this.actionHistory.slice(-safeLimit);
    if (clear) this.actionHistory = [];
    return slice;
  }

  waitForObserveUpdate(target = null, prevHash = null, timeoutMs = 5000) {
    const dev = this.getConnectedDevice(target);
    const current = dev ? this.observeCache.latest(dev.deviceId) : null;
    if (current && prevHash && current.hash && current.hash !== prevHash) {
      return Promise.resolve({ changed: true, snapshot: current });
    }
    return new Promise((resolve) => {
      let done = false;
      const onUpdate = (payload) => {
        if (done) return;
        if (dev && payload.deviceId !== dev.deviceId) return;
        if (!prevHash || payload.snapshot?.hash !== prevHash) {
          done = true;
          clearTimeout(timer);
          this.off('observe_update', onUpdate);
          resolve({ changed: true, snapshot: payload.snapshot });
        }
      };
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        this.off('observe_update', onUpdate);
        resolve({ changed: false, snapshot: dev ? this.observeCache.latest(dev.deviceId) : null });
      }, Math.max(50, Math.min(30_000, timeoutMs)));
      timer.unref?.();
      this.on('observe_update', onUpdate);
    });
  }

  getActionStatus(actionId) {
    if (!actionId) {
      return { actionId: null, status: 'unknown' };
    }
    const cached = this.actionIdCache.get(actionId);
    if (!cached) {
      return { actionId, status: 'unknown' };
    }
    return {
      actionId: cached.actionId,
      status: cached.status,
      result: cached.result,
      error: cached.error,
      timestamp: cached.timestamp,
    };
  }

  getLatestObservation(target = null) {
    const dev = this.getConnectedDevice(target);
    if (!dev) return null;
    return this.observeCache.latest(dev.deviceId);
  }

  clearObserveCache(target = null) {
    if (!target) {
      this.observeCache.clear();
      return;
    }
    const dev = this.getConnectedDevice(target);
    if (dev) this.observeCache.clear(dev.deviceId);
  }

  recordObservation(deviceId, snapshot) {
    if (!deviceId || !snapshot) return;
    this.observeCache.record(deviceId, snapshot);
    this.emit('observe_update', { deviceId, snapshot });
  }

  async start() {
    if (this.httpServer) return this.address();

    this.httpServer = http.createServer((req, res) => {
      let pathname;
      try {
        pathname = new URL(req.url || '/', 'http://localhost').pathname;
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Invalid request URL.' }));
        return;
      }
      if (pathname === '/health') {
        const devices = this.getConnectedDevices();
        const body = JSON.stringify({
          ok: true,
          service: 'omnipilot',
          connected: devices.length > 0,
          deviceCount: devices.length,
        });
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        });
        res.end(body);
        return;
      }
      res.writeHead(426, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'WebSocket upgrade required.' }));
    });

    this.httpServer.on('upgrade', (req, socket, head) => {
      this.#handleUpgrade(req, socket, head);
    });

    await new Promise((resolve, reject) => {
      const onErr = (err) => {
        this.httpServer.off('listening', onListen);
        reject(err);
      };
      const onListen = () => {
        this.httpServer.off('error', onErr);
        resolve();
      };
      this.httpServer.once('error', onErr);
      this.httpServer.once('listening', onListen);
      this.httpServer.listen(this.port, this.host);
    });

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => this.#tickHeartbeat(), this.heartbeatIntervalMs);
      this.heartbeatTimer.unref?.();
    }

    return this.address();
  }

  address() {
    if (!this.httpServer) return null;
    return this.httpServer.address();
  }

  #formatDeviceInfo(session) {
    return {
      deviceId: session.deviceId,
      deviceName: session.deviceName,
      platform: session.platform,
      osVersion: session.osVersion || null,
      arch: session.arch || null,
      sdkInt: session.sdkInt,
      appVersion: session.appVersion || null,
      capabilities: session.capabilities || [],
      connectedAt: session.connectedAt,
      lastPongAt: session.lastPongAt,
      latencyMs: session.latencyMs,
      status: session.lastStatus || null,
    };
  }

  getConnectedDevices() {
    const out = [];
    for (const session of this.activeSessions.values()) {
      if (session.authenticated && !session.closed && !session.socket.destroyed) {
        out.push(this.#formatDeviceInfo(session));
      }
    }
    return out;
  }

  getConnectedDevice(target = null) {
    if (!target) {
      const devices = this.getConnectedDevices();
      return devices.length > 0 ? devices[0] : null;
    }
    const resolved = this.#resolveTargetSession(target);
    return resolved.ok ? this.#formatDeviceInfo(resolved.session) : null;
  }

  #resolveTargetSession(target) {
    const live = Array.from(this.activeSessions.values()).filter(
      (s) => s.authenticated && !s.closed && !s.socket.destroyed,
    );
    if (live.length === 0) {
      return {
        ok: false,
        error: {
          code: ERROR_CODES.ERR_DEVICE_OFFLINE,
          message: 'No device is currently connected to the OmniPilot server.',
        },
      };
    }

    const trimmed = typeof target === 'string' ? target.trim() : '';
    if (!trimmed) {
      if (live.length === 1) {
        return { ok: true, session: live[0] };
      }
      const list = live.map((s) => `${s.deviceId} (${s.platform}: ${s.deviceName})`).join(', ');
      return {
        ok: false,
        error: {
          code: ERROR_CODES.ERR_AMBIGUOUS_TARGET,
          message: `Multiple devices connected (${list}). Pass --target <deviceId|platform|name>.`,
        },
      };
    }

    // 1. Exact deviceId
    const exactId = live.find((s) => s.deviceId === trimmed);
    if (exactId) return { ok: true, session: exactId };

    const lower = trimmed.toLowerCase();

    // 2. Exact platform match (android, windows, linux, macos, browser)
    const byPlatform = live.filter((s) => (s.platform || '').toLowerCase() === lower);
    if (byPlatform.length === 1) return { ok: true, session: byPlatform[0] };
    if (byPlatform.length > 1) {
      const list = byPlatform.map((s) => `${s.deviceId} (${s.deviceName})`).join(', ');
      return {
        ok: false,
        error: {
          code: ERROR_CODES.ERR_AMBIGUOUS_TARGET,
          message: `Multiple "${lower}" devices connected: ${list}. Specify --target <deviceId>.`,
        },
      };
    }

    // 3. Unique deviceId prefix or case-insensitive deviceName substring
    const byPrefixOrName = live.filter(
      (s) => s.deviceId.toLowerCase().startsWith(lower) || (s.deviceName || '').toLowerCase().includes(lower),
    );
    if (byPrefixOrName.length === 1) return { ok: true, session: byPrefixOrName[0] };
    if (byPrefixOrName.length > 1) {
      const list = byPrefixOrName.map((s) => `${s.deviceId} (${s.platform}: ${s.deviceName})`).join(', ');
      return {
        ok: false,
        error: {
          code: ERROR_CODES.ERR_AMBIGUOUS_TARGET,
          message: `Target "${trimmed}" matched multiple devices: ${list}. Specify --target <deviceId>.`,
        },
      };
    }

    const available = live.map((s) => `${s.deviceId} (${s.platform}: ${s.deviceName})`).join(', ');
    return {
      ok: false,
      error: {
        code: ERROR_CODES.ERR_TARGET_NOT_FOUND,
        message: `Target "${trimmed}" not found. Connected: ${available}`,
      },
    };
  }

  async close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    this.#failAllPending(ERROR_CODES.ERR_DEVICE_OFFLINE, 'Server shutting down.');

    for (const session of Array.from(this.sessions)) {
      this.#closeSession(session, 1001, 'Server shutting down', { immediateDestroy: true });
    }
    this.activeSessions.clear();

    if (this.httpServer) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise((resolve) => {
        const forceTimer = setTimeout(() => resolve(), 500);
        forceTimer.unref?.();
        srv.close(() => {
          clearTimeout(forceTimer);
          resolve();
        });
        srv.closeIdleConnections?.();
        srv.closeAllConnections?.();
      });
    }
  }

  /**
   * Sends a validated RPC command to the selected (or sole) connected device.
   */
  async sendCommand(command, params = {}, options = {}) {
    validateCommandParams(command, params);

    const actionId = options.actionId || params.actionId || null;
    if (actionId) {
      const cached = this.actionIdCache.get(actionId);
      if (cached) {
        return {
          ok: cached.status === 'executed',
          data: cached.result ? { ...cached.result, deduplicated: true, actionId } : { deduplicated: true, actionId },
          error: cached.error ?? null,
          deduplicated: true,
        };
      }
    }

    const resolved = this.#resolveTargetSession(options.target);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }
    const session = resolved.session;

    const id = crypto.randomUUID();
    const timeoutMs = Number.isInteger(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15_000;
    const binaryPayload = options.binaryPayload ? Buffer.from(options.binaryPayload) : null;

    const resultPromise = new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(id);
        resolve({
          ok: false,
          error: {
            code: ERROR_CODES.ERR_TIMEOUT,
            message: `Command "${command}" timed out after ${timeoutMs}ms.`,
          },
        });
      }, timeoutMs);
      timer.unref?.();

      this.pendingCommands.set(id, {
        id,
        command,
        actionId,
        session,
        resolve: (res) => {
          if (actionId) {
            this.actionIdCache.set(actionId, {
              status: res.ok ? 'executed' : 'failed',
              result: res.ok ? (res.data ?? null) : null,
              error: res.ok ? null : (res.error ?? null),
            });
          }
          this.recordHistoryEvent({
            deviceId: session.deviceId,
            action: command,
            params,
            ok: res.ok,
          });
          if (res.ok && (command === 'observe' || command === 'ui_tree') && Array.isArray(res.data?.elements)) {
            const compacted = compactElements(res.data.elements, {
              compact: command === 'observe' ? (params.compact !== false) : false,
              interactiveOnly: Boolean(params.interactiveOnly),
              maxElements: params.maxElements || 200,
            });
            const hash = res.data.hash || computeObservationHash({
              activePackage: res.data.activePackage,
              activeWindow: res.data.activeWindow,
              elements: compacted.elements,
            });
            this.observeCache.record(session.deviceId, {
              timestamp: res.data.timestamp || new Date().toISOString(),
              screen: res.data.screen || null,
              activePackage: res.data.activePackage || null,
              activeWindow: res.data.activeWindow || null,
              elements: compacted.elements,
              refMap: compacted.refMap,
              hash,
            });
          }
          resolve(res);
        },
        timer,
        response: null,
        chunks: new Map(),
        binaryMeta: null,
      });
    });

    try {
      if (binaryPayload !== null) {
        const sha256 = crypto.createHash('sha256').update(binaryPayload).digest('hex');
        const totalChunks = Math.max(1, Math.ceil(binaryPayload.length / BINARY_CHUNK_SIZE));
        for (let i = 0; i < totalChunks; i++) {
          const start = i * BINARY_CHUNK_SIZE;
          const end = Math.min(binaryPayload.length, start + BINARY_CHUNK_SIZE);
          const slice = binaryPayload.subarray(start, end);
          const protoFrame = encodeProtoBinaryFrame(
            {
              id,
              kind: options.binaryKind || 'file_upload',
              mime: options.binaryMime || 'application/octet-stream',
              chunkIndex: i,
              totalChunks,
              sha256,
            },
            slice,
          );
          if (!this.#writeSocket(session, encodeWsBinaryFrame(protoFrame))) {
            throw new Error('Device socket closed or not writable.');
          }
        }
      }

      const requestMsg = {
        type: WS_MESSAGE_TYPES.CMD_REQUEST,
        id,
        command,
        params,
      };
      if (!this.#writeSocket(session, encodeTextFrame(JSON.stringify(requestMsg)))) {
        throw new Error('Device socket closed or not writable.');
      }
      this.onActivity?.();
    } catch (err) {
      const entry = this.pendingCommands.get(id);
      if (entry) {
        clearTimeout(entry.timer);
        this.pendingCommands.delete(id);
      }
      return {
        ok: false,
        error: {
          code: ERROR_CODES.ERR_DEVICE_OFFLINE,
          message: `Failed to write command to device socket: ${err.message}`,
        },
      };
    }

    return resultPromise;
  }

  #handleUpgrade(req, socket, head) {
    let url;
    try {
      url = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    if (url.pathname !== '/' && url.pathname !== '/ws') {
      socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return;
    }

    const upgrade = String(req.headers.upgrade || '').toLowerCase();
    const connection = String(req.headers.connection || '').toLowerCase();
    const version = String(req.headers['sec-websocket-version'] || '');
    const key = req.headers['sec-websocket-key'];

    if (
      upgrade !== 'websocket' ||
      !connection.split(',').some((token) => token.trim() === 'upgrade') ||
      version !== '13' ||
      typeof key !== 'string' ||
      Buffer.from(key, 'base64').length !== 16
    ) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }

    const accept = crypto.createHash('sha1').update(`${key}${WS_MAGIC_GUID}`).digest('base64');
    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${accept}`,
        '',
        '',
      ].join('\r\n'),
    );
    socket.setNoDelay?.(true);

    const session = {
      socket,
      parser: new FrameParser({ requireMasked: true, maxPayloadBytes: this.maxPayloadBytes }),
      authenticated: false,
      challenge: this.authManager.createChallenge(),
      authTimer: null,
      deviceId: null,
      deviceName: null,
      platform: null,
      osVersion: null,
      arch: null,
      sdkInt: null,
      appVersion: null,
      capabilities: [],
      connectedAt: null,
      lastPongAt: Date.now(),
      pingSentAt: null,
      latencyMs: null,
      lastStatus: null,
      closed: false,
    };
    this.sessions.add(session);

    session.authTimer = setTimeout(() => {
      if (!session.authenticated && !session.closed) {
        this.#sendAuthErrorAndClose(session, ERROR_CODES.ERR_AUTH_FAILED, 'Authentication challenge timed out.', 4001);
      }
    }, this.authTimeoutMs);
    session.authTimer.unref?.();

    this.#writeSocket(session, encodeTextFrame(JSON.stringify(session.challenge)));

    socket.on('data', (chunk) => this.#onSocketData(session, chunk));
    socket.on('end', () => {
      if (!session.socket.destroyed) session.socket.end();
      this.#cleanupSession(session);
    });
    socket.on('error', () => this.#cleanupSession(session));
    socket.on('close', () => this.#cleanupSession(session));

    if (head && head.length > 0) {
      this.#onSocketData(session, head);
    }
  }

  #writeSocket(session, data) {
    if (session.closed || session.socket.destroyed || !session.socket.writable) return false;
    try {
      session.socket.write(data);
      return true;
    } catch {
      return false;
    }
  }

  #onSocketData(session, chunk) {
    if (session.closed) return;
    let frames;
    try {
      frames = session.parser.push(chunk);
    } catch (err) {
      const code = err instanceof WsFrameError ? err.closeCode : 1002;
      this.#closeSession(session, code, err.message);
      return;
    }

    for (const frame of frames) {
      if (session.closed) break;
      this.#handleWsFrame(session, frame);
    }
  }

  #handleWsFrame(session, frame) {
    this.onActivity?.();

    switch (frame.type) {
      case 'ping':
        this.#writeSocket(session, encodePongFrame(frame.data));
        return;
      case 'pong': {
        const now = Date.now();
        session.lastPongAt = now;
        if (frame.data?.length === 8) {
          const sentTs = Number(frame.data.readBigUInt64BE(0));
          if (Number.isFinite(sentTs) && sentTs <= now) {
            session.latencyMs = Math.max(0, now - sentTs);
            session.pingSentAt = null;
            return;
          }
        }
        if (session.pingSentAt !== null) {
          session.latencyMs = Math.max(0, now - session.pingSentAt);
          session.pingSentAt = null;
        }
        return;
      }
      case 'close': {
        const replyCode = frame.code === 1005 ? 1000 : (frame.code || 1000);
        this.#closeSession(session, replyCode, frame.reason || '');
        return;
      }
      case 'binary':
        if (!session.authenticated) {
          this.#sendAuthErrorAndClose(session, ERROR_CODES.ERR_AUTH_FAILED, 'Authenticate before sending binary data.', 4001);
          return;
        }
        this.#handleBinaryFrame(session, frame.data);
        return;
      case 'text':
        this.#handleTextMessage(session, frame.data);
        return;
    }
  }

  #handleTextMessage(session, rawText) {
    let msg;
    try {
      msg = validateWsMessage(JSON.parse(rawText));
    } catch (err) {
      if (!session.authenticated) {
        this.#sendAuthErrorAndClose(session, ERROR_CODES.ERR_AUTH_FAILED, err.message, 4001);
      } else {
        this.emit('protocol_error', err);
      }
      return;
    }

    if (!session.authenticated) {
      if (msg.type !== WS_MESSAGE_TYPES.AUTH_RESPONSE) {
        this.#sendAuthErrorAndClose(session, ERROR_CODES.ERR_AUTH_FAILED, 'Expected auth_response first.', 4001);
        return;
      }
      this.#handleAuthResponse(session, msg);
      return;
    }

    switch (msg.type) {
      case WS_MESSAGE_TYPES.PING:
        this.#writeSocket(session, encodeTextFrame(JSON.stringify({ type: WS_MESSAGE_TYPES.PONG, ts: Date.now() })));
        break;
      case WS_MESSAGE_TYPES.PONG:
        session.lastPongAt = Date.now();
        break;
      case WS_MESSAGE_TYPES.DEVICE_STATUS:
        session.lastStatus = msg;
        if (Array.isArray(msg.capabilities)) {
          session.capabilities = msg.capabilities.filter((c) => typeof c === 'string');
        }
        this.emit('device_status', { deviceId: session.deviceId, status: msg });
        break;
      case WS_MESSAGE_TYPES.CMD_RESPONSE:
        this.#handleCmdResponse(session, msg);
        break;
      default:
        break;
    }
  }

  #handleAuthResponse(session, msg) {
    const result = this.authManager.verifyResponse(session.challenge, msg);
    if (!result.ok) {
      this.#sendAuthErrorAndClose(session, result.code, result.message, 4001);
      return;
    }

    const existing = this.activeSessions.get(msg.deviceId);
    if (existing && existing !== session && !existing.closed) {
      this.#closeSession(existing, 1000, 'Replaced by reconnect');
    } else if (!existing && this.activeSessions.size >= this.maxDevices) {
      this.#sendAuthErrorAndClose(
        session,
        ERROR_CODES.ERR_DEVICE_BUSY,
        `Maximum connected devices limit (${this.maxDevices}) reached.`,
        4003,
      );
      return;
    }

    if (session.authTimer) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }

    const inferredPlatform = typeof msg.platform === 'string'
      ? msg.platform.toLowerCase()
      : 'android';

    session.authenticated = true;
    session.deviceId = msg.deviceId;
    session.deviceName = typeof msg.deviceName === 'string' ? msg.deviceName : `${inferredPlatform} device`;
    session.platform = inferredPlatform;
    session.osVersion = typeof msg.osVersion === 'string' ? msg.osVersion : null;
    session.arch = typeof msg.arch === 'string' ? msg.arch : null;
    session.sdkInt = Number.isInteger(msg.sdkInt) ? msg.sdkInt : null;
    session.appVersion = typeof msg.appVersion === 'string' ? msg.appVersion : null;
    session.capabilities = Array.isArray(msg.capabilities)
      ? msg.capabilities.filter((c) => typeof c === 'string')
      : [];
    session.connectedAt = new Date().toISOString();
    session.lastPongAt = Date.now();
    this.activeSessions.set(msg.deviceId, session);

    this.#writeSocket(
      session,
      encodeTextFrame(
        JSON.stringify({
          type: WS_MESSAGE_TYPES.AUTH_OK,
          sessionToken: result.sessionToken,
        }),
      ),
    );
    this.emit('device_connected', this.#formatDeviceInfo(session));
  }

  #handleBinaryFrame(session, data) {
    let decoded;
    try {
      decoded = decodeBinaryFrame(data);
    } catch (err) {
      this.emit('protocol_error', err);
      return;
    }

    const { metadata, payload } = decoded;
    const entry = this.pendingCommands.get(metadata.id);
    if (!entry || entry.session !== session) return;

    const chunkIndex = metadata.chunkIndex ?? 0;
    const totalChunks = metadata.totalChunks ?? 1;
    if (
      !Number.isInteger(chunkIndex) ||
      chunkIndex < 0 ||
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > 100_000 ||
      chunkIndex >= totalChunks
    ) {
      this.emit(
        'protocol_error',
        new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid binary chunk indices: ${chunkIndex}/${totalChunks}`),
      );
      return;
    }

    if (entry.expectedTotalChunks !== undefined && entry.expectedTotalChunks !== totalChunks) {
      clearTimeout(entry.timer);
      this.pendingCommands.delete(metadata.id);
      const mismatchErr = new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `Inconsistent binary chunk count (${totalChunks} vs ${entry.expectedTotalChunks}) for command ${entry.command}.`,
      );
      this.emit('protocol_error', mismatchErr);
      entry.resolve({
        ok: false,
        error: {
          code: mismatchErr.code,
          message: mismatchErr.message,
        },
      });
      return;
    }
    entry.expectedTotalChunks = totalChunks;
    entry.chunks.set(chunkIndex, payload);
    entry.binaryMeta = metadata;
    this.#tryCompletePending(metadata.id);
  }

  #handleCmdResponse(session, msg) {
    const entry = this.pendingCommands.get(msg.id);
    if (!entry || entry.session !== session) return;
    entry.response = msg;
    this.#tryCompletePending(msg.id);
  }

  #tryCompletePending(id) {
    const entry = this.pendingCommands.get(id);
    if (!entry || !entry.response) return;

    const res = entry.response;
    const expectsBinary = Boolean(res.ok && res.data?.hasBinary);
    const expectedChunks = expectsBinary ? (res.data?.totalChunks ?? entry.binaryMeta?.totalChunks ?? 1) : 0;

    if (expectsBinary && (!Number.isInteger(expectedChunks) || expectedChunks < 1 || expectedChunks > 100_000)) {
      clearTimeout(entry.timer);
      this.pendingCommands.delete(id);
      entry.resolve({
        ok: false,
        error: {
          code: ERROR_CODES.ERR_INVALID_PAYLOAD,
          message: `Invalid totalChunks (${expectedChunks}) for command ${entry.command}.`,
        },
      });
      return;
    }

    if (expectsBinary) {
      for (let i = 0; i < expectedChunks; i++) {
        if (!entry.chunks.has(i)) return;
      }
    }

    clearTimeout(entry.timer);
    this.pendingCommands.delete(id);

    if (!expectsBinary) {
      entry.resolve({
        ok: res.ok,
        data: res.data ?? null,
        error: res.error ?? null,
      });
      return;
    }

    const ordered = [];
    for (let i = 0; i < expectedChunks; i++) {
      ordered.push(entry.chunks.get(i));
    }

    const binary = ordered.length === 1 ? ordered[0] : Buffer.concat(ordered);
    const expectedSha = res.data?.sha256 || entry.binaryMeta?.sha256;
    if (typeof expectedSha === 'string' && expectedSha.length === 64) {
      const actualSha = crypto.createHash('sha256').update(binary).digest('hex');
      if (actualSha !== expectedSha.toLowerCase()) {
        entry.resolve({
          ok: false,
          error: {
            code: ERROR_CODES.ERR_INTERNAL,
            message: 'Binary payload SHA-256 checksum mismatch.',
          },
        });
        return;
      }
    }

    entry.resolve({
      ok: true,
      data: res.data ?? null,
      error: null,
      binary,
      binaryMeta: entry.binaryMeta,
    });
  }

  #tickHeartbeat() {
    const now = Date.now();
    for (const session of Array.from(this.activeSessions.values())) {
      if (session.closed || !session.authenticated) continue;
      if (now - session.lastPongAt > this.heartbeatTimeoutMs) {
        this.#closeSession(session, 1001, 'Heartbeat timeout');
        continue;
      }
      session.pingSentAt = now;
      const payload = Buffer.allocUnsafe(8);
      payload.writeBigUInt64BE(BigInt(now), 0);
      this.#writeSocket(session, encodePingFrame(payload));
    }
  }

  #sendAuthErrorAndClose(session, code, message, wsCode) {
    this.#writeSocket(
      session,
      encodeTextFrame(
        JSON.stringify({
          type: WS_MESSAGE_TYPES.AUTH_ERROR,
          code,
          message,
        }),
      ),
    );
    this.#closeSession(session, wsCode, message);
  }

  #closeSession(session, code, reason, { immediateDestroy = false } = {}) {
    if (session.closed) {
      if (immediateDestroy && !session.socket.destroyed) {
        session.socket.destroy();
      }
      return;
    }
    session.closed = true;
    if (session.authTimer) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    if (!session.socket.destroyed) {
      try {
        session.socket.write(encodeCloseFrame(code, reason));
      } catch {
        // Ignore write-after-close
      }
      session.socket.end();
      if (immediateDestroy) {
        session.socket.destroy();
      } else {
        setTimeout(() => {
          if (!session.socket.destroyed) session.socket.destroy();
        }, 200).unref?.();
      }
    }
    this.#cleanupSession(session);
  }

  #cleanupSession(session) {
    session.closed = true;
    this.sessions.delete(session);
    if (session.authTimer) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    if (session.deviceId && this.activeSessions.get(session.deviceId) === session) {
      this.activeSessions.delete(session.deviceId);
      this.#failSessionPending(session, ERROR_CODES.ERR_DEVICE_OFFLINE, 'Device disconnected.');
      this.emit('device_disconnected', { deviceId: session.deviceId, platform: session.platform });
    }
  }

  #failSessionPending(session, code, message) {
    for (const [id, entry] of this.pendingCommands.entries()) {
      if (entry.session !== session) continue;
      clearTimeout(entry.timer);
      this.pendingCommands.delete(id);
      entry.resolve({
        ok: false,
        error: { code, message },
      });
    }
  }

  #failAllPending(code, message) {
    for (const [id, entry] of this.pendingCommands.entries()) {
      clearTimeout(entry.timer);
      this.pendingCommands.delete(id);
      entry.resolve({
        ok: false,
        error: { code, message },
      });
    }
  }
}
