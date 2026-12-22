/**
 * The Caller's body while he gets off (docs/notes/v2-play.md 2.4): hands open and the weight goes
 * over, a step off the shoulder of the back, a slide down the hide sitting back on the inside
 * hip with that hand trailing, then the legs reach for the sand. Written once for the right side
 * and mirrored for the left. Pure, allocation-free.
 *
 * Rig space: the figure faces -z, +x is its right; yaw positive turns to its left, pitch positive
 * leans back; `sh?p` raises an arm forward, `sh?r` out to its own side, `el?` bends.
 * @module rideRig/dismountPose
 */

/** Phase shares (t / DISMOUNT_TIME) of the keys: let go, step off, sit and slide (held), reach. */
const AT = [0.07, 0.26, 0.44, 0.74, 0.93];

/** Keys for the right side; the slide's key is held from AT[2] to AT[3]. */
const KEY = {
  pelX: [0.06, 0.1, 0, 0],
  pelY: [-0.14, -0.3, -0.72, -0.1],
  pelZ: [0.04, 0.02, 0.05, 0],
  pelPitch: [0.02, -0.06, 0.4, -0.05],
  pelYaw: [-0.12, -0.1, 0.06, 0],
  pelRoll: [-0.05, -0.12, 0.1, 0],
  spPitch: [0, -0.08, 0.16, -0.06],
  spYaw: [-0.12, 0, 0.06, 0],
  spRoll: [0, 0.08, 0.06, 0],
  chPitch: [0, -0.04, 0.08, -0.04],
  chYaw: [-0.2, -0.08, 0.1, 0],
  chRoll: [0, 0.06, 0.04, 0],
  hdPitch: [-0.12, -0.3, -0.42, -0.24],
  hdYaw: [-0.5, -0.25, -0.12, 0],
  hdRoll: [0, 0, -0.08, 0],
  // Inside (left) arm: out behind him, the hand on the hide.
  shLp: [0.55, 0.1, -0.75, 0.55],
  shLr: [0.35, 0.75, 0.5, 0.5],
  shLy: [0, 0, 0.1, 0],
  elL: [0.7, 0.35, 0.18, 0.55],
  wrLp: [0.1, 0.1, -0.5, 0.1],
  // Outside (right) arm: for balance.
  shRp: [0.6, 0.5, 0.75, 0.7],
  shRr: [0.4, 0.85, 0.95, 0.55],
  shRy: [0, 0, 0, 0],
  elR: [0.7, 0.5, 0.5, 0.5],
  wrRp: [0.1, 0, 0.1, 0.1],
  fLx: [-0.24, -0.12, -0.1, -0.12],
  fLy: [0, 0, 0.02, 0.06],
  fLz: [0.06, 0.16, -0.46, -0.08],
  toeL: [0, -0.35, 0.3, -0.4],
  fRx: [0.26, 0.34, 0.16, 0.13],
  fRy: [0, -0.06, 0.03, 0.02],
  fRz: [-0.02, -0.2, -0.68, -0.26],
  toeR: [0, 0.1, 0.35, -0.3],
};
const NAMES = Object.keys(KEY);
const TABLE = NAMES.map((n) => KEY[n]);

/** The channel that mirrors each one, and whether its sign turns. */
const swap = (n) => {
  const m = /^(sh|el|wr|f|toe)([LR])(.*)$/.exec(n);
  return m ? m[1] + (m[2] === 'L' ? 'R' : 'L') + m[3] : n;
};
const MIRROR = NAMES.map(swap);
const SIGN = NAMES.map((n) => (/^(pelX|f[LR]x)$|^(pel|sp|ch|hd)(Yaw|Roll)$/.test(n) ? -1 : 1));

function ease(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Weight of this pose over the riding stance at phase share `k`. */
export function dismountWeight(k) {
  return ease(0, AT[0], k);
}

/**
 * Blend the pose over `layer` (which holds the riding stance).
 * @param {Float32Array} layer @param {Record<string, number>} CH channel indices
 * @param {number} k phase share 0..1 @param {number} side +1 his right, -1 his left
 */
export function dismountPose(layer, CH, k, side) {
  const w = dismountWeight(k);
  if (w <= 0) return;
  const a = ease(AT[0], AT[1], k);
  const b = ease(AT[1], AT[2], k);
  const c = ease(AT[3], AT[4], k);
  for (let i = 0; i < NAMES.length; i++) {
    const T = TABLE[i];
    let v = T[0] + (T[1] - T[0]) * a;
    v += (T[2] - v) * b;
    v += (T[3] - v) * c;
    const ch = CH[side < 0 ? MIRROR[i] : NAMES[i]];
    if (ch === undefined) continue;
    layer[ch] += ((side < 0 ? SIGN[i] * v : v) - layer[ch]) * w;
  }
}

/** Turn away from the Waker's heading at phase share `k`, radians outward (0.7 is 40 degrees). */
export function dismountTurn(k, land) {
  const out = 1.05 * ease(0.1, 0.45, k);
  return out + (land - out) * ease(0.72, 1, k);
}
