import fs from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_AUDIO_DIR,
  DEFAULT_SCREENSHOT_DIR,
  resolveOutDir,
} from '../config.js';
import { AUDIO_SOURCES, ERROR_CODES, ProtocolError, SCREENSHOT_FORMATS, SCREENSHOT_METHODS } from '../protocol/schema.js';
import {
  dispatchDeviceCommand,
  formatTimestampSlug,
  parseCommandArgs,
  parseIntOpt,
  parseTimeoutMs,
  printResult,
  sanitizeBaseName,
} from './helpers.js';

export const SCREENSHOT_HELP = `Usage: omnipilot screenshot [options]

Capture device screen PNG (or scaled JPEG / crop / frame series) and paired UI coordinate map.
Default behavior (no new flags) produces the exact v1.0.0 full-resolution PNG + paired JSON.

Options:
  --target <id|platform|name>                 Target device when multiple are connected
  --out-dir <path>                            Output directory (default: ./screenshots_omniC)
  --name <prefix>                             Base filename without extension
  --no-ui                                     Skip UI hierarchy dump
  --method <auto|accessibility|projection|desktop|browser>  Capture backend (default: auto)
  --max-width <64..4096>                      Optional downscaled width (agent-side)
  --quality <1..100>                          Optional JPEG quality (default: 80 when format=jpeg)
  --format <png|jpeg>                         Image format (default: png)
  --crop <x,y,w,h>                            Optional capture region in device pixels
  --frames <1..12>                            Capture frame series for games/motion
  --interval-ms <50..5000>                    Interval between frames in ms (default: 200)
  --contact-sheet                             Stitch frame series into a single numbered grid image
  --timeout <ms>                              Command timeout in ms (default: 15000)
  --json                                      Print machine-readable JSON output
  -h, --help                                  Show this help message
`;

export const UI_TREE_HELP = `Usage: omnipilot ui-tree [options]

Dump current UI element tree with exact bounds and center coordinates.

Options:
  --target <id|platform|name>  Target device when multiple are connected
  --out-dir <path>             Output directory (default: ./screenshots_omniC)
  --name <prefix>              Base filename without extension
  --stdout                     Write full UI JSON directly to stdout
  --include-all                Include non-interactive layout container nodes
  --timeout <ms>               Command timeout in ms (default: 15000)
  --json                       Print machine-readable JSON output
  -h, --help                   Show this help message
`;

export const AUDIO_HELP = `Usage: omnipilot audio [options]

Record internal system playback audio or microphone clip as WAV.

Options:
  --target <id|platform|name>  Target device when multiple are connected
  --duration <1..60>           Recording duration in seconds (default: 5)
  --source <internal|mic>      Audio source (default: internal)
  --out-dir <path>             Output directory (default: ./audio_omniC)
  --name <prefix>              Base filename without extension
  --timeout <ms>               Command timeout in ms
  --json                       Print machine-readable JSON output
  -h, --help                   Show this help message
`;

