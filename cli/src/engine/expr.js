/**
 * Safe zero-eval arithmetic & coordinate expression evaluator for OmniScript and OmniPilot CLI.
 * Supports: + - * / % ( ), numbers, percentages (50%), variables, min/max/round/floor/ceil/abs,
 * and normalized coordinates norm(0.5, 0.25) -> screen pixel coordinates.
 */

import { ERROR_CODES, ProtocolError } from '../protocol/schema.js';

const MAX_EXPR_LENGTH = 256;
const MAX_EXPR_DEPTH = 24;

function tokenizeExpr(raw) {
  if (typeof raw !== 'string') {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Expression must be a string.');
  }
  const src = raw.trim();
  if (src.length === 0) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Empty expression.');
  }
  if (src.length > MAX_EXPR_LENGTH) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Expression exceeds ${MAX_EXPR_LENGTH} characters.`);
  }

  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && i + 1 < src.length && src[i + 1] >= '0' && src[i + 1] <= '9')) {
      let j = i;
      let sawDot = false;
      while (j < src.length && ((src[j] >= '0' && src[j] <= '9') || (src[j] === '.' && !sawDot))) {
        if (src[j] === '.') sawDot = true;
        j += 1;
      }
      const num = Number(src.slice(i, j));
      if (!Number.isFinite(num)) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Invalid number in expression "${src}".`);
      }
      // Trailing '%' immediately after a number denotes a percentage literal (e.g. 50% -> axisSize * 0.5)
      if (src[j] === '%' && (j + 1 >= src.length || /[\s+\-*/,)]/.test(src[j + 1]))) {
        tokens.push({ type: 'pct', value: num / 100 });
        i = j + 1;
      } else {
        tokens.push({ type: 'num', value: num });
        i = j;
      }
      continue;
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i;
      while (j < src.length && /[a-zA-Z0-9_.$]/.test(src[j])) j += 1;
      tokens.push({ type: 'ident', value: src.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%' || ch === '(' || ch === ')' || ch === ',') {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unexpected character "${ch}" in expression "${src}".`);
  }
  return tokens;
}

const MATH_FUNCS = Object.freeze({
  min: (...args) => Math.min(...args),
  max: (...args) => Math.max(...args),
  round: (x) => Math.round(x),
  floor: (x) => Math.floor(x),
  ceil: (x) => Math.ceil(x),
  abs: (x) => Math.abs(x),
  clamp: (x, lo, hi) => Math.max(lo, Math.min(hi, x)),
});

/**
 * Evaluates a safe numeric expression with optional variable bindings and axisSize (for % literals).
 */
