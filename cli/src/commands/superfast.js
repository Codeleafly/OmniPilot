import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { DEFAULT_SCREENSHOT_DIR, DEFAULT_TIMEOUT_MS, resolveOutDir } from '../config.js';
import { sendIpcCommand } from '../ipc/client.js';
import {
  compactElements,
  computeObservationHash,
  diffObservations,
  formatObservationDense,
  formatObservationText,
  formatWorkflowSummaryLines,
  matchSelectorOnElements,
  applyTemplateVars,
} from '../protocol/observe-utils.js';
import {
  deleteMacro,
  listMacros,
  loadMacro,
  parseMacroVars,
  saveMacro,
} from './macros.js';
import {
  ERROR_CODES,
  OBSERVE_FORMATS,
  OBSERVE_SCREENSHOT_MODES,
  ProtocolError,
  SCREEN_KEEP_AWAKE_ACTIONS,
  SPEED_TIERS,
  validateCommandParams,
} from '../protocol/schema.js';
import {
  dispatchDeviceCommand,
  formatTimestampSlug,
  parseCommandArgs,
  parseIntOpt,
  parseJsonOpt,
  parseTimeoutMs,
  printResult,
} from './helpers.js';

export const OBSERVE_HELP = `Usage: omnipilot observe [options]

Fast perception command (compact UI tree + stable refs + optional diff/thumb).
Designed for rapid AI agent loops with Skydive-style delta watching.

Options:
  --target <dev>                   Target device ID, platform, or name
  --compact                        Compact interactive/labelled elements (default: true)
  --full-tree                      Disable compaction and include all nodes
  --diff                           Return only added/changed/removed elements vs last snapshot
  --interactive-only               Keep only clickable/editable/scrollable/checkable elements
  --screenshot <none|thumb|full>   Optional visual capture (default: none)
  --max-elements <1..500>          Cap returned elements (default: 200)
  --format <json|text|dense>       Output format (default: json; text/dense save 5x-10x tokens)
  --watch                          Stream NDJSON deltas whenever screen hash changes
  --interval-ms <100..5000>        Watch poll interval in ms (default: 250)
  --max-events <1..1000>           Stop watch stream after N change events (default: 20)
  --out-dir <path>                 Save optional screenshot image here (default: ./screenshots_omniC)
  --timeout <ms>                   Command timeout in ms (default: 15000)
  --json                           Force JSON stdout
  -h, --help                       Show this help message
`;

export const WORKFLOW_HELP = `Usage: omnipilot workflow (--steps-file <path> | --steps '<json>' | --run <name> | --list-macros | --delete-macro <name>) [options]

Execute a multi-step sequence in one call (agent-side primary, CLI sequential fallback for older agents).
Supports parameterized macro save/replay stored in ~/.omnipilot/macros/<name>.json.

Options:
  --steps-file <path>              Path to JSON file containing step array or { steps: [...] }
  --steps '<json>'                 Inline JSON array of workflow steps
  --save <name>                    Save steps as a reusable macro (saves without executing)
  --description <text>             Optional description saved with --save
  --run <name>                     Load and execute a saved macro by name
  --var <key=value>                Template variable for {{key}} substitution (repeatable)
  --list-macros                    List all saved macros
  --delete-macro <name>            Delete a saved macro
  --stop-on-error                  Stop immediately when a step fails (default: true)
  --continue-on-error              Continue executing remaining steps after errors
  --keep-screen-on-minutes <0..120> Hold a temporary wake-lock lease during the workflow
  --no-final-observe               Skip trailing compact observation
  --speed <fast|normal|human>      Execution speed tier (default: normal)
  --action-id <id>                 Optional idempotency key
  --target <dev>                   Target device ID, platform, or name
  --timeout <ms>                   Command timeout in ms
  --json                           Print structured JSON result
  -h, --help                       Show this help message
`;

export const WAIT_FOR_HELP = `Usage: omnipilot wait-for [conditions] [options]

Wait until UI state matches without polling screenshots (zero PNG overhead).

Conditions (at least one required):
  --text <str>                     Exact text appears
  --text-contains <str>            Text substring appears
  --text-gone <str>                Text disappears
  --content-desc <str>             Exact content description appears
  --content-desc-contains <str>    Content description substring appears
  --content-desc-gone <str>        Content description disappears
  --resource-id <str>              Resource ID appears
  --package <str>                  Active package name matches
  --class-name <str>               Element class name appears

Options:
  --timeout-ms <100..300000>       Maximum wait time in ms (default: 15000)
  --interval-ms <60..2000>         Fallback poll interval in ms (default: 120)
  --target <dev>                   Target device ID, platform, or name
  --json                           Print structured JSON result
  -h, --help                       Show this help message
`;

export const ACTION_STATUS_HELP = `Usage: omnipilot action-status [--action-id <id> | <id>] [--target <dev>] [--json]

Query daemon (and optionally device) idempotency cache for an action ID.
Use after a timeout before deciding whether to retry. Never blind-retry unknown actions.
`;

