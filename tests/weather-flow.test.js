import { describe, it, expect } from 'vitest';
import { mulberry32 } from '../src/core/rng.js';
import {
  createDustFlow,
  streakSpeed,
  streamerSpeed,
  moteSpeed,
  STREAK_BOX,
  MOTE_BOX,
  AIR_PERIOD,
  bakeNoise3D,
  glideToward,
  FLOCK_GLIDE,
} from '../src/fx/ambient.js';
import { createStormSchedule, dampToward, stormFogTerms, buildWallLobes, STORM_TIMING } from '../src/world/weather.js';

const DT = 1 / 60;

/** Shortest signed difference on a circle of circumference p. */
const wrapDiff = (a, b, p) => {
  let d = (a - b) % p;
  if (d > p / 2) d -= p;
  if (d < -p / 2) d += p;
  return d;
};

/** Wind that wanders and gusts the way the weather system's does (strength 0..1, unit dir). */
function windAt(t) {
  const ang = 0.5 + 0.18 * Math.sin(t * 0.004) + 0.05 * Math.sin(t * 0.05);
  const strength = Math.min(1, Math.max(0, 0.45 + 0.25 * Math.sin(t * 0.012) + 0.2 * Math.max(0, Math.sin(t * 0.7))));
  return { dx: Math.cos(ang), dz: Math.sin(ang), strength };
}

describe('wind flow phases', () => {
  for (const T of [600, 3599]) {
    it(`advance by exactly speed * dt per frame at t = ${T} s`, () => {
      const flow = createDustFlow();
      let t = 0;
      while (t < T) {
        const w = windAt(t);
        flow.step(DT, w.dx, w.dz, w.strength);
        t += DT;
      }
      for (let i = 0; i < 120; i++) {
        const w = windAt(t);
        const sx = flow.streak.x;
        const sz = flow.streak.z;
        const ax = flow.air.x;
        const mx = flow.mote.x;
        const ph = flow.streamer;
        flow.step(DT, w.dx, w.dz, w.strength);
        expect(wrapDiff(flow.streak.x, sx, 4 * STREAK_BOX)).toBeCloseTo(w.dx * streakSpeed(w.strength) * DT, 6);
        expect(wrapDiff(flow.streak.z, sz, 4 * STREAK_BOX)).toBeCloseTo(w.dz * streakSpeed(w.strength) * DT, 6);
        expect(wrapDiff(flow.air.x, ax, AIR_PERIOD)).toBeCloseTo(w.dx * streakSpeed(w.strength) * 0.8 * DT, 6);
        expect(wrapDiff(flow.mote.x, mx, 4 * MOTE_BOX)).toBeCloseTo(w.dx * moteSpeed(w.strength) * DT, 6);
        expect(flow.streamer - ph).toBeCloseTo(streamerSpeed(w.strength) * DT, 6);
        t += DT;
      }
    });
  }

  it('never moves faster than the fastest wind, whatever the history', () => {
    const flow = createDustFlow();
    let maxStep = 0;
    for (let i = 0; i < 60 * 300; i++) {
      const w = windAt(i * DT * 13.7);
      const ph = flow.streamer;
      flow.step(DT, w.dx, w.dz, w.strength);
      maxStep = Math.max(maxStep, flow.streamer - ph);
    }
    expect(maxStep).toBeLessThanOrEqual(streamerSpeed(1) * DT + 1e-9);
  });

  it('keeps position offsets bounded (wrapped) for float precision', () => {
    const flow = createDustFlow();
    for (let i = 0; i < 60 * 600; i++) flow.step(DT, 1, 0, 1);
    expect(Math.abs(flow.streak.x)).toBeLessThan(4 * STREAK_BOX);
    expect(Math.abs(flow.mote.x)).toBeLessThan(4 * MOTE_BOX);
    expect(Math.abs(flow.air.x)).toBeLessThan(AIR_PERIOD);
  });
});

