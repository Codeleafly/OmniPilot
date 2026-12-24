const els = {
  versionSubtitle: document.getElementById('versionSubtitle'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  approvalCard: document.getElementById('approvalCard'),
  approvalTitle: document.getElementById('approvalTitle'),
  approvalDesc: document.getElementById('approvalDesc'),
  allowBtn: document.getElementById('allowBtn'),
  denyBtn: document.getElementById('denyBtn'),
  connectUrlInput: document.getElementById('connectUrlInput'),
  urlSchemeHint: document.getElementById('urlSchemeHint'),
  clearUrlBtn: document.getElementById('clearUrlBtn'),
  pasteBtn: document.getElementById('pasteBtn'),
  allowInsecureWs: document.getElementById('allowInsecureWs'),
  errorBannerWrap: document.getElementById('errorBannerWrap'),
  errorBanner: document.getElementById('errorBanner'),
  dismissErrorBtn: document.getElementById('dismissErrorBtn'),
  disconnectedActions: document.getElementById('disconnectedActions'),
  connectedActions: document.getElementById('connectedActions'),
  connectBtn: document.getElementById('connectBtn'),
  disconnectBtn: document.getElementById('disconnectBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  deviceNameText: document.getElementById('deviceNameText'),
  activeTabTitle: document.getElementById('activeTabTitle'),
  activeTabUrl: document.getElementById('activeTabUrl'),
  restrictedHint: document.getElementById('restrictedHint'),
  confirmSensitive: document.getElementById('confirmSensitive'),
  allowEval: document.getElementById('allowEval'),
  includeAllNodes: document.getElementById('includeAllNodes'),
  logsCountBadge: document.getElementById('logsCountBadge'),
  clearLogsBtn: document.getElementById('clearLogsBtn'),
  logsContainer: document.getElementById('logsContainer'),
};

let currentPendingId = null;
let urlSaveTimer = null;

function sendPopupAction(type, payload = {}) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, ...payload }, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(res || { ok: false, error: 'Empty response from background service worker.' });
    });
  });
}

function updateUrlIndicators(value) {
  const raw = (value || '').trim().toLowerCase();
  if (els.clearUrlBtn) {
    els.clearUrlBtn.classList.toggle('hidden', raw.length === 0);
  }
  if (!els.urlSchemeHint) return;
  if (!raw) {
    els.urlSchemeHint.textContent = 'wss:// or ws://';
    els.urlSchemeHint.className = 'scheme-badge scheme-empty';
  } else if (raw.startsWith('wss://') || raw.startsWith('https://')) {
    els.urlSchemeHint.textContent = 'TLS wss://';
    els.urlSchemeHint.className = 'scheme-badge scheme-wss';
  } else if (raw.startsWith('ws://') || raw.startsWith('http://')) {
    els.urlSchemeHint.textContent = 'Insecure ws://';
    els.urlSchemeHint.className = 'scheme-badge scheme-ws';
  } else {
    els.urlSchemeHint.textContent = 'Invalid URL';
    els.urlSchemeHint.className = 'scheme-badge scheme-invalid';
  }
}

function setErrorBanner(message) {
  const hasMsg = Boolean(message);
  els.errorBanner.textContent = message || '';
  if (els.errorBannerWrap) {
    els.errorBannerWrap.classList.toggle('hidden', !hasMsg);
  } else {
    els.errorBanner.classList.toggle('hidden', !hasMsg);
  }
}

function renderStatus(state) {
  let dotClass = 'disconnected';
  let label = 'Disconnected';

  if (state.paused) {
    dotClass = 'paused';
    label = 'Paused';
  } else if (state.connectionState === 'connected') {
    dotClass = 'connected';
    label = 'Connected';
  } else if (state.connectionState === 'connecting') {
    dotClass = 'connecting';
    label = 'Connecting';
  } else if (state.connectionState === 'authenticating') {
    dotClass = 'connecting';
    label = 'Authenticating';
  } else if (state.connectionState === 'reconnecting') {
    dotClass = 'connecting';
    label = 'Reconnecting';
  }

  els.statusDot.className = `status-dot ${dotClass}`;
  els.statusText.textContent = label;
}

