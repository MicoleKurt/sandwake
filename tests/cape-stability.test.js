// Hitches, tab switches, teleports, scripted yaw jumps and resyncs never explode, stretch or
// pop the cape; ten minutes of random frame times with gusts stay in bounds.
import { describe, it, expect } from 'vitest';
import { makeCape, SECTOR, lcg } from './cape-helpers.js';
import { stepCapeSim, renderAccel } from '../src/player/cape/sim.js';

/**
 * Mean acceleration allowed in the frames right after an event (hitch, tab switch, teleport,
 * yaw jump, resync), m/s^2: measured under 5 (it was 60, review round 1).
 */
const AFTER_MEAN = 8;

function frameFor(cape) {
  return {
    anchors: cape.anchors,
    capsules: Float32Array.from([0, 0.9, 0, 0, 1.4, 0, 0.14]),
    capsuleCount: 1,
    ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 },
    vel: [0, 0, 0],
    omega: [0, 0, 0],
    wind: [1, 0, 0.4],
    gravity: [0, -9.81, 0],
    sector: SECTOR,
    resync: false,
  };
}

// Links stay within 1.1 x rest in steady motion (sprint 1.08); the frames right after a
// resync or riding at 62 m/s may reach 1.15 to 1.2 at the open front corners.
/** Every-frame bounds of the ten-minute random run (measured, with a small margin). */
// Measured every frame: 1.24 on foot (a random 10 rad/s yaw spike pressing the back round the
// torso; 1.35 before the extra link pass after the wedge), 1.15 riding at 62 m/s (front corners).
const FOOT_MAX = 1.27;
const RIDE_MAX = 1.18;

function check(cape, lim = 1.15) {
  const { sim } = cape;
  const r = sim.render;
  for (const v of r) expect(Number.isFinite(v)).toBe(true);
  // Structural links within 1.1 x rest.
  const { a, b, rest, k, count } = sim.cons;
  let worst = 0;
  for (let q = 0; q < count; q++) {
    if (k[q] < 1) continue;
    const i = a[q] * 3;
    const j = b[q] * 3;
    const d = Math.hypot(sim.pos[j] - sim.pos[i], sim.pos[j + 1] - sim.pos[i + 1], sim.pos[j + 2] - sim.pos[i + 2]);
    worst = Math.max(worst, d / rest[q]);
  }
  expect(worst).toBeLessThan(lim);
  // Every particle within 1.6 m of the neckline centre.
  const c = (cape.cols >> 1) * 3;
  for (let i = 0; i < sim.n; i++) expect(Math.hypot(r[i * 3] - r[c], r[i * 3 + 1] - r[c + 1], r[i * 3 + 2] - r[c + 2])).toBeLessThan(1.6);
}

/** Worst structural link stretch (current over rest length) and where (row of its first end). */
function stretch(cape) {
  const { sim } = cape;
  const { a, b, rest, k, count } = sim.cons;
  let worst = 0;
  let at = -1;
  for (let q = 0; q < count; q++) {
    if (k[q] < 1) continue;
    const i = a[q] * 3;
    const j = b[q] * 3;
    const d = Math.hypot(sim.pos[j] - sim.pos[i], sim.pos[j + 1] - sim.pos[i + 1], sim.pos[j + 2] - sim.pos[i + 2]) / rest[q];
    if (d > worst) {
      worst = d;
      at = a[q];
    }
  }
  return { worst, row: Math.floor(at / cape.cols), col: at % cape.cols };
}

