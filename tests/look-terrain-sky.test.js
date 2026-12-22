import { describe, it, expect } from 'vitest';
import { bakeCloudTile, cloudTexel } from '../src/world/sky/cloudBake.js';
import { hazeBeta, airColor, HAZE_STOPS } from '../src/world/sky/atmoLayers.js';
import { rangeElevation } from '../src/world/sky/farRanges.js';
import { coverForDay } from '../src/world/sky/skyLayers.js';
import { createNoise } from '../src/core/noise.js';
import { gradeFor } from '../src/fx/grade.js';

describe('look-terrain sky layers', () => {
  it('bakes a cloud tile that wraps seamlessly', () => {
    const a = new Float32Array(4);
    const b = new Float32Array(4);
    for (const v of [0.1, 0.37, 0.8]) {
      cloudTexel(0, v, 7, a);
      cloudTexel(1, v, 7, b);
      for (let c = 0; c < 4; c++) expect(a[c]).toBeCloseTo(b[c], 5);
      cloudTexel(v, 0, 7, a);
      cloudTexel(v, 1, 7, b);
      for (let c = 0; c < 4; c++) expect(a[c]).toBeCloseTo(b[c], 5);
    }
    const t = bakeCloudTile(32, 7);
    expect(t.length).toBe(32 * 32 * 4);
    let mn = 255;
    let mx = 0;
    for (let i = 0; i < t.length; i += 4) {
      mn = Math.min(mn, t[i]);
      mx = Math.max(mx, t[i]);
    }
    expect(mx - mn).toBeGreaterThan(200);
  });

  it('keeps daily cloud cover under 40%', () => {
    for (let d = 0; d < 200; d++) {
      const c = coverForDay(d);
      expect(c).toBeGreaterThanOrEqual(0.18);
      expect(c).toBeLessThanOrEqual(0.4);
    }
  });

  it('builds far ranges under 2.3 degrees with gaps', () => {
    const n = createNoise(0x7a11e5);
    for (let L = 0; L < 3; L++) {
      let empty = 0;
      for (let i = 0; i < 720; i++) {
        const e = (rangeElevation(L, (i / 720) * Math.PI * 2, n) * 180) / Math.PI;
        expect(e).toBeGreaterThanOrEqual(0);
        expect(e).toBeLessThan(2.3);
        if (e < 0.05) empty++;
      }
      expect(empty / 720).toBeGreaterThan(0.08);
      expect(empty / 720).toBeLessThan(0.6);
    }
  });

  it('ground haze follows the sun and clears in storms', () => {
    expect(hazeBeta(68, 0)).toBeCloseTo(1.2e-4, 8);
    expect(hazeBeta(5, 0)).toBeCloseTo(3.0e-4, 8);
    expect(hazeBeta(-20, 0)).toBeCloseTo(HAZE_STOPS[0][1], 8);
    expect(hazeBeta(30, 1)).toBe(0);
    const o = airColor([0.1, 0.2, 0.5], [0.4, 0.4, 0.4], { x: 0, y: 0, z: 0, w: 0 });
    expect(o.z).toBeGreaterThan(o.x);
  });

  it('grades each hour as its own (v2-terrain section 8): hard noon, soft golden, dawn not a mirrored dusk', () => {
    const g = { sat: 1, shadowTint: [1, 1, 1], highTint: [1, 1, 1], bloom: 0 };
    // Review 1: noon softened from 1.04 / 0.20 (the S-curve and saturation pushed the lit erg to
    // one dark orange, 17% under #C2A075); still the hardest hour.
    expect(gradeFor(68, 0, 0, g).contrast).toBeCloseTo(0.1, 5);
    expect(gradeFor(68, 0, 0, g).sat).toBeCloseTo(1.0, 5);
    expect(gradeFor(68, 0, 0, g).contrast).toBeGreaterThan(gradeFor(7, 0, 0, g).contrast);
    expect(gradeFor(7, 0, 0, g).contrast).toBeCloseTo(0.08, 5);
    expect(gradeFor(7, 0, 0, g).sat).toBeCloseTo(0.97, 5);
    const warmPm = gradeFor(4, 0, 0, g).highTint[0];
    const warmAm = gradeFor(4, 0, 0, g, false).highTint[0];
    expect(warmAm).toBeLessThan(warmPm);
    expect(gradeFor(-20, 1, 0, g).sat).toBeCloseTo(0.86, 5);
    expect(gradeFor(68, 0, 1, g).contrast).toBe(0);
  });
});
