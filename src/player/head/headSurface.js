/**
 * The finished head surface (docs/notes/v2-face.md, Round 7): the control cage (headCage.js)
 * smoothed three times, its lid margins pinned to the analytic lids, small hand-placed relief and
 * the asymmetry of a real face added, with normals, curvature and atlas coordinates. Every level
 * of detail is a subset of these points (headMesh.js), so levels never pop. Built once and kept.
 *
 * Pure module (typed arrays; no three.js), used by the bake worker, the main thread and Vitest.
 */
import { buildCage, holdOf, alphaAt } from './headCage.js';
import { solveCage, subdivide, limitPositions } from './headSubdiv.js';
import { marginPoint } from './headLids.js';

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const gauss = (d, s) => Math.exp(-((d / s) ** 2));

/** The line between the lips: its height at |x| (mm), shared by the mesh and the maps. */
export function lipLineY(ax) {
  const t = Math.min(1, ax / 26.6);
  return -66.15 + 0.45 * Math.exp(-(((ax - 6.5) / 4.2) ** 2)) + 0.25 * Math.exp(-(((ax - 14) / 5) ** 2)) + 1.7 * t ** 2.4;
}

// --- Asymmetry: small invented offsets, under 1.2 mm anywhere -------------------------------
const WARP = [
  // centre (x, y, f), sigma, shift (x, y, f)
  [0, -38, 113, 13, -0.7, 0, 0],
  [30, 20, 92, 12, 0, 0.5, 0],
  [-30, 20, 92, 12, 0, -0.4, 0],
  [23.5, -67, 86, 9, 0, 0.45, 0],
  [15, -40, 92, 7, 0.35, -0.35, 0],
  [0, -104, 88, 18, 0.5, 0, 0],
  [52, -84, 12, 24, 0.8, 0, 0],
  [-46, -22, 72, 15, 0, 0, -0.7],
];
export function warp(x, y, f, out = [0, 0, 0]) {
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

/** Relief the cage is too coarse for (mm along the normal, positive out). */
function relief(x, y, f) {
  const ax = Math.abs(x);
  let d = 0;
  // Philtrum: a shallow groove between two soft columns that run into the bow's peaks.
  if (ax < 10 && y > -60 && y < -44.5 && f > 85) {
    const t = sstep(-46, -50, y) * (1 - sstep(-57, -59.4, y));
    d += t * (0.45 * gauss(ax - 4.8, 1.7) - 0.6 * gauss(x, 2.4));
  }
  // The pale raised edge along the upper lip's border.
  if (ax < 24 && y > -66 && y < -55 && f > 80) d += 0.1 * gauss(y - lipBorderUpper(ax) - 0.4, 1.3) * (1 - sstep(16, 21.5, ax));
  // Groove round the nose wing.
  if (ax > 8 && ax < 23 && y > -48 && y < -26 && f > 78) {
    const r = Math.hypot((ax - 9.3) / 1.0, (y + 38) / 1.35);
    d -= 0.55 * gauss(r - 6.9, 1.1) * sstep(10.2, 12.7, ax) * sstep(-46, -43, y) * (1 - sstep(-31, -27.5, y));
  }
  // The mouth's corner: a small rounded node just outside it (round 9).
  if (ax > 20 && ax < 36 && y > -76 && y < -54 && f > 66) {
    d += 0.3 * gauss(ax - 32, 3.4) * gauss(y + 65.4, 4.4);
  }
  // The soft fold from the wing down past the mouth: a change of plane, no line (round 9).
  if (ax > 14 && ax < 48 && y > -70 && y < -34 && f > 60) {
    const t = Math.min(1, Math.max(0, (-36 - y) / 30));
    const q = ax - (17.6 + 14.2 * t ** 0.85);
    d += (0.2 * gauss(q - 6.5, 6) - 0.25 * gauss(q, 4.6)) * sstep(0.08, 0.4, t) * (1 - sstep(0.6, 1, t));
  }
  // v3: the hollow under the lower lip, and the shallow trough from the eye's inner corner down over
  // the cheek (without them the face is one inflated plane).
  if (ax < 26 && y > -92 && y < -76 && f > 70) d -= 0.35 * gauss(y + 83.5, 3.8) * gauss(x, 13);
  if (ax > 12 && ax < 46 && y > -34 && y < -8 && f > 58) {
    const t = (ax - 16) / 24;
    d -= 0.65 * gauss(y + 12.5 + 9 * t, 3.4) * sstep(-0.1, 0.15, t) * (1 - sstep(0.55, 1.1, t));
  }
  // Form of a lean face (v3): the brow bone with the shallow trough over it, the two rounds of the
  // forehead, the temple's hollow, the cheekbone's edge and the hollow under it.
  if (f > 30 && y > 6 && y < 72) {
    d += 0.8 * gauss(y - 16 - 0.05 * ax, 6) * gauss(ax - 24, 15);
    d -= 0.7 * gauss(y - 31, 7) * gauss(ax, 40);
    d += 0.9 * gauss(y - 50, 12) * gauss(ax - 25, 15);
    d -= 1.3 * gauss(y - 27, 15) * gauss(ax - 57, 9);
  }
  if (f > 20 && y < 0 && y > -80) {
    // (Wide and shallow: a narrow edge over a deep hollow lit as a fold in card across the cheek.)
    d += 0.4 * gauss(y + 17 - 0.35 * (ax - 46), 10) * gauss(ax - 48, 14);
    d -= 0.55 * gauss(y + 48 + 0.4 * (ax - 44), 16) * gauss(ax - 47, 15);
  }
  // Voice box and the cords of the neck.
  d += 3.2 * gauss(x, 9) * gauss(y + 134, 11) * sstep(20, 40, f);
  return d;
}
/** Upper red border of the lips at |x| (mm). */
export function lipBorderUpper(ax) {
  return ax < 5.5 ? -58.1 - 1.1 * (1 - ax / 5.5) ** 1.6 : -58.1 - 6.6 * ((ax - 5.5) / 21.8) ** 1.42;
}
/** Lower red border of the lips at |x| (mm). */
export function lipBorderLower(ax) {
  return -75.3 + 10.5 * Math.min(1, ax / 27.4) ** 2.7;
}

// --- Atlas ------------------------------------------------------------------------------------
/** Shell island: an azimuthal map about an axis behind the face, squeezed beyond the ears. */
export const SHELL = [0.002, 0.002, 0.798, 0.998];
const UVC = [0, -16, -62];
export function shellUV(x, y, f, out = [0, 0]) {
  const dx = x - UVC[0];
  const dy = y - UVC[1];
  const df = f - UVC[2];
  const h = Math.hypot(dx, dy);
  const psi = (Math.atan2(h, df) * 180) / Math.PI;
  const s = psi - 40;
  const r = s <= 0 ? 0.0195 * psi : 0.78 + (0.22 * s * 1.0879) / (s + 12.3);
  const k = h > 1e-9 ? r / h : 0;
  out[0] = SHELL[0] + (SHELL[2] - SHELL[0]) * (0.5 + 0.5 * dx * k);
  out[1] = SHELL[1] + (SHELL[3] - SHELL[1]) * (0.5 + 0.5 * dy * k);
  return out;
}

/** Cage polygons that carry the features (drawn one step finer than the rest of each level). */
const FEATURE = /^(e\d+[ml]|f\d+|n\d|a\d|w[234]|v4|t[123]|q1|p6|s[345]|n[id]\d|[ml][0-3c]|l[ul]\d|r[ulc]\d?|k[ulc]\d?)$/;
/** The chin and the jaw's edge under it: level 2 takes them one step finer too (round 8). */
const CHIN = /^(h[123]\d|u\d|kl\d|c[89su])$/;

let cached = null;
/** The surface, built on first use. */
export function headSurface() {
  if (cached) return cached;
  const cage = buildCage();
  const DEPTH = 3;
  const meshes = [{ P: solveCage(cage, (i) => holdOf(cage, i)), faces: cage.faces }];
  const roots = [Int32Array.from(cage.faces, (_, i) => i)];
  // Lid margin points through the steps: every boundary edge of an eye hole splits at mid
  // parameter; the points sit on the analytic margin at every step.
  const margin = new Map(cage.margin);
  const pin = (P) => {
    for (const [i, m] of margin) {
      const p = marginPoint(m.s, alphaAt(m.t), m.up >= 0);
      P[i * 3] = p[0];
      P[i * 3 + 1] = p[1];
      P[i * 3 + 2] = p[2];
    }
  };
  for (let d = 0; d < DEPTH; d++) {
    const m = meshes[d];
    const s = subdivide(m);
    const E = s.edges;
    for (let e = 0; e < E.a.length; e++) {
      if (E.f1[e] >= 0) continue;
      const a = margin.get(E.a[e]);
      const b = margin.get(E.b[e]);
      if (a && b && a.s === b.s) margin.set(s.n0 + e, { s: a.s, t: (a.t + b.t) / 2, up: a.up || b.up });
    }
    m.edges = E;
    m.n = s.n0;
    if (d > 0) pin(s.P);
    meshes.push({ P: s.P, faces: s.faces });
    roots.push(s.parent.map((f) => roots[d][f]));
  }
  const top = meshes[DEPTH];
  const P = limitPositions(top);
  pin(P);
  const n = P.length / 3;
  const feature = Uint8Array.from(cage.faces, (f) => (f.every((v) => FEATURE.test(cage.names[v].replace("'", ''))) ? 1 : 0));
  const chin = Uint8Array.from(cage.faces, (f) => (f.every((v) => CHIN.test(cage.names[v].replace("'", ''))) ? 1 : 0));
  // Nostril lining: cage faces inside the rim.
  const lining = Uint8Array.from(cage.faces, (f) => (f.some((v) => cage.inner.has(v)) ? 1 : 0));
  const inside = new Uint8Array(n).fill(1);
  top.faces.forEach((f, i) => {
    if (!lining[roots[DEPTH][i]]) for (const v of f) inside[v] = 0;
  });

  // Relief and asymmetry (the lid margins stay put).
  let N = vertexNormals(P, top.faces);
  const w = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (margin.has(i)) continue;
    const o = i * 3;
    const r = inside[i] ? 0 : relief(P[o], P[o + 1], P[o + 2]);
    warp(P[o], P[o + 1], P[o + 2], w);
    for (let k = 0; k < 3; k++) P[o + k] += N[o + k] * r + w[k];
  }
  easeCheeks(P, top.faces);
  N = vertexNormals(P, top.faces);
  const curv = curvature(P, N, top.faces);

  // Atlas: the lining maps inside the rim's own outline.
  const uv = new Float64Array(n * 2);
  const q = [0, 0];
  for (let i = 0; i < n; i++) {
    const o = i * 3;
    let y = P[o + 1];
    if (inside[i]) y = -42.6 + 0.3 * (P[o + 2] - 101);
    shellUV(P[o], y, P[o + 2], q);
    uv[i * 2] = q[0];
    uv[i * 2 + 1] = q[1];
  }
  cached = { cage, meshes, roots, feature, chin, P, N, uv, curv, inside, margin, DEPTH };
  return cached;
}

