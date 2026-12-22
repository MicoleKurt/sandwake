/**
 * The groom's outline as drawn, for tests (round 8): the hair of a level rasterised without a
 * renderer, orthographic, one cell per millimetre, with the lock card's taper of headHairShade.js
 * (narrow at the root, a point at the tip), plus the head itself (level 2 mesh).
 */
import { CARD_U, SHELL_U } from '../src/player/head/headHair.js';

const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Is the card drawn at (u across 0..1, v along 0..1)? The core of hairLock() without its noise. */
export function lockDrawn(u, v, rootF = 0.06) {
  const cw = 0.38 * (0.12 + 0.88 * smooth(0, Math.min(0.36, Math.max(0.06, rootF * 4.4)), v)) * (0.16 + 0.84 * Math.pow(Math.min(1, Math.max(0, (1 - v) / 0.4)), 0.6));
  return Math.abs(u - 0.5) < cw && v > 0.02 && v < 0.9;
}

export const GRID = { w: 300, h: 300, x0: -150, y0: -140 };

/**
 * Rasterise a mesh ({ position, index, uv?, strand? }) from azimuth az and elevation el (degrees).
 * Screen x to the right, y up (mm). `into` is a Uint8Array(w * h).
 */
export function raster(mesh, az, el, into, hair = true) {
  const a = (az * Math.PI) / 180;
  const e = (el * Math.PI) / 180;
  // Camera direction c (from the head to the camera), right r, up u, in H (x, y, f).
  const c = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
  const r = [-Math.cos(a), 0, Math.sin(a)];
  const u = [-Math.sin(a) * Math.sin(e), Math.cos(e), -Math.cos(a) * Math.sin(e)];
  void c;
  const { position: P, index: I, uv } = mesh;
  const n = P.length / 3;
  const X = new Float32Array(n);
  const Y = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    X[i] = P[i * 3] * r[0] + P[i * 3 + 1] * r[1] + P[i * 3 + 2] * r[2] - GRID.x0;
    Y[i] = P[i * 3] * u[0] + P[i * 3 + 1] * u[1] + P[i * 3 + 2] * u[2] - GRID.y0;
  }
  for (let t = 0; t < I.length; t += 3) {
    const i0 = I[t];
    const i1 = I[t + 1];
    const i2 = I[t + 2];
    const card = hair && uv && uv[i0 * 2] < SHELL_U - 0.01;
    if (hair && !card && mesh.strand[i0] < -4999) continue; // the scalp layer lies on the head
    const d = (X[i1] - X[i0]) * (Y[i2] - Y[i0]) - (X[i2] - X[i0]) * (Y[i1] - Y[i0]);
    if (Math.abs(d) < 1e-6) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(X[i0], X[i1], X[i2])));
    const x1 = Math.min(GRID.w - 1, Math.floor(Math.max(X[i0], X[i1], X[i2])));
    const y0 = Math.max(0, Math.ceil(Math.min(Y[i0], Y[i1], Y[i2])));
    const y1 = Math.min(GRID.h - 1, Math.floor(Math.max(Y[i0], Y[i1], Y[i2])));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const b1 = ((x - X[i0]) * (Y[i2] - Y[i0]) - (X[i2] - X[i0]) * (y - Y[i0])) / d;
        const b2 = ((X[i1] - X[i0]) * (y - Y[i0]) - (x - X[i0]) * (Y[i1] - Y[i0])) / d;
        const b0 = 1 - b1 - b2;
        if (b0 < 0 || b1 < 0 || b2 < 0) continue;
        if (card) {
          const cu = (b0 * uv[i0 * 2] + b1 * uv[i1 * 2] + b2 * uv[i2 * 2]) / CARD_U;
          const cv = b0 * uv[i0 * 2 + 1] + b1 * uv[i1 * 2 + 1] + b2 * uv[i2 * 2 + 1];
          if (!lockDrawn(cu, cv, mesh.rootFade?.[i0])) continue;
        }
        into[y * GRID.w + x] = 1;
      }
    }
  }
  return into;
}

/**
 * Crown outline: top filled row per column where it lies above `yMin` (mm), its deepest notch (mm:
 * how far a point lies under the lower of the two highest points within `span` mm on either side),
 * and the empty cells enclosed under the outline above yMin (background seen through the hair).
 */
