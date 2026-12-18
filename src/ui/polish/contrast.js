/**
 * WCAG 2.1 contrast helpers and the interface's ink/shade token table (spec
 * docs/specs/interface-polish.md section 7). Pure: no DOM, used by the tests.
 * @module ui/polish/contrast
 */

/** @typedef {[number, number, number]} RGB 0..255 sRGB */

/** @param {string} hex '#rrggbb' @returns {RGB} */
export function hexRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** sRGB channel (0..255) to linear light. @param {number} c */
const lin = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

/** WCAG relative luminance. @param {RGB} rgb */
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

/** WCAG contrast ratio between two opaque colours. @param {RGB} a @param {RGB} b */
export function ratio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Composite `fg` at `alpha` over opaque `bg` (sRGB blend, as browsers paint). @param {RGB} fg @param {number} alpha @param {RGB} bg @returns {RGB} */
export const over = (fg, alpha, bg) => /** @type {RGB} */ (fg.map((c, i) => c * alpha + bg[i] * (1 - alpha)));

/** Interface tokens. Alpha is the token's own opacity (ink-2 and ink-3 are ink at 0.82 / 0.66). */
export const TOKENS = Object.freeze({
  ink: { rgb: hexRgb('#f3ead8'), alpha: 1 },
  'ink-2': { rgb: hexRgb('#f3ead8'), alpha: 0.82 },
  'ink-3': { rgb: hexRgb('#f3ead8'), alpha: 0.66 },
  teal: { rgb: hexRgb('#58d6c4'), alpha: 1 },
  ember: { rgb: hexRgb('#d8744a'), alpha: 1 },
  'ember-text': { rgb: hexRgb('#eb9a72'), alpha: 1 },
});

/** The shade every scrim is made of. */
export const SHADE = /** @type {RGB} */ ([14, 10, 7]);
/** Reference worst-case sand (brighter than any sampled noon sand). */
export const REF_SAND = hexRgb('#e6cfa0');

/**
 * Contrast of a token over `rgb(shade / a)` laid on a background (default: the reference sand).
 * @param {keyof typeof TOKENS} token @param {number} a shade alpha @param {RGB} [bg]
 */
export function tokenOnShade(token, a, bg = REF_SAND) {
  const back = over(SHADE, a, bg);
  const t = TOKENS[token];
  return ratio(over(t.rgb, t.alpha, back), back);
}

/**
 * Minimum shade alpha each token is allowed to sit on, and the ratio it must reach there
 * (AA: 4.5 for text, 3 for large text and graphics).
 */
export const MIN_SHADE = Object.freeze({
  ink: { shade: 0.56, need: 4.5 },
  'ink-2': { shade: 0.62, need: 4.5 },
  'ink-3': { shade: 0.72, need: 4.5 },
  teal: { shade: 0.66, need: 4.5 },
  'ember-text': { shade: 0.8, need: 4.5 },
});