function renderLogs(logs) {
  const list = Array.isArray(logs) ? logs : [];
  if (els.logsCountBadge) {
    els.logsCountBadge.textContent = String(list.length);
    els.logsCountBadge.classList.toggle('hidden', list.length === 0);
  }
  if (els.clearLogsBtn) {
    els.clearLogsBtn.classList.toggle('hidden', list.length === 0);
  }

  els.logsContainer.textContent = '';
  if (list.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-logs';
    empty.textContent = 'No remote commands executed yet.';
    els.logsContainer.appendChild(empty);
    return;
  }

  for (const entry of list.slice(0, 12)) {
    const row = document.createElement('div');
    row.className = 'log-item';

    const left = document.createElement('span');
    left.className = 'log-summary';
    left.textContent = `${entry.timestamp}  ${entry.summary}`;

    const right = document.createElement('span');
    right.className = entry.ok ? 'log-badge log-ok' : 'log-badge log-err';
    right.textContent = entry.ok ? 'OK' : 'ERR';

    row.appendChild(left);
    row.appendChild(right);
    els.logsContainer.appendChild(row);
  }
}

function renderState(state) {
  if (!state) return;

  els.versionSubtitle.textContent = `v${state.appVersion || '1.0.2'} (${state.browserName || 'Browser'})`;
  renderStatus(state);

  if (document.activeElement !== els.connectUrlInput && typeof state.connectUrl === 'string') {
    els.connectUrlInput.value = state.connectUrl;
  }
  updateUrlIndicators(els.connectUrlInput.value);

  els.allowInsecureWs.checked = Boolean(state.allowInsecureWs);
  els.confirmSensitive.checked = Boolean(state.confirmSensitive);
  els.allowEval.checked = Boolean(state.allowEval);
  els.includeAllNodes.checked = Boolean(state.includeAllNodes);

  setErrorBanner(state.lastError || '');

  const isActive = state.connectionState !== 'disconnected';
  els.disconnectedActions.classList.toggle('hidden', isActive);
  els.connectedActions.classList.toggle('hidden', !isActive);

  els.pauseBtn.textContent = state.paused ? 'Resume' : 'Pause';
  els.pauseBtn.className = state.paused ? 'btn btn-amber' : 'btn btn-tonal';

  els.deviceNameText.textContent = state.deviceName || 'Browser';
  if (state.activeTab) {
    els.activeTabTitle.textContent = state.activeTab.title || '(untitled)';
    els.activeTabUrl.textContent = state.activeTab.url || '';
    els.restrictedHint.classList.toggle('hidden', !state.activeTab.restricted);
  } else {
    els.activeTabTitle.textContent = 'No active tab';
    els.activeTabUrl.textContent = '';
    els.restrictedHint.classList.add('hidden');
  }

  if (state.pendingConfirmation) {
    currentPendingId = state.pendingConfirmation.id;
    els.approvalTitle.textContent = state.pendingConfirmation.title || 'Confirm action';
    els.approvalDesc.textContent = state.pendingConfirmation.description || '';
    els.approvalCard.classList.remove('hidden');
  } else {
    currentPendingId = null;
    els.approvalCard.classList.add('hidden');
  }

  renderLogs(state.recentLogs);
}

function flushUrlSave() {
  if (urlSaveTimer) {
    clearTimeout(urlSaveTimer);
    urlSaveTimer = null;
  }
  return sendPopupAction('omnipilot_popup_update_settings', {
    connectUrl: els.connectUrlInput.value,
  });
}

