/**
 * Waker simulation (spec wp1-waker section 4). Pure and deterministic: no three.js, no
 * DOM, no Math.random, no allocation inside `step`.
 *
 * Conventions: heading `h` in radians with forward = (sin h, 0, cos h). Increasing `h`
 * turns toward `rightH = (cos h, 0, -sin h)`, which is screen-left for a camera behind the
 * animal, so the ride glue maps the D key to a negative steer. Arc distance `s` is metres
 * behind the snout tip (0 = snout, 160 = tail tip).
 *
 * The head lays a path of samples at uniform 0.5 m arc length; the 91 body nodes are
 * placed along that path (including breach lift) at true 3D arc length, so a dive, a breach
 * or a turn travels down the body by itself. A rear pose (roar) pitches the front 66 m up
 * on top of the path so the front third towers 40-50 m above the dunes.
 * @module worm/wormSim
 */

/** Body and motion constants (spec 4). */
export const WORM = Object.freeze({
  LENGTH: 160,
  NODE: 91,
  DS: 160 / 90,
  SADDLE_S: 29,
  PATH_STEP: 0.5,
  PATH_CAP: 1024,
  V_MIN: 6,
  V_CRUISE: 28,
  V_SURGE: 55,
  MIN_RADIUS: 32,
});

/**
 * Breach apex lift in metres. The spec starting value was 30; the target look requires
 * the front third 40-60 m above the dunes, so the apex is raised (docs/notes/worm-sim.md).
 */
export const BREACH_H = 44;
// Breach vertical profile (constant-acceleration pieces, C1): a 1.2 s thrust out of the
// sand, a 2.5 g arc over the top, and a 0.9 s levelling-out as the head dives back in.
// Thrust and levelling accelerations stay near 30-40 m/s2, so at 28 m/s the path bends
// with a radius of ~20 m or more at the sand instead of hinging.
const BR_G = 25;
/** Saddle distance (m) inside which a circling or idle Waker waits for the Caller. */
const SADDLE_WAIT = 40;
const BR_T1 = 1.2;
const BR_T2 = 0.9;
/** Peak vertical speed for an accelerate-over-t1 then decelerate-at-BR_G rise to BREACH_H. */
function brPeakV(t1) {
  const a = 1 / (2 * BR_G);
  const b = t1 / 2;
  return (-b + Math.sqrt(b * b + 4 * a * BREACH_H)) / (2 * a);
}
const BR_V1 = brPeakV(BR_T1);
const BR_V2 = brPeakV(BR_T2);
const BR_TA = BR_T1 + BR_V1 / BR_G;
/** Breach duration in seconds (about 4.9 s; the spec had 3 s for a 30 m apex). */
export const BREACH_T = BR_TA + BR_V2 / BR_G + BR_T2;
/** Breach lift fades out along the body between these arc distances (metres). */
const LIFT_S0 = 30;
const LIFT_S1 = 110;

/**
 * Rear pose (roar while not ridden). The body leaves the sand at s = REAR_BASE and the
 * raised part is staged: shoulders first, the head following, then a slow sink.
 */
export const REAR_BASE = 84;
const REAR_PEAK = 1.18;
const REAR_SHOULDER_IN = 1.8;
const REAR_HEAD_DELAY = 0.35;
const REAR_HEAD_IN = 3.2;
const REAR_HOLD = 2.6;
const REAR_OUT = 4.2;
/** Ridden roar: the head lifts at most this much (radians) over s < HEAD_LIFT_S. */
const HEAD_LIFT = 0.35;
const HEAD_LIFT_S = 22;
const HEAD_LIFT_TIME = 2.4;
/** Rock-distance cache cell, metres (lower bounds via the 1-Lipschitz property). */
const ROCK_CELL = 16;

const TAU_E = 1.2;
const K_SM = 1 - Math.exp(-0.5 / 9);
const ROAR_JAW = 0.69;
const ROAR_TIME = 1.4;
const ROAR_COOLDOWN = 3;
const STUN_TIME = 1.5;
const ROCK_NEAR = 70;
const TWO_PI = Math.PI * 2;

// Path sample layout (7 floats).
const PX = 0;
const PZ = 1;
const PYSM = 2;
const PSAND = 3;
const PROLL = 4;
const PE = 5;
const PLIFT = 6;
const PSTRIDE = 7;

/**
 * Cubic smoothstep of x clamped to 0..1.
 * @param {number} x
 * @returns {number}
 */
export function smooth(x) {
  const t = x < 0 ? 0 : x > 1 ? 1 : x;
  return t * t * (3 - 2 * t);
}

/**
 * GLSL-style smoothstep (edges may be reversed).
 * @param {number} a
 * @param {number} b
 * @param {number} x
 * @returns {number}
 */
export function smoothstep(a, b, x) {
  return smooth((x - a) / (b - a));
}

/**
 * Speed factor used everywhere: smoothstep(6, 55, v).
 * @param {number} v speed m/s
 * @returns {number}
 */
export function speed01(v) {
  return smoothstep(WORM.V_MIN, WORM.V_SURGE, v);
}

/**
 * Body radius in metres at arc distance s (spec 1).
 * @param {number} s metres behind the snout
 * @returns {number}
 */
export function bodyRadius(s) {
  if (s < 11) return 3.2 + 2.4 * smooth(s / 11);
  if (s < 30) return 5.6 + 0.4 * smooth((s - 11) / 19);
  if (s < 85) return 6.0;
  return 1.2 + 4.8 * (1 - Math.pow(Math.min(1, (s - 85) / 75), 1.6));
}

/**
 * Maximum yaw rate (rad/s) at speed v: piecewise linear through (6, 0.46), (28, 0.38),
 * (55, 0.18), limited so the turn radius never drops below 32 m.
 * @param {number} v speed m/s
 * @returns {number}
 */
export function turnRateAt(v) {
  let w;
  if (v <= 6) w = 0.46;
  else if (v <= 28) w = 0.46 + ((v - 6) / 22) * (0.38 - 0.46);
  else if (v <= 55) w = 0.38 + ((v - 28) / 27) * (0.18 - 0.38);
  else w = 0.18;
  return Math.min(w, Math.max(0, v) / WORM.MIN_RADIUS);
}

/**
 * Metres of lift added to the head path t seconds into a breach (thrust, arc, levelling
 * dive; peak BREACH_H about 2.6 s in, zero height and zero vertical speed at both ends).
 * @param {number} t seconds since take-off
 * @returns {number}
 */
