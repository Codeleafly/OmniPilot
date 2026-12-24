import {
  APP_VERSION,
  BINARY_CHUNK_SIZE,
  ERROR_CODES,
  ExtensionProtocolError,
  decodeBinaryFrame,
  deriveSessionSecret,
  detectBrowserInfo,
  encodeBinaryFrame,
  isRestrictedBrowserUrl,
  keyTokenToDomSpec,
  normalizeKeyRequest,
  parseSmartUrl,
  sha256Hex,
  signAuthChallenge,
  splitBinaryChunks,
  validateNavigableUrl,
  validateSelector,
  validateWaitForParams,
} from './protocol.js';

const KEEPALIVE_ALARM = 'omnipilot-keepalive';
const STORAGE_KEYS = [
  'deviceId',
  'connectUrl',
  'allowInsecureWs',
  'confirmSensitive',
  'allowEval',
  'includeAllNodes',
  'paused',
  'desiredConnected',
  'sessionToken',
  'sessionEndpoint',
  'sessionPairingCode',
];

const CAPABILITIES = [
  'screenshot',
  'ui_tree',
  'tap',
  'click',
  'move',
  'scroll',
  'swipe',
  'pinch',
  'gesture',
  'multi_tap',
  'joystick',
  'two_finger_swipe',
  'rotate',
  'combo',
  'type',
  'key',
  'hotkey',
  'open_url',
  'launch',
  'windows',
  'clipboard',
  'browser',
  'observe',
  'wait_for',
  'workflow',
  'action_status',
  'screen_keep_awake',
  'draw',
  'region_hash',
  'fill_form',
  'highlight',
];

const ACTION_CACHE_MAX = 128;
const ACTION_CACHE_TTL_MS = 5 * 60 * 1000;
const actionIdCache = new Map();

function getCachedAction(actionId) {
  if (!actionId) return null;
  const now = Date.now();
  for (const [k, v] of actionIdCache.entries()) {
    if (now - v.storedAt > ACTION_CACHE_TTL_MS) actionIdCache.delete(k);
  }
  return actionIdCache.get(actionId) || null;
}

function setCachedAction(actionId, status, result, error = null) {
  if (!actionId) return;
  const now = Date.now();
  actionIdCache.set(actionId, {
    actionId,
    status,
    result,
    error,
    timestamp: new Date(now).toISOString(),
    storedAt: now,
  });
  while (actionIdCache.size > ACTION_CACHE_MAX) {
    actionIdCache.delete(actionIdCache.keys().next().value);
  }
}

const runtime = {
  initialized: false,
  initPromise: null,
  deviceId: null,
  browserInfo: detectBrowserInfo(typeof navigator !== 'undefined' ? navigator.userAgent : ''),
  connectUrl: '',
  allowInsecureWs: false,
  confirmSensitive: true,
  allowEval: false,
  includeAllNodes: false,
  paused: false,
  desiredConnected: false,
  sessionToken: null,
  sessionEndpoint: null,
  sessionPairingCode: null,
  connectionState: 'disconnected', // disconnected | connecting | authenticating | connected | reconnecting
  lastError: null,
  recentLogs: [],
  pendingConfirmation: null,
};

let ws = null;
let parsedConnect = null;
let pingTimer = null;
let reconnectTimer = null;
let reconnectAttempt = 0;
let manualDisconnect = false;
let connectEpoch = 0;
let connectQueue = Promise.resolve();
let confirmQueue = Promise.resolve();
let activeConfirmWaiter = null;
let approvalWindowId = null;
const pauseWaiters = new Set();

function nowHms() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

function makeErr(code, message, details = undefined) {
  return new ExtensionProtocolError(code, message, details);
}

function safeOrigin(url) {
  try {
    return new URL(url).origin || new URL(url).hostname || url;
  } catch {
    return url || '';
  }
}

function safeHostname(url) {
  try {
    return new URL(url).hostname || '';
  } catch {
    return '';
  }
}

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function persistSettings() {
  await chrome.storage.local.set({
    deviceId: runtime.deviceId,
    connectUrl: runtime.connectUrl,
    allowInsecureWs: runtime.allowInsecureWs,
    confirmSensitive: runtime.confirmSensitive,
    allowEval: runtime.allowEval,
    includeAllNodes: runtime.includeAllNodes,
    paused: runtime.paused,
    desiredConnected: runtime.desiredConnected,
    sessionToken: runtime.sessionToken,
    sessionEndpoint: runtime.sessionEndpoint,
    sessionPairingCode: runtime.sessionPairingCode,
  });
}

async function ensureInitialized() {
  if (runtime.initialized) return;
  if (!runtime.initPromise) {
    runtime.initPromise = (async () => {
      const stored = await chrome.storage.local.get(STORAGE_KEYS);
      runtime.deviceId = stored.deviceId || globalThis.crypto.randomUUID();
      runtime.connectUrl = typeof stored.connectUrl === 'string' ? stored.connectUrl : '';
      runtime.allowInsecureWs = Boolean(stored.allowInsecureWs);
      runtime.confirmSensitive = stored.confirmSensitive !== undefined ? Boolean(stored.confirmSensitive) : true;
      runtime.allowEval = Boolean(stored.allowEval);
      runtime.includeAllNodes = Boolean(stored.includeAllNodes);
      runtime.paused = Boolean(stored.paused);
      runtime.desiredConnected = Boolean(stored.desiredConnected);
      runtime.sessionToken = typeof stored.sessionToken === 'string' ? stored.sessionToken : null;
      runtime.sessionEndpoint = typeof stored.sessionEndpoint === 'string' ? stored.sessionEndpoint : null;
      runtime.sessionPairingCode = typeof stored.sessionPairingCode === 'string' ? stored.sessionPairingCode : null;
      if (!stored.deviceId) {
        await chrome.storage.local.set({ deviceId: runtime.deviceId });
      }
      runtime.initialized = true;
      await updateBadge();
      ensureKeepaliveAlarm();
    })();
  }
  await runtime.initPromise;
}

function ensureKeepaliveAlarm() {
  try {
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
  } catch {
    try {
      chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 1 });
    } catch {
      // Ignore if alarms unavailable
    }
  }
}

async function updateBadge() {
  let text = 'OFF';
  let color = '#64748B';
  if (runtime.paused) {
    text = 'PAUSED';
    color = '#F59E0B';
  } else if (runtime.connectionState === 'connected') {
    text = 'ON';
    color = '#22C55E';
  } else if (
    runtime.connectionState === 'connecting' ||
    runtime.connectionState === 'authenticating' ||
    runtime.connectionState === 'reconnecting'
  ) {
    text = '...';
    color = '#38BDF8';
  }
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeTextColor?.({ color: '#FFFFFF' });
  } catch {
    // Ignore badge update errors in non-UI test environments
  }
}

async function getActiveTabSnapshot() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs[0] || (await chrome.tabs.query({ active: true }))[0];
    if (!tab) return null;
    return {
      id: tab.id,
      windowId: tab.windowId,
      title: tab.title || '(untitled)',
      url: tab.url || '',
      origin: safeOrigin(tab.url),
      restricted: isRestrictedBrowserUrl(tab.url),
    };
  } catch {
    return null;
  }
}

async function getPublicState() {
  await ensureInitialized();
  const activeTab = await getActiveTabSnapshot();
  return {
    deviceId: runtime.deviceId,
    deviceName: runtime.browserInfo.deviceName,
    browserName: runtime.browserInfo.browserName,
    osName: runtime.browserInfo.osName,
    appVersion: APP_VERSION,
    connectUrl: runtime.connectUrl,
    allowInsecureWs: runtime.allowInsecureWs,
    confirmSensitive: runtime.confirmSensitive,
    allowEval: runtime.allowEval,
    includeAllNodes: runtime.includeAllNodes,
    paused: runtime.paused,
    desiredConnected: runtime.desiredConnected,
    connectionState: runtime.connectionState,
    lastError: runtime.lastError,
    recentLogs: runtime.recentLogs,
    pendingConfirmation: runtime.pendingConfirmation,
    activeTab,
  };
}

