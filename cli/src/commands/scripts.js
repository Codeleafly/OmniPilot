/**
 * OmniScript library manager (~/.omnipilot/scripts/<name>.omni).
 * Supports save/list/show/delete/export/import and {{var=default}} parameterization.
 * Zero external dependencies and strict path-traversal protection.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { getStateDir } from '../config.js';
import { ERROR_CODES, ProtocolError } from '../protocol/schema.js';

const SCRIPT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function getScriptsDir(stateDir = getStateDir()) {
  return path.join(stateDir, 'scripts');
}

export function sanitizeScriptName(name) {
  if (typeof name !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Script name must be a non-empty string.');
  }
  const trimmed = name.trim();
  if (!trimmed || trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid script name "${name}". Use 1-64 alphanumeric, dot, underscore, or hyphen characters.`,
    );
  }
  const withoutExt = trimmed.replace(/\.omni$/i, '');
  if (!SCRIPT_NAME_RE.test(withoutExt)) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Invalid script name "${name}". Must start with alphanumeric.`,
    );
  }
  return withoutExt;
}

export function resolveScriptPath(name, stateDir = getStateDir()) {
  const safeName = sanitizeScriptName(name);
  const scriptsDir = path.resolve(getScriptsDir(stateDir));
  const filePath = path.resolve(scriptsDir, `${safeName}.omni`);
  const prefix = scriptsDir.endsWith(path.sep) ? scriptsDir : `${scriptsDir}${path.sep}`;
  if (!filePath.startsWith(prefix)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Script path escapes scripts directory for "${name}".`);
  }
  return { safeName, scriptsDir, filePath };
}

/**
 * Resolves {{var}} and {{var=default}} placeholders inside OmniScript source text.
 */
export function resolveScriptVars(source, vars = {}) {
  if (typeof source !== 'string') return '';
  return source.replace(/\{\{\s*([a-zA-Z0-9_.-]+)(?:=([^}]*))?\s*\}\}/g, (match, key, defVal) => {
    if (vars && Object.hasOwn(vars, key) && vars[key] !== undefined && vars[key] !== null) {
      return String(vars[key]);
    }
    if (defVal !== undefined) return defVal;
    return match;
  });
}

export async function saveScript({ name, source, stateDir = getStateDir() }) {
  if (typeof source !== 'string' || source.trim().length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Script source must be non-empty.');
  }
  const { safeName, scriptsDir, filePath } = resolveScriptPath(name, stateDir);
  await fs.mkdir(scriptsDir, { recursive: true, mode: 0o700 });
  const normalized = source.replace(/\r\n/g, '\n').trimEnd() + '\n';
  await fs.writeFile(filePath, normalized, { encoding: 'utf8', mode: 0o600 });
  return {
    name: safeName,
    bytes: Buffer.byteLength(normalized, 'utf8'),
    lines: normalized.split('\n').length - 1,
    path: filePath,
  };
}

export async function loadScript({ name, vars = undefined, stateDir = getStateDir() }) {
  const { safeName, filePath } = resolveScriptPath(name, stateDir);
  let raw;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Script "${safeName}" not found.`);
    }
    throw err;
  }
  const resolved = vars ? resolveScriptVars(raw, vars) : resolveScriptVars(raw, {});
  return {
    name: safeName,
    source: resolved,
    rawSource: raw,
    path: filePath,
  };
}

export async function listScripts({ stateDir = getStateDir() } = {}) {
  const scriptsDir = getScriptsDir(stateDir);
  let entries;
  try {
    entries = await fs.readdir(scriptsDir, { withFileTypes: true });
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.omni')) continue;
    const baseName = entry.name.slice(0, -5);
    if (!SCRIPT_NAME_RE.test(baseName)) continue;
    try {
      const fullPath = path.join(scriptsDir, entry.name);
      const raw = await fs.readFile(fullPath, 'utf8');
      const st = await fs.stat(fullPath);
      const firstComment = raw.split('\n').find((l) => l.trim().startsWith('#'))?.trim().replace(/^#\s*/, '');
      out.push({
        name: baseName,
        lines: raw.trimEnd().split('\n').length,
        bytes: st.size,
        updatedAt: st.mtime.toISOString(),
        ...(firstComment ? { description: firstComment } : {}),
      });
    } catch {
      // Skip unreadable entries
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export async function deleteScript({ name, stateDir = getStateDir() }) {
  const { safeName, filePath } = resolveScriptPath(name, stateDir);
  try {
    await fs.unlink(filePath);
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Script "${safeName}" not found.`);
    }
    throw err;
  }
  return { name: safeName, deleted: true };
}

export async function exportScript({ name, outFile, stateDir = getStateDir() }) {
  const loaded = await loadScript({ name, stateDir });
  const target = path.resolve(outFile);
  await fs.writeFile(target, loaded.rawSource, 'utf8');
  return { name: loaded.name, exportedTo: target, bytes: Buffer.byteLength(loaded.rawSource, 'utf8') };
}

export async function importScript({ name, inFile, stateDir = getStateDir() }) {
  const srcPath = path.resolve(inFile);
  const raw = await fs.readFile(srcPath, 'utf8');
  return saveScript({ name, source: raw, stateDir });
}
