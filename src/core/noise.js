/**
 * Fast seeded 2D noise: simplex, value noise, fbm, ridged multifractal and domain warp.
 * Pure (no three.js); every function is allocation-free per call.
 * @module core/noise
 */
import { mulberry32 } from './rng.js';

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

// 12 gradient directions, evenly spread (unit length).
const GRAD_X = new Float64Array(12);
const GRAD_Y = new Float64Array(12);
for (let i = 0; i < 12; i++) {
  const a = (i / 12) * Math.PI * 2 + 0.13;
  GRAD_X[i] = Math.cos(a);
  GRAD_Y[i] = Math.sin(a);
}

/**
 * @typedef {Object} Noise2D
 * @property {(x: number, y: number) => number} simplex  simplex noise, roughly [-1, 1]
 * @property {(x: number, y: number) => number} value    smooth value noise, [-1, 1]
 * @property {(x: number, y: number, octaves: number, lacunarity?: number, gain?: number) => number} fbm
 *   fractal sum of simplex, normalised to roughly [-1, 1]
 * @property {(x: number, y: number, octaves: number, lacunarity?: number, gain?: number) => number} ridged
 *   ridged multifractal in [0, 1] (sharp crests near 1)
 * @property {(x: number, y: number, freq: number, amp: number, out: {x: number, y: number}) => {x: number, y: number}} warp
 *   domain warp: writes the displaced point into `out` and returns it
 */

/**
 * Create a seeded 2D noise generator.
 * @param {number} seed
 * @returns {Noise2D}
 */
export function createNoise(seed) {
  const rand = mulberry32(seed);
  const perm = new Uint8Array(512);
  const permMod12 = new Uint8Array(512);
  const valueTable = new Float64Array(256);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  for (let i = 0; i < 512; i++) {
    perm[i] = p[i & 255];
    permMod12[i] = perm[i] % 12;
  }
  for (let i = 0; i < 256; i++) valueTable[i] = rand() * 2 - 1;

  /** @param {number} xin @param {number} yin */
  function simplex(xin, yin) {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;
    const x0 = xin - (i - t);
    const y0 = yin - (j - t);
    let i1 = 0;
    let j1 = 1;
    if (x0 > y0) {
      i1 = 1;
      j1 = 0;
    }
    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;
    const ii = i & 255;
    const jj = j & 255;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = permMod12[ii + perm[jj]];
      t0 *= t0;
      n += t0 * t0 * (GRAD_X[g] * x0 + GRAD_Y[g] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = permMod12[ii + i1 + perm[jj + j1]];
      t1 *= t1;
      n += t1 * t1 * (GRAD_X[g] * x1 + GRAD_Y[g] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = permMod12[ii + 1 + perm[jj + 1]];
      t2 *= t2;
      n += t2 * t2 * (GRAD_X[g] * x2 + GRAD_Y[g] * y2);
    }
    return 70 * n;
  }

  /** @param {number} x @param {number} y */
  function value(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    const fx = x - xi;
    const fy = y - yi;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const x0 = xi & 255;
    const y0 = yi & 255;
    const x1 = (x0 + 1) & 255;
    const y1 = (y0 + 1) & 255;
    const a = valueTable[perm[x0 + perm[y0]]];
    const b = valueTable[perm[x1 + perm[y0]]];
    const c = valueTable[perm[x0 + perm[y1]]];
    const d = valueTable[perm[x1 + perm[y1]]];
    return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
  }

  /** @type {Noise2D['fbm']} */
  function fbm(x, y, octaves, lacunarity = 2.03, gain = 0.5) {
    let sum = 0;
    let amp = 1;
    let norm = 0;
    let fx = x;
    let fy = y;
    for (let o = 0; o < octaves; o++) {
      sum += amp * simplex(fx, fy);
      norm += amp;
      amp *= gain;
      // Rotate a little each octave to hide lattice alignment.
      const nx = fx * 1.6 - fy * 1.2;
      const ny = fx * 1.2 + fy * 1.6;
      fx = nx * (lacunarity / 2) + 17.31;
      fy = ny * (lacunarity / 2) - 9.17;
    }
    return sum / norm;
  }

  /** @type {Noise2D['ridged']} */
  function ridged(x, y, octaves, lacunarity = 2.1, gain = 0.5) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let weight = 1;
    let fx = x;
    let fy = y;
    for (let o = 0; o < octaves; o++) {
      let n = 1 - Math.abs(simplex(fx, fy));
      n *= n;
      n *= weight;
      weight = Math.min(1, Math.max(0, n * 2));
      sum += n * amp;
      norm += amp;
      amp *= gain;
      const nx = fx * 1.6 - fy * 1.2;
      const ny = fx * 1.2 + fy * 1.6;
      fx = nx * (lacunarity / 2) + 5.7;
      fy = ny * (lacunarity / 2) + 3.3;
    }
    return sum / norm;
  }

  /** @type {Noise2D['warp']} */
  function warp(x, y, freq, amp, out) {
    const wx = simplex(x * freq + 31.7, y * freq - 11.3);
    const wy = simplex(x * freq - 47.1, y * freq + 23.9);
    out.x = x + wx * amp;
    out.y = y + wy * amp;
    return out;
  }

  return { simplex, value, fbm, ridged, warp };
}
