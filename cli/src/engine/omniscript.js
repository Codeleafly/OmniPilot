/**
 * OmniScript: flat, line-oriented micro-DSL for ultra-fast OmniPilot automation.
 *
 * Design guarantees:
 *  - Zero AST, zero recursion, zero eval()/Function(), zero external dependencies.
 *  - Parses via split('\n') + flat tokenizer + pre-linked jump array (<1ms typical).
 *  - Exact 1-indexed line numbers on every parse/runtime error.
 *  - Checks pause/abort signal between every instruction.
 *  - Hard loop & step safety caps to prevent runaway automation.
 */

import { ERROR_CODES, ProtocolError, parseKeyCombo } from '../protocol/schema.js';
import {
  computeObservationHash,
  extractTableRows,
  formatObservationDense,
  matchSelectorOnElements,
  queryElements,
} from '../protocol/observe-utils.js';
import { compileDrawBatch, compileDrawOp, estimateDrawCost } from './draw.js';
import { evaluateExpr, parseNormCoord, resolveCoordPair } from './expr.js';
import { resolveScriptVars } from '../commands/scripts.js';

export const MAX_SCRIPT_LINES = 500;
export const MAX_EXECUTED_STEPS = 2000;
export const MAX_REPEAT_COUNT = 500;
export const MAX_WHILE_ITERS = 100;

export const SCRIPT_COMMANDS = new Set([
  'launch',
  'open_url',
  'wait',
  'sleep',
  'wait_stable',
  'wait_gone',
  'wait_idle',
  'tap',
  'click',
  'long_press',
  'burst_tap',
  'hold_until',
  'type',
  'type_batch',
  'select_all_replace',
  'fill_form',
  'newline',
  'undo',
  'redo',
  'key',
  'hotkey',
  'swipe',
  'drag',
  'aim_drag',
  'scroll',
  'scroll_to',
  'swipe_to_text',
  'pinch',
  'pinch_zoom',
  'move',
  'clipboard',
  'observe',
  'screenshot',
  'region_hash',
  'watch_region',
  'highlight',
  'dismiss_if',
  'dismiss_keyboard',
  'back_until_pkg',
  'find',
  'exists',
  'count',
  'extract_text',
  'get_attr',
  'dump_table',
  'checkpoint',
  'diff_since',
  'assert',
  'assert_text',
  'assert_not_text',
  'assert_pkg',
  'assert_changed',
  'draw',
  'paint',
  'let',
  'var',
  'log',
  'if_visible',
  'if_not_visible',
  'else',
  'repeat',
  'while_visible',
  'until_visible',
  'try',
  'catch',
  'break',
  'end',
]);

const DANGEROUS_SCHEMES = ['javascript:', 'vbscript:', 'data:', 'file://'];

/**
 * Quote-aware line tokenizer that preserves JSON objects/arrays and quoted strings.
 */
