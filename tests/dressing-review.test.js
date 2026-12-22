import { describe, it, expect, beforeAll } from 'vitest';
import { WORLD_SEED, BEACON_SITES, WATER_LEVEL, heightAt, normalAt, surfaceAt, rockDistance, regionAt } from '../src/world/heightfield.js';
import { computeDressingLayout, collidersOf, landmarksOf, pieceExtentY, ribSandT, ribPoint, vertebraHeight, PIECE, BUDGET } from '../src/world/dressing.js';

const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt };
const opts = { seed: WORLD_SEED, beacons: BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: WATER_LEVEL };

let layout;
let colliders;
beforeAll(() => {
  layout = computeDressingLayout(world, opts);
  colliders = collidersOf(layout);
});

describe('fallen ruin pieces', () => {
  it('lie partly buried: the lowest point is under the sand and at most 70% of the height shows', () => {
    let n = 0;
    for (const r of layout.ruins) {
      for (const p of r.pieces) {
        if (!p.fallen) continue;
        n++;
        const e = pieceExtentY(p.t, p.pitch, -p.yaw, p.roll, { min: 0, max: 0 });
        const lo = p.y + e.min;
        const hi = p.y + e.max;
        expect(lo).toBeLessThan(p.ground);
        expect((hi - p.ground) / (hi - lo)).toBeLessThanOrEqual(0.7);
      }
    }
    expect(n).toBeGreaterThan(20);
  });

  it('lays capitals on their side or upside down, never upright', () => {
    for (const r of layout.ruins) {
      for (const p of r.pieces) {
        if (!p.fallen || p.t !== PIECE.CAPITAL) continue;
        expect(Math.abs(Math.cos(p.roll) * Math.cos(p.pitch))).toBeLessThan(0.6 + 0.4 * (Math.cos(p.roll) < -0.9 ? 1 : 0));
      }
    }
  });
});

describe('colliders', () => {
  it('give every palm a collider, and every preset draws every palm', () => {
    const palms = layout.oasis.palms;
    for (const p of palms) expect(colliders.some((c) => Math.hypot(c.x - p.x, c.z - p.z) < 1e-6 && c.r > 0)).toBe(true);
    // No preset carries a palm count limit: the far LOD replaces hidden trunks.
    for (const b of Object.values(BUDGET)) expect(b.palms).toBeUndefined();
  });

  it('run along wall stubs with no gap wider than 1.2 m', () => {
    for (const r of layout.ruins) {
      const walls = r.colliders.filter((c) => c.r === 0.45);
      expect(walls.length).toBeGreaterThan(3);
      for (const c of walls) {
        const nearest = Math.min(...walls.filter((d) => d !== c).map((d) => Math.hypot(d.x - c.x, d.z - c.z)));
        expect(nearest).toBeLessThan(1.2);
      }
    }
  });

  it('cover fallen rib pieces every 2 m', () => {
    for (const s of layout.skeletons) {
      for (const rib of s.ribs) {
        if (!rib.fallenPath) continue;
        const fp = rib.fallenPath;
        for (let i = 0; i < fp.length; i += 2) {
          const q = fp[i];
          expect(colliders.some((c) => Math.hypot(c.x - q.x, c.z - q.z) <= c.r + 1.5)).toBe(true);
        }
      }
    }
  });

  it('carry a height; vertebrae are 4-8 m and rib feet are tall', () => {
    for (const c of colliders) expect(c.h).toBeGreaterThan(0);
    for (const s of layout.skeletons) {
      for (const v of s.vertebrae) {
        const h = vertebraHeight(v);
        expect(h).toBeGreaterThanOrEqual(4);
        expect(h).toBeLessThanOrEqual(8);
      }
    }
  });

  it('leave a line down each nave clear for a 6 m body that ignores pieces under 10 m', () => {
    const tall = colliders.filter((c) => c.h >= 10);
    for (const s of layout.skeletons) {
      const dx = Math.cos(s.yaw);
      const dz = Math.sin(s.yaw);
      for (let t = -s.length / 2 - 20; t <= s.length / 2 + 20; t += 2) {
        const x = s.x + dx * t;
        const z = s.z + dz * t;
        for (const c of tall) expect(Math.hypot(c.x - x, c.z - z)).toBeGreaterThan(c.r + 6);
      }
    }
  }, 30000); // v2-props: the default 5 s fails when other tracks load the CPU
});

describe('the Ribs', () => {
  it('leave the sand at the foot of every rib', () => {
    const p = { x: 0, y: 0, z: 0 };
    for (const s of layout.skeletons) {
      for (const rib of s.ribs) {
        const t = ribSandT(rib);
        ribPoint(rib, t, p);
        expect(Math.abs(p.y - rib.footY)).toBeLessThan(1);
      }
    }
  });
});

describe('cairns', () => {
  it('seat every slab into the one below (no daylight between stones)', () => {
    for (const c of layout.cairns) {
      for (let i = 1; i < c.stones.length; i++) {
        const a = c.stones[i - 1];
        const b = c.stones[i];
        expect(b.y - b.h / 2).toBeLessThan(a.y + a.h / 2);
        // Slabs: thickness 25-35% of width (before the stack is scaled to its height).
        expect(b.h / b.w).toBeLessThan(0.6);
      }
      expect(c.stones[0].y - c.stones[0].h / 2).toBeLessThan(c.y);
    }
  });
});

describe('landmarks', () => {
  it('carry the map symbol names', () => {
    const syms = new Set(landmarksOf(layout).map((l) => l.symbol));
    for (const s of ['ribs', 'ruin', 'cairn', 'wreck', 'palms']) expect(syms.has(s)).toBe(true);
  });
});
