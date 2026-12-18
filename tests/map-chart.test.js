import { describe, it, expect } from 'vitest';
import {
  CONV,
  chartPixel,
  hillShade,
  contourAlpha,
  layoutRegionLabels,
  createChartSurvey,
  createTexel,
  inkTexel,
  washOf,
} from '../src/ui/map.js';

describe('chart geometry and shading', () => {
  it('puts (0, 0) at the centre and north at the top', () => {
    const out = { u: 0, v: 0 };
    expect(chartPixel(0, 0, 1024, 6000, out)).toEqual({ u: 512, v: 512 });
    expect(chartPixel(0, -6000, 1024, 6000, out).v).toBe(0);
    expect(chartPixel(6000, 0, 1024, 6000, out).u).toBe(1024);
  });

  it('gives zero shade on flat ground', () => {
    expect(Math.abs(hillShade(0, 0))).toBeLessThan(1e-4);
  });

  it('lights north-west facing slopes and shades south-east facing ones', () => {
    // Ground rising to the south-east faces north-west.
    const nw = hillShade(0.3, 0.3);
    const se = hillShade(-0.3, -0.3);
    expect(nw).toBeGreaterThan(0);
    expect(se).toBeLessThan(0);
  });

  it('draws contours on multiples of 20 m and nothing on flat ground', () => {
    const mpp = 12000 / 1024;
    expect(contourAlpha(40, 0, 0, mpp)).toBe(0);
    const on = contourAlpha(40, 0.1, 0, mpp);
    const off = contourAlpha(50, 0.1, 0, mpp);
    expect(on).toBeGreaterThan(0.15);
    expect(off).toBe(0);
    expect(contourAlpha(100, 0.1, 0, mpp)).toBeGreaterThan(on);
  });

  it('inks still water with the water tone', () => {
    const t = createTexel();
    Object.assign(t, { r: 233, g: 220, b: 192, h: -90, level: -83, wet: 1, gx: 0.001, gz: 0, mpp: 11.7 });
    inkTexel(t);
    expect(t.b).toBeLessThan(140);
    expect(t.r).toBeLessThan(t.g);
  });

  it('knows every region wash by id or by name', () => {
    expect(washOf('kessamir', '')[3]).toBeCloseTo(0.18);
    expect(washOf('somethingElse', 'Saltglass Pan')[3]).toBeCloseTo(0.3);
    expect(washOf('?', '?')[3]).toBe(0);
  });
});

describe('layoutRegionLabels', () => {
  it('letters each region at its centroid, readable left to right', () => {
    const n = 65;
    const R = new Uint8Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) R[j * n + i] = i < 32 ? 0 : 1;
    const out = layoutRegionLabels(R, n, 6000, 2);
    expect(out).toHaveLength(2);
    expect(out[0].x).toBeLessThan(-2500);
    expect(out[1].x).toBeGreaterThan(2500);
    for (const l of out) {
      expect(Math.abs(l.z)).toBeLessThan(200);
      expect(Math.abs(l.angle)).toBeLessThanOrEqual(0.45);
    }
  });

  it('moves a label off a blocked disc', () => {
    const n = 65;
    const R = new Uint8Array(n * n);
    const out = layoutRegionLabels(R, n, 6000, 1, { x: 0, z: 0, r: 900 });
    expect(Math.hypot(out[0].x, out[0].z)).toBeGreaterThanOrEqual(900);
  });
});

describe('createChartSurvey', () => {
  // A single round hill at the origin and a pond to the east.
  const world = {
    heightAt: (x, z) => 120 * Math.exp(-(x * x + z * z) / (2 * 900 * 900)) - (Math.hypot(x - 3000, z) < 400 ? 20 : 0),
    surfaceAt: (x, z) => (Math.hypot(x - 3000, z) < 400 ? 'water' : 'sand'),
    regionAt: (x) => (x < 0 ? { id: 'erg', name: 'The Vael Erg', index: 0 } : { id: 'tharn', name: 'Tharn Hollow', index: 1 }),
  };

  it('completes in slices and shades the hill from the north-west', () => {
    const survey = createChartSurvey(world, { half: 6000, relief: 1024 });
    let slices = 0;
    let budget = 0;
    while (!survey.step(() => ++budget % 200 === 0)) slices++;
    expect(slices).toBeGreaterThan(10);
    expect(survey.progress).toBe(1);
    expect(survey.regions.map((r) => r.name)).toEqual(['The Vael Erg', 'Tharn Hollow']);
    expect(survey.waterLevel).toBeGreaterThan(-25);

    const { sheet, size, margin } = survey;
    const lum = (x, z) => {
      const u = Math.round(margin + ((x + 6000) / 12000) * 1024);
      const v = Math.round(margin + ((z + 6000) / 12000) * 1024);
      const o = (v * size + u) * 4;
      return sheet[o] + sheet[o + 1] + sheet[o + 2];
    };
    expect(lum(-700, -700)).toBeGreaterThan(lum(700, 700) + 40);
    // The pond is inked as water.
    const u = Math.round(margin + (9000 / 12000) * 1024);
    const o = (Math.round(margin + 512) * size + u) * 4;
    expect(sheet[o + 2]).toBeLessThan(150);
    expect(CONV.FOG_N).toBe(256);
  }, 60000);
});