export function tokenizeLine(line) {
  const tokens = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    while (i < len && (line[i] === ' ' || line[i] === '\t' || line[i] === '\r')) i += 1;
    if (i >= len) break;
    // Inline comment only when preceded by whitespace or at start
    if (line[i] === '#' || (line[i] === '/' && line[i + 1] === '/')) break;

    const ch = line[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      i += 1;
      let buf = '';
      while (i < len) {
        const c = line[i++];
        if (c === '\\' && i < len) {
          const next = line[i++];
          if (next === 'n') buf += '\n';
          else if (next === 't') buf += '\t';
          else if (next === 'r') buf += '\r';
          else buf += next;
          continue;
        }
        if (c === quote) break;
        buf += c;
      }
      tokens.push(buf);
      continue;
    }

    // Preserve inline JSON object or array as a single token
    if (ch === '{' || ch === '[') {
      const start = i;
      const openCh = ch;
      const closeCh = ch === '{' ? '}' : ']';
      let depth = 0;
      let inStr = null;
      while (i < len) {
        const c = line[i++];
        if (inStr) {
          if (c === '\\' && i < len) { i += 1; continue; }
          if (c === inStr) inStr = null;
          continue;
        }
        if (c === '"' || c === "'") { inStr = c; continue; }
        if (c === openCh) depth += 1;
        else if (c === closeCh) {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      tokens.push(line.slice(start, i));
      continue;
    }

    const start = i;
    while (i < len && line[i] !== ' ' && line[i] !== '\t' && line[i] !== '\r') i += 1;
    tokens.push(line.slice(start, i));
  }
  return tokens;
}

function interpolateVars(str, vars) {
  if (typeof str !== 'string') return str;
  return str.replace(/\$([a-zA-Z_][a-zA-Z0-9_]*)/g, (m, key) => (
    Object.hasOwn(vars, key) ? String(vars[key]) : m
  ));
}

function parseKeyValTail(tokens) {
  const flags = {};
  const positional = [];
  for (const tok of tokens) {
    const eq = tok.indexOf('=');
    if (eq > 0 && /^[a-zA-Z_][a-zA-Z0-9_-]*$/.test(tok.slice(0, eq)) && !tok.startsWith('http://') && !tok.startsWith('https://')) {
      const k = tok.slice(0, eq);
      const v = tok.slice(eq + 1);
      flags[k] = v;
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}

function parseJsonSafe(raw, lineNo, label) {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `OmniScript line ${lineNo}: invalid JSON for ${label}: ${err.message}`);
  }
}

function estimateOpMs(op) {
  const { positional, flags } = parseKeyValTail(op.args);
  switch (op.cmd) {
    case 'sleep': return Math.max(0, Math.min(60_000, Number(positional[0] ?? 100) || 100));
    case 'wait':
    case 'wait_gone': return Math.min(Number(flags.timeout ?? flags.timeoutMs ?? 800), 1500);
    case 'wait_stable':
    case 'wait_idle': return Number(flags.ms ?? flags.stableMs ?? 300) || 300;
    case 'launch': return 1200;
    case 'open_url': return 900;
    case 'tap':
    case 'click': return 120;
    case 'long_press': return Number(flags.ms ?? flags.durationMs ?? 600) || 600;
    case 'burst_tap': {
      const count = Math.max(1, Number(positional[2] ?? flags.count ?? 5) || 5);
      const interval = Math.max(0, Number(flags.interval ?? flags.intervalMs ?? 40) || 40);
      return count * (35 + interval);
    }
    case 'type':
    case 'select_all_replace': return 180;
    case 'type_batch': return Math.max(1, positional.length) * 160;
    case 'fill_form': return 400;
    case 'key':
    case 'hotkey':
    case 'newline':
    case 'undo':
    case 'redo':
    case 'dismiss_keyboard': return 80;
    case 'swipe':
    case 'drag':
    case 'aim_drag': return Number(flags.ms ?? flags.durationMs ?? 280) || 280;
    case 'scroll': return 220;
    case 'scroll_to':
    case 'swipe_to_text': return 900;
    case 'pinch':
    case 'pinch_zoom': return 350;
    case 'move': return 180;
    case 'observe':
    case 'region_hash':
    case 'find':
    case 'exists':
    case 'count':
    case 'extract_text':
    case 'get_attr':
    case 'dump_table': return 90;
    case 'screenshot': return 450;
    case 'highlight': return Number(flags.ms ?? 450) || 450;
    case 'back_until_pkg': return 600;
    case 'watch_region': return Number(flags.timeout ?? flags.timeoutMs ?? 1000) || 1000;
    case 'draw':
    case 'paint': {
      if (positional[0] && (positional[0].startsWith('{') || positional[0].startsWith('['))) {
        try {
          const parsed = JSON.parse(positional[0]);
          const ops = Array.isArray(parsed) ? parsed : [parsed];
          return estimateDrawCost(ops).estimatedMs;
        } catch {
          return 600;
        }
      }
      return 450;
    }
    default: return 10;
  }
}

/**
 * Compiles flat OmniScript source into an executable opcode list + jump links.
 */
export function parseOmniScript(source, { vars = {} } = {}) {
  const t0 = performance.now();
  if (typeof source !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'OmniScript source must be a string.');
  }
  const substituted = resolveScriptVars(source, vars);
  const rawLines = substituted.replace(/\r\n/g, '\n').split('\n');
  if (rawLines.length > MAX_SCRIPT_LINES) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `OmniScript exceeds max ${MAX_SCRIPT_LINES} lines (got ${rawLines.length}).`,
    );
  }

  const ops = [];
  const blockStack = [];
  const warnings = [];
  const errors = [];

  for (let idx = 0; idx < rawLines.length; idx++) {
    const lineNo = idx + 1;
    const trimmed = rawLines[idx].trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;

    const tokens = tokenizeLine(trimmed);
    if (tokens.length === 0) continue;

    const cmd = tokens[0].toLowerCase();
    const args = tokens.slice(1);
    if (!SCRIPT_COMMANDS.has(cmd)) {
      errors.push({ line: lineNo, code: ERROR_CODES.ERR_UNKNOWN_COMMAND, message: `Unknown OmniScript command "${cmd}".` });
      continue;
    }

    const op = {
      index: ops.length,
      line: lineNo,
      cmd,
      args,
      raw: trimmed,
    };

    if (cmd === 'if_visible' || cmd === 'if_not_visible') {
      if (args.length === 0) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: `${cmd} requires a selector/text argument.` });
      }
      blockStack.push({ type: cmd, startIndex: op.index, elseIndex: -1, line: lineNo });
    } else if (cmd === 'else') {
      const top = blockStack[blockStack.length - 1];
      if (!top || (top.type !== 'if_visible' && top.type !== 'if_not_visible')) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: '"else" without matching if_visible/if_not_visible.' });
      } else if (top.elseIndex !== -1) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: 'Duplicate "else" in the same if block.' });
      } else {
        top.elseIndex = op.index;
        ops[top.startIndex].elseIndex = op.index;
      }
    } else if (cmd === 'repeat') {
      const count = Number(args[0]);
      if (!Number.isInteger(count) || count < 1 || count > MAX_REPEAT_COUNT) {
        errors.push({
          line: lineNo,
          code: ERROR_CODES.ERR_INVALID_PAYLOAD,
          message: `repeat count must be integer 1..${MAX_REPEAT_COUNT} (got "${args[0]}").`,
        });
      }
      op.repeatCount = Math.max(1, Math.min(MAX_REPEAT_COUNT, Math.floor(count) || 1));
      blockStack.push({ type: 'repeat', startIndex: op.index, line: lineNo });
    } else if (cmd === 'while_visible' || cmd === 'until_visible') {
      if (args.length === 0) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: `${cmd} requires a selector/text argument.` });
      }
      const { flags } = parseKeyValTail(args);
      const maxIters = flags.max !== undefined ? Number(flags.max) : 25;
      if (!Number.isInteger(maxIters) || maxIters < 1 || maxIters > MAX_WHILE_ITERS) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: `${cmd} max= must be 1..${MAX_WHILE_ITERS}.` });
      }
      op.maxIters = Math.max(1, Math.min(MAX_WHILE_ITERS, Math.floor(maxIters) || 25));
      blockStack.push({ type: cmd, startIndex: op.index, line: lineNo });
    } else if (cmd === 'try') {
      blockStack.push({ type: 'try', startIndex: op.index, catchIndex: -1, line: lineNo });
    } else if (cmd === 'catch') {
      const top = blockStack[blockStack.length - 1];
      if (!top || top.type !== 'try') {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: '"catch" without matching "try".' });
      } else if (top.catchIndex !== -1) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: 'Duplicate "catch" in the same try block.' });
      } else {
        top.catchIndex = op.index;
        ops[top.startIndex].catchIndex = op.index;
      }
    } else if (cmd === 'break') {
      const hasLoop = blockStack.some((b) => b.type === 'repeat' || b.type === 'while_visible' || b.type === 'until_visible');
      if (!hasLoop) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: '"break" used outside repeat/while_visible/until_visible.' });
      }
    } else if (cmd === 'end') {
      const top = blockStack.pop();
      if (!top) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: 'Unexpected "end" without open block.' });
      } else {
        ops[top.startIndex].endIndex = op.index;
        if (top.elseIndex !== -1 && top.elseIndex !== undefined) ops[top.elseIndex].endIndex = op.index;
        if (top.catchIndex !== -1 && top.catchIndex !== undefined) ops[top.catchIndex].endIndex = op.index;
        op.blockType = top.type;
        op.startIndex = top.startIndex;
      }
    }

    // Safety lint checks
    if (cmd === 'open_url' && args[0]) {
      const lower = args[0].toLowerCase();
      if (DANGEROUS_SCHEMES.some((s) => lower.startsWith(s))) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_USER_DENIED, message: `Dangerous URL scheme blocked: "${args[0]}".` });
      } else if (lower.startsWith('http://')) {
        warnings.push({ line: lineNo, message: 'Plaintext http:// URL; prefer https:// when possible.' });
      }
    }
    if ((cmd === 'key' || cmd === 'hotkey') && args[0] && !args[0].includes('$')) {
      try {
        parseKeyCombo(args[0]);
      } catch (err) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: err.message });
      }
    }
    if (cmd === 'sleep') {
      const ms = Number(args[0]);
      if (Number.isFinite(ms) && ms > 5000) {
        warnings.push({ line: lineNo, message: `Long sleep (${ms}ms); prefer wait / wait_stable for Skydive speed.` });
      }
    }
    if ((cmd === 'draw' || cmd === 'paint') && args[0] && (args[0].startsWith('{') || args[0].startsWith('['))) {
      try {
        const parsed = JSON.parse(args[0]);
        const drawOps = Array.isArray(parsed) ? parsed : [parsed];
        for (const dop of drawOps) compileDrawOp(dop);
      } catch (err) {
        errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: `Invalid draw op: ${err.message}` });
      }
    }
    if ((cmd === 'let' || cmd === 'var') && args.length < 2) {
      errors.push({ line: lineNo, code: ERROR_CODES.ERR_INVALID_PAYLOAD, message: `${cmd} requires "<name> [=] <value>".` });
    }

    ops.push(op);
  }

  for (const unclosed of blockStack) {
    errors.push({
      line: unclosed.line,
      code: ERROR_CODES.ERR_INVALID_PAYLOAD,
      message: `Unclosed "${unclosed.type}" block (missing "end").`,
    });
  }

  // Warn about unresolved {{placeholders}}
  const unresolvedVars = [...substituted.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g)].map((m) => m[1]);
  if (unresolvedVars.length > 0) {
    warnings.push({ line: 0, message: `Unresolved template var(s): ${[...new Set(unresolvedVars)].join(', ')}` });
  }

  const parseMs = Number((performance.now() - t0).toFixed(3));
  return {
    ops,
    lineCount: rawLines.length,
    opCount: ops.length,
    parseMs,
    warnings,
    errors,
  };
}

