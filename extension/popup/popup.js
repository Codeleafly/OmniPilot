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
  pasteBtn: document.getElementById('pasteBtn'),
  allowInsecureWs: document.getElementById('allowInsecureWs'),
  errorBanner: document.getElementById('errorBanner'),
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
  logsContainer: document.getElementById('logsContainer'),
};

let currentPendingId = null;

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
  els.logsContainer.textContent = '';
  if (!Array.isArray(logs) || logs.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-logs';
    empty.textContent = 'No remote commands executed yet.';
    els.logsContainer.appendChild(empty);
    return;
  }

  for (const entry of logs.slice(0, 10)) {
    const row = document.createElement('div');
    row.className = 'log-item';

    const left = document.createElement('span');
    left.className = 'log-summary';
    left.textContent = `${entry.timestamp}  ${entry.summary}`;

    const right = document.createElement('span');
    right.className = entry.ok ? 'log-ok' : 'log-err';
    right.textContent = entry.ok ? '[OK]' : '[ERR]';

    row.appendChild(left);
    row.appendChild(right);
    els.logsContainer.appendChild(row);
  }
}

function renderState(state) {
  if (!state) return;

  els.versionSubtitle.textContent = `v${state.appVersion || '1.0.0'} (${state.browserName || 'Browser'})`;
  renderStatus(state);

  if (document.activeElement !== els.connectUrlInput && typeof state.connectUrl === 'string') {
    els.connectUrlInput.value = state.connectUrl;
  }
  els.allowInsecureWs.checked = Boolean(state.allowInsecureWs);
  els.confirmSensitive.checked = Boolean(state.confirmSensitive);
  els.allowEval.checked = Boolean(state.allowEval);
  els.includeAllNodes.checked = Boolean(state.includeAllNodes);

  if (state.lastError) {
    els.errorBanner.textContent = state.lastError;
    els.errorBanner.classList.remove('hidden');
  } else {
    els.errorBanner.textContent = '';
    els.errorBanner.classList.add('hidden');
  }

  const isActive = state.connectionState !== 'disconnected';
  els.disconnectedActions.classList.toggle('hidden', isActive);
  els.connectedActions.classList.toggle('hidden', !isActive);

  els.pauseBtn.textContent = state.paused ? 'Resume Control' : 'Pause Control';
  els.pauseBtn.className = state.paused ? 'btn btn-amber' : 'btn btn-outline';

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

function showLocalError(message) {
  if (!message) {
    els.errorBanner.classList.add('hidden');
    return;
  }
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove('hidden');
}

els.connectUrlInput.addEventListener('input', () => {
  sendPopupAction('omnipilot_popup_update_settings', { connectUrl: els.connectUrlInput.value });
});

els.pasteBtn.addEventListener('click', async () => {
  try {
    const pasted = (await navigator.clipboard.readText()).trim();
    if (pasted) {
      els.connectUrlInput.value = pasted;
      const res = await sendPopupAction('omnipilot_popup_update_settings', { connectUrl: pasted });
      if (res.ok) renderState(res.state);
    }
  } catch (err) {
    showLocalError(`Clipboard read failed: ${err?.message || err}`);
  }
});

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
  showLocalError('');
  const res = await sendPopupAction('omnipilot_popup_connect', {
    url: els.connectUrlInput.value,
  });
  if (res.ok) {
    renderState(res.state);
  } else {
    showLocalError(res.error);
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
    showLocalError(res.error);
  }
});
