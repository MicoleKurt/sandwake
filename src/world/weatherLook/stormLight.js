/**
 * Pure functions from the storm state to the light (spec item 2): the dust canopy's cover of
 * any view direction, the key factor under it, the fog terms and the deposit integrator.
 * @module world/weatherLook/stormLight
 */

/** Haboob height (m) and canopy underside (m). */
export const H0 = 620;
export const CANOPY_H = 0.45 * H0;

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, x) => {
  const t = sat((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * How much of a view direction is under the dust canopy (0 clear .. 1 dust).
 * The canopy is a slab at `CANOPY_H` whose leading edge is `frontDistance + 120` m upwind of
 * the viewer; a ray is covered when it meets that plane beyond the edge.
 * @param {number} dx unit view direction x
 * @param {number} dy unit view direction y
 * @param {number} dz unit view direction z
 * @param {{x: number, z: number}} W unit downwind direction (xz)
 * @param {number} frontDistance m upwind of the viewer (negative once passed)
 * @param {number} stormAlpha 0..1
 */
export function canopyCover(dx, dy, dz, W, frontDistance, stormAlpha) {
  if (!(stormAlpha > 0) || !Number.isFinite(frontDistance)) return 0;
  const xe = frontDistance + 120;
  const s = 60 + 0.5 * Math.abs(xe);
  const up = -(dx * W.x + dz * W.z);
  const reach = (CANOPY_H * up) / Math.max(dy, 0.02);
  return smoothstep(-s, s, reach - xe) * stormAlpha;
}

/** Zenith cover (the scalar the lighting terms use). */
export const zenithCover = (frontDistance, stormAlpha) => canopyCover(0, 1, 0, { x: 1, z: 0 }, frontDistance, stormAlpha);

/**
 * Storm density with the gust band: `storm * (0.45 + 0.55 * gust)`.
 */
export const stormDensity = (storm, gust) => storm * (0.45 + 0.55 * gust);

/** Sight (m) at 2% transmittance for an extinction `beta` (1/m). */
export const visibility = (beta) => 3.912 / Math.max(beta, 1e-9);

/** Sun transmittance through the dust at a density (dull disc that comes and goes). */
export const sunThrough = (density) => Math.exp(-(1.5 + 3.5 * sat(density)));

/**
 * Key-light multiplier to apply on top of the light table (which already dims the key by
 * `1 - 0.75 * storm`), so the final key is `K` times the clear key and the dimming is never
 * doubled. `K = mix(1, 0.06 + 0.12 * (1 - density), sunCover)`.
 * @returns {{ K: number, apply: number }}
 */
export function keyFactor(density, sunCover, storm) {
  const K = 1 + (0.06 + 0.12 * (1 - sat(density)) - 1) * sat(sunCover);
  const table = Math.max(1 - 0.75 * sat(storm), 0.25);
  return { K, apply: K / table };
}

/**
 * Fog extinction multiplier under the canopy: lulls open the view, bands close it.
 * `beta = betaTable * (0.3 + 1.6 * gust)`, blended in by the zenith cover.
 */
export const fogGustMul = (gust, cover) => 1 + (0.3 + 1.6 * sat(gust) - 1) * sat(cover);

/**
 * Deposit cover integrator (spec item 9): rises at 1/40 per second of full storm, decays over
 * 180 s. Always 0..1.
 */
export function stepDeposit(cover, storm, dt) {
  const up = (sat(storm) / 40) * dt;
  const down = cover * (1 - Math.exp(-dt / 180));
  return sat(cover + up - down);
}

/**
 * Dust tail weight 0..1, continuous through the end of a storm: it rises to 1 as the envelope
 * ramps out (`(1 - storm)^2`, so the fog it multiplies still thins all the way down), is 1 at the moment the storm ends and then decays over 120 s.
 * @param {boolean} leaving the storm is past its middle
 * @param {number} storm envelope 0..1
 * @param {number} since seconds since the storm ended (Infinity = no storm has ended)
 */
export function tailWeight(leaving, storm, since) {
  if (storm > 0) return leaving ? (1 - sat(storm)) * (1 - sat(storm)) : 0;
  if (!Number.isFinite(since) || since < 0) return 0;
  return Math.exp(-since / 40) * (1 - smoothstep(90, 120, since));
}

/**
 * Dust tail: fog density multiplier for a tail weight (3x at full weight).
 * @param {number} weight 0..1 from `tailWeight`
 */
export const tailFog = (weight) => 1 + 2 * sat(weight);
