import { describe, it, expect } from 'vitest';
import { createNoise } from '../src/core/noise.js';
import { createRng, hash2 } from '../src/core/rng.js';

describe('noise', () => {
  it('is deterministic for a seed', () => {
    const a = createNoise(42);
    const b = createNoise(42);
    for (let i = 0; i < 200; i++) {
      const x = i * 0.731 - 40;
      const y = i * -0.377 + 12;
      expect(a.simplex(x, y)).toBe(b.simplex(x, y));
      expect(a.value(x, y)).toBe(b.value(x, y));
      expect(a.fbm(x, y, 4)).toBe(b.fbm(x, y, 4));
      expect(a.ridged(x, y, 3)).toBe(b.ridged(x, y, 3));
    }
  });

  it('differs between seeds', () => {
    const a = createNoise(1);
    const b = createNoise(2);
    let diff = 0;
    for (let i = 0; i < 50; i++) diff += Math.abs(a.simplex(i * 0.37, i * 0.21) - b.simplex(i * 0.37, i * 0.21));
    expect(diff).toBeGreaterThan(1);
  });

  it('stays in range and is finite', () => {
    const n = createNoise(7);
    for (let i = 0; i < 5000; i++) {
      const x = (i * 12.9898) % 1000;
      const y = (i * 78.233) % 1000;
      const s = n.simplex(x, y);
      const v = n.value(x, y);
      const f = n.fbm(x, y, 5);
      const r = n.ridged(x, y, 4);
      for (const t of [s, v, f]) {
        expect(Number.isFinite(t)).toBe(true);
        expect(Math.abs(t)).toBeLessThanOrEqual(1.05);
      }
      expect(r).toBeGreaterThanOrEqual(0);
      expect(r).toBeLessThanOrEqual(1);
    }
  });

  it('is continuous', () => {
    const n = createNoise(9);
    for (let i = 0; i < 500; i++) {
      const x = i * 0.913;
      const y = i * 0.417;
      expect(Math.abs(n.simplex(x + 1e-4, y) - n.simplex(x, y))).toBeLessThan(1e-2);
    }
  });

  it('warp writes into the given object without allocating a new one', () => {
    const n = createNoise(3);
    const out = { x: 0, y: 0 };
    expect(n.warp(10, 20, 0.01, 5, out)).toBe(out);
    expect(Math.abs(out.x - 10)).toBeLessThanOrEqual(5.5);
  });

  it('rng and hash are deterministic', () => {
    const a = createRng(5);
    const b = createRng(5);
    for (let i = 0; i < 20; i++) expect(a.next()).toBe(b.next());
    expect(hash2(3, 4, 99)).toBe(hash2(3, 4, 99));
    expect(hash2(3, 4, 99)).not.toBe(hash2(4, 3, 99));
  });
});