els.connectUrlInput.addEventListener('input', () => {
  updateUrlIndicators(els.connectUrlInput.value);
  if (urlSaveTimer) clearTimeout(urlSaveTimer);
  urlSaveTimer = setTimeout(() => {
    urlSaveTimer = null;
    sendPopupAction('omnipilot_popup_update_settings', {
      connectUrl: els.connectUrlInput.value,
    });
  }, 150);
});

els.connectUrlInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !els.disconnectedActions.classList.contains('hidden')) {
    els.connectBtn.click();
  }
});

if (els.clearUrlBtn) {
  els.clearUrlBtn.addEventListener('click', async () => {
    els.connectUrlInput.value = '';
    updateUrlIndicators('');
    const res = await flushUrlSave();
    if (res.ok) renderState(res.state);
    els.connectUrlInput.focus();
  });
}

els.pasteBtn.addEventListener('click', async () => {
  try {
    const pasted = (await navigator.clipboard.readText()).trim();
    if (pasted) {
      els.connectUrlInput.value = pasted;
      updateUrlIndicators(pasted);
      const res = await flushUrlSave();
      if (res.ok) renderState(res.state);
    }
  } catch (err) {
    setErrorBanner(`Clipboard read failed: ${err?.message || err}`);
  }
});

if (els.dismissErrorBtn) {
  els.dismissErrorBtn.addEventListener('click', async () => {
    setErrorBanner('');
    await sendPopupAction('omnipilot_popup_clear_error');
  });
}

if (els.clearLogsBtn) {
  els.clearLogsBtn.addEventListener('click', async () => {
    const res = await sendPopupAction('omnipilot_popup_clear_logs');
    if (res.ok) renderState(res.state);
  });
}

els.allowInsecureWs.addEventListener('change', async () => {
  const res = await sendPopupAction('omnipilot_popup_update_settings', {
    allowInsecureWs: els.allowInsecureWs.checked,
  });
  if (res.ok) renderState(res.state);
});

els.confirmSensitive.addEventListener('change', async () => {
  const res = await sendPopupAction('omnipilot_popup_update_settings', {
    confirmSensitive: els.confirmSensitive.checked,
  });
  if (res.ok) renderState(res.state);
});

els.allowEval.addEventListener('change', async () => {
  const res = await sendPopupAction('omnipilot_popup_update_settings', {
    allowEval: els.allowEval.checked,
  });
  if (res.ok) renderState(res.state);
});

els.includeAllNodes.addEventListener('change', async () => {
  const res = await sendPopupAction('omnipilot_popup_update_settings', {
    includeAllNodes: els.includeAllNodes.checked,
  });
  if (res.ok) renderState(res.state);
});

els.connectBtn.addEventListener('click', async () => {
  setErrorBanner('');
  await flushUrlSave();
  const res = await sendPopupAction('omnipilot_popup_connect', {
    url: els.connectUrlInput.value.trim(),
  });
  if (res.ok) {
    renderState(res.state);
  } else {
    setErrorBanner(res.error);
  }
});

els.disconnectBtn.addEventListener('click', async () => {
  const res = await sendPopupAction('omnipilot_popup_disconnect');
  if (res.ok) renderState(res.state);
});

els.pauseBtn.addEventListener('click', async () => {
  const res = await sendPopupAction('omnipilot_popup_toggle_pause');
  if (res.ok) renderState(res.state);
});

els.allowBtn.addEventListener('click', async () => {
  const res = await sendPopupAction('omnipilot_popup_resolve_confirm', {
    id: currentPendingId,
    approved: true,
  });
  if (res.ok) renderState(res.state);
});

els.denyBtn.addEventListener('click', async () => {
  const res = await sendPopupAction('omnipilot_popup_resolve_confirm', {
    id: currentPendingId,
    approved: false,
  });
  if (res.ok) renderState(res.state);
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'omnipilot_state' && msg.state) {
    renderState(msg.state);
  }
});

sendPopupAction('omnipilot_popup_get_state').then((res) => {
  if (res.ok) {
    renderState(res.state);
  } else {
    setErrorBanner(res.error);
  }
});
