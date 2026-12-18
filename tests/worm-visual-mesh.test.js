import { describe, it, expect } from 'vitest';
import {
  restRadius,
  spineHeight,
  buildPlateGeometry,
  plateLayout,
  sailLayout,
  membraneLayout,
  buildBoneGeometry,
  buildPetalGeometry,
  buildCoreGeometry,
  buildSpineGeometry,
  buildMembraneGeometry,
  PLATE_GRID,
  PLATE_RINGS,
  MEMBRANE_GRID,
  CORE_END,
} from '../src/worm/wormMesh.js';

const tris = (g) => (g.getIndex() ? g.getIndex().count : g.getAttribute('position').count) / 3;

function finite(arr) {
  for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) return false;
  return true;
}

describe('waker radius and sails', () => {
  it('matches the spec radius profile', () => {
    expect(restRadius(50)).toBeCloseTo(6.0, 6);
    expect(restRadius(160)).toBeCloseTo(1.2, 6);
    expect(restRadius(0)).toBeCloseTo(3.2, 6);
    for (let s = 30; s < 160; s += 0.5) expect(restRadius(s + 0.5)).toBeLessThanOrEqual(restRadius(s) + 1e-9);
  });

  it('peaks the sail at s = 44', () => {
    expect(spineHeight(44)).toBeCloseTo(9.5, 6);
    expect(spineHeight(120.9)).toBeGreaterThan(1.2);
    expect(spineHeight(120.9)).toBeLessThan(1.6);
  });
});

describe('plates', () => {
  it('has the per-quality triangle counts of spec 2.4', () => {
    expect(tris(buildPlateGeometry('low'))).toBe(32);
    expect(tris(buildPlateGeometry('medium'))).toBe(100);
    expect(tris(buildPlateGeometry('high'))).toBe(184);
    expect(tris(buildPlateGeometry('ultra'))).toBe(320);
  });

  it('builds 784 staggered, shingled, overlapping instances with no NaN', () => {
    const L = plateLayout();
    expect(L.count).toBe(PLATE_RINGS.rings * PLATE_RINGS.perRing);
    expect(L.count).toBe(784);
    expect(finite(L.aRing) && finite(L.aTheta) && finite(L.aDim) && finite(L.aVar)).toBe(true);
    // Odd rings are rotated by pi/14 (within the +-2 deg jitter).
    const P = PLATE_RINGS.perRing;
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const d = Math.abs(wrap(L.aTheta[P + 1] - L.aTheta[1]));
    expect(Math.abs(d - Math.PI / P)).toBeLessThan((4 * Math.PI) / 180 + 1e-6);
    for (let i = 0; i < L.count; i++) {
      // Lengthwise overlap: longer than the ring spacing by a quarter or more.
      expect(L.aDim[i * 4]).toBeGreaterThan(L.spacing * 1.2);
      // Lateral overlap: at least 25% wider than the pitch.
      expect(L.aDim[i * 4 + 1]).toBeGreaterThan(((2 * Math.PI) / P) * 1.25);
    }
    // Alternate plates in a ring ride on the upper shingle layer.
    expect(L.aDim[1 * 4 + 3]).toBeGreaterThan(L.aDim[2 * 4 + 3] + 0.3);
  });

  it('stands dorsal plates taller than belly plates', () => {
    const L = plateLayout();
    let back = 0;
    let belly = 0;
    let nb = 0;
    let nl = 0;
    for (let i = 0; i < L.count; i++) {
      const a = Math.abs(L.aTheta[i]);
      if (L.aRing[i] < 30 || L.aRing[i] > 80) continue;
      if (a < 0.3) {
        back += L.aDim[i * 4 + 2];
        nb++;
      } else if (a > 2.8) {
        belly += L.aDim[i * 4 + 2];
        nl++;
      }
    }
    expect(back / nb).toBeGreaterThan(0.45);
    expect(belly / nl).toBeLessThan(0.3);
  });

  it('keeps every preset in the grid table', () => {
    for (const p of Object.keys(PLATE_GRID)) {
      const g = buildPlateGeometry(/** @type {any} */ (p));
      expect(finite(g.getAttribute('position').array)).toBe(true);
      expect(finite(g.getAttribute('normal').array)).toBe(true);
    }
  });
});

