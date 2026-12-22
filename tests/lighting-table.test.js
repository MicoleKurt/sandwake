import { describe, it, expect } from 'vitest';
import {
  STOPS,
  sunDirection,
  evaluateLight,
  createLightState,
  hexToLinear,
  srgbToLinear,
  luminance,
  KEY_SWAP_ELEV,
  EXPOSURE_TRIM,
} from '../src/world/lightTable.js';

const deg = (y) => (Math.asin(y) * 180) / Math.PI;

describe('sun path', () => {
  it('rises in the east, peaks at 55 deg due south at noon, sets in the west', () => {
    const d = { x: 0, y: 0, z: 0 };
    sunDirection(0.25, d);
    expect(d.x).toBeCloseTo(1, 5);
    expect(d.y).toBeCloseTo(0, 5);
    sunDirection(0.5, d);
    expect(deg(d.y)).toBeCloseTo(55, 0);
    expect(d.z).toBeGreaterThan(0); // south = +z
    expect(Math.abs(d.x)).toBeLessThan(1e-9);
    sunDirection(0.75, d);
    expect(d.x).toBeCloseTo(-1, 5);
    sunDirection(0.0, d);
    expect(d.y).toBeLessThan(-0.8);
  });

  it('returns unit vectors', () => {
    const d = { x: 0, y: 0, z: 0 };
    for (let t = 0; t < 1; t += 0.037) {
      sunDirection(t, d);
      expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 9);
    }
  });
});

describe('colour helpers', () => {
  it('linearises sRGB like three.js', () => {
    expect(srgbToLinear(0)).toBe(0);
    expect(srgbToLinear(1)).toBeCloseTo(1, 9);
    expect(srgbToLinear(0.5)).toBeCloseTo(0.214, 3);
    const c = hexToLinear(0xff8000);
    expect(c[0]).toBeCloseTo(1, 9);
    expect(c[1]).toBeCloseTo(0.2159, 3);
    expect(c[2]).toBe(0);
  });
});

