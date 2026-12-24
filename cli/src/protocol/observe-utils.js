import crypto from 'node:crypto';

const INTERACTIVE_CLASS_HINTS = [
  'button',
  'edittext',
  'checkbox',
  'switch',
  'radiobutton',
  'seekbar',
  'spinner',
  'imagebutton',
  'togglebutton',
  'chip',
  'tab',
  'input',
  'textarea',
  'select',
];

export function isElementInteractiveOrLabelled(el) {
  if (!el || typeof el !== 'object') return false;
  if (el.clickable || el.longClickable || el.editable || el.scrollable || el.checkable || el.focusable) {
    return true;
  }
  const hasText = typeof el.text === 'string' && el.text.trim().length > 0;
  const hasDesc = typeof el.contentDesc === 'string' && el.contentDesc.trim().length > 0;
  const hasLabel = typeof el.label === 'string' && el.label.trim().length > 0;
  if (hasText || hasDesc || hasLabel) return true;

  const cls = String(el.className || el.role || '').toLowerCase().trim();
  if (cls === 'a' || cls === 'link') return true;
  if (INTERACTIVE_CLASS_HINTS.some((hint) => cls.includes(hint))) return true;
  return false;
}

export function normalizeElementForCompact(el, refId) {
  const out = { ref: refId };
  const text = typeof el.text === 'string' ? el.text.trim() : '';
  const desc = typeof el.contentDesc === 'string' ? el.contentDesc.trim() : '';
  const label = typeof el.label === 'string' ? el.label.trim() : '';
  if (text) out.text = text;
  if (desc && desc !== text) out.contentDesc = desc;
  if (label && label !== text && label !== desc) out.label = label;
  if (el.resourceId) out.resourceId = el.resourceId;
  if (el.className) out.className = el.className;
  if (el.role) out.role = el.role;
  if (el.bounds && typeof el.bounds === 'object') out.bounds = el.bounds;
  if (el.center && typeof el.center === 'object') {
    out.center = el.center;
  } else if (el.bounds && Number.isFinite(el.bounds.left) && Number.isFinite(el.bounds.right)) {
    out.center = {
      x: Math.round((el.bounds.left + el.bounds.right) / 2),
      y: Math.round((el.bounds.top + el.bounds.bottom) / 2),
    };
  }
  const flags = [];
  if (el.clickable) out.clickable = true;
  if (el.editable) out.editable = true;
  if (el.scrollable) out.scrollable = true;
  if (el.checked === true) out.checked = true;
  if (el.enabled === false) out.enabled = false;
  if (el.focused === true) out.focused = true;
  if (el.selected === true) out.selected = true;
  void flags;
  return out;
}

/**
 * Compacts a raw UI element list, filters noise unless includeAll, assigns deterministic refs (e1..eN),
 * and produces a refMap for fast follow-up targeting.
 */
export function compactElements(elements = [], { compact = true, interactiveOnly = false, maxElements = 200 } = {}) {
  const safeElements = Array.isArray(elements) ? elements : [];
  const filtered = safeElements.filter((el) => {
    if (interactiveOnly) {
      return Boolean(el?.clickable || el?.longClickable || el?.editable || el?.scrollable || el?.checkable);
    }
    if (!compact) return true;
    return isElementInteractiveOrLabelled(el);
  });

  const capped = filtered.slice(0, Math.max(1, maxElements));
  const truncated = filtered.length > capped.length;
  const result = [];
  const refMap = {};

  for (let i = 0; i < capped.length; i++) {
    const raw = capped[i];
    const refId = typeof raw.ref === 'string' && raw.ref.length > 0 ? raw.ref : `e${i + 1}`;
    const item = compact ? normalizeElementForCompact(raw, refId) : { ref: refId, ...raw };
    result.push(item);
    refMap[refId] = item;
  }

  return {
    elements: result,
    refMap,
    totalCount: safeElements.length,
    filteredCount: filtered.length,
    truncated,
  };
}

/**
 * Computes a fast deterministic signature for an observation so identical frames/trees can be skipped
 * and smart UI settle waits know the instant a screen transition finishes.
 */
