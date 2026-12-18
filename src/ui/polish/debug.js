/**
 * Capture helpers (`?debug=1`): ctx.debug.ui.polish. Every look-ui view starts with
 * reset(), since views share one page and state leaks between them.
 * @module ui/polish/debug
 */
import { rememberTab } from './tabs.js';

/**
 * @param {any} ctx @param {any} els @param {any} api
 */
export function installDebug(ctx, els, api) {
  if (!ctx.debug) return;
  const root = document.documentElement;
  const status = /** @type {HTMLElement|null} */ (els.title?.querySelector('.status'));
  let forced = false;
  /** What forceGauge() overwrote in hud.js's gauge, so clear() can hand it back unchanged. */
  let gaugeSaved = /** @type {null|{ cls: string, speed: string, offset: string|null }} */ (null);
  const restoreGauge = () => {
    const g = document.getElementById('hud-gauge');
    if (!g) return;
    if (gaugeSaved) {
      // hud.js only writes the gauge when its own cache of the last value changes, so hand
      // back what it would show for the live state now (what its cache holds), not the
      // markup from before the force: otherwise the next view's numbers never update.
      const w = ctx.state?.worm;
      const vig = Math.max(0, Math.min(100, w?.vigor ?? 100));
      g.classList.toggle('on', ctx.state?.mode === 'riding');
      g.classList.toggle('low', vig < 35);
      g.classList.toggle('surge', /\bsurge\b/.test(gaugeSaved.cls));
      const sp = g.querySelector('.speed');
      if (sp) sp.textContent = typeof w?.speed === 'number' ? String(Math.round(w.speed)) : gaugeSaved.speed;
      const fill = g.querySelector('.fill');
      if (fill) fill.setAttribute('stroke-dashoffset', (100 - vig).toFixed(1));
      gaugeSaved = null;
    }
  };
  let holdTimer = /** @type {any} */ (0);
  let holding = false;
  const stopHold = () => {
    if (holdTimer) clearInterval(holdTimer);
    holdTimer = 0;
  };
  /** Undo every capture-only override on the HUD (pins, forced gauge, held toast). */
  const releaseHud = () => {
    stopHold();
    for (const id of ['lui-pin', 'lui-pin-toast', 'lui-hide-card']) document.getElementById(id)?.remove();
    document.getElementById('hud-card')?.classList.remove('beacon');
    restoreGauge();
  };
  const polish = {
    /** Restore reduced motion, modality, tab and forced HUD classes. */
    reset() {
      ctx.settings?.set?.('reducedMotion', 'system');
      api.setModality('pointer');
      rememberTab('Picture');
      polish.loading(false);
      releaseHud();
      root.setAttribute('data-polish', '1');
      api.resampleDay();
    },
    /** Show the title's loading state (wordmark, status, hairline). @param {boolean} on */
    loading(on) {
      if (!els.title) return;
      if (on) {
        if (!els.title.classList.contains('ready')) return;
        forced = true;
        els.title.classList.remove('ready');
        if (status) status.hidden = false;
      } else if (forced) {
        forced = false;
        els.title.classList.add('ready');
        if (status) status.hidden = true;
      }
    },
    /** Select a settings tab by name (Picture, Sound, Controls, Interface, Progress). @param {string} name */
    tab(name) {
      return api.selectTab(name);
    },
    /** Force the input modality. @param {'keys'|'pointer'} m */
    input(m) {
      api.setModality(m);
    },
    /** Kill switch for before/after: polish(false) restores the old look. @param {boolean} on */
    enable(on) {
      root.toggleAttribute('data-polish', on);
    },
    day() {
      api.resampleDay();
    },
    /** Hold a toast on screen for a capture (hud.js expires it during the terrain wait). @param {string} text */
    pinToast(text) {
      const toast = document.getElementById('hud-toast');
      if (!toast) return;
      toast.textContent = text;
      toast.classList.add('on');
      if (!document.getElementById('lui-pin-toast')) {
        const s = document.createElement('style');
        s.id = 'lui-pin-toast';
        s.textContent = '#hud-toast{opacity:1!important;transform:none!important}';
        document.head.appendChild(s);
      }
    },
    /** Keep region and beacon cards off this capture (one arrives with the teleport). */
    hideCard() {
      if (document.getElementById('lui-hide-card')) return;
      const s = document.createElement('style');
      s.id = 'lui-hide-card';
      s.textContent = '#hud-card{visibility:hidden!important}';
      document.head.appendChild(s);
    },
    /** Keep a toast up for a whole capture: re-pin it every `every` ms until `until` ms, or
     * until the harness clears the HUD for the next view. `each` runs first on every tick.
     * @param {string} text @param {(() => void)|null} [each] @param {number} [every] @param {number} [until] */
    holdToast(text, each = null, every = 2500, until = 20000) {
      stopHold();
      const t0 = performance.now();
      const tick = () => {
        holding = true;
        try {
          each?.();
          polish.pinToast(text);
        } finally {
          holding = false;
        }
        if (performance.now() - t0 >= until) stopHold();
      };
      tick();
      holdTimer = setInterval(tick, every);
    },
    /** Force the vigor gauge into a state for a capture; clear() restores what hud.js wrote.
     * @param {'low'|'surge'} cls @param {string} speed @param {string} offset */
    forceGauge(cls, speed, offset) {
      const g = document.getElementById('hud-gauge');
      if (!g) return;
      const sp = g.querySelector('.speed');
      const fill = g.querySelector('.fill');
      if (!gaugeSaved) gaugeSaved = { cls: g.getAttribute('class') ?? '', speed: sp?.textContent ?? '', offset: fill?.getAttribute('stroke-dashoffset') ?? null };
      g.classList.add('on', cls);
      g.classList.remove(cls === 'low' ? 'surge' : 'low');
      if (sp) sp.textContent = speed;
      fill?.setAttribute('stroke-dashoffset', offset);
    },
    /** Hold a title card on screen for a capture (hud.js would fade it on its own clock). @param {string} title @param {string} label @param {boolean} [beacon] */
    pinCard(title, label, beacon = false) {
      const card = document.getElementById('hud-card');
      if (!card) return;
      /** @type {HTMLElement} */ (card.querySelector('.card-title')).textContent = title;
      /** @type {HTMLElement} */ (card.querySelector('.card-label')).textContent = label;
      card.classList.toggle('beacon', beacon);
      card.classList.remove('out', 'quick');
      card.classList.add('in');
      if (!document.getElementById('lui-pin')) {
        const s = document.createElement('style');
        s.id = 'lui-pin';
        s.textContent = '#hud-card{opacity:1!important;animation:none!important}#hud-card *,#hud-card *::before,#hud-card *::after{animation:none!important}';
        document.head.appendChild(s);
      }
    },
  };
  ctx.debug.ui = Object.assign(ctx.debug.ui ?? {}, { polish });
  // The harness clears the HUD before every view: a pinned card must not leak into the next one.
  const clear = ctx.debug.ui.clear;
  ctx.debug.ui.clear = (...args) => {
    if (holding) return typeof clear === 'function' ? clear(...args) : undefined;
    releaseHud();
    rememberTab('Picture');
    return typeof clear === 'function' ? clear(...args) : undefined;
  };
}
