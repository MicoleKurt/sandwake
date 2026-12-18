/**
 * The Caller's head mesh: a structured grid shot onto the signed-distance sculpt and relaxed
 * along it, two eye patches whose inner ring is the analytic lid margin (with a lid rim that
 * has thickness), and two ears (docs/specs/face-realism.md 2.4, 2.5, 2.7).
 *
 * Pure module (typed arrays in, typed arrays out; no three.js), so it runs in the bake worker
 * and in Vitest. Every length is in millimetres in the head frame H (see headSdf.js).
 */
import { headSdf, headGrad, projectToSurface, shootInward, lidDir, lidAngles, marginBeta, EYE } from './headSdf.js';

const D2R = Math.PI / 180;

/** Levels of detail: columns, rows (part A + part B), relax passes, eye patch rings. */
export const LEVELS = [
  { cols: 145, rowsA: 89, rowsB: 24, relax: 8, rings: 8, earSectors: 48, earRings: 14 },
  { cols: 73, rowsA: 45, rowsB: 12, relax: 6, rings: 4, earSectors: 24, earRings: 7 },
  { cols: 37, rowsA: 23, rowsB: 6, relax: 2, rings: 0, earSectors: 12, earRings: 3 },
  { cols: 19, rowsA: 12, rowsB: 3, relax: 0, rings: 0, earSectors: 0, earRings: 0 },
];

/** UV islands (u0, v0, u1, v1) of the shared skin atlas (spec 2.6). */
export const ISLANDS = {
  shell: [0, 0.28, 1, 1],
  eye: { 1: [0, 0, 0.215, 0.27], [-1]: [0.225, 0, 0.44, 0.27] },
  earLat: { 1: [0.455, 0, 0.615, 0.27], [-1]: [0.715, 0, 0.875, 0.27] },
  earMed: { 1: [0.62, 0, 0.7, 0.27], [-1]: [0.88, 0, 0.96, 0.27] },
};

/** Region codes carried per vertex (texture bake and tests). */
export const REGION = { skin: 0, lid: 1, wet: 2, ear: 3 };

const C0 = [0, 10, -5];
const NECK = [0, -165, -6];

/** Positions along [lo, hi] with spacing inversely proportional to density(x). */
export function densityWarp(n, lo, hi, density) {
  const N = 4096;
  const cum = new Float64Array(N + 1);
  for (let i = 1; i <= N; i++) cum[i] = cum[i - 1] + density(lo + ((hi - lo) * (i - 0.5)) / N);
  const out = new Float64Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const target = (cum[N] * k) / (n - 1);
    while (j < N - 1 && cum[j + 1] < target) j++;
    const t = cum[j + 1] > cum[j] ? (target - cum[j]) / (cum[j + 1] - cum[j]) : 0;
    out[k] = lo + ((hi - lo) * (j + Math.min(1, Math.max(0, t)))) / N;
  }
  out[0] = lo;
  out[n - 1] = hi;
  return out;
}

const smooth = (t) => t * t * (3 - 2 * t);

/** Growable vertex store. */
function store() {
  return { p: [], n: [], uv: [], region: [], idx: [] };
}
function pushV(S, x, y, f, nx, ny, nf, u, v, region) {
  S.p.push(x, y, f);
  S.n.push(nx, ny, nf);
  S.uv.push(u, v);
  S.region.push(region);
  return S.region.length - 1;
}

/**
 * Build one level of the head (shell, eye patches, ears).
 * @param {number} level 0..3
 * @returns {{ position: Float32Array, normal: Float32Array, uv: Float32Array, region: Uint8Array,
 *   ao: Float32Array, curv: Float32Array, index: Uint32Array, info: object }}
 */