export function computeObservationHash({ activePackage = null, activeWindow = null, elements = [] } = {}) {
  const parts = [String(activePackage || ''), String(activeWindow || '')];
  for (const el of elements) {
    const cx = el?.center?.x ?? '';
    const cy = el?.center?.y ?? '';
    parts.push(
      `${el?.text || ''}|${el?.contentDesc || ''}|${el?.resourceId || ''}|${el?.className || ''}|${cx},${cy}|${el?.clickable ? 1 : 0}${el?.editable ? 1 : 0}${el?.checked ? 1 : 0}${el?.focused ? 1 : 0}${el?.selected ? 1 : 0}${el?.enabled === false ? 0 : 1}`,
    );
  }
  return crypto.createHash('sha1').update(parts.join('\n')).digest('hex').slice(0, 16);
}

function elementDiffKey(el) {
  return `${el.resourceId || ''}|${el.className || el.role || ''}|${el.text || ''}|${el.contentDesc || ''}|${el.center?.x ?? ''},${el.center?.y ?? ''}`;
}

function elementStableId(el) {
  if (el.resourceId && (el.text || el.contentDesc)) {
    return `id:${el.resourceId}|${el.text || el.contentDesc}`;
  }
  if (el.resourceId) return `id:${el.resourceId}`;
  if (el.text || el.contentDesc) return `lbl:${el.className || el.role || ''}|${el.text || el.contentDesc}`;
  return null;
}

/**
 * Computes a compact structural diff between previous and current observations.
 * Returns { full: true } if package/window changed or cache is missing/stale.
 */
export function diffObservations(prev, curr) {
  if (!prev || !Array.isArray(prev.elements)) {
    return { full: true, reason: 'no_previous_snapshot' };
  }
  if ((prev.activePackage || '') !== (curr.activePackage || '') || (prev.activeWindow || '') !== (curr.activeWindow || '')) {
    return { full: true, reason: 'context_changed' };
  }
  if (prev.hash && curr.hash && prev.hash === curr.hash) {
    return {
      full: false,
      unchanged: true,
      added: [],
      removed: [],
      changed: [],
    };
  }

  const prevByExact = new Map();
  const prevByStable = new Map();
  for (const el of prev.elements) {
    prevByExact.set(elementDiffKey(el), el);
    const sid = elementStableId(el);
    if (sid && !prevByStable.has(sid)) prevByStable.set(sid, el);
  }

  const currExactKeys = new Set();
  const matchedPrevExact = new Set();
  const added = [];
  const changed = [];

  for (const el of curr.elements) {
    const exact = elementDiffKey(el);
    currExactKeys.add(exact);
    if (prevByExact.has(exact)) {
      matchedPrevExact.add(exact);
      continue;
    }
    const sid = elementStableId(el);
    const oldEl = sid ? prevByStable.get(sid) : null;
    if (oldEl && !matchedPrevExact.has(elementDiffKey(oldEl))) {
      matchedPrevExact.add(elementDiffKey(oldEl));
      changed.push({ ref: el.ref, from: oldEl, to: el });
    } else {
      added.push(el);
    }
  }

  const removed = [];
  for (const el of prev.elements) {
    const exact = elementDiffKey(el);
    if (!currExactKeys.has(exact) && !matchedPrevExact.has(exact)) {
      removed.push({ ref: el.ref, text: el.text, contentDesc: el.contentDesc, resourceId: el.resourceId, center: el.center });
    }
  }

  return {
    full: false,
    unchanged: added.length === 0 && removed.length === 0 && changed.length === 0,
    added,
    removed,
    changed,
  };
}

/**
 * Formats an observation into an ultra-compact Playwright-MCP-style text snapshot
 * so LLMs burn 5x-10x fewer tokens than reading raw JSON bounds trees.
 */