function broadcastState() {
  getPublicState()
    .then((state) => {
      chrome.runtime.sendMessage({ type: 'omnipilot_state', state }).catch(() => {});
    })
    .catch(() => {});
}

function recordLog(summary, ok) {
  runtime.recentLogs = [
    {
      id: globalThis.crypto.randomUUID(),
      timestamp: nowHms(),
      summary,
      ok: Boolean(ok),
    },
    ...runtime.recentLogs,
  ].slice(0, 25);
  broadcastState();
}

function sendWsJson(obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(obj));
    return true;
  } catch {
    return false;
  }
}

function sendCommandResponse(id, ok, data = null, error = null) {
  const payload = { type: 'cmd_response', id, ok };
  if (ok) payload.data = data ?? {};
  if (!ok && error) payload.error = error;
  sendWsJson(payload);
}

async function pushDeviceStatus() {
  if (!ws || ws.readyState !== WebSocket.OPEN || runtime.connectionState !== 'connected') return;
  const tab = await getActiveTabSnapshot();
  sendWsJson({
    type: 'device_status',
    paused: runtime.paused,
    platform: 'browser',
    osVersion: runtime.browserInfo.osName,
    deviceName: runtime.browserInfo.deviceName,
    appVersion: APP_VERSION,
    activeWindow: tab?.title || '',
    activePackage: tab?.origin || '',
    capabilities: CAPABILITIES,
    permissions: {
      accessibility: true,
      storage: false,
      shellAllowed: false,
      evalAllowed: runtime.allowEval,
      confirmSensitive: runtime.confirmSensitive,
    },
  });
}

function clearTimers() {
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function scheduleReconnect() {
  if (manualDisconnect || !runtime.desiredConnected || !runtime.connectUrl) return;
  if (reconnectTimer) return;
  const delayMs = Math.min(15_000, 1000 * 2 ** Math.min(reconnectAttempt, 4)) + Math.floor(Math.random() * 400);
  reconnectAttempt += 1;
  runtime.connectionState = 'reconnecting';
  updateBadge();
  broadcastState();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (runtime.desiredConnected && !manualDisconnect) {
      connectWebSocket(runtime.connectUrl, { isReconnect: true }).catch(() => {});
    }
  }, delayMs);
}

async function disconnectWebSocket({ keepDesired = false, error = null } = {}) {
  connectEpoch += 1;
  clearTimers();
  if (!keepDesired) {
    manualDisconnect = true;
    runtime.desiredConnected = false;
    await persistSettings();
  }
  resolvePendingConfirmation(false);
  const current = ws;
  ws = null;
  if (current && (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING)) {
    try {
      current.close(1000, 'Client disconnected');
    } catch {
      // Ignore
    }
  }
  runtime.connectionState = 'disconnected';
  if (error !== undefined) runtime.lastError = error;
  await updateBadge();
  broadcastState();
}

function connectWebSocket(rawUrl, opts = {}) {
  const run = () => connectWebSocketImpl(rawUrl, opts);
  const next = connectQueue.then(run, run);
  connectQueue = next.catch(() => {});
  return next;
}

async function connectWebSocketImpl(rawUrl, { isReconnect = false } = {}) {
  const myEpoch = connectEpoch;
  await ensureInitialized();
  if (myEpoch !== connectEpoch) return;

  const targetUrl = typeof rawUrl === 'string' ? rawUrl.trim() : runtime.connectUrl.trim();
  if (!targetUrl) {
    throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Enter an OmniPilot WebSocket URL first.');
  }

  let parsed;
  try {
    parsed = parseSmartUrl(targetUrl);
  } catch (err) {
    runtime.lastError = err.message;
    broadcastState();
    throw err;
  }

  if (parsed.isInsecureWs && !runtime.allowInsecureWs) {
    const msg = 'Insecure ws:// is blocked. Enable "Allow insecure ws://" below to connect locally.';
    runtime.lastError = msg;
    runtime.desiredConnected = false;
    await persistSettings();
    broadcastState();
    throw makeErr(ERROR_CODES.ERR_USER_DENIED, msg);
  }

  if (
    !isReconnect &&
    parsed.pairingCode &&
    runtime.sessionPairingCode &&
    parsed.pairingCode !== runtime.sessionPairingCode
  ) {
    runtime.sessionToken = null;
    runtime.sessionPairingCode = null;
  }

  const hasStoredTokenForEndpoint =
    Boolean(runtime.sessionToken) && runtime.sessionEndpoint === parsed.wsEndpointUrl;
  if (!hasStoredTokenForEndpoint && !parsed.pairingCode) {
    const msg = 'Missing pairing code (?code=XXXX-XXXX) and no saved session token for this server.';
    runtime.lastError = msg;
    runtime.desiredConnected = false;
    await persistSettings();
    broadcastState();
    throw makeErr(ERROR_CODES.ERR_AUTH_FAILED, msg);
  }

  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    if (!isReconnect) {
      await disconnectWebSocket({ keepDesired: true, error: null });
    } else {
      return;
    }
  }

  manualDisconnect = false;
  const activeEpoch = connectEpoch;
  parsedConnect = parsed;
  runtime.connectUrl = targetUrl;
  runtime.desiredConnected = true;
  if (!hasStoredTokenForEndpoint) {
    runtime.sessionToken = null;
    runtime.sessionEndpoint = parsed.wsEndpointUrl;
    runtime.sessionPairingCode = parsed.pairingCode || null;
  }
  runtime.lastError = null;
  runtime.connectionState = isReconnect ? 'reconnecting' : 'connecting';
  await persistSettings();
  if (activeEpoch !== connectEpoch) return;
  await updateBadge();
  broadcastState();
  if (activeEpoch !== connectEpoch) return;

  let socket;
  try {
    socket = new WebSocket(parsed.wsEndpointUrl);
    socket.binaryType = 'arraybuffer';
  } catch (err) {
    runtime.connectionState = 'disconnected';
    runtime.lastError = `Failed to open WebSocket: ${err.message}`;
    await updateBadge();
    broadcastState();
    throw err;
  }

  ws = socket;
  let authFailed = false;
  let usedSessionToken = false;
  let retryWithPairingOnClose = false;

  socket.addEventListener('open', () => {
    if (ws !== socket) return;
    runtime.connectionState = 'authenticating';
    updateBadge();
    broadcastState();
  });

  socket.addEventListener('message', (event) => {
    if (ws !== socket) return;
    if (typeof event.data === 'string') {
      handleWsText(socket, event.data).catch((err) => {
        recordLog(`ws handler err: ${err.message}`, false);
      });
    } else if (event.data instanceof ArrayBuffer) {
      // Extension doesn't accept file uploads, decode cleanly to avoid silent errors if received
      try {
        decodeBinaryFrame(event.data);
      } catch {
        // Ignore unexpected binary frames
      }
    }
  });

  socket.addEventListener('error', () => {
    if (ws !== socket) return;
    if (!runtime.lastError) {
      runtime.lastError = 'WebSocket connection error.';
    }
    broadcastState();
  });

  socket.addEventListener('close', (event) => {
    if (ws !== socket) return;
    ws = null;
    clearTimers();
    resolvePendingConfirmation(false);

    if (retryWithPairingOnClose && !manualDisconnect && runtime.desiredConnected && runtime.connectUrl) {
      connectWebSocket(runtime.connectUrl, { isReconnect: false }).catch(() => {});
      return;
    }

    if (manualDisconnect || authFailed || event.code === 4001 || event.code === 4003) {
      runtime.connectionState = 'disconnected';
      if (authFailed || event.code === 4001) {
        runtime.desiredConnected = false;
        persistSettings().catch(() => {});
      }
      updateBadge();
      broadcastState();
      return;
    }

    if (runtime.desiredConnected) {
      scheduleReconnect();
    } else {
      runtime.connectionState = 'disconnected';
      updateBadge();
      broadcastState();
    }
  });

  async function handleWsText(sock, rawText) {
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'auth_challenge') {
      const useToken = Boolean(runtime.sessionToken) && runtime.sessionEndpoint === parsedConnect?.wsEndpointUrl;
      usedSessionToken = useToken;
      const secret = useToken
        ? await deriveSessionSecret(runtime.sessionToken)
        : parsedConnect?.pairingCode;

      if (!secret) {
        authFailed = true;
        runtime.lastError = 'Missing pairing code or session token.';
        try {
          sock.close(4001, 'Missing credentials');
        } catch {
          // Ignore
        }
        return;
      }

      const hmac = await signAuthChallenge(secret, msg.nonce, runtime.deviceId, msg.serverTs);
      if (ws !== sock || sock.readyState !== WebSocket.OPEN) return;
      try {
        sock.send(
          JSON.stringify({
            type: 'auth_response',
            deviceId: runtime.deviceId,
            deviceName: runtime.browserInfo.deviceName,
            platform: 'browser',
            osVersion: runtime.browserInfo.osName,
            arch: 'browser',
            appVersion: APP_VERSION,
            capabilities: CAPABILITIES,
            hmac,
          }),
        );
      } catch {
        // Close listener handles retry/failure
      }
      return;
    }

    if (msg.type === 'auth_ok') {
      runtime.sessionToken = msg.sessionToken;
      runtime.sessionEndpoint = parsedConnect?.wsEndpointUrl || runtime.sessionEndpoint;
      if (parsedConnect?.pairingCode) {
        runtime.sessionPairingCode = parsedConnect.pairingCode;
      }
      runtime.connectionState = 'connected';
      runtime.lastError = null;
      reconnectAttempt = 0;
      await persistSettings();
      await updateBadge();
      broadcastState();
      recordLog('Authenticated with daemon', true);

      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        sendWsJson({ type: 'ping' });
      }, 20_000);
      await pushDeviceStatus();
      return;
    }

    if (msg.type === 'auth_error') {
      if (usedSessionToken && parsedConnect?.pairingCode) {
        retryWithPairingOnClose = true;
        runtime.sessionToken = null;
        runtime.sessionPairingCode = null;
        await persistSettings();
        try {
          sock.close(4000, 'Retry with pairing code');
        } catch {
          // Ignore
        }
        return;
      }
      authFailed = true;
      runtime.sessionToken = null;
      runtime.sessionPairingCode = null;
      runtime.desiredConnected = false;
      runtime.lastError = msg.message || msg.code || 'Authentication failed.';
      await persistSettings();
      recordLog(`Auth error: ${runtime.lastError}`, false);
      broadcastState();
      return;
    }

    if (msg.type === 'ping') {
      sendWsJson({ type: 'pong', ts: Date.now() });
      return;
    }

    if (msg.type === 'cmd_request') {
      if (typeof msg.id !== 'string' || typeof msg.command !== 'string') return;
      handleCommandRequest(msg).catch((err) => {
        sendCommandResponse(msg.id, false, null, {
          code: err?.code || ERROR_CODES.ERR_INTERNAL,
          message: err?.message || String(err),
        });
      });
    }
  }
}

