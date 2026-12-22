import { describe, it, expect } from 'vitest';
import * as wormMesh from '../src/worm/wormMesh.js';
import { restRadius, ringLayout, ringLength, buildBodyGeometry, buildLipGeometry, grooveDepthK, grooveStones, STONES, SAIL, LIP_GRID, RING_KEEP, RADIAL } from '../src/worm/wormMesh.js';
import { WORM, BODY } from '../src/worm/wormSim.js';

// The Waker is a great ringed worm (docs/specs/waker-worm-design.md): a ringed tube with a
// maw of four parted jaws. The plates, sails, spines, membranes, beak petals and bone crest of the
// earlier design are gone; these tests cover the ringed body and the jaws that replaced them.

function finite(arr) {
  for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) return false;
  return true;
}

function allFinite(g) {
  for (const name of Object.keys(g.attributes)) if (!finite(g.getAttribute(name).array)) return name;
  return null;
}

describe('waker radius', () => {
  it('matches the spec radius profile', () => {
    expect(restRadius(150)).toBeCloseTo(WORM.R_TRUNK, 6);
    expect(restRadius(WORM.LENGTH)).toBeCloseTo(WORM.R_TAIL, 6);
    expect(restRadius(0)).toBeCloseTo(BODY.R_TIP, 6);
    for (let s = 0; s < WORM.LENGTH; s += 0.5) expect(restRadius(s + 0.5)).toBeLessThanOrEqual(restRadius(s) + 1e-9);
  });
});

describe('rings', () => {
  const R = ringLayout();

  it('lays about 110 to 130 rings from the lip root to the tail', () => {
    expect(R.count).toBeGreaterThan(95);
    expect(R.count).toBeLessThan(140);
    for (let i = 1; i < R.count; i++) expect(R.grooves[i].s).toBeGreaterThan(R.grooves[i - 1].s);
  });

  it('gives the trunk rings of every age: broad, plain and tight, no two alike in a row', () => {
    const LS = [];
    for (let i = 0; i < R.count - 1; i++) {
      const g = R.grooves[i];
      if (g.s < 40 || g.s > WORM.LENGTH - 60) continue;
      const L = ringLength(R, i);
      expect(L).toBeGreaterThan(1.2);
      expect(L).toBeLessThan(7.5);
      expect(g.d).toBeGreaterThan(0.15);
      expect(g.d).toBeLessThanOrEqual(1.1 + 1e-9);
      LS.push(L);
    }
    expect(LS.length).toBeGreaterThan(60);
    const mean = LS.reduce((x, y) => x + y, 0) / LS.length;
    const sd = Math.sqrt(LS.reduce((x, y) => x + (y - mean) ** 2, 0) / LS.length);
    expect(sd / mean).toBeGreaterThan(0.25);
    expect(LS.filter((L) => L > 5).length).toBeGreaterThan(5);
    expect(LS.filter((L) => L < 2.8).length).toBeGreaterThan(8);
  });

  it('leaves the harness grooves alone: depth never changes round the ring there', () => {
    const near = R.grooves.filter((g) => g.s >= RING_KEEP[0] && g.s <= RING_KEEP[1]);
    expect(near.length).toBeGreaterThan(6);
    for (const g of near) for (let th = -3; th <= 3; th += 0.5) expect(grooveDepthK(g, th)).toBe(1);
    // Elsewhere some grooves die out part of the way round, and none vanishes everywhere.
    const fading = R.grooves.filter((g) => g.fk !== undefined);
    expect(fading.length).toBeGreaterThan(15);
    for (const g of fading) {
      const ks = Array.from({ length: 60 }, (_, i) => grooveDepthK(g, (i / 60) * 2 * Math.PI - Math.PI));
      expect(Math.min(...ks)).toBeLessThan(0.4);
      expect(Math.max(...ks)).toBeGreaterThan(0.95);
    }
  });

  it('puts stones only in grooves by the saddle, clear of the harness and the standing room', () => {
    for (const p of ['low', 'medium', 'high', 'ultra']) {
      const S = grooveStones(/** @type {any} */ (p));
      expect(S.length).toBe(STONES[p]);
      for (const q of S) {
        expect(Math.abs(q.s - WORM.SADDLE_S)).toBeLessThan(16);
        expect(Math.abs(q.s - SAIL.groove)).toBeGreaterThan(0.3);
        expect(Math.abs(q.th) >= 0.17 || Math.abs(q.s - WORM.SADDLE_S) > 6).toBe(true);
        expect(q.size).toBeLessThan(0.26);
        expect(q.r).toBeLessThan(WORM.R_TRUNK + 0.3);
      }
    }
  });

  it('builds finite body chunks with near-unit normals at every tier', () => {
    for (const tier of ['near', 'mid', 'far']) {
      const g = buildBodyGeometry(R, 20, 28, tier, RADIAL[tier].medium);
      expect(allFinite(g)).toBe(null);
      const n = g.getAttribute('normal').array;
      expect(n.length).toBeGreaterThan(0);
      // Normals are in the local (around, radial, along) frame and renormalised in the shader.
      for (let i = 0; i < n.length; i += 3) expect(Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1)).toBeLessThan(0.05);
    }
  });
});

describe('mouth', () => {
  it('builds the four jaws at every preset with finite attributes', () => {
    for (const p of Object.keys(LIP_GRID)) {
      const g = buildLipGeometry(/** @type {any} */ (p));
      expect(g.getAttribute('position').count).toBeGreaterThan(0);
      expect(allFinite(g)).toBe(null);
    }
  });
});

describe('design guard', () => {
  it('has no plates, sails, spines, membranes or beak petals left', () => {
    for (const gone of ['buildPlateGeometry', 'plateLayout', 'sailLayout', 'membraneLayout', 'buildSpineGeometry', 'buildMembraneGeometry', 'buildPetalGeometry', 'buildBoneGeometry']) {
      expect(gone in wormMesh).toBe(false);
    }
  });
});
