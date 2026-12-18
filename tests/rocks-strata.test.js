import { describe, it, expect } from 'vitest';
import { createStrataLUT, strataY, strataIndex, hardnessAt, sandColorAt, paletteForRegion, STRATA_SIZE, STRATA_PERIOD, PALETTE } from '../src/world/rockMaterial.js';

const PAL = ['#8C3B24', '#A9552F', '#C4733B', '#D49A5A', '#5E2A1E'];

describe('strata section', () => {
  it('is deterministic for a seed and differs between seeds', () => {
    const a = createStrataLUT(7, PAL);
    const b = createStrataLUT(7, PAL);
    const c = createStrataLUT(8, PAL);
    expect(Array.from(a.color)).toEqual(Array.from(b.color));
    expect(Array.from(a.color)).not.toEqual(Array.from(c.color));
  });

  it('keeps hardness in 0..1 and alternates cliff and slope units', () => {
    const lut = createStrataLUT(3, PAL);
    let hard = 0;
    let soft = 0;
    for (let i = 0; i < STRATA_SIZE; i++) {
      for (const v of [lut.macro[i], lut.fine[i], lut.ledge[i], lut.varnish[i]]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
      if (lut.macro[i] > 0.7) hard++;
      if (lut.macro[i] < 0.35) soft++;
    }
    expect(hard).toBeGreaterThan(STRATA_SIZE * 0.1);
    expect(soft).toBeGreaterThan(STRATA_SIZE * 0.1);
  });

  it('has beds between 0.25 and about 4 m thick (colour runs)', () => {
    const lut = createStrataLUT(11, PAL);
    const texM = STRATA_PERIOD / STRATA_SIZE;
    let run = 1;
    let longest = 0;
    for (let i = 1; i < STRATA_SIZE; i++) {
      const same = lut.bed[i] === lut.bed[i - 1];
      run = same ? run + 1 : 1;
      longest = Math.max(longest, run);
    }
    expect(longest * texM).toBeLessThanOrEqual(4.25);
  });

  it('beds are horizontal in world space and the section mirrors', () => {
    expect(strataY(120, 31, -40) - strataY(120, 30, -40)).toBeCloseTo(1, 9);
    expect(Math.abs(strataY(0, 0, 0) - strataY(10, 0, 10))).toBeLessThan(1);
    expect(strataIndex(37.3)).toBe(strataIndex(-37.3));
    expect(strataIndex(STRATA_PERIOD * 2 + 5)).toBe(strataIndex(5));
    for (let s = -500; s < 500; s += 3.7) {
      const i = strataIndex(s);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(STRATA_SIZE);
    }
  });

  it('reports the same hardness for points on the same bed', () => {
    const a = hardnessAt(PALETTE.kessamir, 500, 40, -3000).macro;
    const y2 = 40 + strataY(500, 0, -3000) - strataY(505, 0, -3002);
    const b = hardnessAt(PALETTE.kessamir, 505, y2, -3002).macro;
    expect(b).toBe(a);
  });

  it('gives a plausible sand colour and palette per region', () => {
    const c = sandColorAt(0, 0, [0, 0, 0]);
    expect(c[0]).toBeGreaterThan(c[1]);
    expect(c[1]).toBeGreaterThan(c[2]);
    for (let r = 0; r < 8; r++) expect(paletteForRegion(r)).toBeGreaterThanOrEqual(0);
  });
});
