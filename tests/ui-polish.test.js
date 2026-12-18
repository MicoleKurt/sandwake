import { describe, it, expect } from 'vitest';
import { ratio, hexRgb, tokenOnShade, MIN_SHADE, TOKENS } from '../src/ui/polish/contrast.js';
import { fitScale, isCompact } from '../src/ui/polish/fit.js';
import { dayFactor } from '../src/ui/polish/daylight.js';
import { next, rows } from '../src/ui/polish/nav.js';
import { wordmarkSvg, duneProfile } from '../src/ui/polish/wordmark.js';

describe('contrast (spec section 7)', () => {
  const ALPHAS = [0.4, 0.5, 0.56, 0.58, 0.62, 0.66, 0.72, 0.8, 0.88];
  const TABLE = {
    ink: [3.22, 4.26, 5.1, 5.41, 6.12, 6.94, 8.37, 10.66, 13.22],
    'ink-2': [2.7, 3.45, 4.03, 4.25, 4.74, 5.3, 6.25, 7.73, 9.32],
    'ink-3': [2.28, 2.81, 3.21, 3.37, 3.7, 4.06, 4.69, 5.61, 6.54],
    teal: [2.17, 2.87, 3.43, 3.65, 4.12, 4.67, 5.63, 7.18, 8.9],
    ember: [1.19, 1.58, 1.89, 2.01, 2.27, 2.57, 3.1, 3.95, 4.9],
    'ember-text': [1.72, 2.28, 2.73, 2.9, 3.27, 3.71, 4.47, 5.7, 7.07],
  };
  it('reproduces the table to within 0.01', () => {
    for (const [token, row] of Object.entries(TABLE))
      ALPHAS.forEach((a, i) => expect(Math.abs(tokenOnShade(/** @type {any} */ (token), a) - row[i])).toBeLessThanOrEqual(0.01));
  });
  it('reproduces the unshaded references', () => {
    const ink = TOKENS.ink.rgb;
    expect(ratio(ink, hexRgb('#e6cfa0'))).toBeCloseTo(1.27, 2);
    expect(ratio(ink, hexRgb('#847a85'))).toBeCloseTo(3.44, 2);
    expect(ratio(ink, hexRgb('#111c40'))).toBeCloseTo(13.9, 1);
  });
  it('every token meets AA on the least shade it is allowed on', () => {
    for (const [token, rule] of Object.entries(MIN_SHADE)) expect(tokenOnShade(/** @type {any} */ (token), rule.shade)).toBeGreaterThanOrEqual(rule.need);
  });
  it('ribbons (0.58) and the noon card band (0.56) carry ink text; ember is never text', () => {
    expect(tokenOnShade('ink', 0.58)).toBeGreaterThanOrEqual(4.5);
    expect(tokenOnShade('ink', 0.56)).toBeGreaterThanOrEqual(4.5);
    expect(tokenOnShade('ember', 0.8)).toBeLessThan(4.5);
  });
  it('large text needs 3:1 from shade 0.40; teal graphics 3:1 from 0.56', () => {
    expect(tokenOnShade('ink', 0.4)).toBeGreaterThanOrEqual(3);
    expect(tokenOnShade('teal', 0.56)).toBeGreaterThanOrEqual(3);
  });
});

describe('fit (spec section 6)', () => {
  const ROWS = [
    [1280, 720, 0.85, false],
    [1024, 576, 0.85, true],
    [853, 480, 0.85, true],
    [1600, 900, 1, false],
    [1920, 1080, 1.2, false],
    [1536, 864, 0.96, false],
    [1280, 720, 0.85, false],
    [2560, 1440, 1.4, false],
    [2048, 1152, 1.28, false],
    [1707, 960, 1.07, false],
  ];
  it('gives the listed --fit and compact flag for all ten viewports', () => {
    for (const [w, h, fit, compact] of ROWS) {
      expect(fitScale(w, h)).toBeCloseTo(fit, 2);
      expect(isCompact(w, h)).toBe(compact);
    }
  });
});

describe('daylight', () => {
  it('is 0 at night, 1 at noon, about half at the title dawn', () => {
    expect(dayFactor(0)).toBe(0);
    expect(dayFactor(0.95)).toBe(0);
    expect(dayFactor(0.5)).toBe(1);
    const d = dayFactor(0.27);
    expect(d).toBeGreaterThan(0.4);
    expect(d).toBeLessThan(0.6);
  });
  it('rises monotonically through sunrise', () => {
    let last = -1;
    for (let t = 0.25; t <= 0.31; t += 0.005) {
      const d = dayFactor(t);
      expect(d).toBeGreaterThanOrEqual(last);
      last = d;
    }
  });
});

