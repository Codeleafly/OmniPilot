import { DEFAULT_TIMEOUT_MS } from '../config.js';
import {
  ERROR_CODES,
  KEY_ACTIONS,
  MAX_COMBO_STEPS,
  MOUSE_BUTTONS,
  ProtocolError,
  SCROLL_DIRECTIONS,
  SPEED_TIERS,
  TYPE_MODES,
  parseKeyCombo,
  validateCommandParams,
} from '../protocol/schema.js';
import {
  dispatchDeviceCommand,
  parseCommandArgs,
  parseFloatOpt,
  parseIntOpt,
  parseJsonOpt,
  parsePointPair,
  parseTimeoutMs,
  printResult,
} from './helpers.js';
import { resolveSelectorFallback, smartSettleObserve, speedToSettleMs } from './superfast.js';
import { sendIpcCommand } from '../ipc/client.js';

export const INPUT_HELP = {
  tap: `Usage: omnipilot tap (--x <int> --y <int> | --text <str> | --content-desc <str> | --resource-id <str> | --ref <eN>) [--nth <n>] [--duration 50] [--speed fast|normal|human] [--observe] [--observe-diff] [--settle-ms <ms>] [--action-id <id>] [--human] [--jitter <px>] [--target <dev>] [--json]\n`,
  click: `Usage: omnipilot click (--x <int> --y <int> | --text <str> | --content-desc <str> | --ref <eN>) [--button left|right|middle] [--clicks 1] [--duration 50] [--speed fast|normal|human] [--observe] [--action-id <id>] [--human] [--jitter <px>] [--target <dev>] [--json]\n`,
  move: `Usage: omnipilot move (--x <int> --y <int> | --waypoints '[[x,y],...]') [--duration 250] [--curve <int>] [--human] [--jitter <px>] [--target <dev>] [--json]\n`,
  scroll: `Usage: omnipilot scroll [--x <int> --y <int>] (--direction up|down|left|right [--amount 3] | --dx <int> --dy <int>) [--duration 200] [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--human] [--target <dev>] [--json]\n`,
  'long-press': `Usage: omnipilot long-press (--x <int> --y <int> | --text <str> | --content-desc <str> | --ref <eN>) [--duration 600] [--observe] [--action-id <id>] [--human] [--jitter <px>] [--target <dev>] [--json]\n`,
  swipe: `Usage: omnipilot swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration 300] [--hold-start-ms 0] [--hold-end-ms 0] [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--human] [--curve <int>] [--jitter <px>] [--target <dev>] [--json]\n`,
  drag: `Usage: omnipilot drag --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--duration 300] [--hold-start-ms 150] [--hold-end-ms 100] [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--human] [--curve <int>] [--jitter <px>] [--target <dev>] [--json]\n`,
  pinch: `Usage: omnipilot pinch --x <int> --y <int> --scale <float> [--spread 250] [--duration 350] [--human] [--target <dev>] [--json]\n`,
  gesture: `Usage: omnipilot gesture (--strokes '<json>' | --segments '<json>') [--smooth] [--target <dev>] [--json]\n`,
  'multi-tap': `Usage: omnipilot multi-tap (--points '[[x1,y1],[x2,y2],...]' | --point x,y --point x,y ...) [--duration 50] [--stagger-ms 0] [--human] [--jitter <px>] [--target <dev>] [--json]\n`,
  joystick: `Usage: omnipilot joystick --x <int> --y <int> (--angle <deg> --distance <px> | --dx <int> --dy <int> | --waypoints '[[x,y],...]') [--move-ms 120] [--hold-ms 500] [--buttons '<json>'] [--human] [--jitter <px>] [--target <dev>] [--json]
  Angle convention: 0=right, 90=up, 180=left, 270=down.\n`,
  'two-finger-swipe': `Usage: omnipilot two-finger-swipe --x1 <int> --y1 <int> --x2 <int> --y2 <int> [--spacing 140] [--duration 350] [--human] [--jitter <px>] [--target <dev>] [--json]\n`,
  rotate: `Usage: omnipilot rotate --x <int> --y <int> --angle <deg> [--radius 200] [--start-angle 0] [--duration 400] [--human] [--target <dev>] [--json]\n`,
  combo: `Usage: omnipilot combo (--steps '<json>' | --x <int> --y <int> --count <1..50> [--interval-ms 40] [--duration-ms 30] [--jitter <px>] [--human]) [--repeat <1..20>] [--target <dev>] [--json]
  Step types: tap, click, move, scroll, swipe, multi_tap, wait, key, type, joystick (max ${MAX_COMBO_STEPS} steps, 60s cap).\n`,
  'rapid-tap': `Usage: omnipilot rapid-tap --x <int> --y <int> [--count 5] [--interval-ms 40] [--duration-ms 30] [--jitter <px>] [--human] [--target <dev>] [--json]\n`,
  type: `Usage: omnipilot type --text "<string>" [--into-text <str> | --into-desc <str> | --into-id <str> | --into-ref <eN>] [--into-nth <n>] [--clear] [--submit] [--mode auto|paste|step] [--delay-ms <ms>] [--speed fast|normal|human] [--observe] [--observe-diff] [--action-id <id>] [--human] [--target <dev>] [--json]\n`,
  key: `Usage: omnipilot key --key <KEY|MOD+KEY> [--action press|down|up] [--repeat 1] [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--human] [--target <dev>] [--json]
  Examples: --key HOME | --key CTRL+W | --key CTRL+SHIFT+T | --key ALT+TAB | --key UP | --key F5\n`,
  hotkey: `Usage: omnipilot hotkey --keys <MOD+KEY> [--action press|down|up] [--repeat 1] [--observe] [--observe-diff] [--settle-ms <ms>] [--speed fast|normal|human] [--action-id <id>] [--human] [--target <dev>] [--json]
  Example: omnipilot hotkey --keys CTRL+W\n`,
};

