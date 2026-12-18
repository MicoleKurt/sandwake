/**
 * The Caller's head as an analytic signed-distance sculpt (docs/specs/face-realism.md 1 and 2.2).
 *
 * Pure module: no three.js, no allocation per sample. Every length is in millimetres in the
 * head frame H: origin at the eye line on the midline, x to the character's right, y up,
 * f forward (out of the face). Rig space: x = x / 1000 + HC.x, y = y / 1000 + HC.y,
 * z = HC.z - f / 1000.
 *
 * The face is an invented individual built from these numbers and procedural noise only.
 */

/** Head centre in rig space (metres), the origin of H. */
export const HC = { x: 0, y: 1.635, z: -0.005 };

/** H (mm) to rig space (m). */
export function hToRig(x, y, f, out) {
  out[0] = HC.x + x / 1000;
  out[1] = HC.y + y / 1000;
  out[2] = HC.z - f / 1000;
  return out;
}

// --- Landmarks (spec 1.3), the contract the tests check -----------------------------------
export const LANDMARKS_MID = {
  vertex: [116, -12],
  glabella: [14, 103],
  nasion: [2, 98],
  rhinion: [-14, 107],
  pronasale: [-38, 119],
  subnasale: [-50, 95],
  labraleSuperius: [-63, 98.5],
  stomion: [-68, 95.5],
  labraleInferius: [-73, 97.5],
  mentolabial: [-83.5, 86],
  pogonion: [-100, 92],
  menton: [-113, 82],
  backOfSkull: [8, -100],
};
export const LANDMARKS_PAIRED = {
  browOverPupil: [31.5, 18, 95],
  infraorbital: [31, -15, 83],
  cheekApex: [42, -24, 84.5],
  zygion: [70.5, -20, 25],
  alare: [18.5, -42, 96],
  mouthCorner: [25, -68.7, 84.5],
  gonion: [57, -88, 10],
};

/** Eyes (spec 2.5, 5.1). */
export const EYE = {
  cx: 31.5,
  cy: 0,
  cf: 74,
  r: 12.0,
  bulge: 1.1,
  irisR: 5.9,
  lidR: 13.9,
  /** Forward axis of the lid frame turned outward (radians). */
  out: (4.5 * Math.PI) / 180,
  alphaM: -1.36,
  alphaL: 1.32,
  upper: 0.31,
  lower: 0.43,
};

