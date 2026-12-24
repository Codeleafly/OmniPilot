(() => {
  if (globalThis.__omniPilotInjected) return;
  globalThis.__omniPilotInjected = true;

  let abortCounter = 0;
  const lastPointer = {
    x: 0,
    y: 0,
    initialized: false,
    overEl: null,
  };

  function makeError(code, message) {
    return { ok: false, error: { code, message } };
  }

  function invalidPayload(message) {
    return Object.assign(new Error(message), { code: 'ERR_INVALID_PAYLOAD' });
  }

  function requireFiniteNum(value, label) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw invalidPayload(`${label} must be a finite number.`);
    }
    return value;
  }

  function requirePointPair(pt, label) {
    if (!Array.isArray(pt) || pt.length < 2) {
      throw invalidPayload(`${label} must be a [x, y] coordinate pair.`);
    }
    return [requireFiniteNum(pt[0], `${label}[0]`), requireFiniteNum(pt[1], `${label}[1]`)];
  }

  function clamp(v, lo, hi) {
    if (!Number.isFinite(v)) return lo;
    return Math.max(lo, Math.min(hi, v));
  }

  function getViewportMetrics() {
    const vw = Math.max(1, Math.round(window.innerWidth || document.documentElement?.clientWidth || 1280));
    const vh = Math.max(1, Math.round(window.innerHeight || document.documentElement?.clientHeight || 720));
    const dpr = window.devicePixelRatio || 1;
    const rotation = typeof window.screen?.orientation?.angle === 'number' ? window.screen.orientation.angle : 0;
    return {
      width: vw,
      height: vh,
      densityDpi: Math.round(96 * dpr),
      rotation,
      devicePixelRatio: dpr,
    };
  }

  function clampPoint(x, y, vw, vh) {
    return {
      x: Math.round(clamp(x, 0, Math.max(0, vw - 1))),
      y: Math.round(clamp(y, 0, Math.max(0, vh - 1))),
    };
  }

  function jitterPoint(x, y, jitterPx, vw, vh) {
    if (!jitterPx || jitterPx <= 0) return clampPoint(x, y, vw, vh);
    const j = Math.min(200, jitterPx);
    const dx = (Math.random() * 2 - 1) * j;
    const dy = (Math.random() * 2 - 1) * j;
    return clampPoint(x + dx, y + dy, vw, vh);
  }

  function effectiveJitter(human, explicitJitter, fallbackHuman = 3) {
    if (typeof explicitJitter === 'number' && explicitJitter > 0) return Math.min(200, explicitJitter);
    return human ? fallbackHuman : 0;
  }

  function humanDuration(baseMs, human) {
    const safe = clamp(baseMs, 1, 60_000);
    if (!human) return safe;
    if (safe < 200) {
      const low = Math.max(20, Math.round(safe * 0.75));
      const high = Math.min(180, Math.round(safe * 1.45) + 15);
      return low + Math.floor(Math.random() * Math.max(1, high - low + 1));
    }
    const low = Math.max(100, Math.round(safe * 0.88));
    const high = Math.min(60_000, Math.round(safe * 1.15));
    return low + Math.floor(Math.random() * Math.max(1, high - low + 1));
  }

  function easeInOutCubic(t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    if (t < 0.5) return 4 * t * t * t;
    const f = -2 * t + 2;
    return 1 - (f * f * f) / 2;
  }

  function sampleQuadraticBezier(p0, ctrl, p2, steps, vw, vh, eased) {
    const count = clamp(steps, 2, 128);
    const out = [];
    for (let i = 0; i <= count; i++) {
      const rawT = i / count;
      const t = eased ? easeInOutCubic(rawT) : rawT;
      const inv = 1 - t;
      const x = inv * inv * p0.x + 2 * inv * t * ctrl.x + t * t * p2.x;
      const y = inv * inv * p0.y + 2 * inv * t * ctrl.y + t * t * p2.y;
      out.push(clampPoint(x, y, vw, vh));
    }
    return out;
  }

  function sampleCatmullRom(points, samplesPerSeg, vw, vh) {
    if (!points.length) return [];
    if (points.length <= 2) return points.map((p) => clampPoint(p.x, p.y, vw, vh));
    const sp = clamp(samplesPerSeg, 2, 32);
    const out = [];
    for (let i = 0; i < points.length - 1; i++) {
      const p0 = i > 0 ? points[i - 1] : points[0];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = i + 2 < points.length ? points[i + 2] : points[points.length - 1];
      for (let s = 0; s < sp; s++) {
        const t = s / sp;
        const t2 = t * t;
        const t3 = t2 * t;
        const x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3);
        const y = 0.5 * ((2 * p1.y) + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3);
        out.push(clampPoint(x, y, vw, vh));
      }
    }
    out.push(clampPoint(points[points.length - 1].x, points[points.length - 1].y, vw, vh));
    return out;
  }

  function buildLineTrajectory(p0, p2, curve, human, vw, vh, durationMs) {
    const dist = Math.hypot(p2.x - p0.x, p2.y - p0.y);
    const steps = clamp(Math.round(Math.max(durationMs / 16, dist / 24)), 4, 60);
    let curveOffset = typeof curve === 'number' ? curve : 0;
    if (human && curveOffset === 0 && dist >= 20) {
      curveOffset = Math.round((Math.random() * 2 - 1) * Math.min(60, dist * 0.14));
    }
    const midX = (p0.x + p2.x) / 2;
    const midY = (p0.y + p2.y) / 2;
    let ctrl = { x: midX, y: midY };
    if (curveOffset !== 0 && dist > 1) {
      const nx = -(p2.y - p0.y) / dist;
      const ny = (p2.x - p0.x) / dist;
      ctrl = { x: midX + nx * curveOffset, y: midY + ny * curveOffset };
    }
    return sampleQuadraticBezier(p0, ctrl, p2, steps, vw, vh, Boolean(human));
  }

  function ensureNotAborted(token) {
    if (token !== abortCounter) {
      const err = new Error('Remote control is paused by user.');
      err.code = 'ERR_PAUSED_BY_USER';
      throw err;
    }
  }

  function sleepUnlessAborted(ms, token) {
    ensureNotAborted(token);
    if (!ms || ms <= 0) return Promise.resolve();
    const slice = Math.min(ms, 40);
    return new Promise((resolve, reject) => {
      const start = performance.now();
      function step() {
        if (token !== abortCounter) {
          const err = new Error('Remote control is paused by user.');
          err.code = 'ERR_PAUSED_BY_USER';
          reject(err);
          return;
        }
        const elapsed = performance.now() - start;
        if (elapsed >= ms) {
          resolve();
          return;
        }
        setTimeout(step, Math.min(slice, ms - elapsed));
      }
      setTimeout(step, slice);
    });
  }

  function deepElementFromPoint(x, y) {
    let el = document.elementFromPoint(x, y);
    let depth = 0;
    while (el && el.shadowRoot && depth < 16) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
      depth += 1;
    }
    return el || document.body || document.documentElement;
  }

  function deepActiveElement() {
    let el = document.activeElement;
    let depth = 0;
    while (el && el.shadowRoot?.activeElement && depth < 16) {
      el = el.shadowRoot.activeElement;
      depth += 1;
    }
    return el;
  }

  function isElementEditable(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    if (el.isContentEditable) return true;
    const tag = el.tagName.toLowerCase();
    if (tag === 'textarea') return !el.disabled && !el.readOnly;
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      if (['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file', 'hidden', 'range', 'color'].includes(t)) {
        return false;
      }
      return !el.disabled && !el.readOnly;
    }
    return false;
  }

  function buildResourceSelector(el) {
    const tag = el.tagName.toLowerCase();
    if (el.id) {
      return `#${el.id}`;
    }
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test') || el.getAttribute('name');
    if (testId) {
      const attrName = el.hasAttribute('data-testid')
        ? 'data-testid'
        : el.hasAttribute('data-test')
          ? 'data-test'
          : 'name';
      return `${tag}[${attrName}="${String(testId).slice(0, 64)}"]`;
    }
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === Node.ELEMENT_NODE && depth < 3) {
      const cTag = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift(`#${cur.id}`);
        break;
      }
      let seg = cTag;
      if (typeof cur.className === 'string' && cur.className.trim()) {
        const classes = cur.className.trim().split(/\s+/).filter(Boolean).slice(0, 2);
        if (classes.length) seg += `.${classes.join('.')}`;
      }
      parts.unshift(seg);
      cur = cur.parentElement;
      depth += 1;
    }
    return parts.join(' > ');
  }

  function extractElementText(el, tag) {
    if (tag === 'input') {
      const type = (el.type || 'text').toLowerCase();
      if (type === 'password') {
        return el.value ? '•'.repeat(Math.min(el.value.length, 8)) : (el.placeholder || '');
      }
      if (['button', 'submit', 'reset'].includes(type)) {
        return String(el.value || '').trim().slice(0, 200);
      }
      return String(el.value || '').trim().slice(0, 200);
    }
    if (tag === 'textarea') {
      return String(el.value || '').trim().slice(0, 200);
    }
    if (tag === 'select') {
      const opt = el.selectedOptions?.[0];
      return String(opt?.textContent || el.value || '').trim().slice(0, 200);
    }
    const raw = el.innerText || el.textContent || '';
    return raw.trim().replace(/\s+/g, ' ').slice(0, 200);
  }

  function collectUiTree({ includeAll = false } = {}) {
    const screen = getViewportMetrics();
    const vw = screen.width;
    const vh = screen.height;
    const activeEl = deepActiveElement();
    const elements = [];
    const maxElements = includeAll ? 800 : 600;
    const skipTags = new Set(['script', 'style', 'noscript', 'template', 'meta', 'link', 'head', 'title']);
    const interactiveTags = new Set(['a', 'button', 'summary', 'select', 'option', 'label']);
    const interactiveRoles = new Set([
      'button', 'link', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
      'tab', 'switch', 'checkbox', 'radio', 'option', 'combobox',
      'textbox', 'searchbox', 'slider', 'spinbutton',
    ]);
    const editableRoles = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
    const checkableRoles = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']);

    const root = document.body || document.documentElement;
    if (root) {
      const stack = [root];
      while (stack.length > 0 && elements.length < maxElements) {
        const el = stack.pop();
        if (!el || el.nodeType !== Node.ELEMENT_NODE) continue;

        const tag = el.tagName.toLowerCase();
        if (skipTags.has(tag)) continue;
        if (el.hasAttribute('hidden') || el.hasAttribute('inert') || el.getAttribute('aria-hidden') === 'true') {
          continue;
        }

        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
          continue;
        }

        // Push children in reverse so stack visits in DOM order
        const children = el.children;
        for (let i = children.length - 1; i >= 0; i--) {
          stack.push(children[i]);
        }
        if (el.shadowRoot?.children) {
          const sChildren = el.shadowRoot.children;
          for (let i = sChildren.length - 1; i >= 0; i--) {
            stack.push(sChildren[i]);
          }
        }

        const rect = el.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= vw || rect.top >= vh) continue;

        const role = (el.getAttribute('role') || '').toLowerCase();
        const inputType = tag === 'input' ? (el.type || 'text').toLowerCase() : '';
        if (tag === 'input' && inputType === 'hidden') continue;

        const tabIndexAttr = el.getAttribute('tabindex');
        const hasPositiveTabIndex = tabIndexAttr != null && tabIndexAttr !== '-1';
        const clickable =
          interactiveTags.has(tag) ||
          tag === 'input' ||
          interactiveRoles.has(role) ||
          el.isContentEditable ||
          typeof el.onclick === 'function' ||
          el.hasAttribute('onclick') ||
          hasPositiveTabIndex ||
          style.cursor === 'pointer';

        const editable =
          tag === 'textarea' ||
          el.isContentEditable ||
          (tag === 'input' && !['button', 'submit', 'reset', 'checkbox', 'radio', 'image', 'file', 'hidden', 'range', 'color'].includes(inputType)) ||
          editableRoles.has(role);

        const scrollable =
          (el.scrollHeight > el.clientHeight + 4 && ['auto', 'scroll', 'overlay'].includes(style.overflowY)) ||
          (el.scrollWidth > el.clientWidth + 4 && ['auto', 'scroll', 'overlay'].includes(style.overflowX));

        const checkable =
          (tag === 'input' && (inputType === 'checkbox' || inputType === 'radio')) ||
          checkableRoles.has(role);

        const focused = activeEl === el;
        const isInteractive = clickable || editable || scrollable || checkable || focused;

        if (!includeAll && !isInteractive) continue;

        const contentDesc = String(
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.getAttribute('alt') ||
          el.getAttribute('placeholder') ||
          '',
        ).trim().slice(0, 200);

        let text = '';
        if (isInteractive || el.childElementCount <= 4) {
          text = extractElementText(el, tag);
        }

        if (!isInteractive && !text && !contentDesc && !el.id) {
          continue;
        }

        const left = Math.round(clamp(rect.left, 0, vw));
        const top = Math.round(clamp(rect.top, 0, vh));
        const right = Math.round(clamp(rect.right, 0, vw));
        const bottom = Math.round(clamp(rect.bottom, 0, vh));
        if (right <= left || bottom <= top) continue;

        const className = typeof el.className === 'string' && el.className.trim()
          ? `${tag}.${el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.')}`
          : tag;

        elements.push({
          index: elements.length,
          text,
          contentDesc,
          resourceId: buildResourceSelector(el),
          className,
          bounds: { left, top, right, bottom },
          center: {
            x: Math.round((left + right) / 2),
            y: Math.round((top + bottom) / 2),
          },
          clickable,
          longClickable: clickable,
          editable,
          scrollable,
          checkable,
          checked: Boolean(el.checked || el.getAttribute('aria-checked') === 'true'),
          focused,
          enabled: !el.disabled && el.getAttribute('aria-disabled') !== 'true',
        });
      }
    }

    return {
      timestamp: new Date().toISOString(),
      screen,
      activePackage: window.location.origin || window.location.hostname || window.location.href,
      activeWindow: document.title || window.location.href,
      url: window.location.href,
      elements,
    };
  }

  function buttonCode(buttonName) {
    if (buttonName === 'right') return 2;
    if (buttonName === 'middle') return 1;
    return 0;
  }

  function buttonMask(buttonName) {
    if (buttonName === 'right') return 2;
    if (buttonName === 'middle') return 4;
    return 1;
  }

  function dispatchPointerAndMouse(el, pointerTypeName, mouseTypeName, opts) {
    if (!el) return;
    const {
      x,
      y,
      button = 0,
      buttons = 0,
      detail = 0,
      pointerId = 1,
      pointerType = 'mouse',
      isPrimary = true,
    } = opts;

    const pointerInit = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x,
      screenY: y,
      button,
      buttons,
      detail,
      pointerId,
      pointerType,
      isPrimary,
      width: pointerType === 'touch' ? 16 : 1,
      height: pointerType === 'touch' ? 16 : 1,
      pressure: buttons > 0 ? 0.5 : 0,
    };

    if (pointerTypeName) {
      try {
        el.dispatchEvent(new PointerEvent(pointerTypeName, pointerInit));
      } catch {
        // Ignore if PointerEvent construction fails on exotic node
      }
    }
    if (mouseTypeName) {
      el.dispatchEvent(
        new MouseEvent(mouseTypeName, {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: x,
          clientY: y,
          screenX: x,
          screenY: y,
          button,
          buttons,
          detail,
        }),
      );
    }
  }

  function syncHoverTransition(target, x, y) {
    if (lastPointer.overEl && lastPointer.overEl !== target && lastPointer.overEl.isConnected) {
      dispatchPointerAndMouse(lastPointer.overEl, 'pointerout', 'mouseout', { x, y });
      dispatchPointerAndMouse(lastPointer.overEl, 'pointerleave', 'mouseleave', { x, y });
    }
    if (target && lastPointer.overEl !== target) {
      dispatchPointerAndMouse(target, 'pointerover', 'mouseover', { x, y });
      dispatchPointerAndMouse(target, 'pointerenter', 'mouseenter', { x, y });
    }
    lastPointer.overEl = target;
    lastPointer.x = x;
    lastPointer.y = y;
    lastPointer.initialized = true;
  }

  function tryFocusTarget(el) {
    if (!el || typeof el.focus !== 'function') return;
    const focusable = el.closest?.('input, textarea, select, button, a[href], [tabindex], [contenteditable="true"], [contenteditable=""]') || el;
    try {
      focusable.focus({ preventScroll: true });
    } catch {
      // Ignore unfocusable nodes
    }
  }

  function triggerElementClick(target, x, y, detail) {
    const nativeClickable = target.closest?.('a[href], button, input, select, textarea, label, summary');
    if (nativeClickable && typeof nativeClickable.click === 'function') {
      nativeClickable.click();
      return;
    }
    target.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        clientX: x,
        clientY: y,
        screenX: x,
        screenY: y,
        button: 0,
        buttons: 0,
        detail,
      }),
    );
  }

  async function handleTapOrClick(params, token) {
    requireFiniteNum(params?.x, 'x');
    requireFiniteNum(params?.y, 'y');
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const jitter = effectiveJitter(human, params.jitter, 3);
    const buttonName = params.button || 'left';
    if (!['left', 'middle', 'right'].includes(buttonName)) {
      throw invalidPayload(`Unsupported mouse button "${buttonName}".`);
    }
    const bCode = buttonCode(buttonName);
    const bMask = buttonMask(buttonName);
    const clicks = clamp(params.clicks ?? 1, 1, 5);
    const baseDur = params.durationMs ?? 50;

    let lastPoint = clampPoint(params.x, params.y, vw, vh);
    for (let c = 1; c <= clicks; c++) {
      ensureNotAborted(token);
      const pt = jitterPoint(params.x, params.y, jitter, vw, vh);
      lastPoint = pt;
      const target = deepElementFromPoint(pt.x, pt.y);
      syncHoverTransition(target, pt.x, pt.y);
      dispatchPointerAndMouse(target, 'pointermove', 'mousemove', { x: pt.x, y: pt.y });

      if (bCode === 0) tryFocusTarget(target);

      dispatchPointerAndMouse(target, 'pointerdown', 'mousedown', {
        x: pt.x,
        y: pt.y,
        button: bCode,
        buttons: bMask,
        detail: c,
      });

      const holdMs = humanDuration(baseDur, human);
      await sleepUnlessAborted(holdMs, token);

      dispatchPointerAndMouse(target, 'pointerup', 'mouseup', {
        x: pt.x,
        y: pt.y,
        button: bCode,
        buttons: 0,
        detail: c,
      });

      if (bCode === 0) {
        triggerElementClick(target, pt.x, pt.y, c);
        if (c === 2 && clicks >= 2) {
          target.dispatchEvent(
            new MouseEvent('dblclick', {
              bubbles: true,
              cancelable: true,
              composed: true,
              view: window,
              clientX: pt.x,
              clientY: pt.y,
              button: 0,
              detail: 2,
            }),
          );
        }
      } else if (bCode === 2) {
        target.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: pt.x,
            clientY: pt.y,
            button: 2,
            buttons: 0,
          }),
        );
      }

      if (c < clicks) {
        await sleepUnlessAborted(human ? 60 + Math.floor(Math.random() * 50) : 70, token);
      }
    }

    return { x: lastPoint.x, y: lastPoint.y, button: buttonName, clicks };
  }

  async function handleMove(params, token) {
    const hasWaypoints = params?.waypoints !== undefined;
    const hasXY = params?.x !== undefined || params?.y !== undefined;
    if (!hasWaypoints && !hasXY) {
      throw invalidPayload('move requires (x, y) or waypoints.');
    }
    if (hasWaypoints) {
      if (!Array.isArray(params.waypoints) || params.waypoints.length === 0) {
        throw invalidPayload('move waypoints must be a non-empty array of [x, y].');
      }
      params.waypoints.forEach((pt, idx) => requirePointPair(pt, `waypoints[${idx}]`));
    } else {
      requireFiniteNum(params?.x, 'x');
      requireFiniteNum(params?.y, 'y');
    }
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const jitter = effectiveJitter(human, params.jitter, 3);
    const start = lastPointer.initialized
      ? { x: lastPointer.x, y: lastPointer.y }
      : { x: Math.round(vw / 2), y: Math.round(vh / 2) };
    const totalMs = params.durationMs === 0 ? 0 : humanDuration(params.durationMs ?? 250, human);

    let path;
    if (Array.isArray(params.waypoints)) {
      const pts = [start, ...params.waypoints.map(([x, y]) => jitterPoint(x, y, jitter, vw, vh))];
      path = sampleCatmullRom(pts, 8, vw, vh);
    } else {
      const target = jitterPoint(params.x, params.y, jitter, vw, vh);
      path = buildLineTrajectory(start, target, params.curve, human, vw, vh, totalMs);
    }

    const stepDelay = totalMs > 0 && path.length > 1 ? totalMs / (path.length - 1) : 0;
    for (let i = 0; i < path.length; i++) {
      ensureNotAborted(token);
      const pt = path[i];
      const el = deepElementFromPoint(pt.x, pt.y);
      syncHoverTransition(el, pt.x, pt.y);
      dispatchPointerAndMouse(el, 'pointermove', 'mousemove', { x: pt.x, y: pt.y });
      if (stepDelay >= 4 && i < path.length - 1) {
        await sleepUnlessAborted(stepDelay, token);
      }
    }

    const end = path[path.length - 1] || start;
    return { x: end.x, y: end.y, steps: path.length };
  }

  function isAxisScrollable(el, axis) {
    if (!el || el === document.documentElement || el === document.body) return false;
    const style = window.getComputedStyle(el);
    if (axis === 'y') {
      return el.scrollHeight > el.clientHeight + 2 && ['auto', 'scroll', 'overlay'].includes(style.overflowY);
    }
    return el.scrollWidth > el.clientWidth + 2 && ['auto', 'scroll', 'overlay'].includes(style.overflowX);
  }

  function findScrollableAncestor(startEl, totalDx, totalDy) {
    let cur = startEl;
    while (cur && cur.nodeType === Node.ELEMENT_NODE) {
      const canY = Math.abs(totalDy) > 0 && isAxisScrollable(cur, 'y');
      const canX = Math.abs(totalDx) > 0 && isAxisScrollable(cur, 'x');
      if (canY || canX) return cur;
      cur = cur.parentElement || cur.getRootNode?.()?.host || null;
    }
    return document.scrollingElement || document.documentElement || window;
  }

  async function handleScroll(params, token) {
    if (params?.direction !== undefined && !['up', 'down', 'left', 'right'].includes(params.direction)) {
      throw invalidPayload(`Unsupported scroll direction "${params.direction}".`);
    }
    if (!params?.direction && params?.dx === undefined && params?.dy === undefined) {
      throw invalidPayload('scroll requires direction or dx/dy.');
    }
    if (params.x !== undefined) requireFiniteNum(params.x, 'x');
    if (params.y !== undefined) requireFiniteNum(params.y, 'y');
    if (params.dx !== undefined) requireFiniteNum(params.dx, 'dx');
    if (params.dy !== undefined) requireFiniteNum(params.dy, 'dy');
    const { width: vw, height: vh } = getViewportMetrics();
    const sx = params.x !== undefined ? clamp(params.x, 0, vw - 1) : Math.round(vw / 2);
    const sy = params.y !== undefined ? clamp(params.y, 0, vh - 1) : Math.round(vh / 2);
    const human = Boolean(params.human);

    let totalDx = 0;
    let totalDy = 0;
    const unitPx = 120;
    if (params.direction) {
      const amount = params.amount ?? 3;
      if (params.direction === 'down') totalDy = amount * unitPx;
      if (params.direction === 'up') totalDy = -amount * unitPx;
      if (params.direction === 'right') totalDx = amount * unitPx;
      if (params.direction === 'left') totalDx = -amount * unitPx;
    }
    if (params.dx !== undefined) totalDx = params.dx * unitPx;
    if (params.dy !== undefined) totalDy = params.dy * unitPx;

    const target = deepElementFromPoint(sx, sy);
    const scrollTarget = findScrollableAncestor(target, totalDx, totalDy);
    const durationMs = params.durationMs === 0 ? 0 : humanDuration(params.durationMs ?? 200, human);
    const steps = durationMs > 0 ? clamp(Math.round(durationMs / 16), 2, 24) : 1;

    let appliedX = 0;
    let appliedY = 0;
    for (let i = 1; i <= steps; i++) {
      ensureNotAborted(token);
      const rawT = i / steps;
      const t = human ? easeInOutCubic(rawT) : rawT;
      const nextX = Math.round(totalDx * t);
      const nextY = Math.round(totalDy * t);
      const stepDx = nextX - appliedX;
      const stepDy = nextY - appliedY;
      appliedX = nextX;
      appliedY = nextY;

      if (target) {
        target.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            clientX: sx,
            clientY: sy,
            deltaX: stepDx,
            deltaY: stepDy,
            deltaMode: 0,
          }),
        );
      }

      if (scrollTarget === window) {
        window.scrollBy({ left: stepDx, top: stepDy, behavior: 'instant' });
      } else if (typeof scrollTarget.scrollBy === 'function') {
        scrollTarget.scrollBy({ left: stepDx, top: stepDy, behavior: 'instant' });
      } else {
        scrollTarget.scrollLeft += stepDx;
        scrollTarget.scrollTop += stepDy;
      }

      if (i < steps && durationMs > 0) {
        await sleepUnlessAborted(durationMs / steps, token);
      }
    }

    return { dx: totalDx, dy: totalDy, scrollX: window.scrollX, scrollY: window.scrollY };
  }

  async function handleSwipe(params, token) {
    requireFiniteNum(params?.x1, 'x1');
    requireFiniteNum(params?.y1, 'y1');
    requireFiniteNum(params?.x2, 'x2');
    requireFiniteNum(params?.y2, 'y2');
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const jitter = effectiveJitter(human, params.jitter, 4);
    const start = jitterPoint(params.x1, params.y1, jitter, vw, vh);
    const end = jitterPoint(params.x2, params.y2, jitter, vw, vh);
    const holdStartMs = params.holdStartMs ?? 0;
    const durationMs = humanDuration(params.durationMs ?? 300, human);
    const holdEndMs = params.holdEndMs ?? 0;

    const startEl = deepElementFromPoint(start.x, start.y);
    syncHoverTransition(startEl, start.x, start.y);
    dispatchPointerAndMouse(startEl, 'pointerdown', 'mousedown', {
      x: start.x,
      y: start.y,
      button: 0,
      buttons: 1,
      detail: 1,
    });

    if (holdStartMs > 0) {
      await sleepUnlessAborted(holdStartMs, token);
    }

    const path = buildLineTrajectory(start, end, params.curve, human, vw, vh, durationMs);
    const stepDelay = durationMs / Math.max(1, path.length - 1);
    for (let i = 1; i < path.length; i++) {
      ensureNotAborted(token);
      const pt = path[i];
      const moveEl = deepElementFromPoint(pt.x, pt.y);
      syncHoverTransition(moveEl, pt.x, pt.y);
      dispatchPointerAndMouse(moveEl, 'pointermove', 'mousemove', {
        x: pt.x,
        y: pt.y,
        button: 0,
        buttons: 1,
      });
      if (i < path.length - 1 && stepDelay >= 4) {
        await sleepUnlessAborted(stepDelay, token);
      }
    }

    if (holdEndMs > 0) {
      await sleepUnlessAborted(holdEndMs, token);
    }

    const endEl = deepElementFromPoint(end.x, end.y);
    dispatchPointerAndMouse(endEl, 'pointerup', 'mouseup', {
      x: end.x,
      y: end.y,
      button: 0,
      buttons: 0,
      detail: 1,
    });

    return { start, end, steps: path.length };
  }

  function dispatchTouchFrame(type, activeTouches, changedIndices) {
    if (typeof Touch !== 'function' || typeof TouchEvent !== 'function') return false;
    try {
      const touchObjs = activeTouches.map(
        (t) =>
          new Touch({
            identifier: t.id,
            target: t.target,
            clientX: t.x,
            clientY: t.y,
            pageX: t.x + window.scrollX,
            pageY: t.y + window.scrollY,
            screenX: t.x,
            screenY: t.y,
            radiusX: 10,
            radiusY: 10,
            force: type === 'touchend' ? 0 : 0.5,
          }),
      );
      const changedSet = new Set(changedIndices);
      const changedTouches = touchObjs.filter((_, idx) => changedSet.has(idx));
      const target = touchObjs[0]?.target || document.body || document.documentElement;
      const evt = new TouchEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        touches: type === 'touchend' ? touchObjs.filter((_, idx) => !changedSet.has(idx)) : touchObjs,
        targetTouches: type === 'touchend' ? touchObjs.filter((_, idx) => !changedSet.has(idx)) : touchObjs,
        changedTouches,
      });
      return target.dispatchEvent(evt);
    } catch {
      return false;
    }
  }

  async function executeMultiStrokes(strokes, vw, vh, token) {
    if (!Array.isArray(strokes) || strokes.length === 0) {
      throw invalidPayload('Expected a non-empty array of gesture strokes.');
    }
    for (let i = 0; i < strokes.length; i++) {
      const s = strokes[i];
      if (!Array.isArray(s?.points) || s.points.length === 0) {
        throw invalidPayload(`strokes[${i}].points must be a non-empty array of [x, y].`);
      }
      s.points.forEach((pt, j) => requirePointPair(pt, `strokes[${i}].points[${j}]`));
    }
    const totalEndMs = strokes.reduce((m, s) => Math.max(m, (s.startMs ?? 0) + (s.durationMs ?? 300)), 0);
    const frameMs = 16;
    const totalFrames = Math.max(2, Math.ceil(totalEndMs / frameMs));
    const active = new Map();

    for (let frame = 0; frame <= totalFrames; frame++) {
      ensureNotAborted(token);
      const tMs = Math.min(totalEndMs, frame * frameMs);
      const started = [];
      const moved = [];
      const ended = [];

      for (let i = 0; i < strokes.length; i++) {
        const s = strokes[i];
        const sStart = s.startMs ?? 0;
        const sDur = s.durationMs ?? 300;
        const sEnd = sStart + sDur;
        const pointerId = i + 1;

        if (tMs < sStart) continue;

        const pts = s.sampledPoints || (s.sampledPoints = sampleCatmullRom(
          s.points.map(([x, y]) => clampPoint(x, y, vw, vh)),
          8,
          vw,
          vh,
        ));
        const prog = sDur <= 0 ? 1 : clamp((tMs - sStart) / sDur, 0, 1);
        const idx = Math.min(pts.length - 1, Math.round(prog * (pts.length - 1)));
        const pt = pts[idx];
        const target = deepElementFromPoint(pt.x, pt.y);

        if (!active.has(pointerId) && tMs <= sEnd) {
          active.set(pointerId, { id: pointerId, x: pt.x, y: pt.y, target });
          dispatchPointerAndMouse(target, 'pointerdown', i === 0 ? 'mousedown' : null, {
            x: pt.x,
            y: pt.y,
            buttons: 1,
            pointerId,
            pointerType: 'touch',
            isPrimary: i === 0,
          });
          started.push(pointerId);
        } else if (active.has(pointerId)) {
          const entry = active.get(pointerId);
          entry.x = pt.x;
          entry.y = pt.y;
          entry.target = target;
          if (tMs >= sEnd) {
            dispatchPointerAndMouse(target, 'pointerup', i === 0 ? 'mouseup' : null, {
              x: pt.x,
              y: pt.y,
              buttons: 0,
              pointerId,
              pointerType: 'touch',
              isPrimary: i === 0,
            });
            ended.push(pointerId);
          } else {
            dispatchPointerAndMouse(target, 'pointermove', i === 0 ? 'mousemove' : null, {
              x: pt.x,
              y: pt.y,
              buttons: 1,
              pointerId,
              pointerType: 'touch',
              isPrimary: i === 0,
            });
            moved.push(pointerId);
          }
        }
      }

      const touchList = Array.from(active.values());
      if (started.length > 0) {
        dispatchTouchFrame('touchstart', touchList, touchList.map((t, idx) => (started.includes(t.id) ? idx : -1)).filter((x) => x >= 0));
      }
      if (moved.length > 0) {
        dispatchTouchFrame('touchmove', touchList, touchList.map((t, idx) => (moved.includes(t.id) ? idx : -1)).filter((x) => x >= 0));
      }
      if (ended.length > 0) {
        dispatchTouchFrame('touchend', touchList, touchList.map((t, idx) => (ended.includes(t.id) ? idx : -1)).filter((x) => x >= 0));
        for (const id of ended) active.delete(id);
      }

      if (frame < totalFrames) {
        await sleepUnlessAborted(frameMs, token);
      }
    }
  }

  async function handlePinch(params, token) {
    requireFiniteNum(params?.x, 'x');
    requireFiniteNum(params?.y, 'y');
    requireFiniteNum(params?.scale, 'scale');
    if (params.scale <= 0) {
      throw invalidPayload('pinch scale must be > 0.');
    }
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const spread = params.spread ?? 250;
    const halfStart = spread / 2;
    const halfEnd = clamp(halfStart * params.scale, 10, Math.max(vw, vh));
    const durationMs = humanDuration(params.durationMs ?? 350, human);

    const strokes = [
      { points: [[params.x - halfStart, params.y], [params.x - halfEnd, params.y]], startMs: 0, durationMs },
      { points: [[params.x + halfStart, params.y], [params.x + halfEnd, params.y]], startMs: 0, durationMs },
    ];
    await executeMultiStrokes(strokes, vw, vh, token);

    const target = deepElementFromPoint(clamp(params.x, 0, vw - 1), clamp(params.y, 0, vh - 1));
    if (target) {
      target.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          composed: true,
          view: window,
          clientX: params.x,
          clientY: params.y,
          deltaY: params.scale >= 1 ? -120 : 120,
          ctrlKey: true,
          deltaMode: 0,
        }),
      );
    }
    return { x: params.x, y: params.y, scale: params.scale };
  }

  async function handleMultiTap(params, token) {
    if (!Array.isArray(params?.points) || params.points.length < 2) {
      throw invalidPayload('multi_tap requires at least 2 [x, y] points.');
    }
    params.points.forEach((pt, idx) => requirePointPair(pt, `points[${idx}]`));
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const jitter = effectiveJitter(human, params.jitter, 3);
    const dur = humanDuration(params.durationMs ?? 50, human);
    const stagger = (params.staggerMs ?? 0) + (human ? 8 : 0);

    const strokes = params.points.map(([x, y], idx) => {
      const pt = jitterPoint(x, y, jitter, vw, vh);
      return { points: [[pt.x, pt.y]], startMs: idx * stagger, durationMs: dur };
    });
    await executeMultiStrokes(strokes, vw, vh, token);
    return { count: strokes.length };
  }

  async function handleTwoFingerSwipe(params, token) {
    requireFiniteNum(params?.x1, 'x1');
    requireFiniteNum(params?.y1, 'y1');
    requireFiniteNum(params?.x2, 'x2');
    requireFiniteNum(params?.y2, 'y2');
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const jitter = effectiveJitter(human, params.jitter, 3);
    const spacing = params.spacing ?? 140;
    const durationMs = humanDuration(params.durationMs ?? 350, human);
    const dx = params.x2 - params.x1;
    const dy = params.y2 - params.y1;
    const len = Math.max(1, Math.hypot(dx, dy));
    const nx = (-dy / len) * (spacing / 2);
    const ny = (dx / len) * (spacing / 2);

    const p1a = jitterPoint(params.x1 + nx, params.y1 + ny, jitter, vw, vh);
    const p1b = jitterPoint(params.x2 + nx, params.y2 + ny, jitter, vw, vh);
    const p2a = jitterPoint(params.x1 - nx, params.y1 - ny, jitter, vw, vh);
    const p2b = jitterPoint(params.x2 - nx, params.y2 - ny, jitter, vw, vh);

    await executeMultiStrokes(
      [
        { points: [[p1a.x, p1a.y], [p1b.x, p1b.y]], startMs: 0, durationMs },
        { points: [[p2a.x, p2a.y], [p2b.x, p2b.y]], startMs: human ? 10 : 0, durationMs },
      ],
      vw,
      vh,
      token,
    );
    return { spacing, durationMs };
  }

  async function handleRotate(params, token) {
    requireFiniteNum(params?.x, 'x');
    requireFiniteNum(params?.y, 'y');
    requireFiniteNum(params?.angle, 'angle');
    if (params.angle === 0) {
      throw invalidPayload('rotate angle must be non-zero.');
    }
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const radius = params.radius ?? 200;
    const startRad = ((params.startAngle ?? 0) * Math.PI) / 180;
    const sweepRad = (params.angle * Math.PI) / 180;
    const durationMs = humanDuration(params.durationMs ?? 400, human);
    const steps = 16;

    const pts1 = [];
    const pts2 = [];
    for (let i = 0; i <= steps; i++) {
      const a = startRad + (sweepRad * i) / steps;
      pts1.push([params.x + radius * Math.cos(a), params.y + radius * Math.sin(a)]);
      pts2.push([params.x - radius * Math.cos(a), params.y - radius * Math.sin(a)]);
    }
    await executeMultiStrokes(
      [
        { points: pts1, startMs: 0, durationMs },
        { points: pts2, startMs: 0, durationMs },
      ],
      vw,
      vh,
      token,
    );
    return { angle: params.angle, radius };
  }

  async function handleJoystick(params, token) {
    requireFiniteNum(params?.x, 'x');
    requireFiniteNum(params?.y, 'y');
    if (params.waypoints !== undefined) {
      if (!Array.isArray(params.waypoints) || params.waypoints.length === 0) {
        throw invalidPayload('joystick waypoints must be a non-empty array of [x, y].');
      }
      params.waypoints.forEach((pt, idx) => requirePointPair(pt, `waypoints[${idx}]`));
    }
    const { width: vw, height: vh } = getViewportMetrics();
    const human = Boolean(params.human);
    const jitter = effectiveJitter(human, params.jitter, 3);
    const origin = jitterPoint(params.x, params.y, jitter, vw, vh);
    let targetPts = [];
    if (Array.isArray(params.waypoints)) {
      targetPts = params.waypoints.map(([x, y]) => [x, y]);
    } else if (params.angle !== undefined && params.distance !== undefined) {
      const rad = (params.angle * Math.PI) / 180;
      targetPts = [[origin.x + params.distance * Math.cos(rad), origin.y - params.distance * Math.sin(rad)]];
    } else {
      targetPts = [[origin.x + (params.dx ?? 0), origin.y + (params.dy ?? 0)]];
    }
    const moveMs = params.moveMs ?? Math.max(120, targetPts.length * 80);
    const holdMs = params.holdMs ?? 500;
    const lastPt = targetPts[targetPts.length - 1];
    const strokes = [
      {
        points: [[origin.x, origin.y], ...targetPts, lastPt],
        startMs: 0,
        durationMs: moveMs + holdMs,
      },
    ];
    if (Array.isArray(params.buttons)) {
      for (const btn of params.buttons) {
        const bPt = jitterPoint(btn.x, btn.y, jitter, vw, vh);
        strokes.push({
          points: [[bPt.x, bPt.y]],
          startMs: btn.atMs ?? 0,
          durationMs: btn.durationMs ?? 50,
        });
      }
    }
    await executeMultiStrokes(strokes, vw, vh, token);
    return { moveMs, holdMs };
  }

  async function handleGesture(params, token) {
    const { width: vw, height: vh } = getViewportMetrics();
    if (Array.isArray(params?.strokes)) {
      await executeMultiStrokes(params.strokes, vw, vh, token);
      return { strokes: params.strokes.length };
    }
    if (Array.isArray(params?.segments) && params.segments.length > 0) {
      for (const seg of params.segments) {
        ensureNotAborted(token);
        await executeMultiStrokes(seg?.strokes, vw, vh, token);
      }
      return { segments: params.segments.length };
    }
    throw invalidPayload('gesture requires non-empty strokes or segments.');
  }

  function setNativeControlValue(el, nextValue) {
    const proto = el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && typeof desc.set === 'function') {
      desc.set.call(el, nextValue);
    } else {
      el.value = nextValue;
    }
  }

  function insertIntoTextControl(el, str) {
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
    const next = el.value.slice(0, start) + str + el.value.slice(end);
    setNativeControlValue(el, next);
    const caret = start + str.length;
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      // Some input types (email/number) disallow setSelectionRange
    }
  }

  function insertIntoContentEditable(el, str) {
    try {
      el.focus({ preventScroll: true });
    } catch {
      // Ignore
    }
    if (typeof document.execCommand === 'function') {
      try {
        if (document.execCommand('insertText', false, str)) {
          return;
        }
      } catch {
        // Fallback to Selection/Range
      }
    }
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      const node = document.createTextNode(str);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      el.textContent = (el.textContent || '') + str;
    }
  }

  function dispatchInputEvents(el, inputType, data) {
    try {
      el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, composed: true, inputType, data }));
    } catch {
      // Ignore
    }
    try {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, composed: true, inputType, data }));
    } catch {
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
  }

  function clearEditableElement(el) {
    if (el.isContentEditable) {
      const sel = window.getSelection();
      if (sel) {
        sel.selectAllChildren(el);
        sel.deleteFromDocument();
      } else {
        el.textContent = '';
      }
      dispatchInputEvents(el, 'deleteContentBackward', null);
    } else {
      setNativeControlValue(el, '');
      dispatchInputEvents(el, 'deleteContentBackward', null);
    }
  }

  function dispatchCharKeyEvents(el, ch) {
    const code = ch === ' '
      ? 'Space'
      : ch === '\n'
        ? 'Enter'
        : /^[a-zA-Z]$/.test(ch)
          ? `Key${ch.toUpperCase()}`
          : /^[0-9]$/.test(ch)
            ? `Digit${ch}`
            : '';
    const key = ch === '\n' ? 'Enter' : ch;
    const keyCode = ch === '\n' ? 13 : ch.toUpperCase().charCodeAt(0);
    const init = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      key,
      code,
      keyCode,
      which: keyCode,
      shiftKey: ch !== ch.toLowerCase() && ch === ch.toUpperCase(),
    };
    const kd = new KeyboardEvent('keydown', init);
    el.dispatchEvent(kd);
    el.dispatchEvent(new KeyboardEvent('keypress', { ...init, charCode: ch.charCodeAt(0) }));
    return kd;
  }

  function submitElementForm(el) {
    const kd = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
    });
    const notCanceled = el.dispatchEvent(kd);
    el.dispatchEvent(new KeyboardEvent('keypress', { bubbles: true, cancelable: true, view: window, key: 'Enter', code: 'Enter', keyCode: 13, which: 13, charCode: 13 }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, cancelable: true, view: window, key: 'Enter', code: 'Enter', keyCode: 13, which: 13 }));
    if (notCanceled && el.form) {
      if (typeof el.form.requestSubmit === 'function') {
        el.form.requestSubmit();
      } else {
        el.form.submit();
      }
    }
  }

  async function handleType(params, token) {
    if (typeof params?.text !== 'string') {
      throw invalidPayload('type requires string "text".');
    }
    let el = deepActiveElement();
    if (params.targetPoint && Number.isFinite(params.targetPoint.x) && Number.isFinite(params.targetPoint.y)) {
      const hit = deepElementFromPoint(params.targetPoint.x, params.targetPoint.y);
      const targetEditable = isElementEditable(hit)
        ? hit
        : (hit?.closest?.('input, textarea, [contenteditable="true"], [contenteditable=""]')
          || (hit?.tagName === 'LABEL' && hit.control ? hit.control : null));
      if (targetEditable && isElementEditable(targetEditable) && el !== targetEditable && !targetEditable.contains?.(el)) {
        try {
          targetEditable.focus({ preventScroll: true });
        } catch {
          // Ignore focus error
        }
        el = targetEditable;
      }
    }
    if (!isElementEditable(el)) {
      return makeError(
        'ERR_TARGET_NOT_FOUND',
        'No editable input or contenteditable element is currently focused. Tap or click an input field first.',
      );
    }

    if (params.clear) {
      clearEditableElement(el);
    }

    const text = String(params.text ?? '');
    const mode = params.mode || 'auto';
    const human = Boolean(params.human);
    const baseDelay = params.delayMs ?? (mode === 'step' ? 35 : human && mode !== 'paste' ? 42 : 0);
    const shouldStep = mode === 'step' || (mode !== 'paste' && (human || baseDelay > 0));

    if (!shouldStep) {
      if (el.isContentEditable) {
        insertIntoContentEditable(el, text);
      } else {
        insertIntoTextControl(el, text);
      }
      dispatchInputEvents(el, 'insertText', text);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      const chars = Array.from(text);
      for (let i = 0; i < chars.length; i++) {
        ensureNotAborted(token);
        const ch = chars[i];
        dispatchCharKeyEvents(el, ch);
        if (el.isContentEditable) {
          insertIntoContentEditable(el, ch);
        } else {
          insertIntoTextControl(el, ch);
        }
        dispatchInputEvents(el, 'insertText', ch);
        el.dispatchEvent(
          new KeyboardEvent('keyup', {
            bubbles: true,
            cancelable: true,
            composed: true,
            view: window,
            key: ch === '\n' ? 'Enter' : ch,
          }),
        );
        if (i < chars.length - 1) {
          const d = human
            ? clamp(Math.round(baseDelay * (0.65 + Math.random() * 0.85)), 12, 2000)
            : baseDelay;
          if (d > 0) await sleepUnlessAborted(d, token);
        }
      }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (params.submit) {
      ensureNotAborted(token);
      submitElementForm(el);
    }

    return { ok: true, data: { length: text.length, mode: shouldStep ? 'step' : 'paste', submitted: Boolean(params.submit) } };
  }

  function focusAdjacentElement(backward) {
    const focusables = Array.from(
      document.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"])'),
    ).filter((el) => el.offsetParent !== null || window.getComputedStyle(el).position === 'fixed');
    if (!focusables.length) return;
    const cur = deepActiveElement();
    const idx = focusables.indexOf(cur);
    const nextIdx = idx === -1
      ? (backward ? focusables.length - 1 : 0)
      : (idx + (backward ? -1 : 1) + focusables.length) % focusables.length;
    focusables[nextIdx].focus();
  }

  function applyBackspaceOrDelete(el, isDelete) {
    if (el.isContentEditable) {
      document.execCommand?.(isDelete ? 'forwardDelete' : 'delete', false);
      dispatchInputEvents(el, isDelete ? 'deleteContentForward' : 'deleteContentBackward', null);
      return;
    }
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : el.value.length;
    let next = el.value;
    let caret = start;
    if (start !== end) {
      next = el.value.slice(0, start) + el.value.slice(end);
    } else if (!isDelete && start > 0) {
      next = el.value.slice(0, start - 1) + el.value.slice(end);
      caret = start - 1;
    } else if (isDelete && end < el.value.length) {
      next = el.value.slice(0, start) + el.value.slice(end + 1);
    }
    setNativeControlValue(el, next);
    try {
      el.setSelectionRange(caret, caret);
    } catch {
      // Ignore
    }
    dispatchInputEvents(el, isDelete ? 'deleteContentForward' : 'deleteContentBackward', null);
  }

  function getSelectedText(el) {
    if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && typeof el.selectionStart === 'number') {
      return el.value.slice(el.selectionStart, el.selectionEnd);
    }
    return window.getSelection()?.toString() || '';
  }

  async function handlePageKey(params, token) {
    const action = params.action || 'press';
    const repeat = clamp(params.repeat ?? 1, 1, 50);
    const human = Boolean(params.human);
    const mods = new Set(params.modifiers || []);
    const modFlags = {
      ctrlKey: mods.has('CTRL'),
      altKey: mods.has('ALT'),
      shiftKey: mods.has('SHIFT'),
      metaKey: mods.has('META'),
    };
    const primarySpec = params.primarySpec;
    const modSpecs = params.modSpecs || [];
    let copiedText;

    for (let r = 0; r < repeat; r++) {
      ensureNotAborted(token);
      const target = deepActiveElement() || document.body || document.documentElement;

      if (action === 'press' || action === 'down') {
        for (const ms of modSpecs) {
          target.dispatchEvent(new KeyboardEvent('keydown', {
            bubbles: true, cancelable: true, composed: true, view: window, ...modFlags,
            key: ms.key, code: ms.code, keyCode: ms.keyCode, which: ms.keyCode, location: ms.location || 1,
          }));
        }
        if (primarySpec) {
          const kd = new KeyboardEvent('keydown', {
            bubbles: true, cancelable: true, composed: true, view: window, ...modFlags,
            key: primarySpec.key, code: primarySpec.code, keyCode: primarySpec.keyCode, which: primarySpec.keyCode,
            location: primarySpec.location || 0, repeat: r > 0,
          });
          const notCanceled = target.dispatchEvent(kd);
          if (notCanceled) {
            const canonical = params.canonical;
            const editable = isElementEditable(target);
            if ((canonical === 'CTRL+A' || canonical === 'META+A')) {
              if (editable && typeof target.select === 'function') {
                target.select();
              } else if (editable && target.isContentEditable) {
                window.getSelection()?.selectAllChildren(target);
              } else {
                window.getSelection()?.selectAllChildren(document.body || document.documentElement);
              }
            } else if (canonical === 'CTRL+C' || canonical === 'META+C') {
              copiedText = getSelectedText(target);
              try {
                await navigator.clipboard?.writeText(copiedText);
              } catch {
                // Handled gracefully by returning copiedText to background
              }
            } else if ((canonical === 'CTRL+V' || canonical === 'META+V') && editable) {
              let pasteStr = params.clipboardText;
              if (pasteStr === undefined) {
                try {
                  pasteStr = await navigator.clipboard?.readText();
                } catch {
                  pasteStr = undefined;
                }
              }
              if (typeof pasteStr === 'string' && pasteStr.length > 0) {
                if (target.isContentEditable) insertIntoContentEditable(target, pasteStr);
                else insertIntoTextControl(target, pasteStr);
                dispatchInputEvents(target, 'insertFromPaste', pasteStr);
              }
            } else if (canonical === 'BACKSPACE' && editable) {
              applyBackspaceOrDelete(target, false);
            } else if (canonical === 'DELETE' && editable) {
              applyBackspaceOrDelete(target, true);
            } else if ((canonical === 'TAB' || canonical === 'SHIFT+TAB')) {
              focusAdjacentElement(mods.has('SHIFT'));
            } else if ((canonical === 'ENTER' || canonical === 'NUMPAD_ENTER') && editable) {
              if (target.tagName === 'TEXTAREA' || target.isContentEditable) {
                if (target.isContentEditable) insertIntoContentEditable(target, '\n');
                else insertIntoTextControl(target, '\n');
                dispatchInputEvents(target, 'insertLineBreak', '\n');
              } else if (target.form) {
                if (typeof target.form.requestSubmit === 'function') target.form.requestSubmit();
                else target.form.submit();
              }
            } else if (!editable) {
              if (canonical === 'SPACE' || canonical === 'PAGE_DOWN') window.scrollBy(0, Math.round(window.innerHeight * 0.85));
              else if (canonical === 'PAGE_UP') window.scrollBy(0, -Math.round(window.innerHeight * 0.85));
              else if (canonical === 'HOME') window.scrollTo(0, 0);
              else if (canonical === 'END') window.scrollTo(0, document.documentElement.scrollHeight);
              else if (canonical === 'DOWN') window.scrollBy(0, 80);
              else if (canonical === 'UP') window.scrollBy(0, -80);
              else if (canonical === 'RIGHT') window.scrollBy(80, 0);
              else if (canonical === 'LEFT') window.scrollBy(-80, 0);
            }
          }
        }
      }

      if (action === 'press' || action === 'up') {
        if (primarySpec) {
          target.dispatchEvent(new KeyboardEvent('keyup', {
            bubbles: true, cancelable: true, composed: true, view: window, ...modFlags,
            key: primarySpec.key, code: primarySpec.code, keyCode: primarySpec.keyCode, which: primarySpec.keyCode,
            location: primarySpec.location || 0,
          }));
        }
        for (let i = modSpecs.length - 1; i >= 0; i--) {
          const ms = modSpecs[i];
          target.dispatchEvent(new KeyboardEvent('keyup', {
            bubbles: true, cancelable: true, composed: true, view: window, ...modFlags,
            key: ms.key, code: ms.code, keyCode: ms.keyCode, which: ms.keyCode, location: ms.location || 1,
          }));
        }
      }

      if (r < repeat - 1) {
        await sleepUnlessAborted(human ? 25 + Math.floor(Math.random() * 25) : 20, token);
      }
    }

    return { ok: true, data: { key: params.canonical, ...(copiedText !== undefined ? { copiedText } : {}) } };
  }

  async function dispatchContentCommand(msg) {
    if (msg.type === 'omnipilot_abort') {
      abortCounter += 1;
      return { ok: true };
    }
    if (msg.type !== 'omnipilot_cmd') return undefined;

    const token = abortCounter;
    const { command, params = {} } = msg;

    try {
      switch (command) {
        case 'viewport_info': {
          return {
            ok: true,
            data: {
              screen: getViewportMetrics(),
              activePackage: window.location.origin || window.location.hostname || window.location.href,
              activeWindow: document.title || window.location.href,
              url: window.location.href,
            },
          };
        }
        case 'ui_tree':
          return { ok: true, data: collectUiTree(params) };
        case 'observe': {
          const tree = collectUiTree({ includeAll: Boolean(params?.includeAll) });
          const maxElems = Math.min(500, Math.max(1, params?.maxElements || 200));
          const compact = params?.compact !== false;
          const interactiveOnly = Boolean(params?.interactiveOnly);
          const raw = Array.isArray(tree.elements) ? tree.elements : [];
          const filtered = raw.filter((el) => {
            if (interactiveOnly) return Boolean(el.clickable || el.editable || el.scrollable || el.checkable);
            if (!compact) return true;
            return Boolean(
              el.clickable || el.editable || el.scrollable || el.checkable ||
              (el.text && String(el.text).trim()) ||
              (el.contentDesc && String(el.contentDesc).trim()),
            );
          }).slice(0, maxElems);
          const elements = filtered.map((el, i) => ({ ref: `e${i + 1}`, ...el }));
          globalThis.__omniPilotLastRefs = Object.fromEntries(elements.map((e) => [e.ref, e]));
          return {
            ok: true,
            data: {
              ...tree,
              elementCount: elements.length,
              totalCount: raw.length,
              elements,
              keepAwake: {
                active: Boolean(globalThis.__omniPilotWakeLock),
                supported: typeof navigator !== 'undefined' && Boolean(navigator.wakeLock),
                reason: 'browser cannot control OS screen timeout',
              },
            },
          };
        }
        case 'resolve_selector': {
          const selector = params?.selector || {};
          if (selector.ref) {
            const hit = globalThis.__omniPilotLastRefs?.[selector.ref];
            if (!hit) {
              return makeError('ERR_TARGET_NOT_FOUND', `Cached ref "${selector.ref}" not found; run observe first.`);
            }
            return { ok: true, data: { element: hit } };
          }
          const tree = collectUiTree({ includeAll: true });
          const raw = (tree.elements || []).map((el, i) => ({ ref: `e${i + 1}`, ...el }));
          const norm = (s) => String(s || '').trim().toLowerCase();
          const exact = [];
          const partial = [];
          for (const el of raw) {
            let isExact = true;
            let isContains = true;
            if (selector.text !== undefined) {
              const w = norm(selector.text);
              const g = norm(el.text);
              if (g !== w) isExact = false;
              if (!g.includes(w)) isContains = false;
            }
            if (selector.contentDesc !== undefined) {
              const w = norm(selector.contentDesc);
              const g = norm(el.contentDesc);
              if (g !== w) isExact = false;
              if (!g.includes(w)) isContains = false;
            }
            if (selector.resourceId !== undefined) {
              const w = norm(selector.resourceId);
              const g = norm(el.resourceId);
              if (g !== w) isExact = false;
              if (!g.includes(w)) isContains = false;
            }
            if (selector.className !== undefined) {
              const w = norm(selector.className);
              const g = norm(el.className);
              if (g !== w) isExact = false;
              if (!g.includes(w)) isContains = false;
            }
            if (isExact && !selector.contains) exact.push(el);
            else if (isContains) partial.push(el);
          }
          const matches = selector.contains ? partial : (exact.length > 0 ? exact : partial);
          if (matches.length === 0) {
            return makeError('ERR_TARGET_NOT_FOUND', `No DOM element matched selector ${JSON.stringify(selector)}.`);
          }
          if (selector.nth !== undefined) {
            if (selector.nth >= matches.length) {
              return makeError('ERR_TARGET_NOT_FOUND', `Selector nth=${selector.nth} out of range (${matches.length} matches).`);
            }
            return { ok: true, data: { element: matches[selector.nth] } };
          }
          if (matches.length > 1) {
            return {
              ok: false,
              error: {
                code: 'ERR_AMBIGUOUS_TARGET',
                message: `Selector matched ${matches.length} DOM elements. Pass nth or ref.`,
                details: { candidates: matches.slice(0, 12).map((m) => ({ ref: m.ref, text: m.text, contentDesc: m.contentDesc, resourceId: m.resourceId, center: m.center })) },
              },
            };
          }
          return { ok: true, data: { element: matches[0] } };
        }
        case 'wait_for': {
          const conds = params || {};
          const timeoutMs = Math.min(300_000, Math.max(100, conds.timeoutMs || 15_000));
          const start = Date.now();
          const check = () => {
            ensureNotAborted(token);
            const tree = collectUiTree({ includeAll: false });
            const elems = Array.isArray(tree.elements) ? tree.elements : [];
            const texts = elems.map((e) => String(e.text || '').trim().toLowerCase());
            const descs = elems.map((e) => String(e.contentDesc || '').trim().toLowerCase());
            const ids = elems.map((e) => String(e.resourceId || '').trim().toLowerCase());
            const classes = elems.map((e) => String(e.className || '').trim().toLowerCase());
            const origin = String(window.location.origin || '').toLowerCase();
            if (conds.packageName && !origin.includes(String(conds.packageName).toLowerCase())) return { ok: false, tree };
            if (conds.text && !texts.some((t) => t === String(conds.text).trim().toLowerCase())) return { ok: false, tree };
            if (conds.textContains && !texts.some((t) => t.includes(String(conds.textContains).toLowerCase()))) return { ok: false, tree };
            if (conds.textGone && texts.some((t) => t.includes(String(conds.textGone).toLowerCase()))) return { ok: false, tree };
            if (conds.contentDesc && !descs.some((d) => d === String(conds.contentDesc).trim().toLowerCase())) return { ok: false, tree };
            if (conds.contentDescContains && !descs.some((d) => d.includes(String(conds.contentDescContains).toLowerCase()))) return { ok: false, tree };
            if (conds.contentDescGone && descs.some((d) => d.includes(String(conds.contentDescGone).toLowerCase()))) return { ok: false, tree };
            if (conds.resourceId && !ids.some((id) => id.includes(String(conds.resourceId).toLowerCase()))) return { ok: false, tree };
            if (conds.className && !classes.some((c) => c.includes(String(conds.className).toLowerCase()))) return { ok: false, tree };
            return { ok: true, tree };
          };
          const initial = check();
          if (initial.ok) {
            return { ok: true, data: { found: true, elapsedMs: Date.now() - start, lastSeen: initial.tree } };
          }
          const foundRes = await new Promise((resolve, reject) => {
            let done = false;
            let observer = null;
            let timer = null;
            let debounce = null;
            let abortPoll = null;
            const cleanup = () => {
              if (observer) observer.disconnect();
              if (timer) clearTimeout(timer);
              if (debounce) clearTimeout(debounce);
              if (abortPoll) clearInterval(abortPoll);
            };
            const finish = (found, tree) => {
              if (done) return;
              done = true;
              cleanup();
              resolve({ found, elapsedMs: Date.now() - start, lastSeen: tree });
            };
            const fail = (err) => {
              if (done) return;
              done = true;
              cleanup();
              reject(err);
            };
            const evaluate = () => {
              try {
                const r = check();
                if (r.ok) finish(true, r.tree);
              } catch (err) {
                fail(err);
              }
            };
            if (typeof MutationObserver === 'function' && document.documentElement) {
              observer = new MutationObserver(() => {
                if (debounce) return;
                debounce = setTimeout(() => {
                  debounce = null;
                  evaluate();
                }, 40);
              });
              observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
            }
            abortPoll = setInterval(() => {
              if (token !== abortCounter) {
                fail(Object.assign(new Error('Remote control is paused by user.'), { code: 'ERR_PAUSED_BY_USER' }));
              }
            }, 80);
            timer = setTimeout(() => {
              try {
                const last = check();
                finish(last.ok, last.tree);
              } catch (err) {
                fail(err);
              }
            }, timeoutMs);
          });
          return { ok: true, data: foundRes };
        }
        case 'tap':
        case 'long_press':
        case 'click':
          return { ok: true, data: await handleTapOrClick(params, token) };
        case 'move':
          return { ok: true, data: await handleMove(params, token) };
        case 'scroll':
          return { ok: true, data: await handleScroll(params, token) };
        case 'swipe':
          return { ok: true, data: await handleSwipe(params, token) };
        case 'pinch':
          return { ok: true, data: await handlePinch(params, token) };
        case 'multi_tap':
          return { ok: true, data: await handleMultiTap(params, token) };
        case 'two_finger_swipe':
          return { ok: true, data: await handleTwoFingerSwipe(params, token) };
        case 'rotate':
          return { ok: true, data: await handleRotate(params, token) };
        case 'joystick':
          return { ok: true, data: await handleJoystick(params, token) };
        case 'gesture':
          return { ok: true, data: await handleGesture(params, token) };
        case 'draw': {
          const strokes = Array.isArray(params?.strokes) ? params.strokes : [];
          if (strokes.length === 0) return makeError('ERR_INVALID_PAYLOAD', 'draw requires non-empty strokes array.');
          const batchSize = Math.max(1, Math.min(10, Number(params.batchSize) || 8));
          const gapMs = Math.max(0, Math.min(500, Number(params.gapMs) || 12));
          let dispatched = 0;
          const t0 = performance.now();
          for (let i = 0; i < strokes.length; i += batchSize) {
            ensureNotAborted(token);
            const slice = strokes.slice(i, i + batchSize);
            for (const s of slice) {
              ensureNotAborted(token);
              const pts = Array.isArray(s?.points) ? s.points : [];
              if (pts.length === 0) continue;
              const dur = Math.max(8, Math.min(10_000, Number(s.durationMs) || 35));
              if (pts.length === 1) {
                await handleTapOrClick({ x: pts[0][0], y: pts[0][1], durationMs: dur }, token);
              } else {
                await handleGesture({ strokes: [{ points: pts, startMs: 0, durationMs: dur }] }, token);
              }
              dispatched += 1;
            }
            if (gapMs > 0 && i + batchSize < strokes.length) {
              await sleepUnlessAborted(gapMs, token);
            }
          }
          return { ok: true, data: { dispatched, elapsedMs: Math.round(performance.now() - t0) } };
        }
        case 'highlight': {
          const x = Number(params?.x);
          const y = Number(params?.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return makeError('ERR_INVALID_PAYLOAD', 'highlight requires finite x, y.');
          const radius = Math.max(6, Math.min(300, Number(params?.radius) || 36));
          const durationMs = Math.max(50, Math.min(5000, Number(params?.durationMs) || 450));
          const color = typeof params?.color === 'string' && params.color.trim() ? params.color.trim() : '#22D3EE';
          const ring = document.createElement('div');
          ring.setAttribute('data-omnipilot-highlight', '1');
          Object.assign(ring.style, {
            position: 'fixed',
            left: `${Math.round(x - radius)}px`,
            top: `${Math.round(y - radius)}px`,
            width: `${radius * 2}px`,
            height: `${radius * 2}px`,
            borderRadius: '50%',
            border: `3px solid ${color}`,
            boxShadow: `0 0 12px ${color}`,
            pointerEvents: 'none',
            zIndex: '2147483647',
            opacity: '0.95',
            transition: `opacity ${durationMs}ms ease-out`,
          });
          (document.body || document.documentElement).appendChild(ring);
          setTimeout(() => { ring.style.opacity = '0'; }, 30);
          setTimeout(() => { ring.remove(); }, durationMs + 50);
          return { ok: true, data: { highlighted: true, x, y, durationMs } };
        }
        case 'region_hash': {
          const rx = Number(params?.x) || 0;
          const ry = Number(params?.y) || 0;
          const rw = Math.max(1, Number(params?.w) || 200);
          const rh = Math.max(1, Number(params?.h) || 200);
          // Sample canvas pixels directly if a canvas covers the region, else hash DOM elements inside rect.
          let hashSource = '';
          let mode = 'dom';
          const canvases = Array.from(document.querySelectorAll('canvas'));
          for (const cv of canvases) {
            const rect = cv.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) continue;
            const overlaps = !(rx + rw < rect.left || rx > rect.right || ry + rh < rect.top || ry > rect.bottom);
            if (!overlaps) continue;
            try {
              const ctx2d = cv.getContext('2d');
              if (ctx2d) {
                const sx = Math.max(0, Math.floor((rx - rect.left) * (cv.width / rect.width)));
                const sy = Math.max(0, Math.floor((ry - rect.top) * (cv.height / rect.height)));
                const sw = Math.max(1, Math.min(cv.width - sx, Math.floor(rw * (cv.width / rect.width))));
                const sh = Math.max(1, Math.min(cv.height - sy, Math.floor(rh * (cv.height / rect.height))));
                const img = ctx2d.getImageData(sx, sy, sw, sh).data;
                const stride = Math.max(4, Math.floor(img.length / 2048) * 4);
                const bytes = [];
                for (let k = 0; k < img.length; k += stride) bytes.push(img[k], img[k + 1], img[k + 2]);
                hashSource = bytes.join(',');
                mode = 'canvas';
                break;
              }
            } catch {
              // Tainted cross-origin canvas falls through to DOM hash
            }
          }
          if (!hashSource) {
            const els = Array.from(document.querySelectorAll('button,a,input,textarea,select,div,span,p,h1,h2,h3'))
              .slice(0, 400)
              .filter((el) => {
                const r = el.getBoundingClientRect();
                return r.width > 0 && r.height > 0 && !(rx + rw < r.left || rx > r.right || ry + rh < r.top || ry > r.bottom);
              })
              .map((el) => `${el.tagName}:${(el.textContent || '').trim().slice(0, 40)}`);
            hashSource = els.join('|');
          }
          // Fast FNV-1a 64-bit hex hash (zero dependencies, sync inside content script)
          let h1 = 0x811c9dc5;
          let h2 = 0x9e3779b1;
          for (let i = 0; i < hashSource.length; i++) {
            const c = hashSource.charCodeAt(i);
            h1 ^= c; h1 = Math.imul(h1, 0x01000193);
            h2 ^= c + i; h2 = Math.imul(h2, 0x85ebca6b);
          }
          const hash = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
          return {
            ok: true,
            data: {
              hash,
              mode,
              width: rw,
              height: rh,
              ...(params?.prevHash !== undefined ? { changed: hash !== params.prevHash } : {}),
            },
          };
        }
        case 'fill_form': {
          const fields = Array.isArray(params?.fields) ? params.fields : [];
          if (fields.length === 0) return makeError('ERR_INVALID_PAYLOAD', 'fill_form requires non-empty fields.');
          let filled = 0;
          for (const f of fields) {
            ensureNotAborted(token);
            const r = await handleType({ selector: f.selector, text: String(f.text ?? ''), clear: Boolean(f.clear) }, token);
            if (!r?.ok) return r;
            filled += 1;
          }
          let submitted = false;
          if (params.submit) {
            const subRes = params.submitSelector
              ? await handleTapOrClick({ selector: params.submitSelector }, token)
              : await handlePageKey({ key: 'ENTER' }, token);
            if (subRes && subRes.ok === false) return subRes;
            submitted = true;
          }
          return { ok: true, data: { filled, submitted } };
        }
        case 'type':
          return await handleType(params, token);
        case 'key':
          return await handlePageKey(params, token);
        default:
          return makeError('ERR_UNSUPPORTED', `Unsupported content command: ${command}`);
      }
    } catch (err) {
      return makeError(err?.code || 'ERR_INTERNAL', err?.message || String(err));
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    dispatchContentCommand(message).then((res) => {
      if (res !== undefined) sendResponse(res);
    });
    return true;
  });
})();
