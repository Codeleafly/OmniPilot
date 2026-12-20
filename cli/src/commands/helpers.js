import { parseArgs } from 'node:util';
import { DEFAULT_TIMEOUT_MS } from '../config.js';
import { sendIpcCommand } from '../ipc/client.js';
import { ERROR_CODES, ProtocolError, validateCommandParams } from '../protocol/schema.js';

function shouldAttachDashValue(next) {
  if (typeof next !== 'string' || !next.startsWith('-') || next === '-') return false;
  // Never swallow long options (--foo) or short help/version flags (-h, -v)
  if (next.startsWith('--') || next === '-h' || next === '-v') return false;
  return true;
}

function normalizeNegativeOptionValues(args, fullOptions) {
  const out = [];
  let stopParsing = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (stopParsing) {
      out.push(arg);
      continue;
    }
    if (arg === '--') {
      stopParsing = true;
      out.push(arg);
      continue;
    }
    if (arg.startsWith('--') && !arg.includes('=')) {
      const optName = arg.slice(2);
      const spec = fullOptions[optName];
      if (spec?.type === 'string' && i + 1 < args.length && shouldAttachDashValue(args[i + 1])) {
        out.push(`${arg}=${args[i + 1]}`);
        i += 1;
        continue;
      }
    }
    out.push(arg);
  }
  return out;
}

export function parseCommandArgs(args, options = {}, allowPositionals = false) {
  const fullOptions = {
    help: { type: 'boolean', short: 'h', default: false },
    json: { type: 'boolean', default: false },
    timeout: { type: 'string' },
    target: { type: 'string' },
    ...options,
  };
  const normalizedArgs = normalizeNegativeOptionValues(args, fullOptions);
  try {
    return parseArgs({
      args: normalizedArgs,
      options: fullOptions,
      allowPositionals,
      strict: true,
    });
  } catch (err) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, err.message);
  }
}

export function parseIntOpt(value, name, { min = -Infinity, max = Infinity, required = false, defaultValue = undefined } = {}) {
  if (value === undefined) {
    if (required) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Missing required flag --${name}.`);
    }
    return defaultValue;
  }
  if (!/^-?\d+$/.test(String(value).trim())) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Flag --${name} must be an integer, got "${value}".`);
  }
  const num = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Flag --${name} must be between ${min} and ${max}.`);
  }
  return num;
}

export function parseFloatOpt(value, name, { min = -Infinity, max = Infinity, required = false, defaultValue = undefined } = {}) {
  if (value === undefined) {
    if (required) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Missing required flag --${name}.`);
    }
    return defaultValue;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || String(value).trim() === '') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Flag --${name} must be a finite number, got "${value}".`);
  }
  if (num < min || num > max) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Flag --${name} must be between ${min} and ${max}.`);
  }
  return num;
}

export function parseJsonOpt(raw, name) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid JSON for --${name}: ${err.message}`);
  }
}

export function parsePointPair(raw, flagName = 'point') {
  const parts = String(raw).split(',');
  if (parts.length !== 2) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Flag --${flagName} must be in "x,y" format, got "${raw}".`);
  }
  const x = parseIntOpt(parts[0], `${flagName}.x`, { min: 0, max: 100_000, required: true });
  const y = parseIntOpt(parts[1], `${flagName}.y`, { min: 0, max: 100_000, required: true });
  return [x, y];
}

export function parseTimeoutMs(rawTimeout, fallback = DEFAULT_TIMEOUT_MS) {
  return parseIntOpt(rawTimeout, 'timeout', { min: 100, max: 900_000, defaultValue: fallback });
}

export function formatTimestampSlug(date = new Date()) {
  const pad = (n, width = 2) => String(n).padStart(width, '0');
  const y = date.getUTCFullYear();
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mm = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  const ms = pad(date.getUTCMilliseconds(), 3);
  return `${y}${m}${d}_${hh}${mm}${ss}_${ms}`;
}

export function sanitizeBaseName(name) {
  const cleaned = String(name)
    .replace(/\.(png|json|wav)$/i, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  if (!cleaned) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid output --name "${name}".`);
  }
  return cleaned;
}

export function buildSmartConnectUrl({ host, port, publicUrl, pairingCode }) {
  let base;
  if (publicUrl) {
    const u = new URL(publicUrl);
    if (pairingCode) u.searchParams.set('code', pairingCode);
    return u.toString();
  }
  const rawHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const connectHost = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
  base = new URL(`ws://${connectHost}:${port}`);
  if (pairingCode) base.searchParams.set('code', pairingCode);
  return base.toString();
}

export async function dispatchDeviceCommand({
  action,
  params = {},
  target = undefined,
  actionId = undefined,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  binaryBuffer = null,
  binaryKind,
  binaryMime,
}) {
  validateCommandParams(action, params);
  const effActionId = actionId || params.actionId || undefined;
  const res = await sendIpcCommand({
    action,
    params,
    target,
    actionId: effActionId,
    timeoutMs,
    binaryBuffer,
    binaryKind,
    binaryMime,
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'Unknown command error.' };
    if (err.code === ERROR_CODES.ERR_TIMEOUT && effActionId) {
      const statusRes = await sendIpcCommand({
        action: 'daemon.action_status',
        params: { actionId: effActionId },
        timeoutMs: 3000,
      }).catch(() => null);
      const status = statusRes?.ok ? (statusRes.data?.status || 'unknown') : 'unknown';
      throw new ProtocolError(
        err.code,
        `${err.message} (actionId=${effActionId}, status=${status}; do NOT blind-retry)`,
        { ...(err.details || {}), actionId: effActionId, actionStatus: status },
      );
    }
    throw new ProtocolError(err.code || ERROR_CODES.ERR_INTERNAL, err.message || 'Command failed.', err.details);
  }
  return res;
}

export function printResult({ json = false, data, lines = [] }, io = { stdout: process.stdout }) {
  if (json) {
    io.stdout.write(`${JSON.stringify({ ok: true, ...data }, null, 2)}\n`);
    return;
  }
  for (const line of lines) {
    io.stdout.write(`${line}\n`);
  }
}