/** Run steady frames, apply one event frame, then measure the next frames. */
function event(apply, speed = 7.65) {
  const cape = makeCape();
  const f = frameFor(cape);
  f.vel[2] = -speed;
  for (let i = 0; i < 180; i++) stepCapeSim(cape.sim, 1 / 60, f);
  const p2 = Float32Array.from(cape.sim.render);
  stepCapeSim(cape.sim, 1 / 60, f);
  const p1 = Float32Array.from(cape.sim.render);
  const dt = apply(f, cape);
  stepCapeSim(cape.sim, dt, f);
  f.resync = false;
  f.vel[0] = 0; f.vel[1] = 0; f.vel[2] = -speed;
  f.omega[1] = 0;
  check(cape);
  const p0 = Float32Array.from(cape.sim.render);
  // The frame after the event.
  stepCapeSim(cape.sim, 1 / 60, f);
  const after = renderAccel(p1, p0, cape.sim.render, Math.min(dt, 0.1), 1 / 60, cape.sim.invMass);
  // Settled within 0.5 s: back to the steady motion.
  let late = 0;
  let q2 = Float32Array.from(cape.sim.render);
  let q1 = q2;
  for (let i = 0; i < 60; i++) {
    stepCapeSim(cape.sim, 1 / 60, f);
    if (i >= 30) late = Math.max(late, renderAccel(q2, q1, cape.sim.render, 1 / 60, 1 / 60, cape.sim.invMass).mean);
    q2 = q1;
    q1 = Float32Array.from(cape.sim.render);
  }
  check(cape);
  void p2;
  return { after, late };
}

describe('cape stability', () => {
  for (const dt of [0.25, 1, 5, 30]) {
    it(`a ${dt} s frame (hitch, tab switch) neither pops nor explodes`, () => {
      const { after, late } = event(() => dt);
      expect(after.mean).toBeLessThan(AFTER_MEAN);
      expect(late).toBeLessThan(15);
    });
  }

  it('a 1000 m teleport moves no cloth', () => {
    const { after, late } = event((f) => {
      // The rig drops a jump faster than 150 m/s; the solver also clamps whatever it gets.
      f.vel[2] = -1000 / (1 / 60);
      return 1 / 60;
    });
    expect(after.mean).toBeLessThan(AFTER_MEAN);
    expect(late).toBeLessThan(15);
  });

  it('a scripted 180 degree yaw jump swings the cape, never snaps it', () => {
    const { after, late } = event((f) => {
      f.omega[1] = Math.PI * 60;
      return 1 / 60;
    });
    expect(after.mean).toBeLessThan(AFTER_MEAN);
    expect(late).toBeLessThan(15);
  });

  it('resync keeps the shape and settles on the body', () => {
    const { after, late } = event((f) => {
      f.resync = true;
      return 1 / 60;
    });
    expect(after.mean).toBeLessThan(AFTER_MEAN);
    expect(late).toBeLessThan(15);
  });

  it('ten minutes of random frame times, gusts, turns and speeds stay in bounds', () => {
    const cape = makeCape();
    const f = frameFor(cape);
    const rnd = lcg(99);
    let t = 0;
    let n = 0;
    const worst = { foot: { worst: 0 }, ride: { worst: 0 } };
    while (t < 600) {
      const dt = 0.004 + rnd() * 0.116;
      t += dt;
      const phase = Math.floor(t / 20) % 4;
      f.vel[2] = -[0, 4.25, 7.65, 62][phase];
      f.omega[1] = rnd() < 0.02 ? (rnd() - 0.5) * 20 : 0;
      const g = 0.6 + 0.8 * (0.5 + 0.5 * Math.sin(t * 0.7) * Math.sin(t * 2.3));
      f.wind[0] = 3 * g;
      f.wind[2] = 1.2 * g;
      stepCapeSim(cape.sim, dt, f);
      // Every frame (review round 2: sampling every 200th frame missed a one-frame spike).
      const st = stretch(cape);
      const w = phase === 3 ? worst.ride : worst.foot;
      if (st.worst > w.worst) Object.assign(w, st, { t: +t.toFixed(2) });
      if (++n % 200 === 0) check(cape, phase === 3 ? 1.2 : 1.15);
    }
    console.log('worst stretch on foot', JSON.stringify(worst.foot), 'riding', JSON.stringify(worst.ride));
    expect(worst.foot.worst).toBeLessThan(FOOT_MAX);
    expect(worst.ride.worst).toBeLessThan(RIDE_MAX);
    check(cape, 1.2);
  });
});
