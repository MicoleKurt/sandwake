// The closed shell is drawn front-sided (riderMesh.js hook H2): every triangle of the outer
// layer must face away from the body, every triangle of the lining toward it, and the edge
// strips (left, right, hem) outward from the cloth, or a face would vanish.
import { describe, it, expect } from 'vitest';
import { createSurface, fillPadded, evalSurface, buildIndex } from '../src/player/cape/surface.js';

function cylinder(cols, rows, R = 0.3, a0 = 1.85, a1 = 2 * Math.PI - 1.85, h = 1.0) {
  const p = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = a0 + ((a1 - a0) * c) / (cols - 1);
      p.set([Math.sin(a) * R, 1.5 - (h * r) / (rows - 1), -Math.cos(a) * R], (r * cols + c) * 3);
    }
  }
  return p;
}

describe('cape shell winding', () => {
  for (const step of [1, 2, 4]) {
    it(`outer out, lining in, edge strips outward (band step ${step})`, () => {
      const cols = 13;
      const rows = 10;
      const S = createSurface(cols, rows, 4);
      const { upCols, upRows, ns } = S;
      const pos = new Float32Array(ns * 2 * 3);
      const nrm = new Float32Array(ns * 3);
      fillPadded(S, cylinder(cols, rows));
      evalSurface(S, pos, nrm, 1);
      const h = 0.003;
      for (let j = 0; j < ns; j++) {
        for (let k = 0; k < 3; k++) {
          pos[(ns + j) * 3 + k] = pos[j * 3 + k] - nrm[j * 3 + k] * h;
          pos[j * 3 + k] += nrm[j * 3 + k] * h;
        }
      }
      const idx = buildIndex(upCols, upRows, step, true);
      const bad = {};
      let strips = 0;
      for (let t = 0; t < idx.length; t += 3) {
        const [a, b, d] = [idx[t], idx[t + 1], idx[t + 2]];
        const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        const A = P(a), B = P(b), D = P(d);
        const e1 = [B[0] - A[0], B[1] - A[1], B[2] - A[2]];
        const e2 = [D[0] - A[0], D[1] - A[1], D[2] - A[2]];
        const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
        const cx = (A[0] + B[0] + D[0]) / 3, cy = (A[1] + B[1] + D[1]) / 3, cz = (A[2] + B[2] + D[2]) / 3;
        const inner = [a, b, d].filter((i) => i >= ns).length;
        let want;
        if (inner === 0) want = [cx, 0, cz]; // outer: away from the axis
        else if (inner === 3) want = [-cx, 0, -cz]; // lining: toward the axis
        else {
          // Strip: away from the sheet's middle (sideways at the front edges, down at the hem).
          strips++;
          const j = (a >= ns ? a - ns : a);
          const q = j % upCols;
          const rowOf = (i) => Math.floor((i >= ns ? i - ns : i) / upCols);
          if (rowOf(a) === upRows - 1 && rowOf(b) === upRows - 1 && rowOf(d) === upRows - 1) want = [0, -1, 0];
          else {
            // Tangent along the row, outward at that end.
            const s = q === 0 ? -1 : 1;
            const o = j * 3;
            const o2 = (j + (q === 0 ? 1 : -1)) * 3;
            want = [(pos[o] - pos[o2]) * s * s, 0, (pos[o + 2] - pos[o2 + 2]) * s * s];
          }
        }
        if (n[0] * want[0] + n[1] * want[1] + n[2] * want[2] <= 0) {
          const kind = inner === 0 ? 'outer' : inner === 3 ? 'lining' : 'strip';
          bad[kind] = (bad[kind] ?? 0) + 1;
        }
      }
      expect(strips).toBeGreaterThan(0);
      expect(bad).toEqual({});
    });
  }
});
