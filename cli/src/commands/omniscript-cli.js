/**
 * CLI handlers for OmniScript (`omnic script`), high-speed batched drawing (`omnic draw`),
 * multi-field forms (`omnic form`), region hash (`omnic region`), highlight (`omnic highlight`),
 * System 1 UI queries (`omnic query`), and action-history replay (`omnic history`).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_TIMEOUT_MS } from '../config.js';
import { sendIpcCommand } from '../ipc/client.js';
import { compileDrawBatch } from '../engine/draw.js';
import { executeOmniScript, historyToOmniScript, lintOmniScript } from '../engine/omniscript.js';
import { extractTableRows, queryElements } from '../protocol/observe-utils.js';
import { ERROR_CODES, ProtocolError } from '../protocol/schema.js';
import {
  deleteScript,
  exportScript,
  importScript,
  listScripts,
  loadScript,
  saveScript,
} from './scripts.js';
import { parseMacroVars } from './macros.js';
import { fetchObservation } from './superfast.js';
import {
  parseCommandArgs,
  parseIntOpt,
  parseJsonOpt,
  parseTimeoutMs,
  printResult,
} from './helpers.js';

export const SCRIPT_HELP = `Usage: omnipilot script (--file <path> | --code <text> | --run <name> | --save <name> | --list | --show <name> | --delete <name> | --export <name> --out <file> | --import <name> --in <file>) [options]

Run, lint, profile, and manage flat zero-AST OmniScript micro-DSL automation scripts.

Options:
  --file <path>         Load script from a .omni file
  --code <text>         Inline OmniScript source
  --run <name>          Run a saved script from ~/.omnipilot/scripts/
  --save <name>         Save script source to ~/.omnipilot/scripts/<name>.omni
  --list                List saved scripts
  --show <name>         Print a saved script
  --delete <name>       Delete a saved script
  --export <name>       Export saved script to --out <path>
  --import <name>       Import script from --in <path>
  --var <key=value>     Template variable for {{key}} / {{key=default}} (repeatable)
  --dry-run, --lint     Validate syntax, step count, safety warnings & cost without executing
  --profile             Include per-step timing breakdown & slowest step bottleneck
  --target <dev>        Target device ID, platform, or name
  --timeout <ms>        Per-command timeout in ms
  --json                Output structured JSON
  -h, --help            Show this help message
`;

export const DRAW_HELP = `Usage: omnipilot draw (--ops '<json>' | --ops-file <path>) [options]

Execute high-speed native batched drawing/painting strokes with zero LLM round-trip per stroke.
Primitives: line, polyline, rect, fill_rect, triangle, polygon, fill_poly, circle, fill_circle,
ellipse, arc, bezier, cross, star, dot, scatter_dots, grid, spiral, svg_path, stroke_batch.

Options:
  --ops '<json>'        Inline JSON draw op object or array of draw ops
  --ops-file <path>     JSON file containing draw op array
  --width <px>          Canvas width override (for % / normalized coords)
  --height <px>         Canvas height override (for % / normalized coords)
  --batch-size <1..10>  Strokes per native gesture batch (default: 8)
  --gap-ms <0..500>     Delay between batches in ms (default: 12)
  --dry-run             Compile strokes & print cost estimate without touching device
  --target <dev>        Target device ID, platform, or name
  --timeout <ms>        Command timeout in ms
  --json                Output structured JSON
  -h, --help            Show this help message
`;

export const FORM_HELP = `Usage: omnipilot form --fields '<json>' [--submit] [--submit-selector '<json>'] [--target <dev>] [--json]

Sequentially focus, verify, and fill multiple form fields in a single call.
`;

export const REGION_HELP = `Usage: omnipilot region --x <px> --y <px> --w <px> --h <px> [--prev-hash <hex>] [--watch] [--timeout-ms <ms>] [--target <dev>] [--json]

Compute fast cropped region hash (or watch region until change) without sending full PNGs.
`;

export const HIGHLIGHT_HELP = `Usage: omnipilot highlight --x <px> --y <px> [--radius <px>] [--duration-ms <ms>] [--color <hex>] [--target <dev>] [--json]

Flash a click-through target highlight ring on screen (screenshot-excluded where supported).
`;

export const QUERY_HELP = `Usage: omnipilot query <find|exists|count|extract-text|dump-table> [--text <s>] [--content-desc <s>] [--resource-id <s>] [--class-name <s>] [--contains] [--target <dev>] [--json]

Instant System 1 UI query & data extractor over compact observe snapshot.
`;

export const HISTORY_HELP = `Usage: omnipilot history [--limit <n>] [--to-script] [--save-script <name>] [--clear] [--json]

Inspect recent daemon actions or export them as a reusable OmniScript (.omni) file.
`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export async function runScriptCommand(args) {
  const { values } = parseCommandArgs(args, {
    file: { type: 'string' },
    code: { type: 'string' },
    run: { type: 'string' },
    save: { type: 'string' },
    list: { type: 'boolean', default: false },
    show: { type: 'string' },
    delete: { type: 'string' },
    export: { type: 'string' },
    import: { type: 'string' },
    out: { type: 'string' },
    in: { type: 'string' },
    var: { type: 'string', multiple: true, default: [] },
    'dry-run': { type: 'boolean', default: false },
    lint: { type: 'boolean', default: false },
    profile: { type: 'boolean', default: false },
  });

  if (values.help) {
    process.stdout.write(SCRIPT_HELP);
    return;
  }

  if (values.list) {
    const scripts = await listScripts();
    printResult({
      json: values.json,
      data: { ok: true, count: scripts.length, scripts },
      lines: scripts.length === 0
        ? ['No saved OmniScript files.']
        : scripts.map((s) => `${s.name} (${s.lines} lines, ${s.bytes}B)${s.description ? ` — ${s.description}` : ''}`),
    });
    return;
  }

  if (values.show) {
    const s = await loadScript({ name: values.show });
    printResult({ json: values.json, data: { ok: true, ...s }, lines: [s.rawSource.trimEnd()] });
    return;
  }

  if (values.delete) {
    const d = await deleteScript({ name: values.delete });
    printResult({ json: values.json, data: { ok: true, ...d }, lines: [`Deleted script "${d.name}".`] });
    return;
  }

  if (values.export) {
    if (!values.out) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '--export requires --out <path>.');
    const res = await exportScript({ name: values.export, outFile: values.out });
    printResult({ json: values.json, data: { ok: true, ...res }, lines: [`Exported "${res.name}" to ${res.exportedTo}`] });
    return;
  }

  if (values.import) {
    if (!values.in) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '--import requires --in <path>.');
    const res = await importScript({ name: values.import, inFile: values.in });
    printResult({ json: values.json, data: { ok: true, ...res }, lines: [`Imported "${res.name}" (${res.lines} lines)`] });
    return;
  }

  const vars = parseMacroVars(values.var);
  let source = null;
  if (values.file) {
    source = await fs.readFile(path.resolve(values.file), 'utf8');
  } else if (values.code) {
    source = values.code;
  } else if (values.run) {
    const loaded = await loadScript({ name: values.run, vars });
    source = loaded.source;
  }

  if (values.save) {
    if (!source) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '--save requires --file or --code.');
    const saved = await saveScript({ name: values.save, source });
    printResult({ json: values.json, data: { ok: true, ...saved }, lines: [`Saved script "${saved.name}" (${saved.lines} lines) to ${saved.path}`] });
    return;
  }

  if (!source) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Provide --file, --code, --run, --save, --list, --show, or --delete.');
  }

  if (values['dry-run'] || values.lint) {
    const lint = lintOmniScript(source, { vars });
    printResult({
      json: values.json,
      data: lint,
      lines: [
        `OmniScript lint: ${lint.ok ? 'OK' : 'ERRORS'} (${lint.opCount} ops, parse ${lint.parseMs}ms, est ~${lint.estimatedSec}s)`,
        ...lint.warnings.map((w) => `WARN [L${w.line}]: ${w.message}`),
        ...lint.errors.map((e) => `ERR  [L${e.line}] (${e.code}): ${e.message}`),
      ],
    });
    if (!lint.ok) process.exitCode = 2;
    return;
  }

  const timeoutMs = parseTimeoutMs(values.timeout, DEFAULT_TIMEOUT_MS);
  const exec = async (action, params = {}) => {
    if (action === 'sleep') {
      await sleep(params.durationMs ?? 100);
      return { sleptMs: params.durationMs ?? 100 };
    }
    if (action === 'observe') {
      return fetchObservation({ target: values.target, compact: true, maxElements: 200, timeoutMs });
    }
    const res = await sendIpcCommand({ action, target: values.target, params, timeoutMs });
    if (!res.ok) {
      const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: `${action} failed` };
      throw new ProtocolError(err.code, err.message, err.details);
    }
    return res.data || {};
  };

  const result = await executeOmniScript(source, { vars, exec, profile: values.profile });
  const lines = [
    `OmniScript completed: ${result.executedSteps} steps, total ${result.totalMs}ms (parse ${result.parseMs}ms, ipc/device ${result.ipcMs}ms)`,
  ];
  if (result.profile?.slowestStep) {
    lines.push(`Slowest step: L${result.profile.slowestStep.line} ${result.profile.slowestStep.cmd} (${result.profile.slowestStep.ms}ms)`);
  }
  for (const log of result.logs) lines.push(`[L${log.line}] ${log.message}`);
  printResult({ json: values.json, data: result, lines });
}

export async function runDrawCommand(args) {
  const { values } = parseCommandArgs(args, {
    ops: { type: 'string' },
    'ops-file': { type: 'string' },
    width: { type: 'string' },
    height: { type: 'string' },
    'batch-size': { type: 'string', default: '8' },
    'gap-ms': { type: 'string', default: '12' },
    'dry-run': { type: 'boolean', default: false },
  });

  if (values.help) {
    process.stdout.write(DRAW_HELP);
    return;
  }

  let rawOps;
  if (values['ops-file']) {
    rawOps = JSON.parse(await fs.readFile(path.resolve(values['ops-file']), 'utf8'));
  } else if (values.ops) {
    rawOps = parseJsonOpt(values.ops, 'ops');
  } else {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Provide --ops or --ops-file.');
  }
  const ops = Array.isArray(rawOps) ? rawOps : [rawOps];
  const width = values.width ? parseIntOpt(values.width, 'width', { min: 1, max: 100_000 }) : 1080;
  const height = values.height ? parseIntOpt(values.height, 'height', { min: 1, max: 100_000 }) : 2400;
  const batchSize = parseIntOpt(values['batch-size'], 'batch-size', { min: 1, max: 10 });
  const gapMs = parseIntOpt(values['gap-ms'], 'gap-ms', { min: 0, max: 500 });

  const compiled = compileDrawBatch(ops, { width, height, batchSize, gapMs });
  if (values['dry-run']) {
    printResult({
      json: values.json,
      data: {
        ok: true,
        dryRun: true,
        opCount: compiled.opCount,
        strokeCount: compiled.strokeCount,
        totalPoints: compiled.totalPoints,
        batchCount: compiled.batchCount,
        estimatedMs: compiled.estimatedMs,
      },
      lines: [
        `Draw dry-run: ${compiled.opCount} ops -> ${compiled.strokeCount} strokes (${compiled.totalPoints} pts, ${compiled.batchCount} batches, est ~${(compiled.estimatedMs / 1000).toFixed(2)}s)`,
      ],
    });
    return;
  }

  const timeoutMs = parseTimeoutMs(values.timeout, Math.max(DEFAULT_TIMEOUT_MS, compiled.estimatedMs + 15_000));
  const t0 = performance.now();
  const res = await sendIpcCommand({
    action: 'draw',
    target: values.target,
    params: { ops, strokes: compiled.strokes, batchSize, gapMs, width, height },
    timeoutMs,
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'draw failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }
  const elapsedMs = Number((performance.now() - t0).toFixed(1));
  printResult({
    json: values.json,
    data: { ok: true, elapsedMs, strokeCount: compiled.strokeCount, batchCount: compiled.batchCount, ...(res.data || {}) },
    lines: [`Draw completed: ${compiled.strokeCount} strokes in ${elapsedMs}ms`],
  });
}

export async function runFormCommand(args) {
  const { values } = parseCommandArgs(args, {
    fields: { type: 'string' },
    submit: { type: 'boolean', default: false },
    'submit-selector': { type: 'string' },
  });
  if (values.help) { process.stdout.write(FORM_HELP); return; }
  if (!values.fields) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, '--fields JSON array is required.');
  const fields = parseJsonOpt(values.fields, 'fields');
  const submitSelector = values['submit-selector'] ? parseJsonOpt(values['submit-selector'], 'submit-selector') : undefined;
  const timeoutMs = parseTimeoutMs(values.timeout, DEFAULT_TIMEOUT_MS);
  const res = await sendIpcCommand({
    action: 'fill_form',
    target: values.target,
    params: { fields, submit: values.submit, ...(submitSelector ? { submitSelector } : {}) },
    timeoutMs,
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'fill_form failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }
  printResult({ json: values.json, data: { ok: true, ...(res.data || {}) }, lines: [`Filled ${fields.length} field(s).`] });
}

export async function runRegionCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    w: { type: 'string' },
    h: { type: 'string' },
    'prev-hash': { type: 'string' },
    watch: { type: 'boolean', default: false },
    'timeout-ms': { type: 'string', default: '5000' },
  });
  if (values.help) { process.stdout.write(REGION_HELP); return; }
  const x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000 });
  const y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000 });
  const w = parseIntOpt(values.w, 'w', { min: 1, max: 100_000 });
  const h = parseIntOpt(values.h, 'h', { min: 1, max: 100_000 });
  const timeoutMs = parseTimeoutMs(values.timeout, DEFAULT_TIMEOUT_MS);

  const firstRes = await sendIpcCommand({
    action: 'region_hash',
    target: values.target,
    params: { x, y, w, h, ...(values['prev-hash'] ? { prevHash: values['prev-hash'] } : {}) },
    timeoutMs,
  });
  if (!firstRes.ok) {
    const err = firstRes.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'region_hash failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }
  if (!values.watch) {
    printResult({
      json: values.json,
      data: { ok: true, ...(firstRes.data || {}) },
      lines: [`Region (${x},${y},${w}x${h}) hash=${firstRes.data?.hash}${firstRes.data?.changed !== undefined ? ` changed=${firstRes.data.changed}` : ''}`],
    });
    return;
  }
  const waitMs = parseIntOpt(values['timeout-ms'], 'timeout-ms', { min: 100, max: 60_000 });
  const baseHash = firstRes.data?.hash;
  const start = Date.now();
  while (Date.now() - start < waitMs) {
    await sleep(120);
    const r = await sendIpcCommand({
      action: 'region_hash',
      target: values.target,
      params: { x, y, w, h, prevHash: baseHash },
      timeoutMs,
    });
    if (r.ok && (r.data?.changed || (r.data?.hash && r.data.hash !== baseHash))) {
      printResult({
        json: values.json,
        data: { ok: true, changed: true, elapsedMs: Date.now() - start, ...(r.data || {}) },
        lines: [`Region changed after ${Date.now() - start}ms (hash=${r.data.hash})`],
      });
      return;
    }
  }
  printResult({
    json: values.json,
    data: { ok: true, changed: false, elapsedMs: Date.now() - start, hash: baseHash },
    lines: [`Region unchanged after ${waitMs}ms`],
  });
}

export async function runHighlightCommand(args) {
  const { values } = parseCommandArgs(args, {
    x: { type: 'string' },
    y: { type: 'string' },
    radius: { type: 'string', default: '36' },
    'duration-ms': { type: 'string', default: '450' },
    color: { type: 'string', default: '#22D3EE' },
  });
  if (values.help) { process.stdout.write(HIGHLIGHT_HELP); return; }
  const x = parseIntOpt(values.x, 'x', { min: 0, max: 100_000 });
  const y = parseIntOpt(values.y, 'y', { min: 0, max: 100_000 });
  const radius = parseIntOpt(values.radius, 'radius', { min: 6, max: 300 });
  const durationMs = parseIntOpt(values['duration-ms'], 'duration-ms', { min: 50, max: 5000 });
  const res = await sendIpcCommand({
    action: 'highlight',
    target: values.target,
    params: { x, y, radius, durationMs, color: values.color },
    timeoutMs: parseTimeoutMs(values.timeout, 5000),
  });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'highlight failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }
  printResult({ json: values.json, data: { ok: true, ...(res.data || {}) }, lines: [`Highlighted (${x}, ${y})`] });
}

export async function runQueryCommand(args) {
  const { values, positionals } = parseCommandArgs(args, {
    text: { type: 'string' },
    'content-desc': { type: 'string' },
    'resource-id': { type: 'string' },
    'class-name': { type: 'string' },
    contains: { type: 'boolean', default: false },
  });
  if (values.help) { process.stdout.write(QUERY_HELP); return; }
  const op = positionals[0] || 'find';
  const obs = await fetchObservation({ target: values.target, compact: true, maxElements: 500, timeoutMs: parseTimeoutMs(values.timeout, DEFAULT_TIMEOUT_MS) });
  if (op === 'dump-table') {
    const rows = extractTableRows(obs.elements || []);
    printResult({ json: values.json, data: { ok: true, rowCount: rows.length, rows }, lines: rows.map((r) => r.join(' | ')) });
    return;
  }
  const selector = {};
  if (values.text) selector.text = values.text;
  if (values['content-desc']) selector.contentDesc = values['content-desc'];
  if (values['resource-id']) selector.resourceId = values['resource-id'];
  if (values['class-name']) selector.className = values['class-name'];
  if (values.contains) selector.contains = true;
  const matches = queryElements(obs.elements || [], selector);
  if (op === 'exists') {
    printResult({ json: values.json, data: { ok: true, exists: matches.length > 0, count: matches.length }, lines: [String(matches.length > 0)] });
  } else if (op === 'count') {
    printResult({ json: values.json, data: { ok: true, count: matches.length }, lines: [String(matches.length)] });
  } else if (op === 'extract-text') {
    const texts = matches.map((m) => m.text || m.contentDesc || '').filter(Boolean);
    printResult({ json: values.json, data: { ok: true, count: texts.length, texts }, lines: texts });
  } else {
    printResult({ json: values.json, data: { ok: true, count: matches.length, matches }, lines: matches.map((m) => `[${m.ref}] ${m.text || m.contentDesc || m.className} (${m.center?.x},${m.center?.y})`) });
  }
}

export async function runHistoryCommand(args) {
  const { values } = parseCommandArgs(args, {
    limit: { type: 'string', default: '50' },
    'to-script': { type: 'boolean', default: false },
    'save-script': { type: 'string' },
    clear: { type: 'boolean', default: false },
  });
  if (values.help) { process.stdout.write(HISTORY_HELP); return; }
  const limit = parseIntOpt(values.limit, 'limit', { min: 1, max: 200 });
  const res = await sendIpcCommand({ action: 'daemon.history', params: { limit, clear: values.clear }, timeoutMs: 5000 });
  if (!res.ok) {
    const err = res.error || { code: ERROR_CODES.ERR_INTERNAL, message: 'history failed.' };
    throw new ProtocolError(err.code, err.message, err.details);
  }
  const events = res.data?.events || [];
  if (values['save-script']) {
    const script = historyToOmniScript(events);
    const saved = await saveScript({ name: values['save-script'], source: script });
    printResult({ json: values.json, data: { ok: true, ...saved, script }, lines: [`Saved ${events.length} event(s) as "${saved.name}".`] });
    return;
  }
  if (values['to-script']) {
    const script = historyToOmniScript(events);
    printResult({ json: values.json, data: { ok: true, count: events.length, script }, lines: [script.trimEnd()] });
    return;
  }
  printResult({
    json: values.json,
    data: { ok: true, count: events.length, events },
    lines: events.map((e, i) => `${i + 1}. ${e.ts} ${e.action} ${e.ok ? 'ok' : 'err'}`),
  });
}
