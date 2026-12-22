import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  BEACON_ORDER,
  SPIRE,
  WAKE,
  beamHalfWidth,
  beamStorm,
  buildMonolithGeometry,
  buildPavementGeometry,
  buildPedestalGeometry,
  buildRingGeometry,
  computeBeaconSites,
  finaleBeam,
  ignition,
  nextNear,
  stepWakeProgress,
  triangleSdf,
} from '../src/world/beacons.js';
import { BEACON_SITES } from '../src/world/heightfield.js';

describe('wake progress', () => {
  it('fills in 2.5 s of holding and never exceeds 1', () => {
    let p = 0;
    for (let i = 0; i < 25; i++) p = stepWakeProgress(p, true, 0.1);
    expect(p).toBeCloseTo(1, 6);
    expect(stepWakeProgress(p, true, 1)).toBe(1);
  });

  it('drains at 1.5x the fill rate when released, floored at 0', () => {
    expect(stepWakeProgress(0.6, false, 1)).toBeCloseTo(0.6 - 1.5 / WAKE.holdTime, 6);
    expect(stepWakeProgress(0.1, false, 1)).toBe(0);
  });
});

describe('near hysteresis', () => {
  it('arms inside 60 m and releases only beyond 80 m', () => {
    expect(nextNear(false, 61)).toBe(false);
    expect(nextNear(false, 59)).toBe(true);
    expect(nextNear(true, 79)).toBe(true);
    expect(nextNear(true, 81)).toBe(false);
  });
});

describe('ignition timeline', () => {
  const o = { seam: 0, ring: 0, grow: 0, pulse: 0 };
  it('starts dark and settles fully lit', () => {
    ignition(0, o);
    expect(o).toMatchObject({ seam: 0, ring: 0, grow: 0 });
    ignition(Infinity, o);
    expect(o).toMatchObject({ seam: 1, ring: 1, grow: 1, pulse: 1 });
  });

  it('floods the seam by 1.2 s, then grows the beam with a decaying pulse', () => {
    ignition(1.2, o);
    expect(o.seam).toBe(1);
    expect(o.grow).toBe(0);
    expect(o.pulse).toBeCloseTo(2.5, 6);
    ignition(2.7, o);
    expect(o.grow).toBe(1);
    expect(o.pulse).toBeCloseTo(1, 6);
    ignition(1.95, o);
    expect(o.grow).toBeGreaterThan(0.5);
    expect(o.pulse).toBeGreaterThan(1);
    expect(o.pulse).toBeLessThan(2.5);
  });
});

describe('finale beam modulation', () => {
  const o = { pulse: 0, width: 0, band: 0, ring: 0 };
  it('is neutral before the finale', () => {
    expect(finaleBeam(-1, 3, o)).toEqual({ pulse: 1, width: 1, band: -1, ring: 1 });
  });

  it('plays the chorus in pitch order, 0.6 s apart for 1.2 s each', () => {
    for (let i = 0; i < BEACON_ORDER.length; i++) {
      expect(finaleBeam(i * 0.6 + 0.1, i, o).pulse).toBe(2.2);
      if (i * 0.6 + 1.3 < 4.5) expect(finaleBeam(i * 0.6 + 1.3, i, o).pulse).toBe(1);
    }
  });

  it('swells at 4.5 s with travelling bands, then settles permanently', () => {
    finaleBeam(5, 0, o);
    expect(o.width).toBe(2.5);
    expect(o.pulse).toBe(1.8);
    expect(o.ring).toBe(3);
    expect(o.band).toBeCloseTo(0.5 / 3, 6);
    finaleBeam(8, 0, o);
    expect(o.band).toBe(-1);
    finaleBeam(Infinity, 0, o);
    expect(o).toEqual({ pulse: 1.2, width: 1.5, band: -1, ring: 1 });
  });
});