export const KEEP_AWAKE_HELP = `Usage: omnipilot screen-keep-awake <on|off|status> [--timeout-min <1..120>] [--target <dev>] [--json]

Control the reversible session keep-awake lease (never modifies system SCREEN_OFF_TIMEOUT
and never bypasses a secure lockscreen).
`;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function speedToSettleMs(speed = 'normal', override = undefined) {
  if (override !== undefined) return override;
  if (speed === 'fast') return 400;
  if (speed === 'human') return 1800;
  return 1000;
}

/**
 * Fetches an observation using the native `observe` wire method when available,
 * transparently falling back to `ui_tree` (+ optional `screenshot`) on older agents.
 */
export async function fetchObservation({
  target = undefined,
  compact = true,
  diff = false,
  interactiveOnly = false,
  screenshot = 'none',
  maxElements = 200,
  includeAll = false,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  outDir = DEFAULT_SCREENSHOT_DIR,
} = {}) {
  const cachedRes = diff
    ? await sendIpcCommand({ action: 'daemon.observe_cache', params: { action: 'get' }, target, timeoutMs: 3000 }).catch(() => null)
    : null;
  const prevSnapshot = cachedRes?.ok ? (cachedRes.data?.snapshot || null) : null;

  let res = await sendIpcCommand({
    action: 'observe',
    target,
    params: {
      compact,
      diff,
      interactiveOnly,
      screenshot,
      maxElements,
      includeAll,
    },
    timeoutMs,
  });

  let usedFallback = false;
  if (!res.ok && res.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND) {
    usedFallback = true;
    const uiRes = await sendIpcCommand({
      action: 'ui_tree',
      target,
      params: includeAll ? { includeAll: true } : {},
      timeoutMs,
    });
    if (!uiRes.ok) {
      const err = uiRes.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'ui_tree fallback failed.' };
      throw new ProtocolError(err.code, err.message, err.details);
    }

    let shotBinary = null;
    let shotMeta = null;
    if (screenshot !== 'none') {
      const shotParams = screenshot === 'thumb'
        ? { includeUi: false, maxWidth: 360, format: 'jpeg', quality: 72 }
        : { includeUi: false };
      const shotRes = await sendIpcCommand({
        action: 'screenshot',
        target,
        params: shotParams,
        timeoutMs,
      });
      if (shotRes.ok && shotRes.binary) {
        shotBinary = shotRes.binary;
        shotMeta = shotRes.data || {};
      }
    }

    res = {
      ok: true,
      data: {
        ...(uiRes.data || {}),
        ...(shotMeta?.captureTransform ? { captureTransform: shotMeta.captureTransform } : {}),
        ...(shotMeta?.screen ? { screen: shotMeta.screen } : {}),
      },
      binary: shotBinary,
      binaryMeta: shotMeta,
    };
  } else if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'observe failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }

  const rawData = res.data || {};
  const compacted = compactElements(rawData.elements || [], {
    compact,
    interactiveOnly,
    maxElements,
  });
  const hash = rawData.hash || computeObservationHash({
    activePackage: rawData.activePackage,
    activeWindow: rawData.activeWindow,
    elements: compacted.elements,
  });

  const snapshot = {
    timestamp: rawData.timestamp || new Date().toISOString(),
    screen: rawData.screen || null,
    activePackage: rawData.activePackage || null,
    activeWindow: rawData.activeWindow || null,
    screenOn: rawData.screenOn,
    keyguardLocked: rawData.keyguardLocked,
    keepAwake: rawData.keepAwake,
    captureTransform: rawData.captureTransform,
    elements: compacted.elements,
    refMap: compacted.refMap,
    elementCount: compacted.elements.length,
    totalCount: compacted.totalCount,
    truncated: compacted.truncated,
    hash,
    fallback: usedFallback || undefined,
  };

  // Persist snapshot in daemon cache so subsequent --diff and --ref calls work reliably
  await sendIpcCommand({
    action: 'daemon.observe_cache',
    target,
    params: { action: 'record', snapshot },
    timeoutMs: 3000,
  }).catch(() => null);

  let screenshotPath = null;
  if (res.binary && res.binary.length > 0) {
    const resolvedOut = resolveOutDir(outDir, DEFAULT_SCREENSHOT_DIR);
    await fs.mkdir(resolvedOut, { recursive: true });
    const ext = rawData.captureTransform?.format === 'jpeg' || res.binaryMeta?.mime === 'image/jpeg' ? 'jpg' : 'png';
    screenshotPath = path.join(resolvedOut, `obs_${formatTimestampSlug()}.${ext}`);
    await fs.writeFile(screenshotPath, res.binary);
    snapshot.screenshotPath = screenshotPath;
    snapshot.screenshotBytes = res.binary.length;
  }

  if (diff) {
    const computedDiff = rawData.diff && rawData.full === false
      ? { full: false, unchanged: Boolean(rawData.unchanged), diff: rawData.diff }
      : diffObservations(prevSnapshot, snapshot);

    if (computedDiff.full) {
      return {
        ...snapshot,
        full: true,
        reason: computedDiff.reason,
        snapshotText: formatObservationText({ ...snapshot, full: true }),
      };
    }
    const diffOut = {
      timestamp: snapshot.timestamp,
      screen: snapshot.screen,
      activePackage: snapshot.activePackage,
      activeWindow: snapshot.activeWindow,
      screenOn: snapshot.screenOn,
      keyguardLocked: snapshot.keyguardLocked,
      keepAwake: snapshot.keepAwake,
      hash: snapshot.hash,
      full: false,
      unchanged: computedDiff.unchanged,
      diff: {
        added: computedDiff.added,
        removed: computedDiff.removed,
        changed: computedDiff.changed,
      },
      ...(screenshotPath ? { screenshotPath, screenshotBytes: snapshot.screenshotBytes } : {}),
      ...(usedFallback ? { fallback: true } : {}),
    };
    diffOut.snapshotText = formatObservationText(diffOut);
    return diffOut;
  }

  snapshot.snapshotText = formatObservationText(snapshot);
  return snapshot;
}

