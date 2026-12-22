/**
 * Rein rope model (spec v2-call-and-ride B.3). Pure, no allocation after `createRope`.
 *
 * Verlet particles in the **saddle frame** (origin on the saddle, y up the body's normal,
 * z toward the tail, x the animal's right), so both ends are nearly still whatever the
 * Waker's speed: no error and no jitter at 62 m/s. Fixed 1/120 s steps, at most 4 a frame.
 * Ends are pinned exactly (particle 0 on the hook's eye, the last on the fist). The rest
 * length follows the real eye-to-fist distance (`L = |AB| (1 + slack)`), so a rein cannot
 * stretch whatever the pose does: the Caller pays line out and takes it in through the fists.
 * @module rideRig/rope
 */

/** Fixed simulation step, seconds. */
export const ROPE_STEP = 1 / 120;
/** Most steps per frame (a long frame is clamped to 1/30 s). */
export const ROPE_MAX_STEPS = 4;
/** Rein radius plus clearance above the hide, metres. */
export const ROPE_CLEAR = 0.022 + 0.03;
/** Bending stiffness: share of the way to the neighbours' middle a particle is drawn per step. */
const BEND = 0.12;
/** Shortest and longest rein, metres. */
export const ROPE_MIN = 2.5;
export const ROPE_MAX = 9;

/**
 * @typedef {Object} Rope
 * @property {number} n
 * @property {Float32Array} x @property {Float32Array} y @property {Float32Array} z
 * @property {Float32Array} px @property {Float32Array} py @property {Float32Array} pz
 * @property {number} rest  segment rest length
 * @property {number} acc   time accumulator
 * @property {number} touching particles on the hide last step
 */

/** @param {number} n particles (>= 3) @returns {Rope} */
export function createRope(n) {
  return {
    n,
    x: new Float32Array(n),
    y: new Float32Array(n),
    z: new Float32Array(n),
    px: new Float32Array(n),
    py: new Float32Array(n),
    pz: new Float32Array(n),
    rest: 0.5,
    acc: 0,
    touching: 0,
  };
}

/**
 * Lay the rope on a straight line from A to B (or reset it there), at rest.
 * @param {Rope} r @param {{x:number,y:number,z:number}} A @param {{x:number,y:number,z:number}} B
 */
export function layRope(r, A, B) {
  const n = r.n;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    r.x[i] = r.px[i] = A.x + (B.x - A.x) * u;
    r.y[i] = r.py[i] = A.y + (B.y - A.y) * u;
    r.z[i] = r.pz[i] = A.z + (B.z - A.z) * u;
  }
  r.acc = 0;
}

/**
 * Rope length for an eye-to-fist distance and a slack fraction, clamped.
 * @param {number} d metres @param {number} slack
 */
export function ropeLength(d, slack) {
  return Math.min(ROPE_MAX, Math.max(ROPE_MIN, d * (1 + slack)));
}

/** Largest segment length over its rest length. @param {Rope} r */
export function maxStretch(r) {
  let m = 0;
  for (let i = 0; i < r.n - 1; i++) {
    const dx = r.x[i + 1] - r.x[i];
    const dy = r.y[i + 1] - r.y[i];
    const dz = r.z[i + 1] - r.z[i];
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) / r.rest;
    if (l > m) m = l;
  }
  return m;
}

function sweep(r, fwd) {
  const n = r.n;
  const L = r.rest;
  const s = fwd ? 0 : n - 2;
  const e = fwd ? n - 1 : -1;
  const d = fwd ? 1 : -1;
  for (let i = s; i !== e; i += d) {
    const j = i + 1;
    const dx = r.x[j] - r.x[i];
    const dy = r.y[j] - r.y[i];
    const dz = r.z[j] - r.z[i];
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
    const k = (l - L) / l;
    // Pinned ends take no correction.
    const wi = i === 0 ? 0 : 1;
    const wj = j === n - 1 ? 0 : 1;
    const w = wi + wj;
    if (!w) continue;
    const ci = (k * wi) / w;
    const cj = (k * wj) / w;
    r.x[i] += dx * ci;
    r.y[i] += dy * ci;
    r.z[i] += dz * ci;
    r.x[j] -= dx * cj;
    r.y[j] -= dy * cj;
    r.z[j] -= dz * cj;
  }
}

