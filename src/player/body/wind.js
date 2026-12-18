/**
 * Local wind at the Caller (docs/specs/body-realism.md item 2): mean speed, gusts, squalls
 * in a storm, a wandering direction and a vertical part. Pure and allocation-free: the
 * cloth reads the air velocity and the posture reads the same `squall`, so cloth and body
 * answer the same gust.
 * @module player/body/wind
 */

const DEG = Math.PI / 180;

/** Hash of an integer to 0..1. */
export function hash1(n) {
  const h = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return h - Math.floor(h);
}

/** Smooth value noise in -1..1. */
export function noise1(t) {
  const i = Math.floor(t);
  const f = t - i;
  const u = f * f * (3 - 2 * f);
  return (hash1(i) * (1 - u) + hash1(i + 1) * u) * 2 - 1;
}

/**
 * Squall envelope for a time since its start: 0.2 s attack, 0.3 s hold, 1.1 s decay.
 * @param {number} s seconds since the squall began
 */
export function squallEnvelope(s) {
  if (s < 0) return 0;
  if (s < 0.2) {
    const t = s / 0.2;
    return t * t * (3 - 2 * t);
  }
  if (s < 0.5) return 1;
  if (s < 1.6) {
    const t = 1 - (s - 0.5) / 1.1;
    return t * t * (3 - 2 * t);
  }
  return 0;
}

/**
 * Mean wind speed on foot, m/s: 2 on a normal day, 16 at the height of a storm.
 * @param {number} strength world wind strength 0..1
 * @param {number} storm 0..1
 */
export function meanWind(strength, storm) {
  return 0.8 + 4 * strength + 12 * storm;
}

/** Create the local wind state. */
export function createLocalWind() {
  const s = {
    t: 0,
    /** Next squall start, and the current one's start. */
    next: 3,
    start: -10,
    n: 0,
    /** Outputs. */
    x: 0,
    y: 0,
    z: 0,
    speed: 0,
    /** Squall envelope 0..1 (the body reacts to it 0.15 s after the cloth). */
    squall: 0,
    /** Squall seen by the body (delayed 0.15 s). */
    squallBody: 0,
    /** Gust factor around 1. */
    gust: 1,
    /** Unit direction the air goes (x, z). */
    dx: 1,
    dz: 0,
  };
  /**
   * @param {number} dt
   * @param {number} strength 0..1
   * @param {number} storm 0..1
   * @param {number} dirX world wind direction x (where the air goes)
   * @param {number} dirZ world wind direction z
   */
  s.update = (dt, strength, storm, dirX, dirZ) => {
    s.t += dt;
    const t = s.t;
    const U = meanWind(strength, storm);
    const a1 = 0.25 + 0.15 * storm;
    const a2 = 0.12 + 0.2 * storm;
    s.gust = Math.max(0.2, 1 + a1 * noise1(0.31 * t) + a2 * noise1(1.3 * t + 7));
    // Squalls when the storm is up: a hashed sequence 2.5 to 6 s apart.
    if (storm > 0.3 && t >= s.next) {
      s.start = t;
      s.n++;
      s.next = t + 2.5 + 3.5 * hash1(s.n);
    }
    const e = storm > 0.3 ? squallEnvelope(t - s.start) : 0;
    s.squall = e;
    s.squallBody = storm > 0.3 ? squallEnvelope(t - s.start - 0.15) : 0;
    // Direction wobble: +-12 degrees in calm, +-25 in a storm; a squall swings it up to 18.
    const wob = (12 + 13 * storm) * DEG * noise1(0.4 * t + 3.3) + 18 * DEG * e * (hash1(s.n + 9) * 2 - 1);
    const l = Math.hypot(dirX, dirZ) || 1;
    const bx = dirX / l;
    const bz = dirZ / l;
    const c = Math.cos(wob);
    const sn = Math.sin(wob);
    s.dx = bx * c - bz * sn;
    s.dz = bx * sn + bz * c;
    const sp = U * s.gust * (1 + 0.55 * e);
    s.speed = sp;
    s.x = s.dx * sp;
    s.z = s.dz * sp;
    s.y = U * (0.06 * noise1(0.9 * t) + 0.12 * e * storm);
    return s;
  };
  return s;
}
