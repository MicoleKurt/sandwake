/**
 * The loading screen's DOM (`#boot` in index.html): the number, the gold line and its tip,
 * the mark's seven arc segments, the step name, the progressbar's ARIA values, the stall
 * message, the failure panels and the fade onto the title (docs/specs/loading.md L6, L7).
 * @module ui/loading/view
 */
import { easeShown } from './progress.js';

/**
 * @param {Document} [doc]
 */
export function createView(doc = document) {
  const el = /** @type {HTMLElement|null} */ (doc.getElementById('boot'));
  const q = (s) => /** @type {HTMLElement|null} */ (el?.querySelector(s) ?? null);
  const num = q('.b-n');
  const track = q('.b-track');
  const fill = q('.b-fill');
  const tip = q('.b-tip');
  const step = q('.b-step');
  const slow = q('.b-slow');
  const slowLabel = q('.b-slow-l');
  const detail = q('.b-detail');
  const hintEl = q('.b-hint');
  const segs = el ? [...el.querySelectorAll('.b-seg')] : [];
  const reduced = () => {
    try {
      return matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch {
      return false;
    }
  };

  let shown = 0;
  let lastN = -1;
  let lastLabel = '';
  let lastLit = -1;
  let lastFill = -1;

  /**
   * Draw a frame. `value` is the real progress (0..1), `percent` its whole-percent cap (99
   * until complete), `dt` seconds since the last call (0 jumps straight to the value).
   * @param {number} value @param {number} percent @param {string} label @param {number} dt
   */
  function render(value, percent, label, dt) {
    shown = dt <= 0 || reduced() ? Math.max(shown, value) : easeShown(shown, value, dt);
    const n = Math.min(percent, Math.floor(shown * 100 + 1e-6));
    if (Math.abs(shown - lastFill) > 1e-4) {
      lastFill = shown;
      if (fill) fill.style.transform = `scaleX(${shown.toFixed(4)})`;
      if (tip) {
        tip.style.transform = `translateX(${(shown * 100).toFixed(3)}%)`;
        tip.style.opacity = shown > 0.002 && shown < 0.999 ? '1' : '0';
      }
    }
    const lit = Math.min(segs.length, Math.floor((n / 100) * segs.length + 1e-6));
    if (lit !== lastLit) {
      lastLit = lit;
      segs.forEach((s, i) => s.classList.toggle('on', i < lit));
    }
    if (n !== lastN || label !== lastLabel) {
      if (num && n !== lastN) num.textContent = String(n);
      if (step && label !== lastLabel) step.textContent = label;
      lastN = n;
      lastLabel = label;
      track?.setAttribute('aria-valuenow', String(n));
      track?.setAttribute('aria-valuetext', `${n} percent. ${label}.${lastHint ? ` ${lastHint}` : ''}`);
    }
    return n;
  }

  let lastHint = '';
  /**
   * The secondary line under the step name (an empty string hides it). It explains a long
   * wait, for example the first visit's shader compile; it is not a live region, so screen
   * readers are not interrupted (the progressbar's value text carries it instead).
   * @param {string} text
   */
  function hint(text) {
    if (!hintEl || text === lastHint) return;
    lastHint = text;
    hintEl.textContent = text;
    hintEl.hidden = !text;
    const n = Math.max(0, lastN);
    track?.setAttribute('aria-valuetext', `${n} percent. ${lastLabel}.${text ? ` ${text}` : ''}`);
  }

  /** @param {string} label */
  function showSlow(label) {
    if (!slow) return;
    if (slowLabel) slowLabel.textContent = label;
    if (slow.hidden) {
      slow.hidden = false;
      el?.setAttribute('data-state', 'slow');
      requestAnimationFrame(() => /** @type {HTMLElement|null} */ (slow.querySelector('button'))?.focus({ preventScroll: true }));
    }
  }

  function hideSlow() {
    if (!slow || slow.hidden) return;
    slow.hidden = true;
    el?.setAttribute('data-state', 'loading');
  }

  /** @param {() => void} fn */
  function onKeepWaiting(fn) {
    el?.addEventListener('click', (e) => {
      const b = /** @type {any} */ (e.target)?.closest?.('[data-act="wait"]');
      if (b) fn();
    });
  }

  /**
   * Show a failure panel (`nogl`, `fetch`, `lost`, `error`).
   * @param {string} kind @param {unknown} [err] @param {string} [where]
   */
  function fail(kind, err, where) {
    const root = doc.documentElement;
    root.setAttribute('data-boot', kind);
    if (detail && err) {
      const e = /** @type {any} */ (err);
      const text = String(e?.stack || e?.message || err);
      detail.textContent = `${where ? `Stage: ${where}\n` : ''}${text.split('\n').slice(0, 12).join('\n')}\n\n${navigator.userAgent}`;
    }
    if (el) {
      el.hidden = false;
      el.setAttribute('data-state', 'failed');
    }
    if (slow) slow.hidden = true;
    if (hintEl) hintEl.hidden = true;
    requestAnimationFrame(() => /** @type {HTMLElement|null} */ (el?.querySelector(`[data-err="${kind}"] button`))?.focus({ preventScroll: true }));
  }

  /**
   * Fade onto the title. Resolves when the cover is hidden.
   * @returns {Promise<void>}
   */
  function fadeOut() {
    return new Promise((resolve) => {
      if (!el) return resolve();
      const ms = reduced() ? 200 : 900;
      el.setAttribute('data-state', 'done');
      setTimeout(() => {
        if (el.getAttribute('data-state') === 'done') el.hidden = true;
        resolve();
      }, ms + 60);
    });
  }

  return {
    el,
    render,
    showSlow,
    hideSlow,
    hint,
    onKeepWaiting,
    fail,
    fadeOut,
    get shown() {
      return shown;
    },
  };
}