describe('light table', () => {
  const L = createLightState();

  it('uses the v2-light exposure stops exactly, with no global trim', () => {
    // docs/notes/v2-light.md step 2, retuned in section 9 (replaces bible Table 1A: these go with the film curve). A
    // trim would shift every material authored to the table.
    const TABLE = { night: 2.9, dusk: 2.9, dawn: 2.3, golden: 2.0, morning: 1.55, noon: 1.26 };
    expect(EXPOSURE_TRIM).toBe(1);
    expect(STOPS.map((s) => s.name).sort()).toEqual(Object.keys(TABLE).sort());
    for (const s of STOPS) {
      expect(s.exposure).toBe(TABLE[s.name]);
      evaluateLight(s.elev, 0, 0, L);
      expect(L.exposure).toBeCloseTo(TABLE[s.name], 9);
    }
  });

  it('hits every stop exactly (key E, sky E, exposure)', () => {
    for (const s of STOPS) {
      evaluateLight(s.elev, 0, 0, L);
      expect(L.skyE).toBeCloseTo(s.skyE, 6);
      expect(L.exposure).toBeCloseTo(s.exposure * EXPOSURE_TRIM, 6);
      if (s.name !== 'night') {
        expect(L.keyIsSun).toBe(true);
        expect(L.keyE).toBeCloseTo(s.keyE, 6);
      } else {
        expect(L.keyIsSun).toBe(false);
        expect(L.keyE).toBeCloseTo(s.keyE, 6);
      }
    }
  });

  it('drives the key light through zero where sun and ring-light swap', () => {
    evaluateLight(KEY_SWAP_ELEV + 1e-6, 0, 0, L);
    expect(L.keyE).toBeLessThan(1e-3);
    expect(L.keyIsSun).toBe(true);
    evaluateLight(KEY_SWAP_ELEV - 1e-6, 0, 0, L);
    expect(L.keyE).toBeLessThan(1e-3);
    expect(L.keyIsSun).toBe(false);
    evaluateLight(-30, 0, 0, L);
    expect(L.keyE).toBeCloseTo(0.42, 6); // ring-light
  });

  it('is continuous in elevation (no pops in a slow day cycle)', () => {
    const a = createLightState();
    const b = createLightState();
    for (let e = -40; e < 80; e += 0.25) {
      evaluateLight(e, 0, 0, a);
      evaluateLight(e + 0.05, 0, 0, b);
      expect(Math.abs(a.keyE - b.keyE)).toBeLessThan(0.05);
      expect(Math.abs(a.exposure - b.exposure)).toBeLessThan(0.05);
      for (let c = 0; c < 3; c++) {
        expect(Math.abs(a.zenith[c] - b.zenith[c])).toBeLessThan(0.01);
        expect(Math.abs(a.horizon[c] - b.horizon[c])).toBeLessThan(0.01);
      }
    }
  });

  it('keeps a hard sun: key to sky ratio is high by day and the shadows have strength', () => {
    // On luminance: the sky fill is deep blue, so its brightest channel overstates it.
    const ratio = () => (luminance(L.keyCol) * L.keyE) / (luminance(L.skyCol) * L.skyE);
    evaluateLight(55, 0, 0, L);
    expect(ratio()).toBeGreaterThanOrEqual(3.5);
    expect(L.shadowStrength).toBe(1);
    evaluateLight(27, 0, 0, L);
    expect(ratio()).toBeGreaterThanOrEqual(3.5);
  });

  it('fades sun shadows out below the horizon and uses 0.8 for the ring-light', () => {
    evaluateLight(1, 0, 0, L);
    expect(L.shadowStrength).toBeCloseTo(1, 6);
    evaluateLight(-2, 0, 0, L);
    expect(L.shadowStrength).toBeCloseTo(0, 6);
    evaluateLight(-20, 0, 0, L);
    expect(L.shadowStrength).toBeCloseTo(0.8, 6);
  });

  it('golden hour is amber: the key is much redder than blue, the sky blue', () => {
    evaluateLight(8, 1, 0, L);
    expect(L.keyCol[0] / L.keyCol[2]).toBeGreaterThan(3);
    expect(L.skyCol[2]).toBeGreaterThan(L.skyCol[0]);
    // zenith is a saturated blue at every daylight stop
    for (const e of [2, 8, 27, 55]) {
      evaluateLight(e, 0, 0, L);
      expect(L.zenith[2]).toBeGreaterThan(L.zenith[0] * 2.5);
    }
  });

  it('exposure rises as the light falls (fixed camera table, no auto exposure)', () => {
    let prev = 0;
    for (let e = 80; e >= -20; e -= 1) {
      evaluateLight(e, 0, 0, L);
      expect(L.exposure).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = L.exposure;
    }
  });

  it('bounce is warm sand light scaled by what lands on the ground', () => {
    evaluateLight(55, 0, 0, L);
    expect(L.bounce[0]).toBeGreaterThan(L.bounce[2]);
    const noon = luminance(L.bounce);
    evaluateLight(8, 0, 0, L);
    expect(luminance(L.bounce)).toBeLessThan(noon);
  });

  it('a storm thickens the dust, dims the key and flattens the shadows', () => {
    const clear = evaluateLight(27, 0, 0, createLightState());
    const storm = evaluateLight(27, 0, 1, createLightState());
    expect(storm.betaDust).toBeGreaterThan(clear.betaDust * 50);
    expect(storm.keyE).toBeLessThan(clear.keyE * 0.3);
    expect(storm.shadowStrength).toBeLessThan(0.2);
  });

  it('clear air: visibility at noon is several kilometres, haze only at distance', () => {
    evaluateLight(55, 0, 0, L);
    const T1km = Math.exp(-L.betaDust * 1000);
    expect(T1km).toBeGreaterThan(0.85);
    expect(3 / L.betaDust).toBeGreaterThan(20000);
  });
});
