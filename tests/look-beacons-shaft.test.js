import { describe, expect, it } from 'vitest';
import { planShaft, buildShaftGeometry, NICHE, SLOT_HALF, planApothem } from '../src/world/beaconLook/shaft.js';
import { SITE_LOOK, shaftHeight } from '../src/world/beaconLook/sites.js';

const params = (id = 'rib-lantern', seed = 1234) => {
  const l = SITE_LOOK[id];
  return { H: shaftHeight(l), sideFoot: l.sideFoot, sideTop: l.sideTop, twist: l.twist, lantern: l.lantern, throat: l.throat, finial: l.finial, missing: l.missing, seed };
};

function finite(g) {
  for (const name of Object.keys(g.attributes)) for (const v of g.getAttribute(name).array) if (!Number.isFinite(v)) return false;
  return true;
}

describe('planShaft', () => {
  it('stages sum to the shaft height and courses tile each stage wall', () => {
    for (const id of Object.keys(SITE_LOOK)) {
      const p = planShaft(params(id));
      const sum = p.stages.reduce((a, s) => a + (s.y1 - s.y0), 0);
      expect(sum).toBeCloseTo(p.H, 6);
      expect(p.stages.length).toBe(5);
      // Three courses beside the niche; one of them closes exactly at its head.
      expect(p.courses.filter((c) => c.y1 <= NICHE.h + 1e-6).length).toBe(3);
      expect(p.courses[2].y1).toBeCloseTo(NICHE.h, 6);
      for (let i = 1; i < p.courses.length; i++) {
        const a = p.courses[i - 1];
        const b = p.courses[i];
        if (a.stage === b.stage) expect(b.y0).toBeCloseTo(a.y1, 6);
      }
    }
  });

  it('never puts a vertical joint within 0.25 m of one in the course below', () => {
    for (const id of Object.keys(SITE_LOOK)) {
      const p = planShaft(params(id, 99));
      for (let ci = 1; ci < p.courses.length; ci++) {
        const c = p.courses[ci];
        const b = p.courses[ci - 1];
        if (b.stage !== c.stage) continue;
        const half = (cc) => planApothem(p, c.y0, cc.stage) * Math.sqrt(3);
        for (let f = 0; f < 3; f++)
          for (let h = 0; h < 2; h++)
            for (const t of c.joints[f][h])
              for (const tb of b.joints[f][h]) {
                const u = c.inner + t * (half(c) - c.inner);
                const ub = b.inner + tb * (half(b) - b.inner);
                expect(Math.abs(u - ub)).toBeGreaterThanOrEqual(0.25);
              }
      }
    }
  });

  it('is deterministic per seed and leaves glass pieces missing on every face', () => {
    expect(planShaft(params('rib-lantern', 5))).toEqual(planShaft(params('rib-lantern', 5)));
    const p = planShaft(params());
    for (const list of p.pieces) {
      expect(list.length).toBeGreaterThan(8);
      expect(list.filter((q) => !q.present).length).toBeGreaterThanOrEqual(2);
      for (const q of list) expect(q.y0).toBeGreaterThanOrEqual(NICHE.h);
    }
    expect(p.missing.length).toBeGreaterThanOrEqual(3);
    expect(p.missing.length).toBeLessThanOrEqual(5);
    for (const m of p.missing) expect(m.len).toBeGreaterThan(0.3);
    expect(SLOT_HALF).toBeCloseTo(0.12, 6);
  });
});

describe('buildShaftGeometry', () => {
  it('stays inside the triangle budgets and builds finite geometry', () => {
    for (const id of Object.keys(SITE_LOOK)) {
      const plan = planShaft(params(id));
      const near = buildShaftGeometry(plan, { lod: 'near', yaw: 1 });
      const mid = buildShaftGeometry(plan, { lod: 'mid', yaw: 1 });
      for (const g of [near.stone, near.glass, near.bronze, mid.stone]) expect(finite(g)).toBe(true);
      // Raised on purpose from 16k (v2-structures 3.1): every stone has its own plane, rounded
      // arrises and knocked corners. Only one spire is near at a time; mid and far are unchanged.
      expect(near.triangles).toBeLessThan(35000);
      expect(mid.triangles).toBeLessThan(near.triangles / 3);
      near.stone.computeBoundingBox();
      expect(near.stone.boundingBox.min.y).toBeCloseTo(0, 6);
      expect(near.stone.boundingBox.max.y).toBeGreaterThan(plan.H);
    }
  });
});
