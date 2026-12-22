// The cape's render surface: smooth unit normals, analytic normals that match the true
// surface, straight edges kept straight, metric UVs, a shell of the right thickness, and a
// fold profile with no cusp.
import { describe, it, expect } from 'vitest';
import { createSurface, fillPadded, evalSurface, metricUVs, shellThickness, buildIndex } from '../src/player/cape/surface.js';
import { foldProfile } from '../src/player/body/drape.js';

/** Part of a cylinder (radius R) seen from outside: rows down, columns round. */
function cylinder(cols, rows, R = 0.3, a0 = 1.2, a1 = 5.1, h = 1.0) {
  const p = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = a0 + ((a1 - a0) * c) / (cols - 1);
      p.set([Math.sin(a) * R, 1.5 - (h * r) / (rows - 1), -Math.cos(a) * R], (r * cols + c) * 3);
    }
  }
  return p;
}

function faceNormals(out, upCols, upRows) {
  const idx = buildIndex(upCols, upRows, 1, false);
  const n = new Float32Array(upCols * upRows * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, d = idx[t + 2] * 3;
    const e1 = [out[b] - out[a], out[b + 1] - out[a + 1], out[b + 2] - out[a + 2]];
    const e2 = [out[d] - out[a], out[d + 1] - out[a + 1], out[d + 2] - out[a + 2]];
    const c = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, d]) for (let k = 0; k < 3; k++) n[v + k] += c[k];
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
  return n;
}

const ang = (n, i, m, j) => (Math.acos(Math.min(1, n[i] * m[j] + n[i + 1] * m[j + 1] + n[i + 2] * m[j + 2])) * 180) / Math.PI;

describe('cape surface', () => {
  const cols = 13;
  const rows = 10;
  const S = createSurface(cols, rows, 4);
  const out = new Float32Array(S.ns * 3);
  const nrm = new Float32Array(S.ns * 3);
  fillPadded(S, cylinder(cols, rows));
  evalSurface(S, out, nrm, 1);

  it('normals are unit length, face outward and turn smoothly', () => {
    for (let i = 0; i < S.ns; i++) {
      const k = i * 3;
      expect(Math.hypot(nrm[k], nrm[k + 1], nrm[k + 2])).toBeCloseTo(1, 5);
      // Outward on a cylinder round the y axis.
      expect(nrm[k] * out[k] + nrm[k + 2] * out[k + 2]).toBeGreaterThan(0);
    }
    let worst = 0;
    for (let r = 0; r < S.upRows; r++) for (let q = 1; q < S.upCols; q++) worst = Math.max(worst, ang(nrm, (r * S.upCols + q) * 3, nrm, (r * S.upCols + q - 1) * 3));
    expect(worst).toBeLessThan(12);
  });

  it('analytic normals agree with the face normals of the dense mesh within 3 degrees', () => {
    const fn = faceNormals(out, S.upCols, S.upRows);
    let worst = 0;
    for (let i = 0; i < S.ns; i++) worst = Math.max(worst, ang(nrm, i * 3, fn, i * 3));
    expect(worst).toBeLessThan(3);
  });

  it('reflected borders keep a straight edge straight (no flat end tangent)', () => {
    const p = new Float32Array(cols * rows * 3);
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) p.set([c * 0.05, -r * 0.1 - 0.02 * r * r * 0, 0], (r * cols + c) * 3);
    const T = createSurface(cols, rows, 4);
    const o = new Float32Array(T.ns * 3);
    const n = new Float32Array(T.ns * 3);
    fillPadded(T, p);
    evalSurface(T, o, n, 1);
    // Evenly spaced samples along the left border (a straight line evaluated linearly).
    for (let r = 1; r < T.upRows; r++) {
      const d = o[r * T.upCols * 3 + 1] - o[(r - 1) * T.upCols * 3 + 1];
      expect(d).toBeCloseTo(-0.1 / 4, 6);
    }
  });

  it('metric UVs measure the cloth in metres (within 3 %)', () => {
    const uv = new Float32Array(S.ns * 2);
    metricUVs(out, S.upCols, S.upRows, uv);
    const width = 0.3 * (5.1 - 1.2);
    const row = 4 * S.upCols;
    expect(Math.abs(uv[(row + S.upCols - 1) * 2] - uv[row * 2] - width) / width).toBeLessThan(0.03);
    expect(Math.abs(uv[((S.upRows - 1) * S.upCols) * 2 + 1] - 1.0)).toBeLessThan(0.03);
  });

  it('the shell is 3 mm in the body and rises smoothly to 7 mm at the free edges', () => {
    const uv = new Float32Array(S.ns * 2);
    metricUVs(out, S.upCols, S.upRows, uv);
    const t = shellThickness(uv, S.upCols, S.upRows, 0.003, 0.007, 0.05);
    for (const v of t) {
      expect(v).toBeGreaterThanOrEqual(0.003 - 1e-7);
      expect(v).toBeLessThanOrEqual(0.007 + 1e-7);
    }
    const mid = (S.upRows >> 1) * S.upCols + (S.upCols >> 1);
    expect(t[mid]).toBeCloseTo(0.003, 6);
    expect(t[(S.upRows - 1) * S.upCols + (S.upCols >> 1)]).toBeCloseTo(0.007, 6);
    // No step: neighbours (2.8 cm apart here) differ by under 2.5 mm.
    for (let i = 1; i < t.length; i++) if (i % S.upCols) expect(Math.abs(t[i] - t[i - 1])).toBeLessThan(0.0025);
    for (let i = S.upCols; i < t.length; i++) expect(Math.abs(t[i] - t[i - S.upCols])).toBeLessThan(0.0025);
  });

  it('the fold profile has no cusp (slope continuous)', () => {
    const h = 1e-3;
    let jump = 0;
    let prevSlope = (foldProfile(h) - foldProfile(0)) / h;
    for (let x = h; x < 2 * Math.PI; x += h) {
      const s = (foldProfile(x + h) - foldProfile(x)) / h;
      jump = Math.max(jump, Math.abs(s - prevSlope));
      prevSlope = s;
    }
    expect(jump).toBeLessThan(0.01);
  });

  it('index sets: checker diagonals and the far band outer layer only', () => {
    const near = buildIndex(S.upCols, S.upRows, 1, true);
    const far = buildIndex(S.upCols, S.upRows, 4, false);
    expect(far.length).toBe(((S.upRows - 1) / 4) * ((S.upCols - 1) / 4) * 6);
    for (const i of far) expect(i).toBeLessThan(S.ns);
    expect(Math.max(...near)).toBeGreaterThanOrEqual(S.ns);
  });
});
