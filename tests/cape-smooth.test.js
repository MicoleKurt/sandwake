// The smoothness metric (docs/notes/v2-cape.md section 3) on the cape solver's render:
// body-relative acceleration of the free particles between rendered frames.
import { describe, it, expect } from 'vitest';
import { makeCape, drive, lcg } from './cape-helpers.js';
import { stepCapeSim } from '../src/player/cape/sim.js';

const steady = () => 1 / 60;
const rates = {
  'jitter +-3 ms': (rnd) => () => 1 / 60 + (rnd() - 0.5) * 0.006,
  '144 Hz': () => () => 1 / 144,
  '30 Hz': () => () => 1 / 30,
  '24 Hz': () => () => 1 / 24,
};

describe('cape smoothness', () => {
  it('idle is still at every frame rate', () => {
    for (const d of [steady, () => 1 / 144, () => 1 / 24]) {
      const s = drive(makeCape(), { dtOf: d, legs: true });
      expect(s.nan).toBe(false);
      expect(s.mean).toBeLessThan(0.5);
    }
  });

  // Bounds near the measured values (review round 1 tightened them from 15 / 25 mean and 400 /
  // 650 max): sprint 1.9 mean, max 48 (107 at 144 Hz); ride 62 m/s 15.9 mean, max 236 (566 at
  // 144 Hz, where a leg contact spans a 7 ms frame).
  for (const [label, speed, meanCap, maxCap, max144] of [['sprint 7.65 m/s', 7.65, 4, 120, 250], ['ride 62 m/s', 62, 21, 330, 800]]) {
    it(`${label}: frame pacing does not change the motion`, () => {
      const base = drive(makeCape(), { dtOf: steady, v: () => speed, legs: true });
      expect(base.mean).toBeLessThan(meanCap);
      expect(base.max).toBeLessThan(maxCap);
      for (const [name, mk] of Object.entries(rates)) {
        const s = drive(makeCape(), { dtOf: mk(lcg(7)), v: () => speed, legs: true });
        expect(s.nan, name).toBe(false);
        expect(s.mean, name).toBeLessThan(Math.max(1.5 * base.mean, 1));
        // Leg contacts are impulses: a shorter frame shows them as a larger acceleration.
        expect(s.max, name).toBeLessThan(name === '144 Hz' ? max144 : maxCap);
      }
    });
  }

  it('a 250 ms hitch every 2 s does not pop the cloth', () => {
    const base = drive(makeCape(), { dtOf: steady, v: () => 7.65, legs: true });
    const s = drive(makeCape(), { dtOf: (i) => (i % 120 === 119 ? 0.25 : 1 / 60), v: () => 7.65, legs: true });
    expect(s.mean).toBeLessThan(1.5 * base.mean);
    expect(s.max).toBeLessThan(120);
    const r = drive(makeCape(), { dtOf: (i) => (i % 120 === 119 ? 0.25 : 1 / 60), v: () => 62, legs: true });
    expect(r.mean).toBeLessThan(25);
  });

  it('sharp turn reversals (the yaw rate flips every 0.4 s) stay bounded', () => {
    // A sprint zig-zag: the turn rate flips sign within one frame, the hardest case a body
    // gives (measured at 8 rad/s: mean 51, max 428; 952 at 144 Hz; it was 77 / 932 / 2184
    // before the turn rate reached the cloth through a 60 ms low-pass).
    for (const [w, dt, mean, max] of [[4, 1 / 60, 40, 450], [8, 1 / 60, 70, 600], [8, 1 / 144, 70, 1300]]) {
      const s = drive(makeCape(), {
        dtOf: () => dt,
        v: () => 7.65,
        legs: true,
        hook: (t, f) => {
          f.omega[1] = (Math.floor(t / 0.4) % 2 ? -1 : 1) * w;
        },
      });
      expect(s.nan).toBe(false);
      expect(s.mean, `${w} rad/s`).toBeLessThan(mean);
      expect(s.max, `${w} rad/s at ${Math.round(1 / dt)} Hz`).toBeLessThan(max);
    }
  });

  it('the neckline sits on the current frame anchors at every rate (no lag)', () => {
    for (const dt of [1 / 144, 1 / 60, 1 / 24]) {
      const cape = makeCape();
      const { sim, anchors, cols } = cape;
      let t = 0;
      const f = { anchors, vel: [0, 0, -7.65], omega: [0, 0, 0], wind: [0, 0, 0], gravity: [0, -9.81, 0] };
      for (let i = 0; i < 200; i++) {
        t += dt;
        // Anchors bob with the stride.
        for (let c = 0; c < cols; c++) anchors[c * 3 + 1] = cape.rest[c * 3 + 1] + 0.03 * Math.sin(t * 12);
        stepCapeSim(sim, dt, f);
        for (let c = 0; c < cols; c++) expect(Math.abs(sim.render[c * 3 + 1] - anchors[c * 3 + 1])).toBeLessThan(1e-6);
      }
    }
  });
});
