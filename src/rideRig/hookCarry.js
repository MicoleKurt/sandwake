/**
 * Where the hooks sit and how large they draw (spec v2-call-and-ride B.2, review round 1).
 * Pure numbers and helpers, no allocation.
 *
 * On foot each hook hangs by its eye from a loop just above the belt at the outside of the
 * hip, the shank lying along the outside of the thigh (raked back 10 degrees, blade curled
 * forward in the leg's own plane so it never crosses the leg or the cloak hem) with the spare
 * rein wound round its grip. It is carried at 0.68 of the riding size: a full 0.9 m hook hung
 * from the hip reaches the ankle (the review's "spear dragging in the sand").
 *
 * While set in the hide the hook is seen from 15 to 30 m, nearly end-on: its bar is under one
 * pixel wide. `readScale` thickens it (across the bar and the curl, not along the shank) until
 * the bar is about `MIN_BAR_PX` wide on screen, capped; at close range it is 1.
 * @module rideRig/hookCarry
 */

/** Height of the rider's pelvis joint in rig space (riderMesh.js Y.pelvis), metres. */
export const PELVIS_Y = 0.96;

/** Belt carry, pelvis-local rig space (faces -z, +x right; the pelvis joint at PELVIS_Y). */
export const BELT = Object.freeze({
  /** Hook size on foot (of the 0.9 m riding hook). */
  // Review round 2: at 0.68 the blade tips showed below the cloak hem from behind.
  scale: 0.58,
  /** Eye centre height above the ground, metres (the loop sits on the belt's top edge). */
  eyeY: 1.08,
  /** Out from the hip centre, metres (clear of the thigh's outside at a full stride). */
  x: 0.215,
  /** Fore-aft: slightly forward of the hip's side line, under the cloak's front edge. */
  z: -0.02,
  /** Rake of the shank from vertical, radians (bottom trails back). */
  rake: (10 * Math.PI) / 180,
  /** The pendulum's limit, radians (the blade never swings into the cloak hem). */
  swing: 0.2,
});

/** Lowest point of the hook below its eye in hook space at scale 1 (spur tip), metres. */
export const HOOK_DROP = 0.867;

/**
 * Lowest point above the ground of a belt-carried hook at swing angle `ang` (rig space, the
 * pelvis upright at its rest height).
 * @param {number} [ang]
 */
export function beltLowest(ang = 0) {
  return BELT.eyeY - HOOK_DROP * BELT.scale * Math.cos(BELT.rake + ang);
}

/** Bar width of the hook (metres) and the wanted width on screen, pixels. */
const BAR_W = 0.024;
export const MIN_BAR_PX = 2.6;
const MAX_THICK = 3.2;

/**
 * Screen-size floor for a set hook.
 * @param {number} dist camera to hook, metres
 * @param {number} fovDeg vertical field of view
 * @param {number} viewH viewport height, pixels
 * @param {{x: number, y: number, z: number}} out per-axis scale (hook space)
 */
export function readScale(dist, fovDeg, viewH, out) {
  const pxPerM = viewH / (2 * Math.max(0.1, dist) * Math.tan((fovDeg * Math.PI) / 360));
  const k = Math.min(MAX_THICK, Math.max(1, MIN_BAR_PX / (BAR_W * pxPerM)));
  // Across the bar fully, through it nearly so (the curl grows with it); a little length.
  out.x = k;
  out.z = 1 + (k - 1) * 0.85;
  out.y = 1 + (k - 1) * 0.2;
  return out;
}
