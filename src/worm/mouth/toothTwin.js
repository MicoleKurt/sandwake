/**
 * JS twins of the tooth and lip vertex shaders (wormMaterial.js, kinds `tooth` and
 * `lip`), before the rigid spine transform, for the mouth fold tests and tools. Not used
 * at run time.
 * @module worm/mouth/toothTwin
 */
import { lipPoint, lipFrame } from '../wormMesh.js';
import { MOUTH_DEAD, TOOTH_AIM, TOOTH_CURVE, TOOTH_CURVE_POW, TOOTH_OVAL_K, toothGrow } from '../wormMaterial.js';

export const jawT = (j) => Math.min(1, Math.max(0, (j - MOUTH_DEAD) / (1 - MOUTH_DEAD)));
export const lag = (a, b, c, t) => {
  const w0 = (1 - t) * (1 - 2 * t);
  const w1 = 4 * t * (1 - t);
  const w2 = t * (2 * t - 1);
  return [a[0] * w0 + b[0] * w1 + c[0] * w2, a[1] * w0 + b[1] * w1 + c[1] * w2, a[2] * w0 + b[2] * w1 + c[2] * w2];
};
const norm = (v) => {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * Tooth base profile radius at y (wormMesh buildToothGeometry). The splintered top of a broken
 * tooth (it only ever gets shorter) is left to the shader.
 */
export const toothProfile = (y) => (y >= 1 ? 0.02 : (1 + 0.16 * Math.exp(-y * 9)) * Math.pow(1 - Math.pow(y, 1.35), 0.85));

/**
 * Points on tooth i at mouth-open amount jaw: rings at the given heights, `nAz` round.
 * @returns {number[][]}
 */
export function toothPoints(L, i, jaw, ys = [0, 0.3, 0.6, 1], nAz = 8, fat = 1) {
  const t = jawT(jaw);
  const g3 = (A) => [A[i * 3], A[i * 3 + 1], A[i * 3 + 2]];
  const c = lag(g3(L.C[0]), g3(L.C[1]), g3(L.C[2]), t);
  const D0 = g3(L.D[0]);
  const D2 = g3(L.D[2]);
  const d = norm(lag(D0, g3(L.D[1]), D2, t).map((x, k) => x + (k === 2 ? 1e-4 : 0)));
  const throat = Math.hypot(D0[0] - D2[0], D0[1] - D2[1], D0[2] - D2[2]) < 1e-4;
  const [gl, gr] = toothGrow(t, throat);
  const len = L.S[i * 4 + 1] * gl;
  const rb = L.S[i * 4] * gr * fat;
  const ra = rb * TOOTH_OVAL_K;
  const g = [-c[0], -c[1], Math.max(c[2], TOOTH_AIM[0]) + TOOTH_AIM[1] - c[2]];
  const gd = g[0] * d[0] + g[1] * d[1] + g[2] * d[2];
  const bt = norm([g[0] - d[0] * gd + 1e-4, g[1] - d[1] * gd, g[2] - d[2] * gd]);
  const tg = cross(d, bt);
  const out = [];
  for (const y of ys) {
    const r = toothProfile(y);
    const yc = Math.pow(y, TOOTH_CURVE_POW);
    for (let k = 0; k < (y >= 1 ? 1 : nAz); k++) {
      const az = (k / nAz) * Math.PI * 2;
      const x = Math.cos(az) * r;
      const z = Math.sin(az) * r;
      out.push([0, 1, 2].map((m) => c[m] + tg[m] * x * ra + bt[m] * z * rb + d[m] * y * len + bt[m] * TOOTH_CURVE * yc * len));
    }
  }
  return out;
}

/**
 * The lips' hide surface at mouth-open amount jaw, sampled na x nv per lobe: points and
 * unit outward normals (flat arrays).
 */
export function lipHide(jaw, na = 41, nv = 41) {
  const t = jawT(jaw);
  const n = 4 * na * nv;
  const P = new Float64Array(n * 3);
  const N = new Float64Array(n * 3);
  let o = 0;
  for (let li = 0; li < 4; li++) {
    for (let j = 0; j < nv; j++) {
      for (let k = 0; k < na; k++) {
        const a = -1 + (2 * k) / (na - 1);
        const v = j / (nv - 1);
        const F = [0, 1, 2].map((key) => lipFrame(li, a, v, /** @type {0|1|2} */ (key)));
        const p = lag(F[0].p, F[1].p, F[2].p, t);
        const nn = norm(lag(F[0].n, F[1].n, F[2].n, t));
        P.set(p, o * 3);
        N.set(nn, o * 3);
        o++;
      }
    }
  }
  return { P, N, count: n };
}

/**
 * Signed height of point q above the hide (nearest sample's tangent plane; > 0 = outside).
 * @param {{P: Float64Array, N: Float64Array, count: number}} H
 */
export function heightAboveHide(H, q) {
  let best = Infinity;
  let bi = 0;
  for (let i = 0; i < H.count; i++) {
    const dx = q[0] - H.P[i * 3];
    const dy = q[1] - H.P[i * 3 + 1];
    const dz = q[2] - H.P[i * 3 + 2];
    const dd = dx * dx + dy * dy + dz * dz;
    if (dd < best) {
      best = dd;
      bi = i;
    }
  }
  return (q[0] - H.P[bi * 3]) * H.N[bi * 3] + (q[1] - H.P[bi * 3 + 1]) * H.N[bi * 3 + 1] + (q[2] - H.P[bi * 3 + 2]) * H.N[bi * 3 + 2];
}
export { lipPoint };

/**
 * Blended hide point and unit outward normal of lobe li at (a, v), mouth-open amount jaw.
 * @returns {{p: number[], n: number[]}}
 */
export function hideFrameAt(li, a, v, jaw) {
  const t = jawT(jaw);
  const F = [0, 1, 2].map((key) => lipFrame(li, a, v, /** @type {0|1|2} */ (key)));
  return { p: lag(F[0].p, F[1].p, F[2].p, t), n: norm(lag(F[0].n, F[1].n, F[2].n, t)) };
}
