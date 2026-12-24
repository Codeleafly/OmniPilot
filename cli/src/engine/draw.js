/**
 * High-speed deterministic batched drawing & painting geometry compiler for OmniPilot.
 * Zero external dependencies. Turns vector/raster shapes (including fill_rect scanlines,
 * stars, scatter_dots, spirals, bezier curves, and lite SVG paths) into compact native
 * stroke batches so AI agents paint complex scenes in seconds instead of hours.
 */

import { ERROR_CODES, ProtocolError } from '../protocol/schema.js';
import { resolveAxisValue } from './expr.js';

export const DRAW_OP_TYPES = new Set([
  'line',
  'polyline',
  'rect',
  'fill_rect',
  'triangle',
  'polygon',
  'fill_poly',
  'circle',
  'fill_circle',
  'ellipse',
  'arc',
  'bezier',
  'cross',
  'star',
  'dot',
  'scatter_dots',
  'grid',
  'spiral',
  'svg_path',
  'stroke_batch',
]);

export const MAX_DRAW_OPS = 200;
export const MAX_STROKES_PER_CALL = 2000;
export const MAX_POINTS_PER_STROKE = 240;

/**
 * Deterministic fast PRNG (Mulberry32) so scatter_dots / paintings are 100% reproducible.
 */
export function createSeededRng(seed = 42) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampPt(x, y, maxX = 100_000, maxY = 100_000) {
  return [
    Math.max(0, Math.min(maxX, Math.round(x))),
    Math.max(0, Math.min(maxY, Math.round(y))),
  ];
}

function resolvePt(pt, width, height, normalized) {
  if (!Array.isArray(pt) || pt.length !== 2) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Draw point must be [x, y].');
  }
  return clampPt(
    resolveAxisValue(pt[0], width, { normalized }),
    resolveAxisValue(pt[1], height, { normalized }),
    Math.max(100_000, width),
    Math.max(100_000, height),
  );
}

function sampleQuadBezier(p0, p1, p2, steps = 16) {
  const n = Math.max(2, Math.min(64, Math.round(steps)));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const inv = 1 - t;
    out.push(clampPt(
      inv * inv * p0[0] + 2 * inv * t * p1[0] + t * t * p2[0],
      inv * inv * p0[1] + 2 * inv * t * p1[1] + t * t * p2[1],
    ));
  }
  return out;
}

function sampleCubicBezier(p0, p1, p2, p3, steps = 20) {
  const n = Math.max(2, Math.min(64, Math.round(steps)));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const inv = 1 - t;
    out.push(clampPt(
      inv * inv * inv * p0[0] + 3 * inv * inv * t * p1[0] + 3 * inv * t * t * p2[0] + t * t * t * p3[0],
      inv * inv * inv * p0[1] + 3 * inv * inv * t * p1[1] + 3 * inv * t * t * p2[1] + t * t * t * p3[1],
    ));
  }
  return out;
}

/**
 * Lite SVG path parser supporting M/m, L/l, H/h, V/v, Q/q, C/c, Z/z commands.
 * Returns an array of point polylines.
 */
