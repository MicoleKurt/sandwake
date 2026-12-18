/**
 * Interface fit (spec section 6): one design pixel `--u` = 1px x fitScale. Pure.
 * @module ui/polish/fit
 */

/** Reference viewport the interface is drawn for. */
export const REF_W = 1600;
export const REF_H = 900;

/**
 * Scale of one design pixel for a CSS viewport: clamp(0.85, min(w/1600, h/900), 1.4).
 * @param {number} w @param {number} h
 */
export function fitScale(w, h) {
  const s = Math.min(w / REF_W, h / REF_H);
  return Math.round(Math.min(1.4, Math.max(0.85, s)) * 1000) / 1000;
}

/**
 * Small or short CSS viewports (high browser zoom, small windows) use the compact layout.
 * @param {number} w @param {number} h
 */
export const isCompact = (w, h) => h < 620 || w < 1100;