function estimateHumanDurationUpperBound(durationMs, human) {
  if (!human) return durationMs;
  if (durationMs < 200) return Math.min(180, Math.round(durationMs * 1.45) + 15);
  return Math.min(60_000, Math.round(durationMs * 1.15));
}

function resolveAutoTimeout(rawTimeout, estimatedDurationMs = 0) {
  const safeEstimated = Number.isFinite(estimatedDurationMs) && estimatedDurationMs > 0 ? estimatedDurationMs : 0;
  const autoFallback = Math.max(DEFAULT_TIMEOUT_MS, Math.ceil(safeEstimated) + 10_000);
  return parseTimeoutMs(rawTimeout, autoFallback);
}

const SELECTOR_OPTIONS = {
  text: { type: 'string' },
  'content-desc': { type: 'string' },
  'resource-id': { type: 'string' },
  'class-name': { type: 'string' },
  ref: { type: 'string' },
  nth: { type: 'string' },
};

const ACTION_SPEED_OPTIONS = {
  observe: { type: 'boolean', default: false },
  'observe-diff': { type: 'boolean', default: false },
  'settle-ms': { type: 'string' },
  speed: { type: 'string' },
  'action-id': { type: 'string' },
};

function buildSelectorFromValues(values, prefix = '') {
  const selector = {};
  const textKey = prefix ? `${prefix}-text` : 'text';
  const descKey = prefix ? `${prefix}-desc` : 'content-desc';
  const idKey = prefix ? `${prefix}-id` : 'resource-id';
  const classKey = prefix ? `${prefix}-class` : 'class-name';
  const refKey = prefix ? `${prefix}-ref` : 'ref';
  const nthKey = prefix ? `${prefix}-nth` : 'nth';

  if (values[textKey] !== undefined) selector.text = values[textKey];
  if (values[descKey] !== undefined) selector.contentDesc = values[descKey];
  if (values[idKey] !== undefined) selector.resourceId = values[idKey];
  if (values[classKey] !== undefined) selector.className = values[classKey];
  if (values[refKey] !== undefined) selector.ref = values[refKey];

  const hasField = Object.keys(selector).length > 0;
  if (!hasField) return undefined;
  if (values[nthKey] !== undefined) {
    selector.nth = parseIntOpt(values[nthKey], nthKey, { min: 0, max: 1000 });
  }
  return selector;
}