export function parseSvgPathLite(d, { offsetX = 0, offsetY = 0, scaleX = 1, scaleY = 1, curveSteps = 12 } = {}) {
  if (typeof d !== 'string' || d.trim().length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'svg_path requires non-empty string "d".');
  }
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g);
  if (!tokens) return [];

  const strokes = [];
  let current = null;
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let cmd = '';
  let i = 0;

  const xf = (x, y) => clampPt(offsetX + x * scaleX, offsetY + y * scaleY);
  const nextNum = () => {
    const v = Number(tokens[i++]);
    if (!Number.isFinite(v)) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid number in svg_path near token "${tokens[i - 1]}".`);
    }
    return v;
  };
  const isCmd = (tok) => typeof tok === 'string' && /^[a-zA-Z]$/.test(tok);

  while (i < tokens.length) {
    if (isCmd(tokens[i])) {
      cmd = tokens[i++];
    } else if (!cmd) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `svg_path must start with a command letter, got "${tokens[i]}".`);
    }

    switch (cmd) {
      case 'M':
      case 'm': {
        const x = nextNum();
        const y = nextNum();
        cx = cmd === 'm' ? cx + x : x;
        cy = cmd === 'm' ? cy + y : y;
        sx = cx;
        sy = cy;
        if (current && current.length > 0) strokes.push(current);
        current = [xf(cx, cy)];
        cmd = cmd === 'm' ? 'l' : 'L';
        break;
      }
      case 'L':
      case 'l': {
        const x = nextNum();
        const y = nextNum();
        cx = cmd === 'l' ? cx + x : x;
        cy = cmd === 'l' ? cy + y : y;
        if (!current) current = [xf(cx, cy)];
        else current.push(xf(cx, cy));
        break;
      }
      case 'H':
      case 'h': {
        const x = nextNum();
        cx = cmd === 'h' ? cx + x : x;
        if (!current) current = [xf(cx, cy)];
        else current.push(xf(cx, cy));
        break;
      }
      case 'V':
      case 'v': {
        const y = nextNum();
        cy = cmd === 'v' ? cy + y : y;
        if (!current) current = [xf(cx, cy)];
        else current.push(xf(cx, cy));
        break;
      }
      case 'Q':
      case 'q': {
        const x1 = nextNum();
        const y1 = nextNum();
        const x = nextNum();
        const y = nextNum();
        const p0 = xf(cx, cy);
        const c1x = cmd === 'q' ? cx + x1 : x1;
        const c1y = cmd === 'q' ? cy + y1 : y1;
        const nx = cmd === 'q' ? cx + x : x;
        const ny = cmd === 'q' ? cy + y : y;
        const pts = sampleQuadBezier(p0, xf(c1x, c1y), xf(nx, ny), curveSteps);
        if (!current) current = pts;
        else current.push(...pts.slice(1));
        cx = nx;
        cy = ny;
        break;
      }
      case 'C':
      case 'c': {
        const x1 = nextNum();
        const y1 = nextNum();
        const x2 = nextNum();
        const y2 = nextNum();
        const x = nextNum();
        const y = nextNum();
        const p0 = xf(cx, cy);
        const c1x = cmd === 'c' ? cx + x1 : x1;
        const c1y = cmd === 'c' ? cy + y1 : y1;
        const c2x = cmd === 'c' ? cx + x2 : x2;
        const c2y = cmd === 'c' ? cy + y2 : y2;
        const nx = cmd === 'c' ? cx + x : x;
        const ny = cmd === 'c' ? cy + y : y;
        const pts = sampleCubicBezier(p0, xf(c1x, c1y), xf(c2x, c2y), xf(nx, ny), curveSteps);
        if (!current) current = pts;
        else current.push(...pts.slice(1));
        cx = nx;
        cy = ny;
        break;
      }
      case 'Z':
      case 'z': {
        if (current && current.length > 0) {
          current.push(xf(sx, sy));
          strokes.push(current);
          current = null;
        }
        cx = sx;
        cy = sy;
        cmd = '';
        break;
      }
      default:
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unsupported svg_path command "${cmd}". Supported: M, L, H, V, Q, C, Z.`);
    }
  }
  if (current && current.length > 0) strokes.push(current);
  return strokes;
}

function splitLongStroke(points, durationMs, maxPts = MAX_POINTS_PER_STROKE) {
  if (points.length <= maxPts) return [{ points, durationMs }];
  const chunks = [];
  const step = maxPts - 1;
  for (let i = 0; i < points.length - 1; i += step) {
    const slice = points.slice(i, Math.min(points.length, i + maxPts));
    if (slice.length >= 2) {
      const dur = Math.max(12, Math.round(durationMs * (slice.length / points.length)));
      chunks.push({ points: slice, durationMs: dur });
    }
  }
  return chunks;
}

