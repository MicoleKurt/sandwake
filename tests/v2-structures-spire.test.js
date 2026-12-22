import { describe, expect, it } from 'vitest';
import { mulberry32 } from '../src/core/rng.js';
import { courseHeights } from '../src/world/beaconLook/block.js';
import { planShaft, NICHE } from '../src/world/beaconLook/shaft.js';
import { SITE_LOOK, shaftHeight } from '../src/world/beaconLook/sites.js';
import { buildCourtGeometry, buildStepsGeometry, TIERS, PAVE_LIFT } from '../src/world/beaconLook/court.js';
import { createCourtSand, triSdf, WIND } from '../src/world/beaconLook/courtSand.js';
import { packLayer, LAYER, LAYERS, TILE_M } from '../src/world/structures/masonGen.js';

const params = (id, seed) => {
  const l = SITE_LOOK[id];
  return { H: shaftHeight(l), sideFoot: l.sideFoot, sideTop: l.sideTop, twist: l.twist, lantern: l.lantern, throat: l.throat, finial: l.finial, missing: l.missing, shear: l.shear ?? 0, seed };
};
const base = { x: 0, y: 50, z: 0 };
/** The real plinth: a flat top of 16 m radius, a slope of 0.4 and the desert 8 m below. */
const ground = (x, z) => 50 - Math.min(8, Math.max(0, Math.hypot(x, z) - 16) * 0.4);

describe('hand-laid courses', () => {
  it('fills the wall with uneven courses and never lays two thin ones together', () => {
    for (let seed = 1; seed < 40; seed++) {
      const h = courseHeights(9.5, mulberry32(seed));
      expect(h.reduce((a, b) => a + b, 0)).toBeCloseTo(9.5, 6);
      for (let i = 1; i < h.length; i++) expect(h[i] < 0.42 && h[i - 1] < 0.42).toBe(false);
      expect(Math.max(...h) / Math.min(...h)).toBeGreaterThan(1.15);
    }
  });

  it('varies the courses of every spire by more than half and keeps the niche', () => {
    for (const id of Object.keys(SITE_LOOK)) {
      const p = planShaft(params(id, 7));
      const hs = p.courses.map((c) => c.y1 - c.y0);
      expect(Math.max(...hs) / Math.min(...hs)).toBeGreaterThan(1.5);
      expect(Math.max(...hs)).toBeLessThan(1.35);
      expect(p.courses.some((c) => Math.abs(c.y1 - NICHE.h) < 1e-6)).toBe(true);
      expect(p.patches.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('court', () => {
  for (const yaw of [0, 1.1, 2.7]) {
    const sand = createCourtSand({ ground, base, yaw, seed: 5, toward: { x: 900, z: 300 } });

    it(`keeps the slab tops within the walking tolerance and the steps inside their plan (yaw ${yaw})`, () => {
      const g = buildCourtGeometry({ sand, seed: 5 });
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      let tops = 0;
      for (let i = 0; i < p.count; i++) {
        const r = Math.hypot(p.getX(i), p.getZ(i));
        if (r > 12.3 || n.getY(i) < 0.98) continue;
        tops++;
        expect(p.getY(i)).toBeLessThan(PAVE_LIFT + 0.1);
      }
      expect(tops).toBeGreaterThan(2000);
      const s = buildStepsGeometry(5);
      const q = s.getAttribute('position');
      const R = TIERS[0].side / Math.sqrt(3);
      for (let i = 0; i < q.count; i++) {
        expect(triSdf(q.getX(i), q.getZ(i), R)).toBeLessThan(0.002);
        expect(q.getY(i)).toBeLessThan(TIERS[2].y1 + 0.01);
      }
    });

    it(`leaves every wake plate in reach over the windward bank (yaw ${yaw})`, () => {
      // The plates sit in the middle of each face, 1.1 m up.
      for (const f of sand.faces) {
        for (const d of [3.2, 3.8, 4.4]) for (const u of [-0.8, 0, 0.8]) expect(sand.top(f[0] * d - f[1] * u, f[1] * d + f[0] * u)).toBeLessThan(0.75);
      }
    });

    it(`banks sand against the weather side higher than it lies on open paving (yaw ${yaw})`, () => {
      let bank = 0;
      let open = 0;
      for (let a = -1; a <= 1; a += 0.1) {
        const c = Math.cos(a), s = Math.sin(a);
        const ux = -WIND.x * c + WIND.z * s, uz = -WIND.z * c - WIND.x * s;
        for (let r = 3; r < 8; r += 0.2) bank = Math.max(bank, sand.top(ux * r, uz * r));
        open = Math.max(open, sand.top(-ux * 11.2 * 0.2 + uz * 10, -uz * 11.2 * 0.2 - ux * 10));
      }
      expect(bank).toBeGreaterThan(0.45);
      expect(bank).toBeLessThan(1.4);
      expect(open).toBeLessThan(bank);
    });
  }
});

describe('mound', () => {
  it('is sand all the way down: the red terrain rock never shows through', () => {
    for (const seed of [5, 77, 1234]) {
      const sand = createCourtSand({ ground, base, yaw: 0.4, seed, toward: { x: 900, z: 300 } });
      for (let r = 18; r <= 36; r += 1.5) {
        for (let k = 0; k < 60; k++) {
          const x = Math.cos((k / 60) * Math.PI * 2) * r, z = Math.sin((k / 60) * Math.PI * 2) * r;
          expect(sand.top(x, z)).toBeGreaterThan(ground(x, z) - 50);
        }
      }
    }
  });
});

describe('masonry layers', () => {
  it('are deterministic, use the whole tone range and tile without a seam', () => {
    const n = 64;
    for (let l = 0; l < LAYERS; l++) {
      const run = () => {
        const d = new Uint8Array(n * n * 4);
        const g = packLayer(l, n, d);
        while (!g.next().done);
        return d;
      };
      const a = run();
      expect(a).toEqual(run());
      let lo = 255, hi = 0, seam = 0, inner = 0;
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const v = a[(y * n + x) * 4 + 2];
          lo = Math.min(lo, v);
          hi = Math.max(hi, v);
        }
        seam += Math.abs(a[(y * n) * 4 + 3] - a[(y * n + n - 1) * 4 + 3]);
        inner += Math.abs(a[(y * n + 31) * 4 + 3] - a[(y * n + 30) * 4 + 3]);
      }
      expect(hi - lo).toBeGreaterThan(30);
      expect(seam).toBeLessThan(inner * 4 + 64 * 40);
      expect(TILE_M[l]).toBeGreaterThan(0.4);
    }
    expect(LAYER.CLOTH).toBe(LAYERS - 1);
  });
});