async function sendInputAction({
  action,
  params,
  target,
  json,
  rawTimeout,
  estimateDurationMs = () => 0,
  message,
  observe = false,
  observeDiff = false,
  settleMs = undefined,
  speed = undefined,
  actionId = undefined,
}) {
  if (speed !== undefined) {
    if (!SPEED_TIERS.has(speed)) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --speed "${speed}". Use fast, normal, or human.`);
    }
    params.speed = speed;
    if (speed === 'human' && params.human === undefined) {
      params.human = true;
    }
  }
  if (actionId !== undefined) {
    params.actionId = actionId;
  }
  validateCommandParams(action, params);
  const timeoutMs = resolveAutoTimeout(rawTimeout, estimateDurationMs());
  const wantObserve = Boolean(observe || observeDiff);

  let prevSnapshot = null;
  let prevHash = null;
  if (wantObserve) {
    const cachedRes = await sendIpcCommand({
      action: 'daemon.observe_cache',
      params: { action: 'get' },
      target,
      timeoutMs: 2000,
    }).catch(() => null);
    prevSnapshot = cachedRes?.ok ? (cachedRes.data?.snapshot || null) : null;
    prevHash = prevSnapshot?.hash || null;
  }

  let res;
  if (params.selector && (action === 'tap' || action === 'click' || action === 'long_press')) {
    const directRes = await sendIpcCommand({ action, params, target, actionId, timeoutMs });
    if (directRes.ok) {
      res = directRes;
    } else if (directRes.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND || directRes.error?.code === ERROR_CODES.ERR_INVALID_PAYLOAD) {
      const el = await resolveSelectorFallback(target, params.selector, timeoutMs);
      if (!el?.center) {
        throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Matched element ${el?.ref || ''} has no center coordinates.`);
      }
      const fallbackParams = { ...params, x: el.center.x, y: el.center.y };
      delete fallbackParams.selector;
      res = await dispatchDeviceCommand({ action, params: fallbackParams, target, actionId, timeoutMs });
      res.data = { ...(res.data || {}), resolvedRef: el.ref, resolvedCenter: el.center, fallback: true };
    } else {
      throw new ProtocolError(directRes.error?.code || ERROR_CODES.ERR_INTERNAL, directRes.error?.message || 'Action failed.', directRes.error?.details);
    }
  } else if (params.selector && action === 'type') {
    const directRes = await sendIpcCommand({ action, params, target, actionId, timeoutMs });
    if (directRes.ok) {
      res = directRes;
    } else if (directRes.error?.code === ERROR_CODES.ERR_UNKNOWN_COMMAND || directRes.error?.code === ERROR_CODES.ERR_INVALID_PAYLOAD) {
      const el = await resolveSelectorFallback(target, params.selector, timeoutMs);
      if (!el?.center) {
        throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Matched element ${el?.ref || ''} has no center coordinates.`);
      }
      await dispatchDeviceCommand({ action: 'tap', params: { x: el.center.x, y: el.center.y, durationMs: 50 }, target, timeoutMs });
      await new Promise((r) => setTimeout(r, speed === 'fast' ? 60 : 120));
      const fallbackParams = { ...params };
      delete fallbackParams.selector;
      res = await dispatchDeviceCommand({ action: 'type', params: fallbackParams, target, actionId, timeoutMs });
      res.data = { ...(res.data || {}), resolvedRef: el.ref, resolvedCenter: el.center, fallback: true };
    } else {
      throw new ProtocolError(directRes.error?.code || ERROR_CODES.ERR_INTERNAL, directRes.error?.message || 'Type failed.', directRes.error?.details);
    }
  } else {
    res = await dispatchDeviceCommand({ action, params, target, actionId, timeoutMs });
  }

  let obsData = null;
  if (wantObserve) {
    obsData = await smartSettleObserve({
      target,
      prevHash,
      prevSnapshot,
      diff: Boolean(observeDiff),
      maxWaitMs: speedToSettleMs(speed || 'normal', settleMs),
      timeoutMs,
    }).catch(() => null);
  }

  printResult({
    json,
    data: {
      action,
      ...(res.data || {}),
      ...(obsData ? { observation: obsData } : {}),
    },
    lines: [
      message,
      ...(obsData?.snapshotText ? [obsData.snapshotText] : []),
    ],
  });
}

export async function runTapCommand(args, { isLongPress = false } = {}) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    duration: { type: 'string' },
    human: { type: 'boolean', default: false },
    jitter: { type: 'string' },
    ...SELECTOR_OPTIONS,
    ...ACTION_SPEED_OPTIONS,
  });
  if (values.help) {
    process.stdout.write(isLongPress ? INPUT_HELP['long-press'] : INPUT_HELP.tap);
    return;
  }

  const selector = buildSelectorFromValues(values);
  const hasXY = values.x !== undefined || values.y !== undefined;
  if (selector && hasXY) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either (--x --y) or selector flags (--text/--content-desc/--resource-id/--ref), not both.');
  }

  const durationMs = parseIntOpt(values.duration, 'duration', {
    min: 1,
    max: 60_000,
    defaultValue: isLongPress ? 600 : 50,
  });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });
  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });

  const params = { durationMs };
  let label;
  if (selector) {
    params.selector = selector;
    label = `selector ${JSON.stringify(selector)}`;
  } else {
    params.x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
    params.y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
    label = `(${params.x}, ${params.y})`;
  }
  if (values.human) params.human = true;
  if (jitter !== undefined) params.jitter = jitter;

  const action = isLongPress ? 'long_press' : 'tap';
  await sendInputAction({
    action,
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => estimateHumanDurationUpperBound(durationMs, values.human),
    message: `${isLongPress ? 'Long-pressed' : 'Tapped'} ${label} for ${durationMs}ms`,
    observe: values.observe,
    observeDiff: values['observe-diff'],
    settleMs,
    speed: values.speed,
    actionId: values['action-id'],
  });
}

export async function runClickCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    button: { type: 'string', default: 'left' },
    clicks: { type: 'string', default: '1' },
    duration: { type: 'string', default: '50' },
    human: { type: 'boolean', default: false },
    jitter: { type: 'string' },
    ...SELECTOR_OPTIONS,
    ...ACTION_SPEED_OPTIONS,
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.click);
    return;
  }

  const selector = buildSelectorFromValues(values);
  const hasXY = values.x !== undefined || values.y !== undefined;
  if (selector && hasXY) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either (--x --y) or selector flags, not both.');
  }

  const button = String(values.button).toLowerCase();
  if (!MOUSE_BUTTONS.has(button)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --button "${values.button}". Allowed: left, right, middle.`);
  }
  const clicks = parseIntOpt(values.clicks, 'clicks', { min: 1, max: 5 });
  const durationMs = parseIntOpt(values.duration, 'duration', { min: 1, max: 60_000 });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });
  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });

  const params = { button, clicks, durationMs };
  let label;
  if (selector) {
    params.selector = selector;
    label = `selector ${JSON.stringify(selector)}`;
  } else {
    params.x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
    params.y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
    label = `(${params.x}, ${params.y})`;
  }
  if (values.human) params.human = true;
  if (jitter !== undefined) params.jitter = jitter;

  await sendInputAction({
    action: 'click',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => clicks * estimateHumanDurationUpperBound(durationMs, values.human) + (clicks - 1) * 100,
    message: `Clicked ${button} x${clicks} at ${label}`,
    observe: values.observe,
    observeDiff: values['observe-diff'],
    settleMs,
    speed: values.speed,
    actionId: values['action-id'],
  });
}

