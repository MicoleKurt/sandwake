import { describe, expect, it } from 'vitest';
import { planShaft, buildShaftGeometry } from '../src/world/beaconLook/shaft.js';
import { SITE_LOOK, shaftHeight } from '../src/world/beaconLook/sites.js';
import { dressedHeight, STONE_TILE_M } from '../src/world/beaconLook/stoneTex.js';
import { buildFanGeometry, shadowStrength } from '../src/world/beaconLook/courtShadow.js';
import { columnRadius, buildNearColumnGeometry } from '../src/world/beaconLook/beamNear.js';
import { buildFarGeometry, FAR_START } from '../src/world/beaconLook/farSpire.js';
import { lightPlacement, LIGHT_SETTLED_Y } from '../src/world/beaconLook/staging.js';
import { buildMoundGeometry, buildCourtGeometry } from '../src/world/beaconLook/court.js';
import { buildHoopGeometry } from '../src/world/beaconLook/bronze.js';

const params = (id = 'rib-lantern', seed = 1234) => {
  const l = SITE_LOOK[id];
  return { H: shaftHeight(l), sideFoot: l.sideFoot, sideTop: l.sideTop, twist: l.twist, lantern: l.lantern, throat: l.throat, finial: l.finial, missing: l.missing, shear: l.shear ?? 0, seed };
};

function finite(g) {
  for (const name of Object.keys(g.attributes)) for (const v of g.getAttribute(name).array) if (!Number.isFinite(v)) return false;
  return true;
}

describe('dressed stone map', () => {
  it('is deterministic, only cut into the face, and pitted over a good part of it', () => {
    const a = dressedHeight(128);
    const b = dressedHeight(128);
    expect(a).toEqual(b);
    let pits = 0;
    for (const v of a) {
      expect(v).toBeLessThanOrEqual(0.002);
      expect(v).toBeGreaterThan(-0.006);
      if (v < -0.001) pits++;
    }
    // Point-chisel dressing: pits cover a real share of the face but not all of it.
    expect(pits / a.length).toBeGreaterThan(0.2);
    expect(pits / a.length).toBeLessThan(0.9);
    expect(STONE_TILE_M).toBeGreaterThan(0.2);
  });
});

describe('sliced shaft build (spec T14)', () => {
  it('builds the same shaft stage by stage as in one go', () => {
    for (const id of ['rib-lantern', 'quiet-tooth']) {
      const plan = planShaft(params(id));
      const whole = buildShaftGeometry(plan, { lod: 'near', yaw: 0.7 });
      let tris = 0;
      for (let st = 0; st < plan.stages.length; st++) {
        const g = buildShaftGeometry(plan, { lod: 'near', yaw: 0.7, stage: st });
        for (const x of [g.stone, g.glass, g.bronze]) expect(finite(x)).toBe(true);
        tris += g.triangles;
      }
      expect(tris).toBe(whole.triangles);
    }
  });

  it('shears the head of Quiet Tooth and not the others', () => {
    const qt = buildShaftGeometry(planShaft(params('quiet-tooth')), { lod: 'near' });
    const qt0 = buildShaftGeometry(planShaft({ ...params('quiet-tooth'), shear: 0 }), { lod: 'near' });
    expect(qt.stone.getAttribute('position').count).toBeLessThan(qt0.stone.getAttribute('position').count);
  });
});

describe('beacon light and its shadows', () => {
  it('settles low on the axis so the court gets a pool, and climbs softly while waking', () => {
    const o = { y: 0, k: 0 };
    lightPlacement(0, 1, true, 46, o);
    expect(o.y).toBeCloseTo(LIGHT_SETTLED_Y, 6);
    expect(o.k).toBeCloseTo(1, 6);
    lightPlacement(0.5, 0, false, 46, o);
    expect(o.k).toBeLessThan(0.2);
    expect(o.y).toBeLessThanOrEqual(14);
  });

  it('lays a fan behind every caster, pointing away from the axis', () => {
    const G = () => 0;
    const g = buildFanGeometry([{ x: 10, z: 0, h: 0.5, len: 1.2 }, { x: 0, z: -12, h: 0.45, len: 1.5 }], G, LIGHT_SETTLED_Y);
    expect(finite(g)).toBe(true);
    const p = g.getAttribute('position');
    // Every fan vertex is at or beyond its caster's radius.
    for (let i = 0; i < p.count; i++) expect(Math.hypot(p.getX(i), p.getZ(i))).toBeGreaterThan(9.5);
    expect(shadowStrength(44, 9, 1)).toBeGreaterThan(0.5);
    expect(shadowStrength(44, 9, 0)).toBe(0);
  });
});

describe('beam near column and far spire', () => {
  it('matches the far strip radius and builds closed geometry', () => {
    expect(columnRadius(0, 3000, 1)).toBeCloseTo(1, 6);
    expect(columnRadius(3000, 3000, 2)).toBeCloseTo(14, 6);
    const g = buildNearColumnGeometry();
    expect(finite(g)).toBe(true);
    expect(g.index.count % 3).toBe(0);
    const f = buildFarGeometry();
    expect(f.getAttribute('aPart').count).toBe(f.getAttribute('position').count);
    expect(FAR_START).toBeGreaterThanOrEqual(1200);
  });
});

describe('court and mound sand', () => {
  const ground = (x, z) => 100 + 0.02 * x;
  const base = { x: 0, y: 100, z: 0 };
  it('gives the mound lobes a continuous coverage (aux = 2 + coverage) and finite geometry', () => {
    const g = buildMoundGeometry({ ground, base, seed: 77 });
    expect(finite(g)).toBe(true);
    const blk = g.getAttribute('aBlk');
    const face = g.getAttribute('aFace');
    let lobe = 0;
    for (let i = 0; i < blk.count; i++) {
      const w = blk.getW(i);
      if (face.getZ(i) < -0.5) {
        expect(w).toBeGreaterThanOrEqual(2);
        lobe++;
        expect(w).toBeLessThan(3);
      }
    }
    expect(lobe).toBeGreaterThan(1000);
  });

  it('collects kerb casters and keeps the paving finite', () => {
    const casters = [];
    const g = buildCourtGeometry({ ground, base, yaw: 0.3, seed: 9, part: 'paving', casters });
    expect(finite(g)).toBe(true);
    expect(casters.length).toBeGreaterThan(30);
  });

  it('flares the Salt Bell hoop', () => {
    const plain = buildHoopGeometry({ R: 7.6, band: 2.6, collarR: [4, 3], seed: 3 }).geometry;
    const bell = buildHoopGeometry({ R: 7.6, band: 2.6, collarR: [4, 3], flare: 0.7, seed: 3 }).geometry;
    plain.computeBoundingBox();
    bell.computeBoundingBox();
    expect(bell.boundingBox.max.x).toBeGreaterThan(plain.boundingBox.max.x + 0.3);
  });
});
