import { describe, it, expect } from 'vitest';
import { isCrest, traceCrest } from '../src/fx/ambient.js';

/** Analytic transverse dune: crest along z at x = 0, gentle windward (west), steep lee (east). */
const dune = {
  heightAt(x) {
    return x < 0 ? Math.max(0, 20 + 0.2 * x) : Math.max(0, 20 - 0.6 * x);
  },
};

/** Linear dune: ridge along x (parallel to an eastward wind), sides falling north and south. */
const linear = {
  heightAt(x, z) {
    return Math.max(0, 15 - 0.5 * Math.abs(z));
  },
};

describe('crest detection', () => {
  const out = { h: 0, drop: 0 };

  it('finds a transverse crest and measures the slip-face drop', () => {
    expect(isCrest(dune, 0, 0, 1, 0, out)).toBe(true);
    expect(out.h).toBe(20);
    expect(out.drop).toBeCloseTo(0.6, 5);
  });

  it('rejects windward slopes, lee slopes and flat ground', () => {
    expect(isCrest(dune, -20, 0, 1, 0, out)).toBe(false);
    expect(isCrest(dune, 10, 0, 1, 0, out)).toBe(false);
    expect(isCrest({ heightAt: () => 5 }, 0, 0, 1, 0, out)).toBe(false);
  });

  it('finds a ridge running along the wind, with a small downwind drop', () => {
    expect(isCrest(linear, 50, 0, 1, 0, out)).toBe(true);
    expect(out.h).toBe(15);
    expect(out.drop).toBeCloseTo(0.05, 5);
  });
});

describe('crest tracing', () => {
  it('follows a transverse crest both ways in contiguous steps', () => {
    const pts = Array.from({ length: 9 }, () => ({ x: 0, z: 0, h: 0, drop: 0 }));
    const n = traceCrest(dune, 0.5, 10, 1, 0, 3.5, 9, pts);
    expect(n).toBe(9);
    for (let i = 0; i < n; i++) {
      // Re-centred on the knife edge (x = 0), spaced along it (z).
      expect(Math.abs(pts[i].x)).toBeLessThanOrEqual(1.5);
      expect(pts[i].h).toBeGreaterThan(19);
      expect(pts[i].drop).toBeGreaterThan(0.3);
    }
    const zs = pts.slice(0, n).map((p) => p.z).sort((a, b) => a - b);
    for (let i = 1; i < zs.length; i++) expect(zs[i] - zs[i - 1]).toBeCloseTo(3.5, 5);
  });

  it('returns nothing off a crest', () => {
    const pts = [{ x: 0, z: 0, h: 0, drop: 0 }];
    expect(traceCrest(dune, -20, 0, 1, 0, 3.5, 1, pts)).toBe(0);
  });
});