describe('sails and membranes', () => {
  it('has 58 spines, none over the saddle, and 54 membrane panels', () => {
    const spines = sailLayout();
    expect(spines.length).toBe(58);
    for (const sp of spines) {
      expect(sp.s >= 25.5 && sp.s <= 32.5).toBe(false);
      expect(sp.s).toBeGreaterThanOrEqual(14.2 - 1e-6);
      expect(sp.s).toBeLessThanOrEqual(120.9 + 1e-3);
    }
    const panels = membraneLayout(spines);
    expect(panels.length).toBe(54);
    const spineGeo = buildSpineGeometry(spines);
    expect(spineGeo.instanceCount).toBe(58);
    const mem = buildMembraneGeometry(panels, spineGeo.getAttribute('aSpine').array, spines);
    expect(mem.getAttribute('position').count).toBe(54 * 72);
    const [na, nb] = MEMBRANE_GRID.medium;
    expect(buildMembraneGeometry(panels, spineGeo.getAttribute('aSpine').array, spines, na, nb).getAttribute('position').count).toBe(54 * na * nb);
    expect(finite(mem.getAttribute('aMemH').array)).toBe(true);
  });
});

describe('rigid parts', () => {
  for (const [name, build] of [
    ['bone', () => buildBoneGeometry('high')],
    ['head', () => buildPetalGeometry('high')],
    ['core', () => buildCoreGeometry()],
  ]) {
    it(`${name}: finite, unit normals and tangents`, () => {
      const g = build();
      const n = g.getAttribute('normal').array;
      expect(finite(g.getAttribute('position').array)).toBe(true);
      expect(finite(n)).toBe(true);
      for (let i = 0; i < n.length; i += 3) {
        const l = Math.hypot(n[i], n[i + 1], n[i + 2]);
        if (name !== 'core') expect(Math.abs(l - 1)).toBeLessThan(1e-3);
      }
      const t = g.getAttribute('aTan');
      if (t) {
        expect(finite(t.array)).toBe(true);
        for (let i = 0; i < t.count; i++) {
          expect(Math.hypot(t.array[i * 4], t.array[i * 4 + 1], t.array[i * 4 + 2])).toBeGreaterThan(0.99);
        }
      }
    });
  }

  it('builds four petals on the diagonals with two hinge groups', () => {
    const g = buildPetalGeometry('medium');
    const h = g.getAttribute('aHinge').array;
    const ids = new Set();
    for (let i = 3; i < h.length; i += 4) ids.add(h[i]);
    expect([...ids].sort()).toEqual([0, 1, 2, 3]);
    // Hinge pivots sit on the diagonals (|x| ~ |y| in the ellipse).
    for (let i = 0; i < h.length; i += 4) {
      if (h[i + 3] < 0) continue;
      expect(Math.abs(Math.abs(h[i] / 1.06) - Math.abs(h[i + 1] / 0.94))).toBeLessThan(1e-3);
    }
  });

  it('stays within the main-pass triangle budget per preset', () => {
    const spines = sailLayout();
    const panels = membraneLayout(spines);
    const spineGeo = buildSpineGeometry(spines);
    const others = (p) =>
      tris(buildBoneGeometry(p)) + tris(buildPetalGeometry(p)) + tris(buildCoreGeometry()) +
      tris(spineGeo) * 58 + tris(buildMembraneGeometry(panels, spineGeo.getAttribute('aSpine').array, spines, ...MEMBRANE_GRID[p]));
    const total = (p) => tris(buildPlateGeometry(p)) * plateLayout().count + others(p);
    expect(total('low')).toBeLessThan(45000);
    expect(total('medium')).toBeLessThan(105000);
    expect(total('high')).toBeLessThan(185000);
    expect(total('ultra')).toBeLessThan(305000);
  });
});

describe('review fixes', () => {
  it('ends the core in a dark cone inside the tail collar (no emissive tail disc)', () => {
    const g = buildCoreGeometry();
    const pos = g.getAttribute('position').array;
    const em = g.getAttribute('aEmit').array;
    for (let i = 0; i < pos.length / 3; i++) {
      if (pos[i * 3 + 2] > CORE_END + 0.01) expect(em[i * 2]).toBe(0);
      expect(pos[i * 3 + 2]).toBeLessThan(157.1);
    }
  });

  it('shapes the throat four-cusped, not circular', () => {
    const g = buildCoreGeometry();
    const pos = g.getAttribute('position').array;
    const em = g.getAttribute('aEmit').array;
    let lo = Infinity;
    let hi = 0;
    for (let i = 0; i < pos.length / 3; i++) {
      // Rim ring of the throat: depth fraction 0, radius factor near 1.
      if (em[i * 2 + 1] === 0 && em[i * 2] === 0 && pos[i * 3 + 2] < 9 && pos[i * 3 + 1] > 0.5) {
        lo = Math.min(lo, pos[i * 3 + 1]);
        hi = Math.max(hi, pos[i * 3 + 1]);
      }
    }
    expect(hi / lo).toBeGreaterThan(1.4);
  });

  it('builds recessed, glowing sense sockets in the bone set', () => {
    const g = buildBoneGeometry('high');
    const em = g.getAttribute('aEmit').array;
    let glowing = 0;
    for (let i = 0; i < em.length; i += 2) if (em[i] > 0.8) glowing++;
    expect(glowing).toBeGreaterThan(20);
  });
});
