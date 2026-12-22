/**
 * The stomping call as pose numbers (spec v2-call-and-ride A.3). Pure and allocation-free.
 *
 * Three stomps of the right heel, one every 0.6 s, the third the call. `stompPose(t, out)`
 * fills a fixed object with pose channel targets for call time `t` (seconds since F went
 * down); `applyStompPose(layer, CH, pose, w)` blends them into the rider's ground layer with
 * `layer[k] += (v - layer[k]) * w`.
 *
 * Rig space: the figure faces -z, +x is its right. `f?y` is the sole height above the ground
 * under that foot; `toe?` positive lifts the toes (heel first). Left is the stance leg, right
 * the stomping leg; the left foot never leaves the ground.
 * @module call/stompPose
 */
import { STOMP_TIMES } from '../game/ride.js';

/** One stomp cycle, seconds. */
export const STOMP_CYCLE = 0.6;
/** Peak height of the stomping foot, metres: stomps 1 and 2, and the third (the call). */
export const STOMP_LIFT = [0.42, 0.42, 0.52];
/** Sink of the sole into sand at impact (capped: trap I.1), metres. */
export const STOMP_SINK = [0.03, 0.03, 0.04];
/** Impact transient decay, seconds. */
const IMPACT_DECAY = 0.22;
/** The smoothed body channels get their impact this much early (the rig smooths them). */
const LEAD = 0.03;
/** A cancelled call sets the raised foot down over this long, seconds. */
export const SET_DOWN = 0.25;

/**
 * Channel table: [base, knee at the peak, impact] (spec A.3). Left = stance, right = stomp.
 * Channels not listed are left to the walk layer except the few blended to rest below.
 */
const TABLE = {
  fLx: [-0.21, -0.21, -0.21],
  // The knee comes up and out: the raised thigh and boot clear the cloak's silhouette from
  // behind (review round 1: with the foot straight under the hip the lift hid in the cloak).
  fRx: [0.22, 0.34, 0.25],
  fLz: [0.03, 0.03, 0.03],
  fRz: [-0.04, -0.2, -0.04],
  pelY: [-0.07, -0.02, -0.19],
  pelX: [-0.03, -0.08, 0.02],
  pelYaw: [0, -0.1, 0.02],
  pelRoll: [0, 0.08, -0.05],
  pelPitch: [-0.05, -0.02, -0.18],
  spPitch: [-0.06, 0.04, -0.34],
  // The chest winds toward the stance side as the knee rises, and unwinds into the drive.
  spYaw: [0, 0.12, -0.04],
  chPitch: [-0.03, 0.03, -0.16],
  chYaw: [0, 0.1, -0.03],
  hdPitch: [0.05, 0, 0.24],
  // A weighted counter-swing, not arms out (review round 1: 0.7 to 1.0 rad of abduction read as
  // a T-pose from behind). Round 2: shoulder flex 0.7 to 0.8 with elbows at 1.1 put the forearms
  // level and reaching forward (a sleepwalker from the side). Now the upper arms stay near the
  // ribs (flex about 0.3) and the elbows fold deep (1.75 to 1.85), so the closed fists (`FIST`)
  // sit in front of the sternum while the knee is up; at the impact both are driven down.
  shLr: [0.2, 0.3, 0.26],
  shRr: [0.18, 0.24, 0.24],
  shLp: [0.18, 0.34, -0.12],
  shRp: [0.14, 0.28, -0.16],
  elL: [1.3, 1.85, 0.7],
  elR: [1.25, 1.75, 0.7],
  wrLp: [0.05, -0.1, -0.2],
  wrRp: [0.05, -0.1, -0.2],
  // Inward twist: the forearms turn across the body so the fists meet in front of the sternum
  // instead of pointing ahead.
  shLy: [0.25, 0.5, 0.1],
  shRy: [0.25, 0.5, 0.1],
};
/** Finger curl for the whole call, as a fraction of the rider's fist: the hands stay closed. */
export const FIST = 1;
/** Channels blended to a fixed value for the whole act (walk leftovers removed). */
const REST = { pelZ: 0, spRoll: 0, chRoll: 0, breath: 0, fLy: 0, toeL: 0, gndL: 1, gndR: 1 };
/** Order of the channels `stompPose` writes (fixed, so `applyStompPose` loops an array). */
export const STOMP_KEYS = Object.freeze([...Object.keys(TABLE), ...Object.keys(REST), 'fRy', 'toeR']);
/** Body channels the rig smooths (the feet are not smoothed: they get no lead). */
const FEET = new Set(['fLx', 'fRx', 'fLz', 'fRz', 'fLy', 'fRy', 'toeL', 'toeR', 'gndL', 'gndR']);
// Flat copies of the table so the per-frame code does no iteration allocation.
const T_KEYS = Object.keys(TABLE);
const T_B = T_KEYS.map((k) => TABLE[k][0]);
const T_P = T_KEYS.map((k) => TABLE[k][1]);
const T_I = T_KEYS.map((k) => TABLE[k][2]);
const T_FOOT = T_KEYS.map((k) => FEET.has(k));
const R_KEYS = Object.keys(REST);
const R_V = R_KEYS.map((k) => REST[k]);
const PEL_Y = T_KEYS.indexOf('pelY');