/**
 * Dry-run / lint / cost estimator for OmniScript (never touches a device).
 */
export function lintOmniScript(source, { vars = {} } = {}) {
  const compiled = parseOmniScript(source, { vars });
  // Estimate execution time honoring repeat counts
  let estimatedMs = 0;
  let multiplier = 1;
  const multStack = [];
  for (const op of compiled.ops) {
    if (op.cmd === 'repeat') {
      multStack.push(op.repeatCount || 1);
      multiplier *= op.repeatCount || 1;
      continue;
    }
    if (op.cmd === 'end' && op.blockType === 'repeat') {
      const m = multStack.pop() || 1;
      multiplier = Math.max(1, Math.round(multiplier / m));
      continue;
    }
    estimatedMs += estimateOpMs(op) * multiplier;
  }
  const hasDraw = compiled.ops.some((o) => o.cmd === 'draw' || o.cmd === 'paint');
  return {
    ok: compiled.errors.length === 0,
    lineCount: compiled.lineCount,
    opCount: compiled.opCount,
    parseMs: compiled.parseMs,
    estimatedMs,
    estimatedSec: Number((estimatedMs / 1000).toFixed(2)),
    hasDraw,
    warnings: compiled.warnings,
    errors: compiled.errors,
    ops: compiled.ops.map((o) => ({ line: o.line, cmd: o.cmd, args: o.args })),
  };
}

function buildSelectorFromArgs(positional, flags, vars) {
  const sel = {};
  if (flags.id) sel.resourceId = interpolateVars(flags.id, vars);
  if (flags.desc) sel.contentDesc = interpolateVars(flags.desc, vars);
  if (flags.class) sel.className = interpolateVars(flags.class, vars);
  if (flags.ref) sel.ref = interpolateVars(flags.ref, vars);
  if (flags.text) sel.text = interpolateVars(flags.text, vars);
  if (flags.nth !== undefined) sel.nth = Number(flags.nth);
  if (flags.contains === 'true' || flags.contains === '1') sel.contains = true;
  if (Object.keys(sel).length === 0 && positional.length > 0) {
    const first = interpolateVars(positional[0], vars);
    if (/^e\d+$/.test(first)) sel.ref = first;
    else sel.text = first;
  }
  return sel;
}

