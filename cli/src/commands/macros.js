import fs from 'node:fs/promises';
import path from 'node:path';
import { getStateDir } from '../config.js';
import { applyTemplateVars } from '../protocol/observe-utils.js';
import { ERROR_CODES, ProtocolError, validateCommandParams } from '../protocol/schema.js';

const MACRO_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function getMacrosDir(stateDir = getStateDir()) {
  return path.join(stateDir, 'macros');
}

/**
 * Validates and sanitizes a macro name, rejecting path traversal and unsafe characters.
 */
export function sanitizeMacroName(name) {
  if (typeof name !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Macro name must be a non-empty string.');
  }
  const trimmed = name.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid macro name "${name}". Use 1-64 alphanumeric, dot, underscore, or hyphen characters (no path traversal).`,
    );
  }
  const withoutExt = trimmed.replace(/\.json$/i, '');
  if (!MACRO_NAME_RE.test(withoutExt)) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid macro name "${name}". Use 1-64 alphanumeric, dot, underscore, or hyphen characters starting with alphanumeric.`,
    );
  }
  return withoutExt;
}

export function resolveMacroPath(name, stateDir = getStateDir()) {
  const safeName = sanitizeMacroName(name);
  const macrosDir = path.resolve(getMacrosDir(stateDir));
  const resolved = path.resolve(macrosDir, `${safeName}.json`);
  const prefix = macrosDir.endsWith(path.sep) ? macrosDir : `${macrosDir}${path.sep}`;
  if (!resolved.startsWith(prefix)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Macro path escapes macros directory for "${name}".`);
  }
  return { safeName, macrosDir, filePath: resolved };
}

/**
 * Parses repeatable CLI `--var key=value` entries into a plain object.
 */
export function parseMacroVars(rawVars = []) {
  const vars = {};
  if (!Array.isArray(rawVars)) return vars;
  for (const entry of rawVars) {
    const str = String(entry);
    const eqIdx = str.indexOf('=');
    if (eqIdx <= 0) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `Invalid --var "${entry}". Expected key=value format.`,
      );
    }
    const key = str.slice(0, eqIdx).trim();
    const val = str.slice(eqIdx + 1);
    if (!/^[a-zA-Z0-9_.-]+$/.test(key)) {
      throw new ProtocolError(
        ERROR_CODES.ERR_INVALID_PAYLOAD,
        `Invalid template variable name "${key}". Use alphanumeric, dot, underscore, or hyphen.`,
      );
    }
    vars[key] = val;
  }
  return vars;
}

export async function saveMacro({ name, steps, description = undefined, stateDir = getStateDir() }) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Macro steps must be a non-empty array.');
  }
  validateCommandParams('workflow', { steps });

  const { safeName, macrosDir, filePath } = resolveMacroPath(name, stateDir);
  await fs.mkdir(macrosDir, { recursive: true, mode: 0o700 });

  const record = {
    name: safeName,
    ...(description ? { description: String(description).slice(0, 500) } : {}),
    updatedAt: new Date().toISOString(),
    steps,
  };
  await fs.writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  return {
    name: safeName,
    ...(record.description ? { description: record.description } : {}),
    stepCount: steps.length,
    updatedAt: record.updatedAt,
    path: filePath,
  };
}

export async function loadMacro({ name, vars = undefined, stateDir = getStateDir() }) {
  const { safeName, filePath } = resolveMacroPath(name, stateDir);
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Macro "${safeName}" not found.`);
    }
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Macro "${safeName}" contains invalid JSON: ${err.message}`);
  }
  const baseSteps = Array.isArray(parsed) ? parsed : parsed?.steps;
  if (!Array.isArray(baseSteps) || baseSteps.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Macro "${safeName}" has no valid steps array.`);
  }
  const steps = vars && Object.keys(vars).length > 0 ? applyTemplateVars(baseSteps, vars) : baseSteps;
  validateCommandParams('workflow', { steps });
  return {
    name: safeName,
    description: typeof parsed?.description === 'string' ? parsed.description : undefined,
    updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : undefined,
    steps,
    path: filePath,
  };
}

export async function listMacros({ stateDir = getStateDir() } = {}) {
  const macrosDir = getMacrosDir(stateDir);
  let entries;
  try {
    entries = await fs.readdir(macrosDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const baseName = entry.name.slice(0, -5);
    if (!MACRO_NAME_RE.test(baseName)) continue;
    try {
      const raw = await fs.readFile(path.join(macrosDir, entry.name), 'utf8');
      const parsed = JSON.parse(raw);
      const steps = Array.isArray(parsed) ? parsed : parsed?.steps;
      out.push({
        name: baseName,
        ...(typeof parsed?.description === 'string' ? { description: parsed.description } : {}),
        stepCount: Array.isArray(steps) ? steps.length : 0,
        ...(typeof parsed?.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
      });
    } catch {
      // Skip malformed files during listing
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export async function deleteMacro({ name, stateDir = getStateDir() }) {
  const { safeName, filePath } = resolveMacroPath(name, stateDir);
  try {
    await fs.unlink(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Macro "${safeName}" not found.`);
    }
    throw err;
  }
  return { name: safeName, deleted: true };
}
