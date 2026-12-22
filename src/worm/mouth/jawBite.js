/**
 * When and how the Waker bites its jaws shut (shape: jawShut.js). It lies over the mouth-open
 * driver: that one goes on saying how far the parted mouth is open, this one says how far each jaw
 * has left that pose for the shut one, 0..1.
 *
 * - WHEN: some seconds into a calm stretch and again every 10 to 18 s, and soon after a roar;
 *   on foot only while the Caller is near its head. Never as it dives away, on arrival, in a
 *   roar, a surge or any gape, nor from the start of a breach until its whole arch has gone back into the sand: those let go of a bite at once.
 * - HOW: heavy and quick, jaw after jaw, a little past shut and back; a grinding strain while it
 *   holds; then slowly open again, every jaw at its own pace.
 *
 * Deterministic: seeded by the sim time and the number of the bite. No allocation per call.
 * @module worm/mouth/jawBite
 */

export const BITE = Object.freeze({
  /** First bite of a calm stretch, then from bite to bite, seconds. */
  FIRST: [4, 7],
  EVERY: [10, 18],
  AFTER_ROAR: 0.8,
  /** On foot: no bite with the head farther from the Caller than this, metres. */
  NEAR: 120,
  /** From shut to letting go, seconds. */
  HOLD: [1.5, 3],
  /** How long the closing itself is given before the hold counts. */
  CLOSE: 0.6,
  /** Seconds each jaw starts after the first (top, right, bottom, left), closing and opening. */
  LAG: [0.1, 0.03, 0, 0.065],
  LAG_OPEN: [0, 0.3, 0.14, 0.42],
  /** Closing spring: rate, rad/s, growing with the swing (they fall shut), and its damping. */
  W0: 5,
  W_GROW: 30,
  W_MAX: 14,
  DAMP: 0.72,
  /** Opening, rad/s, critically damped: slow and uneven; and when it has to be open now. */
  W_OPEN: [2.7, 2.1, 2.4, 1.9],
  W_LET_GO: 10,
  /** Strain while it holds: share of the way, and its rate, rad/s. */
  GRIND: 0.022,
  GRIND_W: 7,
  MAX: 1.06,
  STEP: 1 / 240,
});

const lerp = (a, b, t) => a + (b - a) * t;
const hash01 = (n) => {
  const h = Math.sin(n * 78.233 + 12.9898) * 43758.5453;
  return h - Math.floor(h);
};

export function createBiteState() {
  return { k: [0, 0, 0, 0], v: [0, 0, 0, 0], on: false, t: 99, hold: 2, wait: 5, n: 0, fired: true, urgent: false, roar: false };
}

/** Back to parted jaws (spawn, load). @param {ReturnType<typeof createBiteState>} b */
export function resetBiteState(b) {
  for (let i = 0; i < 4; i++) b.k[i] = b.v[i] = 0;
  b.on = b.urgent = b.roar = false;
  b.fired = true;
  b.t = 99;
  b.wait = 5;
  b.n = 0;
}

/**
 * Advance by dt. `calm`: nothing asks for an open mouth. Writes b.k.
 * @param {ReturnType<typeof createBiteState>} b
 * @param {{calm: boolean, roar: boolean, breachOpen: boolean, phase: string, time: number}} i
 * @param {number} dt
 * @returns {boolean} true on the frame the teeth meet
 */
export function stepBite(b, i, dt) {
  if (!(dt > 0)) return false;
  const seed = b.n * 3 + Math.floor(i.time);
  if (b.roar && !i.roar) b.wait = BITE.AFTER_ROAR;
  const calm = i.calm && i.phase !== 'leaving';
  b.roar = i.roar;
  b.t += dt;
  if (!calm) {
    if (b.on) {
      b.on = false;
      b.t = 0;
    }
    b.urgent = true;
    // Whatever opened it, the next calm stretch begins anew.
    if (!i.roar && !i.breachOpen) b.wait = Math.max(b.wait, lerp(BITE.FIRST[0], BITE.FIRST[1], hash01(seed)));
  } else {
    b.wait -= dt;
    if (b.on && b.t >= BITE.CLOSE + b.hold) {
      b.on = false;
      b.urgent = false;
      b.t = 0;
    } else if (!b.on && b.wait <= 0) {
      b.on = true;
      b.urgent = false;
      b.fired = false;
      b.t = 0;
      b.n++;
      b.hold = lerp(BITE.HOLD[0], BITE.HOLD[1], hash01(seed + 0.37));
      b.wait = lerp(BITE.EVERY[0], BITE.EVERY[1], hash01(seed + 0.71));
    }
  }
  const n = Math.max(1, Math.ceil(dt / BITE.STEP - 1e-6));
  const h = dt / n;
  for (let s = 1; s <= n; s++) {
    const t = b.t - dt + s * h;
    for (let j = 0; j < 4; j++) {
      const late = t - (b.on ? BITE.LAG[j] : b.urgent ? 0 : BITE.LAG_OPEN[j]);
      let to = b.on ? 1 - BITE.GRIND * (0.5 + 0.5 * Math.sin(BITE.GRIND_W * t + j * 1.7)) : 0;
      let w = b.on ? Math.min(BITE.W_MAX, BITE.W0 + BITE.W_GROW * Math.max(0, late)) : b.urgent ? BITE.W_LET_GO : BITE.W_OPEN[j];
      const z = b.on ? BITE.DAMP : 1;
      if (late < 0) {
        // Not its turn yet: it keeps its place.
        to = b.k[j];
        w = 14;
      }
      b.v[j] += (w * w * (to - b.k[j]) - 2 * z * w * b.v[j]) * h;
      b.k[j] += b.v[j] * h;
      if (b.k[j] > BITE.MAX) {
        b.k[j] = BITE.MAX;
        b.v[j] = Math.min(0, b.v[j]);
      } else if (b.k[j] < 0 || (!b.on && b.k[j] < 1e-4 && b.v[j] <= 0)) {
        b.k[j] = 0;
        b.v[j] = 0;
      }
    }
  }
  if (b.on && !b.fired && b.k[0] + b.k[1] + b.k[2] + b.k[3] > 3.6) {
    b.fired = true;
    return true;
  }
  return false;
}
