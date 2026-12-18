/**
 * look-terrain I2 helper: the ground's look data at one world point, for sand on prop meshes
 * (banked sand, bush tails, mounds). Same formulas and noise seeds as terrain.worker.js, but a
 * point sample (no 3 x 3 neighbourhood): good enough for a prop a few metres across.
 *
 *   look  (form / 16 m, interdune floor, height on the dune, lag gravel)   -> aLook
 *   noise (n170, n900) as 0..1 (0.5 mean)                                   -> aMisc.zw
 *   surf  (rock, salt, red, dark)                                           -> aSurf
 *
 * Allocation-free when `out` is passed. Pure (reads only the heightfield).
 * @module world/terrainLook/propLook
 */
import { sampleTerrain } from '../heightfield.js';
import { createNoise } from '../../core/noise.js';

// Must match terrain.worker.js.
const toneNoise = createNoise(0x70e5);
const lagNoise = createNoise(0x1a6e);

function ss(e0, e1, v) {
  const t = v <= e0 ? 0 : v >= e1 ? 1 : (v - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
}
const c01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * @typedef {{ look: number[], noise: number[], surf: number[] }} PropLook
 */

/** @returns {PropLook} */
export function createPropLook() {
  return { look: [0, 0, 0.5, 0], noise: [0.5, 0.5], surf: [0, 0, 0, 0] };
}

/**
 * Ground look at (x, z).
 * @param {number} x
 * @param {number} z
 * @param {PropLook} [out]
 * @returns {PropLook}
 */
export function sampleLook(x, z, out = createPropLook()) {
  const s = sampleTerrain(x, z);
  const rd = s.rock - s.sandTop;
  const rockAmt = ss(-0.5, 0.3, rd);
  const floorT = (1 - ss(0.4, 4.0, s.relief)) * (1 - rockAmt);
  const zr = c01(s.relief / Math.max(0.6 * s.pot, 2));
  const zt = 0.5 + (zr - 0.5) * ss(4, 12, s.pot);
  const a = x * 0.866 + z * 0.5;
  const c = -x * 0.5 + z * 0.866;
  const pn = lagNoise.simplex(a / 240, c / 60) + 0.5 * lagNoise.simplex(a / 90 + 7.3, c / 24 - 2.1);
  out.look[0] = c01(s.form / 16);
  out.look[1] = floorT;
  out.look[2] = zt;
  out.look[3] = s.lag * floorT * ss(-0.1, 0.35, pn);
  out.noise[0] = 0.5 + 0.5 * Math.max(-1, Math.min(1, 1.25 * toneNoise.fbm(x / 170 + 3.1, z / 170 - 7.3, 3)));
  out.noise[1] = 0.5 + 0.5 * Math.max(-1, Math.min(1, 1.25 * toneNoise.fbm(x / 900 - 11.7, z / 900 + 5.2, 2)));
  out.surf[0] = 0;
  out.surf[1] = s.salt;
  out.surf[2] = s.red;
  out.surf[3] = s.dark;
  return out;
}