export function breachLift(t) {
  if (t <= 0 || t >= BREACH_T) return 0;
  if (t < BR_T1) return (0.5 * BR_V1 * t * t) / BR_T1;
  if (t < BR_TA) {
    const u = t - BR_T1;
    return 0.5 * BR_V1 * BR_T1 + BR_V1 * u - 0.5 * BR_G * u * u;
  }
  const tc = BR_V2 / BR_G;
  const u = t - BR_TA;
  if (u < tc) return BREACH_H - 0.5 * BR_G * u * u;
  const w = BREACH_T - t;
  return (0.5 * BR_V2 * w * w) / BR_T2;
}

/**
 * Weight of the recorded breach lift at arc distance s: the front third flies, the rest
 * of the body fades back to the sand over 80 m so the added slope stays under ~40 degrees.
 * @param {number} s
 * @returns {number}
 */
export function liftWeight(s) {
  return 1 - smoothstep(LIFT_S0, LIFT_S1, s);
}

/**
 * Pitch (radians above horizontal, pointing toward the head) of the body segment at arc
 * distance s in the full rear pose: 0 behind REAR_BASE, rising over 32 m (bend radius
 * about 27 m where it leaves the sand) to REAR_PEAK, then leaning forward above s = 34 and
 * curling the beak down over the player near the snout (an S-curve, not a pipe).
 * @param {number} s
 * @returns {number}
 */
export function rearPitch(s) {
  const ramp = smooth((REAR_BASE - s) / 32);
  const lean = smooth((34 - s) / 22);
  const curl = smooth((12 - s) / 12);
  return REAR_PEAK * ramp - (REAR_PEAK - 0.35) * lean - 0.8 * curl;
}

/**
 * Rear amount 0..1 for a body segment at arc distance s, t seconds after the rear started.
 * Shoulders (s 40-84) heave up first over 1.5 s; the head follows and reaches full height
 * at about 3.5 s; everything sinks over 3.4 s after the hold.
 * @param {number} t
 * @param {number} [s] arc distance (default: the head)
 * @returns {number}
 */
export function rearAmount(t, s = 0) {
  if (t < 0) return 0;
  const sh = smooth(t / REAR_SHOULDER_IN);
  const hd = smooth((t - REAR_HEAD_DELAY) / REAR_HEAD_IN);
  const m = smoothstep(76, 34, s);
  const out = 1 - smooth((t - REAR_HEAD_DELAY - REAR_HEAD_IN - REAR_HOLD) / REAR_OUT);
  return (sh + (hd - sh) * m) * out;
}

/** Total length of a rear in seconds. */
export const REAR_TIME = REAR_HEAD_DELAY + REAR_HEAD_IN + REAR_HOLD + REAR_OUT;

/**
 * Ridden-roar head lift amount 0..1 at time t.
 * @param {number} t
 * @returns {number}
 */
function headLiftAmount(t) {
  if (t < 0 || t > HEAD_LIFT_TIME) return 0;
  return smooth(t / 0.6) * (1 - smooth((t - 1.6) / 0.8));
}

function wrapAngle(a) {
  return a - TWO_PI * Math.floor((a + Math.PI) / TWO_PI);
}

function clamp(x, a, b) {
  return x < a ? a : x > b ? b : x;
}

/**
 * @typedef {Object} WormCmd
 * @property {number} steer     -1..1, positive increases heading
 * @property {number} throttle  -1..1, moves the set speed
 * @property {boolean} surge    held
 * @property {boolean} breach   pressed this frame
 * @property {boolean} roar     pressed this frame
 */

/**
 * @typedef {Object} WormEnv
 * @property {(x: number, z: number) => number} heightAt
 * @property {(x: number, z: number) => number} rockDistance
 */

/**
 * Create a Waker simulation.
 * @param {WormEnv} env terrain queries
 * @param {() => number} rng seeded generator returning [0, 1)
 */
