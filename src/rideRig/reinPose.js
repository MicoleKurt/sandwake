/**
 * The riding stance with two reins (spec v2-call-and-ride B.5): the Caller stands on the pad
 * in a half-crouch, left foot leading, hips behind the feet, leaning back against the two
 * reins with both fists closed on them, like a charioteer. Replaces the braced kneel of the
 * rider's ride layer. Pure, allocation-free.
 *
 * Columns: slow (8 m/s), cruise, surge; steering adds a pull on one side. Rig space: the
 * figure faces -z, +x is its right; `sh?p` positive raises the arm forward, `el?` bends.
 * @module rideRig/reinPose
 */

/** [slow, cruise, surge] per channel. */
const COLS = {
  // The boots do not shift with speed: they stand on two spots of the pad (v3-rider).
  fLx: [-0.29, -0.29, -0.29],
  fRx: [0.29, 0.29, 0.29],
  fLz: [-0.2, -0.2, -0.2],
  fRz: [0.24, 0.24, 0.24],
  pelY: [-0.08, -0.16, -0.24],
  pelZ: [0.06, 0.14, 0.26],
  pelPitch: [0.04, 0.12, 0.22],
  spPitch: [0.03, 0.08, 0.12],
  chPitch: [0.02, 0.05, 0.06],
  hdPitch: [-0.04, -0.12, -0.22],
  shLp: [0.8, 1.0, 1.1],
  shRp: [0.8, 1.0, 1.1],
  shLr: [0.18, 0.22, 0.25],
  shRr: [0.18, 0.22, 0.25],
  elL: [0.9, 0.5, 0.22],
  elR: [0.9, 0.5, 0.22],
  wrLp: [0.2, 0.1, 0],
  wrRp: [0.2, 0.1, 0],
};
const KEYS = Object.keys(COLS);
const C0 = KEYS.map((k) => COLS[k][0]);
const C1 = KEYS.map((k) => COLS[k][1]);
const C2 = KEYS.map((k) => COLS[k][2]);
/** Channels zeroed (the kneel's values removed), except head yaw and pelvis roll (kept). */
const ZERO = ['pelX', 'pelYaw', 'spYaw', 'spRoll', 'chYaw', 'chRoll', 'nkPitch', 'hdRoll', 'shLy', 'shRy', 'wrLr', 'wrRr', 'breath', 'fLy', 'fRy', 'toeL', 'toeR'];
/** Speed factor of cruise (speed01 at 32 m/s). */
const CRUISE01 = 0.42;

/**
 * @typedef {Object} ReinPoseInput
 * @property {number} speed01 0 at 8 m/s .. 1 at 62 m/s
 * @property {number} steer   -1..1, low-passed, positive pulls the left rein
 * @property {number} surge   0..1, low-passed
 * @property {number} breach  0..1 (in the air)
 * @property {number} land    0..1 (just landed from a breach: brace as in a surge)
 * @property {number} bounce  saddle bounce from the rider, metres
 */

/**
 * Write the stance into `layer` (replaces every channel it names).
 * @param {Float32Array} layer @param {Record<string, number>} CH @param {ReinPoseInput} s
 */
export function applyReinPose(layer, CH, s) {
  const c = Math.min(1, Math.max(0, s.speed01 / CRUISE01));
  const sg = Math.min(1, Math.max(s.surge, s.land));
  for (let n = 0; n < ZERO.length; n++) {
    const i = CH[ZERO[n]];
    if (i !== undefined) layer[i] = 0;
  }
  for (let n = 0; n < KEYS.length; n++) {
    const i = CH[KEYS[n]];
    if (i === undefined) continue;
    const v = C0[n] + (C1[n] - C0[n]) * c;
    layer[i] = v + (C2[n] - v) * sg;
  }
  layer[CH.pelY] += s.bounce;
  // In the air: the lean eases, the elbows give.
  const br = Math.min(1, Math.max(0, s.breach));
  if (br > 0) {
    const lean = layer[CH.pelPitch] + layer[CH.spPitch] + layer[CH.chPitch];
    const k = lean > 1e-3 ? 1 - br * (1 - 0.05 / lean) : 1;
    layer[CH.pelPitch] *= k;
    layer[CH.spPitch] *= k;
    layer[CH.chPitch] *= k;
    layer[CH.elL] += (0.9 - layer[CH.elL]) * br;
    layer[CH.elR] += (0.9 - layer[CH.elR]) * br;
  }
  // Steering: one fist pulled to the hip, the other arm let forward; the hips and chest turn.
  const a = Math.min(1, Math.abs(s.steer));
  if (a > 1e-3) {
    const k = s.steer > 0 ? -1 : 1; // side toward which the Caller pulls (left = -1)
    const pullL = k < 0;
    layer[CH.pelY] -= 0.03 * a;
    layer[CH.pelX] += 0.06 * k * a;
    // chYaw positive turns the chest to the figure's left (rig yaw about +y).
    layer[CH.chYaw] += -0.18 * k * a;
    toward(layer, pullL ? CH.shLp : CH.shRp, 0.7, a);
    toward(layer, pullL ? CH.shLr : CH.shRr, 0.1, a);
    toward(layer, pullL ? CH.elL : CH.elR, 1.25, a);
    toward(layer, pullL ? CH.shRp : CH.shLp, 1.2, a);
    toward(layer, pullL ? CH.elR : CH.elL, 0.2, a);
  }
}

function toward(layer, ch, v, a) {
  layer[ch] += (v - layer[ch]) * a;
}

/** Total lean back (pelvis + spine + chest pitch) the stance gives, radians. */
export function reinLean(speed01, surge) {
  const c = Math.min(1, Math.max(0, speed01 / CRUISE01));
  let t = 0;
  for (const k of ['pelPitch', 'spPitch', 'chPitch']) {
    const n = KEYS.indexOf(k);
    const v = C0[n] + (C1[n] - C0[n]) * c;
    t += v + (C2[n] - v) * surge;
  }
  return t;
}
