/**
 * Day factor for the interface (spec 3, item 1): how much glare the frame has to fight.
 * 0 at night, about 0.5 at the title's dawn (t 0.27), 1 from about 0.31 to 0.69. Pure.
 * @module ui/polish/daylight
 */

/** @param {number} t day fraction 0..1 (0.25 sunrise, 0.5 noon, 0.75 sunset) */
export function dayFactor(t) {
  const v = (Math.sin(2 * Math.PI * (t - 0.25)) + 0.05) / 0.35;
  return Math.min(1, Math.max(0, v));
}