function resolveMaybeCoordPair(positional, vars, screen) {
  if (positional.length === 1) {
    const norm = parseNormCoord(interpolateVars(positional[0], vars), { width: screen.width, height: screen.height, vars });
    if (norm) return norm;
  }
  if (positional.length >= 2) {
    const a = interpolateVars(positional[0], vars);
    const b = interpolateVars(positional[1], vars);
    const looksCoord = /^[-+\d.W H C X Y $ ( % min max round floor ceil abs clamp]/i.test(a)
      && /^[-+\d.W H C X Y $ ( % min max round floor ceil abs clamp]/i.test(b)
      && !/[a-z]{4,}/i.test(a.replace(/(?:round|floor|ceil|clamp|norm|screen_w|screen_h)/gi, ''));
    if (looksCoord) {
      return resolveCoordPair(a, b, { width: screen.width, height: screen.height, vars });
    }
  }
  return null;
}

/**
 * Executes compiled OmniScript using an injected runtime adapter (`exec`).
 * Keeping device I/O behind `exec` makes it 100% testable offline and usable from both CLI & MCP.
 */
export async function executeOmniScript(source, {
  vars: initialVars = {},
  exec,
  profile = false,
  maxSteps = MAX_EXECUTED_STEPS,
  signal = null,
} = {}) {
  const compiled = parseOmniScript(source, { vars: initialVars });
  if (compiled.errors.length > 0) {
    const first = compiled.errors[0];
    throw new ProtocolError(
      first.code || ERROR_CODES.ERR_INVALID_PAYLOAD,
      `OmniScript line ${first.line}: ${first.message}`,
      { errors: compiled.errors },
    );
  }

  const totalStart = performance.now();
  const vars = { ...initialVars };
  let screen = { width: 1080, height: 2400 };
  let lastObs = null;
  let lastHash = '';
  let checkpointObs = null;
  const logs = [];
  const stepProfiles = [];
  const loopStack = [];
  const tryStack = [];
  let executedSteps = 0;
  let totalIpcMs = 0;

  const ensureNotAborted = () => {
    if (signal?.aborted) {
      throw new ProtocolError(ERROR_CODES.ERR_PAUSED_BY_USER, 'OmniScript aborted by pause/cancel signal.');
    }
  };

  const callExec = async (action, params = {}) => {
    const t0 = performance.now();
    const res = await exec(action, params);
    const dt = performance.now() - t0;
    totalIpcMs += dt;
    if (res?.screen?.width && res?.screen?.height) {
      screen = res.screen;
      vars.screen_w = screen.width;
      vars.screen_h = screen.height;
    }
    if (res?.observation) {
      lastObs = res.observation;
      if (lastObs.hash) { lastHash = lastObs.hash; vars.last_hash = lastHash; }
      if (lastObs.activePackage) vars.last_pkg = lastObs.activePackage;
    }
    return res;
  };

  const refreshObs = async () => {
    const obs = await callExec('observe', { compact: true });
    lastObs = obs;
    if (obs?.hash) { lastHash = obs.hash; vars.last_hash = lastHash; }
    if (obs?.activePackage) vars.last_pkg = obs.activePackage;
    return obs;
  };

  const checkVisible = async (positional, flags) => {
    const obs = await refreshObs();
    const sel = buildSelectorFromArgs(positional, flags, vars);
    const hits = matchSelectorOnElements(obs?.elements || [], sel);
    return hits.length > 0;
  };

  let pc = 0;
  while (pc < compiled.ops.length) {
    ensureNotAborted();
    if (executedSteps >= maxSteps) {
      throw new ProtocolError(ERROR_CODES.ERR_TIMEOUT, `OmniScript exceeded safety cap of ${maxSteps} executed steps.`);
    }

    const op = compiled.ops[pc];
    const stepT0 = performance.now();
    const { positional, flags } = parseKeyValTail(op.args);
    executedSteps += 1;
    let jumped = false;

    try {
      switch (op.cmd) {
        case 'let':
        case 'var': {
          const name = positional[0];
          const valRaw = positional[1] === '=' ? positional.slice(2).join(' ') : positional.slice(1).join(' ');
          const interp = interpolateVars(valRaw, vars);
          let val = interp;
          if (/^[\d.+\-*/%()\sWHCXminaxroundflceabsclamp]+$/.test(interp) && /\d/.test(interp)) {
            try { val = evaluateExpr(interp, { vars: { W: screen.width, H: screen.height, CX: screen.width / 2, CY: screen.height / 2, ...vars }, axisSize: screen.width }); } catch { val = interp; }
          }
          vars[name] = val;
          break;
        }
        case 'log': {
          const msg = interpolateVars(op.args.join(' '), vars);
          logs.push({ line: op.line, message: msg });
          break;
        }
        case 'sleep': {
          const ms = Math.max(0, Math.min(60_000, Math.round(evaluateExpr(interpolateVars(positional[0] ?? '100', vars), { vars }))));
          await callExec('sleep', { durationMs: ms });
          break;
        }
        case 'launch': {
          const target = interpolateVars(positional[0] || flags.package || flags.app || '', vars);
          const isPkg = target.includes('.') && !target.includes(' ');
          await callExec('launch', {
            ...(isPkg ? { packageName: target } : { app: target }),
            waitReady: flags.waitReady !== 'false',
          });
          break;
        }
        case 'open_url': {
          await callExec('open_url', { url: interpolateVars(positional[0] || flags.url || '', vars) });
          break;
        }
        case 'observe': {
          const obs = await refreshObs();
          if (flags.format === 'dense') {
            logs.push({ line: op.line, message: formatObservationDense(obs) });
          }
          break;
        }
        case 'screenshot': {
          await callExec('screenshot', {
            ...(flags.maxWidth ? { maxWidth: Number(flags.maxWidth) } : {}),
            ...(flags.format ? { format: flags.format } : {}),
            ...(flags.name ? { name: interpolateVars(flags.name, vars) } : {}),
          });
          break;
        }
        case 'tap':
        case 'long_press': {
          const dur = op.cmd === 'long_press' ? Number(flags.ms ?? flags.durationMs ?? 600) : (flags.ms ? Number(flags.ms) : undefined);
          const pt = resolveMaybeCoordPair(positional, vars, screen);
          if (pt) {
            await callExec(op.cmd, { x: pt.x, y: pt.y, ...(dur ? { durationMs: dur } : {}), returnObserve: flags.observe === 'true' });
          } else {
            const sel = buildSelectorFromArgs(positional, flags, vars);
            await callExec(op.cmd, { selector: sel, ...(dur ? { durationMs: dur } : {}), returnObserve: flags.observe === 'true' });
          }
          break;
        }
        case 'click': {
          const pt = resolveMaybeCoordPair(positional, vars, screen);
          const button = flags.button || 'left';
          const clicks = flags.clicks ? Number(flags.clicks) : 1;
          if (pt) {
            await callExec('click', { x: pt.x, y: pt.y, button, clicks, returnObserve: flags.observe === 'true' });
          } else {
            await callExec('click', { selector: buildSelectorFromArgs(positional, flags, vars), button, clicks, returnObserve: flags.observe === 'true' });
          }
          break;
        }
        case 'burst_tap': {
          const pt = resolveMaybeCoordPair(positional.slice(0, 2), vars, screen);
          if (!pt) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'burst_tap requires x y [count].');
          const count = Math.max(1, Math.min(50, Number(positional[2] ?? flags.count ?? 5)));
          const intervalMs = Math.max(0, Math.min(10_000, Number(flags.interval ?? flags.intervalMs ?? 30)));
          await callExec('combo', { x: pt.x, y: pt.y, count, intervalMs, durationMs: Number(flags.durationMs ?? 25) });
          break;
        }
        case 'hold_until': {
          const pt = resolveMaybeCoordPair(positional.slice(0, 2), vars, screen);
          const holdMs = Math.max(100, Math.min(30_000, Number(flags.max ?? flags.ms ?? 2000)));
          if (pt) {
            await callExec('long_press', { x: pt.x, y: pt.y, durationMs: holdMs });
          } else {
            await callExec('long_press', { selector: buildSelectorFromArgs(positional, flags, vars), durationMs: holdMs });
          }
          break;
        }
        case 'type':
        case 'select_all_replace': {
          const text = interpolateVars(positional[0] ?? flags.text ?? '', vars);
          const sel = (flags.id || flags.into || flags.desc || flags.ref || flags.class)
            ? buildSelectorFromArgs(flags.into ? [flags.into] : [], {
              id: flags.id,
              desc: flags.desc,
              ref: flags.ref,
              class: flags.class,
              contains: flags.contains,
            }, vars)
            : undefined;
          await callExec('type', {
            text,
            ...(sel ? { selector: sel } : {}),
            clear: op.cmd === 'select_all_replace' ? true : flags.clear === 'true',
            submit: flags.submit === 'true',
            ...(flags.mode ? { mode: flags.mode } : {}),
            returnObserve: flags.observe === 'true',
          });
          break;
        }
        case 'type_batch': {
          for (const chunk of positional) {
            const text = interpolateVars(chunk, vars);
            await callExec('type', { text, ...(flags.mode ? { mode: flags.mode } : {}), returnObserve: false });
            if (flags.newline === 'true') await callExec('key', { key: 'ENTER', returnObserve: false });
          }
          break;
        }
        case 'fill_form': {
          const fields = parseJsonSafe(interpolateVars(positional[0] || '[]', vars), op.line, 'fill_form');
          await callExec('fill_form', { fields, submit: flags.submit === 'true' });
          break;
        }
        case 'newline':
          await callExec('key', { key: 'ENTER' });
          break;
        case 'undo':
          await callExec('key', { key: 'CTRL+Z' });
          break;
        case 'redo':
          await callExec('key', { key: 'CTRL+SHIFT+Z' });
          break;
        case 'dismiss_keyboard':
          await callExec('key', { key: 'BACK' });
          break;
        case 'key':
        case 'hotkey': {
          const k = interpolateVars(positional[0] || flags.key || '', vars);
          await callExec('key', { key: k, ...(flags.repeat ? { repeat: Number(flags.repeat) } : {}) });
          break;
        }
        case 'swipe':
        case 'drag':
        case 'aim_drag': {
          const p1 = resolveCoordPair(interpolateVars(positional[0], vars), interpolateVars(positional[1], vars), { width: screen.width, height: screen.height, vars });
          const p2 = resolveCoordPair(interpolateVars(positional[2], vars), interpolateVars(positional[3], vars), { width: screen.width, height: screen.height, vars });
          const durationMs = Number(flags.ms ?? flags.durationMs ?? (op.cmd === 'aim_drag' ? 140 : 280));
          await callExec('swipe', {
            x1: p1.x, y1: p1.y, x2: p2.x, y2: p2.y, durationMs,
            ...(op.cmd === 'drag' ? { holdStartMs: Number(flags.holdStartMs ?? 120), holdEndMs: Number(flags.holdEndMs ?? 120) } : {}),
            ...(flags.curve ? { curve: Number(flags.curve) } : {}),
          });
          break;
        }
        case 'move': {
          const pt = resolveMaybeCoordPair(positional, vars, screen);
          if (!pt) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'move requires x y.');
          await callExec('move', { x: pt.x, y: pt.y, durationMs: Number(flags.ms ?? 150) });
          break;
        }
        case 'scroll': {
          const direction = positional[0] || flags.direction || 'down';
          const amount = Number(positional[1] ?? flags.amount ?? 3);
          await callExec('scroll', { direction, amount });
          break;
        }
        case 'scroll_to':
        case 'swipe_to_text': {
          const sel = buildSelectorFromArgs(positional, flags, vars);
          const dir = flags.direction || 'down';
          const maxScrolls = Math.max(1, Math.min(25, Number(flags.max ?? 8)));
          let found = false;
          for (let s = 0; s <= maxScrolls; s++) {
            ensureNotAborted();
            const obs = await refreshObs();
            if (matchSelectorOnElements(obs?.elements || [], sel).length > 0) {
              found = true;
              break;
            }
            if (s < maxScrolls) await callExec('scroll', { direction: dir, amount: Number(flags.amount ?? 4) });
          }
          vars.found = found;
          if (!found && flags.optional !== 'true') {
            throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `scroll_to could not find ${JSON.stringify(sel)}.`);
          }
          break;
        }
        case 'pinch':
        case 'pinch_zoom': {
          const scale = Number(positional[0] ?? flags.scale ?? 1.5);
          const cx = flags.x !== undefined ? Number(flags.x) : Math.round(screen.width / 2);
          const cy = flags.y !== undefined ? Number(flags.y) : Math.round(screen.height / 2);
          await callExec('pinch', { x: cx, y: cy, scale, durationMs: Number(flags.ms ?? 280) });
          break;
        }
        case 'clipboard': {
          const action = positional[0] || 'get';
          const res = await callExec('clipboard', { action, ...(action === 'set' ? { text: interpolateVars(positional.slice(1).join(' '), vars) } : {}) });
          if (action === 'get' && res?.text !== undefined) vars.clipboard = res.text;
          break;
        }
        case 'wait': {
          const q = interpolateVars(positional[0] || flags.text || '', vars);
          const timeoutMs = Number(flags.timeout ?? flags.timeoutMs ?? 10_000);
          const res = await callExec('wait_for', {
            ...(flags.id ? { resourceId: interpolateVars(flags.id, vars) } : {}),
            ...(flags.pkg ? { packageName: interpolateVars(flags.pkg, vars) } : {}),
            ...(flags.desc ? { contentDescContains: interpolateVars(flags.desc, vars) } : {}),
            ...(!flags.id && !flags.pkg && !flags.desc && q ? { textContains: q } : {}),
            timeoutMs,
          });
          if (!res?.found) {
            throw new ProtocolError(ERROR_CODES.ERR_TIMEOUT, `wait timed out for "${q || JSON.stringify(flags)}".`);
          }
          break;
        }
        case 'wait_gone': {
          const q = interpolateVars(positional[0] || flags.text || '', vars);
          const res = await callExec('wait_for', { textGone: q, timeoutMs: Number(flags.timeout ?? 10_000) });
          if (!res?.found) throw new ProtocolError(ERROR_CODES.ERR_TIMEOUT, `wait_gone timed out for "${q}".`);
          break;
        }
        case 'wait_stable':
        case 'wait_idle': {
          const maxMs = Number(flags.timeout ?? flags.ms ?? 3000);
          const deadline = Date.now() + maxMs;
          let prevH = '';
          while (Date.now() < deadline) {
            ensureNotAborted();
            const obs = await refreshObs();
            if (prevH && obs.hash === prevH) break;
            prevH = obs.hash || '';
            await callExec('sleep', { durationMs: 80 });
          }
          break;
        }
        case 'dismiss_if': {
          const obs = await refreshObs();
          const sel = buildSelectorFromArgs(positional, flags, vars);
          const hits = matchSelectorOnElements(obs?.elements || [], sel);
          if (hits.length > 0 && hits[0].center) {
            await callExec('tap', { x: hits[0].center.x, y: hits[0].center.y, returnObserve: false });
          }
          break;
        }
        case 'back_until_pkg': {
          const wantPkg = interpolateVars(positional[0] || '', vars).toLowerCase();
          const maxBack = Math.max(1, Math.min(12, Number(flags.max ?? 5)));
          for (let i = 0; i < maxBack; i++) {
            const obs = await refreshObs();
            if (String(obs.activePackage || '').toLowerCase().includes(wantPkg)) break;
            await callExec('key', { key: 'BACK', returnObserve: false });
          }
          break;
        }
        case 'region_hash': {
          const x = Number(positional[0] ?? flags.x ?? 0);
          const y = Number(positional[1] ?? flags.y ?? 0);
          const w = Number(positional[2] ?? flags.w ?? 200);
          const h = Number(positional[3] ?? flags.h ?? 200);
          const res = await callExec('region_hash', { x, y, w, h });
          vars.region_hash = res?.hash || '';
          break;
        }
        case 'watch_region': {
          const x = Number(positional[0] ?? flags.x ?? 0);
          const y = Number(positional[1] ?? flags.y ?? 0);
          const w = Number(positional[2] ?? flags.w ?? 200);
          const h = Number(positional[3] ?? flags.h ?? 200);
          const timeoutMs = Number(flags.timeout ?? 5000);
          const initial = await callExec('region_hash', { x, y, w, h });
          const deadline = Date.now() + timeoutMs;
          let changed = false;
          while (Date.now() < deadline) {
            ensureNotAborted();
            await callExec('sleep', { durationMs: 120 });
            const curr = await callExec('region_hash', { x, y, w, h, prevHash: initial?.hash });
            if (curr?.changed || (curr?.hash && initial?.hash && curr.hash !== initial.hash)) {
              changed = true;
              vars.region_hash = curr.hash;
              break;
            }
          }
          vars.region_changed = changed;
          break;
        }
        case 'highlight': {
          const pt = resolveMaybeCoordPair(positional.slice(0, 2), vars, screen);
          if (pt) await callExec('highlight', { x: pt.x, y: pt.y, durationMs: Number(flags.ms ?? 450) });
          break;
        }
        case 'find':
        case 'exists':
        case 'count': {
          const obs = await refreshObs();
          const sel = buildSelectorFromArgs(positional, flags, vars);
          const hits = queryElements(obs?.elements || [], sel);
          vars.count = hits.length;
          vars.exists = hits.length > 0;
          if (op.cmd === 'find' && hits[0]) {
            vars.found_text = hits[0].text || hits[0].contentDesc || '';
            vars.found_x = hits[0].center?.x ?? 0;
            vars.found_y = hits[0].center?.y ?? 0;
          }
          break;
        }
        case 'extract_text': {
          const obs = await refreshObs();
          const sel = buildSelectorFromArgs(positional, flags, vars);
          const hits = queryElements(obs?.elements || [], sel);
          vars.extracted = hits.map((h) => h.text || h.contentDesc || '').filter(Boolean).join('\n');
          break;
        }
        case 'get_attr': {
          const obs = await refreshObs();
          const attr = flags.attr || positional[1] || 'text';
          const sel = buildSelectorFromArgs([positional[0]], flags, vars);
          const hits = queryElements(obs?.elements || [], sel);
          vars.attr = hits[0] ? String(hits[0][attr] ?? '') : '';
          break;
        }
        case 'dump_table': {
          const obs = await refreshObs();
          const rows = extractTableRows(obs?.elements || []);
          vars.table_rows = rows.length;
          logs.push({ line: op.line, message: JSON.stringify(rows) });
          break;
        }
        case 'checkpoint': {
          checkpointObs = await refreshObs();
          vars.checkpoint_hash = checkpointObs?.hash || '';
          break;
        }
        case 'diff_since': {
          const curr = await refreshObs();
          vars.changed = Boolean(checkpointObs && curr.hash !== checkpointObs.hash);
          break;
        }
        case 'assert':
        case 'assert_text': {
          const want = interpolateVars(positional[0] || flags.text || '', vars);
          const obs = await refreshObs();
          const hits = matchSelectorOnElements(obs?.elements || [], { text: want, contains: true });
          if (hits.length === 0) throw new ProtocolError(ERROR_CODES.ERR_TARGET_NOT_FOUND, `Assertion failed: "${want}" not visible.`);
          break;
        }
        case 'assert_not_text': {
          const forbid = interpolateVars(positional[0] || flags.text || '', vars);
          const obs = await refreshObs();
          const hits = matchSelectorOnElements(obs?.elements || [], { text: forbid, contains: true });
          if (hits.length > 0) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Assertion failed: "${forbid}" is still visible.`);
          break;
        }
        case 'assert_pkg': {
          const want = interpolateVars(positional[0] || '', vars).toLowerCase();
          const obs = await refreshObs();
          if (!String(obs.activePackage || '').toLowerCase().includes(want)) {
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Assertion failed: active package "${obs.activePackage}" does not match "${want}".`);
          }
          break;
        }
        case 'assert_changed': {
          const prev = lastHash;
          const obs = await refreshObs();
          if (prev && obs.hash === prev) {
            throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Assertion failed: screen hash did not change.');
          }
          break;
        }
        case 'draw':
        case 'paint': {
          const rawJson = interpolateVars(positional[0] || '[]', vars);
          const parsed = parseJsonSafe(rawJson, op.line, 'draw');
          const drawOps = Array.isArray(parsed) ? parsed : [parsed];
          const compiledDraw = compileDrawBatch(drawOps, {
            width: Number(flags.width ?? screen.width),
            height: Number(flags.height ?? screen.height),
            batchSize: Number(flags.batchSize ?? 8),
            gapMs: Number(flags.gapMs ?? 12),
          });
          await callExec('draw', {
            ops: drawOps,
            strokes: compiledDraw.strokes,
            batchSize: Number(flags.batchSize ?? 8),
            gapMs: Number(flags.gapMs ?? 12),
          });
          break;
        }
        case 'if_visible':
        case 'if_not_visible': {
          const visible = await checkVisible(positional, flags);
          const cond = op.cmd === 'if_visible' ? visible : !visible;
          if (!cond) {
            pc = (op.elseIndex !== undefined && op.elseIndex !== -1) ? op.elseIndex + 1 : op.endIndex + 1;
            jumped = true;
          }
          break;
        }
        case 'else': {
          pc = op.endIndex + 1;
          jumped = true;
          break;
        }
        case 'repeat': {
          loopStack.push({ type: 'repeat', startIndex: op.index, endIndex: op.endIndex, remaining: op.repeatCount - 1 });
          break;
        }
        case 'while_visible':
        case 'until_visible': {
          const visible = await checkVisible(positional, flags);
          const shouldEnter = op.cmd === 'while_visible' ? visible : !visible;
          if (!shouldEnter) {
            pc = op.endIndex + 1;
            jumped = true;
          } else {
            loopStack.push({ type: op.cmd, startIndex: op.index, endIndex: op.endIndex, remaining: op.maxIters - 1, positional, flags });
          }
          break;
        }
        case 'try': {
          tryStack.push({ catchIndex: op.catchIndex ?? -1, endIndex: op.endIndex });
          break;
        }
        case 'catch': {
          // Reached catch normally (no error) -> skip catch body
          tryStack.pop();
          pc = op.endIndex + 1;
          jumped = true;
          break;
        }
        case 'break': {
          const loop = loopStack.pop();
          if (loop) {
            pc = loop.endIndex + 1;
            jumped = true;
          }
          break;
        }
        case 'end': {
          if (op.blockType === 'repeat') {
            const top = loopStack[loopStack.length - 1];
            if (top && top.startIndex === op.startIndex && top.remaining > 0) {
              top.remaining -= 1;
              pc = top.startIndex + 1;
              jumped = true;
            } else {
              loopStack.pop();
            }
          } else if (op.blockType === 'while_visible' || op.blockType === 'until_visible') {
            const top = loopStack[loopStack.length - 1];
            if (top && top.startIndex === op.startIndex && top.remaining > 0) {
              const visible = await checkVisible(top.positional, top.flags);
              const keepGoing = op.blockType === 'while_visible' ? visible : !visible;
              if (keepGoing) {
                top.remaining -= 1;
                pc = top.startIndex + 1;
                jumped = true;
              } else {
                loopStack.pop();
              }
            } else {
              loopStack.pop();
            }
          } else if (op.blockType === 'try') {
            tryStack.pop();
          }
          break;
        }
      }
    } catch (err) {
      if (err?.code === ERROR_CODES.ERR_PAUSED_BY_USER) throw err;
      const handler = tryStack.pop();
      if (handler && handler.catchIndex !== -1) {
        vars.last_error = err?.message || String(err);
        pc = handler.catchIndex + 1;
        jumped = true;
      } else {
        throw new ProtocolError(
          err?.code || ERROR_CODES.ERR_INTERNAL,
          `OmniScript line ${op.line} (${op.cmd}): ${err?.message || String(err)}`,
          { line: op.line, cmd: op.cmd, ...(err?.details ? { details: err.details } : {}) },
        );
      }
    }

    if (profile) {
      stepProfiles.push({
        line: op.line,
        cmd: op.cmd,
        ms: Number((performance.now() - stepT0).toFixed(2)),
      });
    }

    if (!jumped) pc += 1;
  }

  const totalMs = Number((performance.now() - totalStart).toFixed(2));
  const slowestStep = stepProfiles.length > 0
    ? stepProfiles.reduce((best, s) => (s.ms > best.ms ? s : best), stepProfiles[0])
    : null;

  return {
    ok: true,
    executedSteps,
    opCount: compiled.opCount,
    parseMs: compiled.parseMs,
    totalMs,
    ipcMs: Number(totalIpcMs.toFixed(2)),
    deviceMs: Number(totalIpcMs.toFixed(2)),
    overheadMs: Number(Math.max(0, totalMs - totalIpcMs).toFixed(2)),
    vars,
    logs,
    lastHash,
    lastObserve: lastObs,
    ...(profile ? { profile: { steps: stepProfiles, slowestStep } } : {}),
  };
}

