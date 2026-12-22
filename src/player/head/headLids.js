/**
 * The lids' geometry (docs/specs/v2-face.md 2.1, 3; Round 7): the eyes' numbers, the lid frame and
 * the analytic lid margins that the head mesh, the lashes, the eyeball's lid shadow and the painted
 * eyes of the far level all share. Pure module; millimetres in the head frame H.
 */

/** Eyes. The globe is 26 mm wide, so the white reaches both corners of the opening. */
export const EYE = {
  cx: 30.4,
  cy: 0,
  cf: 72,
  r: 13.0,
  bulge: 1.1,
  irisR: 6.1,
  lidR: 14.6,
  /** Forward axis of the lid frame turned outward (radians). */
  out: (5 * Math.PI) / 180,
  alphaM: -1.31,
  alphaL: 1.23,
  // (Round 9: opened, so that what is DRAWN between the wet edges is about four fifths of the iris.)
  upper: 0.437,
  lower: 0.413,
  /** How far the rounded edge and the wet line reach into the opening from each margin (mm). */
  rim: 0.95,
  /** Corner reach past the lid sphere (mm): inner (toward the nose) and outer. */
  innerR: 2.4,
  outerR: 0.7,
};

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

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
  out[0] = s * so * cb * Math.cos(a) + s * co * cb * Math.sin(a);
  out[1] = Math.sin(b);
  out[2] = co * cb * Math.cos(a) - so * cb * Math.sin(a);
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

/**
 * Margin beta at alpha for the upper (up = true) or lower lid. The corners' line climbs outward
 * (inner -2.3 mm, outer +0.9); the upper lid arches highest just nasal of the pupil and runs out
 * long and flat; the lower lid is a shallower arc, lowest just outside the pupil.
 */
export function marginBeta(s, a, up) {
  const t = Math.min(1, Math.max(0, (a - EYE.alphaM) / (EYE.alphaL - EYE.alphaM)));
  const bc = -0.155 + 0.215 * t;
  // His left upper lid sits 0.35 mm lower (no face is a mirror image).
  // (Round 8: both open sooner at the inner corner, so the pink of it shows instead of a slit.)
  if (up) return bc + (EYE.upper - (s < 0 ? 0.022 : 0)) * Math.pow(Math.sin(Math.PI * Math.pow(t, 0.76)), 0.56);
  return bc - EYE.lower * Math.pow(Math.sin(Math.PI * Math.pow(t, 1.06)), 0.7);
}

/** What shows of the eyeball at alpha, between the wet edges: [lowest y, highest y] (mm from the eye centre).
 * The rim's last rings cross the eyeball 0.14 mm before their end. */
export function drawnOpening(s, a = 0) {
  const r = (EYE.rim - 0.14) / EYE.r;
  return [EYE.r * Math.sin(marginBeta(s, a, false) + r), EYE.r * Math.sin(marginBeta(s, a, true) - r)];
}

/** Radius of the lid margin from the eye centre: the corners leave the lid sphere. */
export function marginRadius(a) {
  return EYE.lidR + EYE.innerR * sstep(-0.75, EYE.alphaM, a) + EYE.outerR * sstep(0.9, EYE.alphaL, a);
}

const mpDir = [0, 0, 0];
/** Lid margin point for eye s at alpha (upper or lower) into out (H mm). */
export function marginPoint(s, a, up, out = [0, 0, 0]) {
  lidDir(s, a, marginBeta(s, a, up), mpDir);
  const R = marginRadius(a);
  out[0] = s * EYE.cx + mpDir[0] * R;
  out[1] = EYE.cy + mpDir[1] * R;
  out[2] = EYE.cf + mpDir[2] * R;
  return out;
}