export async function runMoveCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    waypoints: { type: 'string' },
    duration: { type: 'string', default: '250' },
    curve: { type: 'string' },
    human: { type: 'boolean', default: false },
    jitter: { type: 'string' },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.move);
    return;
  }

  const hasXY = values.x !== undefined || values.y !== undefined;
  const hasWaypoints = values.waypoints !== undefined;
  if (hasXY === hasWaypoints) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'move requires either (--x --y) or --waypoints, not both.');
  }

  const params = {};
  let summaryTarget;
  if (hasXY) {
    params.x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
    params.y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
    summaryTarget = `(${params.x}, ${params.y})`;
  } else {
    params.waypoints = parseJsonOpt(values.waypoints, 'waypoints');
    summaryTarget = `${Array.isArray(params.waypoints) ? params.waypoints.length : 0} waypoint(s)`;
  }

  const durationMs = parseIntOpt(values.duration, 'duration', { min: 0, max: 60_000 });
  const curve = parseIntOpt(values.curve, 'curve', { min: -2_000, max: 2_000 });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });
  params.durationMs = durationMs;
  if (curve !== undefined) params.curve = curve;
  if (values.human) params.human = true;
  if (jitter !== undefined) params.jitter = jitter;

  await sendInputAction({
    action: 'move',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => estimateHumanDurationUpperBound(durationMs, values.human),
    message: `Moved pointer to ${summaryTarget} in ${durationMs}ms`,
  });
}