// --- Primitive table (spec 2.2) ------------------------------------------------------------
// type: 0 ellipsoid { c, r, yaw }, 1 capsule { a, b, ra, rb }. mirror: evaluate at |x|.
// op: +1 add (smooth union), -1 sub (smooth subtraction). sx scales x before evaluation.
const D2R = Math.PI / 180;
/** @type {Array<any>} */
const ROWS = [
  // name, type, mirror, geometry, op, k
  ['cranium', 'ell', 0, { c: [0, 32, -12], r: [76, 84, 86] }, 1, 0],
  ['forehead', 'ell', 0, { c: [0, 38, 32], r: [61, 52, 66] }, 1, 25],
  ['occiput', 'ell', 0, { c: [0, 8, -70], r: [52, 40, 22] }, 1, 25],
  ['midface', 'ell', 0, { c: [0, -30, 38], r: [55, 60, 52] }, 1, 22],
  ['temple', 'ell', 1, { c: [52, 14, 30], r: [18, 34, 40] }, 1, 20],
  ['sideFace', 'ell', 1, { c: [43, -48, 14], r: [15, 46, 36] }, 1, 18],
  ['zygoma', 'ell', 1, { c: [46, -20, 54], r: [22, 14, 22], yaw: 35 }, 1, 18],
  ['zygArch', 'ell', 1, { c: [58, -16, 18], r: [9, 12, 30] }, 1, 16],
  // Tuned (spec 2.2 weak spots): malar raised a little for the age; buccal as specified.
  ['malar', 'ell', 1, { c: [36, -34, 56.8], r: [22, 26, 24.5] }, 1, 20],
  ['buccal', 'ell', 1, { c: [36, -66, 44], r: [20, 22, 26] }, 1, 18],
  ['ramus', 'cap', 1, { a: [42, -82, 12], b: [60, -24, -2], ra: 9, rb: 8 }, 1, 14],
  ['mandible', 'cap', 1, { a: [42, -84, 14], b: [14, -102, 78], ra: 9, rb: 10 }, 1, 14],
  ['chin', 'ell', 0, { c: [0, -100, 80], r: [23, 13, 12] }, 1, 10],
  ['muzzle', 'ell', 0, { c: [0, -62, 66], r: [30, 22, 26] }, 1, 14],
  ['submental', 'ell', 0, { c: [0, -84, 42], r: [32, 12, 38] }, 1, 14],
  ['neck', 'cap', 0, { a: [0, -85, -6], b: [0, -160, -6], ra: 52, rb: 56, sx: 1.07 }, 1, 14],
  ['nape', 'ell', 0, { c: [0, -92, -45], r: [38, 40, 16] }, 1, 18],
  ['sternomastoid', 'cap', 1, { a: [55, -50, -28], b: [16, -190, 36], ra: 6, rb: 6 }, 1, 12],
  // Local rows (bounding-sphere skip).
  ['browRidge', 'cap', 1, { a: [12, 17, 91.5], b: [46, 19, 82], ra: 7.6, rb: 7.6 }, 1, 12],
  ['glabella', 'ell', 0, { c: [0, 14, 94], r: [12, 9, 9] }, 1, 8],
  ['lateralRim', 'cap', 1, { a: [48, 16, 76], b: [50, -12, 65], ra: 6, rb: 6 }, 1, 10],
  ['infraorbital', 'ell', 1, { c: [30, -20, 72], r: [16, 9, 10] }, 1, 10],
  ['orbit', 'ell', 1, { c: [31.5, 0, 88], r: [18, 13, 12] }, -1, 8],
  ['lidBall', 'ell', 1, { c: [31.5, 0, 74], r: [13.9, 13.9, 13.9] }, 1, 5],
  ['lidHood', 'ell', 1, { c: [42, 9, 82], r: [9, 4, 6] }, 1, 4],
  // Caruncle in the inner corner (wet, pink in the maps).
  ['caruncle', 'ell', 1, { c: [19.2, -0.6, 80.2], r: [3.0, 2.3, 2.4] }, 1, 1.5],
    ['dorsum', 'cap', 0, { a: [0, 3, 89], b: [0, -30, 110], ra: 5, rb: 7 }, 1, 8],
  ['tip', 'ell', 0, { c: [0, -38, 110.5], r: [9, 8, 8.5] }, 1, 6],
  ['ala', 'ell', 1, { c: [11.5, -41, 96], r: [6, 6.5, 7.5], yaw: 25 }, 1, 5],
  ['columella', 'cap', 0, { a: [0, -43.5, 109], b: [0, -48, 93], ra: 3.3, rb: 3.3 }, 1, 3],
  ['noseSide', 'cap', 1, { a: [6, -4, 85], b: [13, -36, 90], ra: 5, rb: 5 }, 1, 10],
  ['alarCrease', 'cap', 1, { a: [15, -34, 92], b: [20, -44, 90], ra: 1.6, rb: 1.6 }, -1, 3],
  ['nostril', 'ell', 1, { c: [7, -46.5, 99], r: [3.2, 3.6, 6.5], yaw: 32 }, -1, 2.5],
  ['upperLipA', 'cap', 1, { a: [0, -64, 92.6], b: [12, -64.3, 90.6], ra: 4.0, rb: 3.7 }, 1, 6],
  ['upperLipB', 'cap', 1, { a: [12, -64.3, 90.6], b: [21, -66.5, 85.2], ra: 3.7, rb: 2.7 }, 1, 6],
  ['upperLipC', 'cap', 1, { a: [21, -66.5, 85.5], b: [25, -68, 80.5], ra: 3, rb: 2 }, 1, 6],
  ['tubercle', 'ell', 0, { c: [0, -65, 94.5], r: [5.5, 3.6, 4.2] }, 1, 3],
  ['lowerLipA', 'cap', 1, { a: [0, -72.6, 91.2], b: [11, -72.3, 89.2], ra: 5.0, rb: 4.6 }, 1, 6],
  ['lowerLipB', 'cap', 1, { a: [11, -72.3, 89.2], b: [20, -70.5, 84.8], ra: 4.6, rb: 3.2 }, 1, 6],
  ['lowerLipC', 'cap', 1, { a: [20, -70.5, 85], b: [25, -68.8, 80.5], ra: 3.4, rb: 2 }, 1, 6],
  ['philtrum', 'cap', 0, { a: [0, -50, 97], b: [0, -58.3, 99], ra: 2.3, rb: 2.3 }, -1, 3],
  ['mouthA', 'cap', 1, { a: [0, -67.9, 96.3], b: [10, -68.1, 94.5], ra: 1.4, rb: 1.4 }, -1, 2.6],
  ['mouthB', 'cap', 1, { a: [10, -68.1, 94.5], b: [19, -68.5, 88.8], ra: 1.4, rb: 1.4 }, -1, 2.6],
  ['mouthC', 'cap', 1, { a: [19, -68.5, 89.3], b: [25.5, -68.8, 86], ra: 1.6, rb: 1.6 }, -1, 3],
  ['mouthPocket', 'ell', 1, { c: [26, -69, 81.5], r: [2.2, 2.2, 2.6] }, -1, 3],
  ['mentolabial', 'cap', 1, { a: [0, -84, 94.5], b: [16, -83, 87], ra: 4, rb: 4 }, -1, 6],
  ['larynx', 'ell', 0, { c: [0, -128, 46], r: [9, 12, 6] }, 1, 8],
];