export function formatObservationText(obs) {
  const lines = [];
  const meta = [];
  if (obs.screen?.width && obs.screen?.height) meta.push(`screen:${obs.screen.width}x${obs.screen.height}`);
  if (obs.activePackage) meta.push(`pkg:${obs.activePackage}`);
  if (obs.activeWindow) meta.push(`win:${JSON.stringify(obs.activeWindow)}`);
  if (obs.screenOn !== undefined) meta.push(`screenOn:${obs.screenOn}`);
  if (obs.keyguardLocked !== undefined) meta.push(`locked:${obs.keyguardLocked}`);
  if (obs.keepAwake?.active !== undefined) meta.push(`keepAwake:${obs.keepAwake.active ? 'on' : 'off'}`);
  if (obs.hash) meta.push(`hash:${obs.hash}`);
  if (meta.length > 0) lines.push(meta.join(' | '));

  if (obs.unchanged === true) {
    lines.push('(unchanged)');
    return lines.join('\n');
  }

  const formatEl = (prefix, el) => {
    const role = el.role || (el.className ? String(el.className).split('.').pop() : 'node');
    const lbl = el.text || el.contentDesc || el.label || '';
    const descPart = el.contentDesc && el.contentDesc !== lbl ? ` desc=${JSON.stringify(el.contentDesc)}` : '';
    const idPart = el.resourceId ? ` id=${String(el.resourceId).split('/').pop()}` : '';
    const pos = el.center ? ` (${el.center.x},${el.center.y})` : '';
    const tags = [];
    if (el.clickable) tags.push('click');
    if (el.editable) tags.push('edit');
    if (el.scrollable) tags.push('scroll');
    if (el.checked) tags.push('checked');
    if (el.focused) tags.push('focused');
    if (el.enabled === false) tags.push('disabled');
    const tagStr = tags.length ? ` [${tags.join(',')}]` : '';
    return `${prefix}[${el.ref || '?'}] ${role}${lbl ? ` ${JSON.stringify(lbl)}` : ''}${descPart}${idPart}${pos}${tagStr}`;
  };

  if (obs.diff && obs.full === false) {
    if (Array.isArray(obs.diff.added)) {
      for (const el of obs.diff.added) lines.push(formatEl('+ ', el));
    }
    if (Array.isArray(obs.diff.changed)) {
      for (const ch of obs.diff.changed) lines.push(formatEl('~ ', ch.to));
    }
    if (Array.isArray(obs.diff.removed)) {
      for (const el of obs.diff.removed) lines.push(formatEl('- ', el));
    }
    return lines.join('\n');
  }

  const list = Array.isArray(obs.elements) ? obs.elements : [];
  if (list.length === 0) {
    lines.push('(no UI elements — screen may be canvas/game/visual-only; use screenshot --max-width 540 --format jpeg)');
  } else {
    for (const el of list) lines.push(formatEl('', el));
  }
  if (obs.truncated) lines.push(`... (truncated, total=${obs.totalCount ?? '?'})`);
  return lines.join('\n');
}

/**
 * Formats workflow execution summary lines for both MCP (`omni_workflow`) and CLI (`workflow`).
 * Includes failed step details (type, error code/message, ambiguous candidate count) when stopped early,
 * and appends formatted `finalObserve` snapshot text when present.
 */
export function formatWorkflowSummaryLines(data = {}, totalSteps = undefined) {
  const safeData = data && typeof data === 'object' ? data : {};
  const stepResults = Array.isArray(safeData.steps) ? safeData.steps : [];
  const total = totalSteps ?? safeData.stepCount ?? stepResults.length;
  const stoppedAt = safeData.stoppedAt !== undefined ? safeData.stoppedAt : null;
  const hasStopped = stoppedAt !== null;
  const completed = hasStopped ? false : Boolean(safeData.completed);
  const statusText = completed
    ? 'completed'
    : (hasStopped ? `stopped at step ${stoppedAt}` : 'stopped');

  const lines = [
    `Workflow ${statusText} (${stepResults.length}/${total} steps${safeData.fallback ? ', CLI fallback' : ''})`,
  ];

  if (!completed) {
    const failedStep = (hasStopped ? stepResults.find((s) => s?.index === stoppedAt) : null)
      || stepResults.find((s) => s?.status === 'error')
      || (hasStopped ? stepResults[stoppedAt] : null);
    if (failedStep) {
      const failedIdx = failedStep.index ?? stoppedAt ?? '?';
      const stepType = failedStep.type || 'unknown';
      const rawErr = failedStep.error;
      const errObj = rawErr && typeof rawErr === 'object' ? rawErr : {};
      const errCode = errObj.code || 'ERR_INTERNAL';
      const errMsg = typeof rawErr === 'string' && rawErr.trim().length > 0
        ? rawErr
        : (errObj.message || 'step failed');
      const candidates = errObj.details?.candidates || errObj.candidates;
      const candSuffix = errCode === 'ERR_AMBIGUOUS_TARGET' && Array.isArray(candidates)
        ? ` (${candidates.length} candidates)`
        : '';
      lines.push(`Failed step ${failedIdx} (${stepType}) [${errCode}]: ${errMsg}${candSuffix}`);
    }
  }

  const finalObs = safeData.finalObserve;
  if (finalObs && typeof finalObs === 'object' && !Array.isArray(finalObs)) {
    if (typeof finalObs.snapshotText === 'string' && finalObs.snapshotText.trim().length > 0) {
      lines.push(finalObs.snapshotText);
    } else if (
      Array.isArray(finalObs.elements)
      || finalObs.diff
      || finalObs.activePackage
      || finalObs.activeWindow
    ) {
      const formatted = formatObservationText(finalObs);
      if (formatted) lines.push(formatted);
    }
  }

  return lines;
}