export async function runScrollCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    direction: { type: 'string' },
    amount: { type: 'string', default: '3' },
    dx: { type: 'string' },
    dy: { type: 'string' },
    duration: { type: 'string', default: '200' },
    human: { type: 'boolean', default: false },
    ...ACTION_SPEED_OPTIONS,
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.scroll);
    return;
  }

  const params = {};
  if (values.x !== undefined || values.y !== undefined) {
    params.x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
    params.y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
  }

  const hasDir = values.direction !== undefined;
  const hasDelta = values.dx !== undefined || values.dy !== undefined;
  if (!hasDir && !hasDelta) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'scroll requires --direction or --dx/--dy.');
  }

  let summary = '';
  if (hasDir) {
    const dir = String(values.direction).toLowerCase();
    if (!SCROLL_DIRECTIONS.has(dir)) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --direction "${values.direction}". Allowed: up, down, left, right.`);
    }
    const amount = parseIntOpt(values.amount, 'amount', { min: 1, max: 100 });
    params.direction = dir;
    params.amount = amount;
    summary = `${dir} x${amount}`;
  }
  if (hasDelta) {
    params.dx = parseIntOpt(values.dx, 'dx', { min: -100, max: 100, defaultValue: 0 });
    params.dy = parseIntOpt(values.dy, 'dy', { min: -100, max: 100, defaultValue: 0 });
    summary = `dx=${params.dx}, dy=${params.dy}`;
  }

  const durationMs = parseIntOpt(values.duration, 'duration', { min: 0, max: 60_000 });
  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });
  params.durationMs = durationMs;
  if (values.human) params.human = true;

  await sendInputAction({
    action: 'scroll',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => estimateHumanDurationUpperBound(durationMs, values.human),
    message: `Scrolled ${summary}`,
    observe: values.observe,
    observeDiff: values['observe-diff'],
    settleMs,
    speed: values.speed,
    actionId: values['action-id'],
  });
}

export async function runSwipeCommand(args, { isDrag = false } = {}) {
  const { values } = parseCommandArgs(args, {
    x1: { type: 'string' },
    y1: { type: 'string' },
    x2: { type: 'string' },
    y2: { type: 'string' },
    duration: { type: 'string', default: '300' },
    'hold-start-ms': { type: 'string' },
    'hold-end-ms': { type: 'string' },
    human: { type: 'boolean', default: false },
    curve: { type: 'string' },
    jitter: { type: 'string' },
    ...ACTION_SPEED_OPTIONS,
  });
  if (values.help) {
    process.stdout.write(isDrag ? INPUT_HELP.drag : INPUT_HELP.swipe);
    return;
  }

  const x1 = parseIntOpt(values.x1, 'x1', { min: 0, max: 100_000, required: true });
  const y1 = parseIntOpt(values.y1, 'y1', { min: 0, max: 100_000, required: true });
  const x2 = parseIntOpt(values.x2, 'x2', { min: 0, max: 100_000, required: true });
  const y2 = parseIntOpt(values.y2, 'y2', { min: 0, max: 100_000, required: true });
  const durationMs = parseIntOpt(values.duration, 'duration', { min: 1, max: 60_000 });
  const holdStartMs = parseIntOpt(values['hold-start-ms'], 'hold-start-ms', {
    min: 0,
    max: 30_000,
    defaultValue: isDrag ? 150 : undefined,
  });
  const holdEndMs = parseIntOpt(values['hold-end-ms'], 'hold-end-ms', {
    min: 0,
    max: 30_000,
    defaultValue: isDrag ? 100 : undefined,
  });
  const curve = parseIntOpt(values.curve, 'curve', { min: -2_000, max: 2_000 });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });
  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });

  const params = { x1, y1, x2, y2, durationMs };
  if (holdStartMs !== undefined) params.holdStartMs = holdStartMs;
  if (holdEndMs !== undefined) params.holdEndMs = holdEndMs;
  if (values.human) params.human = true;
  if (curve !== undefined) params.curve = curve;
  if (jitter !== undefined) params.jitter = jitter;

  const holdSuffix = (holdStartMs || holdEndMs)
    ? ` (holdStart=${holdStartMs ?? 0}ms, holdEnd=${holdEndMs ?? 0}ms)`
    : '';

  await sendInputAction({
    action: 'swipe',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () =>
      (holdStartMs ?? 0) + estimateHumanDurationUpperBound(durationMs, values.human) + (holdEndMs ?? 0),
    message: `${isDrag ? 'Dragged' : 'Swiped'} (${x1}, ${y1}) -> (${x2}, ${y2}) in ${durationMs}ms${holdSuffix}`,
    observe: values.observe,
    observeDiff: values['observe-diff'],
    settleMs,
    speed: values.speed,
    actionId: values['action-id'],
  });
}

export async function runPinchCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    scale: { type: 'string' },
    spread: { type: 'string', default: '250' },
    duration: { type: 'string', default: '350' },
    human: { type: 'boolean', default: false },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.pinch);
    return;
  }

  const x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
  const y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
  const scale = parseFloatOpt(values.scale, 'scale', { min: 0.05, max: 20, required: true });
  const spread = parseIntOpt(values.spread, 'spread', { min: 10, max: 10_000 });
  const durationMs = parseIntOpt(values.duration, 'duration', { min: 10, max: 60_000 });

  const params = { x, y, scale, spread, durationMs };
  if (values.human) params.human = true;

  await sendInputAction({
    action: 'pinch',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => estimateHumanDurationUpperBound(durationMs, values.human),
    message: `Pinched at (${x}, ${y}) scale=${scale} spread=${spread} in ${durationMs}ms`,
  });
}

function applyDefaultSmooth(strokes, defaultSmooth) {
  if (!defaultSmooth || !Array.isArray(strokes)) return strokes;
  return strokes.map((s) => (s && typeof s === 'object' && s.smooth === undefined ? { ...s, smooth: true } : s));
}

export async function runGestureCommand(args) {
  const { values } = parseCommandArgs(args, {
    strokes: { type: 'string' },
    segments: { type: 'string' },
    smooth: { type: 'boolean', default: false },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.gesture);
    return;
  }
  if (!values.strokes && !values.segments) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Missing required flag --strokes or --segments.');
  }
  if (values.strokes && values.segments) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either --strokes or --segments, not both.');
  }

  let params;
  let estimateDurationMs;
  let summary = '';

  if (values.strokes) {
    const strokes = applyDefaultSmooth(parseJsonOpt(values.strokes, 'strokes'), values.smooth);
    params = { strokes };
    estimateDurationMs = () =>
      strokes.reduce((acc, s) => Math.max(acc, (s?.startMs ?? 0) + (s?.durationMs ?? 300)), 0);
    summary = `Dispatched multi-stroke gesture (${Array.isArray(strokes) ? strokes.length : 0} strokes)`;
  } else {
    let segments = parseJsonOpt(values.segments, 'segments');
    if (values.smooth && Array.isArray(segments)) {
      segments = segments.map((seg) =>
        seg && typeof seg === 'object' ? { ...seg, strokes: applyDefaultSmooth(seg.strokes, true) } : seg,
      );
    }
    params = { segments };
    estimateDurationMs = () =>
      segments.reduce((sum, seg) => {
        const segMax = Array.isArray(seg?.strokes)
          ? seg.strokes.reduce((acc, s) => Math.max(acc, (s?.startMs ?? 0) + (s?.durationMs ?? 300)), 0)
          : 0;
        return sum + segMax;
      }, 0);
    summary = `Dispatched chained gesture (${Array.isArray(segments) ? segments.length : 0} segments)`;
  }

  await sendInputAction({
    action: 'gesture',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs,
    message: summary,
  });
}

export async function runMultiTapCommand(args) {
  const { values } = parseCommandArgs(args, {
    points: { type: 'string' },
    point: { type: 'string', multiple: true },
    duration: { type: 'string', default: '50' },
    'stagger-ms': { type: 'string', default: '0' },
    human: { type: 'boolean', default: false },
    jitter: { type: 'string' },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP['multi-tap']);
    return;
  }

  const hasPointsJson = values.points !== undefined;
  const hasPointFlags = Array.isArray(values.point) && values.point.length > 0;
  if (!hasPointsJson && !hasPointFlags) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Missing required flag --points or --point x,y.');
  }
  if (hasPointsJson && hasPointFlags) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either --points or repeated --point, not both.');
  }

  const points = hasPointsJson
    ? parseJsonOpt(values.points, 'points')
    : values.point.map((raw) => parsePointPair(raw, 'point'));

  const durationMs = parseIntOpt(values.duration, 'duration', { min: 1, max: 60_000 });
  const staggerMs = parseIntOpt(values['stagger-ms'], 'stagger-ms', { min: 0, max: 5_000 });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });

  const params = { points, durationMs, staggerMs };
  if (values.human) params.human = true;
  if (jitter !== undefined) params.jitter = jitter;

  await sendInputAction({
    action: 'multi_tap',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () =>
      Math.max(0, points.length - 1) * (staggerMs + (values.human ? 14 : 0)) +
      estimateHumanDurationUpperBound(durationMs, values.human),
    message: `Multi-tapped ${Array.isArray(points) ? points.length : 0} point(s) for ${durationMs}ms`,
  });
}

export async function runJoystickCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    angle: { type: 'string' },
    distance: { type: 'string' },
    dx: { type: 'string' },
    dy: { type: 'string' },
    waypoints: { type: 'string' },
    'move-ms': { type: 'string' },
    'hold-ms': { type: 'string', default: '500' },
    buttons: { type: 'string' },
    human: { type: 'boolean', default: false },
    jitter: { type: 'string' },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.joystick);
    return;
  }

  const x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
  const y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
  const holdMs = parseIntOpt(values['hold-ms'], 'hold-ms', { min: 0, max: 55_000 });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });

  const params = { x, y, holdMs };
  let defaultMoveMs = 120;

  if (values.angle !== undefined || values.distance !== undefined) {
    if (values.angle === undefined || values.distance === undefined) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Polar joystick mode requires both --angle and --distance.');
    }
    params.angle = parseFloatOpt(values.angle, 'angle', { min: -3_600, max: 3_600, required: true });
    params.distance = parseIntOpt(values.distance, 'distance', { min: 1, max: 5_000, required: true });
  }
  if (values.dx !== undefined || values.dy !== undefined) {
    if (values.dx === undefined || values.dy === undefined) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Delta joystick mode requires both --dx and --dy.');
    }
    params.dx = parseIntOpt(values.dx, 'dx', { min: -5_000, max: 5_000, required: true });
    params.dy = parseIntOpt(values.dy, 'dy', { min: -5_000, max: 5_000, required: true });
  }
  if (values.waypoints !== undefined) {
    params.waypoints = parseJsonOpt(values.waypoints, 'waypoints');
    if (Array.isArray(params.waypoints)) {
      defaultMoveMs = Math.max(120, params.waypoints.length * 80);
    }
  }

  const moveMs = parseIntOpt(values['move-ms'], 'move-ms', {
    min: 1,
    max: 30_000,
    defaultValue: defaultMoveMs,
  });
  params.moveMs = moveMs;

  if (values.buttons !== undefined) {
    params.buttons = parseJsonOpt(values.buttons, 'buttons');
  }
  if (values.human) params.human = true;
  if (jitter !== undefined) params.jitter = jitter;

  await sendInputAction({
    action: 'joystick',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => moveMs + holdMs,
    message: `Joystick from (${x}, ${y}) move=${moveMs}ms hold=${holdMs}ms`,
  });
}

export async function runTwoFingerSwipeCommand(args) {
  const { values } = parseCommandArgs(args, {
    x1: { type: 'string' },
    y1: { type: 'string' },
    x2: { type: 'string' },
    y2: { type: 'string' },
    spacing: { type: 'string', default: '140' },
    duration: { type: 'string', default: '350' },
    human: { type: 'boolean', default: false },
    jitter: { type: 'string' },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP['two-finger-swipe']);
    return;
  }

  const x1 = parseIntOpt(values.x1, 'x1', { min: 0, max: 100_000, required: true });
  const y1 = parseIntOpt(values.y1, 'y1', { min: 0, max: 100_000, required: true });
  const x2 = parseIntOpt(values.x2, 'x2', { min: 0, max: 100_000, required: true });
  const y2 = parseIntOpt(values.y2, 'y2', { min: 0, max: 100_000, required: true });
  const spacing = parseIntOpt(values.spacing, 'spacing', { min: 10, max: 2_000 });
  const durationMs = parseIntOpt(values.duration, 'duration', { min: 1, max: 60_000 });
  const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });

  const params = { x1, y1, x2, y2, spacing, durationMs };
  if (values.human) params.human = true;
  if (jitter !== undefined) params.jitter = jitter;

  await sendInputAction({
    action: 'two_finger_swipe',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => estimateHumanDurationUpperBound(durationMs, values.human) + (values.human ? 14 : 0),
    message: `Two-finger swiped (${x1}, ${y1}) -> (${x2}, ${y2}) spacing=${spacing} in ${durationMs}ms`,
  });
}

export async function runRotateCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    angle: { type: 'string' },
    radius: { type: 'string', default: '200' },
    'start-angle': { type: 'string', default: '0' },
    duration: { type: 'string', default: '400' },
    human: { type: 'boolean', default: false },
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.rotate);
    return;
  }

  const x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
  const y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
  const angle = parseFloatOpt(values.angle, 'angle', { min: -720, max: 720, required: true });
  const radius = parseIntOpt(values.radius, 'radius', { min: 10, max: 5_000 });
  const startAngle = parseFloatOpt(values['start-angle'], 'start-angle', { min: -3_600, max: 3_600 });
  const durationMs = parseIntOpt(values.duration, 'duration', { min: 10, max: 60_000 });

  const params = { x, y, angle, radius, startAngle, durationMs };
  if (values.human) params.human = true;

  await sendInputAction({
    action: 'rotate',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => estimateHumanDurationUpperBound(durationMs, values.human),
    message: `Rotated ${angle}deg around (${x}, ${y}) radius=${radius} in ${durationMs}ms`,
  });
}

function estimateStepsMs(steps) {
  if (!Array.isArray(steps)) return 0;
  let total = 0;
  for (const s of steps) {
    if (!s || typeof s !== 'object') continue;
    switch (s.type) {
      case 'tap':
      case 'click':
        total += estimateHumanDurationUpperBound(s.durationMs ?? 50, Boolean(s.human));
        break;
      case 'move':
        total += estimateHumanDurationUpperBound(s.durationMs ?? 200, Boolean(s.human));
        break;
      case 'scroll':
        total += estimateHumanDurationUpperBound(s.durationMs ?? 150, Boolean(s.human));
        break;
      case 'swipe':
        total += (s.holdStartMs ?? 0) + estimateHumanDurationUpperBound(s.durationMs ?? 300, Boolean(s.human)) + (s.holdEndMs ?? 0);
        break;
      case 'type': {
        const mode = s.mode ?? 'auto';
        const effDelay = s.delayMs ?? (mode === 'step' ? 35 : (s.human && mode !== 'paste' ? 42 : 0));
        const len = typeof s.text === 'string' ? Array.from(s.text).length : 0;
        total += len * (effDelay + (s.human ? 30 : 0));
        break;
      }
      case 'multi_tap':
        total +=
          (Array.isArray(s.points) ? Math.max(0, s.points.length - 1) : 0) * ((s.staggerMs ?? 0) + (s.human ? 14 : 0)) +
          estimateHumanDurationUpperBound(s.durationMs ?? 50, Boolean(s.human));
        break;
      case 'wait':
        total += s.durationMs ?? 0;
        break;
      case 'joystick':
        total += (s.moveMs ?? (Array.isArray(s.waypoints) ? Math.max(120, s.waypoints.length * 80) : 120)) + (s.holdMs ?? 500);
        break;
      default:
        break;
    }
  }
  return total;
}

export async function runComboCommand(args, { isRapidTap = false } = {}) {
  const options = isRapidTap
    ? {
        x: { type: 'string' },
        y: { type: 'string' },
        count: { type: 'string', default: '5' },
        'interval-ms': { type: 'string', default: '40' },
        'duration-ms': { type: 'string', default: '30' },
        jitter: { type: 'string' },
        human: { type: 'boolean', default: false },
      }
    : {
        steps: { type: 'string' },
        x: { type: 'string' },
        y: { type: 'string' },
        count: { type: 'string' },
        'interval-ms': { type: 'string', default: '40' },
        'duration-ms': { type: 'string', default: '30' },
        jitter: { type: 'string' },
        human: { type: 'boolean', default: false },
        repeat: { type: 'string', default: '1' },
      };

  const { values } = parseCommandArgs(args, options);
  if (values.help) {
    process.stdout.write(isRapidTap ? INPUT_HELP['rapid-tap'] : INPUT_HELP.combo);
    return;
  }

  const repeat = isRapidTap ? 1 : parseIntOpt(values.repeat, 'repeat', { min: 1, max: 20 });
  let params;
  let estimateDurationMs;
  let message;

  if (!isRapidTap && values.steps !== undefined) {
    if (values.x !== undefined || values.y !== undefined || values.count !== undefined) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Pass either --steps or burst shorthand (--x --y --count), not both.');
    }
    const steps = parseJsonOpt(values.steps, 'steps');
    params = { steps };
    if (repeat > 1) params.repeat = repeat;
    estimateDurationMs = () => estimateStepsMs(steps) * repeat;
    message = `Executed combo sequence (${Array.isArray(steps) ? steps.length : 0} steps${repeat > 1 ? `, x${repeat}` : ''})`;
  } else {
    const x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000, required: true });
    const y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000, required: true });
    const count = parseIntOpt(values.count, 'count', { min: 1, max: MAX_COMBO_STEPS, required: true });
    const intervalMs = parseIntOpt(values['interval-ms'], 'interval-ms', { min: 0, max: 10_000 });
    const durationMs = parseIntOpt(values['duration-ms'], 'duration-ms', { min: 1, max: 5_000 });
    const jitter = parseIntOpt(values.jitter, 'jitter', { min: 0, max: 200 });

    params = { x, y, count, intervalMs, durationMs };
    if (values.human) params.human = true;
    if (jitter !== undefined) params.jitter = jitter;
    if (repeat > 1) params.repeat = repeat;
    estimateDurationMs = () =>
      repeat * (count * estimateHumanDurationUpperBound(durationMs, values.human) + (count - 1) * intervalMs) +
      (repeat - 1) * intervalMs;
    message = `Rapid-tapped (${x}, ${y}) x${count}${repeat > 1 ? ` (repeat=${repeat})` : ''} (interval=${intervalMs}ms, duration=${durationMs}ms)`;
  }

  await sendInputAction({
    action: 'combo',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs,
    message,
  });
}

export async function runTypeCommand(args) {
  const { values } = parseCommandArgs(args, {
    text: { type: 'string' },
    clear: { type: 'boolean', default: false },
    submit: { type: 'boolean', default: false },
    mode: { type: 'string', default: 'auto' },
    'delay-ms': { type: 'string' },
    human: { type: 'boolean', default: false },
    'into-text': { type: 'string' },
    'into-desc': { type: 'string' },
    'into-id': { type: 'string' },
    'into-class': { type: 'string' },
    'into-ref': { type: 'string' },
    'into-nth': { type: 'string' },
    ...ACTION_SPEED_OPTIONS,
  });
  if (values.help) {
    process.stdout.write(INPUT_HELP.type);
    return;
  }
  if (values.text === undefined) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Missing required flag --text.');
  }

  const mode = String(values.mode).toLowerCase();
  if (!TYPE_MODES.has(mode)) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid --mode "${values.mode}". Allowed: ${Array.from(TYPE_MODES).join(', ')}`,
    );
  }
  const delayMs = parseIntOpt(values['delay-ms'], 'delay-ms', {
    min: 0,
    max: 2_000,
    defaultValue: mode === 'step' ? 35 : 0,
  });
  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });
  const selector = buildSelectorFromValues(values, 'into');

  const params = {
    text: values.text,
    clear: values.clear,
    submit: values.submit,
  };
  if (selector) params.selector = selector;
  if (mode !== 'auto') params.mode = mode;
  if (delayMs > 0 || values['delay-ms'] !== undefined) params.delayMs = delayMs;
  if (values.human) params.human = true;

  const charCount = Array.from(values.text).length;
  const effDelay = values['delay-ms'] !== undefined ? delayMs : (mode === 'step' ? 35 : (values.human && mode !== 'paste' ? 42 : 0));

  await sendInputAction({
    action: 'type',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => ((mode === 'step' || (values.human && mode !== 'paste')) ? charCount * (effDelay + 40) : 0),
    message: `Typed ${values.text.length} character(s) via ${mode}${selector ? ` into ${JSON.stringify(selector)}` : ''}${values.human ? ' (human)' : ''}${values.submit ? ' and submitted' : ''}`,
    observe: values.observe,
    observeDiff: values['observe-diff'],
    settleMs,
    speed: values.speed,
    actionId: values['action-id'],
  });
}

