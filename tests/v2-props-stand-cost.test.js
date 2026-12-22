// v2-props review round 1: ctx.world.heightAt must stay cheap where the worm asks it
// ~1,700 times a frame (scattered points over hundreds of metres, near formations).
import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { planLandmarks, shapeFormation, walkableGroundAt, shapeGridAdd, shapesAt, pavementTopAt, pavementMeanAt } from '../src/world/scatter.js';
import { clearStandCache } from '../src/world/rockLook/standHeight.js';
import { mulberry32 } from '../src/core/rng.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};

describe('v2-props: standing height cost', () => {
  it('20,000 scattered queries near a formation average under 3 x the bare heightAt', () => {
    const specs = run(planLandmarks(world));
    // The nearest formation to the butte field the review measured at (-1272, -3640).
    let spec = specs[0];
    for (const s of specs) if (s.kind !== 'arch' && Math.hypot(s.x + 1272, s.z + 3640) < Math.hypot(spec.x + 1272, spec.z + 3640)) spec = s;
    const shape = run(shapeFormation(world, spec));
    const grid = new Map();
    shapeGridAdd(grid, shape);
    // Camera on the apron, queries scattered over 300 m around it (a ridden worm's body).
    const ro = Math.max(...shape.rOut);
    const cx = spec.x + ro * 0.8;
    const cz = spec.z;
    const rnd = mulberry32(77);
    const P = new Float64Array(40000);
    for (let k = 0; k < 40000; k += 2) {
      const a = rnd() * Math.PI * 2;
      const d = Math.sqrt(rnd()) * 300;
      P[k] = cx + Math.cos(a) * d;
      P[k + 1] = cz + Math.sin(a) * d;
    }
    const stand = (x, z) => {
      const dx = x - cx;
      const dz = z - cz;
      return walkableGroundAt(world, shapesAt(grid, x, z), x, z, dx * dx + dz * dz > 1600);
    };
    const time = (f) => {
      const t0 = performance.now();
      let s = 0;
      for (let k = 0; k < P.length; k += 2) s += f(P[k], P[k + 1]);
      expect(Number.isFinite(s)).toBe(true);
      return (performance.now() - t0) / 20000;
    };
    let base = Infinity;
    let q = Infinity;
    // Best of five interleaved rounds: other test files share the CPU and only ever add time.
    for (let r = 0; r < 5; r++) {
      clearStandCache();
      base = Math.min(base, time(HF.heightAt));
      q = Math.min(q, time(stand));
    }
    expect(q).toBeLessThan(base * 3);
  }, 120000);

  it('the far mean surface stays within 0.25 m of the drawn LOD 0 pavement', () => {
    const rnd = mulberry32(9);
    let n = 0;
    for (let k = 0; k < 4000; k++) {
      const x = (rnd() - 0.5) * 60;
      const z = (rnd() - 0.5) * 60;
      const a = pavementTopAt(world, x, z);
      const b = pavementMeanAt(x, z);
      if (a > HF.heightAt(x, z) + 0.01) n++;
      expect(Math.abs(a - b)).toBeLessThan(0.25);
    }
    expect(n).toBeGreaterThan(500);
  });
});