async function resolveTargetTab(tabId = undefined) {
  if (tabId !== undefined && tabId !== null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab) throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Tab ${tabId} not found.`);
      return tab;
    } catch {
      throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Tab ${tabId} not found.`);
    }
  }
  const focused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (focused[0]) return focused[0];
  const anyActive = await chrome.tabs.query({ active: true });
  if (anyActive[0]) return anyActive[0];
  throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, 'No active browser tab found.');
}

function assertTabAutomatable(tab) {
  if (!tab || typeof tab.id !== 'number') {
    throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, 'Target tab unavailable.');
  }
  if (isRestrictedBrowserUrl(tab.url)) {
    throw makeErr(
      ERROR_CODES.ERR_UNSUPPORTED,
      `Tab "${tab.url || 'unknown'}" is a restricted browser internal page. Open an http(s):// page first.`,
    );
  }
}

async function sendTabCommand(tabId, command, params = {}) {
  const payload = { type: 'omnipilot_cmd', command, params };
  let res;
  try {
    res = await chrome.tabs.sendMessage(tabId, payload);
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('Receiving end does not exist') || msg.includes('Could not establish connection')) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['src/content.js'],
        });
        res = await chrome.tabs.sendMessage(tabId, payload);
      } catch (injectErr) {
        throw makeErr(
          ERROR_CODES.ERR_UNSUPPORTED,
          `Unable to inject OmniPilot page script into tab: ${injectErr?.message || injectErr}`,
        );
      }
    } else {
      throw makeErr(ERROR_CODES.ERR_INTERNAL, `Tab script communication failed: ${msg}`);
    }
  }

  if (!res) {
    throw makeErr(ERROR_CODES.ERR_INTERNAL, 'Page script returned an empty response.');
  }
  if (!res.ok) {
    throw makeErr(res.error?.code || ERROR_CODES.ERR_INTERNAL, res.error?.message || 'Page command failed.', res.error?.details);
  }
  return res.data ?? {};
}

async function notifyActiveTabAbort() {
  try {
    const tabs = await chrome.tabs.query({ active: true });
    await Promise.all(
      tabs
        .filter((t) => typeof t.id === 'number' && !isRestrictedBrowserUrl(t.url))
        .map((t) => chrome.tabs.sendMessage(t.id, { type: 'omnipilot_abort' }).catch(() => {})),
    );
  } catch {
    // Ignore
  }
}

function awaitDelayUnlessPaused(durationMs) {
  if (runtime.paused) return Promise.resolve(false);
  if (!durationMs || durationMs <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const entry = {
      resolve: (ok) => {
        clearTimeout(entry.timer);
        pauseWaiters.delete(entry);
        resolve(ok);
      },
      timer: null,
    };
    entry.timer = setTimeout(() => entry.resolve(!runtime.paused), durationMs);
    pauseWaiters.add(entry);
  });
}

async function setPausedState(nextPaused) {
  runtime.paused = Boolean(nextPaused);
  if (runtime.paused) {
    for (const waiter of Array.from(pauseWaiters)) {
      waiter.resolve(false);
    }
    resolvePendingConfirmation(false);
    await notifyActiveTabAbort();
  }
  await persistSettings();
  await updateBadge();
  broadcastState();
  await pushDeviceStatus();
}

function closeApprovalWindowIfAny() {
  if (approvalWindowId !== null) {
    const winId = approvalWindowId;
    approvalWindowId = null;
    chrome.windows.remove(winId).catch(() => {});
  }
}

function resolvePendingConfirmation(approved) {
  if (activeConfirmWaiter) {
    const waiter = activeConfirmWaiter;
    activeConfirmWaiter = null;
    waiter(Boolean(approved));
  }
  if (runtime.pendingConfirmation) {
    runtime.pendingConfirmation = null;
    closeApprovalWindowIfAny();
    broadcastState();
  }
}

async function openApprovalSurface() {
  try {
    if (typeof chrome.action?.openPopup === 'function') {
      await chrome.action.openPopup();
      return;
    }
  } catch {
    // Fallback to popup window if openPopup is unsupported or no active window focus
  }
  try {
    const existingContexts = await chrome.runtime.getContexts?.({ contextTypes: ['POPUP'] });
    if (Array.isArray(existingContexts) && existingContexts.length > 0) return;
  } catch {
    // Ignore getContexts unavailability
  }
  try {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL('popup/popup.html?approval=1'),
      type: 'popup',
      width: 400,
      height: 540,
      focused: true,
    });
    if (win?.id) approvalWindowId = win.id;
  } catch {
    // Popup can still be opened manually by clicking toolbar icon
  }
}

