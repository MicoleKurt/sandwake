/**
 * Body forms (docs/specs/body-realism.md items 8 and 10): radius and profile functions for
 * the boots and lower legs. Same sweeps and ring counts as before (riderMesh.js), so no
 * triangles are added; the shaft's rings are redistributed toward the ankle, where the
 * slouch folds need them.
 * @module player/body/forms
 */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const gauss = (x, c, w) => Math.exp(-(((x - c) / w) ** 2));

/** Boot shaft base radius by height (metres): ankle 44 mm, calf 64 mm, cuff 61 mm. */
const BOOT_PROFILE = [
  [0.05, 0.05],
  [0.11, 0.044],
  [0.2, 0.05],
  [0.33, 0.063],
  [0.42, 0.06],
  [0.47, 0.061],
];

/** Smooth interpolation through the boot profile. */
export function bootBase(y) {
  const P = BOOT_PROFILE;
  if (y <= P[0][0]) return P[0][1];
  for (let i = 1; i < P.length; i++) {
    if (y <= P[i][0]) {
      const t = (y - P[i - 1][0]) / (P[i][0] - P[i - 1][0]);
      const s = t * t * (3 - 2 * t);
      return P[i - 1][1] + (P[i][1] - P[i - 1][1]) * s;
    }
  }
  return P[P.length - 1][1];
}

/**
 * Soft boot over the lower leg, radius at height y and angle a (0 front, pi back, +pi/2
 * toward +x): calf belly behind, an Achilles hollow above the heel, ankle bones, and three
 * slouch folds round the ankle (deepest in front and behind).
 * @param {number} y @param {number} a
 */
export function bootRadius(y, a) {
  const r = bootBase(y);
  const c = Math.cos(a);
  const s = Math.sin(a);
  // Ellipse: deeper front to back than across.
  const rn = r * 1.07;
  const rb = r * 0.95;
  let R = 1 / Math.sqrt((c / rn) ** 2 + (s / rb) ** 2);
  const back = Math.max(0, -c);
  R += 0.011 * back ** 1.5 * gauss(y, 0.31, 0.07); // calf belly, behind
  R += 0.006 * Math.abs(s) * gauss(y, 0.32, 0.07); // and outward
  R -= 0.006 * back ** 4 * gauss(y, 0.14, 0.035); // Achilles hollow
  R += 0.004 * Math.abs(s) ** 6 * gauss(y, 0.1, 0.014); // ankle bones
  R += 0.006 * slouch(y, a);
  return R;
}

/**
 * Slouch folds: three compression rolls between y 0.10 and 0.22, about 4.5 cm apart,
 * uneven round the leg; 0..1.
 * @param {number} y @param {number} a
 */
export function slouch(y, a) {
  const band = smooth(0.09, 0.115, y) * (1 - smooth(0.2, 0.225, y));
  if (band <= 0) return 0;
  const ph = (2 * Math.PI * (y - 0.1)) / 0.045 + 0.9 * Math.sin(1.3 * a + 0.4) + 0.4 * Math.sin(3.1 * a);
  const fold = Math.pow(0.5 + 0.5 * Math.cos(ph), 1.6);
  return band * fold * (0.45 + 0.55 * Math.abs(Math.cos(a)));
}

/**
 * Height of shaft ring t (0..1) between y0 and y1: more rings round the ankle (the folds),
 * fewer up the smooth calf.
 * @param {number} t @param {number} y0 @param {number} y1
 */
export function shaftY(t, y0, y1) {
  // 60% of the rings over the first 0.17 m.
  const k = 0.6;
  const yA = Math.min(y1, y0 + 0.17);
  return t < k ? y0 + (yA - y0) * (t / k) : yA + (y1 - yA) * ((t - k) / (1 - k));
}

/** Foot dimensions (metres): heel z, toe z, width and height along t 0 (heel) .. 1 (toe). */
export const FOOT = {
  zH: 0.075,
  zT: -0.21,
  width: (t) => (0.072 + (0.108 - 0.072) * smooth(0, 0.62, t)) * (1 - 0.28 * smooth(0.76, 1, t)),
  height: (t) => 0.122 + (0.06 - 0.122) * smooth(0.18, 0.78, t) - 0.006 * smooth(0.85, 1, t),
};

/**
 * Sole: centre height and half-thickness along t (heel block 22 mm, forefoot 12 mm, toe spring),
 * and its half-width relative to the foot (a welt lip about 4 mm proud).
 */
export const SOLE = {
  y: (t) => 0.0095 + 0.0055 * smooth(0.35, 0.15, t) + 0.004 * smooth(0.85, 1, t),
  half: (t) => 0.0065 + 0.0045 * smooth(0.35, 0.15, t),
  widthK: 0.585,
};

/**
 * Raised hood profile (spec item 7): v, height, lateral radius, front-back radius, centre z,
 * face-opening half-gap. The cloth follows the skull over the crown; from the occiput it
 * bridges to the shoulders as a cone (head width 0.21 m to a 0.34 m base on the yoke), so
 * the neck disappears.
 */
export const HOOD_KEYS = [
  [0.0, 1.806, 0.012, 0.018, 0.05, 0],
  [0.08, 1.797, 0.05, 0.062, 0.04, 0],
  [0.18, 1.773, 0.088, 0.104, 0.026, 0.0],
  [0.3, 1.725, 0.107, 0.124, 0.015, 0.5],
  [0.42, 1.666, 0.112, 0.132, 0.016, 0.88],
  [0.54, 1.614, 0.113, 0.13, 0.022, 0.92],
  [0.64, 1.572, 0.12, 0.128, 0.026, 0.76],
  [0.72, 1.545, 0.132, 0.126, 0.028, 0.5],
  [0.8, 1.518, 0.148, 0.124, 0.026, 0.32],
  [0.88, 1.494, 0.165, 0.12, 0.024, 0.22],
];

/**
 * Hood relief, metres (added to the radius): a pouch of slack at the nape, three deep nape
 * folds, a seam ridge over the crown.
 * @param {number} a angle round the head (0 front, pi back) @param {number} vv 0 crown .. 0.88 base
 */
export function hoodRelief(a, vv) {
  const back = Math.max(0, -Math.cos(a));
  let r = 0.022 * back * back * gauss(vv, 0.66, 0.09);
  const fold = Math.pow(0.5 + 0.5 * Math.cos((2 * Math.PI * (a - Math.PI)) / 0.6), 0.6);
  r += 0.015 * Math.pow(back, 1.5) * fold * smooth(0.5, 0.7, vv);
  const seamBack = Math.exp(-(((a - Math.PI) / 0.06) ** 2));
  const af = Math.min(a, 2 * Math.PI - a);
  const seamFront = Math.exp(-((af / 0.06) ** 2));
  r += 0.003 * (seamBack + seamFront) * (1 - smooth(0.4, 0.58, vv));
  return r;
}