/**
 * Skydive-inspired smart UI settle detection:
 * Polls lightweight compact observations briefly and returns the instant the tree hash stabilizes,
 * avoiding fixed blind sleep() calls.
 */
export async function smartSettleObserve({
  target = undefined,
  prevHash = null,
  prevSnapshot = null,
  diff = false,
  maxWaitMs = 1000,
  expectContextChange = false,
  pollIntervalMs = 80,
  interactiveOnly = false,
  maxElements = 200,
  timeoutMs = DEFAULT_TIMEOUT_MS,
} = {}) {
  const start = Date.now();
  let lastHash = null;
  let lastObs = null;
  const prevPkg = prevSnapshot?.activePackage || null;
  const prevWin = prevSnapshot?.activeWindow || null;
  const prevHadElements = Array.isArray(prevSnapshot?.elements) && prevSnapshot.elements.length > 0;

  if (maxWaitMs <= 0) {
    return fetchObservation({ target, compact: true, diff, interactiveOnly, maxElements, timeoutMs });
  }

  while (Date.now() - start < maxWaitMs) {
    const obs = await fetchObservation({
      target,
      compact: true,
      diff: false,
      interactiveOnly,
      maxElements,
      timeoutMs: Math.min(timeoutMs, 5000),
    });
    lastObs = obs;

    const elapsed = Date.now() - start;
    const elemCount = typeof obs.elementCount === 'number'
      ? obs.elementCount
      : (Array.isArray(obs.elements) ? obs.elements.length : 0);
    const isEmpty = elemCount === 0;
    const hasPrevContext = Boolean(prevPkg || prevWin);
    const sameContext = hasPrevContext
      && (obs.activePackage || null) === prevPkg
      && (obs.activeWindow || null) === prevWin;

    // After launch/open_url, keep polling until foreground package/window switches.
    if (expectContextChange && sameContext && elapsed < Math.min(maxWaitMs, 2200)) {
      lastHash = null;
      await sleep(pollIntervalMs);
      continue;
    }

    // Avoid settling on a transient empty frame during window/app transitions.
    const emptyRetryBudget = expectContextChange ? maxWaitMs : Math.min(maxWaitMs, 1200);
    if (isEmpty && (expectContextChange || prevHadElements || elapsed < 600) && elapsed < emptyRetryBudget) {
      lastHash = null;
      await sleep(pollIntervalMs);
      continue;
    }

    // Wait briefly if screen hasn't changed yet after an action (up to half budget)
    if (prevHash && obs.hash === prevHash && elapsed < Math.min(expectContextChange ? maxWaitMs : 350, maxWaitMs / 2)) {
      await sleep(pollIntervalMs);
      continue;
    }

    // Once two consecutive polls share the same hash, UI has settled!
    if (lastHash && obs.hash === lastHash) {
      break;
    }
    lastHash = obs.hash;
    await sleep(pollIntervalMs);
  }

  if (!lastObs) {
    lastObs = await fetchObservation({ target, compact: true, diff, interactiveOnly, maxElements, timeoutMs });
  } else if (diff && prevSnapshot) {
    const computedDiff = diffObservations(prevSnapshot, lastObs);
    if (computedDiff.full) {
      lastObs = {
        ...lastObs,
        full: true,
        reason: computedDiff.reason,
        settledMs: Date.now() - start,
      };
      lastObs.snapshotText = formatObservationText(lastObs);
    } else {
      lastObs = {
        timestamp: lastObs.timestamp,
        screen: lastObs.screen,
        activePackage: lastObs.activePackage,
        activeWindow: lastObs.activeWindow,
        screenOn: lastObs.screenOn,
        keyguardLocked: lastObs.keyguardLocked,
        keepAwake: lastObs.keepAwake,
        hash: lastObs.hash,
        full: false,
        unchanged: computedDiff.unchanged,
        diff: {
          added: computedDiff.added,
          removed: computedDiff.removed,
          changed: computedDiff.changed,
        },
        settledMs: Date.now() - start,
      };
      lastObs.snapshotText = formatObservationText(lastObs);
    }
  } else {
    lastObs.settledMs = Date.now() - start;
  }
  return lastObs;
}

