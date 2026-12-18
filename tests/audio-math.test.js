import { describe, it, expect } from 'vitest';
import {
  distGain,
  airLowpass,
  soundDelay,
  panOf,
  sliderToGain,
  dbToGain,
  duckDb,
  BREACH_DUCK_DB,
  layerTargets,
  airspeed,
  hornEnv,
  hornCents,
  FIFTH_CENTS,
  fillNoise,
  fillSlowNoise,
  tanhCurve,
  buildImpulse,
  sampleCurve,
  audioBudget,
  beaconHz,
  D1,
} from '../src/audio/synths.js';
import { masterGain } from '../src/audio/audio.js';
import { mulberry32 } from '../src/core/rng.js';

const base = () => ({
  w: 0.4, a: 0, s: 0, sandy: true, windDotRight: 0, v: 0, emergence: 1, riding: false, surge: false,
  sliding: false, slideSpeed: 0, wormPresent: false, wormD: 1000, wormV: 0, ridden: false,
});

describe('positional laws', () => {
  it('distGain is 1 at 0, 0.5 at ref, monotonic', () => {
    expect(distGain(0, 50)).toBe(1);
    expect(distGain(50, 50)).toBeCloseTo(0.5, 10);
    let prev = 2;
    for (let d = 0; d < 3000; d += 25) {
      const g = distGain(d, 120, 1.5);
      expect(g).toBeLessThanOrEqual(prev);
      prev = g;
    }
  });
  it('airLowpass: 18 kHz at 0, ~660 Hz at 2 km', () => {
    expect(airLowpass(0)).toBe(18000);
    expect(airLowpass(2000)).toBeGreaterThan(600);
    expect(airLowpass(2000)).toBeLessThan(700);
    expect(airLowpass(9000)).toBe(airLowpass(2000));
  });
  it('soundDelay: 1 s at 343 m, capped at 2.5 s', () => {
    expect(soundDelay(343)).toBeCloseTo(1, 10);
    expect(soundDelay(500)).toBeCloseTo(1.4577, 3);
    expect(soundDelay(5000)).toBe(2.5);
  });
  it('panOf: positive to camera right, clamped, 0 at zero distance', () => {
    expect(panOf(10, 0, 1, 0)).toBeCloseTo(0.85);
    expect(panOf(-10, 0, 1, 0)).toBeCloseTo(-0.85);
    expect(panOf(0, 10, 1, 0)).toBeCloseTo(0);
    expect(panOf(0, 0, 1, 0)).toBe(0);
    expect(Math.abs(panOf(3, 4, 0.6, 0.8))).toBeLessThanOrEqual(0.85);
  });
});

describe('gain laws', () => {
  it('slider is perceptual, dB conversion', () => {
    expect(sliderToGain(0.5)).toBe(0.25);
    expect(dbToGain(-6)).toBeCloseTo(0.501, 3);
    expect(masterGain(1)).toBeCloseTo(0.8);
    expect(masterGain(0.5)).toBeCloseTo(0.2);
  });
  it('duck never below −9 dB; −10 only via the breach override; halved under a user track', () => {
    for (let r = 0; r <= 1; r += 0.1) for (let s = 0; s <= 1; s += 0.1) expect(duckDb(r, s)).toBeGreaterThanOrEqual(-9);
    expect(duckDb(1, 1)).toBe(-9);
    expect(duckDb(0, 0)).toBeCloseTo(0);
    expect(duckDb(0.5, 0)).toBeCloseTo(-3);
    expect(duckDb(1, 1, true)).toBe(-4.5);
    expect(BREACH_DUCK_DB).toBe(-10);
  });
  it('budgets fall back to medium', () => {
    expect(audioBudget(undefined).voiceCap).toBe(20);
    expect(audioBudget({ preset: 'low' }).convolver).toBe(false);
    expect(audioBudget({ name: 'ultra', preset: 'low' }).beaconVoices).toBe(3);
  });
});

describe('layer targets', () => {
  it('wind rises with strength; whistle only above 0.55', () => {
    const o = {};
    const i = base();
    i.w = 0.3;
    layerTargets(i, o);
    const low = { ...o };
    expect(o.whistle).toBe(0);
    i.w = 0.9;
    layerTargets(i, o);
    expect(o.body).toBeGreaterThan(low.body);
    expect(o.whooshFc).toBeGreaterThan(low.whooshFc);
    expect(o.whistle).toBeGreaterThan(0);
  });
  it('saltation only on sand/salt', () => {
    const o = {};
    const i = base();
    i.w = 0.8;
    layerTargets(i, o);
    expect(o.salt).toBeGreaterThan(0);
    i.sandy = false;
    layerTargets(i, o);
    expect(o.salt).toBe(0);
  });
  it('the Waker: sub only far away, grind grows close, silent when absent', () => {
    const o = {};
    const i = base();
    layerTargets(i, o);
    expect(o.sub).toBe(0);
    expect(o.rumble).toBe(0);
    i.wormPresent = true;
    i.wormV = 20;
    i.wormD = 1200;
    layerTargets(i, o);
    const far = { ...o };
    i.wormD = 60;
    layerTargets(i, o);
    expect(far.sub / far.grind).toBeGreaterThan(o.sub / o.grind);
    expect(o.grind).toBeGreaterThan(far.grind * 5);
    expect(o.creatureLP).toBeGreaterThan(far.creatureLP);
    expect(o.rumble).toBeLessThanOrEqual(1);
  });
  it('sub fundamental is exactly D1 at cruise (28 m/s)', () => {
    const o = {};
    layerTargets({ ...base(), wormPresent: true, wormV: 28, wormD: 10 }, o);
    expect(o.subF0).toBeCloseTo(D1, 10);
  });
  it('riding: wake hiss and roar scale with speed and emergence; surge adds 3 dB', () => {
    const o = {};
    const i = { ...base(), riding: true, v: 30, emergence: 1 };
    layerTargets(i, o);
    const slow = o.wake;
    i.v = 55;
    layerTargets(i, o);
    expect(o.wake).toBeGreaterThan(slow);
    i.surge = true;
    layerTargets(i, o);
    expect(o.wakeQ).toBe(0.4);
    i.emergence = 0;
    layerTargets(i, o);
    expect(o.roarMid).toBe(0);
  });
  it('airspeed couples wind and motion', () => {
    expect(airspeed(0, 0, 1, 0, 0)).toBe(0);
    expect(airspeed(60, 0, 1, 0, 0)).toBe(1);
    expect(airspeed(0, 0, 1, 0, 1)).toBeCloseTo(14 / 60);
    expect(airspeed(14, 0, 1, 0, 1)).toBeCloseTo(0);
  });
});