function decay(a) {
  if (a < 0 || a >= IMPACT_DECAY) return 0;
  const x = 1 - a / IMPACT_DECAY;
  return x * x;
}

function easeOutCubic(x) {
  return 1 - (1 - x) * (1 - x) * (1 - x);
}

/**
 * Height of the stomping foot at call time `t` (before the sink), metres. 0 at each stomp time,
 * `STOMP_LIFT[i]` while hanging at the peak.
 * @param {number} t seconds since the call began
 */
export function footHeight(t) {
  if (t <= 0 || t >= STOMP_TIMES[2]) return 0;
  const i = Math.min(2, Math.floor(t / STOMP_CYCLE));
  const u = (t - i * STOMP_CYCLE) / STOMP_CYCLE;
  const H = STOMP_LIFT[i];
  if (u < 0.25) return 0;
  if (u < 0.7) return H * easeOutCubic((u - 0.25) / 0.45);
  if (u < 0.8) return H;
  const x = (u - 0.8) / 0.2;
  return H * (1 - x * x);
}

/**
 * Time since the latest impact at or before `t` and its index, or -1 before the first.
 * @param {number} t
 * @param {{a: number, i: number}} out
 */
function lastImpact(t, out) {
  out.i = -1;
  out.a = -1;
  for (let k = 2; k >= 0; k--) {
    if (t >= STOMP_TIMES[k]) {
      out.i = k;
      out.a = t - STOMP_TIMES[k];
      return out;
    }
  }
  return out;
}

const imp = { a: 0, i: 0 };
const impLead = { a: 0, i: 0 };

/** @returns {Record<string, number>} a pose object with every key `stompPose` writes */
export function createStompPose() {
  const o = {};
  for (const k of STOMP_KEYS) o[k] = 0;
  return o;
}

/**
 * Fill `out` with the stomp pose at call time `t`.
 * @param {number} t seconds since the call began (beyond 1.8 the recovery plays out)
 * @param {Record<string, number>} out from `createStompPose`
 * @param {number} [sinkK] 1 on sand, 0.4 on salt, 0 on rock (sole sink at impact)
 * @param {boolean} [steep] slope over 25 degrees: half the pelvis drop at impact (trap I.1)
 * @param {number} [setDown] seconds since a cancel (-1 while the call runs): the raised foot
 *   is set down over `SET_DOWN` with no impact
 * @returns {Record<string, number>} out
 */
export function stompPose(t, out, sinkK = 1, steep = false, setDown = -1) {
  const h = footHeight(t);
  const cyc = Math.min(2, Math.max(0, Math.floor(t / STOMP_CYCLE)));
  const K = h / STOMP_LIFT[cyc];
  lastImpact(t, imp);
  lastImpact(t + LEAD, impLead);
  const I = setDown >= 0 ? 0 : decay(imp.a);
  const IL = setDown >= 0 ? 0 : decay(impLead.a);
  const third = setDown < 0 && impLead.i === 2;
  for (let n = 0; n < T_KEYS.length; n++) {
    const b = T_B[n];
    let iv = T_I[n];
    // The third stomp drops the body further; on a steep face only half as far.
    if (n === PEL_Y) iv = b + ((third ? -0.24 : -0.19) - b) * (steep ? 0.5 : 1);
    const w = T_FOOT[n] ? I : IL;
    out[T_KEYS[n]] = b + K * (T_P[n] - b) + w * (iv - b);
  }
  for (let n = 0; n < R_KEYS.length; n++) out[R_KEYS[n]] = R_V[n];
  // The stomping foot: lift, hang, drive; a capped sink on sand, gone in 0.2 s.
  const down = setDown >= 0 ? 1 - Math.min(1, setDown / SET_DOWN) : 1;
  const sinkA = imp.a;
  const sink = setDown < 0 && imp.i >= 0 && sinkA < 0.2 ? -STOMP_SINK[imp.i] * sinkK * (1 - sinkA / 0.2) : 0;
  out.fRy = h * down + sink;
  // Toes hang while the knee is up, swing up for a heel-first contact during the drive, and
  // lie flat 0.08 s after it.
  const u = t > 0 && t < STOMP_TIMES[2] ? (t - cyc * STOMP_CYCLE) / STOMP_CYCLE : 0;
  let toe = -0.35 * K;
  if (u >= 0.8) toe = -0.35 + 0.63 * Math.pow((u - 0.8) / 0.2, 1.5);
  if (setDown < 0 && imp.a >= 0 && imp.a < 0.08) toe = 0.28 * (1 - imp.a / 0.08);
  out.toeR = toe * down;
  return out;
}

/**
 * Blend a stomp pose into a pose layer: `layer[k] += (v - layer[k]) * w`.
 * @param {Float32Array|number[]} layer
 * @param {Record<string, number>} CH channel indices
 * @param {Record<string, number>} pose from `stompPose`
 * @param {number} w 0..1
 */
export function applyStompPose(layer, CH, pose, w) {
  if (w <= 0) return;
  for (let n = 0; n < STOMP_KEYS.length; n++) {
    const k = STOMP_KEYS[n];
    const c = CH[k];
    if (c === undefined) continue;
    layer[c] += (pose[k] - layer[c]) * w;
  }
}
