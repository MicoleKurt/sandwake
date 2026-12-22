/**
 * Pure maths of the touch controls (docs/specs/mobile.md 2.3, 2.4, 2.7): the move stick,
 * look by dragging, and the pinch that becomes a chart wheel step. No DOM.
 * @module touch/stick
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Stick shape, as fractions of the throw radius. */
export const STICK = Object.freeze({
  /** radial dead zone */
  DEAD: 0.14,
  /** full deflection is reached here, before the rim */
  FULL: 0.8,
  /** sprint switches on when the finger is this far out ... */
  SPRINT_ON: 1.4,
  /** ... and off again below this (hysteresis) */
  SPRINT_OFF: 1.15,
});

/**
 * Stick vector for a finger `dx, dy` px from the stick's origin (screen axes: +y is down).
 * @param {number} dx @param {number} dy @param {number} R throw radius, px
 * @param {boolean} [wasSprint] sprint state of the previous sample (for the hysteresis)
 * @returns {{ x: number, y: number, m: number, sprint: boolean }} x right, y forward (screen
 *   up), each -1..1 with length <= 1; `m` the unclamped distance in radii
 */
export function stickVector(dx, dy, R, wasSprint = false) {
  const d = Math.hypot(dx, dy);
  const m = R > 0 ? d / R : 0;
  const out = clamp((Math.min(m, 1) - STICK.DEAD) / (STICK.FULL - STICK.DEAD), 0, 1);
  const sprint = wasSprint ? m >= STICK.SPRINT_OFF : m >= STICK.SPRINT_ON;
  if (d < 1e-6 || out <= 0) return { x: 0, y: 0, m, sprint };
  return { x: (dx / d) * out, y: (-dy / d) * out, m, sprint };
}

/**
 * Steering curve while riding: finer near the centre, full lock unchanged.
 * @param {number} x -1..1
 */
export const rideSteer = (x) => Math.sign(x) * Math.pow(Math.abs(x), 1.5);

/** Look gains in mouse pixels per finger pixel (camera.js turns 0.0022 rad per mouse pixel). */
export const LOOK = Object.freeze({ H: 1.73, V: 1.3, SLOP: 3, ACCEL: 0.6, SPEED_LO: 300, SPEED_SPAN: 900 });

/**
 * Convert a finger movement into mouse-pixel units for `input.look`.
 * @param {number} dx @param {number} dy finger movement, px
 * @param {number} dtMs time the movement took, ms
 * @param {number} k device factor: 1 on phones, 0.85 on tablets
 * @returns {{ dx: number, dy: number }}
 */
export function lookDelta(dx, dy, dtMs, k = 1) {
  const speed = (Math.hypot(dx, dy) / Math.max(1, dtMs)) * 1000; // px per second
  const accel = 1 + LOOK.ACCEL * clamp((speed - LOOK.SPEED_LO) / LOOK.SPEED_SPAN, 0, 1);
  return { dx: dx * LOOK.H * k * accel, dy: dy * LOOK.V * k * accel };
}

/**
 * One look drag: swallows the first `LOOK.SLOP` px, then tracks 1:1 (no smoothing, no inertia).
 * @param {number} k device factor for `lookDelta`
 */
export function createLookDrag(k = 1) {
  let x0 = 0;
  let y0 = 0;
  let lx = 0;
  let ly = 0;
  let lt = 0;
  let tracking = false;
  return {
    /** @param {number} x @param {number} y @param {number} tMs */
    start(x, y, tMs) {
      x0 = lx = x;
      y0 = ly = y;
      lt = tMs;
      tracking = false;
    },
    /**
     * @param {number} x @param {number} y @param {number} tMs
     * @returns {{ dx: number, dy: number }} mouse-pixel units to add to the look
     */
    move(x, y, tMs) {
      if (!tracking) {
        if (Math.hypot(x - x0, y - y0) < LOOK.SLOP) return { dx: 0, dy: 0 };
        tracking = true; // the slop is swallowed: tracking starts from here
        lx = x;
        ly = y;
        lt = tMs;
        return { dx: 0, dy: 0 };
      }
      const d = lookDelta(x - lx, y - ly, tMs - lt, k);
      lx = x;
      ly = y;
      lt = tMs;
      return d;
    },
    get tracking() {
      return tracking;
    },
  };
}

/**
 * Wheel `deltaY` for a pinch whose finger distance changed by `ratio` (new / old): the
 * inverse of the chart's `Math.pow(1.15, -deltaY / 100)`, clamped to three notches.
 * @param {number} ratio
 */
export function pinchToWheel(ratio) {
  if (!(ratio > 0) || !Number.isFinite(ratio)) return 0;
  return clamp((-100 * Math.log(ratio)) / Math.log(1.15), -300, 300);
}