/**
 * Bounded TTL cache for idempotent actionId deduplication (max 128 entries, 5 min TTL).
 */
export class ActionIdCache {
  constructor({ maxEntries = 128, ttlMs = 5 * 60 * 1000 } = {}) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.entries = new Map();
  }

  #prune(now = Date.now()) {
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.storedAt > this.ttlMs) {
        this.entries.delete(key);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      this.entries.delete(oldestKey);
    }
  }

  get(actionId) {
    if (!actionId) return null;
    const now = Date.now();
    this.#prune(now);
    const entry = this.entries.get(actionId);
    if (!entry) return null;
    // Refresh insertion order (LRU)
    this.entries.delete(actionId);
    this.entries.set(actionId, entry);
    return entry;
  }

  set(actionId, record) {
    if (!actionId) return;
    const now = Date.now();
    this.entries.set(actionId, {
      actionId,
      status: record.status || 'executed',
      result: record.result ?? null,
      error: record.error ?? null,
      timestamp: record.timestamp || new Date(now).toISOString(),
      storedAt: now,
    });
    this.#prune(now);
  }
}

/**
 * Per-device ring buffer (max 2 snapshots per device) for fast observe diffing and ref resolution.
 */
export class ObserveCache {
  constructor({ maxPerDevice = 2, maxDevices = 32 } = {}) {
    this.maxPerDevice = maxPerDevice;
    this.maxDevices = maxDevices;
    this.byDevice = new Map();
  }

  record(deviceId, snapshot) {
    if (!deviceId || !snapshot) return;
    let list = this.byDevice.get(deviceId);
    if (!list) {
      list = [];
      this.byDevice.set(deviceId, list);
      while (this.byDevice.size > this.maxDevices) {
        const oldest = this.byDevice.keys().next().value;
        this.byDevice.delete(oldest);
      }
    }
    list.push({ ...snapshot, recordedAt: Date.now() });
    while (list.length > this.maxPerDevice) {
      list.shift();
    }
  }

  latest(deviceId) {
    const list = this.byDevice.get(deviceId);
    return list && list.length > 0 ? list[list.length - 1] : null;
  }

  resolveRef(deviceId, refId) {
    const snap = this.latest(deviceId);
    if (!snap || !snap.refMap) return null;
    return snap.refMap[refId] || null;
  }

  clear(deviceId) {
    if (deviceId) {
      this.byDevice.delete(deviceId);
    } else {
      this.byDevice.clear();
    }
  }
}

/**
 * Substitutes {{varName}} placeholders inside parameterized workflow step trees (Skyvern-style replay).
 */
export function applyTemplateVars(value, vars = {}) {
  if (!vars || typeof vars !== 'object' || Object.keys(vars).length === 0) return value;
  if (typeof value === 'string') {
    return value.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key) => {
      return Object.hasOwn(vars, key) ? String(vars[key]) : match;
    });
  }
  if (Array.isArray(value)) {
    return value.map((item) => applyTemplateVars(item, vars));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = applyTemplateVars(v, vars);
    }
    return out;
  }
  return value;
}

/**
 * Matches a UI element against a selector specification.
 */
export function matchSelectorOnElements(elements = [], selector = {}) {
  if (!Array.isArray(elements) || !selector) return [];
  const norm = (s) => String(s || '').trim().toLowerCase();

  if (selector.ref) {
    return elements.filter((el) => el?.ref === selector.ref);
  }

  const exactMatches = [];
  const containsMatches = [];

  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    let isExact = true;
    let isContains = true;

    if (selector.text !== undefined) {
      const want = norm(selector.text);
      const got = norm(el.text);
      if (got !== want) isExact = false;
      if (!got.includes(want)) isContains = false;
    }
    if (selector.contentDesc !== undefined) {
      const want = norm(selector.contentDesc);
      const got = norm(el.contentDesc || el.label);
      if (got !== want) isExact = false;
      if (!got.includes(want)) isContains = false;
    }
    if (selector.resourceId !== undefined) {
      const want = norm(selector.resourceId);
      const got = norm(el.resourceId);
      if (got !== want && !got.endsWith(`/${want}`)) isExact = false;
      if (!got.includes(want)) isContains = false;
    }
    if (selector.className !== undefined) {
      const want = norm(selector.className);
      const got = norm(el.className || el.role);
      if (got !== want && !got.endsWith(`.${want}`)) isExact = false;
      if (!got.includes(want)) isContains = false;
    }

    if (isExact && !selector.contains) {
      exactMatches.push(el);
    } else if (isContains) {
      containsMatches.push(el);
    }
  }

  if (selector.contains) return containsMatches;
  return exactMatches.length > 0 ? exactMatches : containsMatches;
}