/**
 * Converts a recorded action history list into clean, reusable OmniScript lines.
 */
export function historyToOmniScript(events = [], { title = 'Recorded OmniScript' } = {}) {
  const lines = [`# ${title}`];
  for (const ev of events) {
    const p = ev.params || {};
    switch (ev.action) {
      case 'launch':
        lines.push(`launch "${p.packageName || p.app || p.component || ''}"`);
        break;
      case 'open_url':
        lines.push(`open_url "${p.url || ''}"`);
        break;
      case 'tap':
      case 'long_press':
        if (p.selector?.text) lines.push(`${ev.action} "${p.selector.text}"`);
        else if (p.selector?.resourceId) lines.push(`${ev.action} id=${p.selector.resourceId}`);
        else if (p.selector?.contentDesc) lines.push(`${ev.action} desc="${p.selector.contentDesc}"`);
        else if (Number.isFinite(p.x) && Number.isFinite(p.y)) lines.push(`${ev.action} ${p.x} ${p.y}`);
        break;
      case 'click':
        if (Number.isFinite(p.x) && Number.isFinite(p.y)) {
          lines.push(`click ${p.x} ${p.y}${p.button && p.button !== 'left' ? ` button=${p.button}` : ''}`);
        } else if (p.selector?.text) {
          lines.push(`click "${p.selector.text}"`);
        }
        break;
      case 'type':
        lines.push(`type ${JSON.stringify(p.text || '')}${p.clear ? ' clear=true' : ''}${p.submit ? ' submit=true' : ''}`);
        break;
      case 'key':
        lines.push(`key ${p.key || 'ENTER'}`);
        break;
      case 'swipe':
        lines.push(`swipe ${p.x1} ${p.y1} ${p.x2} ${p.y2} ms=${p.durationMs ?? 280}`);
        break;
      case 'scroll':
        lines.push(`scroll ${p.direction || 'down'} ${p.amount ?? 3}`);
        break;
      case 'wait_for':
        if (p.textContains || p.text) lines.push(`wait "${p.textContains || p.text}"`);
        break;
      case 'observe':
        lines.push('observe format=dense');
        break;
      case 'draw':
        if (Array.isArray(p.ops)) lines.push(`draw ${JSON.stringify(p.ops)}`);
        break;
      default:
        break;
    }
  }
  return `${lines.join('\n')}\n`;
}

// Re-export computeObservationHash for convenience in script tests
export { computeObservationHash };