describe('envelopes and curves', () => {
  it('horn envelope: 90 ms attack, dip to 0.8 at 1.1 s, back at 1.3 s, release after 2.3 s', () => {
    expect(hornEnv(0)).toBe(0);
    expect(hornEnv(0.045)).toBeCloseTo(0.5);
    expect(hornEnv(0.5)).toBe(1);
    expect(hornEnv(1.1)).toBeCloseTo(0.8);
    expect(hornEnv(1.3)).toBeCloseTo(1);
    expect(hornEnv(2.3 + 0.25)).toBeCloseTo(Math.exp(-1));
    for (let t = 0; t < 4; t += 0.01) expect(hornEnv(t)).toBeLessThanOrEqual(1);
  });
  it('horn pitch: scoop −70 → +12 → 0, then a just fifth', () => {
    expect(hornCents(0)).toBe(-70);
    expect(hornCents(0.12)).toBeCloseTo(12);
    expect(hornCents(0.5)).toBe(0);
    expect(hornCents(2)).toBeCloseTo(FIFTH_CENTS);
    expect(FIFTH_CENTS).toBeCloseTo(701.955, 2);
  });
  it('sampleCurve samples endpoints', () => {
    const c = sampleCurve((t) => t, 2, 5, 10, 1);
    expect(Array.from(c)).toEqual([1, 6, 11, 16, 21]);
  });
  it('soft clip curve is odd, monotonic and normalised', () => {
    const c = tanhCurve(1.5, 1025);
    expect(c[0]).toBeCloseTo(-1);
    expect(c[1024]).toBeCloseTo(1);
    expect(c[512]).toBeCloseTo(0);
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThan(c[i - 1]);
  });
});

describe('noise and impulses', () => {
  it('noise loops without a click and stays bounded', () => {
    for (const kind of ['white', 'pink', 'brown']) {
      const out = new Float32Array(48000);
      fillNoise(kind, out, mulberry32(7), 2400);
      let pk = 0;
      let maxStep = 0;
      for (let i = 0; i < out.length; i++) {
        pk = Math.max(pk, Math.abs(out[i]));
        if (i) maxStep = Math.max(maxStep, Math.abs(out[i] - out[i - 1]));
      }
      expect(pk).toBeLessThan(2);
      expect(pk).toBeGreaterThan(0.05);
      // The wrap-around step is no larger than an ordinary step.
      expect(Math.abs(out[0] - out[out.length - 1])).toBeLessThanOrEqual(maxStep + 1e-6);
    }
  });
  it('slow modulation noise has unit RMS', () => {
    const out = new Float32Array(48000 * 4);
    fillSlowNoise(out, 48000, 10, mulberry32(3));
    let s = 0;
    for (const x of out) s += x * x;
    expect(Math.sqrt(s / out.length)).toBeCloseTo(1, 1);
  });
  it('impulse responses decay and the open desert one is sparse echoes', () => {
    const sr = 8000;
    const energy = (a, t0, t1) => {
      let e = 0;
      for (let i = Math.floor(t0 * sr); i < Math.floor(t1 * sr); i++) e += a[i] * a[i];
      return e;
    };
    const [ol] = buildImpulse('open', sr, mulberry32(1));
    expect(energy(ol, 0.19, 0.26)).toBeGreaterThan(energy(ol, 0.3, 0.37) * 20);
    expect(energy(ol, 0.19, 0.26)).toBeGreaterThan(energy(ol, 1.88, 1.95));
    const [ll] = buildImpulse('long', sr, mulberry32(1));
    expect(ll.length).toBe(Math.round(2.6 * sr));
    expect(energy(ll, 0, 0.5)).toBeGreaterThan(energy(ll, 2, 2.5) * 50);
  });
});

describe('beacons', () => {
  it('beacon table forms the chord 4:9:10:11:6:13:14 in site order', () => {
    const names = ['Low Hum', 'Quiet Tooth', 'Salt Bell', 'Rib Lantern', 'Ash Choir', 'Narrow Voice', 'Ember Reed'];
    expect(names.map((n, i) => beaconHz(n, i))).toEqual([4, 9, 10, 11, 6, 13, 14].map((n) => 36.708 * n));
    expect(beaconHz(undefined, 4)).toBeCloseTo(36.708 * 6);
  });
});