export function buildHead(level = 0, opts = {}) {
  const L = LEVELS[level];
  const S = store();
  const g = [0, 0, 0];
  const cols = L.cols;
  const rows = L.rowsA + L.rowsB;
  const theta = densityWarp(cols, -Math.PI, Math.PI, (t) => 1 + 3.0 * Math.exp(-((t / 0.72) ** 2)));
  const elev = densityWarp(L.rowsA, 90 * D2R, -62 * D2R, (e) => 1 + 2.5 * Math.exp(-(((e + 20 * D2R) / (30 * D2R)) ** 2)));
  // Shoot the grid.
  const P = new Float64Array(rows * cols * 3);
  for (let r = 0; r < rows; r++) {
    let ox = C0[0];
    let oy = C0[1];
    let of = C0[2];
    let e;
    if (r < L.rowsA) e = elev[r];
    else {
      const s = smooth((r - L.rowsA + 1) / L.rowsB);
      ox = C0[0] + (NECK[0] - C0[0]) * s;
      oy = C0[1] + (NECK[1] - C0[1]) * s;
      of = C0[2] + (NECK[2] - C0[2]) * s;
      e = -62 * D2R * (1 - s);
    }
    for (let c = 0; c < cols; c++) {
      const th = c === cols - 1 ? theta[0] : theta[c];
      const dx = Math.sin(th) * Math.cos(e);
      const dy = Math.sin(e);
      const df = Math.cos(th) * Math.cos(e);
      let t = shootInward(ox, oy, of, dx, dy, df, 200);
      if (t < 0) t = 0;
      const o = (r * cols + c) * 3;
      P[o] = ox + dx * t;
      P[o + 1] = oy + dy * t;
      P[o + 2] = of + df * t;
    }
  }
  const at = (r, c) => (r * cols + c) * 3;

  // Eye windows: grid-aligned rectangles round each eye (x 9..56, y -17..20).
  const windows = [];
  const hasPatch = L.rings > 0;
  if (hasPatch) {
    for (const s of [1, -1]) {
      // The row nearest the eye line at the column nearest the eye.
      let cm = -1;
      let best = 1e9;
      for (let c = 0; c < cols - 1; c++) {
        let rb = 0;
        let bd = 1e9;
        for (let r = 0; r < rows; r++) {
          const dy = Math.abs(P[at(r, c) + 1]);
          if (dy < bd) {
            bd = dy;
            rb = r;
          }
        }
        const d = Math.abs(P[at(rb, c)] - s * EYE.cx);
        if (d < best && P[at(rb, c) + 2] > 40) {
          best = d;
          cm = c;
        }
      }
      let rEye = 0;
      let bd = 1e9;
      for (let r = 0; r < rows; r++) {
        const dy = Math.abs(P[at(r, cm) + 1]);
        if (dy < bd) {
          bd = dy;
          rEye = r;
        }
      }
      let c0 = cm;
      let c1 = cm;
      while (c0 > 0 && s * P[at(rEye, c0 - 1)] >= 13 && s * P[at(rEye, c0 - 1)] <= 56) c0--;
      while (c1 < cols - 2 && s * P[at(rEye, c1 + 1)] >= 13 && s * P[at(rEye, c1 + 1)] <= 56) c1++;
      if (s < 0) [c0, c1] = [Math.min(c0, c1), Math.max(c0, c1)];
      let r0 = rEye;
      let r1 = rEye;
      while (r0 > 0 && P[at(r0 - 1, cm) + 1] <= 20) r0--;
      while (r1 < rows - 1 && P[at(r1 + 1, cm) + 1] >= -17) r1++;
      // Snap outward by one so the border is clear of the lid ball on every level.
      windows.push({ s, c0: c0 - 1, c1: c1 + 1, r0: r0 - 1, r1: r1 + 1 });
    }
  }
  const inWindowQuad = (r, c) => {
    for (const w of windows) if (r >= w.r0 && r < w.r1 && c >= w.c0 && c < w.c1) return true;
    return false;
  };
  const interior = (r, c) => {
    for (const w of windows) if (r > w.r0 && r < w.r1 && c > w.c0 && c < w.c1) return true;
    return false;
  };
  const onBorder = (r, c) => {
    for (const w of windows) {
      if (r >= w.r0 && r <= w.r1 && c >= w.c0 && c <= w.c1 && !(r > w.r0 && r < w.r1 && c > w.c0 && c < w.c1)) return true;
    }
    return false;
  };

  // Relax along the surface.
  const tmp = new Float64Array(P.length);
  const q = [0, 0, 0];
  for (let pass = 0; pass < L.relax; pass++) {
    tmp.set(P);
    for (let r = 1; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        if (interior(r, c) || onBorder(r, c)) continue;
        const cl = c === 0 ? cols - 2 : c - 1;
        const cr = c + 1;
        const o = at(r, c);
        for (let k = 0; k < 3; k++) {
          const avg = 0.25 * (tmp[at(r - 1, c) + k] + tmp[at(r + 1, c) + k] + tmp[at(r, cl) + k] + tmp[at(r, cr) + k]);
          q[k] = tmp[o + k] + 0.5 * (avg - tmp[o + k]);
        }
        projectToSurface(q, 1, 2);
        P[o] = q[0];
        P[o + 1] = q[1];
        P[o + 2] = q[2];
      }
      // Seam: the last column repeats the first.
      for (let k = 0; k < 3; k++) P[at(r, cols - 1) + k] = P[at(r, 0) + k];
    }
  }

  // Shell vertices.
  const [su0, sv0, su1, sv1] = ISLANDS.shell;
  const vid = new Int32Array(rows * cols).fill(-1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (interior(r, c)) continue;
      const o = at(r, c);
      headGrad(P[o], P[o + 1], P[o + 2], g);
      vid[r * cols + c] = pushV(S, P[o], P[o + 1], P[o + 2], g[0], g[1], g[2], su0 + (su1 - su0) * (c / (cols - 1)), sv1 - (sv1 - sv0) * (r / (rows - 1)), REGION.skin);
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      if (inWindowQuad(r, c)) continue;
      const a = vid[r * cols + c];
      const b = vid[r * cols + c + 1];
      const d = vid[(r + 1) * cols + c];
      const e = vid[(r + 1) * cols + c + 1];
      // Rows run top to bottom, columns from his left round the front to his right; seen from
      // outside (a, d, b) is counter-clockwise.
      if (r > 0) S.idx.push(a, d, b);
      S.idx.push(b, d, e);
    }
  }
  const shellVerts = S.region.length;
  orient(S, 0);

  // The shell under each window (the closed lid ball), for the painted eyes of the far levels.
  const fill = { p: [], n: [], uv: [], idx: [] };
  for (const w of windows) {
    const base = fill.p.length / 3;
    const wc = w.c1 - w.c0 + 1;
    for (let r = w.r0; r <= w.r1; r++) {
      for (let c = w.c0; c <= w.c1; c++) {
        const o = at(r, c);
        headGrad(P[o], P[o + 1], P[o + 2], g);
        fill.p.push(P[o], P[o + 1], P[o + 2]);
        fill.n.push(g[0], g[1], g[2]);
        fill.uv.push(su0 + (su1 - su0) * (c / (cols - 1)), sv1 - (sv1 - sv0) * (r / (rows - 1)));
      }
    }
    for (let r = 0; r < w.r1 - w.r0; r++) {
      for (let c = 0; c < wc - 1; c++) {
        const a = base + r * wc + c;
        fill.idx.push(a, a + wc, a + 1, a + 1, a + wc, a + wc + 1);
      }
    }
  }

  // Eye patches.
  const patchInfo = [];
  for (const w of windows) patchInfo.push(buildEyePatch(S, w, P, cols, at, L.rings));

  // Ears.
  if (L.earSectors > 0) for (const s of [1, -1]) buildEar(S, s, L.earSectors, L.earRings);

  // Per-vertex occlusion and curvature from the field (ears get theirs from their own shape).
  const n = S.region.length;
  const ao = new Float32Array(n);
  const curv = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = S.p[i * 3];
    const y = S.p[i * 3 + 1];
    const f = S.p[i * 3 + 2];
    const nx = S.n[i * 3];
    const ny = S.n[i * 3 + 1];
    const nf = S.n[i * 3 + 2];
    if (opts.cheap) {
      // Start-up placeholder: no field occlusion or curvature (keeps the main thread short).
      ao[i] = 1;
      curv[i] = 0.3;
      continue;
    }
    if (S.region[i] === REGION.ear) {
      ao[i] = S.earAO ? S.earAO.get(i) ?? 1 : 1;
      curv[i] = 0.6;
      continue;
    }
    ao[i] = fieldAO(x, y, f, nx, ny, nf);
    curv[i] = fieldCurvature(x, y, f);
    if (S.region[i] === REGION.wet) ao[i] *= 0.6;
  }
  // Seam welding check data for tests.
  return {
    position: Float32Array.from(S.p),
    normal: Float32Array.from(S.n),
    uv: Float32Array.from(S.uv),
    region: Uint8Array.from(S.region),
    ao,
    curv,
    index: Uint32Array.from(S.idx),
    info: { level, cols, rows, shellVerts, windows, patches: patchInfo },
    fill: { position: Float32Array.from(fill.p), normal: Float32Array.from(fill.n), uv: Float32Array.from(fill.uv), index: Uint32Array.from(fill.idx), ao: null, region: null },
  };
}

