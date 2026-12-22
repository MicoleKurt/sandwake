/**
 * Teeth level of detail (docs/notes/v2-mouth.md, section 7). One instanced draw for every
 * tooth. The big front teeth (rims and clefts) lead the list and are drawn at every distance, in
 * every pose and from every side: they are part of the outline. For the rest this picks how many of
 * the (shuffled) list to draw, which base geometry (near or the cheap far one) and how much fatter
 * the far teeth are drawn so they still read.
 * Count and fat are continuous in distance (no pop at a band edge), and the near/far
 * geometry swap has hysteresis. Pure, no allocation: the result object is reused.
 * @module worm/mouth/mouthLod
 */

/** Mouth-open amounts at or below this are the rest pose (wormMaterial MOUTH_DEAD). */
const DEAD = 0.1;

export const TOOTH_LOD = Object.freeze({
  /**
   * Share of the teeth drawn per preset. Low draws nearly every tooth with the cheap far tooth
   * (FAR_GRID_PRESETS) a little fatter: a mouth full of teeth costs about 15k triangles.
   */
  SHARE: { low: 0.95, medium: 0.87, high: 1, ultra: 1 },
  /** Presets that always use the far tooth, and their base fat. */
  LOW_FAT: 1.2,
  /** Near/far geometry swap distance, metres, and its hysteresis (share of NEAR). */
  NEAR: 150,
  HYST: 0.1,
  /** Fat ramps from 1 to FAR_FAT over FAT_IN before the swap, so the swap does not pop. */
  FAT_IN: 40,
  FAR_FAT: 1.2,
  /**
   * Share and fat with distance: piecewise linear through these knots
   * [distance m, share multiplier, fat] from FAR on.
   */
  FAR: 320,
  KNOTS: [
    [320, 1, 1.2],
    [500, 0.55, 1.35],
    [900, 0.3, 1.6],
  ],
  CULL: 1400,
  /**
   * Share of the inner teeth drawn at rest, where the parted jaws hide most of them; the full
   * share is back by a mouth-open amount of REST_FULL.
   */
  REST: { low: 0.04, medium: 0.14, high: 0.4, ultra: 0.8 },
  REST_FULL: 0.35,
  /**
   * Camera behind the head (cos of the angle off the mouth axis): the inner teeth thin out from
   * the first to the second, where only the front teeth that cross the clefts are left.
   */
  BEHIND: [-0.45, -0.85],
});

const out = { count: 0, tier: /** @type {'near'|'far'|'none'} */ ('none'), fat: 1 };

/**
 * Share multiplier and fat at a distance (continuous).
 * @param {number} d
 * @param {{share: number, fat: number}} o
 */
export function toothFalloff(d, o) {
  const K = TOOTH_LOD.KNOTS;
  const n0 = TOOTH_LOD.NEAR - TOOTH_LOD.FAT_IN;
  if (d <= K[0][0]) {
    o.share = 1;
    const x = Math.min(1, Math.max(0, (d - n0) / TOOTH_LOD.FAT_IN));
    o.fat = 1 + (TOOTH_LOD.FAR_FAT - 1) * x;
    return o;
  }
  for (let i = 1; i < K.length; i++) {
    if (d <= K[i][0] || i === K.length - 1) {
      const x = Math.min(1, (d - K[i - 1][0]) / (K[i][0] - K[i - 1][0]));
      o.share = K[i - 1][1] + (K[i][1] - K[i - 1][1]) * x;
      o.fat = K[i - 1][2] + (K[i][2] - K[i - 1][2]) * x;
      return o;
    }
  }
  return o;
}

const fall = { share: 1, fat: 1 };

/**
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @param {number} open   mouth-open amount (max of the two jaw uniforms)
 * @param {number} dist   camera to head, metres
 * @param {number} facing cos of the angle between the mouth's forward axis and the camera
 * @param {number} total  teeth in the layout
 * @param {'near'|'far'|'none'} [prev]  last frame's tier (hysteresis on the geometry swap)
 * @param {number} [front]  teeth that lead the list and are always drawn
 * @returns {{count: number, tier: 'near'|'far'|'none', fat: number}} reused object
 */
export function toothDraw(preset, open, dist, facing, total, prev = 'none', front = 0) {
  out.count = 0;
  out.tier = 'none';
  out.fat = 1;
  if (dist > TOOTH_LOD.CULL) return out;
  toothFalloff(dist, fall);
  const low = preset === 'low';
  const h = TOOTH_LOD.NEAR * TOOTH_LOD.HYST * 0.5;
  const swap = prev === 'near' ? TOOTH_LOD.NEAR + h : prev === 'far' ? TOOTH_LOD.NEAR - h : TOOTH_LOD.NEAR;
  out.tier = low || dist >= swap ? 'far' : 'near';
  out.fat = low ? Math.max(TOOTH_LOD.LOW_FAT, fall.fat) : fall.fat;
  const x = Math.min(1, Math.max(0, (open - DEAD) / (TOOTH_LOD.REST_FULL - DEAD)));
  const rest = TOOTH_LOD.REST[preset] ?? 1;
  const b = Math.min(1, Math.max(0, (facing - TOOTH_LOD.BEHIND[1]) / (TOOTH_LOD.BEHIND[0] - TOOTH_LOD.BEHIND[1])));
  const share = b * (TOOTH_LOD.SHARE[preset] ?? 1) * fall.share * (rest + (1 - rest) * x);
  out.count = Math.max(0, Math.min(total, front + Math.round((total - front) * share)));
  return out;
}