describe('arrow-key model (spec section 4)', () => {
  const KEYS = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];
  /** @type {import('../src/ui/polish/nav.js').Entry[]} */
  const settings = [
    { kind: 'tab', group: 'tabs', active: true },
    { kind: 'tab', group: 'tabs' },
    { kind: 'tab', group: 'tabs' },
    { kind: 'radio', group: 'rows' },
    { kind: 'range', group: 'rows' },
    { kind: 'toggle', group: 'rows' },
  ];
  const menu = [{ kind: 'item', group: 'menu' }, { kind: 'item', group: 'menu' }, { kind: 'item', group: 'menu' }];

  it('Up and Down never change a value', () => {
    for (let i = 0; i < settings.length; i++)
      for (const k of ['ArrowUp', 'ArrowDown']) expect(['move', 'none']).toContain(next(/** @type {any} */ (settings), i, k).op);
  });
  it('menu lists wrap', () => {
    expect(next(/** @type {any} */ (menu), 2, 'ArrowDown')).toEqual({ index: 0, op: 'move' });
    expect(next(/** @type {any} */ (menu), 0, 'ArrowUp')).toEqual({ index: 2, op: 'move' });
    expect(next(/** @type {any} */ (menu), 0, 'End').index).toBe(2);
  });
  it('settings rows clamp and the first row goes up to the tab strip', () => {
    expect(rows(/** @type {any} */ (settings))).toEqual([3, 4, 5]);
    expect(next(/** @type {any} */ (settings), 5, 'ArrowDown').op).toBe('none');
    expect(next(/** @type {any} */ (settings), 3, 'ArrowUp')).toEqual({ index: 0, op: 'move' });
    expect(next(/** @type {any} */ (settings), 0, 'ArrowDown')).toEqual({ index: 3, op: 'move' });
  });
  it('Left and Right step sliders and radios natively; Left from a toggle goes back', () => {
    expect(next(/** @type {any} */ (settings), 4, 'ArrowLeft').op).toBe('native');
    expect(next(/** @type {any} */ (settings), 3, 'ArrowRight').op).toBe('native');
    expect(next(/** @type {any} */ (settings), 5, 'ArrowLeft').op).toBe('back');
    expect(next(/** @type {any} */ (settings), 5, 'ArrowRight').op).toBe('none');
  });
  it('the tab strip wraps and activates', () => {
    expect(next(/** @type {any} */ (settings), 0, 'ArrowLeft')).toEqual({ index: 2, op: 'activate' });
    expect(next(/** @type {any} */ (settings), 2, 'ArrowRight')).toEqual({ index: 0, op: 'activate' });
  });
  it('confirm choices move with Left and Right; a menu enters an open panel with Right', () => {
    const confirm = [{ kind: 'item', group: 'confirm' }, { kind: 'item', group: 'confirm' }];
    expect(next(/** @type {any} */ (confirm), 0, 'ArrowRight')).toEqual({ index: 1, op: 'move' });
    expect(next(/** @type {any} */ (confirm), 1, 'ArrowRight')).toEqual({ index: 0, op: 'move' });
    const open = [...menu, { kind: 'tab', group: 'tabs', active: true }];
    expect(next(/** @type {any} */ (open), 1, 'ArrowRight')).toEqual({ index: 3, op: 'move' });
    expect(next(/** @type {any} */ (menu), 1, 'ArrowRight').op).toBe('none');
  });
  it('PageUp / PageDown switch tabs from a row; every key has an answer', () => {
    expect(next(/** @type {any} */ (settings), 4, 'PageDown').op).toBe('tabNext');
    expect(next(/** @type {any} */ (settings), 4, 'PageUp').op).toBe('tabPrev');
    for (let i = 0; i < settings.length; i++) for (const k of KEYS) expect(next(/** @type {any} */ (settings), i, k)).toHaveProperty('op');
  });
});

describe('wordmark', () => {
  const svg = wordmarkSvg();
  it('is a self-contained SVG with the word once', () => {
    expect(svg).toMatch(/viewBox="0 0 1200 240"/);
    expect(svg.match(/SANDWAKE/g)?.length).toBe(1);
    expect(svg).toMatch(/textLength="1060"/);
  });
  it('references nothing outside itself', () => {
    expect(svg).not.toMatch(/href/);
    const urls = svg.match(/url\([^)]*\)/g) ?? [];
    for (const u of urls) expect(u).toMatch(/^url\(#[\w-]+\)$/);
  });
  it('slip face is back below the baseline (170) before the next letter', () => {
    for (const [crest, end] of [[672, 742], [640, 700], [700, 790]]) {
      const d = duneProfile(crest, end);
      const nums = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
      // The slip face's end point is the last pair of its cubic (before the final S).
      const s = d.lastIndexOf('S');
      const seg = d.slice(0, s).trim().split(/\s+/);
      const [x, y] = seg.slice(-2).map(Number);
      expect(x).toBeCloseTo(Math.max(crest + 34, end), 1);
      expect(y).toBeGreaterThanOrEqual(172);
      expect(nums.length).toBeGreaterThan(10);
    }
  });
});