export async function runScreenshotCommand(args) {
  const { values } = parseCommandArgs(args, {
    'out-dir': { type: 'string', default: DEFAULT_SCREENSHOT_DIR },
    name: { type: 'string' },
    'no-ui': { type: 'boolean', default: false },
    method: { type: 'string', default: 'auto' },
    'max-width': { type: 'string' },
    quality: { type: 'string' },
    format: { type: 'string' },
    crop: { type: 'string' },
    frames: { type: 'string' },
    'interval-ms': { type: 'string' },
    'contact-sheet': { type: 'boolean', default: false },
  });

  if (values.help) {
    process.stdout.write(SCREENSHOT_HELP);
    return;
  }

  if (!SCREENSHOT_METHODS.has(values.method)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --method "${values.method}".`);
  }
  if (values.format !== undefined && !SCREENSHOT_FORMATS.has(values.format)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --format "${values.format}". Use png or jpeg.`);
  }

  const params = {
    includeUi: !values['no-ui'],
    method: values.method,
  };
  if (values['max-width'] !== undefined) {
    params.maxWidth = parseIntOpt(values['max-width'], 'max-width', { min: 64, max: 4096 });
  }
  if (values.quality !== undefined) {
    params.quality = parseIntOpt(values.quality, 'quality', { min: 1, max: 100 });
  }
  if (values.format !== undefined) {
    params.format = values.format;
  }
  if (values.crop !== undefined) {
    const parts = String(values.crop).split(',');
    if (parts.length !== 4) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Flag --crop must be "x,y,w,h", got "${values.crop}".`);
    }
    params.crop = {
      x: parseIntOpt(parts[0], 'crop.x', { min: 0, max: 100_000, required: true }),
      y: parseIntOpt(parts[1], 'crop.y', { min: 0, max: 100_000, required: true }),
      w: parseIntOpt(parts[2], 'crop.w', { min: 1, max: 100_000, required: true }),
      h: parseIntOpt(parts[3], 'crop.h', { min: 1, max: 100_000, required: true }),
    };
  }
  const frameCount = values.frames !== undefined ? parseIntOpt(values.frames, 'frames', { min: 1, max: 12 }) : 1;
  const intervalMs = values['interval-ms'] !== undefined ? parseIntOpt(values['interval-ms'], 'interval-ms', { min: 50, max: 5000 }) : 200;
  if (values.frames !== undefined) params.frames = frameCount;
  if (values['interval-ms'] !== undefined) params.intervalMs = intervalMs;
  if (values['contact-sheet']) params.contactSheet = true;

  const autoTimeout = Math.max(15_000, frameCount * (intervalMs + 1500));
  const timeoutMs = parseTimeoutMs(values.timeout, autoTimeout);
  const res = await dispatchDeviceCommand({
    action: 'screenshot',
    target: values.target,
    params,
    timeoutMs,
  });

  if (!res.binary || res.binary.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INTERNAL, 'Device returned empty screenshot binary payload.');
  }

  const outDir = resolveOutDir(values['out-dir'], DEFAULT_SCREENSHOT_DIR);
  await fs.mkdir(outDir, { recursive: true });

  const baseName = values.name !== undefined ? sanitizeBaseName(values.name) : `shot_${formatTimestampSlug()}`;
  const actualFormat = res.data?.captureTransform?.format || res.data?.format || values.format || (res.binaryMeta?.mime === 'image/jpeg' ? 'jpeg' : 'png');
  const ext = actualFormat === 'jpeg' ? 'jpg' : 'png';
  const imgName = `${baseName}.${ext}`;
  const jsonName = `${baseName}.json`;
  const imgPath = path.join(outDir, imgName);
  const jsonPath = path.join(outDir, jsonName);

  const framePaths = [];
  if (frameCount > 1 && Array.isArray(res.data?.frames) && res.data.frames.length > 0 && !res.data.contactSheet) {
    for (let i = 0; i < res.data.frames.length; i++) {
      const f = res.data.frames[i];
      if (typeof f?.base64 === 'string' && f.base64.length > 0) {
        const fExt = f.format === 'jpeg' ? 'jpg' : ext;
        const fp = path.join(outDir, `${baseName}_f${i + 1}.${fExt}`);
        await fs.writeFile(fp, Buffer.from(f.base64, 'base64'));
        framePaths.push(fp);
      }
    }
  }

  const elements = Array.isArray(res.data?.elements) ? res.data.elements : [];
  const uiPayload = {
    timestamp: res.data?.timestamp || new Date().toISOString(),
    screen: res.data?.screen || null,
    activePackage: res.data?.activePackage || null,
    activeWindow: res.data?.activeWindow || null,
    screenshotFile: imgName,
    captureMethod: res.data?.captureMethod || values.method,
    ...(res.data?.captureTransform ? { captureTransform: res.data.captureTransform } : {}),
    ...(res.data?.contactSheet ? { contactSheet: true } : {}),
    ...(framePaths.length > 0 ? { frameFiles: framePaths.map((p) => path.basename(p)) } : {}),
    ...(res.data?.screenOn !== undefined ? { screenOn: res.data.screenOn } : {}),
    ...(res.data?.keyguardLocked !== undefined ? { keyguardLocked: res.data.keyguardLocked } : {}),
    ...(res.data?.keepAwake !== undefined ? { keepAwake: res.data.keepAwake } : {}),
    elementCount: elements.length,
    elements,
  };

  await fs.writeFile(imgPath, res.binary);
  await fs.writeFile(jsonPath, `${JSON.stringify(uiPayload, null, 2)}\n`, 'utf8');

  printResult({
    json: values.json,
    data: {
      screenshot_path: imgPath,
      ui_json_path: jsonPath,
      element_count: elements.length,
      screen: uiPayload.screen,
      active_package: uiPayload.activePackage,
      active_window: uiPayload.activeWindow,
      capture_method: uiPayload.captureMethod,
      ...(uiPayload.captureTransform ? { capture_transform: uiPayload.captureTransform } : {}),
      ...(uiPayload.contactSheet ? { contact_sheet: true } : {}),
      ...(framePaths.length > 0 ? { frame_paths: framePaths } : {}),
      ...(res.data?.seriesFallback ? { series_fallback: true } : {}),
      bytes: res.binary.length,
    },
    lines: [
      `Screenshot saved: ${imgPath} (${res.binary.length} bytes)`,
      `UI map saved:     ${jsonPath} (${elements.length} elements)`,
      ...(framePaths.length > 0 ? [`Series frames:    ${framePaths.length} frame file(s) saved`] : []),
    ],
  });
}

export async function runUiTreeCommand(args) {
  const { values } = parseCommandArgs(args, {
    'out-dir': { type: 'string' },
    name: { type: 'string' },
    stdout: { type: 'boolean', default: false },
    'include-all': { type: 'boolean', default: false },
  });

  if (values.help) {
    process.stdout.write(UI_TREE_HELP);
    return;
  }

  const timeoutMs = parseTimeoutMs(values.timeout);
  const params = values['include-all'] ? { includeAll: true } : {};
  const res = await dispatchDeviceCommand({
    action: 'ui_tree',
    target: values.target,
    params,
    timeoutMs,
  });

  const elements = Array.isArray(res.data?.elements) ? res.data.elements : [];
  const uiPayload = {
    timestamp: res.data?.timestamp || new Date().toISOString(),
    screen: res.data?.screen || null,
    activePackage: res.data?.activePackage || null,
    activeWindow: res.data?.activeWindow || null,
    elementCount: elements.length,
    elements,
  };

  let uiJsonPath = null;
  if (!values.stdout || values['out-dir']) {
    const outDir = resolveOutDir(values['out-dir'], DEFAULT_SCREENSHOT_DIR);
    await fs.mkdir(outDir, { recursive: true });
    const baseName = values.name !== undefined ? sanitizeBaseName(values.name) : `ui_${formatTimestampSlug()}`;
    uiJsonPath = path.join(outDir, `${baseName}.json`);
    await fs.writeFile(uiJsonPath, `${JSON.stringify(uiPayload, null, 2)}\n`, 'utf8');
  }

  if (values.stdout && !values.json) {
    process.stdout.write(`${JSON.stringify(uiPayload, null, 2)}\n`);
    return;
  }

  printResult({
    json: values.json,
    data: {
      ui_json_path: uiJsonPath,
      ...uiPayload,
    },
    lines: [
      `UI tree saved: ${uiJsonPath} (${elements.length} elements)`,
    ],
  });
}

export async function runAudioCommand(args) {
  const { values } = parseCommandArgs(args, {
    duration: { type: 'string', default: '5' },
    source: { type: 'string', default: 'internal' },
    'out-dir': { type: 'string', default: DEFAULT_AUDIO_DIR },
    name: { type: 'string' },
  });

  if (values.help) {
    process.stdout.write(AUDIO_HELP);
    return;
  }

  const durationSec = parseIntOpt(values.duration, 'duration', { min: 1, max: 60 });
  if (!AUDIO_SOURCES.has(values.source)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid --source "${values.source}". Use "internal" or "mic".`);
  }

  const timeoutMs = parseTimeoutMs(values.timeout, Math.max(15_000, durationSec * 1000 + 10_000));
  const res = await dispatchDeviceCommand({
    action: 'audio',
    target: values.target,
    params: {
      durationSec,
      source: values.source,
    },
    timeoutMs,
  });

  if (!res.binary || res.binary.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INTERNAL, 'Device returned empty audio binary payload.');
  }

  const outDir = resolveOutDir(values['out-dir'], DEFAULT_AUDIO_DIR);
  await fs.mkdir(outDir, { recursive: true });

  const baseName = values.name !== undefined ? sanitizeBaseName(values.name) : `audio_${formatTimestampSlug()}`;
  const wavPath = path.join(outDir, `${baseName}.wav`);
  await fs.writeFile(wavPath, res.binary);

  const warning = Boolean(res.data?.drmOrOptOutWarning);
  printResult({
    json: values.json,
    data: {
      audio_path: wavPath,
      duration_sec: res.data?.durationSec ?? durationSec,
      source: res.data?.source ?? values.source,
      sample_rate: res.data?.sampleRate ?? 44100,
      drm_or_opt_out_warning: warning,
      bytes: res.binary.length,
    },
    lines: [
      `Audio saved: ${wavPath} (${res.binary.length} bytes, ${durationSec}s ${values.source})`,
      ...(warning ? ['Warning: Captured stream appears silent (target app may block internal playback capture / DRM).'] : []),
    ],
  });
}