/** Number of rows evaluated everywhere (global shape); the rest use a bounding-sphere skip. */
const N_GLOBAL = 18;

// Flatten into a Float64Array for an allocation-free inner loop.
// Layout per row (stride 20): type, mirror, op, k, sx, cx|ax, cy|ay, cf|af, rx|bx, ry|by, rf|bf,
// ra, rb, cosYaw, sinYaw, bcx, bcy, bcf, bR, global
const STRIDE = 20;
const TABLE = new Float64Array(ROWS.length * STRIDE);
ROWS.forEach((row, i) => {
  const [, type, mirror, g, op, k] = row;
  const o = i * STRIDE;
  TABLE[o] = type === 'ell' ? 0 : 1;
  TABLE[o + 1] = mirror;
  TABLE[o + 2] = op;
  TABLE[o + 3] = k;
  TABLE[o + 4] = g.sx ?? 1;
  if (type === 'ell') {
    TABLE.set(g.c, o + 5);
    TABLE.set(g.r, o + 8);
    TABLE[o + 13] = Math.cos((g.yaw ?? 0) * D2R);
    TABLE[o + 14] = Math.sin((g.yaw ?? 0) * D2R);
    TABLE.set(g.c, o + 15);
    TABLE[o + 18] = Math.max(...g.r) * (g.sx ?? 1);
  } else {
    TABLE.set(g.a, o + 5);
    TABLE.set(g.b, o + 8);
    TABLE[o + 11] = g.ra;
    TABLE[o + 12] = g.rb;
    TABLE[o + 15] = (g.a[0] + g.b[0]) / 2;
    TABLE[o + 16] = (g.a[1] + g.b[1]) / 2;
    TABLE[o + 17] = (g.a[2] + g.b[2]) / 2;
    TABLE[o + 18] = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1], g.b[2] - g.a[2]) / 2 + Math.max(g.ra, g.rb);
  }
  TABLE[o + 19] = i < N_GLOBAL ? 1 : 0;
});
export const PRIMITIVE_NAMES = ROWS.map((r) => r[0]);

function smin(a, b, k) {
  if (k <= 0) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - (h * h * k) / 4;
}

