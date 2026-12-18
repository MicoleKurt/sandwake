import { describe, it, expect } from 'vitest';
import * as wormMesh from '../src/worm/wormMesh.js';
import { restRadius, ringLayout, ringLength, buildBodyGeometry, buildLipGeometry, LIP_GRID, RING, RADIAL } from '../src/worm/wormMesh.js';
import { WORM, BODY } from '../src/worm/wormSim.js';

// The Waker is a great ringed worm (docs/specs/waker-worm-design.md): a ringed tube with a
// four-lipped mouth. The plates, sails, spines, membranes, beak petals and bone crest of the
// earlier design are gone; these tests cover the ringed body and the lips that replaced them.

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
    for (let s = BODY.NECK_S; s < WORM.LENGTH; s += 0.5) expect(restRadius(s + 0.5)).toBeLessThanOrEqual(restRadius(s) + 1e-9);
  });
});

describe('rings', () => {
  const R = ringLayout();

  it('lays about 110 to 130 rings from the lip root to the tail', () => {
    expect(R.count).toBeGreaterThan(95);
    expect(R.count).toBeLessThan(140);
    for (let i = 1; i < R.count; i++) expect(R.grooves[i].s).toBeGreaterThan(R.grooves[i - 1].s);
  });

  it('keeps trunk rings 3 to 4.5 m long and grooves 0.5 to 0.9 m deep', () => {
    let trunk = 0;
    for (let i = 0; i < R.count - 1; i++) {
      const g = R.grooves[i];
      if (g.s < 40 || g.s > WORM.LENGTH - 60) continue;
      trunk++;
      const L = ringLength(R, i);
      expect(L).toBeGreaterThanOrEqual(RING.MIN - 1e-9);
      expect(L).toBeLessThanOrEqual(RING.MAX + 1e-9);
      expect(g.d).toBeGreaterThanOrEqual(RING.DEPTH[0] - 1e-9);
      expect(g.d).toBeLessThanOrEqual(RING.DEPTH[1] + 1e-9);
    }
    expect(trunk).toBeGreaterThan(60);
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
  it('builds the four lips at every preset with finite attributes', () => {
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