/** Flip the winding of triangles from `start` on if most of them face against the normals. */
function orient(S, start) {
  let score = 0;
  const p = S.p;
  for (let t = start; t < S.idx.length; t += 3) {
    const a = S.idx[t] * 3;
    const b = S.idx[t + 1] * 3;
    const c = S.idx[t + 2] * 3;
    const e1x = p[b] - p[a];
    const e1y = p[b + 1] - p[a + 1];
    const e1z = p[b + 2] - p[a + 2];
    const e2x = p[c] - p[a];
    const e2y = p[c + 1] - p[a + 1];
    const e2z = p[c + 2] - p[a + 2];
    score += (e1y * e2z - e1z * e2y) * S.n[a] + (e1z * e2x - e1x * e2z) * S.n[a + 1] + (e1x * e2y - e1y * e2x) * S.n[a + 2];
  }
  if (score < 0) {
    for (let t = start; t < S.idx.length; t += 3) {
      const k = S.idx[t + 1];
      S.idx[t + 1] = S.idx[t + 2];
      S.idx[t + 2] = k;
    }
  }
}

/** Ambient occlusion from five taps along the normal (2 to 30 mm). */
export function fieldAO(x, y, f, nx, ny, nf) {
  const taps = [2, 5, 10, 18, 30];
  let occ = 0;
  let wsum = 0;
  for (let i = 0; i < taps.length; i++) {
    const t = taps[i];
    const d = headSdf(x + nx * t, y + ny * t, f + nf * t);
    const w = 1 / (1 + i * 0.6);
    occ += (w * Math.max(0, t - d)) / t;
    wsum += w;
  }
  return Math.max(0.4, Math.min(1, 1 - 0.9 * (occ / wsum)));
}

