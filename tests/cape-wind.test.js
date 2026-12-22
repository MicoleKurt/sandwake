// Air over the cape: how far the hem lifts at each speed, the gust field's swell, and no
// buzz (the sine flutter is gone; turbulence is band-limited).
import { describe, it, expect } from 'vitest';
import { makeCape, drive, hemAngle } from './cape-helpers.js';
import { createCapeWind, updateCapeWind, gustFactor } from '../src/player/cape/wind.js';

const breeze = [1.0, 0, 0.4];

describe('cape wind', () => {
  for (const [label, v, lo, hi] of [
    ['idle in a breeze', 0, 2, 8],
    ['walk', 4.25, 10, 20],
    // A heavier cloth since review round 2: about 35 degrees on the real rider (tests/cape-run.test.js),
    // a little less on this synthetic rig, whose body casts no lee.
    ['sprint', 7.65, 24, 45],
    ['ride 62 m/s', 62, 55, 80],
  ]) {
    it(`${label}: hem ${lo} to ${hi} degrees from vertical`, () => {
      const cape = makeCape();
      let sum = 0;
      let n = 0;
      drive(cape, {
        dtOf: () => 1 / 60,
        v: () => v,
        wind: breeze,
        seconds: 5,
        hook: (t) => {
          if (t > 3) {
            sum += hemAngle(cape);
            n++;
          }
        },
      });
      const mean = sum / n;
      expect(mean).toBeGreaterThan(lo);
      expect(mean).toBeLessThan(hi);
    });
  }

  it('the gust field reaches the cloth low-passed (weather.js factor 0.6 + 0.8 gust)', () => {
    expect(gustFactor(0)).toBeCloseTo(0.6, 6);
    expect(gustFactor(1)).toBeCloseTo(1.4, 6);
    const s = createCapeWind();
    const world = { wind: { strength: 0.5, gust: 0.2, dir: { x: 1, y: 0 } }, storm: 0 };
    updateCapeWind(s, 1 / 60, world, false, { x: 0, y: 0, z: 0 });
    const a = s.speed;
    world.wind.gust = 0.9;
    updateCapeWind(s, 1 / 60, world, false, { x: 0, y: 0, z: 0 });
    const b = s.speed;
    // One frame later it has moved, but not all the way (6 Hz low-pass).
    expect(b).toBeGreaterThan(a);
    expect(b).toBeLessThan(a * (gustFactor(0.9) / gustFactor(0.2)));
    for (let i = 0; i < 30; i++) updateCapeWind(s, 1 / 60, world, false, { x: 0, y: 0, z: 0 });
    expect(s.speed / a).toBeCloseTo(gustFactor(0.9) / gustFactor(0.2), 3);
  });

  it('a gust step lifts the hem within 0.6 s without overshooting by 20 %', () => {
    const cape = makeCape();
    const series = [];
    drive(cape, {
      dtOf: () => 1 / 60,
      v: () => 0,
      seconds: 6,
      hook: (t, f) => {
        // Wind from behind the body (+z), 4 m/s at gust 0.2 then 0.9.
        const g = t < 3 ? 0.2 : 0.9;
        f.wind[0] = 0;
        f.wind[2] = 5 * gustFactor(g);
        series.push([t, hemAngle(cape)]);
      },
    });
    const before = series.filter(([t]) => t > 2.5 && t < 3).reduce((a, [, x]) => a + x, 0) / series.filter(([t]) => t > 2.5 && t < 3).length;
    const after = series.filter(([t]) => t > 5).reduce((a, [, x]) => a + x, 0) / series.filter(([t]) => t > 5).length;
    expect(after).toBeGreaterThan(before + 3);
    const at = series.find(([t]) => t > 3.6)[1];
    expect(at - before).toBeGreaterThan(0.6 * (after - before));
    const peak = Math.max(...series.filter(([t]) => t > 3).map(([, x]) => x));
    expect(peak - before).toBeLessThan(1.2 * (after - before) + 4);
  });

  it('no buzz: little of the hem motion is above 8 Hz', () => {
    const cape = makeCape();
    const xs = [];
    drive(cape, {
      dtOf: () => 1 / 60,
      v: () => 7.65,
      seconds: 8,
      hook: (t) => {
        if (t > 2) xs.push(cape.sim.render[((cape.sim.rows - 1) * cape.cols + (cape.cols >> 1)) * 3 + 2]);
      },
    });
    const N = xs.length;
    const mean = xs.reduce((a, b) => a + b, 0) / N;
    let lo = 0;
    let hi = 0;
    for (let k = 1; k < N / 2; k++) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < N; i++) {
        re += (xs[i] - mean) * Math.cos((2 * Math.PI * k * i) / N);
        im -= (xs[i] - mean) * Math.sin((2 * Math.PI * k * i) / N);
      }
      const p = re * re + im * im;
      if ((k * 60) / N > 8) hi += p;
      else lo += p;
    }
    expect(hi / (lo + hi)).toBeLessThan(0.1);
  });

  it('a following wind makes the side edges and hem flutter (not a still sheet)', () => {
    // Review round 1: a 16 m/s tail wind held the hem still to 1 cm (mean 0.1 m/s^2). The wake
    // round the body now drives the free edges: the edge near the hem moves several cm and
    // the cloth keeps a gentle, bounded motion.
    for (const speed of [8, 16]) {
      const cape = makeCape();
      let lo = Infinity;
      let hi = -Infinity;
      const s = drive(cape, {
        dtOf: () => 1 / 60,
        wind: [0, 0, -speed],
        seconds: 6,
        warm: 3,
        legs: true,
        hook: (t) => {
          if (t < 3) return;
          const k = ((cape.sim.rows - 1) * cape.cols + 1) * 3;
          lo = Math.min(lo, cape.sim.render[k]);
          hi = Math.max(hi, cape.sim.render[k]);
        },
      });
      expect(s.nan).toBe(false);
      expect(hi - lo, `edge travel at ${speed} m/s`).toBeGreaterThan(0.03);
      expect(s.mean).toBeGreaterThan(0.8);
      expect(s.mean).toBeLessThan(6);
      expect(s.max).toBeLessThan(150);
    }
  });
});