let frontTris = null;
/** Front-most skin at (x, y) between the lids and the hairline: [f, nx, ny, nf] into out, or null. */
export function browSurface(x, y, out) {
  const S = headSurface();
  if (!frontTris) {
    frontTris = [];
    const P = S.P;
    for (const f of S.meshes[2].faces) {
      const o = f[0] * 3;
      if (P[o + 2] < 45 || P[o + 1] < 4 || P[o + 1] > 36) continue;
      frontTris.push([f[0], f[1], f[2]], [f[0], f[2], f[3]]);
    }
  }
  const { P, N } = S;
  let best = -1;
  for (const [a, b, c] of frontTris) {
    const x0 = P[a * 3];
    const y0 = P[a * 3 + 1];
    const x1 = P[b * 3] - x0;
    const y1 = P[b * 3 + 1] - y0;
    const x2 = P[c * 3] - x0;
    const y2 = P[c * 3 + 1] - y0;
    const det = x1 * y2 - x2 * y1;
    if (Math.abs(det) < 1e-9) continue;
    const u = ((x - x0) * y2 - x2 * (y - y0)) / det;
    const v = (x1 * (y - y0) - (x - x0) * y1) / det;
    if (u < -1e-4 || v < -1e-4 || u + v > 1.0002) continue;
    const w = 1 - u - v;
    const f = w * P[a * 3 + 2] + u * P[b * 3 + 2] + v * P[c * 3 + 2];
    if (f <= best) continue;
    best = f;
    out[0] = f;
    for (let k = 0; k < 3; k++) out[1 + k] = w * N[a * 3 + k] + u * N[b * 3 + k] + v * N[c * 3 + k];
  }
  return best > 0 ? out : null;
}