/** Convexity in 0..1 from the field's Laplacian (1.5 mm stencil); 0 flat or concave. */
export function fieldCurvature(x, y, f) {
  const h = 1.5;
  const d0 = headSdf(x, y, f);
  const lap = (headSdf(x + h, y, f) + headSdf(x - h, y, f) + headSdf(x, y + h, f) + headSdf(x, y - h, f) + headSdf(x, y, f + h) + headSdf(x, y, f - h) - 6 * d0) / (h * h);
  return Math.max(0, Math.min(0.25, lap / 2)) / 0.25;
}

// --- Eye patch ---------------------------------------------------------------------------------
/**
 * Ring grid between the lid margin (ring 0) and the window border (shell vertices), plus three
 * rim rings inside the margin that give the lid its thickness (spec 2.5).
 */
function buildEyePatch(S, w, P, cols, at, nRings) {
  const s = w.s;
  // Border loop, ordered round the rectangle.
  const loop = [];
  for (let c = w.c0; c < w.c1; c++) loop.push([w.r0, c]);
  for (let r = w.r0; r < w.r1; r++) loop.push([r, w.c1]);
  for (let c = w.c1; c > w.c0; c--) loop.push([w.r1, c]);
  for (let r = w.r1; r > w.r0; r--) loop.push([r, w.c0]);
  const K = loop.length;
  const la = [0, 0, 0];
  const ac = (EYE.alphaM + EYE.alphaL) / 2;
  const bcAt = (a) => (marginBeta(s, a, true) + marginBeta(s, a, false)) / 2;
  const bc = bcAt(ac);
  const SX = (EYE.alphaL - EYE.alphaM) / 2;
  const SY = 0.36;
  const polar = (a, b) => Math.atan2((b - bc) / SY, (a - ac) / SX);
  // Dense margin loop: upper from the inner to the outer corner, lower back.
  const M = 720;
  const mA = new Float64Array(M);
  const mB = new Float64Array(M);
  const mPhi = new Float64Array(M);
  const mUp = new Uint8Array(M);
  for (let i = 0; i < M; i++) {
    const up = i < M / 2;
    const t = up ? i / (M / 2) : 1 - (i - M / 2) / (M / 2);
    const a = EYE.alphaM + (EYE.alphaL - EYE.alphaM) * t;
    mA[i] = a;
    mB[i] = marginBeta(s, a, up);
    mPhi[i] = polar(a, mB[i]);
    mUp[i] = up ? 1 : 0;
  }
  const marginAt = (phi) => {
    let bi = 0;
    let bd = 1e9;
    for (let i = 0; i < M; i++) {
      let d = Math.abs(mPhi[i] - phi);
      if (d > Math.PI) d = 2 * Math.PI - d;
      if (d < bd) {
        bd = d;
        bi = i;
      }
    }
    return bi;
  };
  // Sectors are matched to the margin by arc length (not by angle, which would fan many sectors
  // into the sharp inner corner), aligned at the outer corner and running the same way round.
  const bPhi = new Float64Array(K);
  const bCum = new Float64Array(K + 1);
  for (let k = 0; k < K; k++) {
    const o = at(loop[k][0], loop[k][1]);
    lidAngles(s, P[o], P[o + 1], P[o + 2], la);
    bPhi[k] = polar(la[0], la[1]);
    const o2 = at(loop[(k + 1) % K][0], loop[(k + 1) % K][1]);
    bCum[k + 1] = bCum[k] + Math.hypot(P[o2] - P[o], P[o2 + 1] - P[o + 1], P[o2 + 2] - P[o + 2]);
  }
  const mCum = new Float64Array(M + 1);
  for (let i = 0; i < M; i++) {
    const j = (i + 1) % M;
    mCum[i + 1] = mCum[i] + Math.hypot((mA[j] - mA[i]) * Math.cos(mB[i]), mB[j] - mB[i]);
  }
  let k0 = 0;
  for (let k = 1; k < K; k++) if (Math.abs(bPhi[k]) < Math.abs(bPhi[k0])) k0 = k;
  let dphi = bPhi[(k0 + 1) % K] - bPhi[k0];
  if (dphi > Math.PI) dphi -= 2 * Math.PI;
  if (dphi < -Math.PI) dphi += 2 * Math.PI;
  // Margin index order runs with decreasing angle (inner corner, over the top, outer corner, under).
  const sameWay = dphi < 0;
  const i0 = M / 2;
  const marginByArc = (frac) => {
    const target = (mCum[i0] + (sameWay ? frac : 1 - frac) * mCum[M]) % mCum[M];
    let i = 0;
    while (i < M - 1 && mCum[i + 1] < target) i++;
    const t = (target - mCum[i]) / Math.max(1e-9, mCum[i + 1] - mCum[i]);
    const j = (i + 1) % M;
    return [mA[i] + (mA[j] - mA[i]) * t, mB[i] + (mB[j] - mB[i]) * t, mUp[i]];
  };
  void marginAt;
  // Ring 0 (margin) per sector, in lid angles.
  const sec = [];
  const dir = [0, 0, 0];
  const ec = [s * EYE.cx, EYE.cy, EYE.cf];
  for (let k = 0; k < K; k++) {
    const [r, c] = loop[k];
    const o = at(r, c);
    const frac = (((bCum[k] - bCum[k0]) % bCum[K]) + bCum[K]) % bCum[K] / bCum[K];
    const [a, b, upM] = marginByArc(frac);
    const i = upM ? 0 : M - 1;
    lidDir(s, a, b, dir);
    // The margin sits on the lid skin: shoot from outside toward the eye centre.
    let t = shootInward(ec[0], ec[1], ec[2], dir[0], dir[1], dir[2], 40);
    if (t < 0) t = EYE.lidR;
    sec.push({ a, b, up: mUp[i], m: [ec[0] + dir[0] * t, ec[1] + dir[1] * t, ec[2] + dir[2] * t], border: [P[o], P[o + 1], P[o + 2]], r, c });
  }
  // Rings 1..nRings-1 between margin and border: blended, projected, relaxed.
  const R = nRings;
  const ring = [];
  for (let i = 0; i <= R; i++) {
    const row = [];
    const tt = Math.pow(i / R, 1.5);
    for (let k = 0; k < K; k++) {
      const S0 = sec[k];
      const p = [S0.m[0] + (S0.border[0] - S0.m[0]) * tt, S0.m[1] + (S0.border[1] - S0.m[1]) * tt, S0.m[2] + (S0.border[2] - S0.m[2]) * tt];
      if (i > 0 && i < R) projectToSurface(p, 6, 3);
      row.push(p);
    }
    ring.push(row);
  }
  const q = [0, 0, 0];
  for (let pass = 0; pass < 24; pass++) {
    for (let i = 1; i < R; i++) {
      for (let k = 0; k < K; k++) {
        const kl = (k + K - 1) % K;
        const kr = (k + 1) % K;
        const a = ring[i][k];
        for (let j = 0; j < 3; j++) {
          // Rings stay graded: the ring neighbours weigh more than the sector neighbours.
          const avg = 0.3 * (ring[i - 1][k][j] + ring[i + 1][k][j]) + 0.2 * (ring[i][kl][j] + ring[i][kr][j]);
          q[j] = a[j] + 0.5 * (avg - a[j]);
        }
        projectToSurface(q, 2, 2);
        a[0] = q[0];
        a[1] = q[1];
        a[2] = q[2];
      }
    }
  }
  // Rim rings inside the margin: 1.0, 1.6, 2.0 mm into the opening at radii 13.2, 12.3, 11.6.
  // Arc steps kept small so the lid thickness reads as a rounded edge without closing the
  // visible opening (the lid surface itself runs on round into the eye).
  const RIM = [
    [0.35, 13.2, REGION.lid],
    [0.55, 12.35, REGION.wet],
    [0.7, 11.6, REGION.wet],
  ];
  const [u0, v0, u1, v1] = ISLANDS.eye[s];
  const uvOf = (x, y, f) => {
    lidAngles(s, x, y, f, la);
    // The whole window fits (no clamping, so no texels shared by many points).
    return [u0 + (u1 - u0) * Math.min(1, Math.max(0, (la[0] + 1.45) / 3.1)), v0 + (v1 - v0) * Math.min(1, Math.max(0, (la[1] + 1.12) / 2.12))];
  };
  const g = [0, 0, 0];
  const ids = [];
  // Innermost first: R3, R2, R1, then ring 0 .. R.
  for (let j = RIM.length - 1; j >= 0; j--) {
    const [dIn, rad, region] = RIM[j];
    const row = [];
    for (let k = 0; k < K; k++) {
      const S0 = sec[k];
      const hU = marginBeta(s, S0.a, true);
      const hL = marginBeta(s, S0.a, false);
      const room = Math.max(0, hU - hL) * 0.42;
      const step = Math.min(dIn / rad, room);
      const b = S0.up ? S0.b - step : S0.b + step;
      // Toward the corners the lids meet: step along alpha toward the fissure centre instead.
      const cornerT = Math.max(0, 1 - room / (dIn / rad + 1e-6));
      const a = S0.a + (ac - S0.a) * Math.min(1, ((dIn / rad) * cornerT) / Math.max(0.05, Math.abs(ac - S0.a)));
      lidDir(s, a, b, dir);
      const x = ec[0] + dir[0] * rad;
      const y = ec[1] + dir[1] * rad;
      const f = ec[2] + dir[2] * rad;
      // Normal: the rounded lid edge turns from the lid surface into the opening.
      const mm = S0.m;
      headGrad(mm[0], mm[1], mm[2], g);
      let tx = x - mm[0];
      let ty = y - mm[1];
      let tf = f - mm[2];
      const tl = Math.hypot(tx, ty, tf) || 1;
      tx /= tl;
      ty /= tl;
      tf /= tl;
      const wN = j === 0 ? 0.6 : 0.4;
      let nx = g[0] * wN + tx * (1 - wN);
      let ny = g[1] * wN + ty * (1 - wN);
      let nf = g[2] * wN + tf * (1 - wN);
      const nl = Math.hypot(nx, ny, nf) || 1;
      nx /= nl;
      ny /= nl;
      nf /= nl;
      const [u, v] = uvOf(x, y, f);
      row.push(pushV(S, x, y, f, nx, ny, nf, u, v, region));
    }
    ids.push(row);
  }
  for (let i = 0; i <= R; i++) {
    const row = [];
    for (let k = 0; k < K; k++) {
      const p = ring[i][k];
      headGrad(p[0], p[1], p[2], g);
      const [u, v] = uvOf(p[0], p[1], p[2]);
      row.push(pushV(S, p[0], p[1], p[2], g[0], g[1], g[2], u, v, i === 0 ? REGION.lid : REGION.skin));
    }
    ids.push(row);
  }
  // Triangles between consecutive rings. The border loop runs clockwise seen from the front on
  // his right side (columns increase toward his right, rows downward); pick the winding from
  // one quad's normal against the field.
  const quads = [];
  for (let i = 0; i < ids.length - 1; i++) {
    for (let k = 0; k < K; k++) {
      const k2 = (k + 1) % K;
      quads.push([ids[i][k], ids[i][k2], ids[i + 1][k], ids[i + 1][k2]]);
    }
  }
  // Orientation test on a quad of the outer rings.
  const tq = quads[(ids.length - 2) * K + Math.floor(K / 8)];
  const pa = tq[0] * 3;
  const pb = tq[1] * 3;
  const pc = tq[2] * 3;
  const e1 = [S.p[pb] - S.p[pa], S.p[pb + 1] - S.p[pa + 1], S.p[pb + 2] - S.p[pa + 2]];
  const e2 = [S.p[pc] - S.p[pa], S.p[pc + 1] - S.p[pa + 1], S.p[pc + 2] - S.p[pa + 2]];
  const cn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const flip = cn[0] * S.n[pa] + cn[1] * S.n[pa + 1] + cn[2] * S.n[pa + 2] < 0;
  for (const [a, b, c, d] of quads) {
    if (flip) S.idx.push(a, c, b, b, c, d);
    else S.idx.push(a, b, c, b, d, c);
  }
  return { s, sectors: K, rings: ids.length, outer: ids[ids.length - 1] };
}

