/**
 * Posture layers for the Caller (docs/specs/body-realism.md items 5 and 6): weight on one
 * leg with real steps between shifts, lean into the wind, a storm brace with a shielding
 * forearm and a hand holding the cloak shut, arms swung from the shoulder by the gait phase,
 * a deeper run bob, more hip and shoulder counter-rotation, and a lean into turns.
 *
 * Everything is additive on the ground layer of riderMesh.js `computePose`, bounded and
 * continuous. Idle feet move only while lifted (a planted foot never slides): a foot steps
 * when its wanted place is more than 4 cm away and it carries no weight; the weight moves
 * only when no foot is stepping. No allocation per frame.
 * @module player/body/posture
 */

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (rate, dt) => 1 - Math.exp(-rate * dt);
const SIDES = [1, -1];

/** Hash of an integer to 0..1. */
function hash1(n) {
  const h = Math.sin(n * 91.7 + 17.3) * 43758.5453;
  return h - Math.floor(h);
}

/** Posture constants (spec item 5). */
export const POSTURE = {
  /** Idle foot places (rig space, metres; -z is forward): the loaded foot under the hip, the free one ahead and out. */
  loadedZ: 0.02,
  freeZ: -0.1,
  freeOut: 0.03,
  /** A foot steps when its wanted place is this far away, metres. */
  stepErr: 0.04,
  stepTime: 0.32,
  stepLift: 0.045,
  /** Weight shifts every 6 to 11 s. */
  shiftMin: 6,
  shiftMax: 11,
};

/**
 * Lean into the wind, radians (clamped at 0.26).
 * @param {number} storm 0..1 @param {number} strength 0..1
 */
export function windLean(storm, strength) {
  return Math.min(0.26, 0.02 + 0.22 * storm + 0.05 * strength);
}

/**
 * Arm swing (shoulder pitch, + forward) and elbow for a gait phase: driven by the phase
 * with a lead that cancels the pose smoothing's lag; forward and back amplitudes differ.
 * @param {number} phi gait phase @param {number} k 0 jog .. 1 sprint @param {number} walk 0..1 (below a jog)
 * @param {{ r: number, l: number, er: number, el: number }} out
 */
export function armSwing(phi, k, walk, out) {
  const sw = Math.cos(phi + 0.4);
  const fwd = lerp(0.45, 0.75, k) * lerp(0.6, 1, walk);
  const back = lerp(0.35, 0.5, k) * lerp(0.6, 1, walk);
  out.r = sw > 0 ? fwd * sw : back * sw;
  out.l = -sw > 0 ? fwd * -sw : back * -sw;
  const e0 = lerp(lerp(0.35, 1.0, walk), 1.5, k);
  const ea = lerp(0.25, 0.15, k) * walk;
  out.er = e0 + ea * sw;
  out.el = e0 - ea * sw;
  return out;
}

/**
 * @param {object} [opts]
 */
