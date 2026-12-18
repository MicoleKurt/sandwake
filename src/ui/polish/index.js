/**
 * Interface polish layer (docs/specs/interface-polish.md). One switch: every polish rule is
 * prefixed `:root[data-polish]`, so removing that attribute restores the previous look in
 * the same build (before/after captures, frame-time A/B).
 *
 * Writes on <html>: data-polish (once), data-tier (quality changes), data-input (modality
 * changes only), data-compact and --fit (resize, rAF-debounced), --day (sampled every 2 s,
 * written only when it moved by 0.03 or more). No per-frame DOM writes, no layout reads in
 * update(). Nothing here touches the DOM at module scope (the menus module is imported by
 * the Node tests).
 * @module ui/polish
 */
import './tokens.css';
import './title.css';
import './menus.css';
import './hud.css';
import './chart.css';
import './motion.css';
import { fitScale, isCompact } from './fit.js';
import { dayFactor } from './daylight.js';
import { mountWordmark, placeDune } from './wordmark.js';
import { buildLegend, TITLE_LEGEND, PAUSE_LEGEND } from './legend.js';
import { enhanceSettings, rememberTab, selectTab } from './tabs.js';
import { navigate } from './navdom.js';
import { installDebug } from './debug.js';

/** Menu lists where hover and keyboard focus are one cursor. */
const MENU_ITEMS = '#title nav button, #pause .side nav button, .confirm button';

/**
 * @param {any} ctx game context
 * @param {{ ui: HTMLElement, title: HTMLElement, nav: HTMLElement, dialog: HTMLElement, side: HTMLElement,
 *   sideNav: HTMLElement, panel: HTMLElement, heading: HTMLElement }} els
 */