export async function runObserveCommand(args) {
  const { values } = parseCommandArgs(args, {
    compact: { type: 'boolean', default: true },
    'full-tree': { type: 'boolean', default: false },
    diff: { type: 'boolean', default: false },
    'interactive-only': { type: 'boolean', default: false },
    screenshot: { type: 'string', default: 'none' },
    'max-elements': { type: 'string', default: '200' },
    format: { type: 'string', default: 'json' },
    watch: { type: 'boolean', default: false },
    'interval-ms': { type: 'string', default: '250' },
    'max-events': { type: 'string', default: '20' },
    'out-dir': { type: 'string', default: DEFAULT_SCREENSHOT_DIR },
  });

  if (values.help) {
    process.stdout.write(OBSERVE_HELP);
    return;
  }

  if (!OBSERVE_SCREENSHOT_MODES.has(values.screenshot)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --screenshot "${values.screenshot}". Use none, thumb, or full.`);
  }
  if (!OBSERVE_FORMATS.has(values.format)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --format "${values.format}". Use json, text, or dense.`);
  }

  const maxElements = parseIntOpt(values['max-elements'], 'max-elements', { min: 1, max: 500 });
  const timeoutMs = parseTimeoutMs(values.timeout);
  const compact = !values['full-tree'] && values.compact;

  if (values.watch) {
    const intervalMs = parseIntOpt(values['interval-ms'], 'interval-ms', { min: 100, max: 5000 });
    const maxEvents = parseIntOpt(values['max-events'], 'max-events', { min: 1, max: 1000 });
    let lastHash = null;
    let emitted = 0;
    let stopped = false;
    const onStop = () => { stopped = true; };
    process.once('SIGINT', onStop);
    process.once('SIGTERM', onStop);
    try {
      while (!stopped && emitted < maxEvents) {
        const obs = await fetchObservation({
          target: values.target,
          compact,
          diff: emitted > 0,
          interactiveOnly: values['interactive-only'],
          screenshot: emitted === 0 || values.screenshot === 'thumb' ? values.screenshot : 'none',
          maxElements,
          includeAll: values['full-tree'],
          timeoutMs,
          outDir: values['out-dir'],
        });
        if (obs.hash !== lastHash) {
          lastHash = obs.hash;
          emitted += 1;
          if (values.format === 'dense' && !values.json) {
            process.stdout.write(`--- #${emitted} ---\n${formatObservationDense(obs)}\n`);
          } else if (values.format === 'text' && !values.json) {
            process.stdout.write(`--- event #${emitted} ---\n${obs.snapshotText}\n`);
          } else {
            process.stdout.write(`${JSON.stringify({ event: emitted, ...obs })}\n`);
          }
        }
        if (emitted < maxEvents && !stopped) {
          await sleep(intervalMs);
        }
      }
    } finally {
      process.off('SIGINT', onStop);
      process.off('SIGTERM', onStop);
    }
    return;
  }

  const obs = await fetchObservation({
    target: values.target,
    compact,
    diff: values.diff,
    interactiveOnly: values['interactive-only'],
    screenshot: values.screenshot,
    maxElements,
    includeAll: values['full-tree'],
    timeoutMs,
    outDir: values['out-dir'],
  });

  if (values.format === 'dense' && !values.json) {
    process.stdout.write(`${formatObservationDense(obs)}\n`);
    return;
  }

  if (values.format === 'text' && !values.json) {
    process.stdout.write(`${obs.snapshotText}\n`);
    return;
  }

  printResult({
    json: values.json,
    data: obs,
    lines: [obs.snapshotText],
  });
}

function matchesWaitConditions(obs, conds) {
  const activePkg = String(obs.activePackage || '').toLowerCase();
  const elements = Array.isArray(obs.elements) ? obs.elements : [];
  const texts = elements.map((e) => String(e.text || '').trim());
  const descs = elements.map((e) => String(e.contentDesc || e.label || '').trim());
  const ids = elements.map((e) => String(e.resourceId || '').trim());
  const classes = elements.map((e) => String(e.className || e.role || '').trim());

  if (conds.packageName && activePkg !== conds.packageName.toLowerCase()) {
    return { matched: false };
  }
  if (conds.text) {
    const hit = elements.find((e) => String(e.text || '').trim() === conds.text);
    if (!hit) return { matched: false };
  }
  if (conds.textContains) {
    const q = conds.textContains.toLowerCase();
    const hit = texts.some((t) => t.toLowerCase().includes(q));
    if (!hit) return { matched: false };
  }
  if (conds.textGone) {
    const q = conds.textGone.toLowerCase();
    const stillPresent = texts.some((t) => t.toLowerCase().includes(q));
    if (stillPresent) return { matched: false };
  }
  if (conds.contentDesc) {
    const hit = descs.some((d) => d === conds.contentDesc);
    if (!hit) return { matched: false };
  }
  if (conds.contentDescContains) {
    const q = conds.contentDescContains.toLowerCase();
    const hit = descs.some((d) => d.toLowerCase().includes(q));
    if (!hit) return { matched: false };
  }
  if (conds.contentDescGone) {
    const q = conds.contentDescGone.toLowerCase();
    const stillPresent = descs.some((d) => d.toLowerCase().includes(q));
    if (stillPresent) return { matched: false };
  }
  if (conds.resourceId) {
    const q = conds.resourceId.toLowerCase();
    const hit = ids.some((id) => id.toLowerCase() === q || id.toLowerCase().endsWith(`/${q}`));
    if (!hit) return { matched: false };
  }
  if (conds.className) {
    const q = conds.className.toLowerCase();
    const hit = classes.some((c) => c.toLowerCase() === q || c.toLowerCase().endsWith(`.${q}`));
    if (!hit) return { matched: false };
  }
  return { matched: true };
}