const CLASS_PREFIX_RE = /^(?:android\.widget\.|android\.view\.|android\.webkit\.|androidx\.[^.]+\.|com\.google\.android\.material\.[^.]+\.|java\.lang\.)/i;
const SHORT_CLASS_MAP = Object.freeze({
  Button: 'Btn',
  ImageButton: 'ImgBtn',
  ImageView: 'Img',
  TextView: 'Txt',
  EditText: 'Input',
  CheckBox: 'Chk',
  RadioButton: 'Radio',
  Switch: 'Sw',
  RecyclerView: 'List',
  ScrollView: 'Scroll',
  LinearLayout: 'Box',
  FrameLayout: 'Frame',
  RelativeLayout: 'Box',
  ConstraintLayout: 'Box',
  ViewGroup: 'Grp',
});

/**
 * Strips verbose Android/UI toolkit class prefixes for ultra-dense token-saving snapshots.
 */
export function shortenClassName(rawClass = '') {
  const cleaned = String(rawClass || '').replace(CLASS_PREFIX_RE, '').split('.').pop() || 'node';
  return SHORT_CLASS_MAP[cleaned] || cleaned;
}

/**
 * Ultra-dense single-line-per-element snapshot mode (cuts tokens ~60-80% vs JSON).
 * Example: `e3 Btn "Save" #save_btn @540,1920 c`
 */
export function formatObservationDense(obs = {}) {
  const head = [];
  if (obs.screen?.width && obs.screen?.height) head.push(`${obs.screen.width}x${obs.screen.height}`);
  if (obs.activePackage) head.push(obs.activePackage);
  else if (obs.activeWindow) head.push(String(obs.activeWindow).slice(0, 40));
  if (obs.hash) head.push(`#${obs.hash}`);
  const lines = head.length > 0 ? [head.join(' ')] : [];

  if (obs.unchanged === true) {
    lines.push('=unchanged');
    return lines.join('\n');
  }

  const fmt = (prefix, el) => {
    const cls = shortenClassName(el.role || el.className);
    const lbl = el.text || el.contentDesc || el.label || '';
    const id = el.resourceId ? ` #${String(el.resourceId).split('/').pop()}` : '';
    const pos = el.center ? ` @${el.center.x},${el.center.y}` : '';
    let flags = '';
    if (el.clickable) flags += 'c';
    if (el.editable) flags += 'e';
    if (el.scrollable) flags += 's';
    if (el.checked) flags += 'x';
    if (el.focused) flags += 'f';
    if (el.enabled === false) flags += '!';
    return `${prefix}${el.ref || '?'} ${cls}${lbl ? ` ${JSON.stringify(lbl)}` : ''}${id}${pos}${flags ? ` ${flags}` : ''}`;
  };

  if (obs.diff && obs.full === false) {
    for (const el of obs.diff.added || []) lines.push(fmt('+', el));
    for (const ch of obs.diff.changed || []) lines.push(fmt('~', ch.to || ch));
    for (const el of obs.diff.removed || []) lines.push(fmt('-', el));
    return lines.join('\n');
  }

  const list = Array.isArray(obs.elements) ? obs.elements : [];
  if (list.length === 0) {
    lines.push('(empty)');
  } else {
    for (const el of list) lines.push(fmt('', el));
  }
  return lines.join('\n');
}

/**
 * Stale-ref auto-rebind: remembers {resourceId, text, contentDesc, className, center}
 * alongside `ref` and safely re-resolves if layout shifted slightly.
 */
