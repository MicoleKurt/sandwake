/**
 * Small deterministic random helpers. Pure: no three.js, safe in workers and tests.
 * @module core/rng
 */

/**
 * Mulberry32 PRNG.
 * @param {number} seed 32-bit integer seed
 * @returns {() => number} function returning floats in [0, 1)
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeded random generator with convenience methods.
 * @param {number} seed
 */
export function createRng(seed) {
  const next = mulberry32(seed);
  return {
    /** @returns {number} float in [0, 1) */
    next,
    /** @param {number} a @param {number} b @returns {number} float in [a, b) */
    range(a, b) {
      return a + (b - a) * next();
    },
    /** @param {number} n @returns {number} integer in [0, n) */
    int(n) {
      return Math.floor(next() * n);
    },
    /** @template T @param {T[]} arr @returns {T} */
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
  };
}

/**
 * Integer hash of two integers and a seed (avalanching, 32-bit).
 * @param {number} x
 * @param {number} y
 * @param {number} seed
 * @returns {number} unsigned 32-bit integer
 */
export function hash2i(x, y, seed) {
  let h = (seed | 0) ^ Math.imul(x | 0, 0x27d4eb2d) ^ Math.imul(y | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Hash of two integers to a float in [0, 1).
 * @param {number} x
 * @param {number} y
 * @param {number} seed
 * @returns {number}
 */
export function hash2(x, y, seed) {
  return hash2i(x, y, seed) / 4294967296;
}

/**
 * Hash a string to a 32-bit seed (FNV-1a).
 * @param {string} str
 * @returns {number}
 */
export function hashString(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
