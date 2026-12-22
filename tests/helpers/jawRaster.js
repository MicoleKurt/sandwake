/**
 * A small orthographic z-buffer of the Waker's jaws and front teeth at any share of the bite, for
 * tests: what is really seen from a side, without a GPU. Metres; one pixel is `px` metres.
 */
import { buildLipGeometry, toothLayout, LIP_ROOT_S } from '../../src/worm/wormMesh.js';
import { shutTo } from '../../src/worm/mouth/jawShut.js';
import { toothPoints } from '../../src/worm/mouth/toothTwin.js';

const geo = {};
let layout;
/** Right, up and toward the eye for each view (spine space: -z is ahead). */
const VIEW = {
  front: [[1, 0, 0], [0, 1, 0], [0, 0, -1]],
  side: [[0, 0, 1], [0, 1, 0], [1, 0, 0]],
  left: [[0, 0, -1], [0, 1, 0], [-1, 0, 0]],
  top: [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  three: [[0.707, 0, 0.707], [0.18, 0.967, -0.18], [0.684, 0.255, -0.684]],
};

/**
 * @param {'low'|'medium'|'high'|'ultra'} preset @param {number[]} shut per jaw @param {'front'|'side'|'left'|'top'|'three'} view
 * @param {number} [px] @param {number} [ground] height of the sand (y, metres): nothing under it is drawn
 * @param {number} [teeth] how many teeth of the layout, the front ones first
 * @param {number} [only] this jaw alone, from 7.2 m ahead of the root on, without trunk and teeth
 * @returns {{sky: number, deep: number, root: number, horn: number, hornI: number, map: Int16Array, W: number, H: number}}
 *   m2 of sky seen through the head, of dark mouth, and of open tooth feet; metres the highest
 *   front tooth stands over the highest jaw.
 */
export function rast(preset, shut, view, px = 0.25, ground = -1e9, teeth = 0, only = -1) {
  const g = (geo[preset] ||= buildLipGeometry(preset));
  const L = (layout ||= toothLayout());
  const [X, Y, Z] = VIEW[view];
  const at = (p) => [p[0] * X[0] + p[1] * X[1] + (p[2] - LIP_ROOT_S) * X[2], p[0] * Y[0] + p[1] * Y[1] + (p[2] - LIP_ROOT_S) * Y[2], p[0] * Z[0] + p[1] * Z[1] + (p[2] - LIP_ROOT_S) * Z[2]];
  const W = Math.round(80 / px);
  const map = new Int16Array(W * W);
  const zb = new Float32Array(W * W).fill(-1e9);
  const tri = (a, b, c, front, back) => {
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-9) return;
    const id = area > 0 ? front : back;
    const q = [a, b, c].map((p) => [p[0] / px + W / 2, p[1] / px + W / 2]);
    const x0 = Math.max(0, Math.ceil(Math.min(q[0][0], q[1][0], q[2][0])));
    const x1 = Math.min(W - 1, Math.floor(Math.max(q[0][0], q[1][0], q[2][0])));
    const y0 = Math.max(0, Math.ceil(Math.min(q[0][1], q[1][1], q[2][1])));
    const y1 = Math.min(W - 1, Math.floor(Math.max(q[0][1], q[1][1], q[2][1])));
    const A = area / (px * px);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const u = ((q[1][0] - x) * (q[2][1] - y) - (q[1][1] - y) * (q[2][0] - x)) / A;
        const v = ((q[2][0] - x) * (q[0][1] - y) - (q[2][1] - y) * (q[0][0] - x)) / A;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const z = u * a[2] + v * b[2] + (1 - u - v) * c[2];
        if (id !== 2 && (u * a[1] + v * b[1] + (1 - u - v) * c[1] - z * Z[1]) < ground && view !== 'top' && view !== 'three') continue;
        if (z > zb[y * W + x]) {
          zb[y * W + x] = z;
          map[y * W + x] = id;
        }
      }
    }
  };
  const [r, s] = [g.getAttribute('position').array, g.getAttribute('aShut').array];
  const P = [];
  let top = -1e9;
  for (let i = 0; i < r.length / 3; i++) {
    const p = at(shutTo([r[i * 3], r[i * 3 + 1], r[i * 3 + 2]], [s[i * 4], s[i * 4 + 1], s[i * 4 + 2]], shut[s[i * 4 + 3]], s[i * 4 + 3]));
    P.push(p);
    top = Math.max(top, p[1]);
  }
  const I = g.index.array;
  for (let t = 0; t < I.length; t += 3) if (only < 0 || [0, 1, 2].every((m) => s[I[t + m] * 4 + 3] === only && LIP_ROOT_S - s[I[t + m] * 4 + 2] > 7.2)) tri(P[I[t]], P[I[t + 1]], P[I[t + 2]], 1, 1);
  // The trunk behind them.
  for (let k = 0; k < (only < 0 ? 48 : 0); k++) {
    const e = (m) => { const f = (m / 48) * Math.PI * 2; return [Math.sin(f) * 20, Math.cos(f) * 18.5]; };
    const [a, b] = [e(k), e(k + 1)];
    tri(at([0, 0, LIP_ROOT_S + 20]), at([...a, LIP_ROOT_S + 20]), at([...b, LIP_ROOT_S + 20]), 2, 2);
    const q = [at([...a, LIP_ROOT_S + 1]), at([...b, LIP_ROOT_S + 1]), at([...a, LIP_ROOT_S + 40]), at([...b, LIP_ROOT_S + 40])];
    tri(q[0], q[1], q[2], 1, 1);
    tri(q[1], q[3], q[2], 1, 1);
  }
  let horn = -1e9;
  let hornI = -1;
  const ys = [0, 0.15, 0.35, 0.6, 0.85, 1];
  for (let i = 0; i < (only < 0 ? Math.max(teeth, L.front) : 0); i++) {
    if (L.C[3][i * 4 + 3] < 0) continue;
    const n = 8;
    const whole = L.S[i * 4 + 3] < 1;
    const T = toothPoints(L, i, 0.1, ys, n, 1, shut[L.meta.lobe[i]]).map(at);
    for (const p of T) if (p[1] > horn) [horn, hornI] = [p[1], i];
    for (let j = 0; j < (whole ? 5 : 2); j++) {
      for (let k = 0; k < n; k++) {
        const a = T[j * n + k];
        const b = T[j * n + ((k + 1) % n)];
        const c = j === 4 ? T[5 * n] : T[(j + 1) * n + k];
        const d = j === 4 ? T[5 * n] : T[(j + 1) * n + ((k + 1) % n)];
        // Seen from inside: its open foot.
        tri(a, c, b, -100 - i, 100 + i);
        tri(b, c, d, -100 - i, 100 + i);
      }
    }
  }
  // Sky: empty pixels that the outside does not reach.
  const out = new Uint8Array(W * W);
  const todo = [0];
  out[0] = 1;
  while (todo.length) {
    const p = todo.pop();
    for (const q of [p - 1, p + 1, p - W, p + W]) if (q >= 0 && q < W * W && !out[q] && map[q] === 0) (out[q] = 1), todo.push(q);
  }
  let sky = 0;
  const holes = [];
  let deep = 0;
  let root = 0;
  const feet = {};
  for (let p = 0; p < map.length; p++) {
    if (map[p] === 0 && !out[p]) (sky++, holes.push([((p % W) - W / 2) * px, (Math.floor(p / W) - W / 2) * px]));
    else if (map[p] === 2) deep++;
    else if (map[p] < 0) (root++, (feet[-map[p] - 100] = (feet[-map[p] - 100] || 0) + px * px));
  }
  return { sky: sky * px * px, deep: deep * px * px, root: root * px * px, horn: horn - top, hornI, feet, holes, map, W };
}