/**
 * @typedef {Object} RopeEnv
 * @property {number} ax @property {number} ay @property {number} az  acceleration on the free
 *   particles in the frame: gravity plus the frame's own acceleration reversed, m/s^2
 * @property {number} wx @property {number} wy @property {number} wz  air velocity relative to
 *   the frame (wind minus the saddle's velocity), m/s
 * @property {number} drag      air drag coefficient (0.012)
 * @property {number} flutter   0..1 share of the drag that flutters (0.15)
 * @property {number} time      seconds (flutter phase)
 * @property {number} sweeps    constraint sweeps per step (2..6)
 * @property {number} damping   Verlet damping (0.985)
 * @property {(x: number, z: number) => number} floor  hide height under a frame point
 * @property {number} kick      one-off upward velocity for the free particles this frame, m/s
 */

/**
 * Advance a rope. A and B are the pinned ends (frame coordinates), L its total length.
 * @param {Rope} r @param {number} dt
 * @param {{x:number,y:number,z:number}} A @param {{x:number,y:number,z:number}} B
 * @param {number} L @param {RopeEnv} env
 * @returns {number} steps taken
 */
export function stepRope(r, dt, A, B, L, env) {
  const n = r.n;
  r.rest = L / (n - 1);
  if (!(dt > 0)) {
    pinEnds(r, A, B);
    return 0;
  }
  r.acc += Math.min(dt, 1 / 30);
  // The ends follow the eye and the fist every frame, also on a frame with no whole step.
  pinEnds(r, A, B);
  let steps = 0;
  const h = ROPE_STEP;
  const damp = env.damping ?? 0.985;
  if (env.kick) {
    for (let i = 1; i < n - 1; i++) r.py[i] -= env.kick * h;
  }
  while (r.acc >= h && steps < ROPE_MAX_STEPS) {
    r.acc -= h;
    steps++;
    const t = env.time + steps * h;
    for (let i = 1; i < n - 1; i++) {
      const vx = (r.x[i] - r.px[i]) * damp;
      const vy = (r.y[i] - r.py[i]) * damp;
      const vz = (r.z[i] - r.pz[i]) * damp;
      // Air drag on the part of the relative wind across the rope (clamped to 50 m/s^2).
      const ti = i < n - 1 ? i + 1 : i;
      let tx = r.x[ti] - r.x[i - 1];
      let ty = r.y[ti] - r.y[i - 1];
      let tz = r.z[ti] - r.z[i - 1];
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
      tx /= tl;
      ty /= tl;
      tz /= tl;
      const rvx = env.wx - vx / h;
      const rvy = env.wy - vy / h;
      const rvz = env.wz - vz / h;
      const along = rvx * tx + rvy * ty + rvz * tz;
      const qx = rvx - along * tx;
      const qy = rvy - along * ty;
      const qz = rvz - along * tz;
      const q = Math.sqrt(qx * qx + qy * qy + qz * qz);
      let dk = env.drag * q;
      if (dk * q > 50) dk = 50 / Math.max(q, 1e-6);
      // Flutter: a little value noise per particle at 3 to 7 Hz.
      const f = 1 + env.flutter * Math.sin(t * (18.8 + 25 * ((i * 0.618) % 1)) + i * 2.1);
      const ax = env.ax + qx * dk * f;
      const ay = env.ay + qy * dk * f;
      const az = env.az + qz * dk * f;
      r.px[i] = r.x[i];
      r.py[i] = r.y[i];
      r.pz[i] = r.z[i];
      r.x[i] += vx + ax * h * h;
      r.y[i] += vy + ay * h * h;
      r.z[i] += vz + az * h * h;
    }
    pinEnds(r, A, B);
    // Braided line does not fold: each particle is drawn a little toward its neighbours' middle.
    for (let i = 1; i < n - 1; i++) {
      r.x[i] += BEND * (0.5 * (r.x[i - 1] + r.x[i + 1]) - r.x[i]);
      r.y[i] += BEND * (0.5 * (r.y[i - 1] + r.y[i + 1]) - r.y[i]);
      r.z[i] += BEND * (0.5 * (r.z[i - 1] + r.z[i + 1]) - r.z[i]);
    }
    const sweeps = env.sweeps ?? 3;
    for (let k = 0; k < sweeps; k++) sweep(r, (k & 1) === 0);
    collide(r, env);
  }
  // Guarantee pass: more sweep pairs while a segment is still long (bounded: at most 48 pairs
  // of 16 particles, well under 0.02 ms; it only runs while a segment is long).
  for (let k = 0; k < 48 && maxStretch(r) > 1.002; k++) {
    sweep(r, true);
    sweep(r, false);
    collide(r, env);
  }
  // Last resort: inextensible follow-the-leader passes (only ever shorten a long segment).
  for (let k = 0; k < 24 && maxStretch(r) > 1.009; k++) {
    follow(r, (k & 1) === 0);
    collide(r, env);
  }
  // And if a hard jolt still left a segment long: draw the rein toward its chord (the chord is
  // always within length, since L >= |AB|), which ends any stretch.
  for (let k = 0; k < 16 && maxStretch(r) > 1.009; k++) {
    const n = r.n;
    const w = k < 12 ? 0.35 : 1;
    for (let i = 1; i < n - 1; i++) {
      const u = i / (n - 1);
      r.x[i] += (r.x[0] + (r.x[n - 1] - r.x[0]) * u - r.x[i]) * w;
      r.y[i] += (r.y[0] + (r.y[n - 1] - r.y[0]) * u - r.y[i]) * w;
      r.z[i] += (r.z[0] + (r.z[n - 1] - r.z[0]) * u - r.z[i]) * w;
    }
    // The chord itself is always within length; only lift it off the hide before the end.
    if (k < 12) collide(r, env);
  }
  return steps;
}

