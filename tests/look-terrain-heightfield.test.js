import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { recordSites } from '../tools/look-terrain-sites.mjs';
import fixture from './fixtures/look-terrain-sites.json';

describe('look-terrain T1b: small dunes reshaped within limits', () => {
  it('moves no ground by more than 2 m anywhere on the chart', () => {
    let mx = 0;
    // 400 000 points on a jittered grid across the chart.
    const n = 632;
    const step = (2 * HF.CHART_HALF) / n;
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = -HF.CHART_HALF + (i + rnd()) * step;
        const z = -HF.CHART_HALF + (j + rnd()) * step;
        const d = Math.abs(HF.heightAt(x, z) - HF.heightAtV1(x, z));
        if (d > mx) mx = d;
      }
    }
    expect(mx).toBeLessThanOrEqual(2.0);
  }, 180000);

  it('leaves the profile of dunes of 6 m and more bit-identical', () => {
    for (const [lambda, A] of [[55, 6], [150, 9.5], [290, 16], [560, 30], [950, 70]]) {
      for (let k = 0; k <= 200; k++) {
        const u = (k / 200) * lambda;
        const [v2, v1] = HF.duneProfilePair(u, 0.78 * lambda, A, lambda);
        expect(v2).toBe(v1);
      }
    }
  });

  it('turns small dunes into swells with no slip face', () => {
    const lambda = 55;
    const xc = 0.78 * lambda;
    let maxLee = 0;
    for (let k = 0; k < 2000; k++) {
      const u = xc + (k / 2000) * (lambda - xc);
      const du = 0.05;
      const [a] = HF.duneProfilePair(u, xc, 2.0, lambda);
      const [b] = HF.duneProfilePair(u + du, xc, 2.0, lambda);
      maxLee = Math.max(maxLee, (a - b) / du);
    }
    expect(maxLee).toBeLessThan(0.36); // ~20 degrees at most (V1: 30 degrees)
  });

  it('pins the camp and the seven beacon sites', () => {
    expect(HF.BEACON_SITES.map((b) => [b.x, b.z])).toEqual([
      [3208, -3570],
      [-1636, -4085],
      [-4183, 382],
      [-2880, 3057],
      [4061, -1073],
      [24, 4200],
      [2948, 2991],
    ]);
    expect(HF.FIRST_CAMP.y).toBeCloseTo(fixture.camp[2], 3);
    expect(HF.HEIGHTFIELD_REV).toBe(2);
  });

  it('keeps every placed site where it was', () => {
    const now = recordSites();
    for (const k of Object.keys(fixture)) expect([k, now[k]]).toEqual([k, fixture[k]]);
  }, 180000);

  it('writes the I1 form data', () => {
    let crests = 0;
    for (let i = 0; i < 4000; i++) {
      const x = -2500 + (i % 80) * 13.7;
      const z = -2500 + Math.floor(i / 80) * 19.3;
      const s = HF.sampleTerrain(x, z);
      expect(s.form).toBeGreaterThanOrEqual(0);
      expect(s.relief).toBeGreaterThanOrEqual(0);
      expect(s.pot).toBeGreaterThanOrEqual(0);
      if (s.form > 6) crests++;
    }
    expect(crests).toBeGreaterThan(50);
  });
});