describe('beam width', () => {
  it('is never thinner than 4 px, even 6 km away', () => {
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(31));
    for (const d of [100, 1000, 3000, 6000, 9000]) {
      const px = (d * 2 * tanHalf) / 900;
      expect(beamHalfWidth(d, tanHalf, 900, 0) / px).toBeGreaterThanOrEqual(2 - 1e-9);
    }
  });

  it('flares from the tip toward the top', () => {
    expect(beamHalfWidth(10, 0.6, 900, 0)).toBeLessThan(beamHalfWidth(10, 0.6, 900, 1));
  });
});

describe('triangle collider', () => {
  it('is negative inside, zero on an edge and positive outside', () => {
    const R = 3;
    expect(triangleSdf(0, 0, R)).toBeLessThan(0);
    expect(triangleSdf(0, R / 2 + 0.001, R)).toBeLessThan(0.01);
    expect(triangleSdf(0, -R / 2, R)).toBeCloseTo(0, 6); // flat edge opposite the +z corner
    expect(triangleSdf(0, R + 1, R)).toBeCloseTo(1, 6);
    expect(triangleSdf(10, 0, R)).toBeGreaterThan(5);
  });
});

/** @param {THREE.BufferGeometry} g */
function finite(g) {
  for (const name of Object.keys(g.attributes)) {
    for (const v of g.getAttribute(name).array) if (!Number.isFinite(v)) return false;
  }
  return true;
}

describe('spire geometry', () => {
  it('builds a monolith of the right height with seams on every face', () => {
    const g = buildMonolithGeometry();
    expect(finite(g)).toBe(true);
    g.computeBoundingBox();
    expect(g.boundingBox.max.y).toBeGreaterThan(SPIRE.height);
    expect(g.boundingBox.min.y).toBe(0);
    const face = g.getAttribute('aFace');
    let seam = 0;
    for (let i = 0; i < face.count; i++) if (face.getX(i) === 1) seam++;
    expect(seam).toBeGreaterThan(0);
    expect(g.index.count / 3).toBeLessThan(35000); // raised on purpose: v2-structures 3.1
  });

  it('builds the pedestal, the ring and a pavement whose tops face up', () => {
    const ped = buildPedestalGeometry(1);
    expect(finite(ped)).toBe(true);
    const ring = buildRingGeometry();
    expect(finite(ring)).toBe(true);
    const site = BEACON_SITES[0];
    const flat = () => site.y;
    const pave = buildPavementGeometry(flat, new THREE.Vector3(site.x, site.y, site.z), 7);
    expect(finite(pave)).toBe(true);
    const n = pave.getAttribute('normal');
    let down = 0;
    for (let i = 0; i < n.count; i++) if (n.getY(i) < -0.5) down++;
    expect(down).toBe(0);
    // Every triangle is wound so its front face agrees with its normals (no culled bed).
    const pos = pave.getAttribute('position');
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    let flipped = 0;
    for (let i = 0; i < pos.count; i += 3) {
      a.fromBufferAttribute(pos, i);
      b.fromBufferAttribute(pos, i + 1).sub(a);
      c.fromBufferAttribute(pos, i + 2).sub(a);
      const g = b.cross(c);
      const nx = n.getX(i) + n.getX(i + 1) + n.getX(i + 2);
      const ny = n.getY(i) + n.getY(i + 1) + n.getY(i + 2);
      const nz = n.getZ(i) + n.getZ(i + 1) + n.getZ(i + 2);
      if (g.x * nx + g.y * ny + g.z * nz < 0) flipped++;
    }
    expect(flipped).toBe(0);
  });
});

describe('sites and storms', () => {
  it('exposes the stamped plinth sites', () => {
    expect(computeBeaconSites()).toBe(BEACON_SITES);
    expect(computeBeaconSites().length).toBe(BEACON_ORDER.length);
  });

  it('clears storm dimming from the beams over 3 s once all seven are lit', () => {
    expect(beamStorm(0.8, -1)).toBe(0.8);
    expect(beamStorm(0.8, 0)).toBe(0.8);
    expect(beamStorm(0.8, 1.5)).toBeCloseTo(0.4, 6);
    expect(beamStorm(0.8, 3)).toBe(0);
    expect(beamStorm(1, 100)).toBe(0);
  });
});
