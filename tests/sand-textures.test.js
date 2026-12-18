import { describe, it, expect } from 'vitest';
import {
  rippleProfile,
  makeRippleHeight,
  makeRockHeight,
  bakeAll,
  RIPPLE_TILE_M,
  RIPPLE_CRESTS,
} from '../src/world/textureBake.js';

describe('ripple texture', () => {
  it('has a gentle stoss and a steep lee', () => {
    expect(rippleProfile(0)).toBe(0);
    expect(rippleProfile(0.7)).toBeCloseTo(1, 6);
    // Lee slope (per phase) is steeper than the mean stoss slope.
    const stoss = rippleProfile(0.7) / 0.7;
    const lee = (rippleProfile(0.7) - rippleProfile(0.999)) / 0.3;
    expect(lee).toBeGreaterThan(2 * stoss);
  });

  it('keeps the wavelength in the 8-15 cm band (bible 2.3)', () => {
    const lambda = RIPPLE_TILE_M / RIPPLE_CRESTS;
    expect(lambda).toBeGreaterThan(0.08);
    expect(lambda).toBeLessThan(0.15);
    const size = 512;
    const { height } = makeRippleHeight(size);
    // Count crests along a few rows (u runs downwind across the crests).
    let total = 0;
    const rows = [17, 160, 301, 470];
    for (const j of rows) {
      let c = 0;
      for (let i = 0; i < size; i++) {
        const a = height[j * size + ((i - 1 + size) % size)];
        const b = height[j * size + i];
        const d = height[j * size + ((i + 1) % size)];
        if (b > a && b >= d) c++;
      }
      total += c;
    }
    const mean = total / rows.length;
    expect(mean).toBeGreaterThan(RIPPLE_CRESTS * 0.85);
    expect(mean).toBeLessThan(RIPPLE_CRESTS * 1.2);
  });

  it('tiles seamlessly', () => {
    const size = 256;
    const { height } = makeRippleHeight(size);
    const amp = RIPPLE_TILE_M / RIPPLE_CRESTS / 14;
    let maxJump = 0;
    let maxInner = 0;
    for (let j = 0; j < size; j++) {
      maxJump = Math.max(maxJump, Math.abs(height[j * size] - height[j * size + size - 1]));
      maxInner = Math.max(maxInner, Math.abs(height[j * size + 100] - height[j * size + 99]));
    }
    // The wrap seam is no worse than ordinary neighbouring texels.
    expect(maxJump).toBeLessThan(Math.max(maxInner * 1.6, amp * 0.6));
  });
});

describe('rock and bake', () => {
  it('cuts open joints into the rock surface', () => {
    const { height, cavity } = makeRockHeight(256, true);
    let min = Infinity;
    let cav = 0;
    for (let k = 0; k < height.length; k++) {
      min = Math.min(min, height[k]);
      if (cavity[k] > 0.5) cav++;
    }
    expect(min).toBeLessThan(-0.03);
    expect(cav / height.length).toBeGreaterThan(0.01);
    expect(cav / height.length).toBeLessThan(0.3);
  }, 60000);

  it('bakes every texture as RGBA8 of the declared size', () => {
    const b = bakeAll(256);
    for (const k of ['ripple', 'grain', 'macro', 'rock', 'rockJ', 'salt', 'strata']) {
      expect(b[k].data).toBeInstanceOf(Uint8Array);
      expect(b[k].data.length).toBe(b[k].width * b[k].height * 4);
    }
    expect(b.ripple.width).toBe(256);
  }, 60000);
});