// --- Ears (spec 2.7), a relief on the ear plane ------------------------------------------------
const EAR_HELIX = [
  [3, 6],
  [-6, 18],
  [6, 31],
  [26, 10],
  [22, -14],
  [12, -22],
];
const EAR_ANTI = [
  [8, -14],
  [15, 0],
  [13, 12],
];
const EAR_CRURA = [
  [
    [13, 12],
    [10, 24],
  ],
  [
    [13, 12],
    [2, 15],
  ],
];
function segDist(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  let h = ((px - ax) * vx + (py - ay) * vy) / (vx * vx + vy * vy);
  h = h < 0 ? 0 : h > 1 ? 1 : h;
  return [Math.hypot(px - ax - vx * h, py - ay - vy * h), h];
}
function tube(d, r) {
  return d < r ? r * Math.sqrt(1 - (d / r) ** 2) : 0;
}
const gauss2 = (a, b, ca, cb, sa, sb) => Math.exp(-(((a - ca) / sa) ** 2) - ((b - cb) / sb) ** 2);

/** Lateral relief (mm above the ear plane) and an occlusion estimate at (a, b). */
export function earRelief(a, b) {
  let h = 1.2;
  // Helix rim, thinning toward the lobe.
  let hel = 0;
  for (let i = 0; i < EAR_HELIX.length - 1; i++) {
    const [d, t] = segDist(a, b, ...EAR_HELIX[i], ...EAR_HELIX[i + 1]);
    const r = 2.3 + (1.6 - 2.3) * ((i + t) / (EAR_HELIX.length - 1));
    hel = Math.max(hel, tube(d, r * 1.25) * 1.25);
  }
  let anti = 0;
  for (let i = 0; i < EAR_ANTI.length - 1; i++) anti = Math.max(anti, tube(segDist(a, b, ...EAR_ANTI[i], ...EAR_ANTI[i + 1])[0], 2.6) * 1.1);
  anti = Math.max(anti, tube(segDist(a, b, ...EAR_CRURA[0][0], ...EAR_CRURA[0][1])[0], 2.6) * 0.9);
  anti = Math.max(anti, tube(segDist(a, b, ...EAR_CRURA[1][0], ...EAR_CRURA[1][1])[0], 1.7) * 0.9);
  h += Math.max(hel, anti);
  // Concha and canal.
  const ce = ((a - 5) / 9) ** 2 + ((b + 2) / 11) ** 2;
  const concha = ce < 1 ? (1 - ce) ** 0.7 : 0;
  h -= 5.5 * concha;
  const canal = gauss2(a, b, 0, -3, 2.6, 2.6);
  h -= 4 * canal;
  // Tragus, antitragus, lobe.
  h += 4.5 * gauss2(a, b, -3.5, -5, 3.2, 3.6);
  h += 2.2 * gauss2(a, b, 7, -15, 3, 2.6);
  h += 1.6 * gauss2(a, b, 6, -26, 6, 6);
  const ao = Math.max(0.3, 1 - 0.55 * concha - 0.5 * canal - 0.15 * gauss2(a, b, 13, 18, 6, 5));
  return [h, ao];
}

