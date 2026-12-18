import { describe, it, expect } from 'vitest';
import { KEYS, SETTINGS_LAYOUT, resolveReducedMotion, snap, vistaPose } from '../src/ui/menus.js';
import { DEFAULT_SETTINGS } from '../src/core/settings.js';

describe('settings layout', () => {
  it('maps every key onto a stored setting or a UI-only default', () => {
    for (const key of Object.values(KEYS)) {
      expect(key in DEFAULT_SETTINGS).toBe(true);
    }
  });
  it('lists every PLAN 3.8 option', () => {
    const keys = SETTINGS_LAYOUT.flatMap((g) => g.fields.map((f) => f.key));
    for (const k of ['quality', 'renderScale', 'masterVolume', 'musicVolume', 'sfxVolume', 'mouseSensitivity', 'invertY', 'minimap']) {
      expect(keys).toContain(k);
    }
  });
  it('ranges have formatters and sensible bounds', () => {
    for (const g of SETTINGS_LAYOUT)
      for (const f of g.fields)
        if (f.type === 'range') {
          expect(f.min).toBeLessThan(f.max);
          expect(typeof f.fmt(f.min)).toBe('string');
          expect(typeof f.spoken(f.max)).toBe('string');
        }
  });
});

describe('menu helpers', () => {
  it('resolves reduced motion', () => {
    expect(resolveReducedMotion('system', true)).toBe(true);
    expect(resolveReducedMotion('system', false)).toBe(false);
    expect(resolveReducedMotion('on', false)).toBe(true);
    expect(resolveReducedMotion('off', true)).toBe(false);
  });
  it('snaps slider values', () => {
    expect(snap(0.737, 0.5, 1.5, 0.05)).toBeCloseTo(0.75);
    expect(snap(9, 0, 1, 0.01)).toBe(1);
    expect(snap(-1, 0.2, 3, 0.05)).toBeCloseTo(0.2);
  });
  it('vista orbit keeps radius and clearance', () => {
    const eye = { x: 0, y: 0, z: 0 };
    const look = { x: 0, y: 0, z: 0 };
    const c = { x: 100, y: 10, z: -50 };
    vistaPose(c, 30, 0.012, () => 60, eye, look);
    expect(Math.hypot(eye.x - c.x, eye.z - c.z)).toBeCloseTo(140);
    expect(eye.y).toBeGreaterThanOrEqual(66);
    vistaPose(c, 0, 0.012, () => 0, eye, look);
    expect(eye.y).toBe(c.y + 26);
  });
});

describe('credits', () => {
  it('keeps the acknowledgement line exactly', async () => {
    const { CREDITS_HTML } = await import('../src/ui/menus.js');
    const ack = "Inspired by classic desert science fiction, including Frank Herbert's Dune. Sandwake is an original work and is not affiliated with or endorsed by the Dune franchise.";
    expect(CREDITS_HTML.some(([tag, txt]) => tag === 'p' && txt === ack)).toBe(true);
    expect(CREDITS_HTML[0]).toEqual(['h3', 'Credits']);
  });
});