/**
 * The cheeks between the eye, the nose, the mouth and the ear eased over a wide band: the cage turns
 * from the front of the face to its side within a finger's width there, and the edge of the light lay on
 * that turn as a hard diagonal fold. The features round it keep their points.
 */
function easeCheeks(P, faces, passes = 110) {
  const n = P.length / 3;
  const W = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const ax = Math.abs(P[i * 3]);
    const y = P[i * 3 + 1];
    const m = sstep(22, 33, ax) * (1 - sstep(56, 66, ax)) * sstep(-94, -72, y) * (1 - sstep(-26, -8, y)) * sstep(6, 30, P[i * 3 + 2]);
    W[i] = 0.75 * m * (1 - gauss(Math.hypot((ax - 24) / 10, (y + 65) / 8), 1));
  }
  const S = new Float64Array(n * 3);
  const C = new Uint8Array(n);
  for (const f of faces) for (const v of f) C[v]++;
  for (let p = 0; p < passes; p++) {
    S.fill(0);
    for (const f of faces) {
      if (!(W[f[0]] || W[f[1]] || W[f[2]] || W[f[3]])) continue;
      for (let k = 0; k < 3; k++) {
        const m = 0.25 * (P[f[0] * 3 + k] + P[f[1] * 3 + k] + P[f[2] * 3 + k] + P[f[3] * 3 + k]);
        for (const v of f) S[v * 3 + k] += m;
      }
    }
    for (let i = 0; i < n; i++) if (W[i]) for (let k = 0; k < 3; k++) P[i * 3 + k] += W[i] * (S[i * 3 + k] / C[i] - P[i * 3 + k]);
  }
}