export function createPosture() {
  const feet = {
    1: { z: POSTURE.loadedZ, x: 0, wz: 0, wx: 0, t: -1, fz: 0, fx: 0, lift: 0 },
    [-1]: { z: POSTURE.freeZ, x: POSTURE.freeOut, wz: 0, wx: 0, t: -1, fz: 0, fx: 0, lift: 0 },
  };
  const st = {
    /** Loaded side (+1 right, -1 left) and the eased weight (-1..1) on it. */
    side: 1,
    w: 1,
    clock: 0,
    nextShift: POSTURE.shiftMin,
    nShift: 0,
    stepping: 0,
    lean: 0,
    brace: 0,
    shieldSide: 1,
    shieldHold: 0,
    lastYaw: NaN,
    yawRate: 0,
    arms: { r: 0, l: 0, er: 0, el: 0 },
  };

  /**
   * The weight on the legs for this frame (riderMesh `shiftV`): -1 all on the left, +1 all
   * on the right. Shifts every 6 to 11 s while idle; the weight follows only once no foot
   * is in the air.
   * @param {number} dt @param {boolean} idle
   */
  function weight(dt, idle) {
    st.clock += dt;
    if (idle && st.clock > st.nextShift) {
      st.side = -st.side;
      st.nShift++;
      st.nextShift = st.clock + lerp(POSTURE.shiftMin, POSTURE.shiftMax, hash1(st.nShift));
    }
    if (!st.stepping) st.w += (st.side * (idle ? 1 : 0.3) - st.w) * damp(3.2, dt);
    return st.w;
  }

  /**
   * Add the posture layers to the ground layer.
   * @param {Float32Array} L layer @param {Record<string, number>} CH channels
   * @param {number} dt @param {number} phi gait phase @param {number} speed m/s
   * @param {number} m move weight 0..1 @param {number} g gait blend 0..1 @param {number} hornW
   * @param {number} yaw root yaw @param {{ storm?: number, wind?: { strength?: number } }} world
   * @param {{ dx: number, dz: number, squallBody: number, gust: number }} wind local wind
   * @param {boolean} preview
   */
  function apply(L, CH, dt, phi, speed, m, g, hornW, yaw, world, wind, preview) {
    const idleK = 1 - m;
    const storm = clamp(world?.storm ?? 0, 0, 1);
    const strength = world?.wind?.strength ?? 0.3;
    // Wind in the body frame: fwd = (-sin yaw, -cos yaw), right = (cos yaw, -sin yaw). The
    // components of the direction the wind comes FROM.
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = Math.cos(yaw);
    const rz = -Math.sin(yaw);
    const fromF = -(wind.dx * fx + wind.dz * fz); // 1: wind in the face
    const fromR = -(wind.dx * rx + wind.dz * rz); // 1: wind from the right
    const braceT = smooth(0.3, 0.6, storm) * (1 - hornW);
    st.brace += (braceT - st.brace) * damp(2, dt);
    const B = st.brace;

    // ---- Turn: head leads, body rolls in ------------------------------------------------
    if (Number.isFinite(st.lastYaw) && dt > 0) {
      const dy = Math.atan2(Math.sin(yaw - st.lastYaw), Math.cos(yaw - st.lastYaw));
      st.yawRate += (dy / dt - st.yawRate) * damp(8, dt);
    }
    st.lastYaw = yaw;
    const yr = clamp(st.yawRate, -6, 6);
    L[CH.hdYaw] += clamp(0.12 * yr, -0.35, 0.35) * m;
    const turnRoll = clamp((0.06 * speed * yr) / 9.81 * 4, -0.2, 0.2) * m;
    L[CH.pelRoll] -= turnRoll * 0.5;
    L[CH.spRoll] -= turnRoll * 0.5;

    // ---- Standing: deeper contrapposto, idle feet that step ---------------------------
    const w = st.w;
    L[CH.pelX] += 0.021 * w * idleK;
    L[CH.pelRoll] += 0.04 * w * idleK;
    L[CH.spRoll] += -0.02 * w * idleK;
    L[CH.chRoll] += -0.015 * w * idleK;
    L[CH.hdRoll] += 0.05 * w * idleK;
    // Storm stance: wider, the windward foot ahead.
    const widen = 0.04 * B;
    const stagger = 0.08 * B * clamp(Math.abs(fromF) + 0.3, 0, 1);
    const windSide = fromR >= 0 ? 1 : -1;
    st.stepping = 0;
    for (const side of SIDES) {
      const f = feet[side];
      const loaded = 0.5 + 0.5 * side * w;
      const isLoaded = side === st.side;
      // Wanted place.
      f.wz = (isLoaded ? POSTURE.loadedZ : POSTURE.freeZ) * (1 - 0.6 * B) + (side === windSide ? -stagger : stagger * 0.5);
      f.wx = (isLoaded ? 0 : POSTURE.freeOut) + widen;
      if (m > 0.5 || preview) {
        // Moving (or a held preview): the gait owns the feet; idle starts from the wanted place.
        f.z = f.wz;
        f.x = f.wx;
        f.t = -1;
      } else if (f.t < 0) {
        const err = Math.hypot(f.wz - f.z, f.wx - f.x);
        const other = feet[-side];
        if (err > POSTURE.stepErr && side * w < 0.3 && other.t < 0) {
          f.t = 0;
          f.fz = f.z;
          f.fx = f.x;
        }
      }
      if (f.t >= 0) {
        f.t += dt / POSTURE.stepTime;
        const e = smooth(0, 1, Math.min(1, f.t));
        f.z = lerp(f.fz, f.wz, e);
        f.x = lerp(f.fx, f.wx, e);
        f.lift = POSTURE.stepLift * Math.sin(Math.PI * Math.min(1, f.t));
        if (f.t >= 1) {
          f.t = -1;
          f.lift = 0;
        } else st.stepping = 1;
      } else f.lift = 0;
      // Replace riderMesh's own idle foot terms with these.
      const oldZ = lerp(-0.055, 0.025, loaded);
      const oldX = 0.016 * (1 - loaded) * side;
      L[side > 0 ? CH.fRz : CH.fLz] += (f.z - oldZ) * idleK;
      L[side > 0 ? CH.fRx : CH.fLx] += (f.x * side - oldX) * idleK;
      L[side > 0 ? CH.fRy : CH.fLy] += f.lift * idleK;
      // The free heel is light; a stepping foot rolls.
      L[side > 0 ? CH.toeR : CH.toeL] += (-0.12 * (1 - loaded) - 0.25 * f.lift / POSTURE.stepLift) * idleK;
    }

    // ---- Gait: run bob, hips and shoulders, arms from the shoulder ---------------------
    if (m > 0.001) {
      const k = smooth(0.33, 0.96, g);
      const walk = smooth(0.0, 0.33, g);
      // Pelvis lowest at mid-stance, highest in flight: 7 to 9 cm at a jog (riderMesh adds
      // its own smaller bob in the same phase).
      L[CH.pelY] += -lerp(0.03, 0.008, k) * walk * Math.cos(2 * (phi - phaseLow)) * m;
      const fwdness = Math.cos(phi + Math.PI * 0.0);
      L[CH.pelYaw] += -lerp(0.04, 0.12, k) * fwdness * m * walk;
      L[CH.chYaw] += lerp(0.02, 0.06, k) * fwdness * m * walk;
      L[CH.pelRoll] += 0.03 * (1 - k) * Math.sin(phi) * m * walk;
      L[CH.pelX] += 0.013 * (1 - k) * Math.sin(phi) * m * walk;
      // The head stays level: counter 60% of the chest's yaw.
      L[CH.hdYaw] -= 0.6 * lerp(0.16, 0.2, k) * fwdness * m * walk;
      armSwing(phi, k, walk, st.arms);
      const sw = 1 - 0.7 * B;
      // Replace the foot-driven swing and its forward offset (the hands no longer carried in front).
      L[CH.shRp] = lerp(L[CH.shRp], st.arms.r * sw, m);
      L[CH.shLp] = lerp(L[CH.shLp], st.arms.l * sw, m);
      L[CH.elR] = lerp(L[CH.elR], st.arms.er, m);
      L[CH.elL] = lerp(L[CH.elL], st.arms.el, m);
      L[CH.shRr] += 0.04 * m;
      L[CH.shLr] += 0.04 * m;
    }

    // ---- Wind lean ------------------------------------------------------------------
    const leanT = windLean(storm, strength) * (0.75 + 0.25 * wind.gust) + 0.08 * wind.squallBody * storm;
    st.lean += (leanT - st.lean) * damp(1 / 0.6, dt);
    const lf = st.lean * fromF;
    const lr = st.lean * fromR;
    L[CH.pelZ] += -(0.04 + 0.08 * storm) * fromF * (st.lean / 0.26) * idleK;
    L[CH.pelX] += (0.04 + 0.08 * storm) * fromR * (st.lean / 0.26);
    L[CH.spPitch] += -lf * 0.35;
    L[CH.chPitch] += -lf * 0.25;
    L[CH.spRoll] += -lr * 0.35;
    L[CH.chRoll] += -lr * 0.25;

    // ---- Storm brace and shield ---------------------------------------------------------
    if (B > 0.001) {
      L[CH.pelY] += -0.05 * B;
      L[CH.spPitch] += -0.18 * B - (fromF < -0.3 ? 0.08 * B : 0);
      L[CH.chPitch] += -0.12 * B;
      L[CH.hdPitch] += -0.12 * B;
      // Head turned out of the wind when it comes from the front half.
      L[CH.hdYaw] += -0.44 * B * smooth(0.0, 0.5, fromF) * windSide;
      // The shielding forearm on the windward side (held 1.5 s before switching sides).
      st.shieldHold += dt;
      if (windSide !== st.shieldSide && st.shieldHold > 1.5) {
        st.shieldSide = windSide;
        st.shieldHold = 0;
      } else if (windSide === st.shieldSide) st.shieldHold = 0;
      const front = smooth(-0.3, 0.2, fromF);
      const mixTo = (k, v, wgt) => (L[k] += (v - L[k]) * wgt);
      for (const side of SIDES) {
        const R = side > 0;
        const shield = side === st.shieldSide ? front : 0;
        const hold = 1 - shield;
        // In this rig a positive twist turns the forearm toward the body's midline.
        // Shield: upper arm raised forward and out, forearm across the brow, elbow out at
        // head height. Hold: elbow down at the side, the hand at the breastbone holding the
        // cloak shut.
        const p = 1.9 * shield + 0.35 * hold;
        const r = 0.8 * shield - 0.05 * hold;
        const y = 1.1 * shield + 1.2 * hold;
        const e = 2.0 * shield + 1.9 * hold;
        const wgt = B;
        mixTo(R ? CH.shRp : CH.shLp, p, wgt);
        mixTo(R ? CH.shRr : CH.shLr, r, wgt);
        mixTo(R ? CH.shRy : CH.shLy, y, wgt);
        mixTo(R ? CH.elR : CH.elL, e, wgt);
        mixTo(R ? CH.wrRp : CH.wrLp, 0.25, wgt);
      }
    }
  }

  let phaseLow = 0;
  return {
    weight,
    apply,
    /** Gait phase at which the pelvis is lowest (left mid-stance). */
    setStance(stance) {
      phaseLow = Math.PI * stance;
    },
    state: st,
    feet,
  };
}