function requestConfirmation(title, description, command, timeoutMs = 25_000) {
  if (!runtime.confirmSensitive) return Promise.resolve(true);

  const run = async () => {
    if (runtime.paused) return false;
    if (!runtime.confirmSensitive) return true;

    const reqId = globalThis.crypto.randomUUID();
    runtime.pendingConfirmation = {
      id: reqId,
      title,
      description,
      command,
      createdAt: Date.now(),
    };
    broadcastState();
    await openApprovalSurface();

    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (activeConfirmWaiter === finish) activeConfirmWaiter = null;
        if (runtime.pendingConfirmation?.id === reqId) {
          runtime.pendingConfirmation = null;
          closeApprovalWindowIfAny();
          broadcastState();
        }
        resolve(Boolean(ok));
      };
      activeConfirmWaiter = finish;
      const timer = setTimeout(() => finish(false), timeoutMs);
    });
  };

  const next = confirmQueue.then(run, run);
  confirmQueue = next.catch(() => false);
  return next;
}

let lastObserveSnapshot = null;

async function transformScreenshotBytes(pngBytes, targetWidth, targetHeight, params = {}) {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function' || typeof Blob !== 'function') {
    return { bytes: pngBytes, mime: 'image/png', transform: null };
  }
  const wantFormat = params?.format === 'jpeg' ? 'jpeg' : 'png';
  const quality = Number.isInteger(params?.quality) ? Math.min(100, Math.max(1, params.quality)) : 80;
  const maxWidth = Number.isInteger(params?.maxWidth) ? Math.min(4096, Math.max(64, params.maxWidth)) : null;
  const crop = params?.crop && Number.isInteger(params.crop.w) && Number.isInteger(params.crop.h) ? params.crop : null;

  let bitmap = null;
  try {
    bitmap = await createImageBitmap(new Blob([pngBytes], { type: 'image/png' }));
    let baseW = bitmap.width;
    let baseH = bitmap.height;
    if (Number.isFinite(targetWidth) && Number.isFinite(targetHeight) && targetWidth > 0 && targetHeight > 0) {
      const aspectDiff = Math.abs(bitmap.width / targetWidth - bitmap.height / targetHeight);
      if (aspectDiff <= 0.08) {
        baseW = targetWidth;
        baseH = targetHeight;
      }
    }

    if (!crop && !maxWidth && wantFormat === 'png' && bitmap.width === baseW && bitmap.height === baseH) {
      return { bytes: pngBytes, mime: 'image/png', transform: null };
    }

    const srcScaleX = bitmap.width / baseW;
    const srcScaleY = bitmap.height / baseH;
    const sx = crop ? Math.max(0, Math.min(bitmap.width - 1, Math.round(crop.x * srcScaleX))) : 0;
    const sy = crop ? Math.max(0, Math.min(bitmap.height - 1, Math.round(crop.y * srcScaleY))) : 0;
    const sw = crop ? Math.max(1, Math.min(bitmap.width - sx, Math.round(crop.w * srcScaleX))) : bitmap.width;
    const sh = crop ? Math.max(1, Math.min(bitmap.height - sy, Math.round(crop.h * srcScaleY))) : bitmap.height;

    let dstW = crop ? Math.max(1, Math.round(crop.w)) : baseW;
    let dstH = crop ? Math.max(1, Math.round(crop.h)) : baseH;
    let scale = 1.0;
    if (maxWidth && dstW > maxWidth) {
      scale = maxWidth / dstW;
      dstW = maxWidth;
      dstH = Math.max(1, Math.round(dstH * scale));
    }

    const canvas = new OffscreenCanvas(dstW, dstH);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { bytes: pngBytes, mime: 'image/png', transform: null };
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, dstW, dstH);
    const mime = wantFormat === 'jpeg' ? 'image/jpeg' : 'image/png';
    const blob = await canvas.convertToBlob(wantFormat === 'jpeg' ? { type: mime, quality: quality / 100 } : { type: mime });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const transform = (crop || maxWidth || wantFormat === 'jpeg')
      ? {
          scale,
          offsetX: crop ? crop.x : 0,
          offsetY: crop ? crop.y : 0,
          width: dstW,
          height: dstH,
          format: wantFormat,
          ...(crop ? { crop } : {}),
        }
      : null;
    return { bytes, mime, transform };
  } catch {
    return { bytes: pngBytes, mime: 'image/png', transform: null };
  } finally {
    bitmap?.close?.();
  }
}