/**
 * Scanline polygon fill using even-odd intersections.
 */
function buildFillPolygonStrokes(vertices, spacing = 10, durationMs = 120) {
  if (vertices.length < 3) return [];
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of vertices) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const step = Math.max(2, Math.round(spacing));
  const out = [];
  let flip = false;
  for (let y = minY; y <= maxY; y += step) {
    const xs = [];
    for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
      const [xi, yi] = vertices[i];
      const [xj, yj] = vertices[j];
      const intersects = ((yi > y) !== (yj > y));
      if (intersects) {
        const ix = xi + ((y - yi) * (xj - xi)) / (yj - yi);
        xs.push(ix);
      }
    }
    xs.sort((a, b) => a - b);
    const pairs = [];
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x1 = Math.round(xs[k]);
      const x2 = Math.round(xs[k + 1]);
      if (x2 >= x1) {
        pairs.push(flip ? [[x2, y], [x1, y]] : [[x1, y], [x2, y]]);
      }
    }
    for (const seg of pairs) {
      out.push({ points: seg, durationMs: Math.max(12, Math.round(durationMs)) });
    }
    flip = !flip;
  }
  return out;
}

/**
 * Compiles a single draw op into an array of `{ points: [[x,y],...], durationMs }`.
 */
export function compileDrawOp(op, { width = 1080, height = 2400, defaultDurationMs = 80, normalized = false } = {}) {
  if (!op || typeof op !== 'object' || !DRAW_OP_TYPES.has(op.op || op.type)) {
    throw new ProtocolError(
      ERROR_CODES.ERR_INVALID_PAYLOAD,
      `Unknown draw op "${op?.op || op?.type}". Supported: ${Array.from(DRAW_OP_TYPES).join(', ')}`,
    );
  }
  const kind = op.op || op.type;
  const dur = Math.max(8, Math.min(10_000, Math.round(op.durationMs ?? defaultDurationMs)));
  const useNorm = op.normalized !== undefined ? Boolean(op.normalized) : normalized;
  const ax = (v) => resolveAxisValue(v, width, { normalized: useNorm });
  const ay = (v) => resolveAxisValue(v, height, { normalized: useNorm });
  const strokes = [];

  const pushStroke = (pts, strokeDur = dur) => {
    if (!pts || pts.length === 0) return;
    const clamped = pts.map(([px, py]) => clampPt(px, py));
    if (clamped.length === 1) {
      strokes.push({ points: [clamped[0], clamped[0]], durationMs: Math.max(8, Math.min(1000, strokeDur)) });
      return;
    }
    for (const chunk of splitLongStroke(clamped, strokeDur)) {
      strokes.push(chunk);
    }
  };

  switch (kind) {
    case 'dot': {
      const p = clampPt(ax(op.x), ay(op.y));
      pushStroke([p], Math.max(8, Math.min(120, op.durationMs ?? 20)));
      break;
    }
    case 'line': {
      pushStroke([clampPt(ax(op.x1), ay(op.y1)), clampPt(ax(op.x2), ay(op.y2))], dur);
      break;
    }
    case 'polyline': {
      if (!Array.isArray(op.points) || op.points.length < 2) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'polyline requires >= 2 points.');
      }
      pushStroke(op.points.map((pt) => resolvePt(pt, width, height, useNorm)), dur);
      break;
    }
    case 'rect': {
      const x = ax(op.x);
      const y = ay(op.y);
      const w = ax(op.w);
      const h = ay(op.h);
      pushStroke([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], dur);
      break;
    }
    case 'fill_rect': {
      const x = ax(op.x);
      const y = ay(op.y);
      const w = Math.max(1, ax(op.w));
      const h = Math.max(1, ay(op.h));
      const spacing = Math.max(2, Math.round(op.spacing ?? 14));
      const zigzag = op.zigzag !== false;
      const maxPerStroke = Math.max(1, Math.round(op.rowsPerStroke ?? 16));
      let pts = [];
      let dir = 0;
      let rowCount = 0;
      for (let ry = y; ry <= y + h; ry += spacing) {
        const left = [x, ry];
        const right = [x + w, ry];
        if (zigzag) {
          pts.push(dir % 2 === 0 ? left : right);
          pts.push(dir % 2 === 0 ? right : left);
          rowCount += 1;
          if (rowCount >= maxPerStroke) {
            pushStroke(pts, dur);
            pts = [];
            rowCount = 0;
          }
        } else {
          pushStroke([left, right], Math.max(12, Math.round(dur / 4)));
        }
        dir += 1;
      }
      if (pts.length >= 2) pushStroke(pts, dur);
      // Clean bottom border line if spacing skipped y + h
      if ((h % spacing) !== 0) {
        pushStroke([[x, y + h], [x + w, y + h]], Math.max(12, Math.round(dur / 4)));
      }
      break;
    }
    case 'triangle': {
      const p1 = resolvePt(op.points?.[0] ?? [op.x1, op.y1], width, height, useNorm);
      const p2 = resolvePt(op.points?.[1] ?? [op.x2, op.y2], width, height, useNorm);
      const p3 = resolvePt(op.points?.[2] ?? [op.x3, op.y3], width, height, useNorm);
      pushStroke([p1, p2, p3, p1], dur);
      break;
    }
    case 'polygon': {
      if (!Array.isArray(op.points) || op.points.length < 3) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'polygon requires >= 3 points.');
      }
      const verts = op.points.map((pt) => resolvePt(pt, width, height, useNorm));
      pushStroke([...verts, verts[0]], dur);
      break;
    }
    case 'fill_poly': {
      if (!Array.isArray(op.points) || op.points.length < 3) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'fill_poly requires >= 3 points.');
      }
      const verts = op.points.map((pt) => resolvePt(pt, width, height, useNorm));
      const scanStrokes = buildFillPolygonStrokes(verts, op.spacing ?? 12, Math.max(12, Math.round(dur / 3)));
      for (const s of scanStrokes) pushStroke(s.points, s.durationMs);
      if (op.outline !== false) pushStroke([...verts, verts[0]], dur);
      break;
    }
    case 'circle': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const r = Math.max(1, useNorm ? Math.round(Number(op.r) * Math.min(width, height)) : Math.round(Number(op.r)));
      const segs = Math.max(12, Math.min(72, Math.round(op.segments ?? 28)));
      const pts = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      pushStroke(pts, dur);
      break;
    }
    case 'fill_circle': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const r = Math.max(1, useNorm ? Math.round(Number(op.r) * Math.min(width, height)) : Math.round(Number(op.r)));
      const spacing = Math.max(2, Math.round(op.spacing ?? 10));
      // Concentric spiral fill keeps pen down in ONE ultra-fast continuous stroke!
      const pts = [[cx, cy]];
      const maxTurns = Math.max(1, Math.ceil(r / spacing));
      const totalSamples = Math.min(MAX_POINTS_PER_STROKE * 3, maxTurns * 16);
      for (let i = 1; i <= totalSamples; i++) {
        const t = i / totalSamples;
        const currR = t * r;
        const angle = t * maxTurns * Math.PI * 2;
        pts.push([cx + Math.cos(angle) * currR, cy + Math.sin(angle) * currR]);
      }
      pushStroke(pts, Math.max(dur, maxTurns * 35));
      break;
    }
    case 'ellipse': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const rx = Math.max(1, ax(op.rx));
      const ry = Math.max(1, ay(op.ry));
      const segs = Math.max(12, Math.min(72, Math.round(op.segments ?? 32)));
      const rot = ((Number(op.rotationDeg) || 0) * Math.PI) / 180;
      const cosR = Math.cos(rot);
      const sinR = Math.sin(rot);
      const pts = [];
      for (let i = 0; i <= segs; i++) {
        const a = (i / segs) * Math.PI * 2;
        const lx = Math.cos(a) * rx;
        const ly = Math.sin(a) * ry;
        pts.push([cx + lx * cosR - ly * sinR, cy + lx * sinR + ly * cosR]);
      }
      pushStroke(pts, dur);
      break;
    }
    case 'arc': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const rx = Math.max(1, ax(op.rx ?? op.r));
      const ry = Math.max(1, ay(op.ry ?? op.r));
      const startDeg = Number(op.startDeg ?? 0);
      const endDeg = Number(op.endDeg ?? 180);
      const segs = Math.max(6, Math.min(72, Math.round(op.segments ?? 20)));
      const pts = [];
      for (let i = 0; i <= segs; i++) {
        const deg = startDeg + ((endDeg - startDeg) * i) / segs;
        const a = (deg * Math.PI) / 180;
        pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
      }
      pushStroke(pts, dur);
      break;
    }
    case 'bezier': {
      if (!Array.isArray(op.points) || (op.points.length !== 3 && op.points.length !== 4)) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'bezier requires 3 (quadratic) or 4 (cubic) points.');
      }
      const pts = op.points.map((pt) => resolvePt(pt, width, height, useNorm));
      const sampled = pts.length === 3
        ? sampleQuadBezier(pts[0], pts[1], pts[2], op.steps ?? 20)
        : sampleCubicBezier(pts[0], pts[1], pts[2], pts[3], op.steps ?? 24);
      pushStroke(sampled, dur);
      break;
    }
    case 'cross': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const size = Math.max(2, Math.round(op.size ?? 14));
      const half = Math.round(size / 2);
      const dotDur = Math.max(10, Math.round(op.durationMs ?? 24));
      pushStroke([[cx - half, cy], [cx + half, cy]], dotDur);
      pushStroke([[cx, cy - half], [cx, cy + half]], dotDur);
      break;
    }
    case 'star': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const spikes = Math.max(3, Math.min(16, Math.round(op.spikes ?? 5)));
      const outerR = Math.max(2, Math.round(op.outerR ?? op.r ?? 40));
      const innerR = Math.max(1, Math.round(op.innerR ?? outerR * 0.42));
      const startAngle = (((Number(op.rotationDeg) || -90) * Math.PI) / 180);
      const pts = [];
      for (let i = 0; i <= spikes * 2; i++) {
        const r = i % 2 === 0 ? outerR : innerR;
        const a = startAngle + (i * Math.PI) / spikes;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      pushStroke(pts, dur);
      break;
    }
    case 'scatter_dots': {
      const x = ax(op.x ?? 0);
      const y = ay(op.y ?? 0);
      const w = Math.max(1, ax(op.w ?? width));
      const h = Math.max(1, ay(op.h ?? height));
      const count = Math.max(1, Math.min(500, Math.round(op.count ?? 40)));
      const rng = createSeededRng(op.seed ?? 1337);
      const dotDur = Math.max(8, Math.round(op.durationMs ?? 18));
      const sparkleRatio = Math.max(0, Math.min(1, Number(op.sparkleRatio ?? 0.15)));
      for (let i = 0; i < count; i++) {
        const dx = x + rng() * w;
        const dy = y + rng() * h;
        if (rng() < sparkleRatio) {
          const half = 4 + Math.round(rng() * 6);
          pushStroke([[dx - half, dy], [dx + half, dy]], dotDur);
          pushStroke([[dx, dy - half], [dx, dy + half]], dotDur);
        } else {
          pushStroke([[dx, dy]], dotDur);
        }
      }
      break;
    }
    case 'grid': {
      const x = ax(op.x ?? 0);
      const y = ay(op.y ?? 0);
      const w = Math.max(1, ax(op.w ?? width));
      const h = Math.max(1, ay(op.h ?? height));
      const cols = Math.max(1, Math.min(40, Math.round(op.cols ?? 4)));
      const rows = Math.max(1, Math.min(40, Math.round(op.rows ?? 4)));
      const lineDur = Math.max(15, Math.round(op.durationMs ?? 45));
      for (let c = 0; c <= cols; c++) {
        const lx = x + (w * c) / cols;
        pushStroke([[lx, y], [lx, y + h]], lineDur);
      }
      for (let r = 0; r <= rows; r++) {
        const ly = y + (h * r) / rows;
        pushStroke([[x, ly], [x + w, ly]], lineDur);
      }
      break;
    }
    case 'spiral': {
      const cx = ax(op.cx ?? op.x);
      const cy = ay(op.cy ?? op.y);
      const r = Math.max(4, Math.round(op.r ?? 120));
      const turns = Math.max(1, Math.min(20, Number(op.turns ?? 4)));
      const steps = Math.max(16, Math.min(MAX_POINTS_PER_STROKE * 2, Math.round(op.steps ?? turns * 24)));
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const angle = t * turns * Math.PI * 2;
        const cr = t * r;
        pts.push([cx + Math.cos(angle) * cr, cy + Math.sin(angle) * cr]);
      }
      pushStroke(pts, Math.max(dur, Math.round(turns * 100)));
      break;
    }
    case 'svg_path': {
      const paths = parseSvgPathLite(op.d, {
        offsetX: ax(op.offsetX ?? op.x ?? 0),
        offsetY: ay(op.offsetY ?? op.y ?? 0),
        scaleX: Number(op.scaleX ?? op.scale ?? 1),
        scaleY: Number(op.scaleY ?? op.scale ?? 1),
        curveSteps: op.steps ?? 12,
      });
      for (const pts of paths) {
        pushStroke(pts, dur);
      }
      break;
    }
    case 'stroke_batch': {
      if (!Array.isArray(op.strokes) || op.strokes.length === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'stroke_batch requires non-empty "strokes" array.');
      }
      for (const s of op.strokes) {
        const pts = Array.isArray(s) ? s : s?.points;
        if (!Array.isArray(pts) || pts.length === 0) continue;
        pushStroke(
          pts.map((pt) => resolvePt(pt, width, height, useNorm)),
          Array.isArray(s) ? dur : (s.durationMs ?? dur),
        );
      }
      break;
    }
  }
  return strokes;
}