export async function runKeyCommand(args, { isHotkey = false } = {}) {
  const { values } = parseCommandArgs(args, {
    ...(isHotkey ? { keys: { type: 'string' } } : { key: { type: 'string' } }),
    action: { type: 'string', default: 'press' },
    repeat: { type: 'string', default: '1' },
    human: { type: 'boolean', default: false },
    ...ACTION_SPEED_OPTIONS,
  });
  if (values.help) {
    process.stdout.write(isHotkey ? INPUT_HELP.hotkey : INPUT_HELP.key);
    return;
  }

  const rawKey = isHotkey ? values.keys : values.key;
  if (!rawKey) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Missing required flag ${isHotkey ? '--keys' : '--key'}.`);
  }

  const parsed = parseKeyCombo(rawKey);
  const action = String(values.action).toLowerCase();
  if (!KEY_ACTIONS.has(action)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --action "${values.action}". Allowed: press, down, up.`);
  }
  const repeat = parseIntOpt(values.repeat, 'repeat', { min: 1, max: 50 });
  const settleMs = parseIntOpt(values['settle-ms'], 'settle-ms', { min: 0, max: 5000 });

  const params = {
    key: parsed.canonical,
    keys: parsed.tokens,
    ...(action !== 'press' ? { action } : {}),
    ...(repeat > 1 ? { repeat } : {}),
    ...(values.human ? { human: true } : {}),
  };

  await sendInputAction({
    action: 'key',
    params,
    target: values.target,
    json: values.json,
    rawTimeout: values.timeout,
    estimateDurationMs: () => repeat * 30,
    message: `Sent key action: ${parsed.canonical}${action !== 'press' ? ` (${action})` : ''}${repeat > 1 ? ` x${repeat}` : ''}`,
    observe: values.observe,
    observeDiff: values['observe-diff'],
    settleMs,
    speed: values.speed,
    actionId: values['action-id'],
  });
}