async function handleScreenshotCommand(id, params) {
  const method = params?.method || 'auto';
  if (method !== 'auto' && method !== 'browser') {
    throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unsupported screenshot method "${method}" on browser.`);
  }
  const tab = await resolveTargetTab();
  assertTabAutomatable(tab);

  let dataUrl;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  } catch (err) {
    throw makeErr(ERROR_CODES.ERR_INTERNAL, `captureVisibleTab failed: ${err?.message || err}`);
  }

  const prefix = 'data:image/png;base64,';
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith(prefix)) {
    throw makeErr(ERROR_CODES.ERR_INTERNAL, 'Browser returned unexpected screenshot format.');
  }

  let uiData = {
    timestamp: new Date().toISOString(),
    screen: { width: tab.width || 1280, height: tab.height || 720, densityDpi: 96, rotation: 0 },
    activePackage: safeOrigin(tab.url),
    activeWindow: tab.title || tab.url || '',
    elements: [],
  };

  try {
    if (params.includeUi !== false) {
      uiData = await sendTabCommand(tab.id, 'ui_tree', { includeAll: runtime.includeAllNodes });
    } else {
      uiData = await sendTabCommand(tab.id, 'viewport_info', {});
      uiData.elements = [];
    }
  } catch {
    // Keep screenshot working even if page script is blocked or mid-navigation
  }

  const screen = uiData.screen || { width: tab.width || 1280, height: tab.height || 720, densityDpi: 96, rotation: 0 };
  const rawPngBytes = base64ToUint8Array(dataUrl.slice(prefix.length));
  const { bytes: outBytes, mime, transform } = await transformScreenshotBytes(rawPngBytes, screen.width, screen.height, params);
  const sha256 = await sha256Hex(outBytes);
  const chunks = splitBinaryChunks(outBytes, BINARY_CHUNK_SIZE);
  const totalChunks = chunks.length;

  for (let i = 0; i < totalChunks; i++) {
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      throw makeErr(ERROR_CODES.ERR_DEVICE_OFFLINE, 'WebSocket disconnected during screenshot transfer.');
    }
    const frame = encodeBinaryFrame(
      {
        id,
        kind: 'screenshot',
        mime,
        chunkIndex: i,
        totalChunks,
        sha256,
      },
      chunks[i],
    );
    try {
      ws.send(frame);
    } catch {
      throw makeErr(ERROR_CODES.ERR_DEVICE_OFFLINE, 'WebSocket disconnected during screenshot transfer.');
    }
  }

  return {
    timestamp: uiData.timestamp || new Date().toISOString(),
    screen,
    activePackage: uiData.activePackage || safeOrigin(tab.url),
    activeWindow: uiData.activeWindow || tab.title || '',
    url: tab.url || '',
    captureMethod: 'browser',
    format: mime === 'image/jpeg' ? 'jpeg' : 'png',
    ...(transform ? { captureTransform: transform } : {}),
    hasBinary: true,
    totalChunks,
    sha256,
    elements: Array.isArray(uiData.elements) ? uiData.elements : [],
  };
}

async function handleBrowserLevelKeyShortcut(canonical, repeat) {
  const isBrowserShortcut =
    canonical === 'CTRL+W' || canonical === 'META+W' ||
    canonical === 'CTRL+T' || canonical === 'META+T' ||
    canonical === 'CTRL+R' || canonical === 'META+R' || canonical === 'F5' ||
    canonical === 'CTRL+SHIFT+R' || canonical === 'META+SHIFT+R' ||
    canonical === 'ALT+LEFT' || canonical === 'BACK' ||
    canonical === 'ALT+RIGHT' ||
    canonical === 'CTRL+TAB' || canonical === 'CTRL+SHIFT+TAB' ||
    /^(CTRL|META)\+[1-9]$/.test(canonical);

  if (!isBrowserShortcut) return null;

  for (let i = 0; i < repeat; i++) {
    if (runtime.paused) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');
    const tab = await resolveTargetTab();

    if (canonical === 'CTRL+W' || canonical === 'META+W') {
      await chrome.tabs.remove(tab.id);
    } else if (canonical === 'CTRL+T' || canonical === 'META+T') {
      await chrome.tabs.create({ active: true });
    } else if (canonical === 'CTRL+R' || canonical === 'META+R' || canonical === 'F5') {
      await chrome.tabs.reload(tab.id);
    } else if (canonical === 'CTRL+SHIFT+R' || canonical === 'META+SHIFT+R') {
      await chrome.tabs.reload(tab.id, { bypassCache: true });
    } else if (canonical === 'ALT+LEFT' || canonical === 'BACK') {
      await chrome.tabs.goBack(tab.id).catch(() => {});
    } else if (canonical === 'ALT+RIGHT') {
      await chrome.tabs.goForward(tab.id).catch(() => {});
    } else if (canonical === 'CTRL+TAB' || canonical === 'CTRL+SHIFT+TAB') {
      const winTabs = await chrome.tabs.query({ windowId: tab.windowId });
      winTabs.sort((a, b) => a.index - b.index);
      if (winTabs.length > 1) {
        const curIdx = winTabs.findIndex((t) => t.id === tab.id);
        const delta = canonical === 'CTRL+SHIFT+TAB' ? -1 : 1;
        const nextTab = winTabs[(curIdx + delta + winTabs.length) % winTabs.length];
        await chrome.tabs.update(nextTab.id, { active: true });
      }
    } else if (/^(CTRL|META)\+[1-9]$/.test(canonical)) {
      const digit = Number.parseInt(canonical.slice(-1), 10);
      const winTabs = await chrome.tabs.query({ windowId: tab.windowId });
      winTabs.sort((a, b) => a.index - b.index);
      if (winTabs.length > 0) {
        const idx = digit === 9 ? winTabs.length - 1 : Math.min(digit - 1, winTabs.length - 1);
        await chrome.tabs.update(winTabs[idx].id, { active: true });
      }
    }
  }

  return { key: canonical, browserAction: true };
}

async function handleKeyCommand(params) {
  const desc = normalizeKeyRequest(params);
  const action = params.action || 'press';
  const repeat = params.repeat ?? 1;

  if (action === 'press') {
    const browserHandled = await handleBrowserLevelKeyShortcut(desc.canonical, repeat);
    if (browserHandled) return browserHandled;
  }

  const tab = await resolveTargetTab();
  assertTabAutomatable(tab);

  const shiftActive = desc.modifiers.has('SHIFT');
  const primarySpec = desc.primary ? keyTokenToDomSpec(desc.primary, shiftActive) : null;
  const modSpecs = Array.from(desc.modifiers).map((m) => keyTokenToDomSpec(m));

  let clipboardText;
  if ((desc.canonical === 'CTRL+V' || desc.canonical === 'META+V') && action === 'press') {
    clipboardText = await readTabClipboard(tab.id).catch(() => undefined);
  }

  return sendTabCommand(tab.id, 'key', {
    canonical: desc.canonical,
    modifiers: Array.from(desc.modifiers),
    primary: desc.primary,
    primarySpec,
    modSpecs,
    action,
    repeat,
    human: Boolean(params.human),
    ...(clipboardText !== undefined ? { clipboardText } : {}),
  });
}

async function handleComboCommand(params) {
  const repeat = params.repeat ?? 1;
  const tapBurst = params.x !== undefined && params.y !== undefined && params.count !== undefined;

  for (let r = 0; r < repeat; r++) {
    if (runtime.paused) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');

    if (tapBurst) {
      const intervalMs = params.intervalMs ?? 40;
      const durationMs = params.durationMs ?? 30;
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);

      for (let c = 0; c < params.count; c++) {
        if (runtime.paused) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');
        await sendTabCommand(tab.id, 'tap', {
          x: params.x,
          y: params.y,
          durationMs,
          human: Boolean(params.human),
          ...(params.jitter !== undefined ? { jitter: params.jitter } : {}),
        });
        if (c < params.count - 1 && intervalMs > 0) {
          const ok = await awaitDelayUnlessPaused(intervalMs);
          if (!ok) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');
        }
      }
      if (r < repeat - 1 && intervalMs > 0) {
        const ok = await awaitDelayUnlessPaused(intervalMs);
        if (!ok) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');
      }
      continue;
    }

    for (const step of params.steps || []) {
      if (runtime.paused) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');

      if (step.type === 'wait') {
        const ok = await awaitDelayUnlessPaused(step.durationMs);
        if (!ok) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused.');
      } else if (step.type === 'key') {
        await handleKeyCommand(step);
      } else {
        const tab = await resolveTargetTab();
        assertTabAutomatable(tab);
        const stepPayload = step.type === 'long_press' && step.durationMs === undefined
          ? { ...step, durationMs: 600 }
          : step;
        await sendTabCommand(tab.id, step.type, stepPayload);
      }
    }
  }

  return { completed: true, repeat };
}

async function readTabClipboard(tabId) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: async () => {
      try {
        return { ok: true, text: await navigator.clipboard.readText() };
      } catch (err) {
        return { ok: false, error: err?.message || String(err) };
      }
    },
  });
  const res = results?.[0]?.result;
  if (!res?.ok) {
    throw makeErr(
      ERROR_CODES.ERR_STORAGE_PERMISSION,
      `Clipboard read failed (ensure page has focus or permission): ${res?.error || 'unavailable'}`,
    );
  }
  return res.text ?? '';
}

async function writeTabClipboard(tabId, text) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    args: [String(text)],
    func: async (value) => {
      try {
        await navigator.clipboard.writeText(value);
        return { ok: true };
      } catch (err) {
        try {
          const ta = document.createElement('textarea');
          ta.value = value;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand('copy');
          ta.remove();
          if (ok) return { ok: true };
        } catch {
          // Ignore fallback failure
        }
        return { ok: false, error: err?.message || String(err) };
      }
    },
  });
  const res = results?.[0]?.result;
  if (!res?.ok) {
    throw makeErr(
      ERROR_CODES.ERR_STORAGE_PERMISSION,
      `Clipboard write failed: ${res?.error || 'unavailable'}`,
    );
  }
  return { updated: true };
}

function formatTabDto(tab) {
  return {
    id: tab.id,
    windowId: tab.windowId,
    index: tab.index,
    title: tab.title || '(untitled)',
    url: tab.url || '',
    active: Boolean(tab.active),
    pinned: Boolean(tab.pinned),
    incognito: Boolean(tab.incognito),
    status: tab.status || 'complete',
  };
}

async function handleWindowsCommand(params) {
  const tabs = await chrome.tabs.query({});
  const windows = await chrome.windows.getAll().catch(() => []);
  const focusedWinId = windows.find((w) => w.focused)?.id;

  if (params.action === 'list') {
    return {
      windows: tabs.map((t) => ({
        id: String(t.id),
        tabId: t.id,
        windowId: t.windowId,
        pid: t.windowId,
        title: t.title || '(untitled)',
        url: t.url || '',
        appName: safeHostname(t.url),
        focused: Boolean(t.active && (focusedWinId === undefined || t.windowId === focusedWinId)),
        active: Boolean(t.active),
        minimized: false,
      })),
    };
  }

  let match = null;
  if (params.id) {
    match = tabs.find((t) => String(t.id) === String(params.id));
  } else if (params.title) {
    const q = params.title.toLowerCase();
    match = tabs.find((t) => (t.title || '').toLowerCase().includes(q) || (t.url || '').toLowerCase().includes(q));
  } else if (params.pid !== undefined) {
    match = tabs.find((t) => t.windowId === params.pid || t.id === params.pid);
  }

  if (!match) {
    throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, 'No matching browser tab or window found.');
  }

  await chrome.tabs.update(match.id, { active: true });
  await chrome.windows.update(match.windowId, { focused: true }).catch(() => {});
  return {
    id: String(match.id),
    tabId: match.id,
    windowId: match.windowId,
    title: match.title || '(untitled)',
    url: match.url || '',
  };
}

async function handleLaunchCommand(params) {
  const target = (params.app || params.packageName || params.component || '').trim();
  if (!target) {
    throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, 'launch requires non-empty app, packageName, or component.');
  }

  const tabs = await chrome.tabs.query({});
  const lower = target.toLowerCase();
  const existing = tabs.find(
    (t) => (t.url || '').toLowerCase().includes(lower) || (t.title || '').toLowerCase().includes(lower),
  );
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
    return { launched: existing.url, tabId: existing.id, reusedTab: true };
  }

  let candidateUrl = null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(target)) {
    candidateUrl = validateNavigableUrl(target);
  } else if (/^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}([/:?#].*)?$/.test(target)) {
    candidateUrl = validateNavigableUrl(`https://${target}`);
  }

  if (!candidateUrl) {
    throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, `No open tab or valid URL matched "${target}".`);
  }

  const created = await chrome.tabs.create({ url: candidateUrl, active: true });
  await chrome.windows.update(created.windowId, { focused: true }).catch(() => {});
  return { launched: candidateUrl, tabId: created.id, reusedTab: false };
}