/**
 * Compiles an array of draw operations into native-ready strokes and batches.
 */
export function compileDrawBatch(ops = [], options = {}) {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'draw requires a non-empty "ops" array.');
  }
  if (ops.length > MAX_DRAW_OPS) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `draw supports at most ${MAX_DRAW_OPS} ops per call.`);
  }
  const allStrokes = [];
  for (const op of ops) {
    const compiled = compileDrawOp(op, options);
    for (const s of compiled) {
      allStrokes.push(s);
      if (allStrokes.length > MAX_STROKES_PER_CALL) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Compiled draw batch exceeds ${MAX_STROKES_PER_CALL} strokes.`);
      }
    }
  }
  const totalPoints = allStrokes.reduce((acc, s) => acc + s.points.length, 0);
  const gapMs = Math.max(0, Math.min(200, Math.round(options.gapMs ?? 12)));
  const estimatedMs = allStrokes.reduce((acc, s) => acc + s.durationMs + gapMs, 0);
  const batchSize = Math.max(1, Math.min(10, Math.round(options.batchSize ?? 8)));
  const batches = [];
  for (let i = 0; i < allStrokes.length; i += batchSize) {
    batches.push(allStrokes.slice(i, i + batchSize));
  }
  return {
    opCount: ops.length,
    strokeCount: allStrokes.length,
    totalPoints,
    batchCount: batches.length,
    estimatedMs,
    strokes: allStrokes,
    batches,
  };
}

export function estimateDrawCost(ops = [], options = {}) {
  const compiled = compileDrawBatch(ops, options);
  return {
    opCount: compiled.opCount,
    strokeCount: compiled.strokeCount,
    totalPoints: compiled.totalPoints,
    batchCount: compiled.batchCount,
    estimatedMs: compiled.estimatedMs,
  };
}
