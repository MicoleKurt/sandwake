/**
 * Shape of the Waker's head: four heavy, uneven jaws round a parted maw
 * (docs/specs/waker-worm-design.md section 2, Head). At rest the jaws
 * reach forward, parted by deep clefts, with a wide dark gap between them; opening swings the
 * same jaws outward from the same hinge.
 *
 * WHY IT IS LIKE THIS, so nobody puts the old head back: a head that tapers to a rounded, closed
 * tip behind a collar groove reads as something obscene in outline, whatever the texture. So:
 * the head is as wide as the trunk, the jaws stay parted (they meet only in the blunt, toothed trap of jawShut.js), the rim is ragged and square, the clefts
 * cut the outline from every side, and teeth cross it. `tests/worm-head.test.js` holds these.
 *
 * Surface address: jaw `li` (0 top, 1 right, 2 bottom, 3 left), across `a` (-1..1, +-1 its two
 * edges) and `v` (0 at the root ring .. 1 at the rim). v * JAWS[li].len is metres along the jaw,
 * straight for the ring grooves (they run on from jaw to jaw), torn off along a ragged rim line.
 *
 * Pure: no three.js, no game imports.
 * @module worm/mouth/jawShape
 */

import { createShutShape, recall } from './jawShut.js';

const PI = Math.PI;
const DEG = PI / 180;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
/** GLSL-style smoothstep. */
export function sstep(a, b, x) {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
}

/**
 * The layout. Lengths in metres, angles as named. The centre line of a jaw leaves the hinge along
 * the trunk, has turned to `bow` at `at` metres and to `turn` at the rim: radians from straight
 * ahead (+ outward), for the rest, half and open poses. `gap`: degrees the cleft takes off each
 * side at the rim. `square`: metres the long edges stand proud, so that a jaw is a slab and no
 * finger. `bulge`, `top`: height of the hinge muscle and where along the jaw it is highest.
 *
 * The jaws flare almost straight. Do not bow them out and curl them in again: seen from the saddle
 * the backs then make round lobes at the end of the trunk. The torn rims have to be the outline.
 */
export const LAYOUT = Object.freeze({
  /** Azimuth of the clefts, degrees from the back, clockwise seen from behind: uneven. */
  CLEFTS: [41, 113, 243, 317],
  JAWS: [
    { name: 'upper', len: 24, bow: [0.62, 0.78, 0.98], at: 7, turn: [0.58, 0.76, 0.98], gap: 15, square: 0.6, bulge: 1.5, top: 7 },
    { name: 'right', len: 20.6, bow: [0.88, 0.96, 1.06], at: 7, turn: [0.76, 0.86, 0.96], gap: 16, square: 0.4, bulge: 0.8, top: 5 },
    { name: 'lower', len: 22.9, bow: [0.12, 0.5, 1.02], at: 8, turn: [-0.42, 0.2, 1.14], gap: 17, square: 2, bulge: 0.6, top: 8 },
    { name: 'left', len: 21.7, bow: [0.82, 0.9, 1.02], at: 8, turn: [0.7, 0.8, 0.92], gap: 17, square: 0.4, bulge: 1.2, top: 6 },
  ],
  /** Direction of the skin at the hinge for the three poses: straight on from the trunk. A flare
   *  here would be a swollen end on a shaft, the very thing this head must not be. */
  ROOT_TURN: [-0.02, 0.05, 0.14],
  /** The jaws are one piece from the root ring out to here: the clefts start at WEB. */
  WEB: 3.2,
  /** Clefts gape wider as the jaws swing out. */
  GAP_K: [1, 1.06, 1.12],
  /** Jaw thickness at the root, over the hinge muscle and at the rim. */
  T_ROOT: 4.4,
  T_MID: 0.9,
  T_RIM: 3.7,
  /** Cross-section of the body (width, height). */
  SX: 1.06,
  SY: 0.94,
});

/**
 * Resolve a layout: jaw centres and half-widths, tabulated centre lines.
 * @param {typeof LAYOUT} L
 * @param {{ rootS: number, rootR: number[] }} o  arc position of the root ring and its crown
 *   radius for the three poses
 */
