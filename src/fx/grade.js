/**
 * Time-of-day colour grade (bible section 7, stage 7). Pure: post.js evaluates it every frame
 * and the tests check its limits (saturation never above 1.08, tints within a few percent).
 * @module fx/grade
 */

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// Tint hues normalised to unit luminance (linear): shadows #2A3A5A, highlights #FFE2B8.
const SHADOW_HUE = [0.55, 1.0, 2.43];
const HIGH_HUE = [1.26, 0.96, 0.61];

/**
 * @typedef {{ sat: number, shadowTint: number[], highTint: number[], bloom: number, contrast?: number }} Grade
 */

/**
 * @param {number} elevDeg sun elevation, degrees
 * @param {number} night   0..1
 * @param {number} storm   0..1
 * @param {Grade} out
 * @returns {Grade}
 */
export function gradeFor(elevDeg, night, storm, out) {
  // Golden weight peaks around 2..12 deg of sun elevation (dawn and evening).
  const golden = smoothstep(-4, 3, elevDeg) * (1 - smoothstep(14, 30, elevDeg));
  const noon = smoothstep(30, 60, elevDeg);
  // look-terrain: with a low sun the lit sand already sits at the top of the allowed
  // saturation (the key light is amber), so the grade no longer adds any: it takes 3% off.
  let sat = 1.0 - 0.03 * golden + 0.02 * noon - 0.08 * night;
  sat *= 1 - 0.3 * storm; // the storm wash itself happens in the shader
  out.sat = Math.min(1.08, Math.max(0.5, sat));
  const ks = 0.04 + 0.03 * golden + 0.03 * night;
  const kh = 0.03 + 0.03 * golden;
  for (let c = 0; c < 3; c++) {
    out.shadowTint[c] = 1 + (SHADOW_HUE[c] - 1) * ks;
    out.highTint[c] = 1 + (HIGH_HUE[c] - 1) * kh;
  }
  out.bloom = 0.06 + 0.06 * night;
  // look-terrain T9: a gentle display-linear S-curve at noon (flat high light needs it).
  out.contrast = 0.12 * noon * (1 - storm);
  return out;
}