/** Ear frame for side s: origin, a (toward the back), b (up the ear), n (out). */
export function earFrame(s) {
  const right = s > 0;
  const swing = ((right ? 28 : 25) * Math.PI) / 180;
  const tilt = (15 * Math.PI) / 180;
  const o = [s * 71, -10 + (right ? 2 : 0), -9];
  const b = [0, Math.cos(tilt), -Math.sin(tilt)];
  const a0 = [0, -Math.sin(tilt), -Math.cos(tilt)];
  const n0 = [s, 0, 0];
  const a = [a0[0] * Math.cos(swing) + n0[0] * Math.sin(swing), a0[1] * Math.cos(swing), a0[2] * Math.cos(swing)];
  const n = [n0[0] * Math.cos(swing) - a0[0] * Math.sin(swing), -a0[1] * Math.sin(swing), -a0[2] * Math.sin(swing)];
  return { o, a, b, n };
}

function buildEar(S, s, sectors, rings) {
  const F = earFrame(s);
  const ca = 9;
  const cb = -1;
  const RA = 17;
  const RB = 32;
  const outline = (phi) => {
    // An egg: fuller at the top, narrower at the lobe.
    const sb = Math.sin(phi);
    const k = 1 + 0.06 * sb;
    return [ca + RA * k * Math.cos(phi), cb + RB * Math.sin(phi)];
  };
  const toH = (a, b, h, out) => {
    out[0] = F.o[0] + F.a[0] * a + F.b[0] * b + F.n[0] * h;
    out[1] = F.o[1] + F.a[1] * a + F.b[1] * b + F.n[1] * h;
    out[2] = F.o[2] + F.a[2] * a + F.b[2] * b + F.n[2] * h;
    return out;
  };
  if (!S.earAO) S.earAO = new Map();
  const medRings = Math.max(2, Math.round(rings * 0.6));
  const [lu0, lv0, lu1, lv1] = ISLANDS.earLat[s];
  const [mu0, mv0, mu1, mv1] = ISLANDS.earMed[s];
  const uvA = (a) => (a + 10) / 38;
  const uvB = (b) => (b + 35) / 68;
  const pos = [];
  const lat = [];
  const med = [];
  const p = [0, 0, 0];
  const edge = (rho) => (rho > 0.86 ? Math.sqrt(Math.max(0, 1 - ((rho - 0.86) / 0.14) ** 2)) : 1);
  // Lateral sheet: centre (ring 0 is a single point), out to the rim.
  for (let i = 0; i <= rings; i++) {
    const rho = i / rings;
    const row = [];
    for (let k = 0; k < (i === 0 ? 1 : sectors); k++) {
      const phi = (k / sectors) * Math.PI * 2;
      const [oa, ob] = outline(phi);
      const a = ca + (oa - ca) * rho;
      const b = cb + (ob - cb) * rho;
      const [h0, ao] = earRelief(a, b);
      const mid = -0.4;
      const h = mid + (h0 - mid) * edge(rho);
      toH(a, b, h, p);
      const id = pushV(S, p[0], p[1], p[2], 0, 0, 0, lu0 + (lu1 - lu0) * uvA(a), lv0 + (lv1 - lv0) * uvB(b), REGION.ear);
      S.earAO.set(id, ao);
      row.push(id);
      pos.push(id);
    }
    lat.push(row);
  }
  // Medial sheet shares the outer ring; it bulges toward the head over the concha.
  for (let i = medRings - 1; i >= 0; i--) {
    const rho = i / medRings;
    const row = [];
    for (let k = 0; k < (i === 0 ? 1 : sectors); k++) {
      const phi = (k / sectors) * Math.PI * 2;
      const [oa, ob] = outline(phi);
      const a = ca + (oa - ca) * rho;
      const b = cb + (ob - cb) * rho;
      const mid = -0.4;
      const h0 = -2.0 - 3.5 * Math.max(0, 1 - rho * rho);
      const h = mid + (h0 - mid) * edge(rho);
      toH(a, b, h, p);
      const id = pushV(S, p[0], p[1], p[2], 0, 0, 0, mu0 + (mu1 - mu0) * uvA(a), mv0 + (mv1 - mv0) * uvB(b), REGION.ear);
      S.earAO.set(id, 0.55 + 0.3 * rho);
      row.push(id);
    }
    med.push(row);
  }
  // Triangles. Lateral: centre fan then quads; outward normal is +n.
  const tris = [];
  const fan = (center, ringIds, outwardFlip) => {
    for (let k = 0; k < sectors; k++) {
      const k2 = (k + 1) % sectors;
      tris.push(outwardFlip ? [center, ringIds[k2], ringIds[k]] : [center, ringIds[k], ringIds[k2]]);
    }
  };
  const band = (inner, outer, flipW) => {
    for (let k = 0; k < sectors; k++) {
      const k2 = (k + 1) % sectors;
      if (flipW) tris.push([inner[k], outer[k2], outer[k]], [inner[k], inner[k2], outer[k2]]);
      else tris.push([inner[k], outer[k], outer[k2]], [inner[k], outer[k2], inner[k2]]);
    }
  };
  // Decide winding so the lateral faces point along +n.
  const flipL = s < 0 ? false : true;
  fan(lat[0][0], lat[1], flipL);
  for (let i = 1; i < rings; i++) band(lat[i], lat[i + 1], flipL);
  // Medial rows run from the outer ring inward; first band joins the shared rim (lat[rings]).
  const medAll = [lat[rings], ...med];
  for (let i = 0; i < medAll.length - 2; i++) band(medAll[i + 1], medAll[i], flipL);
  fan(medAll[medAll.length - 1][0], medAll[medAll.length - 2], !flipL);
  // Check orientation once against +n, flip all if needed.
  const t0 = tris[sectors + 3];
  const v = (i) => [S.p[i * 3], S.p[i * 3 + 1], S.p[i * 3 + 2]];
  const A = v(t0[0]);
  const B = v(t0[1]);
  const C = v(t0[2]);
  const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
  const e2 = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
  const cn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
  const flipAll = cn[0] * F.n[0] + cn[1] * F.n[1] + cn[2] * F.n[2] < 0;
  for (const t of tris) {
    if (flipAll) S.idx.push(t[0], t[2], t[1]);
    else S.idx.push(t[0], t[1], t[2]);
  }
  // Normals from the triangles (lateral and medial sheets separately share the rim).
  const ids = new Set(pos);
  for (const row of med) for (const id of row) ids.add(id);
  const acc = new Map();
  for (const t of tris) {
    const [i0, i1, i2] = flipAll ? [t[0], t[2], t[1]] : t;
    const P0 = v(i0);
    const P1 = v(i1);
    const P2 = v(i2);
    const f1 = [P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]];
    const f2 = [P2[0] - P0[0], P2[1] - P0[1], P2[2] - P0[2]];
    const fn = [f1[1] * f2[2] - f1[2] * f2[1], f1[2] * f2[0] - f1[0] * f2[2], f1[0] * f2[1] - f1[1] * f2[0]];
    for (const i of [i0, i1, i2]) {
      const cur = acc.get(i) ?? [0, 0, 0];
      cur[0] += fn[0];
      cur[1] += fn[1];
      cur[2] += fn[2];
      acc.set(i, cur);
    }
  }
  for (const [i, nn] of acc) {
    const l = Math.hypot(nn[0], nn[1], nn[2]) || 1;
    S.n[i * 3] = nn[0] / l;
    S.n[i * 3 + 1] = nn[1] / l;
    S.n[i * 3 + 2] = nn[2] / l;
  }
}
