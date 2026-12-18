/**
 * Waking and ignition staging (spec beacon-realism B7): pure functions of the wake progress,
 * the ignition age and a glass piece's span. The tested timelines in beacons.js (`ignition`,
 * `stepWakeProgress`) are inputs and are never changed. Every function is total at
 * `age = Infinity` (a restored, settled spire).
 *
 * The GLSL in stoneMaterial.js mirrors `pieceBrightness`.
 * @module world/beaconLook/staging
 */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Metres of seam behind the head piece over which pieces finish warming up. */
export const WARM_SPAN = 3.6;

/**
 * Brightness multiplier of one seam glass piece spanning [y0, y1] (metres above the pedestal
 * top) when the light has climbed to `fillY`: dark until the fill reaches it, 2x while it is
 * the head piece, then warming from 0.25 to 1 over the next few metres of climb.
 * @param {number} fillY metres; Infinity = settled
 * @param {number} y0
 * @param {number} y1
 * @returns {number}
 */
export function pieceBrightness(fillY, y0, y1) {
  if (!(fillY > y0)) return 0;
  if (fillY < y1) return 2;
  const behind = fillY - y1;
  if (behind === Infinity) return 1;
  return 0.25 + 0.75 * smooth(0, WARM_SPAN, behind);
}

/**
 * Height the light has climbed to while waking: from the niche head (2.1 m) to the top of
 * the shaft as the progress goes 0..1. Zero progress is no light at all.
 * @param {number} progress 0..1
 * @param {number} H shaft height, m
 * @returns {number} metres above the pedestal top (-1 when dark)
 */
export function wakeFillY(progress, H) {
  if (!(progress > 0)) return -1;
  return 2.1 + clamp01(progress) * (H - 2.1);
}

/**
 * Point-light placement while waking and after ignition (spec B1, B7): the light climbs with
 * the head (`1.6 + progress * H * 0.3`, capped at 14 m) at a low intensity proportional to
 * the progress, then eases down to the settled height LIGHT_SETTLED_Y during the seam flood.
 * Settled low on the axis, inverse-square gives the court a real pool: brightest at the foot
 * of the steps, falling away to the kerb.
 * @param {number} progress wake progress 0..1 (ignored once lit)
 * @param {number} seam ignition seam flood 0..1 (0 when not lit)
 * @param {boolean} lit
 * @param {number} H shaft height, m
 * @param {{y: number, k: number}} out y above the plinth surface, intensity factor 0..1
 */
export function lightPlacement(progress, seam, lit, H, out) {
  const settled = LIGHT_SETTLED_Y;
  const climb = (p) => Math.min(14, 1.6 + p * H * 0.3);
  if (lit) {
    const from = climb(1);
    const t = smooth(0, 1, seam);
    out.y = from + (settled - from) * t;
    out.k = 0.35 + 0.65 * t;
    return out;
  }
  const p = clamp01(progress);
  out.y = climb(p);
  out.k = 0.35 * p;
  return out;
}

/** Settled height of the beacon light above the plinth surface (m). */
export const LIGHT_SETTLED_Y = 6.5;

/**
 * Lantern and beam settle flicker (spec B7): +-20% easing to +-3% between 2.7 s and 6 s of
 * ignition, then the slow 0.2 Hz breath at +-5%. Deterministic in `t`.
 * @param {number} age ignition age, s (Infinity = settled)
 * @param {number} t time, s
 * @returns {number} multiplier around 1
 */
export function settleFlicker(age, t) {
  const breath = 0.05 * Math.sin(t * 1.2566);
  if (!(age < 6)) return 1 + breath;
  const amp = age < 2.7 ? 0.2 : 0.2 + (0.03 - 0.2) * smooth(2.7, 6, age);
  const f = Math.sin(t * 23.1) * 0.6 + Math.sin(t * 37.7 + 1.3) * 0.4;
  return 1 + amp * f;
}

/**
 * Lantern throat display brightness: a flash when the lantern catches at 1.2 s, then 12.
 * @param {number} age ignition age, s (negative / -1 = not lit, Infinity = settled)
 * @returns {number}
 */
export function lanternLevel(age) {
  if (!(age >= 1.2)) return 0;
  if (age === Infinity) return 12;
  const k = age - 1.2;
  return 12 * (1 + 1.8 * Math.exp(-k * 4)) * smooth(0, 0.08, k);
}

/**
 * Wake plate display brightness: leads the hold, 0 to 2 over the first 0.2 s (0.08 of the
 * progress at the 2.5 s hold), 2 once lit.
 * @param {number} progress 0..1
 * @param {boolean} lit
 * @returns {number}
 */
export function plateLevel(progress, lit) {
  if (lit) return 2;
  return 2 * smooth(0, 0.08, progress);
}