export function createWormSim(env, rng) {
  const { heightAt, rockDistance } = env;
  /** Half size of the square the Waker keeps to (world edge), metres. */
  const edgeHalf = env.edgeHalf ?? Infinity;
  const N = WORM.NODE;
  const DS = WORM.DS;
  const STEP = WORM.PATH_STEP;
  const CAP = WORM.PATH_CAP;

  const path = new Float64Array(CAP * PSTRIDE);
  let newest = -1;
  let count = 0;
  let frac = 0;

  /** World-space spine, same layout as tSpine: 3 rows x 91 texels x RGBA. */
  const spine = new Float32Array(N * 12);

  // Node scratch.
  const cx = new Float64Array(N);
  const cy = new Float64Array(N);
  const cz = new Float64Array(N);
  const nYsm = new Float64Array(N);
  const nSand = new Float64Array(N);
  const nRoll = new Float64Array(N);
  const nE = new Float64Array(N);
  const nLift = new Float64Array(N);
  const nRx = new Float64Array(N);
  const nRz = new Float64Array(N);
  const nR = new Float64Array(N);
  const cur = new Float64Array(PSTRIDE);
  const prv = new Float64Array(PSTRIDE);

  const state = {
    present: false,
    phase: 'none',
    sub: '',
    ridden: false,
    x: 0,
    y: 0,
    z: 0,
    heading: 0,
    yawRate: 0,
    speed: 0,
    vSet: 14,
    vigor: 100,
    emergence: 0,
    surging: false,
    jaw: 0,
    lift: 0,
    rear: 0,
    breachT: -1,
    stunT: 0,
    time: 0,
    saddle: [0, 0, 0],
    saddleUp: [0, 1, 0],
    saddleFwd: [0, 0, 1],
  };

  // Internal state.
  let hx = 0;
  let hz = 0;
  let steerS = 0;
  let lastSteerSign = 1;
  let surgeLock = false;
  let sinceLanding = 99;
  let landT = 99;
  let breachTarget = 0;
  let breachLanded = false;
  let stunPrev = 'ridden';
  let prevRd0 = 1e9;
  // Rock sensing cache: rockDistance is a ring search, so values are reused as lower
  // bounds (cached distance minus how far the probe points can have moved) while every
  // bound stays above ROCK_NEAR, where all rock behaviour is identical to "far".
  let rkD0 = 0;
  let rkL = 0;
  let rkC = 0;
  let rkR = 0;
  let rkH = 0;
  let rkLen = 0;
  let rkDrift = 1e9;
  // Exact head distance, kept as a bound with its own drift and re-queried only close in.
  let rkX0 = 0;
  let rkXDrift = 1e9;
  let gradX = 0;
  let gradZ = 0;
  let roarT = 99;
  let roarCool = 0;
  let rearT = -1;
  let headLiftT = -1;
  let rearYaw = 0;
  // Approach watchdog: a Waker that makes no progress (spawned among rock, boxed in) leaves
  // so the next horn can respawn it.
  let wdBest = 1e9;
  let wdT = 0;
  let approachHits = 0;
  let orbitR = 60;
  /** Lazily filled grid of exact rock distances at ROCK_CELL corners. */
  const rockCells = new Map();
  let slither = 0;
  let phaseT = 0;
  let arrived = false;
  /** Approach started by a recall: the head must pass the Caller before it may circle. */
  let recallPass = false;
  let passedNear = false;
  /** Seconds since the circle began (not held while waiting for the Caller). */
  let circleT = 0;
  let side = 1;
  let orbitSign = 1;
  let leaveE0 = 0;
  const target = { x: 0, z: 0 };
  const center = { x: 0, z: 0 };
  const cmdAi = { steer: 0, throttle: 0, surge: false, breach: false, roar: false };
  /** @type {Array<[string, any]>} */
  const queue = [];

  function emit(type, payload) {
    queue.push([type, payload]);
  }

  // ---------------------------------------------------------------------------------
  // Rock distance cache. rockDistance is an expensive ring search; distance to rock is
  // 1-Lipschitz, so an exact value d at a grid corner c proves d(p) >= d - |p - c|. Corners
  // are computed once and kept, so riding around the same buttes costs map lookups.

  function cellDist(ix, iz) {
    const key = (ix + 32768) * 65536 + (iz + 32768);
    let d = rockCells.get(key);
    if (d === undefined) {
      if (rockCells.size > 60000) rockCells.clear();
      d = rockDistance(ix * ROCK_CELL, iz * ROCK_CELL);
      rockCells.set(key, d);
    }
    return d;
  }

  /** Lower bound of the rock distance at (x, z), at most ~23 m under the true value. */
  function rockLB(x, z) {
    const gx = x / ROCK_CELL;
    const gz = z / ROCK_CELL;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const fx = (gx - ix) * ROCK_CELL;
    const fz = (gz - iz) * ROCK_CELL;
    const a = cellDist(ix, iz) - Math.hypot(fx, fz);
    const b = cellDist(ix + 1, iz) - Math.hypot(ROCK_CELL - fx, fz);
    const c = cellDist(ix, iz + 1) - Math.hypot(fx, ROCK_CELL - fz);
    const d = cellDist(ix + 1, iz + 1) - Math.hypot(ROCK_CELL - fx, ROCK_CELL - fz);
    const m = Math.max(a, b, c, d);
    return m > 0 ? m : 0;
  }

  /** Bilinear gradient of the cached rock distance (points away from rock). */
  function rockGrad(x, z) {
    const gx = x / ROCK_CELL;
    const gz = z / ROCK_CELL;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const u = gx - ix;
    const w = gz - iz;
    const a = cellDist(ix, iz);
    const b = cellDist(ix + 1, iz);
    const c = cellDist(ix, iz + 1);
    const d = cellDist(ix + 1, iz + 1);
    gradX = (b - a) * (1 - w) + (d - c) * w;
    gradZ = (c - a) * (1 - u) + (d - b) * u;
  }

  // ---------------------------------------------------------------------------------
  // Path

  function slot(back) {
    return ((((newest - back) % CAP) + CAP) % CAP) * PSTRIDE;
  }

  function slopeRoll(x, z, h) {
    const rx = Math.cos(h);
    const rz = -Math.sin(h);
    const hL = heightAt(x - rx * 4, z - rz * 4);
    const hR = heightAt(x + rx * 4, z + rz * 4);
    return 0.35 * Math.atan((hL - hR) / 8);
  }

  function pushSample(x, z, roll, e, lift) {
    const prevYsm = count > 0 ? path[slot(0) + PYSM] : 0;
    newest = (newest + 1) % CAP;
    if (count < CAP) count++;
    const o = newest * PSTRIDE;
    const sand = heightAt(x, z);
    path[o + PX] = x;
    path[o + PZ] = z;
    path[o + PSAND] = sand;
    path[o + PYSM] = count === 1 ? sand : prevYsm + (sand - prevYsm) * K_SM;
    path[o + PROLL] = roll;
    path[o + PE] = e;
    path[o + PLIFT] = lift;
  }

  /**
   * Interpolated path sample d metres behind the live head.
   * @param {number} d
   * @param {Float64Array|number[]} out 7 floats
   */
  function pathAt(d, out) {
    const n0 = slot(0);
    if (d <= frac) {
      const u = frac > 1e-9 ? d / frac : 0;
      out[PX] = hx + (path[n0 + PX] - hx) * u;
      out[PZ] = hz + (path[n0 + PZ] - hz) * u;
      out[PYSM] = path[n0 + PYSM];
      out[PSAND] = path[n0 + PSAND];
      out[PROLL] = path[n0 + PROLL];
      out[PE] = state.emergence + (path[n0 + PE] - state.emergence) * u;
      out[PLIFT] = state.lift + (path[n0 + PLIFT] - state.lift) * u;
      return out;
    }
    const k = (d - frac) / STEP;
    let i0 = Math.floor(k);
    let f = k - i0;
    if (i0 >= count - 1) {
      // Beyond the oldest sample: extrapolate along the last segment.
      const o = slot(count - 1);
      const o2 = slot(count - 2);
      const extra = k - (count - 1);
      out[PX] = path[o + PX] + (path[o + PX] - path[o2 + PX]) * extra;
      out[PZ] = path[o + PZ] + (path[o + PZ] - path[o2 + PZ]) * extra;
      for (let j = 2; j < PSTRIDE; j++) out[j] = path[o + j];
      return out;
    }
    const a = slot(i0);
    const b = slot(i0 + 1);
    for (let j = 0; j < PSTRIDE; j++) out[j] = path[a + j] + (path[b + j] - path[a + j]) * f;
    return out;
  }

  /** Metres of path available behind the head. */
  function pathLength() {
    return frac + Math.max(0, count - 1) * STEP;
  }

  // ---------------------------------------------------------------------------------
  // Nodes

  function radiusAt(s) {
    return bodyRadius(s) * (1 + 0.025 * Math.sin(TWO_PI * (s / 40 - state.time * 0.5)));
  }

  function centreY(ysm, e, lift, s, r) {
    return ysm + 0.94 * r * (2 * e - 1) + lift * liftWeight(s);
  }

  function evalNodes() {
    pathAt(0, cur);
    let pyv = centreY(cur[PYSM], cur[PE], cur[PLIFT], 0, radiusAt(0));
    let sAcc = 0;
    let d = 0;
    let i = 0;
    for (let j = 0; j < PSTRIDE; j++) prv[j] = cur[j];
    let dirX = Math.sin(state.heading);
    let dirZ = Math.cos(state.heading);
    const maxD = pathLength() + 400;
    while (i < N) {
      d = d < frac ? frac : d + STEP;
      pathAt(d, cur);
      const ddx = prv[PX] - cur[PX];
      const ddz = prv[PZ] - cur[PZ];
      const dh = Math.hypot(ddx, ddz);
      if (dh > 1e-6) {
        dirX = ddx / dh;
        dirZ = ddz / dh;
      }
      // The height at the far end of this path step depends on its own arc distance,
      // which depends on that height: iterate so the lift weight is taken at the right s
      // and the arc-length march stays consistent (no stretched or crushed segments).
      let s1 = sAcc + dh;
      let cyv = centreY(cur[PYSM], cur[PE], cur[PLIFT], s1, radiusAt(s1));
      let seg = Math.hypot(dh, pyv - cyv);
      s1 = sAcc + seg;
      cyv = centreY(cur[PYSM], cur[PE], cur[PLIFT], s1, radiusAt(s1));
      seg = Math.hypot(dh, pyv - cyv);
      while (i < N && (sAcc + seg >= i * DS || d > maxD)) {
        const u = seg > 1e-9 ? clamp((i * DS - sAcc) / seg, 0, 1) : 0;
        const s = i * DS;
        cx[i] = prv[PX] + (cur[PX] - prv[PX]) * u;
        cz[i] = prv[PZ] + (cur[PZ] - prv[PZ]) * u;
        nYsm[i] = prv[PYSM] + (cur[PYSM] - prv[PYSM]) * u;
        nSand[i] = prv[PSAND] + (cur[PSAND] - prv[PSAND]) * u;
        nRoll[i] = prv[PROLL] + (cur[PROLL] - prv[PROLL]) * u;
        nE[i] = prv[PE] + (cur[PE] - prv[PE]) * u;
        nLift[i] = prv[PLIFT] + (cur[PLIFT] - prv[PLIFT]) * u;
        nR[i] = radiusAt(s);
        // Interpolate the same straight segment the arc length was measured on.
        cy[i] = pyv + (cyv - pyv) * u;
        nRx[i] = dirZ;
        nRz[i] = -dirX;
        i++;
      }
      sAcc += seg;
      pyv = cyv;
      for (let j = 0; j < PSTRIDE; j++) prv[j] = cur[j];
    }
    // The first node takes the heading of the live head.
    nRx[0] = Math.cos(state.heading);
    nRz[0] = -Math.sin(state.heading);

    // Leaving: the whole body sinks with the head, even if it is not moving.
    if (state.phase === 'leaving') {
      for (let k = 0; k < N; k++) {
        if (nE[k] <= state.emergence) continue;
        cy[k] -= 0.94 * nR[k] * 2 * (nE[k] - state.emergence);
        nE[k] = state.emergence;
      }
    }

    applyRear();

    // Slither and frames.
    for (let k = 0; k < N; k++) {
      const s = k * DS;
      const lat = 0.9 * smoothstep(8, 40, s) * Math.sin(TWO_PI * (s / 70 - slither));
      const o = k * 4;
      spine[o] = cx[k] + nRx[k] * lat;
      spine[o + 1] = cy[k];
      spine[o + 2] = cz[k] + nRz[k] * lat;
      spine[o + 3] = nR[k];
    }
    for (let k = 0; k < N; k++) {
      const a = (k > 0 ? k - 1 : 0) * 4;
      const b = (k < N - 1 ? k + 1 : N - 1) * 4;
      let fx = spine[a] - spine[b];
      let fy = spine[a + 1] - spine[b + 1];
      let fz = spine[a + 2] - spine[b + 2];
      const fl = Math.hypot(fx, fy, fz) || 1;
      fx /= fl;
      fy /= fl;
      fz /= fl;
      // Right vector perpendicular to forward, from the horizontal path right.
      const rd = nRx[k] * fx + nRz[k] * fz;
      let rx = nRx[k] - fx * rd;
      let ry = -fy * rd;
      let rz = nRz[k] - fz * rd;
      const rl = Math.hypot(rx, ry, rz) || 1;
      rx /= rl;
      ry /= rl;
      rz /= rl;
      // up0 = fwd x right.
      const ux = fy * rz - fz * ry;
      const uy = fz * rx - fx * rz;
      const uz = fx * ry - fy * rx;
      const c = Math.cos(nRoll[k]);
      const sn = Math.sin(nRoll[k]);
      const o1 = (N + k) * 4;
      const o2 = (2 * N + k) * 4;
      spine[o1] = fx;
      spine[o1 + 1] = fy;
      spine[o1 + 2] = fz;
      spine[o1 + 3] = nSand[k];
      spine[o2] = ux * c + rx * sn;
      spine[o2 + 1] = uy * c + ry * sn;
      spine[o2 + 2] = uz * c + rz * sn;
      spine[o2 + 3] = nE[k];
    }

    state.x = spine[0];
    state.y = spine[1];
    state.z = spine[2];

    // Saddle at s = 29.
    const xs = WORM.SADDLE_S / DS;
    const i0 = Math.floor(xs);
    const f = xs - i0;
    const top = 0.94 * bodyRadius(WORM.SADDLE_S);
    let ul = 0;
    let fl2 = 0;
    for (let j = 0; j < 3; j++) {
      const u = spine[(2 * N + i0) * 4 + j] * (1 - f) + spine[(2 * N + i0 + 1) * 4 + j] * f;
      const fw = spine[(N + i0) * 4 + j] * (1 - f) + spine[(N + i0 + 1) * 4 + j] * f;
      state.saddleUp[j] = u;
      state.saddleFwd[j] = fw;
      ul += u * u;
      fl2 += fw * fw;
    }
    ul = Math.sqrt(ul) || 1;
    fl2 = Math.sqrt(fl2) || 1;
    for (let j = 0; j < 3; j++) {
      state.saddleUp[j] /= ul;
      state.saddleFwd[j] /= fl2;
      const p = spine[i0 * 4 + j] * (1 - f) + spine[(i0 + 1) * 4 + j] * f;
      state.saddle[j] = p + state.saddleUp[j] * top;
    }
  }

  /**
   * Rear pose (not ridden) or ridden head lift: re-pitch the front segments toward a
   * target pitch, keeping every segment length, walking from the base toward the snout.
   * While rearing the raised part also turns toward the target (it hangs over the player)
   * and sways slowly; the body around the base heaves up out of the sand.
   */
  function applyRear() {
    const rearing = rearT >= 0;
    const lifting = headLiftT >= 0;
    if (!rearing && !lifting) return;
    const baseS = rearing ? REAR_BASE + 14 : HEAD_LIFT_S;
    const base = Math.min(N - 1, Math.ceil(baseS / DS));
    if (rearing) {
      // Heave: the shoulders behind the raised part rise out of the sand (emergence ~0.8).
      const heave = rearAmount(rearT, REAR_BASE);
      for (let i = 0; i < N; i++) {
        const s = i * DS;
        const w = heave * smoothstep(REAR_BASE + 40, REAR_BASE - 6, s);
        if (w <= 0) continue;
        const de = Math.max(0, 0.82 - nE[i]) * w;
        nE[i] += de;
        cy[i] += 0.94 * nR[i] * 2 * de;
      }
    }
    const sway = rearing ? 0.2 * Math.sin(0.95 * rearT) : 0;
    // Original position of the node behind the one being bent.
    let ax = cx[base];
    let ay = cy[base];
    let az = cz[base];
    for (let i = base - 1; i >= 0; i--) {
      const s = i * DS;
      let ox = cx[i] - ax;
      const oy = cy[i] - ay;
      let oz = cz[i] - az;
      ax = cx[i];
      ay = cy[i];
      az = cz[i];
      const len = Math.hypot(ox, oy, oz) || DS;
      const hl = Math.hypot(ox, oz);
      if (hl > 1e-6) {
        ox /= hl;
        oz /= hl;
      } else {
        ox = -nRz[i];
        oz = nRx[i];
      }
      const th0 = Math.asin(clamp(oy / len, -1, 1));
      let th = th0;
      if (rearing) {
        const r = rearAmount(rearT, s);
        th = th0 + (rearPitch(s) - th0) * r;
        // Turn toward the target and sway, more the higher up the column.
        const yw = (rearYaw + sway) * r * smoothstep(REAR_BASE, REAR_BASE - 44, s);
        if (yw !== 0) {
          const c = Math.cos(yw);
          const sn = Math.sin(yw);
          const nx = ox * c + oz * sn;
          oz = -ox * sn + oz * c;
          ox = nx;
          nRx[i] = oz;
          nRz[i] = -ox;
        }
      }
      if (lifting) th += HEAD_LIFT * headLiftAmount(headLiftT) * smooth((HEAD_LIFT_S - s) / HEAD_LIFT_S);
      cx[i] = cx[i + 1] + ox * Math.cos(th) * len;
      cy[i] = cy[i + 1] + Math.sin(th) * len;
      cz[i] = cz[i + 1] + oz * Math.cos(th) * len;
    }
  }

  // ---------------------------------------------------------------------------------
  // Phases and AI

  function steerToward(desired) {
    return clamp(2 * wrapAngle(desired - state.heading), -1, 1);
  }

  /** Returns the AI target speed and fills cmdAi; also sets the emergence target. */
  let eTarget = 0.5;
  function runAi(dt) {
    cmdAi.steer = 0;
    cmdAi.throttle = 0;
    cmdAi.surge = false;
    cmdAi.breach = false;
    cmdAi.roar = false;
    const px = target.x;
    const pz = target.z;
    const dx = px - hx;
    const dz = pz - hz;
    const dist = Math.hypot(dx, dz);
    const fx = Math.sin(state.heading);
    const fz = Math.cos(state.heading);
    phaseT += dt;
    switch (state.phase) {
      case 'approach': {
        // A recalled Waker may first have to turn round: give it time before the watchdog.
        if (!(recallPass && phaseT < 16) && watchdog(dt, dist)) return 24;
        const inv = 1 / Math.max(dist, 1e-6);
        const aimX = px + dz * inv * 12 * side;
        const aimZ = pz - dx * inv * 12 * side;
        if (state.sub === 'far') {
          eTarget = 0.12;
          cmdAi.steer = steerToward(Math.atan2(aimX - hx, aimZ - hz));
          if (dist < 140) state.sub = 'pass';
          return 30;
        }
        eTarget = 0.5;
        const along = dx * fx + dz * fz;
        if (dist < 40) passedNear = true;
        // A recall keeps steering for the pass line until the head has gone by the Caller.
        if (along > 30 || (recallPass && !passedNear)) cmdAi.steer = steerToward(Math.atan2(aimX - hx, aimZ - hz));
        if (!arrived && dist < 60) {
          arrived = true;
          emit('worm:arrive', null);
          cmdAi.roar = true;
        }
        if (along < -20 && (!recallPass || passedNear || phaseT > 40)) {
          setPhase('circle', { center: { x: px, z: pz } });
        }
        return 10;
      }
      case 'circle': {
        eTarget = 0.5;
        if (Math.hypot(px - center.x, pz - center.z) > orbitR + 60) placeOrbit(px, pz);
        let rx = hx - center.x;
        let rz = hz - center.z;
        const rd = Math.hypot(rx, rz) || 1;
        rx /= rd;
        rz /= rd;
        const tx = rz * orbitSign;
        const tz = -rx * orbitSign;
        const a = Math.atan((rd - orbitR) / 25);
        let vx = tx * Math.cos(a) - rx * Math.sin(a);
        let vz = tz * Math.cos(a) - rz * Math.sin(a);
        // Keep the head path clear of the player: blend toward "away" inside 26 m.
        const keep = 1 - smoothstep(16, 26, dist);
        if (keep > 0 && dist > 1e-3) {
          vx += (-dx / dist - vx) * keep;
          vz += (-dz / dist - vz) * keep;
        }
        cmdAi.steer = steerToward(Math.atan2(vx, vz));
        // Once the ring is established (the entry pass already gives a window), a Caller
        // closing on the saddle gets a catchable animal: slow right down and hold the visit
        // clock while they are near it.
        circleT += dt;
        if (circleT >= 10 && Math.hypot(state.saddle[0] - px, state.saddle[2] - pz) < SADDLE_WAIT) {
          phaseT = Math.max(0, phaseT - dt);
          return 3;
        }
        if (phaseT >= 45) setPhase('leaving');
        return 10;
      }
      case 'idle':
        eTarget = 0.5;
        if (Math.hypot(state.saddle[0] - px, state.saddle[2] - pz) < SADDLE_WAIT) phaseT = Math.max(0, phaseT - dt);
        if (phaseT >= 25) setPhase('leaving');
        return 0;
      case 'leaving': {
        eTarget = leaveE0 + (-0.2 - leaveE0) * Math.min(1, phaseT / 4);
        cmdAi.steer = dist > 1e-3 ? steerToward(Math.atan2(-dx, -dz)) : 0;
        const tail = spine[(2 * N + N - 1) * 4 + 3];
        if ((phaseT > 4 && tail < -0.1) || phaseT >= 12) {
          state.present = false;
          state.phase = 'none';
          state.sub = '';
          state.speed = 0;
          emit('worm:leave', null);
        }
        return 24;
      }
      default:
        return state.speed;
    }
  }

  /**
   * Approach watchdog: true (and phase switched to 'leaving') when the distance to the
   * target has not dropped by 30 m in 8 s, or after two collisions on the way in.
   * @param {number} dt
   * @param {number} dist current distance to the target
   */
  function watchdog(dt, dist) {
    if (dist < wdBest - 30) {
      wdBest = dist;
      wdT = 0;
    } else {
      wdT += dt;
    }
    if ((wdT > 8 && dist > 60) || approachHits >= 2) {
      setPhase('leaving');
      return true;
    }
    return false;
  }

  /**
   * Choose the orbit for a circle around the target (px, pz): move the centre away from
   * nearby rock (keeping the target well inside the ring) and shrink the radius so the
   * whole ring stays clear of rock; the ring keeps 60 m on open sand.
   */
  function placeOrbit(px, pz) {
    center.x = px;
    center.z = pz;
    orbitR = 60;
    let clear = rockDistance(px, pz);
    if (clear >= 110) return;
    // Walk the centre along the rock-distance gradient, at most 30 m from the target.
    for (let k = 0; k < 6 && clear < 110; k++) {
      rockGrad(center.x, center.z);
      const gl = Math.hypot(gradX, gradZ);
      if (gl < 1e-6) break;
      const nx = center.x + (gradX / gl) * 6;
      const nz = center.z + (gradZ / gl) * 6;
      if (Math.hypot(nx - px, nz - pz) > 30) break;
      const c = rockDistance(nx, nz);
      if (c <= clear) break;
      center.x = nx;
      center.z = nz;
      clear = c;
    }
    const off = Math.hypot(center.x - px, center.z - pz);
    // Radius: clear of rock by 45 m, at least 26 m outside the target.
    orbitR = clamp(Math.max(clear - 45, off + 26), 35, 60);
  }

  /**
   * Switch phase. params: approach {side}, circle {center:{x,z}}.
   * @param {string} phase
   * @param {Record<string, any>} [params]
   */
  function setPhase(phase, params) {
    phaseT = 0;
    state.sub = '';
    if (phase === 'approach') {
      const d = Math.hypot(target.x - hx, target.z - hz);
      state.sub = d < 140 ? 'pass' : 'far';
      arrived = false;
      recallPass = !!(params && params.recall);
      passedNear = false;
      wdBest = d;
      wdT = 0;
      approachHits = 0;
      if (params && params.side) side = params.side < 0 ? -1 : 1;
    } else if (phase === 'circle') {
      const c = (params && params.center) || target;
      circleT = 0;
      placeOrbit(c.x, c.z);
      const rx = hx - center.x;
      const rz = hz - center.z;
      // Orbit in the direction the head already moves.
      orbitSign = Math.sin(state.heading) * rz - Math.cos(state.heading) * rx >= 0 ? 1 : -1;
    } else if (phase === 'leaving') {
      leaveE0 = state.emergence;
    }
    state.phase = phase;
  }

  function startRoar() {
    if (roarCool > 0) return;
    roarCool = ROAR_COOLDOWN;
    roarT = 0;
    emit('worm:roar', null);
    if (state.phase === 'breach' || state.phase === 'stunned') return;
    if (state.ridden) {
      // Never pitch anything at or behind the saddle with a rider on it: jaw, sails and a
      // small head lift only.
      if (headLiftT < 0) headLiftT = 0;
    } else if (rearT < 0) {
      rearT = 0;
      rearYaw = 0;
    }
  }

  // ---------------------------------------------------------------------------------
  // Step

  /**
   * Advance the simulation.
   * @param {number} dt seconds
   * @param {WormCmd} cmdIn rider input (ignored when not ridden)
   */
  function step(dt, cmdIn) {
    if (!state.present || dt <= 0) return;
    state.time += dt;
    sinceLanding += dt;
    landT += dt;
    roarT += dt;
    roarCool = Math.max(0, roarCool - dt);

    // 1. Phase logic.
    let cmd = cmdIn;
    let vTarget;
    const ridden = state.ridden;
    if (!ridden && state.phase !== 'stunned') {
      vTarget = runAi(dt);
      if (!state.present) return;
      cmd = cmdAi;
    } else {
      eTarget = 0.45 + 0.15 * speed01(state.speed);
      if (state.phase !== 'stunned') {
        state.vSet = clamp(state.vSet + cmd.throttle * 9 * dt, WORM.V_MIN, WORM.V_CRUISE);
      }
      vTarget = state.vSet;
    }
    if (cmd.roar) startRoar();

    // Surge.
    if (state.vigor >= 15) surgeLock = false;
    const wantSurge = ridden && state.phase === 'ridden' && cmd.surge && state.vigor > 0 && !surgeLock;
    state.surging = wantSurge;

    // Breach take-off.
    if (
      ridden &&
      cmd.breach &&
      state.phase === 'ridden' &&
      state.vigor >= 35 &&
      state.speed >= 20 &&
      sinceLanding >= 4
    ) {
      if (rkD0 - rkDrift > 60 || rockLB(hx, hz) > 60 || rockDistance(hx, hz) > 60) {
        state.vigor -= 35;
        state.phase = 'breach';
        state.breachT = 0;
        breachLanded = false;
        breachTarget = state.speed;
        state.surging = false;
        rearT = -1;
        headLiftT = -1;
        emit('worm:breach:start', null);
      }
    }
    const breaching = state.phase === 'breach';
    if (state.surging) vTarget = WORM.V_SURGE;
    if (breaching) vTarget = breachTarget;
    // A rearing animal plants itself: the column must not slide across the sand.
    if (rearT >= 0) vTarget = Math.min(vTarget, 3);

    // 2. Rock feelers.
    let steer = clamp(cmd.steer, -1, 1);
    const v = state.speed;
    const L = clamp(3 * v, 40, 150);
    const h = state.heading;
    const sweep = Math.abs(wrapAngle(h - rkH)) * L + Math.abs(L - rkLen);
    if (rkD0 - rkDrift <= ROCK_NEAR || Math.min(rkL, rkC, rkR) - rkDrift - sweep <= ROCK_NEAR) {
      // Near rock: lower bounds from the cached distance grid (map lookups once warm).
      rkD0 = rockLB(hx, hz);
      rkL = rockLB(hx + Math.sin(h + 0.45) * L, hz + Math.cos(h + 0.45) * L);
      rkC = rockLB(hx + Math.sin(h) * L, hz + Math.cos(h) * L);
      rkR = rockLB(hx + Math.sin(h - 0.45) * L, hz + Math.cos(h - 0.45) * L);
      rkH = h;
      rkLen = L;
      rkDrift = 0;
    }
    const sw = Math.abs(wrapAngle(h - rkH)) * L + Math.abs(L - rkLen);
    // The head also keeps an exact distance as a bound with its own drift; it is only
    // re-queried within 30 m of rock (where the collision and speed cap need precision),
    // at most once per step, and the ring search is short there.
    if (rkD0 - rkDrift < 30 && rkX0 - rkXDrift < 12) {
      rkX0 = rockDistance(hx, hz);
      rkXDrift = 0;
    }
    const rd0 = Math.max(rkD0 - rkDrift, rkX0 - rkXDrift);
    let rockCap = 55;
    if (state.phase !== 'stunned') {
      const rdL = rkL - rkDrift - sw;
      const rdC = rkC - rkDrift - sw;
      const rdR = rkR - rkDrift - sw;
      const w = 1 - smoothstep(15, 45, Math.min(rdC, rd0));
      if (w > 0) {
        const sg = rdL > rdR ? 1 : rdL < rdR ? -1 : lastSteerSign;
        lastSteerSign = sg;
        steer = steer + (sg - steer) * w;
      }
      rockCap = 8 + (55 - 8) * smoothstep(10, 60, rd0);
      // World edge: past edgeHalf the head is turned back toward the centre with the same
      // blend as for rock (full authority 150 m beyond the line).
      const over = Math.max(Math.abs(hx), Math.abs(hz)) - edgeHalf;
      if (over > 0) {
        const we = smoothstep(0, 150, over);
        const err = wrapAngle(Math.atan2(-hx, -hz) - h);
        const sg = err > 0 ? 1 : -1;
        steer = steer + (sg - steer) * we;
      }
      // Collision.
      if (rd0 < 5 && rd0 < prevRd0 && v > 8 && !breaching) {
        emit('worm:collide', { intensity: clamp(v / 40, 0, 1) });
        stunPrev = ridden ? 'ridden' : state.phase;
        if (stunPrev === 'approach') approachHits++;
        state.phase = 'stunned';
        state.stunT = 0;
        state.speed *= 0.15;
        state.surging = false;
        rearT = -1;
        headLiftT = -1;
      }
    }
    prevRd0 = rd0;
    if (!breaching) vTarget = Math.min(vTarget, rockCap);

    // 3. Steering.
    const pressing = Math.abs(steer) > Math.abs(steerS) && steer * steerS >= 0;
    const rate = (pressing ? 2.5 : 3.5) * dt;
    steerS += clamp(steer - steerS, -rate, rate);
    const s01 = speed01(state.speed);
    const tauYaw = 0.9 + 0.5 * s01;
    const kYaw = 1 - Math.exp(-dt / tauYaw);
    const auth = breaching ? 0.25 : 1;
    if (state.phase === 'stunned') {
      // Slew away from the rock along the (cached) distance gradient.
      rockGrad(hx, hz);
      if (Math.abs(gradX) + Math.abs(gradZ) > 1e-6) {
        const err = wrapAngle(Math.atan2(gradX, gradZ) - state.heading);
        state.yawRate = clamp(err / Math.max(dt, 1e-3), -0.9, 0.9);
      } else {
        state.yawRate = 0;
      }
      state.heading = wrapAngle(state.heading + state.yawRate * dt);
      state.speed = rd0 < 6 ? 3 : Math.max(0, state.speed - 7 * dt);
    } else {
      const yaw0 = state.yawRate;
      state.yawRate += (steerS * turnRateAt(state.speed) * auth - state.yawRate) * kYaw;
      // Trapezoid integration keeps the turn frame-rate independent.
      state.heading = wrapAngle(state.heading + 0.5 * (yaw0 + state.yawRate) * dt);

      // 4. Speed.
      const up = vTarget > state.speed;
      const tau = up ? 1.6 : 2.2;
      const aMax = state.surging ? 14 : 9;
      const want = vTarget + (state.speed - vTarget) * Math.exp(-dt / tau);
      state.speed += clamp(want - state.speed, -7 * dt, aMax * dt);
      if (state.speed < 0) state.speed = 0;
    }
    const travel = 0.5 * (v + state.speed) * dt;

    // 5. Vigor.
    if (state.surging) {
      state.vigor -= 12 * dt;
      if (state.vigor <= 0) {
        state.vigor = 0;
        surgeLock = true;
        state.surging = false;
      }
    } else if (!breaching) {
      state.vigor += 6 * dt;
    }
    state.vigor = clamp(state.vigor, 0, 100);

    // Emergence.
    let eT = eTarget;
    if (landT < 1.2) eT = 0.15;
    state.emergence += (eT - state.emergence) * (1 - Math.exp(-dt / TAU_E));

    // 6. Advance the head and lay path samples.
    const hMid = state.heading - 0.5 * state.yawRate * dt;
    const fx = Math.sin(hMid);
    const fz = Math.cos(hMid);
    const dist = travel;
    let nx = hx + fx * dist;
    let nz = hz + fz * dist;
    if (state.phase !== 'stunned' && rd0 - dist < 2.5) {
      // Never step into rock; but a step that takes the head further from rock is always
      // allowed, and a blocked head keeps a crawl so it can still turn (turn rate scales with
      // speed): halving to zero against a wall left the Waker stuck there for good.
      const rn = rockDistance(nx, nz);
      if (rn < 2 && rn <= rockDistance(hx, hz)) {
        nx = hx;
        nz = hz;
        state.speed = Math.max(Math.min(state.speed, 3), state.speed * 0.5);
      }
    }
    const moved = Math.hypot(nx - hx, nz - hz);
    rkDrift += moved;
    rkXDrift += moved;
    hx = nx;
    hz = nz;
    const bank = (state.yawRate / 0.38) * 0.14;
    let o = slot(0);
    let sdx = hx - path[o + PX];
    let sdz = hz - path[o + PZ];
    let sl = Math.hypot(sdx, sdz);
    while (sl >= STEP) {
      const k = STEP / sl;
      const x = path[o + PX] + sdx * k;
      const z = path[o + PZ] + sdz * k;
      pushSample(x, z, bank + slopeRoll(x, z, state.heading), state.emergence, state.lift);
      o = slot(0);
      sdx = hx - path[o + PX];
      sdz = hz - path[o + PZ];
      sl = Math.hypot(sdx, sdz);
    }
    frac = sl;

    // 7. Breach, stun, roar and rear timers.
    if (breaching) {
      state.breachT += dt;
      if (!breachLanded && state.breachT >= BREACH_T) {
        breachLanded = true;
        state.lift = 0;
        sinceLanding = 0;
        landT = 0;
        emit('worm:breach:land', { intensity: clamp(state.speed / 41, 0.5, 1) });
      } else if (!breachLanded) {
        state.lift = breachLift(state.breachT);
      }
      if (breachLanded && state.breachT >= BREACH_T + 0.4) {
        state.phase = 'ridden';
        state.breachT = -1;
      }
    }
    if (state.phase === 'stunned') {
      state.stunT += dt;
      if (state.stunT >= STUN_TIME) {
        state.stunT = 0;
        state.phase = ridden ? 'ridden' : stunPrev;
        phaseT = 0;
      }
    }
    if (rearT >= 0) {
      rearT += dt;
      if (rearT >= REAR_TIME) rearT = -1;
      // Lean the raised part toward the target, slowly (and at most ~45 degrees).
      const want = clamp(wrapAngle(Math.atan2(target.x - hx, target.z - hz) - state.heading), -0.8, 0.8);
      rearYaw += (want - rearYaw) * (1 - Math.exp(-dt / 1.2));
    }
    if (headLiftT >= 0) {
      headLiftT += dt;
      if (headLiftT >= HEAD_LIFT_TIME) headLiftT = -1;
    }
    state.rear = rearT >= 0 ? rearAmount(rearT) : 0;
    slither += (dt * 0.6 * state.speed) / 70;
    if (slither > 1000) slither -= 1000;

    // Jaw.
    let jawT = 0.07 + 0.02 * Math.sin(TWO_PI * 0.25 * state.time);
    if (roarT < ROAR_TIME) jawT = ROAR_JAW;
    if (state.rear > 0.2) jawT = Math.max(jawT, ROAR_JAW);
    if (state.phase === 'breach' && !breachLanded && state.breachT < BREACH_T - 0.3) jawT = 1;
    const jr = (jawT > state.jaw ? 2.2 : 3.5) * dt;
    state.jaw += clamp(jawT - state.jaw, -jr, jr);

    // 8. Nodes.
    evalNodes();
  }

  /**
   * Place the Waker with its body laid out straight behind (x, z).
   * @param {number} x
   * @param {number} z
   * @param {number} heading
   * @param {{ phase?: string, emergence?: number, speed?: number, side?: number }} [opts]
   */
  function spawn(x, z, heading, opts = {}) {
    hx = x;
    hz = z;
    state.heading = wrapAngle(heading);
    state.present = true;
    state.ridden = false;
    state.emergence = opts.emergence ?? 0.12;
    state.speed = opts.speed ?? 30;
    state.yawRate = 0;
    state.lift = 0;
    state.rear = 0;
    state.surging = false;
    state.breachT = -1;
    state.stunT = 0;
    state.jaw = 0.07;
    steerS = 0;
    rearT = -1;
    headLiftT = -1;
    rearYaw = 0;
    roarT = 99;
    prevRd0 = 1e9;
    rkDrift = 1e9;
    rkX0 = 0;
    rkXDrift = 1e9;
    side = opts.side ?? (rng() < 0.5 ? -1 : 1);
    const fx = Math.sin(heading);
    const fz = Math.cos(heading);
    newest = -1;
    count = 0;
    const back = 520;
    for (let k = back; k >= 1; k--) {
      const px = x - fx * k * STEP;
      const pz = z - fz * k * STEP;
      pushSample(px, pz, 0, state.emergence, 0);
    }
    pushSample(x, z, 0, state.emergence, 0);
    frac = 0;
    setPhase(opts.phase ?? 'approach', opts);
    evalNodes();
  }

  return {
    state,
    spine,
    step,
    spawn,
    setPhase,
    pathAt,
    pathLength,
    /**
     * Forget every cached rock distance (call when the obstacle set behind `env.rockDistance`
     * changes, e.g. once the set dressing has registered its colliders).
     */
    resetRockCache() {
      rockCells.clear();
      rkDrift = 1e9;
      rkXDrift = 1e9;
    },
    /** Set the AI target (the player) in world x, z. */
    setTarget(x, z) {
      target.x = x;
      target.z = z;
    },
    /**
     * Mark ridden or not. Mounting resets the set speed to 14 m/s.
     * @param {boolean} r
     */
    setRidden(r) {
      state.ridden = r;
      if (r) {
        rearT = -1;
        state.rear = 0;
        state.vSet = 14;
        state.phase = 'ridden';
        state.sub = '';
      } else if (state.phase === 'ridden' || state.phase === 'breach') {
        state.phase = 'idle';
        phaseT = 0;
      }
    },
    /** Start a roar (jaw, rear when slow), 3 s cooldown. */
    roar: startRoar,
    /** @param {number} n vigor to add (clamped 0..100) */
    addVigor(n) {
      state.vigor = clamp(state.vigor + n, 0, 100);
    },
    /** Remove the Waker immediately. */
    remove() {
      state.present = false;
      state.phase = 'none';
      state.sub = '';
      state.ridden = false;
      state.speed = 0;
    },
    /**
     * Call fn(type, payload) for each queued event, then clear the queue.
     * @param {(type: string, payload: any) => void} fn
     */
    drainEvents(fn) {
      for (let i = 0; i < queue.length; i++) fn(queue[i][0], queue[i][1]);
      queue.length = 0;
    },
    /** Path sample field offsets for `pathAt` output. */
    PATH_FIELDS: Object.freeze({ X: PX, Z: PZ, YSM: PYSM, SANDY: PSAND, ROLL: PROLL, E: PE, LIFT: PLIFT }),
  };
}