export function evaluateExpr(expr, { vars = {}, axisSize = null } = {}) {
  if (typeof expr === 'number') {
    if (!Number.isFinite(expr)) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Numeric value must be finite.');
    }
    return expr;
  }
  const tokens = tokenizeExpr(String(expr));
  let pos = 0;

  const peek = () => tokens[pos] || null;
  const consume = () => tokens[pos++] || null;

  function parseAddSub(depth) {
    if (depth > MAX_EXPR_DEPTH) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Expression nesting too deep.');
    let left = parseMulDiv(depth + 1);
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMulDiv(depth + 1);
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }

  function parseMulDiv(depth) {
    if (depth > MAX_EXPR_DEPTH) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Expression nesting too deep.');
    let left = parseUnary(depth + 1);
    while (peek()?.type === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parseUnary(depth + 1);
      if ((op === '/' || op === '%') && right === 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Division by zero in expression.');
      }
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }

  function parseUnary(depth) {
    if (depth > MAX_EXPR_DEPTH) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Expression nesting too deep.');
    if (peek()?.type === 'op' && peek().value === '-') {
      consume();
      return -parseUnary(depth + 1);
    }
    if (peek()?.type === 'op' && peek().value === '+') {
      consume();
      return parseUnary(depth + 1);
    }
    return parsePrimary(depth + 1);
  }

  function parsePrimary(depth) {
    if (depth > MAX_EXPR_DEPTH) throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'Expression nesting too deep.');
    const tok = peek();
    if (!tok) {
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unexpected end of expression "${expr}".`);
    }
    if (tok.type === 'num') {
      consume();
      return tok.value;
    }
    if (tok.type === 'pct') {
      consume();
      if (!Number.isFinite(axisSize) || axisSize <= 0) {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Percentage "${expr}" requires known screen dimension.`);
      }
      return tok.value * axisSize;
    }
    if (tok.type === 'op' && tok.value === '(') {
      consume();
      const val = parseAddSub(depth + 1);
      if (peek()?.type !== 'op' || peek().value !== ')') {
        throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unclosed "(" in expression "${expr}".`);
      }
      consume();
      return val;
    }
    if (tok.type === 'ident') {
      consume();
      const name = tok.value;
      const cleanName = name.startsWith('$') ? name.slice(1) : name;
      if (peek()?.type === 'op' && peek().value === '(') {
        const fn = MATH_FUNCS[name];
        if (!fn) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unknown function "${name}" in expression.`);
        }
        consume();
        const args = [];
        if (!(peek()?.type === 'op' && peek().value === ')')) {
          while (true) {
            args.push(parseAddSub(depth + 1));
            if (peek()?.type === 'op' && peek().value === ',') {
              consume();
              continue;
            }
            break;
          }
        }
        if (peek()?.type !== 'op' || peek().value !== ')') {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Expected ")" after "${name}(...)" arguments.`);
        }
        consume();
        if (args.length === 0) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Function "${name}" requires at least 1 argument.`);
        }
        if (name === 'clamp' && args.length !== 3) {
          throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, 'clamp() requires 3 arguments: clamp(x, lo, hi).');
        }
        return fn(...args);
      }
      if (Object.hasOwn(vars, name)) {
        const v = Number(vars[name]);
        if (Number.isFinite(v)) return v;
      }
      if (Object.hasOwn(vars, cleanName)) {
        const v = Number(vars[cleanName]);
        if (Number.isFinite(v)) return v;
      }
      throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unknown variable "${name}" in expression "${expr}".`);
    }
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unexpected token "${tok.value}" in expression "${expr}".`);
  }

  const result = parseAddSub(0);
  if (pos < tokens.length) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Unexpected trailing token "${tokens[pos].value}" in expression "${expr}".`);
  }
  if (!Number.isFinite(result)) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `Expression "${expr}" produced non-finite result.`);
  }
  return result;
}

/**
 * Resolves a coordinate pair that supports raw pixels, percentages ("50%"),
 * safe math expressions ("W/2 + 20"), and normalized values ("norm(0.5, 0.25)").
 */
export function resolveCoordPair(rawX, rawY, { width = 1080, height = 2400, vars = {} } = {}) {
  const baseVars = {
    W: width,
    H: height,
    CX: width / 2,
    CY: height / 2,
    screen_w: width,
    screen_h: height,
    ...vars,
  };
  const x = Math.round(evaluateExpr(rawX, { vars: baseVars, axisSize: width }));
  const y = Math.round(evaluateExpr(rawY, { vars: baseVars, axisSize: height }));
  return {
    x: Math.max(0, Math.min(100_000, x)),
    y: Math.max(0, Math.min(100_000, y)),
  };
}

/**
 * Parses `norm(0.5, 0.25)` shorthand into pixel coordinates for a given screen size.
 */
export function parseNormCoord(raw, { width = 1080, height = 2400, vars = {} } = {}) {
  const m = String(raw || '').trim().match(/^norm\(\s*([^,]+)\s*,\s*([^)]+)\s*\)$/i);
  if (!m) return null;
  const nx = evaluateExpr(m[1], { vars });
  const ny = evaluateExpr(m[2], { vars });
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) {
    throw new ProtocolError(ERROR_CODES.ERR_INVALID_PAYLOAD, `norm(x, y) expects values in [0, 1], got (${nx}, ${ny}).`);
  }
  return {
    x: Math.max(0, Math.min(100_000, Math.round(nx * width))),
    y: Math.max(0, Math.min(100_000, Math.round(ny * height))),
  };
}

/**
 * Resolves a coordinate that may be raw integer, float (if normalized=true), percentage, or expression.
 */
export function resolveAxisValue(val, axisSize, { vars = {}, normalized = false } = {}) {
  if (typeof val === 'number') {
    if (normalized && val >= 0 && val <= 1) return Math.round(val * axisSize);
    return Math.round(val);
  }
  return Math.round(evaluateExpr(String(val), {
    vars: { W: axisSize, H: axisSize, ...vars },
    axisSize,
  }));
}
