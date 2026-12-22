/**
 * The Caller's head frame and the head as a field: rig conversion, the finished surface's
 * landmarks, and signed distance, gradient and ray queries that the groom, the goggles and the
 * baked occlusion use. The surface itself is a control cage (headCage.js) smoothed in
 * headSurface.js; this module measures it.
 *
 * Pure module: no three.js. Every length is in millimetres in the head frame H: origin at the eye
 * line on the midline, x to the character's right, y up, f forward (out of the face). Rig space:
 * x = x / 1000 + HC.x, y = y / 1000 + HC.y, z = HC.z - f / 1000.
 */
import { headSurface } from './headSurface.js';
import { buildField } from './headField.js';
import { alphaAt } from './headCage.js';
import { EYE, lidDir, marginBeta } from './headLids.js';

export { EYE, eyeCentre, lidDir, lidAngles, marginBeta, marginRadius, marginPoint, drawnOpening } from './headLids.js';
export { lipLineY, warp } from './headSurface.js';

/** Head centre in rig space (metres), the origin of H. */
export const HC = { x: 0, y: 1.635, z: -0.005 };

/** H (mm) to rig space (m). */
export function hToRig(x, y, f, out) {
  out[0] = HC.x + x / 1000;
  out[1] = HC.y + y / 1000;
  out[2] = HC.z - f / 1000;
  return out;
}

let field = null;
/** The field over the surface's second step, its eye openings closed by the lids. */
function getField() {
  if (field) return field;
  const S = headSurface();
  const m = S.meshes[2];
  const P = Array.from(S.P.subarray(0, m.P.length));
  const N = Array.from(S.N.subarray(0, m.P.length));
  const I = [];
  for (const f of m.faces) I.push(f[0], f[1], f[2], f[0], f[2], f[3]);
  // Closed lids over the eyes.
  const nV = P.length / 3;
  for (const s of [1, -1]) {
    const loop = [...S.margin].filter(([i, v]) => i < nV && v.s === s);
    const up = loop.filter(([, v]) => v.up >= 0).sort((a, b) => a[1].t - b[1].t);
    const lo = loop.filter(([, v]) => v.up <= 0).sort((a, b) => a[1].t - b[1].t);
    const mid = [];
    const d = [0, 0, 0];
    for (let i = 1; i < up.length - 1; i++) {
      const a = alphaAt(up[i][1].t);
      lidDir(s, a, (marginBeta(s, a, true) + marginBeta(s, a, false)) / 2, d);
      mid.push(P.length / 3);
      P.push(s * EYE.cx + d[0] * EYE.lidR, EYE.cy + d[1] * EYE.lidR, EYE.cf + d[2] * EYE.lidR);
      N.push(d[0], d[1], d[2]);
    }
    const M = [up[0][0], ...mid, up[up.length - 1][0]];
    for (const L of [up, lo]) for (let i = 0; i < M.length - 1; i++) I.push(L[i][0], L[i + 1][0], M[i + 1], L[i][0], M[i + 1], M[i]);
  }
  field = buildField(Float64Array.from(P), Float64Array.from(N), Int32Array.from(I));
  return field;
}

/** Signed distance to the head in mm (negative inside). */
export function headSdf(x, y, f) {
  return (field ?? getField())(x, y, f);
}

/** Normalised gradient of the field (central difference) into out[0..2]. */
export function headGrad(x, y, f, out, e = 1.5) {
  const F = field ?? getField();
  const gx = F(x + e, y, f) - F(x - e, y, f);
  const gy = F(x, y + e, f) - F(x, y - e, f);
  const gf = F(x, y, f + e) - F(x, y, f - e);
  const l = Math.hypot(gx, gy, gf) || 1;
  out[0] = gx / l;
  out[1] = gy / l;
  out[2] = gf / l;
  return out;
}

/**
 * First surface along a ray from outside (origin o, unit direction d pointing outward):
 * march inward from `start` mm, then bisect. Returns the distance t from o, or -1.
 */
export function shootInward(ox, oy, of, dx, dy, df, start = 260, fieldFn = headSdf) {
  let t = start;
  let prev = t;
  let d = fieldFn(ox + dx * t, oy + dy * t, of + df * t);
  let guard = 0;
  while (d > 0.02 && t > 0 && guard++ < 400) {
    prev = t;
    t -= Math.max(d * 0.9, 0.25);
    d = fieldFn(ox + dx * t, oy + dy * t, of + df * t);
  }
  if (d > 0.02) return -1;
  // Bisect between prev (outside) and t (inside or on).
  let lo = Math.max(t, 0);
  let hi = prev;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (fieldFn(ox + dx * m, oy + dy * m, of + df * m) > 0) hi = m;
    else lo = m;
  }
  return (lo + hi) / 2;
}
