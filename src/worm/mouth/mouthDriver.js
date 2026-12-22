/**
 * Mouth-open driver (docs/notes/v2-mouth.md, section 6): what the Waker's mouth wants to do
 * this frame (`mouthTarget`) and how it gets there (`stepMouth`, a critically damped spring
 * that never overshoots). The simulation calls both from its jaw block and writes the value
 * to `state.jaw` (0..1; at or below MOUTH_DEAD the jaws are at rest,
 * parted). Biting them shut is a layer of its own over this value: jawBite.js.
 *
 * Pure: no imports from the game, no allocation per call. The state object carries the
 * spring and the few timers (near-Caller opening, the gape at rest).
 * @module worm/mouth/mouthDriver
 */

/** Targets and timings. */
export const MOUTH = Object.freeze({
  /** Cruise, ridden, far approach, leaving: the parted maw at rest, breathing a little. */
  CRUISE: 0.15,
  CRUISE_WOBBLE: 0.03,
  /** Called, on the pass: parted as it goes by. */
  PASS: 0.6,
  PASS_DIST: 260,
  PASS_EMERGE: 0.3,
  /** Roar while ridden (the rider sits behind the head); unridden arrival roar with the rear. */
  ROAR_RIDDEN: 0.69,
  ROAR: 1,
  /** Surfacing near the Caller: within NEAR_DIST, facing them within 60 degrees. */
  NEAR: 0.8,
  NEAR_DIST: 120,
  NEAR_COS: 0.5,
  NEAR_EMERGE: 0.45,
  NEAR_HOLD: 4,
  NEAR_COOL: 12,
  /** Idle and slow: a slow wide gape now and then. */
  REST: 0.75,
  REST_HOLD: 3,
  REST_EVERY: [25, 40],
  REST_SPEED: 3,
  /** Breach (launch until 0.3 s before landing) and stun. */
  BREACH: 1,
  STUN: 0.3,
  /** Reared more than this it never bites its jaws shut. */
  BITE_REAR: 0.05,
  /** Spring rates, rad/s: opening about 0.65 s to 95%, closing about 1 s. */
  W_OPEN: 7,
  W_CLOSE: 4.5,
});

/**
 * @typedef {Object} MouthInputs
 * @property {string} phase   sim phase ('approach', 'circle', 'idle', 'ridden', 'breach', ...)
 * @property {string} sub     approach sub-phase ('far' | 'pass')
 * @property {boolean} ridden
 * @property {number} rear    rear amount 0..1
 * @property {boolean} roar   a roar is sounding
 * @property {boolean} breachOpen  breaching, before 0.3 s ahead of landing
 * @property {number} dist    head to Caller, metres (horizontal)
 * @property {number} facing  cos of the angle between the heading and the Caller
 * @property {number} emergence
 * @property {number} speed   m/s
 * @property {number} time    seconds (wobble phase)
 * @property {boolean} [surging]
 * @property {boolean} [raised]  part of the body behind the head stands clear of the sand (a breach's arch)
 */

/** Fresh driver state (spring value and velocity, timers). */
export function createMouthState() {
  return { calm: false, value: MOUTH.CRUISE, vel: 0, nearT: 0, nearCool: 0, wasNear: false, lastE: 0, restT: 0, restWait: 30, restN: 0 };
}

/** Reset a driver state in place (spawn). @param {ReturnType<typeof createMouthState>} m */
export function resetMouthState(m) {
  m.value = MOUTH.CRUISE;
  m.calm = false;
  m.vel = 0;
  m.nearT = 0;
  m.nearCool = 0;
  m.wasNear = false;
  m.lastE = 0;
  m.restT = 0;
  m.restWait = 30;
  m.restN = 0;
}

/** Deterministic 0..1 from an integer (the rest gape's interval). */
function hash01(n) {
  const h = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return h - Math.floor(h);
}

/**
 * Mouth target for this frame; advances the driver's timers by dt.
 * @param {ReturnType<typeof createMouthState>} m
 * @param {MouthInputs} i
 * @param {number} dt
 * @returns {number} 0..1
 */
