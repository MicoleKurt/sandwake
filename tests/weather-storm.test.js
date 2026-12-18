import { describe, it, expect } from 'vitest';
import { mulberry32 } from '../src/core/rng.js';
import {
  createStormSchedule,
  stormEnvelope,
  smootherstep,
  wallDistance,
  pushSpeed,
  STORM_TIMING,
} from '../src/world/weather.js';

const DT = 0.05;

/** Run a schedule for `seconds`, collecting events and envelope samples. */
function run(schedule, seconds, playing = true) {
  const events = [];
  const samples = [];
  let t = 0;
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    t += DT;
    const ev = schedule.update(DT, playing);
    if (ev) events.push({ ev, t });
    samples.push(schedule.storm);
  }
  return { events, samples };
}

describe('storm envelope', () => {
  it('ramps 12 s in, holds, ramps 15 s out, stays in 0..1', () => {
    expect(stormEnvelope(0, 75)).toBe(0);
    expect(stormEnvelope(6, 75)).toBeCloseTo(0.5, 5);
    expect(stormEnvelope(12, 75)).toBe(1);
    expect(stormEnvelope(40, 75)).toBe(1);
    expect(stormEnvelope(75 - 7.5, 75)).toBeCloseTo(0.5, 5);
    expect(stormEnvelope(75, 75)).toBe(0);
    for (let t = -1; t < 80; t += 0.1) {
      const v = stormEnvelope(t, 75);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('smootherstep clamps and is symmetric', () => {
    expect(smootherstep(-1)).toBe(0);
    expect(smootherstep(2)).toBe(1);
    expect(smootherstep(0.3) + smootherstep(0.7)).toBeCloseTo(1, 10);
  });
});

describe('storm scheduler', () => {
  it('first storm starts at or after 480 s and within the first-storm window', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const s = createStormSchedule(mulberry32(seed));
      const { events } = run(s, 700);
      const first = events.find((e) => e.ev === 'start');
      expect(first).toBeDefined();
      expect(first.t).toBeGreaterThanOrEqual(STORM_TIMING.FIRST_MIN);
      expect(first.t).toBeLessThanOrEqual(STORM_TIMING.FIRST_MIN + STORM_TIMING.FIRST_SPAN + DT);
    }
  });

  it('durations are 60-90 s, gaps 360-600 s, start/end alternate once per storm', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const s = createStormSchedule(mulberry32(seed * 7919));
      const { events } = run(s, 4000);
      expect(events.length).toBeGreaterThanOrEqual(8);
      for (let i = 0; i < events.length; i++) {
        expect(events[i].ev).toBe(i % 2 === 0 ? 'start' : 'end');
      }
      for (let i = 0; i + 1 < events.length; i += 2) {
        const dur = events[i + 1].t - events[i].t;
        expect(dur).toBeGreaterThanOrEqual(STORM_TIMING.DURATION_MIN - DT);
        expect(dur).toBeLessThanOrEqual(STORM_TIMING.DURATION_MIN + STORM_TIMING.DURATION_SPAN + DT);
      }
      for (let i = 1; i + 1 < events.length; i += 2) {
        const gap = events[i + 1].t - events[i].t;
        expect(gap).toBeGreaterThanOrEqual(STORM_TIMING.GAP_MIN - DT);
        expect(gap).toBeLessThanOrEqual(STORM_TIMING.GAP_MIN + STORM_TIMING.GAP_SPAN + DT);
      }
    }
  });

  it('envelope is continuous and in 0..1 across whole storms', () => {
    const s = createStormSchedule(mulberry32(42));
    const { samples } = run(s, 2500);
    let maxStep = 0;
    for (let i = 1; i < samples.length; i++) {
      expect(samples[i]).toBeGreaterThanOrEqual(0);
      expect(samples[i]).toBeLessThanOrEqual(1);
      maxStep = Math.max(maxStep, Math.abs(samples[i] - samples[i - 1]));
    }
    expect(Math.max(...samples)).toBe(1);
    // 12 s quintic ramp: the steepest step at dt 0.05 is about 1.875 * 0.05 / 12.
    expect(maxStep).toBeLessThan(0.01);
  });

  it('clock is frozen when not playing', () => {
    const s = createStormSchedule(mulberry32(3));
    const before = s.countdown;
    const { events } = run(s, 2000, false);
    expect(events).toHaveLength(0);
    expect(s.countdown).toBe(before);
    s.trigger(75);
    run(s, 1);
    expect(s.phase).toBe('storm');
    const st = s.stormTime;
    run(s, 30, false);
    expect(s.stormTime).toBe(st);
  });

  it('trigger starts at once, or after a warning that rises 0..1 while the wall closes in', () => {
    const s = createStormSchedule(mulberry32(5));
    s.trigger(70, 20);
    expect(s.update(DT, true)).toBeNull();
    expect(s.phase).toBe('warning');
    const w0 = s.warning;
    const d0 = wallDistance(s);
    run(s, 10);
    expect(s.warning).toBeGreaterThan(w0);
    expect(wallDistance(s)).toBeLessThan(d0);
    const { events } = run(s, 11);
    expect(events[0].ev).toBe('start');
    expect(s.duration).toBe(70);
    const again = createStormSchedule(mulberry32(5));
    again.trigger();
    expect(again.update(DT, true)).toBe('start');
    expect(again.duration).toBe(75);
  });

  it('hold blocks storms for the given time (finale cooldown)', () => {
    const s = createStormSchedule(mulberry32(9));
    s.trigger(75, 5);
    s.hold(STORM_TIMING.AFTER_COMPLETE);
    const { events } = run(s, STORM_TIMING.AFTER_COMPLETE - 1);
    expect(events).toHaveLength(0);
  });

  it('calm ends a running storm and reports it', () => {
    const s = createStormSchedule(mulberry32(11));
    s.trigger();
    run(s, 20);
    expect(s.calm()).toBe(true);
    expect(s.storm).toBe(0);
    expect(s.phase).toBe('calm');
    expect(s.calm()).toBe(false);
  });
});

describe('storm push', () => {
  it('pushes 1.6 m/s at full storm, a fifth of that in shelter, none when calm', () => {
    expect(pushSpeed(1, 1, false)).toBeCloseTo(1.6, 10);
    expect(pushSpeed(1, 1, true)).toBeCloseTo(0.32, 10);
    expect(pushSpeed(0, 1.5, false)).toBe(0);
    // 5 m/s walk: about 3.4 into the wind and 6.6 with it.
    expect(5 - pushSpeed(1, 1, false)).toBeCloseTo(3.4, 5);
    expect(5 + pushSpeed(1, 1, false)).toBeCloseTo(6.6, 5);
  });
});