export function createJawShape(L, o) {
  const jaws = L.JAWS.map((j, li) => {
    // Jaw li lies between cleft li - 1 and cleft li (the top one straddles the back).
    let a = L.CLEFTS[(li + 3) % 4];
    const b = L.CLEFTS[li];
    if (a > b) a -= 360;
    return { ...j, c: ((a + b) / 2) * DEG, w: ((b - a) / 2) * DEG, gapR: j.gap * DEG };
  });
  // Centre lines: [radial rise, forward run, direction] every STEP metres.
  const STEP = 0.1;
  const lines = jaws.map((j) =>
    [0, 1, 2].map((key) => {
      const n = Math.ceil((j.len + 4) / STEP) + 1;
      const t = new Float64Array(n * 3);
      const dir = (y) => lerp(lerp(L.ROOT_TURN[key], j.bow[key], sstep(L.WEB, j.at, y)), j.turn[key], sstep(j.at - 1, j.len, y));
      for (let i = 1; i < n; i++) {
        const al = dir((i - 0.5) * STEP);
        t[i * 3] = t[i * 3 - 3] + Math.sin(al) * STEP;
        t[i * 3 + 1] = t[i * 3 - 2] + Math.cos(al) * STEP;
      }
      for (let i = 0; i < n; i++) t[i * 3 + 2] = dir(i * STEP);
      return t;
    }),
  );
  const at = (li, key, y, k) => {
    const t = lines[li][key];
    const x = Math.max(0, y) / STEP;
    const i = Math.min(t.length / 3 - 2, Math.floor(x));
    const f = x - i;
    return t[i * 3 + k] + (t[i * 3 + 3 + k] - t[i * 3 + k]) * f;
  };

  /** Where the rim is torn, metres short of (or past) the plain length, across the jaw. */
  const rimTear = recall((li, a) => {
    const T = RIM[li];
    let i = 0;
    while (i < T.length - 2 && T[i + 1][0] < a) i++;
    const [a0, d0] = T[i];
    const [a1, d1] = T[i + 1];
    const k = d0 + (d1 - d0) * clamp01((a - a0) / (a1 - a0)) + 0.5 * (Math.abs(((a * 9.3 + li * 0.37 + 40) % 2) - 1) - 0.5) * (1 - a * a);
    return k;
  });
  /** Length of jaw li along a: square-ended, short at the edges, torn. */
  function length(li, a) {
    return jaws[li].len + rimTear(li, a);
  }
  /** Metres along the skin at (v, a): plain ring lines near the root, the torn line at the rim. */
  function metres(li, a, v) {
    const j = jaws[li];
    const Y = v * j.len;
    if (Y <= L.WEB) return Y;
    const X = j.len - L.WEB;
    const x = (Y - L.WEB) / X;
    const short = (j.len - length(li, a)) / X;
    const plain = Y - short * X * Math.pow(sstep(0, 1, x), 1.2);
    // Down a deep tear that would fold the skin back over itself: there the rows close up instead.
    const w = sstep(0.4, 0.6, short);
    if (w === 0) return plain;
    const p = 1 / (1 - Math.min(0.9, short));
    return lerp(plain, L.WEB + (X * (1 - Math.pow(1 - Math.min(1, x), p))) / p, w);
  }
  /** Angle the cleft takes off each side of the jaw, y metres out. */
  function gapAt(li, key, y, side) {
    if (y <= L.WEB) return 0;
    const j = jaws[li];
    const u = Math.min(1.1, (y - L.WEB) / (j.len - L.WEB));
    const rag = 1 + 0.22 * Math.sin(y * 0.9 + li * 2 + side) + 0.12 * Math.sin(y * 2.3 + li * 3.7 + side * 2);
    return j.gapR * L.GAP_K[key] * (0.55 * sstep(0, 0.22, u) + 0.45 * u) * rag;
  }
  /** Rounding of the jaw's long edges, 0..1 (none where the jaws are still one piece). */
  function edgeK(li, a, y) {
    const x = clamp01((Math.abs(a) - 0.72) / 0.28);
    return (1 - Math.sqrt(1 - Math.min(0.9999, x * x))) * sstep(L.WEB, L.WEB + 4, y);
  }
  /** Azimuth at (a, y). */
  function azimuth(li, a, key, y) {
    const j = jaws[li];
    return j.c + a * (j.w - gapAt(li, key, y, a < 0 ? -1 : 1));
  }

  const shut = createShutShape(L, jaws, o, rimTear);

  /**
   * Smooth crown of the hide at (a, v): no relief. `lift` pushes it out along the radius.
   * @returns {{p: number[], phi: number, al: number, y: number}}
   */
  function crown(li, a, v, key, lift = 0) {
    const y = metres(li, a, v);
    if (key === 3) return { ...shut.crown(li, a, v, lift), y };
    const phi = azimuth(li, a, key, y);
    const al = at(li, key, y, 2);
    const j = jaws[li];
    lift += j.square * (a * a - 0.3) * sstep(L.WEB, j.len * 0.75, y);
    const r = Math.max(0.5, o.rootR[key] + at(li, key, y, 0) + lift * Math.cos(al));
    const s = o.rootS - at(li, key, y, 1) - lift * Math.sin(al);
    return { p: [Math.sin(phi) * r * L.SX, Math.cos(phi) * r * L.SY, s], phi, al, y };
  }
  /**
   * Jaw muscle over each hinge, metres outward. It rises without a step from the root ring (a
   * step all the way round would be the old collar again), and no two jaws carry it alike.
   */
  function muscle(li, a, y) {
    const j = jaws[li];
    const x = clamp01(y < j.top ? y / j.top : 1 - (y - j.top) / (j.len - j.top));
    return j.bulge * sstep(0, 1, x) * Math.pow(Math.max(0, 1 - a * a), 0.7);
  }
  return { L, jaws, shut, crown, metres, length, gapAt, edgeK, muscle, azimuth, webV: (li) => L.WEB / jaws[li].len };
}

/**
 * The torn rim of each jaw: [a, metres past (+) or short of (-) its plain length], straight from
 * point to point.
 */
export const RIM = Object.freeze([
  [[-1, -8.6], [-0.86, -4], [-0.7, -8], [-0.46, 1.6], [-0.33, -3.6], [-0.2, -1.4], [-0.02, -11], [0.2, -16.5], [0.4, -14], [0.58, -2.2], [0.7, -7], [0.84, -4], [1, -8.7]],
  [[-1, -5.2], [-0.8, -0.6], [-0.62, -4], [-0.34, 1.6], [-0.14, -5], [0.06, -2.2], [0.2, -6.5], [0.5, 0.2], [0.72, -4], [1, -5.3]],
  [[-1, -6], [-0.84, -0.8], [-0.66, -4], [-0.44, 0.8], [-0.24, -2], [-0.08, -8], [0.14, 1], [0.34, -3], [0.5, -0.6], [0.64, -4], [0.82, 0], [1, -5.5]],
  [[-1, -6.3], [-0.8, -5], [-0.54, -0.4], [-0.38, -3.4], [-0.18, 1.8], [0.02, -2], [0.2, -7.5], [0.44, -0.6], [0.62, -4.4], [0.8, -1.2], [1, -6.4]],
]);