export function mouthTarget(m, i, dt) {
  const cruise = MOUTH.CRUISE + MOUTH.CRUISE_WOBBLE * Math.sin(2 * Math.PI * 0.25 * i.time);
  // Near the Caller: in the ring (or the pass), surfaced, close and facing them.
  m.nearCool = Math.max(0, m.nearCool - dt);
  m.nearT = Math.max(0, m.nearT - dt);
  const ring = i.phase === 'circle' || i.phase === 'idle' || (i.phase === 'approach' && i.sub === 'pass');
  const near = !i.ridden && ring && i.dist < MOUTH.NEAR_DIST && i.facing > MOUTH.NEAR_COS && i.emergence > MOUTH.NEAR_EMERGE;
  const surfacing = i.emergence >= MOUTH.NEAR_EMERGE && m.lastE < MOUTH.NEAR_EMERGE;
  if (near && (!m.wasNear || surfacing) && m.nearCool <= 0) {
    m.nearT = MOUTH.NEAR_HOLD;
    m.nearCool = MOUTH.NEAR_COOL;
  }
  m.wasNear = near;
  m.lastE = i.emergence;
  // At rest: a slow gape every REST_EVERY seconds.
  let rest = false;
  if (!i.ridden && i.phase === 'idle' && i.speed < MOUTH.REST_SPEED) {
    m.restT += dt;
    if (m.restT >= m.restWait) {
      rest = m.restT < m.restWait + MOUTH.REST_HOLD;
      if (!rest) {
        m.restT = 0;
        m.restN++;
        m.restWait = MOUTH.REST_EVERY[0] + (MOUTH.REST_EVERY[1] - MOUTH.REST_EVERY[0]) * hash01(m.restN);
      }
    }
  } else {
    m.restT = 0;
  }
  m.calm = false;
  if (i.breachOpen) return MOUTH.BREACH;
  if (i.phase === 'stunned') return MOUTH.STUN;
  if (i.ridden) {
    if (i.roar) return MOUTH.ROAR_RIDDEN;
  } else if (i.rear > 0.2 || i.roar) {
    return MOUTH.ROAR;
  }
  if (m.nearT > 0) return MOUTH.NEAR;
  if (rest) return MOUTH.REST;
  if (!i.ridden && i.phase === 'approach' && i.sub === 'pass' && i.dist < MOUTH.PASS_DIST && i.emergence > MOUTH.PASS_EMERGE) return MOUTH.PASS;
  // Nothing wants it open: now it may bite its jaws shut (jawBite.js). Not on its way to the Caller.
  // Nor with its head or the body behind it raised, ridden or not: a shut head on an upright neck is the one outline to avoid.
  m.calm = !i.surging && !i.raised && !(i.rear > MOUTH.BITE_REAR) && i.phase !== 'approach' && i.phase !== 'none';
  return cruise;
}

/**
 * Advance the mouth spring toward `target`: critically damped (exact step, stable at any
 * dt), faster opening than closing, clamped to 0..1 and never past the target.
 * @param {{value: number, vel: number}} m
 * @param {number} target
 * @param {number} dt
 * @returns {number} the new value
 */
export function stepMouth(m, target, dt) {
  if (!(dt > 0)) return m.value;
  const w = target > m.value ? MOUTH.W_OPEN : MOUTH.W_CLOSE;
  const e0 = m.value - target;
  const v0 = m.vel;
  const k = Math.exp(-w * dt);
  const c = v0 + w * e0;
  let e = (e0 + c * dt) * k;
  let v = (v0 - w * c * dt) * k;
  // No overshoot: crossing the target lands on it.
  if (e0 !== 0 && Math.sign(e) !== Math.sign(e0) && e !== 0) {
    e = 0;
    v = 0;
  }
  let x = target + e;
  if (x < 0) {
    x = 0;
    v = Math.max(0, v);
  } else if (x > 1) {
    x = 1;
    v = Math.min(0, v);
  }
  m.value = x;
  m.vel = v;
  return x;
}
