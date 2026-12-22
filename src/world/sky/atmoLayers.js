/**
 * Depth in the air (look-terrain T4): the ground haze layer's extinction by sun elevation and
 * the air in-scatter colour. Pure module (tests). Kept out of lightTable.js STOPS, which tests
 * pin.
 *
 * The ground haze is a second exponential dust layer, 45 m scale height, based at the fog
 * base (the low ground around the camera): from a crest it leaves other crests clear and
 * veils the corridors; at golden hour it is the glowing dust low over the sand. Medium and
 * up only (0 on Low, where the fog chunk skips it).
 * @module world/sky/atmoLayers
 */

/** Ground haze scale height, metres. */
export const HAZE_H = 45;

/** [sun elevation deg, beta] rows, sorted by elevation. */
export const HAZE_STOPS = [
  [-12, 1.5e-4], // night
  [-5, 2.4e-4], // dusk
  [2, 3.0e-4], // dawn
  [8, 3.0e-4], // golden
  [27, 1.6e-4], // morning
  [55, 1.2e-4], // noon
];

/**
 * Ground haze extinction for a sun elevation (degrees), 0 in storms.
 * @param {number} elev
 * @param {number} storm 0..1
 */
export function hazeBeta(elev, storm) {
  const S = HAZE_STOPS;
  let b;
  if (elev <= S[0][0]) b = S[0][1];
  else if (elev >= S[S.length - 1][0]) b = S[S.length - 1][1];
  else {
    let i = 0;
    while (elev > S[i + 1][0]) i++;
    const t = (elev - S[i][0]) / (S[i + 1][0] - S[i][0]);
    const s = t * t * (3 - 2 * t);
    b = S[i][1] + (S[i + 1][1] - S[i][1]) * s;
  }
  return b * Math.max(0, 1 - storm * 2);
}

/**
 * Air in-scatter colour (bluer than the dust's horizon colour): mostly the sky's middle blue, so far
 * land steps to blue instead of cream (v2-light step 4).
 * @param {number[]} zenith linear rgb
 * @param {number[]} mid linear rgb
 * @param {number[]} horizon linear rgb
 * @param {{x: number, y: number, z: number, w: number}} out
 */
export function airColor(zenith, mid, horizon, out) {
  out.x = zenith[0] * 0.35 + mid[0] * 0.55 + horizon[0] * 0.1;
  out.y = zenith[1] * 0.35 + mid[1] * 0.55 + horizon[1] * 0.1;
  out.z = zenith[2] * 0.35 + mid[2] * 0.55 + horizon[2] * 0.1;
  return out;
}
