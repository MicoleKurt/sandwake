/**
 * Time-of-day colour grade (bible section 7, stage 7; v2-terrain section 8). Pure: post.js
 * evaluates it every frame and the tests check its limits (saturation never above 1.08, tints
 * within a few percent).
 *
 * Rows (v2-terrain spec section 8), blended by sun elevation, then toward the night row:
 *   noon (over 45 deg)   sat 1.04  contrast 0.20  shadow tint 0.05  high tint 0.02  bloom 0.06
 *   morning (20-40)      1.02      0.12           0.05              0.03            0.06
 *   golden (2-12)        0.97      0.08           0.08              0.07            0.07
 *   dusk (-6 to 1)       0.93      0.05           0.09              0.04            0.08
 *   dawn (am, 0-8)       0.95      0.07           0.08              0.04            0.07
 *   night                0.86      0.10           0.07              0.00            0.10
 * @module fx/grade
 */

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

// Tint hues normalised to unit luminance (linear): shadows #2A3A5A, highlights #FFE2B8.
const SHADOW_HUE = [0.55, 1.0, 2.43];
const HIGH_HUE = [1.26, 0.96, 0.61];

// [elevation deg, sat, contrast, shadow tint weight, high tint weight, bloom]
const PM_ROWS = [
  [-3, 0.93, 0.05, 0.09, 0.04, 0.08],
  [7, 0.97, 0.08, 0.08, 0.07, 0.07],
  [30, 1.0, 0.09, 0.05, 0.03, 0.06],
  [50, 1.0, 0.1, 0.05, 0.02, 0.06],
];
// Morning side: dawn is cooler and softer than golden, not a mirrored sunset.
const AM_ROWS = [
  [-3, 0.93, 0.05, 0.09, 0.04, 0.08],
  [4, 0.95, 0.07, 0.08, 0.04, 0.07],
  [30, 1.0, 0.09, 0.05, 0.03, 0.06],
  [50, 1.0, 0.1, 0.05, 0.02, 0.06],
];
const NIGHT_ROW = [0, 0.86, 0.1, 0.07, 0.0, 0.1];
const ROW = [0, 0, 0, 0, 0, 0];

function rowAt(rows, e) {
  if (e <= rows[0][0]) return rows[0];
  const last = rows[rows.length - 1];
  if (e >= last[0]) return last;
  let i = 0;
  while (e > rows[i + 1][0]) i++;
  const t = smoothstep(rows[i][0], rows[i + 1][0], e);
  for (let k = 1; k < 6; k++) ROW[k] = rows[i][k] + (rows[i + 1][k] - rows[i][k]) * t;
  return ROW;
}

/**
 * @typedef {{ sat: number, shadowTint: number[], highTint: number[], bloom: number, contrast?: number }} Grade
 */

/**
 * @param {number} elevDeg sun elevation, degrees
 * @param {number} night   0..1
 * @param {number} storm   0..1
 * @param {Grade} out
 * @param {boolean} [pm] afternoon / evening (default true); false uses the dawn row
 * @returns {Grade}
 */
export function gradeFor(elevDeg, night, storm, out, pm = true) {
  const r = rowAt(pm ? PM_ROWS : AM_ROWS, elevDeg);
  const n = Math.max(0, Math.min(1, night));
  const sat0 = r[1] + (NIGHT_ROW[1] - r[1]) * n;
  const con = r[2] + (NIGHT_ROW[2] - r[2]) * n;
  const ks = r[3] + (NIGHT_ROW[3] - r[3]) * n;
  const kh = r[4] + (NIGHT_ROW[4] - r[4]) * n;
  const bloom = r[5] + (NIGHT_ROW[5] - r[5]) * n;
  let sat = sat0 * (1 - 0.3 * storm); // the storm wash itself happens in the shader
  out.sat = Math.min(1.08, Math.max(0.5, sat));
  for (let c = 0; c < 3; c++) {
    out.shadowTint[c] = 1 + (SHADOW_HUE[c] - 1) * ks;
    out.highTint[c] = 1 + (HIGH_HUE[c] - 1) * kh;
  }
  out.bloom = bloom;
  out.contrast = con * (1 - storm);
  return out;
}