export function installPolish(ctx, els) {
  const noop = { update() {}, enhanceSettings() {}, navigate: () => false, context() {}, dispose() {} };
  if (typeof document === 'undefined') return noop;
  const root = document.documentElement;
  const offs = [];
  const on = (target, type, fn, opts) => {
    target.addEventListener(type, fn, opts);
    offs.push(() => target.removeEventListener(type, fn, opts));
  };

  root.setAttribute('data-polish', '1');

  // ---- Quality tier ---------------------------------------------------------------------
  const applyTier = () => {
    const t = ctx.quality?.preset ?? ctx.quality?.name;
    if (t) root.setAttribute('data-tier', t);
    else root.removeAttribute('data-tier');
  };
  applyTier();
  const offTier = ctx.events?.on?.('quality:change', applyTier);
  if (typeof offTier === 'function') offs.push(offTier);

  // ---- Input modality -------------------------------------------------------------------
  let modality = 'pointer';
  const setModality = (m) => {
    if (m === modality) return;
    modality = m;
    root.setAttribute('data-input', m);
  };
  root.setAttribute('data-input', modality);
  // Only the menu legends read data-input, so play never writes it: keyboard-and-mouse play
  // would otherwise flip it on every event. Menus are 'title' and 'paused'.
  const inMenu = () => {
    const m = ctx.state?.mode;
    return m === 'title' || m === 'paused';
  };
  // The last device used is remembered in a variable during play and applied once when a
  // menu opens (update() below), so the pause legend matches the key that opened it.
  let lastInput = modality;
  on(window, 'keydown', (e) => {
    if (e.metaKey || e.ctrlKey) return;
    lastInput = 'keys';
    if (modality !== 'keys' && inMenu()) setModality('keys');
  });
  on(window, 'pointermove', () => {
    lastInput = 'pointer';
    if (modality !== 'pointer' && inMenu()) setModality('pointer');
  }, { passive: true });

  // ---- Fit -------------------------------------------------------------------------------
  let fitQueued = 0;
  const applyFit = () => {
    fitQueued = 0;
    const w = window.innerWidth;
    const h = window.innerHeight;
    root.style.setProperty('--fit', String(fitScale(w, h)));
    root.toggleAttribute('data-compact', isCompact(w, h));
  };
  applyFit();
  on(window, 'resize', () => {
    if (!fitQueued) fitQueued = requestAnimationFrame(applyFit);
  });

  // ---- Daylight ---------------------------------------------------------------------------
  let day = -1;
  let dayClock = 2;
  const sampleDay = () => {
    const t = ctx.world?.time?.t;
    if (typeof t !== 'number') return;
    const d = dayFactor(t);
    if (Math.abs(d - day) >= 0.03) {
      day = d;
      root.style.setProperty('--day', d.toFixed(2));
    }
  };
  sampleDay();

  // ---- Title: wordmark and legend -----------------------------------------------------------
  const brand = /** @type {HTMLElement|null} */ (els.title?.querySelector('.brand'));
  const wordmark = mountWordmark(brand);
  if (wordmark && document.fonts?.ready) document.fonts.ready.then(() => placeDune(wordmark)).catch(() => {});
  let titleLegend = /** @type {HTMLElement|null} */ (els.title?.querySelector(':scope > .legend') ?? null);
  if (els.title && !titleLegend) {
    titleLegend = buildLegend(TITLE_LEGEND, 'title-legend');
    els.nav.after(titleLegend);
  }

  // ---- Pause: context line and legend -----------------------------------------------------------
  const contextLine = document.createElement('p');
  contextLine.className = 'label pause-context';
  contextLine.hidden = true;
  els.heading.after(contextLine);
  const pauseLegend = buildLegend(PAUSE_LEGEND, 'pause-legend');
  els.dialog.appendChild(pauseLegend);

  // ---- One cursor for hover and keys in menu lists ----------------------------------------------
  on(els.ui, 'pointerover', (e) => {
    const b = /** @type {HTMLElement|null} */ (/** @type {HTMLElement} */ (e.target).closest?.(MENU_ITEMS));
    if (!b || b === document.activeElement || /** @type {HTMLButtonElement} */ (b).disabled) return;
    b.focus({ preventScroll: true });
  });

  // ---- Chart close control (the chart system is created after the menus) ------------------------
  let closeMounted = false;
  const mountClose = () => {
    const map = ctx.systems?.map;
    if (!map) return;
    closeMounted = true;
    const view = document.querySelector('.sw-map');
    if (!view || typeof map.close !== 'function' || view.querySelector('.sw-map__close')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sw-map__close';
    b.setAttribute('aria-label', 'Close chart');
    b.innerHTML = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M4 2 10 8 16 2 18 4 12 10 18 16 16 18 10 12 4 18 2 16 8 10 2 4Z"/></svg>';
    // The pointer is free while the chart is open; this click is a user gesture.
    b.addEventListener('pointerdown', (e) => e.stopPropagation());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      map.close();
    });
    view.appendChild(b);
  };

  const api = {
    /** @param {number} dt */
    update(dt) {
      if (!closeMounted) mountClose();
      if (lastInput !== modality && inMenu()) setModality(lastInput);
      dayClock += dt;
      if (dayClock >= 2) {
        dayClock = 0;
        sampleDay();
      }
    },
    /** Settings panel built: add the tab strip. @param {HTMLElement} panelRoot */
    enhanceSettings(panelRoot) {
      enhanceSettings(panelRoot);
    },
    /** Arrow keys in the title menu and the dialog. @param {KeyboardEvent} e @param {boolean} dialogOpen @param {() => void} [onMove] */
    navigate(e, dialogOpen, onMove) {
      return navigate(e, dialogOpen
        ? { menu: els.sideNav, panel: els.panel, side: els.sideNav, onMove }
        : { menu: els.nav, panel: null, side: null, onMove });
    },
    /** Pause context line (region, beacons); empty hides it. @param {string} text */
    context(text) {
      // One part per line (region, then beacons): the column is narrow and the panel close.
      contextLine.textContent = '';
      for (const part of text.split(/\s+·\s+/).filter(Boolean)) {
        const span = document.createElement('span');
        span.textContent = part;
        contextLine.appendChild(span);
      }
      contextLine.hidden = !text;
    },
    /** Force a fresh --day sample (debug time jumps). */
    resampleDay() {
      day = -1;
      sampleDay();
    },
    selectTab(name) {
      rememberTab(name);
      return els.panel.hidden ? null : selectTab(els.panel, name, true);
    },
    /** Force the modality (debug); it also becomes the last device used. @param {'keys'|'pointer'} m */
    setModality(m) {
      lastInput = m;
      setModality(m);
    },
    dispose() {
      for (const off of offs) off();
      if (fitQueued) cancelAnimationFrame(fitQueued);
      root.removeAttribute('data-polish');
    },
  };
  installDebug(ctx, els, api);
  return api;
}