async function handleBrowserCommand(params) {
  const action = String(params.action || '').replace(/_/g, '-');

  switch (action) {
    case 'tabs': {
      const tabs = await chrome.tabs.query({});
      const active = tabs.find((t) => t.active);
      const windowIds = new Set(tabs.map((t) => t.windowId));
      return {
        tabs: tabs.map(formatTabDto),
        activeTabId: active?.id ?? null,
        windowCount: windowIds.size,
      };
    }
    case 'new-tab': {
      const url = params.url !== undefined ? validateNavigableUrl(params.url) : undefined;
      const tab = await chrome.tabs.create({ ...(url ? { url } : {}), active: true });
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { tab: formatTabDto(tab) };
    }
    case 'close-tab': {
      const tab = await resolveTargetTab(params.tabId);
      await chrome.tabs.remove(tab.id);
      return { closedTabId: tab.id };
    }
    case 'back': {
      const tab = await resolveTargetTab(params.tabId);
      await chrome.tabs.goBack(tab.id);
      return { tabId: tab.id };
    }
    case 'forward': {
      const tab = await resolveTargetTab(params.tabId);
      await chrome.tabs.goForward(tab.id);
      return { tabId: tab.id };
    }
    case 'reload': {
      const tab = await resolveTargetTab(params.tabId);
      await chrome.tabs.reload(tab.id);
      return { tabId: tab.id };
    }
    case 'eval': {
      if (typeof params.script !== 'string' || !params.script.trim()) {
        throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, 'browser eval requires a non-empty script string.');
      }
      if (!runtime.allowEval) {
        throw makeErr(
          ERROR_CODES.ERR_USER_DENIED,
          'Remote page JS eval is disabled. Enable "Allow remote page JS (eval)" in OmniPilot Browser Bridge popup.',
        );
      }
      const tab = await resolveTargetTab(params.tabId);
      assertTabAutomatable(tab);

      const preview = params.script.trim().slice(0, 180);
      const approved = await requestConfirmation(
        'Allow remote page JS eval?',
        `Tab: ${tab.title || tab.url}\nOrigin: ${safeOrigin(tab.url)}\nScript: ${preview}`,
        'browser eval',
      );
      if (!approved) {
        throw makeErr(ERROR_CODES.ERR_USER_DENIED, 'Page JS evaluation denied by user or timed out.');
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: 'MAIN',
        args: [params.script],
        func: async (code) => {
          const serialize = (val) => {
            if (val === undefined) return null;
            if (val === null || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
              return val;
            }
            try {
              return JSON.parse(JSON.stringify(val));
            } catch {
              return String(val);
            }
          };
          try {
            const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
            let fn;
            try {
              fn = new AsyncFunction(`return (\n${code}\n);`);
            } catch {
              fn = new AsyncFunction(code);
            }
            const out = await fn();
            return { ok: true, result: serialize(out) };
          } catch (err) {
            return {
              ok: false,
              isCsp: err?.name === 'EvalError' || String(err?.message || '').includes('Content Security Policy'),
              error: err?.message || String(err),
            };
          }
        },
      });

      const res = results?.[0]?.result;
      if (!res) {
        throw makeErr(ERROR_CODES.ERR_INTERNAL, 'No result returned from page evaluation.');
      }
      if (!res.ok) {
        throw makeErr(
          res.isCsp ? ERROR_CODES.ERR_UNSUPPORTED : ERROR_CODES.ERR_INTERNAL,
          res.isCsp ? `Blocked by page Content Security Policy: ${res.error}` : `Eval error: ${res.error}`,
        );
      }
      return { tabId: tab.id, result: res.result };
    }
    default:
      throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unknown browser action "${params.action}".`);
  }
}

async function handleDeviceInfoCommand() {
  const tab = await getActiveTabSnapshot();
  let screen = { width: 1280, height: 720, densityDpi: 96, rotation: 0 };
  if (tab && !tab.restricted) {
    try {
      const vp = await sendTabCommand(tab.id, 'viewport_info', {});
      if (vp?.screen) screen = vp.screen;
    } catch {
      // Fallback to default dimensions if tab isn't ready
    }
  }
  return {
    deviceName: runtime.browserInfo.deviceName,
    platform: 'browser',
    osVersion: runtime.browserInfo.osName,
    arch: 'browser',
    appVersion: APP_VERSION,
    capabilities: CAPABILITIES,
    activeWindow: tab?.title || '',
    activePackage: tab?.origin || '',
    activeUrl: tab?.url || '',
    paused: runtime.paused,
    screen,
    permissions: {
      accessibility: true,
      storage: false,
      shellAllowed: false,
      evalAllowed: runtime.allowEval,
      confirmSensitive: runtime.confirmSensitive,
      includeAllNodes: runtime.includeAllNodes,
    },
    batteryLevel: -1,
  };
}

async function executeCommand(id, command, params = {}) {
  if (runtime.paused && command !== 'device_info' && command !== 'action_status') {
    throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused in OmniPilot Browser Bridge.');
  }

  const actionId = params?.actionId;
  if (actionId && command !== 'action_status') {
    const cached = getCachedAction(actionId);
    if (cached) {
      if (cached.status === 'executed') return { ...(cached.result || {}), deduplicated: true, actionId };
      throw makeErr(cached.error?.code || ERROR_CODES.ERR_INTERNAL, cached.error?.message || 'Cached action failed.');
    }
  }

  switch (command) {
    case 'device_info':
      return {
        ...(await handleDeviceInfoCommand()),
        screenOn: true,
        keyguardLocked: false,
        keepAwake: {
          active: false,
          supported: false,
          reason: 'browser cannot control OS screen timeout',
        },
      };
    case 'action_status': {
      const aid = params?.actionId;
      if (!aid) throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, 'action_status requires actionId.');
      const entry = getCachedAction(aid);
      return entry
        ? { actionId: entry.actionId, status: entry.status, result: entry.result, error: entry.error, timestamp: entry.timestamp }
        : { actionId: aid, status: 'unknown' };
    }
    case 'screen_keep_awake':
      return {
        active: false,
        supported: false,
        reason: 'browser cannot control OS screen timeout',
      };
    case 'observe': {
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);
      const obs = await sendTabCommand(tab.id, 'observe', params);
      const hashInput = [
        obs.activePackage || '',
        obs.activeWindow || '',
        ...(Array.isArray(obs.elements) ? obs.elements : []).map(
          (el) => `${el.text || ''}|${el.contentDesc || ''}|${el.resourceId || ''}|${el.center?.x ?? ''},${el.center?.y ?? ''}|${el.clickable ? 1 : 0}${el.editable ? 1 : 0}${el.checked ? 1 : 0}${el.focused ? 1 : 0}${el.enabled === false ? 0 : 1}`,
        ),
      ].join('\n');
      const hash = (await sha256Hex(hashInput)).slice(0, 16);
      const prev = lastObserveSnapshot;
      lastObserveSnapshot = { activePackage: obs.activePackage || '', activeWindow: obs.activeWindow || '', hash, elements: obs.elements || [] };
      const enriched = { ...obs, hash };
      if (params.diff && prev && prev.activePackage === lastObserveSnapshot.activePackage && prev.activeWindow === lastObserveSnapshot.activeWindow) {
        if (prev.hash === hash) {
          enriched.full = false;
          enriched.unchanged = true;
          enriched.diff = { added: [], removed: [], changed: [] };
        } else {
          const keyOf = (el) => `${el.resourceId || ''}|${el.className || ''}|${el.text || ''}|${el.contentDesc || ''}|${el.center?.x ?? ''},${el.center?.y ?? ''}`;
          const prevMap = new Map(prev.elements.map((e) => [keyOf(e), e]));
          const currKeys = new Set(lastObserveSnapshot.elements.map(keyOf));
          enriched.full = false;
          enriched.unchanged = false;
          enriched.diff = {
            added: lastObserveSnapshot.elements.filter((e) => !prevMap.has(keyOf(e))),
            removed: prev.elements.filter((e) => !currKeys.has(keyOf(e))).map((e) => ({ ref: e.ref, text: e.text, contentDesc: e.contentDesc, resourceId: e.resourceId, center: e.center })),
            changed: [],
          };
        }
      }
      if (params.screenshot === 'thumb' || params.screenshot === 'full') {
        const shot = await handleScreenshotCommand(id, {
          includeUi: false,
          ...(params.screenshot === 'thumb' ? { maxWidth: 360, format: 'jpeg', quality: 72 } : {}),
        }).catch(() => null);
        if (shot?.hasBinary) {
          return { ...enriched, hasBinary: true, totalChunks: shot.totalChunks, sha256: shot.sha256, captureTransform: shot.captureTransform };
        }
      }
      return enriched;
    }
    case 'wait_for': {
      validateWaitForParams(params);
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);
      return sendTabCommand(tab.id, 'wait_for', params);
    }
    case 'workflow': {
      const steps = Array.isArray(params.steps) ? params.steps : [];
      if (steps.length === 0) throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, 'workflow requires non-empty steps.');
      const stopOnError = params.stopOnError !== false;
      const results = [];
      let stoppedAt = null;
      for (let i = 0; i < steps.length; i++) {
        if (runtime.paused) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused in OmniPilot Browser Bridge.');
        const step = steps[i];
        const t0 = Date.now();
        try {
          let data;
          if (step.type === 'wait_ms') {
            const ok = await awaitDelayUnlessPaused(Math.max(0, step.durationMs || 0));
            if (!ok) throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused in OmniPilot Browser Bridge.');
            data = { waitedMs: step.durationMs || 0 };
          } else if (step.type === 'tap_selector') {
            data = await executeCommand(id, 'tap', step);
          } else if (step.type === 'type_selector') {
            data = await executeCommand(id, 'type', step);
          } else if (step.type === 'hotkey') {
            data = await executeCommand(id, 'key', step);
          } else if (step.type === 'capture_series') {
            data = await executeCommand(id, 'screenshot', step);
          } else if (step.type === 'dismiss_keyboard') {
            data = await executeCommand(id, 'key', { key: 'ESCAPE' });
          } else if (step.type === 'select_all_replace') {
            data = await executeCommand(id, 'type', { ...step, clear: true });
          } else if (step.type === 'type_batch') {
            const items = Array.isArray(step.items) ? step.items : [];
            for (const txt of items) await executeCommand(id, 'type', { text: String(txt) });
            data = { count: items.length };
          } else if (step.type === 'if_visible' || step.type === 'if_not_visible') {
            const obs = await executeCommand(id, 'observe', { compact: true });
            const found = (obs?.elements || []).some((e) => {
              if (step.selector?.text) return String(e.text || '').toLowerCase().includes(step.selector.text.toLowerCase());
              if (step.selector?.resourceId) return String(e.resourceId || '').includes(step.selector.resourceId);
              if (step.selector?.contentDesc) return String(e.contentDesc || '').toLowerCase().includes(step.selector.contentDesc.toLowerCase());
              return false;
            });
            const want = step.type === 'if_visible' ? found : !found;
            const branch = want ? step.then : step.else;
            data = Array.isArray(branch) && branch.length > 0
              ? await executeCommand(id, 'workflow', { steps: branch, finalObserve: false, stopOnError })
              : { matched: want, skipped: true };
          } else {
            data = await executeCommand(id, step.type, step);
          }
          results.push({ index: i, type: step.type, status: 'ok', ms: Date.now() - t0, actionId: step.actionId, data });
        } catch (err) {
          if (err?.code === ERROR_CODES.ERR_PAUSED_BY_USER) throw err;
          results.push({
            index: i,
            type: step.type,
            status: 'error',
            ms: Date.now() - t0,
            actionId: step.actionId,
            error: {
              code: err?.code || ERROR_CODES.ERR_INTERNAL,
              message: err?.message || String(err),
              ...(err?.details ? { details: err.details } : {}),
            },
          });
          if (stopOnError) {
            stoppedAt = i;
            break;
          }
        }
      }
      const out = { completed: stoppedAt === null, stoppedAt, stepCount: results.length, steps: results };
      if (params.finalObserve !== false && stoppedAt === null) {
        out.finalObserve = await executeCommand(id, 'observe', { compact: true }).catch(() => null);
      }
      if (actionId) setCachedAction(actionId, 'executed', out);
      return out;
    }
    case 'screenshot':
      return handleScreenshotCommand(id, params);
    case 'ui_tree': {
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);
      return sendTabCommand(tab.id, 'ui_tree', {
        includeAll: Boolean(params.includeAll || runtime.includeAllNodes),
      });
    }
    case 'tap':
    case 'long_press':
    case 'click':
    case 'type': {
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);
      let dispatchParams = command === 'long_press'
        ? { ...params, durationMs: params.durationMs ?? 600 }
        : params;
      let matchedLabel;
      if (params.selector) {
        validateSelector(params.selector);
        const resolved = await sendTabCommand(tab.id, 'resolve_selector', { selector: params.selector });
        const el = resolved?.element;
        if (!el?.center) {
          throw makeErr(ERROR_CODES.ERR_TARGET_NOT_FOUND, 'Matched DOM element has no center coordinates.');
        }
        matchedLabel = el.text || el.contentDesc || el.ref;
        if (command === 'type') {
          await sendTabCommand(tab.id, 'tap', { x: el.center.x, y: el.center.y, durationMs: 50 });
          dispatchParams = { ...dispatchParams, targetPoint: { x: el.center.x, y: el.center.y } };
          delete dispatchParams.selector;
        } else {
          dispatchParams = { ...dispatchParams, x: el.center.x, y: el.center.y };
          delete dispatchParams.selector;
        }
      }
      const out = await sendTabCommand(tab.id, command, dispatchParams);
      if (matchedLabel) out.matched = matchedLabel;
      if (params.returnObserve || params.observeDiff) {
        const obs = await sendTabCommand(tab.id, 'observe', { compact: true }).catch(() => null);
        if (obs) out.observation = obs;
      }
      if (actionId) setCachedAction(actionId, 'executed', out);
      return out;
    }
    case 'move':
    case 'scroll':
    case 'swipe':
    case 'pinch':
    case 'gesture':
    case 'multi_tap':
    case 'joystick':
    case 'two_finger_swipe':
    case 'rotate':
    case 'draw':
    case 'region_hash':
    case 'highlight':
    case 'fill_form': {
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);
      const out = await sendTabCommand(tab.id, command, params);
      if (params.returnObserve || params.observeDiff) {
        const obs = await sendTabCommand(tab.id, 'observe', { compact: true }).catch(() => null);
        if (obs) out.observation = obs;
      }
      if (actionId) setCachedAction(actionId, 'executed', out);
      return out;
    }
    case 'key': {
      const out = await handleKeyCommand(params);
      if (params.returnObserve || params.observeDiff) {
        const tab = await resolveTargetTab().catch(() => null);
        if (tab && !isRestrictedBrowserUrl(tab.url)) {
          const obs = await sendTabCommand(tab.id, 'observe', { compact: true }).catch(() => null);
          if (obs) out.observation = obs;
        }
      }
      if (actionId) setCachedAction(actionId, 'executed', out);
      return out;
    }
    case 'combo':
      return handleComboCommand(params);
    case 'open_url': {
      const url = validateNavigableUrl(params.url);
      const tab = await chrome.tabs.create({ url, active: true });
      await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
      return { url, tabId: tab.id };
    }
    case 'launch':
      return handleLaunchCommand(params);
    case 'windows':
      return handleWindowsCommand(params);
    case 'browser':
      return handleBrowserCommand(params);
    case 'clipboard': {
      const tab = await resolveTargetTab();
      assertTabAutomatable(tab);
      if (params.action === 'get') {
        const text = await readTabClipboard(tab.id);
        return { text };
      }
      if (params.action === 'set') {
        return writeTabClipboard(tab.id, params.text ?? '');
      }
      throw makeErr(ERROR_CODES.ERR_INVALID_PAYLOAD, 'clipboard requires action "get" or "set".');
    }
    case 'files.ls':
    case 'files.read':
    case 'files.write':
    case 'files.mkdir':
    case 'audio':
    case 'shell':
      throw makeErr(ERROR_CODES.ERR_UNSUPPORTED, `Command "${command}" is not supported on the browser platform.`);
    default:
      throw makeErr(ERROR_CODES.ERR_UNKNOWN_COMMAND, `Unknown command "${command}".`);
  }
}

async function handleCommandRequest(msg) {
  const { id, command, params = {} } = msg;
  try {
    const data = await executeCommand(id, command, params);
    if (command !== 'device_info' && runtime.paused) {
      throw makeErr(ERROR_CODES.ERR_PAUSED_BY_USER, 'Remote control is paused in OmniPilot Browser Bridge.');
    }
    const label = command === 'browser' ? `browser ${params?.action || ''}`.trim() : command;
    recordLog(label, true);
    sendCommandResponse(id, true, data, null);
  } catch (err) {
    const code = err?.code || ERROR_CODES.ERR_INTERNAL;
    const message = err?.message || String(err);
    const aid = params?.actionId;
    if (aid && command !== 'action_status' && code !== ERROR_CODES.ERR_PAUSED_BY_USER && code !== ERROR_CODES.ERR_TIMEOUT) {
      setCachedAction(aid, 'failed', null, { code, message, ...(err?.details ? { details: err.details } : {}) });
    }
    const label = command === 'browser' ? `browser ${params?.action || ''}`.trim() : command;
    recordLog(`${label} (${code})`, false);
    sendCommandResponse(id, false, null, {
      code,
      message,
      ...(err?.details ? { details: err.details } : {}),
    });
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm?.name !== KEEPALIVE_ALARM) return;
  await ensureInitialized();
  if (ws && ws.readyState === WebSocket.OPEN) {
    sendWsJson({ type: 'ping' });
  } else if (runtime.desiredConnected && !manualDisconnect && runtime.connectUrl) {
    connectWebSocket(runtime.connectUrl, { isReconnect: true }).catch(() => {});
  }
});

chrome.windows.onRemoved?.addListener((winId) => {
  if (winId === approvalWindowId) {
    approvalWindowId = null;
    if (runtime.pendingConfirmation) {
      resolvePendingConfirmation(false);
    }
  }
});

chrome.runtime.onInstalled?.addListener(() => {
  ensureInitialized();
});

chrome.runtime.onStartup?.addListener(async () => {
  await ensureInitialized();
  if (runtime.desiredConnected && runtime.connectUrl) {
    connectWebSocket(runtime.connectUrl, { isReconnect: true }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string' || !message.type.startsWith('omnipilot_popup_')) {
    return false;
  }

  (async () => {
    await ensureInitialized();
    switch (message.type) {
      case 'omnipilot_popup_get_state':
        return { ok: true, state: await getPublicState() };
      case 'omnipilot_popup_connect':
        await connectWebSocket(message.url);
        return { ok: true, state: await getPublicState() };
      case 'omnipilot_popup_disconnect':
        await disconnectWebSocket({ keepDesired: false, error: null });
        return { ok: true, state: await getPublicState() };
      case 'omnipilot_popup_toggle_pause':
        await setPausedState(!runtime.paused);
        return { ok: true, state: await getPublicState() };
      case 'omnipilot_popup_update_settings': {
        let shouldPushStatus = false;
        let shouldBroadcast = false;
        if (typeof message.connectUrl === 'string' && message.connectUrl !== runtime.connectUrl) {
          runtime.connectUrl = message.connectUrl;
        }
        if (typeof message.allowInsecureWs === 'boolean' && message.allowInsecureWs !== runtime.allowInsecureWs) {
          runtime.allowInsecureWs = message.allowInsecureWs;
          shouldBroadcast = true;
          shouldPushStatus = true;
        }
        if (typeof message.confirmSensitive === 'boolean' && message.confirmSensitive !== runtime.confirmSensitive) {
          runtime.confirmSensitive = message.confirmSensitive;
          shouldBroadcast = true;
          shouldPushStatus = true;
        }
        if (typeof message.allowEval === 'boolean' && message.allowEval !== runtime.allowEval) {
          runtime.allowEval = message.allowEval;
          shouldBroadcast = true;
          shouldPushStatus = true;
        }
        if (typeof message.includeAllNodes === 'boolean' && message.includeAllNodes !== runtime.includeAllNodes) {
          runtime.includeAllNodes = message.includeAllNodes;
          shouldBroadcast = true;
          shouldPushStatus = true;
        }
        await persistSettings();
        if (shouldBroadcast) broadcastState();
        if (shouldPushStatus) await pushDeviceStatus();
        return { ok: true, state: await getPublicState() };
      }
      case 'omnipilot_popup_clear_logs': {
        runtime.recentLogs = [];
        broadcastState();
        return { ok: true, state: await getPublicState() };
      }
      case 'omnipilot_popup_clear_error': {
        runtime.lastError = null;
        broadcastState();
        return { ok: true, state: await getPublicState() };
      }
      case 'omnipilot_popup_resolve_confirm': {
        if (!runtime.pendingConfirmation || runtime.pendingConfirmation.id === message.id) {
          resolvePendingConfirmation(Boolean(message.approved));
        }
        return { ok: true, state: await getPublicState() };
      }
      default:
        return { ok: false, error: 'Unknown popup action.' };
    }
  })()
    .then(sendResponse)
    .catch((err) => {
      sendResponse({ ok: false, error: err?.message || String(err) });
    });

  return true;
});

ensureInitialized().then(() => {
  if (runtime.desiredConnected && runtime.connectUrl && !ws) {
    connectWebSocket(runtime.connectUrl, { isReconnect: true }).catch(() => {});
  }
});