/** Area-weighted vertex normals of a quad mesh. */
export function vertexNormals(P, faces) {
  const N = new Float64Array(P.length);
  for (const f of faces) {
    const a = f[0] * 3;
    const b = f[1] * 3;
    const c = f[2] * 3;
    const d = f[3] * 3;
    const ux = P[c] - P[a];
    const uy = P[c + 1] - P[a + 1];
    const uz = P[c + 2] - P[a + 2];
    const vx = P[d] - P[b];
    const vy = P[d + 1] - P[b + 1];
    const vz = P[d + 2] - P[b + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const o of [a, b, c, d]) {
      N[o] += nx;
      N[o + 1] += ny;
      N[o + 2] += nz;
    }
  }
  for (let i = 0; i < N.length; i += 3) {
    const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1;
    N[i] /= l;
    N[i + 1] /= l;
    N[i + 2] /= l;
  }
  return N;
}

/** Convexity 0..1 per point (1 at a 4 mm radius; 0 flat or hollow), eased once over the neighbours. */
function curvature(P, N, faces) {
  const n = P.length / 3;
  const H = new Float64Array(n);
  const C = new Uint16Array(n);
  for (const f of faces) {
    for (let k = 0; k < 4; k++) {
      const i = f[k];
      const j = f[(k + 1) % 4];
      const dx = P[i * 3] - P[j * 3];
      const dy = P[i * 3 + 1] - P[j * 3 + 1];
      const dz = P[i * 3 + 2] - P[j * 3 + 2];
      const l2 = dx * dx + dy * dy + dz * dz + 1e-9;
      H[i] += (2 * (N[i * 3] * dx + N[i * 3 + 1] * dy + N[i * 3 + 2] * dz)) / l2;
      H[j] -= (2 * (N[j * 3] * dx + N[j * 3 + 1] * dy + N[j * 3 + 2] * dz)) / l2;
      C[i]++;
      C[j]++;
    }
  }
  for (let i = 0; i < n; i++) H[i] = C[i] ? H[i] / C[i] : 0;
  const out = new Float32Array(n);
  const S = new Float64Array(n);
  for (const f of faces) {
    const m = 0.25 * (H[f[0]] + H[f[1]] + H[f[2]] + H[f[3]]);
    for (const v of f) S[v] += m;
  }
  C.fill(0);
  for (const f of faces) for (const v of f) C[v]++;
  for (let i = 0; i < n; i++) out[i] = Math.max(0, Math.min(0.25, S[i] / (C[i] || 1))) / 0.25;
  return out;
}
