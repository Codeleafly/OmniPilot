#!/usr/bin/env node
/**
 * OmniPilot v1.0.2 Superfast Benchmark Runner (T1–T5, zero Python / zero external deps).
 * Measures wall time, payload bytes, and screenshot count against a live paired device.
 *
 * Usage:
 *   node cli/scripts/benchmark.mjs [--target android] [--json]
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.resolve(__dirname, '../bin/omnipilot.js');

const args = process.argv.slice(2);
const targetIdx = args.indexOf('--target');
const target = targetIdx >= 0 ? args[targetIdx + 1] : null;
const asJson = args.includes('--json');

async function runOmnic(cmdArgs) {
  const full = target && !cmdArgs.includes('--target') ? [...cmdArgs, '--target', target] : cmdArgs;
  const t0 = Date.now();
  const { stdout } = await execFileAsync(process.execPath, [BIN, ...full], { maxBuffer: 16 * 1024 * 1024 });
  const ms = Date.now() - t0;
  return { ms, bytes: Buffer.byteLength(stdout, 'utf8'), stdout };
}

async function main() {
  const results = [];

  // T1: Cold compact observe (no screenshot)
  try {
    const r = await runOmnic(['observe', '--compact', '--format', 'text']);
    results.push({ id: 'T1_observe_compact_text', ok: true, ms: r.ms, bytes: r.bytes, screenshots: 0 });
  } catch (err) {
    results.push({ id: 'T1_observe_compact_text', ok: false, error: err.message });
  }

  // T1b: Diff observe
  try {
    const r = await runOmnic(['observe', '--compact', '--diff', '--format', 'text']);
    results.push({ id: 'T1b_observe_diff_text', ok: true, ms: r.ms, bytes: r.bytes, screenshots: 0 });
  } catch (err) {
    results.push({ id: 'T1b_observe_diff_text', ok: false, error: err.message });
  }

  // T2: Full screenshot retention check (PNG + paired JSON)
  try {
    const r = await runOmnic(['screenshot', '--json']);
    results.push({ id: 'T2_screenshot_full_png', ok: true, ms: r.ms, bytes: r.bytes, screenshots: 1 });
  } catch (err) {
    results.push({ id: 'T2_screenshot_full_png', ok: false, error: err.message });
  }

  // T3: Scaled JPEG thumb screenshot
  try {
    const r = await runOmnic(['screenshot', '--max-width', '540', '--format', 'jpeg', '--quality', '75', '--no-ui', '--json']);
    results.push({ id: 'T3_screenshot_thumb_jpeg', ok: true, ms: r.ms, bytes: r.bytes, screenshots: 1 });
  } catch (err) {
    results.push({ id: 'T3_screenshot_thumb_jpeg', ok: false, error: err.message });
  }

  // T4: Keep-awake status check
  try {
    const r = await runOmnic(['screen-keep-awake', 'status', '--json']);
    results.push({ id: 'T4_keep_awake_status', ok: true, ms: r.ms, bytes: r.bytes, screenshots: 0 });
  } catch (err) {
    results.push({ id: 'T4_keep_awake_status', ok: false, error: err.message });
  }

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok: true, target, results }, null, 2)}\n`);
  } else {
    process.stdout.write('OmniPilot Superfast Benchmark Results:\n');
    for (const r of results) {
      if (r.ok) {
        process.stdout.write(`  [OK] ${r.id.padEnd(28)} ${String(r.ms).padStart(5)}ms  ${String(r.bytes).padStart(7)} B  shots=${r.screenshots}\n`);
      } else {
        process.stdout.write(`  [ERR] ${r.id.padEnd(27)} ${r.error}\n`);
      }
    }
  }
}

main().catch((err) => {
  process.stderr.write(`Benchmark failed: ${err.message}\n`);
  process.exitCode = 1;
});