export async function executeWaitFor({ target = undefined, params = {}, intervalMs = 120, timeoutMs = undefined } = {}) {
  validateCommandParams('wait_for', params);
  const waitMs = params.timeoutMs ?? 15_000;
  const effTimeoutMs = timeoutMs ?? Math.max(DEFAULT_TIMEOUT_MS, waitMs + 5000);

  const res = await sendIpcCommand({
    action: 'wait_for',
    target,
    params,
    timeoutMs: effTimeoutMs,
  });

  if (res.ok) {
    return res.data || { found: true };
  }
  if (res.error?.code !== ERROR_CODES.ERR_UNKNOWN_COMMAND) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'wait_for failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }

  // Fallback for older agents: fast UI-tree-only polling (zero screenshots!)
  const start = Date.now();
  let lastSeen = null;
  while (Date.now() - start <= waitMs) {
    lastSeen = await fetchObservation({
      target,
      compact: true,
      maxElements: 200,
      timeoutMs: Math.min(effTimeoutMs, 5000),
    });
    if (matchesWaitConditions(lastSeen, params).matched) {
      return {
        found: true,
        elapsedMs: Date.now() - start,
        fallback: true,
        lastSeen,
      };
    }
    if (Date.now() - start + intervalMs > waitMs) break;
    await sleep(intervalMs);
  }

  return {
    found: false,
    elapsedMs: Date.now() - start,
    fallback: true,
    lastSeen,
  };
}

export async function runWaitForCommand(args) {
  const { values } = parseCommandArgs(args, {
    text: { type: 'string' },
    'text-contains': { type: 'string' },
    'text-gone': { type: 'string' },
    'content-desc': { type: 'string' },
    'content-desc-contains': { type: 'string' },
    'content-desc-gone': { type: 'string' },
    'resource-id': { type: 'string' },
    package: { type: 'string' },
    'class-name': { type: 'string' },
    'timeout-ms': { type: 'string', default: '15000' },
    'interval-ms': { type: 'string', default: '120' },
  });

  if (values.help) {
    process.stdout.write(WAIT_FOR_HELP);
    return;
  }

  const waitTimeoutMs = parseIntOpt(values['timeout-ms'], 'timeout-ms', { min: 100, max: 300_000 });
  const intervalMs = parseIntOpt(values['interval-ms'], 'interval-ms', { min: 60, max: 2000 });

  const params = { timeoutMs: waitTimeoutMs };
  if (values.text !== undefined) params.text = values.text;
  if (values['text-contains'] !== undefined) params.textContains = values['text-contains'];
  if (values['text-gone'] !== undefined) params.textGone = values['text-gone'];
  if (values['content-desc'] !== undefined) params.contentDesc = values['content-desc'];
  if (values['content-desc-contains'] !== undefined) params.contentDescContains = values['content-desc-contains'];
  if (values['content-desc-gone'] !== undefined) params.contentDescGone = values['content-desc-gone'];
  if (values['resource-id'] !== undefined) params.resourceId = values['resource-id'];
  if (values.package !== undefined) params.packageName = values.package;
  if (values['class-name'] !== undefined) params.className = values['class-name'];

  const data = await executeWaitFor({
    target: values.target,
    params,
    intervalMs,
    timeoutMs: parseTimeoutMs(values.timeout, Math.max(DEFAULT_TIMEOUT_MS, waitTimeoutMs + 5000)),
  });

  printResult({
    json: values.json,
    data,
    lines: [
      data.found
        ? `Condition matched in ${data.elapsedMs ?? '?'}ms`
        : `Condition timed out after ${data.elapsedMs ?? waitTimeoutMs}ms`,
    ],
  });
}

/**
 * Resolves a selector via cached observation / fresh ui_tree for older agents that don't support native selectors.
 * Refuses ambiguous matches (never taps blindly).
 */