export function resolveRefWithRebind(prevSnapshot, currElements = [], refId) {
  const prevEl = prevSnapshot?.refMap?.[refId];
  const exactRef = currElements.find((e) => e?.ref === refId);
  if (!prevEl) return exactRef || null;

  // If current element at same ref still matches identity closely, return immediately.
  if (
    exactRef
    && (exactRef.resourceId || '') === (prevEl.resourceId || '')
    && (exactRef.text || '') === (prevEl.text || '')
    && (exactRef.contentDesc || '') === (prevEl.contentDesc || '')
  ) {
    return exactRef;
  }

  // Otherwise rebind using semantic identity (resourceId + text/desc)
  const candidates = matchSelectorOnElements(currElements, {
    ...(prevEl.resourceId ? { resourceId: prevEl.resourceId } : {}),
    ...(prevEl.text ? { text: prevEl.text } : {}),
    ...(!prevEl.text && prevEl.contentDesc ? { contentDesc: prevEl.contentDesc } : {}),
    ...(!prevEl.resourceId && !prevEl.text && !prevEl.contentDesc && prevEl.className ? { className: prevEl.className } : {}),
  });
  if (candidates.length === 1) {
    return { ...candidates[0], reboundFrom: refId };
  }
  if (candidates.length > 1 && prevEl.center) {
    // Choose nearest candidate to old center when unambiguous by proximity
    const ranked = candidates
      .map((el) => ({
        el,
        dist: el.center ? Math.hypot(el.center.x - prevEl.center.x, el.center.y - prevEl.center.y) : Infinity,
      }))
      .sort((a, b) => a.dist - b.dist);
    if (ranked[0].dist < 220 && ranked[0].dist * 1.6 < ranked[1].dist) {
      return { ...ranked[0].el, reboundFrom: refId };
    }
  }
  return null;
}

/**
 * Queries elements by semantic selector (used by omni_query: find/exists/count/extract_text).
 */
export function queryElements(elements = [], selector = {}) {
  if (!selector || Object.keys(selector).length === 0) return Array.isArray(elements) ? elements : [];
  return matchSelectorOnElements(elements, selector);
}

/**
 * Extracts tabular rows by grouping elements with similar vertical Y center coordinates.
 */
export function extractTableRows(elements = [], rowTolerancePx = 18) {
  const labelled = (Array.isArray(elements) ? elements : [])
    .filter((el) => (el?.text || el?.contentDesc) && el?.center)
    .sort((a, b) => a.center.y - b.center.y || a.center.x - b.center.x);

  const rows = [];
  for (const el of labelled) {
    const label = String(el.text || el.contentDesc).trim();
    if (!label) continue;
    const prevRow = rows[rows.length - 1];
    if (prevRow && Math.abs(prevRow.y - el.center.y) <= rowTolerancePx) {
      prevRow.cells.push({ x: el.center.x, text: label, ref: el.ref });
    } else {
      rows.push({ y: el.center.y, cells: [{ x: el.center.x, text: label, ref: el.ref }] });
    }
  }
  return rows.map((r) => r.cells.sort((a, b) => a.x - b.x).map((c) => c.text));
}

/**
 * Tracks default smart-diff state per device: first call or context switch returns full snapshot;
 * subsequent calls in the same package/window automatically return compact diffs.
 */
export class SmartDiffTracker {
  constructor() {
    this.lastByDevice = new Map();
  }

  apply(deviceId, snapshot, { enabled = true } = {}) {
    if (!deviceId || !snapshot) return snapshot;
    const prev = this.lastByDevice.get(deviceId) || null;
    this.lastByDevice.set(deviceId, snapshot);
    if (!enabled || !prev) {
      return { ...snapshot, full: true };
    }
    const diff = diffObservations(prev, snapshot);
    if (diff.full) {
      return { ...snapshot, full: true, reason: diff.reason };
    }
    return {
      timestamp: snapshot.timestamp,
      screen: snapshot.screen,
      activePackage: snapshot.activePackage,
      activeWindow: snapshot.activeWindow,
      screenOn: snapshot.screenOn,
      keyguardLocked: snapshot.keyguardLocked,
      keepAwake: snapshot.keepAwake,
      hash: snapshot.hash,
      full: false,
      unchanged: diff.unchanged,
      diff: {
        added: diff.added,
        removed: diff.removed,
        changed: diff.changed,
      },
      elements: snapshot.elements,
      refMap: snapshot.refMap,
    };
  }

  reset(deviceId) {
    if (deviceId) this.lastByDevice.delete(deviceId);
    else this.lastByDevice.clear();
  }
}