function primDist(o, x, y, f) {
  if (TABLE[o + 1] > 0 && x < 0) x = -x;
  x /= TABLE[o + 4];
  if (TABLE[o] === 0) {
    let qx = x - TABLE[o + 5];
    const qy = y - TABLE[o + 6];
    let qf = f - TABLE[o + 7];
    const cy = TABLE[o + 13];
    const sy = TABLE[o + 14];
    if (sy !== 0) {
      const lx = qx * cy - qf * sy;
      const lf = qx * sy + qf * cy;
      qx = lx;
      qf = lf;
    }
    const rx = TABLE[o + 8];
    const ry = TABLE[o + 9];
    const rf = TABLE[o + 10];
    const k0 = Math.sqrt((qx / rx) ** 2 + (qy / ry) ** 2 + (qf / rf) ** 2);
    const k1 = Math.sqrt((qx / (rx * rx)) ** 2 + (qy / (ry * ry)) ** 2 + (qf / (rf * rf)) ** 2);
    if (k1 < 1e-12) return -Math.min(rx, ry, rf);
    return (k0 * (k0 - 1)) / k1;
  }
  const ax = TABLE[o + 5];
  const ay = TABLE[o + 6];
  const af = TABLE[o + 7];
  const bx = TABLE[o + 8] - ax;
  const by = TABLE[o + 9] - ay;
  const bf = TABLE[o + 10] - af;
  const px = x - ax;
  const py = y - ay;
  const pf = f - af;
  let h = (px * bx + py * by + pf * bf) / (bx * bx + by * by + bf * bf);
  h = h < 0 ? 0 : h > 1 ? 1 : h;
  const r = TABLE[o + 11] + (TABLE[o + 12] - TABLE[o + 11]) * h;
  return Math.hypot(px - bx * h, py - by * h, pf - bf * h) - r;
}

/** The symmetric sculpt (no asymmetry warp). */
export function sculpt(x, y, f) {
  let d = 1e9;
  const n = ROWS.length;
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE;
    const k = TABLE[o + 3];
    const op = TABLE[o + 2];
    if (TABLE[o + 19] === 0) {
      const mx = TABLE[o + 1] > 0 ? Math.abs(x) : x;
      const lb = Math.hypot(mx - TABLE[o + 15], y - TABLE[o + 16], f - TABLE[o + 17]) - TABLE[o + 18];
      if (op > 0 ? lb - d >= k : d + lb >= k) continue;
    }
    const p = primDist(o, x, y, f);
    d = op > 0 ? smin(d, p, k) : -smin(-d, p, k);
  }
  return d;
}

// --- Asymmetry (spec 1.5): a warp of the sculpt, at most 1.5 mm anywhere ---------------------
const WARP = [
  // centre (x, y, f), sigma, shift (x, y, f)
  [0, -38, 115, 14, -1.2, 0, 0],
  [-30, 18, 92, 16, 0, -1.0, 0],
  [25, -68, 84, 9, 0, 0.8, 0],
  [48, -80, 20, 25, 1.0, 0, 0],
  [0, -104, 84, 16, -0.8, 0, 0],
  [-46, -20, 56, 14, 0, 0, -0.7],
];
const warpOut = [0, 0, 0];
export function warp(x, y, f, out = warpOut) {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  for (let i = 0; i < WARP.length; i++) {
    const w = WARP[i];
    const e = Math.exp(-((x - w[0]) ** 2 + (y - w[1]) ** 2 + (f - w[2]) ** 2) / (w[3] * w[3]));
    out[0] += w[4] * e;
    out[1] += w[5] * e;
    out[2] += w[6] * e;
  }
  return out;
}

let warpOn = true;
/** Tests turn the warp off to check landmarks on the symmetric sculpt. */
export function setWarp(on) {
  warpOn = on;
}

/** The head field in mm (negative inside). */
export function headSdf(x, y, f) {
  if (!warpOn) return sculpt(x, y, f);
  const w = warp(x, y, f);
  return sculpt(x - w[0], y - w[1], f - w[2]);
}

/** Normalised gradient of the field (central difference, 0.2 mm) into out[0..2]. */
export function headGrad(x, y, f, out, e = 0.2) {
  const gx = headSdf(x + e, y, f) - headSdf(x - e, y, f);
  const gy = headSdf(x, y + e, f) - headSdf(x, y - e, f);
  const gf = headSdf(x, y, f + e) - headSdf(x, y, f - e);
  const l = Math.hypot(gx, gy, gf) || 1;
  out[0] = gx / l;
  out[1] = gy / l;
  out[2] = gf / l;
  return out;
}