export async function resolveSelectorFallback(target, selector, timeoutMs = DEFAULT_TIMEOUT_MS) {
  let obs;
  if (selector.ref) {
    const cachedRes = await sendIpcCommand({
      action: 'daemon.observe_cache',
      params: { action: 'get' },
      target,
      timeoutMs: 3000,
    }).catch(() => null);
    const cachedEl = cachedRes?.ok ? cachedRes.data?.snapshot?.refMap?.[selector.ref] : null;
    if (cachedEl?.center) {
      return cachedEl;
    }
  }
  obs = await fetchObservation({ target, compact: true, maxElements: 500, timeoutMs });
  const matches = matchSelectorOnElements(obs.elements, selector);
  if (matches.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `No UI element matched selector ${JSON.stringify(selector)}.`);
  }
  if (selector.nth !== undefined) {
    if (selector.nth >= matches.length) {
      throw new ProtocolError(
        ERROR_CODES.ERR_TARGET_NOT_FOUND,
        `Selector matched ${matches.length} element(s), out of bounds for nth=${selector.nth}.`,
      );
    }
    return matches[selector.nth];
  }
  if (matches.length > 1) {
    throw new ProtocolError(
      ERROR_CODES.ERR_AMBIGUOUS_TARGET,
      `Selector matched ${matches.length} elements. Pass --nth or --ref to disambiguate.`,
      {
        candidates: matches.slice(0, 12).map((m) => ({
          ref: m.ref,
          text: m.text,
          contentDesc: m.contentDesc,
          resourceId: m.resourceId,
          className: m.className,
          center: m.center,
        })),
      },
    );
  }
  return matches[0];
}