describe('wind strength continuity', () => {
  /** Run storms the way the weather system does: boost from the schedule, then the damper. */
  function maxWindStep(schedule, seconds, calm = 0.4, onStep) {
    const state = { x: calm, v: 0 };
    let prev = state.x;
    let worst = 0;
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      schedule.update(DT, true);
      onStep?.(i * DT, schedule);
      const target = Math.min(1, calm + (1 - calm) * schedule.windBoost);
      const w = dampToward(state, target, DT);
      worst = Math.max(worst, Math.abs(w - prev));
      prev = w;
    }
    return worst;
  }

  it('changes by less than 0.02 per 1/60 s across natural storms, ends included', () => {
    const s = createStormSchedule(mulberry32(21));
    let ends = 0;
    let was = 'calm';
    const worst = maxWindStep(s, 2000, 0.4, (t, sc) => {
      if (was === 'storm' && sc.phase === 'calm') ends++;
      was = sc.phase;
    });
    expect(worst).toBeLessThan(0.02);
    expect(ends).toBeGreaterThanOrEqual(2);
  });

  it('stays continuous for a storm triggered with no warning, and through its end', () => {
    const s = createStormSchedule(mulberry32(3));
    s.trigger(STORM_TIMING.RAMP_IN + STORM_TIMING.RAMP_OUT + 5, 0);
    expect(maxWindStep(s, 60, 0.2)).toBeLessThan(0.02);
  });

  it('the boost itself never steps by more than 0.01 per frame', () => {
    const s = createStormSchedule(mulberry32(8));
    s.trigger(70, 20);
    let prev = 0;
    let worst = 0;
    for (let i = 0; i < 100 * 60; i++) {
      s.update(DT, true);
      worst = Math.max(worst, Math.abs(s.windBoost - prev));
      prev = s.windBoost;
    }
    expect(worst).toBeLessThan(0.01);
  });

  it('a hold during a warning lets that warning run (no snap back to calm)', () => {
    const s = createStormSchedule(mulberry32(9));
    s.trigger(75, 20);
    for (let i = 0; i < 10 * 60; i++) s.update(DT, true);
    expect(s.phase).toBe('warning');
    const w = s.warning;
    s.hold(STORM_TIMING.AFTER_COMPLETE);
    s.update(DT, true);
    expect(s.phase).toBe('warning');
    expect(s.warning).toBeGreaterThan(w);
  });
});

describe('storm fog terms', () => {
  it('adds 15% haze through the warning and nothing in calm air', () => {
    expect(stormFogTerms({ storm: 0, warning: 0, wallDist: Infinity, gust: 0.7 })).toEqual({ mul: 1, add: 0 });
    expect(stormFogTerms({ storm: 0, warning: 1, wallDist: 2000, gust: 0 }).mul).toBeCloseTo(1.15, 6);
  });

  it('thickens the air as the wall arrives, and gusts breathe visibility only in a storm', () => {
    const far = stormFogTerms({ storm: 0, warning: 0.9, wallDist: 600, gust: 0 });
    const near = stormFogTerms({ storm: 0, warning: 1, wallDist: 50, gust: 0 });
    expect(far.add).toBe(0);
    expect(near.add).toBeGreaterThan(0.01);
    const lo = stormFogTerms({ storm: 1, warning: 1, wallDist: -300, gust: -1 }).mul;
    const hi = stormFogTerms({ storm: 1, warning: 1, wallDist: -300, gust: 1 }).mul;
    expect(lo).toBeLessThan(0.7);
    expect(hi).toBeGreaterThan(1.3);
  });
});

describe('storm wall layout', () => {
  it('builds a foot, body and crown of lobes spanning the front', () => {
    const lobes = buildWallLobes(mulberry32(1));
    expect(lobes.length).toBeGreaterThan(150);
    const us = lobes.map((l) => l.u);
    expect(Math.min(...us)).toBeLessThan(-1200);
    expect(Math.max(...us)).toBeGreaterThan(1200);
    const crown = lobes.filter((l) => l.hgt === 1);
    const foot = lobes.filter((l) => l.hgt === 0);
    expect(Math.min(...crown.map((l) => l.y))).toBeGreaterThan(Math.max(...foot.map((l) => l.y)));
    for (const l of lobes) {
      expect(l.size).toBeGreaterThan(40);
      expect(l.d).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('baked noise volume', () => {
  it('tiles seamlessly and spans most of 0..255', () => {
    const n = 32;
    const v = bakeNoise3D(n, 8, 7);
    let lo = 255;
    let hi = 0;
    let seam = 0;
    let inner = 0;
    for (let z = 0; z < n; z++) {
      for (let y = 0; y < n; y++) {
        const row = (z * n + y) * n;
        seam = Math.max(seam, Math.abs(v[row + n - 1] - v[row]));
        inner = Math.max(inner, Math.abs(v[row + 1] - v[row]));
        for (let x = 0; x < n; x++) {
          lo = Math.min(lo, v[row + x]);
          hi = Math.max(hi, v[row + x]);
        }
      }
    }
    expect(seam).toBeLessThanOrEqual(inner + 1);
    expect(hi - lo).toBeGreaterThan(150);
  });
});

describe('bird flock', () => {
  it('glides toward a switched thermal at no more than FLOCK_GLIDE m/s', () => {
    const pos = { x: 0, y: 50, z: 0 };
    const targets = [
      { x: 900, y: 80, z: -300 },
      { x: -400, y: 60, z: 700 },
    ];
    let worst = 0;
    for (let i = 0; i < 60 * 120; i++) {
      const tg = targets[Math.floor(i / (60 * 45)) % 2];
      const px = pos.x;
      const py = pos.y;
      const pz = pos.z;
      glideToward(pos, tg, FLOCK_GLIDE * DT);
      worst = Math.max(worst, Math.hypot(pos.x - px, pos.y - py, pos.z - pz));
    }
    expect(worst).toBeLessThanOrEqual(FLOCK_GLIDE * DT + 1e-9);
  });
});