/** Pull each free particle to within the rest length of its neighbour, from one end. */
function follow(r, fwd) {
  const n = r.n;
  const L = r.rest;
  for (let k = 1; k < n - 1; k++) {
    const i = fwd ? k : n - 1 - k;
    const j = fwd ? i - 1 : i + 1;
    const dx = r.x[i] - r.x[j];
    const dy = r.y[i] - r.y[j];
    const dz = r.z[i] - r.z[j];
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (l <= L) continue;
    const s = L / l;
    r.x[i] = r.x[j] + dx * s;
    r.y[i] = r.y[j] + dy * s;
    r.z[i] = r.z[j] + dz * s;
  }
}

function pinEnds(r, A, B) {
  const n = r.n;
  r.x[0] = r.px[0] = A.x;
  r.y[0] = r.py[0] = A.y;
  r.z[0] = r.pz[0] = A.z;
  r.x[n - 1] = r.px[n - 1] = B.x;
  r.y[n - 1] = r.py[n - 1] = B.y;
  r.z[n - 1] = r.pz[n - 1] = B.z;
}

function collide(r, env) {
  let touching = 0;
  for (let i = 1; i < r.n - 1; i++) {
    const fy = env.floor(r.x[i], r.z[i]) + ROPE_CLEAR;
    if (r.y[i] < fy) {
      r.y[i] = fy;
      if (r.py[i] < fy) r.py[i] = fy;
      // Friction: half the sideways speed is lost while touching.
      r.px[i] += (r.x[i] - r.px[i]) * 0.5;
      r.pz[i] += (r.z[i] - r.pz[i]) * 0.5;
      touching++;
    }
  }
  r.touching = touching;
}

/** Rein slack at cruise and above (near straight). */
export const CRUISE_SLACK = 0.006;
/**
 * Rein slack with the Waker slow or still. Review round 2: 0.07 (a 0.9 m catenary on 5.5 m)
 * laid the rein on the hide along the harness at 8 m/s, where it could not be followed; at
 * 0.02 it hangs in a shallow curve clear of the hide.
 */
export const STAND_SLACK = 0.02;

/**
 * Slack of one rein (fraction of extra length) for the riding situation (spec B.3 table).
 * @param {number} speed01 the Waker's speed factor (0 at 8 m/s, about 0.42 at cruise)
 * @param {number} steer -1..1, positive turns left (the A key)
 * @param {boolean} surging
 * @param {string} phase 'ride' | 'breach' (in the air)
 * @param {number} side +1 right rein, -1 left rein
 * @param {number} [load] 0..1 how much of his weight hangs on the reins (in the air)
 * @returns {number}
 */
export function lineSlack(speed01, steer, surging, phase, side, load = 0) {
  if (phase === 'breach') return 0.18 + (0.004 - 0.18) * Math.min(1, Math.max(0, load));
  if (surging) return 0.004;
  const c = Math.min(1, Math.max(0, speed01 / 0.42));
  // Cruise 0.006, not the spec's 0.02: 2 percent on a 5.5 m rein is a 0.5 m catenary, which
  // read as slack while the Caller leans back on the reins (review round 1).
  const base = STAND_SLACK + (CRUISE_SLACK - STAND_SLACK) * c * c * (3 - 2 * c);
  const a = Math.min(1, Math.abs(steer));
  if (a < 1e-3) return base;
  // Steering left (steer > 0) pulls the left rein.
  const pull = steer > 0 ? side < 0 : side > 0;
  return pull ? base + (0.003 - base) * a : base + (0.12 - base) * a;
}