async function runWorkflowFallback({ steps, stopOnError, finalObserve, keepScreenOnMinutes, speed, target, timeoutMs }) {
  if (keepScreenOnMinutes > 0) {
    await sendIpcCommand({
      action: 'screen_keep_awake',
      target,
      params: { action: 'on', timeoutMin: keepScreenOnMinutes },
      timeoutMs: 5000,
    }).catch(() => null);
  }

  const results = [];
  let stoppedAt = null;
  let lastObs = null;

  try {
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      const stepActionId = step.actionId || crypto.randomUUID();
      const t0 = Date.now();
      try {
        let data = null;
        switch (step.type) {
          case 'wait_ms':
            await sleep(step.durationMs);
            data = { waitedMs: step.durationMs };
            break;
          case 'observe':
            lastObs = await fetchObservation({
              target,
              compact: step.compact !== false,
              diff: Boolean(step.diff),
              interactiveOnly: Boolean(step.interactiveOnly),
              maxElements: step.maxElements || 200,
              timeoutMs,
            });
            data = lastObs;
            break;
          case 'wait_for':
            data = await executeWaitFor({
              target,
              params: Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type' && k !== 'actionId')),
              timeoutMs: Math.max(timeoutMs, (step.timeoutMs || 15000) + 5000),
            });
            if (!data.found) {
              throw new ProtocolError(ERROR_CODES.ERR_TIMEOUT, `wait_for step[${i}] timed out.`, { lastSeen: data.lastSeen });
            }
            break;
          case 'launch':
            data = (await dispatchDeviceCommand({
              action: 'launch',
              target,
              actionId: stepActionId,
              params: {
                ...(step.packageName ? { packageName: step.packageName } : {}),
                ...(step.component ? { component: step.component } : {}),
                ...(step.app ? { app: step.app } : {}),
                ...(step.args ? { args: step.args } : {}),
              },
              timeoutMs,
            })).data;
            break;
          case 'tap_selector': {
            const tapRes = await sendIpcCommand({
              action: 'tap',
              target,
              actionId: stepActionId,
              params: {
                selector: step.selector,
                ...(step.durationMs !== undefined ? { durationMs: step.durationMs } : {}),
                ...(step.human ? { human: true } : {}),
                ...(step.jitter !== undefined ? { jitter: step.jitter } : {}),
                ...(speed ? { speed } : {}),
              },
              timeoutMs,
            });
            if (tapRes.ok) {
              data = tapRes.data;
            } else if (tapRes.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND || tapRes.error?.code === ERROR_CODES.ERR_INVALID_PAYLOAD) {
              const el = await resolveSelectorFallback(target, step.selector, timeoutMs);
              if (!el.center) throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Matched element ${el.ref} has no center coordinates.`);
              data = (await dispatchDeviceCommand({
                action: 'tap',
                target,
                actionId: stepActionId,
                params: { x: el.center.x, y: el.center.y, durationMs: step.durationMs ?? 50 },
                timeoutMs,
              })).data;
            } else {
              throw new ProtocolError(tapRes.error.code, tapRes.error.message, tapRes.error.details);
            }
            break;
          }
          case 'type_selector': {
            const typeRes = await sendIpcCommand({
              action: 'type',
              target,
              actionId: stepActionId,
              params: {
                selector: step.selector,
                text: step.text,
                ...(step.clear ? { clear: true } : {}),
                ...(step.submit ? { submit: true } : {}),
                ...(step.mode ? { mode: step.mode } : {}),
                ...(step.delayMs !== undefined ? { delayMs: step.delayMs } : {}),
              },
              timeoutMs,
            });
            if (typeRes.ok) {
              data = typeRes.data;
            } else {
              const el = await resolveSelectorFallback(target, step.selector, timeoutMs);
              if (!el.center) throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Matched element ${el.ref} has no center coordinates.`);
              await dispatchDeviceCommand({
                action: 'tap',
                target,
                params: { x: el.center.x, y: el.center.y, durationMs: 50 },
                timeoutMs,
              });
              await sleep(speed === 'fast' ? 60 : 120);
              data = (await dispatchDeviceCommand({
                action: 'type',
                target,
                actionId: stepActionId,
                params: {
                  text: step.text,
                  ...(step.clear ? { clear: true } : {}),
                  ...(step.submit ? { submit: true } : {}),
                  ...(step.mode ? { mode: step.mode } : {}),
                  ...(step.delayMs !== undefined ? { delayMs: step.delayMs } : {}),
                },
                timeoutMs,
              })).data;
            }
            break;
          }
          case 'tap':
          case 'type':
          case 'key':
          case 'swipe':
          case 'scroll':
          case 'open_url':
          case 'clipboard': {
            const mappedAction = step.type;
            const cleanParams = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type'));
            data = (await dispatchDeviceCommand({ action: mappedAction, target, actionId: stepActionId, params: cleanParams, timeoutMs })).data;
            break;
          }
          case 'hotkey': {
            const cleanParams = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type'));
            data = (await dispatchDeviceCommand({ action: 'key', target, actionId: stepActionId, params: cleanParams, timeoutMs })).data;
            break;
          }
          case 'screenshot':
          case 'capture_series': {
            const cleanParams = Object.fromEntries(Object.entries(step).filter(([k]) => k !== 'type'));
            data = (await dispatchDeviceCommand({ action: 'screenshot', target, actionId: stepActionId, params: cleanParams, timeoutMs })).data;
            break;
          }
          default:
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unsupported workflow step type: ${step.type}`);
        }
        results.push({ index: i, type: step.type, status: 'ok', ms: Date.now() - t0, actionId: stepActionId, data });
      } catch (err) {
        const code = err instanceof ProtocolError ? err.code : ERROR_CODES.ERR_INTERNAL;
        results.push({
          index: i,
          type: step.type,
          status: 'error',
          ms: Date.now() - t0,
          actionId: stepActionId,
          error: { code, message: err.message, ...(err.details ? { details: err.details } : {}) },
        });
        if (stopOnError) {
          stoppedAt = i;
          break;
        }
      }
    }

    if (finalObserve && stoppedAt === null) {
      lastObs = await smartSettleObserve({
        target,
        maxWaitMs: speedToSettleMs(speed),
        timeoutMs,
      }).catch(() => lastObs);
    }
  } finally {
    if (keepScreenOnMinutes > 0) {
      await sendIpcCommand({
        action: 'screen_keep_awake',
        target,
        params: { action: 'off' },
        timeoutMs: 3000,
      }).catch(() => null);
    }
  }

  return {
    completed: stoppedAt === null,
    stoppedAt,
    fallback: true,
    stepCount: results.length,
    steps: results,
    finalObserve: lastObs,
  };
}

export async function runWorkflowCommand(args) {
  const { values } = parseCommandArgs(args, {
    'steps-file': { type: 'string' },
    steps: { type: 'string' },
    save: { type: 'string' },
    description: { type: 'string' },
    run: { type: 'string' },
    var: { type: 'string', multiple: true },
    'list-macros': { type: 'boolean', default: false },
    'delete-macro': { type: 'string' },
    'stop-on-error': { type: 'boolean', default: true },
    'continue-on-error': { type: 'boolean', default: false },
    'keep-screen-on-minutes': { type: 'string', default: '0' },
    'no-final-observe': { type: 'boolean', default: false },
    speed: { type: 'string', default: 'normal' },
    'action-id': { type: 'string' },
  });

  if (values.help) {
    process.stdout.write(WORKFLOW_HELP);
    return;
  }

  if (values['list-macros']) {
    const macros = await listMacros();
    printResult({
      json: values.json,
      data: { macros },
      lines: macros.length === 0
        ? ['No saved macros.']
        : macros.map((m) => `${m.name} (${m.stepCount} steps)${m.description ? ` — ${m.description}` : ''}`),
    });
    return;
  }

  if (values['delete-macro']) {
    const out = await deleteMacro({ name: values['delete-macro'] });
    printResult({
      json: values.json,
      data: out,
      lines: [`Deleted macro "${out.name}".`],
    });
    return;
  }

  const vars = values.var ? parseMacroVars(values.var) : {};
  const sourceCount = Number(Boolean(values['steps-file'])) + Number(Boolean(values.steps)) + Number(Boolean(values.run));
  if (sourceCount !== 1) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'workflow requires exactly one of --steps-file, --steps, or --run.');
  }
  if (!SPEED_TIERS.has(values.speed)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --speed "${values.speed}". Use fast, normal, or human.`);
  }

  let parsedSteps;
  let macroMeta = null;
  if (values['steps-file']) {
    const raw = await fs.readFile(path.resolve(process.cwd(), values['steps-file']), 'utf8');
    const json = JSON.parse(raw);
    parsedSteps = Array.isArray(json) ? json : json?.steps;
  } else if (values.steps) {
    const json = parseJsonOpt(values.steps, 'steps');
    parsedSteps = Array.isArray(json) ? json : json?.steps;
  } else {
    macroMeta = await loadMacro({ name: values.run, vars });
    parsedSteps = macroMeta.steps;
  }

  if (!Array.isArray(parsedSteps) || parsedSteps.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Workflow steps must be a non-empty JSON array.');
  }

  if (values.save) {
    const saved = await saveMacro({
      name: values.save,
      steps: parsedSteps,
      description: values.description,
    });
    printResult({
      json: values.json,
      data: { saved: true, macro: saved },
      lines: [`Saved macro "${saved.name}" (${saved.stepCount} steps) to ${saved.path}`],
    });
    return;
  }

  if (!values.run && Object.keys(vars).length > 0) {
    parsedSteps = applyTemplateVars(parsedSteps, vars);
  }

  const stopOnError = values['continue-on-error'] ? false : Boolean(values['stop-on-error']);
  const keepScreenOnMinutes = parseIntOpt(values['keep-screen-on-minutes'], 'keep-screen-on-minutes', { min: 0, max: 120 });
  const finalObserve = !values['no-final-observe'];
  const timeoutMs = parseTimeoutMs(values.timeout, Math.max(30_000, parsedSteps.length * 10_000));

  const params = {
    steps: parsedSteps,
    stopOnError,
    finalObserve,
    ...(keepScreenOnMinutes > 0 ? { keepScreenOnMinutes } : {}),
    ...(values['action-id'] ? { actionId: values['action-id'] } : {}),
  };
  validateCommandParams('workflow', params);

  const res = await sendIpcCommand({
    action: 'workflow',
    target: values.target,
    actionId: values['action-id'],
    params,
    timeoutMs,
  });

  let data;
  if (res.ok) {
    data = res.data || {};
  } else if (res.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND) {
    data = await runWorkflowFallback({
      steps: parsedSteps,
      stopOnError,
      finalObserve,
      keepScreenOnMinutes,
      speed: values.speed,
      target: values.target,
      timeoutMs,
    });
  } else {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'workflow failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }

  printResult({
    json: values.json,
    data,
    lines: formatWorkflowSummaryLines(data, parsedSteps.length),
  });
}

export async function runActionStatusCommand(args) {
  const { values, positionals } = parseCommandArgs(args, {
    'action-id': { type: 'string' },
  }, true);
  if (values.help) {
    process.stdout.write(ACTION_STATUS_HELP);
    return;
  }
  const actionId = values['action-id'] || positionals[0];
  if (!actionId) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'action-status requires --action-id <id> or positional <id>.');
  }

  let data = null;
  const daemonRes = await sendIpcCommand({
    action: 'daemon.action_status',
    params: { actionId },
    timeoutMs: 5000,
  });
  if (daemonRes.ok) {
    data = daemonRes.data;
  }

  // If daemon doesn't know, check device agent cache when available
  if (!data || data.status === 'unknown') {
    const agentRes = await sendIpcCommand({
      action: 'action_status',
      target: values.target,
      params: { actionId },
      timeoutMs: 5000,
    }).catch(() => null);
    if (agentRes?.ok && agentRes.data) {
      data = agentRes.data;
    }
  }

  const out = data || { actionId, status: 'unknown' };
  printResult({
    json: values.json,
    data: out,
    lines: [`Action ${out.actionId}: ${out.status}`],
  });
}

export async function runScreenKeepAwakeCommand(args) {
  const { values, positionals } = parseCommandArgs(args, {
    'timeout-min': { type: 'string' },
  }, true);
  if (values.help) {
    process.stdout.write(KEEP_AWAKE_HELP);
    return;
  }

  const action = positionals[0];
  if (!SCREEN_KEEP_AWAKE_ACTIONS.has(action)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'screen-keep-awake requires subcommand: on, off, or status.');
  }

  const params = { action };
  if (values['timeout-min'] !== undefined) {
    params.timeoutMin = parseIntOpt(values['timeout-min'], 'timeout-min', { min: 1, max: 120 });
  }

  const res = await dispatchDeviceCommand({
    action: 'screen_keep_awake',
    target: values.target,
    params,
    timeoutMs: parseTimeoutMs(values.timeout),
  });

  const data = res.data || {};
  printResult({
    json: values.json,
    data,
    lines: [
      `Keep-awake: ${data.active ? 'active' : 'inactive'}${data.supported === false ? ` (unsupported: ${data.reason || 'platform limit'})` : ''}${data.expiresAt ? ` (expires ${data.expiresAt})` : ''}`,
    ],
  });
}
