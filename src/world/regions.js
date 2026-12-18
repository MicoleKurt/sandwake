/**
 * The eight regions of the charted desert and their soft, low-frequency masks.
 * Pure module (no three.js): used by the heightfield, the terrain worker and tests.
 *
 * Coordinates are metres, x east, z south (north is -z). First Camp is the origin.
 * Region membership is a soft power diagram over a few seed sites, with the sample point
 * domain-warped so borders meander. Beyond the charted square the outermost regions simply
 * continue.
 * @module world/regions
 */
import { createNoise } from '../core/noise.js';

/** @typedef {{ id: string, name: string, index: number }} RegionInfo */

/** @type {RegionInfo[]} */
export const REGIONS = [
  { id: 'erg', name: 'The Vael Erg', index: 0 },
  { id: 'kessamir', name: 'Kessamir Reach', index: 1 },
  { id: 'saltglass', name: 'Saltglass Pan', index: 2 },
  { id: 'ribs', name: 'The Ribs', index: 3 },
  { id: 'ashen', name: 'Ashen Stair', index: 4 },
  { id: 'narrows', name: 'Windcut Narrows', index: 5 },
  { id: 'tharn', name: 'Tharn Hollow', index: 6 },
  { id: 'emberfall', name: 'Emberfall Shelf', index: 7 },
];

export const REGION_COUNT = REGIONS.length;

/** Region index by id. @type {Record<string, number>} */
export const REGION_INDEX = Object.fromEntries(REGIONS.map((r) => [r.id, r.index]));

/**
 * Seed sites: [x, z, regionIndex, bias]. A larger bias grows the region.
 * The erg owns the centre (First Camp) and a north-western lobe.
 */
const SITES = [
  [0, 0, 0, 1300],
  [-3900, -3900, 0, 0],
  [200, -4700, 1, 0],
  [-4700, 300, 2, 0],
  [-3800, 3700, 3, 0],
  [4800, -300, 4, 0],
  [300, 4800, 5, 0],
  [3700, -3700, 6, 0],
  [3900, 3900, 7, 0],
];
const SITE_COUNT = SITES.length;
const SITE_X = new Float64Array(SITES.map((s) => s[0]));
const SITE_Z = new Float64Array(SITES.map((s) => s[1]));
const SITE_R = new Int32Array(SITES.map((s) => s[2]));
const SITE_B = new Float64Array(SITES.map((s) => s[3]));

/** Centre of each region's main site (first site listed for it), metres. */
export const REGION_CENTERS = REGIONS.map((r) => {
  const i = SITES.findIndex((s) => s[2] === r.index);
  return { x: SITES[i][0], z: SITES[i][1] };
});

/** Width of the soft border, metres (weights fall by e per TRANSITION metres of score). */
const TRANSITION = 280;
const CUTOFF = TRANSITION * 3.2; // tail below ~4%: cheaper samples, same soft borders
const CUTOFF_W = Math.exp(-CUTOFF / TRANSITION);
const WARP_FREQ = 1 / 3200;
const WARP_AMP = 650;
const WARP_FREQ2 = 1 / 950;
const WARP_AMP2 = 240;

const noise = createNoise(0x7e61a3);
const siteScore = new Float64Array(SITE_COUNT);

/**
 * Soft region weights at a point. Writes REGION_COUNT weights summing to 1 into `out`.
 * @param {number} x
 * @param {number} z
 * @param {Float64Array|Float32Array|number[]} out length >= REGION_COUNT
 * @returns {number} index of the dominant region
 */
export function regionWeights(x, z, out) {
  const wx = x + WARP_AMP * noise.simplex(x * WARP_FREQ + 3.1, z * WARP_FREQ - 7.4) + WARP_AMP2 * noise.simplex(x * WARP_FREQ2 - 1.3, z * WARP_FREQ2 + 4.4);
  const wz = z + WARP_AMP * noise.simplex(x * WARP_FREQ - 5.9, z * WARP_FREQ + 1.7) + WARP_AMP2 * noise.simplex(x * WARP_FREQ2 + 8.2, z * WARP_FREQ2 - 2.6);
  let best = Infinity;
  for (let i = 0; i < SITE_COUNT; i++) {
    const dx = wx - SITE_X[i];
    const dz = wz - SITE_Z[i];
    const s = Math.sqrt(dx * dx + dz * dz) - SITE_B[i];
    siteScore[i] = s;
    if (s < best) best = s;
  }
  for (let r = 0; r < REGION_COUNT; r++) out[r] = 0;
  let sum = 0;
  for (let i = 0; i < SITE_COUNT; i++) {
    const d = siteScore[i] - best;
    if (d >= CUTOFF) continue;
    // Shifted so a weight reaches exactly zero at the cutoff: keeps heights continuous.
    const w = Math.exp(-d / TRANSITION) - CUTOFF_W;
    out[SITE_R[i]] += w;
    sum += w;
  }
  let arg = 0;
  let argW = -1;
  for (let r = 0; r < REGION_COUNT; r++) {
    const w = out[r] / sum;
    out[r] = w;
    if (w > argW) {
      argW = w;
      arg = r;
    }
  }
  return arg;
}
