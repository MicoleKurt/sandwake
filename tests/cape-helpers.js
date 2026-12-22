// Shared synthetic rig for the cape tests: a cloak-like grid round a torso capsule, in the
// body's local frame (facing -z, the cloak hangs behind at +z).
import { createCapeSim, stepCapeSim, renderAccel } from '../src/player/cape/sim.js';
import { CAPE_PARAMS, capeTieRadius } from '../src/player/cloth.js';

export const SECTOR = { x: 0, z: 0, fx: 0, fz: -1, lo: Math.PI / 2 + 0.04 };

export function makeCape(cols = 19, rows = 14, P = 4, extra = {}) {
  const rest = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      // Open at the front: the neckline reaches round to 0.9 rad, the hanging cloak from 1.85.
      const a0 = r < P ? 0.9 + (1.85 - 0.9) * (r / (P - 1)) : 1.85;
      const a = a0 + (2 * Math.PI - 2 * a0) * (c / (cols - 1));
      const rad = 0.2 + 0.006 * r;
      const y = r < P ? 1.5 - 0.04 * r : 1.38 - (r - P + 1) * (0.95 / (rows - P));
      rest.push(Math.sin(a) * rad, y, -Math.cos(a) * rad);
    }
  }
  const ties = [];
  const tieR = [];
  for (let r = 0; r < Math.min(rows, P + 1); r++) for (let c = 0; c < cols; c++) {
    ties.push(r * cols + c);
    tieR.push(capeTieRadius(r, P));
  }
  const K = CAPE_PARAMS;
  const sim = createCapeSim({ cols, rows, rest, ties, tieR, corrRows: P, iters: 3, ...K, ...extra });
  const anchors = new Float32Array(ties.length * 3);
  for (let t = 0; t < ties.length; t++) anchors.set(rest.slice(ties[t] * 3, ties[t] * 3 + 3), t * 3);
  return { sim, rest: Float32Array.from(rest), ties, anchors, cols, rows, P };
}

/**
 * Drive a cape: body moving forward (-z local) at speed `v(t)`, frames from `dtOf(i)`.
 * `hook(t, frame, cape)` may change the frame (turns, stomps, colliders).
 * Returns smoothness stats over t > warm.
 */
export function drive(cape, { dtOf, v = () => 0, wind = [1, 0, 0.4], seconds = 6, warm = 2, hook = null, legs = false }) {
  const { sim, anchors } = cape;
  const caps = new Float32Array(7 * 5);
  const sph = new Float32Array(4);
  const frame = {
    anchors,
    capsules: caps,
    capsuleCount: legs ? 5 : 1,
    spheres: sph,
    sphereCount: 0,
    ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 },
    vel: [0, 0, 0],
    omega: [0, 0, 0],
    wind: [0, 0, 0],
    gravity: [0, -9.81, 0],
    sector: SECTOR,
    resync: false,
  };
  caps.set([0, 0.9, 0, 0, 1.4, 0, 0.14]);
  let t = 0;
  let i = 0;
  let p1 = null;
  let p2 = null;
  let d1 = 0;
  let sum = 0;
  let cnt = 0;
  let max = 0;
  let nan = false;
  const n = sim.n;
  while (t < seconds) {
    const dt = dtOf(i++);
    t += dt;
    const speed = v(t);
    frame.vel[0] = 0; frame.vel[1] = 0; frame.vel[2] = -speed;
    frame.omega[0] = 0; frame.omega[1] = 0; frame.omega[2] = 0;
    frame.wind[0] = wind[0]; frame.wind[1] = wind[1]; frame.wind[2] = wind[2];
    frame.resync = false;
    if (legs) {
      // Legs swinging with the gait (stride frequency grows with speed).
      const ph = t * (1.6 + 0.25 * speed) * Math.PI * 2;
      for (let s = 0; s < 2; s++) {
        const sw = Math.sin(ph + s * Math.PI) * Math.min(0.5, 0.06 * speed);
        const x = s ? 0.09 : -0.09;
        caps.set([x, 0.92, 0, x, 0.5, -sw * 0.42, 0.08], (1 + s * 2) * 7);
        caps.set([x, 0.5, -sw * 0.42, x, 0.1, -sw * 0.6, 0.07], (2 + s * 2) * 7);
      }
    }
    if (hook) hook(t, frame, cape, dt);
    stepCapeSim(sim, dt, frame);
    const r = sim.render;
    for (let k = 0; k < r.length; k++) if (!Number.isFinite(r[k])) nan = true;
    if (t > warm && p2) {
      const a = renderAccel(p2, p1, r, d1, dt, sim.invMass);
      sum += a.mean;
      cnt++;
      if (a.max > max) max = a.max;
    }
    if (!p1) {
      p1 = new Float32Array(n * 3);
      p2 = new Float32Array(n * 3);
    } else p2.set(p1);
    p1.set(r);
    d1 = dt;
  }
  return { mean: cnt ? sum / cnt : 0, max, nan };
}

/** Hem angle from vertical of the centre column (degrees), from the render. */
export function hemAngle(cape) {
  const { sim, cols, P } = cape;
  const r = sim.render;
  const h = ((sim.rows - 1) * cols + (cols >> 1)) * 3;
  const p = ((P - 1) * cols + (cols >> 1)) * 3;
  return (Math.atan2(Math.hypot(r[h] - r[p], r[h + 2] - r[p + 2]), r[p + 1] - r[h + 1]) * 180) / Math.PI;
}

export function lcg(seed = 12345) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
}