export function crown(img, yMin = 60, span = 22) {
  const top = new Float32Array(GRID.w).fill(-1);
  for (let x = 0; x < GRID.w; x++) for (let y = GRID.h - 1; y >= 0; y--) if (img[y * GRID.w + x]) { top[x] = y; break; }
  const y0 = yMin - GRID.y0;
  let notch = 0;
  let at = 0;
  let holes = 0;
  for (let x = 0; x < GRID.w; x++) {
    if (top[x] < y0) continue;
    let l = 0;
    let r = 0;
    for (let d = 1; d <= span; d++) {
      l = Math.max(l, top[x - d] ?? 0);
      r = Math.max(r, top[x + d] ?? 0);
    }
    const n = Math.min(l, r) - top[x];
    if (n > notch) {
      notch = n;
      at = x + GRID.x0;
    }
    for (let y = top[x] - 1; y > y0; y--) if (!img[y * GRID.w + x]) holes++;
  }
  return { notch, at, holes, top };
}

/**
 * What is on top at each cell from azimuth az and elevation el: 0 background, 1 a lock, 2 the solid inner
 * mass or the scalp, 3 the head. Same grid as raster(), with a depth test.
 */
export function topmost(hair, head, az, el) {
  const a = (az * Math.PI) / 180;
  const e = (el * Math.PI) / 180;
  const c = [Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)];
  const r = [-Math.cos(a), 0, Math.sin(a)];
  const u = [-Math.sin(a) * Math.sin(e), Math.cos(e), -Math.cos(a) * Math.sin(e)];
  const Z = new Float32Array(GRID.w * GRID.h).fill(-1e9);
  const K = new Uint8Array(GRID.w * GRID.h);
  for (const mesh of [hair, head]) {
    const { position: P, index: I, uv } = mesh;
    const V = (i, d) => P[i * 3] * d[0] + P[i * 3 + 1] * d[1] + P[i * 3 + 2] * d[2];
    for (let t = 0; t < I.length; t += 3) {
      const id = [I[t], I[t + 1], I[t + 2]];
      const card = mesh === hair && uv[id[0] * 2] < SHELL_U - 0.01;
      const kind = mesh === head ? 3 : card ? 1 : 2;
      const X = id.map((i) => V(i, r) - GRID.x0);
      const Y = id.map((i) => V(i, u) - GRID.y0);
      const D = id.map((i) => V(i, c));
      const d = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]);
      if (Math.abs(d) < 1e-6) continue;
      for (let y = Math.max(0, Math.ceil(Math.min(...Y))); y <= Math.min(GRID.h - 1, Math.max(...Y)); y++) {
        for (let x = Math.max(0, Math.ceil(Math.min(...X))); x <= Math.min(GRID.w - 1, Math.max(...X)); x++) {
          const b1 = ((x - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (y - Y[0])) / d;
          const b2 = ((X[1] - X[0]) * (y - Y[0]) - (x - X[0]) * (Y[1] - Y[0])) / d;
          const b0 = 1 - b1 - b2;
          if (b0 < 0 || b1 < 0 || b2 < 0) continue;
          const z = b0 * D[0] + b1 * D[1] + b2 * D[2];
          const i = y * GRID.w + x;
          if (z <= Z[i]) continue;
          if (card && !lockDrawn((b0 * uv[id[0] * 2] + b1 * uv[id[1] * 2] + b2 * uv[id[2] * 2]) / CARD_U, b0 * uv[id[0] * 2 + 1] + b1 * uv[id[1] * 2 + 1] + b2 * uv[id[2] * 2 + 1], mesh.rootFade?.[id[0]])) continue;
          Z[i] = z;
          K[i] = kind;
        }
      }
    }
  }
  return K;
}

/** Side (mm) of the largest square of cells of the given kinds with y from y0 to y1 (mm). */
export function largestPatch(K, kinds, y0, y1) {
  const S = new Uint16Array(GRID.w * GRID.h);
  let best = 0;
  let at = null;
  for (let y = Math.max(1, Math.round(y0 - GRID.y0)); y < Math.min(GRID.h, y1 - GRID.y0); y++) {
    for (let x = 1; x < GRID.w; x++) {
      const i = y * GRID.w + x;
      if (!kinds.includes(K[i])) continue;
      S[i] = 1 + Math.min(S[i - 1], S[i - GRID.w], S[i - GRID.w - 1]);
      if (S[i] > best) {
        best = S[i];
        at = [x + GRID.x0, y + GRID.y0];
      }
    }
  }
  return { size: best, at };
}
