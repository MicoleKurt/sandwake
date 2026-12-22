/**
 * The brows' shape, shared by the brow cards (headEye.js) and the painted under-layer
 * (headTexture.js). Pure module: H millimetres. Round 7: strong, nearly straight, set low on the
 * brow bone of the new surface; the heads stand over the inner corners of the eyes.
 */

/** |x| of the brow's head and tail. */
export const BROW_X = [12, 54.5];

/** Brow centre line (H y, mm) at |x| for side s: a slight steady rise to x 42, then the tail. */
export function browLineY(ax, s) {
  const r = Math.min(1, Math.max(0, (ax - 12) / 30));
  const tail = Math.max(0, (ax - 42) / 12.5);
  return 13.9 + 2.5 * (0.6 * r + 0.4 * r * r * (3 - 2 * r)) - 3.0 * Math.min(1.3, tail) ** 1.6 + (s > 0 ? 0.45 : -0.45);
}

/** Brow half-height (mm) along the brow: full at the head and body, tapering to the tail. */
export function browHalf(ax, s) {
  const t = Math.min(1, Math.max(0, (ax - BROW_X[0]) / (BROW_X[1] - BROW_X[0])));
  return (1.45 + 2.6 * (1 - t ** 2.2) ** 0.9) * (0.55 + 0.45 * Math.min(1, t / 0.16)) * (s < 0 ? 0.97 : 1);
}
