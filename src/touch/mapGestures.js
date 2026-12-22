/**
 * The chart on touch (docs/specs/mobile.md 2.7): one finger pans, two fingers pinch to zoom.
 * `ui/map.js` pans on mouse events and zooms on wheel events; this module turns fingers into
 * exactly those events, so the chart itself is not edited. Its touch chrome (`#touch-map`) is
 * a Close button, a Centre button and a short hint.
 * @module touch/mapGestures
 */
import { pinchToWheel } from './stick.js';
import { iconEl } from './icons.js';

/**
 * @param {import('../main.js').Ctx} ctx
 * @param {import('../core/input.js').Input} input
 */
export function createMapGestures(ctx, input) {
  const ui = document.getElementById('ui') ?? document.body;

  // ---- Chrome --------------------------------------------------------------------------------
  const chrome = document.createElement('div');
  chrome.id = 'touch-map';
  chrome.hidden = true;
  /** @param {string} id @param {string} icon @param {string} label */
  const button = (id, icon, label) => {
    const b = document.createElement('div');
    b.className = `tm-btn tm-${id}`;
    b.setAttribute('role', 'button');
    b.setAttribute('aria-label', label);
    b.appendChild(iconEl(icon));
    return b;
  };
  const closeBtn = button('close', 'close', 'Close the chart');
  const centreBtn = button('centre', 'centre', 'Centre on you');
  const hint = document.createElement('div');
  hint.className = 'tm-hint';
  hint.textContent = 'Drag to move · Pinch to zoom';
  chrome.append(closeBtn, centreBtn, hint);
  ui.appendChild(chrome);

  /** A press that acts on release, if the finger is still on the button. */
  function tapButton(node, fn) {
    let pointer = /** @type {number|null} */ (null);
    node.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (pointer !== null) return;
      pointer = e.pointerId;
      try {
        node.setPointerCapture(e.pointerId);
      } catch {
        /* gone already */
      }
      node.classList.add('is-down');
    });
    const up = (e) => {
      if (e.pointerId !== pointer) return;
      pointer = null;
      node.classList.remove('is-down');
      const r = node.getBoundingClientRect();
      const inside = e.clientX >= r.left - 12 && e.clientX <= r.right + 12 && e.clientY >= r.top - 12 && e.clientY <= r.bottom + 12;
      if (e.type === 'pointerup' && inside) fn();
    };
    node.addEventListener('pointerup', up);
    node.addEventListener('pointercancel', up);
  }
  tapButton(closeBtn, () => ctx.systems.map?.close?.());
  tapButton(centreBtn, () => input.virtual.tap('KeyC'));

  // ---- Fingers to mouse and wheel events ---------------------------------------------------------
  /** @type {HTMLElement|null} */
  let view = null;
  /** @type {HTMLCanvasElement|null} */
  let canvas = null;
  /** Active fingers: id -> last position. @type {Map<number, {x: number, y: number}>} */
  const fingers = new Map();
  let dragging = false;
  let pinchDist = 0;
  let midX = 0;
  let midY = 0;

  const mouse = (type, target, x, y) => target.dispatchEvent(new MouseEvent(type, { button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  const startDrag = (x, y) => {
    if (!canvas) return;
    mouse('mousedown', canvas, x, y);
    dragging = true;
  };
  const endDrag = (x, y) => {
    if (!dragging) return;
    mouse('mouseup', window, x, y);
    dragging = false;
  };

  function twoFingers() {
    const [a, b] = [...fingers.values()];
    return { d: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  /** @param {PointerEvent} e */
  function onDown(e) {
    if (e.pointerType === 'mouse' || !ctx.systems.map?.isOpen) return; // a real mouse already works
    e.preventDefault(); // also stops the browser's compatibility mouse events for this touch
    if (fingers.size >= 2) return;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      view?.setPointerCapture(e.pointerId);
    } catch {
      /* gone already */
    }
    if (fingers.size === 1) startDrag(e.clientX, e.clientY);
    else {
      // Two fingers: the one-finger drag ends; the pinch starts from here.
      const [first] = [...fingers.values()];
      endDrag(first.x, first.y);
      const t = twoFingers();
      pinchDist = t.d;
      midX = t.x;
      midY = t.y;
    }
  }

  /** @param {PointerEvent} e */
  function onMove(e) {
    const f = fingers.get(e.pointerId);
    if (!f || !canvas) return;
    f.x = e.clientX;
    f.y = e.clientY;
    if (fingers.size === 1) {
      if (dragging) mouse('mousemove', window, f.x, f.y);
      return;
    }
    const t = twoFingers();
    // The midpoint's own movement pans: sent as a short one-finger drag.
    if (Math.abs(t.x - midX) + Math.abs(t.y - midY) > 0.5) {
      mouse('mousedown', canvas, midX, midY);
      mouse('mousemove', window, t.x, t.y);
      mouse('mouseup', window, t.x, t.y);
    }
    midX = t.x;
    midY = t.y;
    if (pinchDist > 4 && t.d > 4) {
      const deltaY = pinchToWheel(t.d / pinchDist);
      if (Math.abs(deltaY) >= 1) {
        canvas.dispatchEvent(new WheelEvent('wheel', { clientX: t.x, clientY: t.y, deltaY, deltaMode: 0, bubbles: true, cancelable: true }));
        pinchDist = t.d;
      }
    } else pinchDist = t.d;
  }

  /** @param {PointerEvent} e */
  function onUp(e) {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    fingers.delete(e.pointerId);
    if (fingers.size === 0) endDrag(e.clientX, e.clientY);
    else {
      // One of two fingers lifted: a new drag starts at the one that remains.
      const [rest] = [...fingers.values()];
      startDrag(rest.x, rest.y);
    }
  }

  function drop() {
    if (fingers.size === 0 && !dragging) return;
    fingers.clear();
    endDrag(midX, midY);
  }

  function attach() {
    if (view) return true;
    view = /** @type {HTMLElement|null} */ (document.querySelector('.sw-map'));
    canvas = /** @type {HTMLCanvasElement|null} */ (view?.querySelector('.sw-map__canvas') ?? null);
    if (!view || !canvas) {
      view = null;
      return false;
    }
    view.addEventListener('pointerdown', onDown);
    view.addEventListener('pointermove', onMove);
    view.addEventListener('pointerup', onUp);
    view.addEventListener('pointercancel', onUp);
    return true;
  }

  let open = false;
  let hintLeft = 0;

  return {
    chrome,
    drop,
    /** @param {number} dt */
    update(dt) {
      if (!attach()) return;
      const want = !!ctx.systems.map?.isOpen && input.mode === 'touch';
      if (want !== open) {
        open = want;
        chrome.hidden = !want;
        if (want) {
          hintLeft = 3;
          hint.classList.remove('is-quiet');
        } else drop();
      }
      if (open && hintLeft > 0) {
        hintLeft -= dt;
        if (hintLeft <= 0) hint.classList.add('is-quiet');
      }
    },
    /** Rectangles for the test harness. */
    layout() {
      const rect = (n) => {
        const r = n.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
      };
      return { open, close: rect(closeBtn), centre: rect(centreBtn) };
    },
    dispose() {
      drop();
      if (view) {
        view.removeEventListener('pointerdown', onDown);
        view.removeEventListener('pointermove', onMove);
        view.removeEventListener('pointerup', onUp);
        view.removeEventListener('pointercancel', onUp);
      }
      chrome.remove();
    },
  };
}