const gTmp = [0, 0, 0];
/** Move a point onto the surface: a few Newton steps along the gradient (clamped). */
export function projectToSurface(p, steps = 4, clampMm = 2) {
  for (let s = 0; s < steps; s++) {
    const d = headSdf(p[0], p[1], p[2]);
    if (Math.abs(d) < 0.005) break;
    headGrad(p[0], p[1], p[2], gTmp);
    const m = Math.max(-clampMm, Math.min(clampMm, d));
    p[0] -= gTmp[0] * m;
    p[1] -= gTmp[1] * m;
    p[2] -= gTmp[2] * m;
  }
  return p;
}

/**
 * First surface along a ray from outside (origin o, unit direction d pointing outward):
 * march inward from `start` mm, then bisect. Returns the distance t from o, or -1.
 */
export function shootInward(ox, oy, of, dx, dy, df, start = 260, field = headSdf) {
  let t = start;
  let prev = t;
  let d = field(ox + dx * t, oy + dy * t, of + df * t);
  let guard = 0;
  while (d > 0.02 && t > 0 && guard++ < 400) {
    prev = t;
    t -= Math.max(d * 0.9, 0.25);
    d = field(ox + dx * t, oy + dy * t, of + df * t);
  }
  if (d > 0.02) return -1;
  // Bisect between prev (outside) and t (inside or on).
  let lo = Math.max(t, 0);
  let hi = prev;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (field(ox + dx * m, oy + dy * m, of + df * m) > 0) hi = m;
    else lo = m;
  }
  return (lo + hi) / 2;
}

// --- Lid frame and margins (spec 2.5) ----------------------------------------------------------
/** Eye centre for side s (+1 his right, -1 his left), H mm. */
export function eyeCentre(s, out = [0, 0, 0]) {
  out[0] = s * EYE.cx;
  out[1] = EYE.cy;
  out[2] = EYE.cf;
  return out;
}

/** Lid-frame direction from the eye centre at angles (alpha toward the outer corner, beta up). */
export function lidDir(s, a, b, out = [0, 0, 0]) {
  const co = Math.cos(EYE.out);
  const so = Math.sin(EYE.out);
  // fwd = (s * so, 0, co); outward = (s * co, 0, -so); up = (0, 1, 0)
  const cb = Math.cos(b);
  const fx = s * so;
  const ff = co;
  const ox = s * co;
  const of = -so;
  out[0] = fx * cb * Math.cos(a) + ox * cb * Math.sin(a);
  out[1] = Math.sin(b);
  out[2] = ff * cb * Math.cos(a) + of * cb * Math.sin(a);
  return out;
}

/** Lid angles of point (x, y, f) round eye s into out = [alpha, beta, dist]. */
export function lidAngles(s, x, y, f, out = [0, 0, 0]) {
  const qx = x - s * EYE.cx;
  const qy = y - EYE.cy;
  const qf = f - EYE.cf;
  const co = Math.cos(EYE.out);
  const so = Math.sin(EYE.out);
  const fz = qx * s * so + qf * co;
  const ox = qx * s * co - qf * so;
  out[0] = Math.atan2(ox, fz);
  out[1] = Math.atan2(qy, Math.hypot(ox, fz));
  out[2] = Math.hypot(qx, qy, qf);
  return out;
}

/** Margin beta at alpha for the upper (up = true) or lower lid; left eye fissure 5% lower. */
export function marginBeta(s, a, up) {
  const t = Math.min(1, Math.max(0, (a - EYE.alphaM) / (EYE.alphaL - EYE.alphaM)));
  const bc = -0.057 + (0.108 + 0.057) * t;
  if (up) {
    const amp = s > 0 ? EYE.upper : 0.295;
    return bc + amp * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.86)), 0.62);
  }
  const amp = s > 0 ? EYE.lower : 0.41;
  return bc - amp * Math.pow(Math.sin(Math.PI * Math.pow(t, 1.18)), 0.8);
}
