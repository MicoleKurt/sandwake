// v2-props review 2: the wall foot meets its talus apron. The slope-forming pedestal used to
// run out over the apron, burying it and its fallen blocks under a sanded rock cone whose toe
// stood metres over the ground beyond the collider (a camera there was inside the rock).
import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { planLandmarks, shapeFormation, buildFormationGeometry, skirtSurfaceY } from '../src/world/scatter.js';
import { splitCreases } from '../src/world/rockLook/formationShape.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
const angLerp = (tab, phi) => {
  const n = tab.length;
  let t = ((phi / (2 * Math.PI)) * n) % n;
  if (t < 0) t += n;
  const i = Math.floor(t);
  const f = t - i;
  return tab[i % n] * (1 - f) + tab[(i + 1) % n] * f;
};

describe('v2-props: wall foot and apron', () => {
  const specs = run(planLandmarks(world));
  const butte = specs.find((s) => s.kind !== 'arch' && Math.hypot(s.x + 1272, s.z + 3830) < 5);
  const free = specs.find((s) => s.kind === 'butte' && !s.wrap);
  for (const spec of [butte, free]) {
    it(`no wall rock over the apron beyond the wall foot (${spec.wrap ? 'wrap' : 'free'} ${spec.kind})`, { timeout: 120000 }, () => {
      const shape = run(shapeFormation(world, spec));
      const geo = run(buildFormationGeometry(world, shape, 0));
      const p = geo.attributes.position.array;
      const rk = geo.attributes.aRock.array;
      let n = 0;
      let worst = -Infinity;
      let over = 0;
      for (let v = 0; v < p.length / 3; v++) {
        if (rk[v * 4 + 3] < 0) continue; // apron
        const dx = p[v * 3] - spec.x;
        const dz = p[v * 3 + 2] - spec.z;
        const phi = Math.atan2(dz, dx);
        const r = Math.hypot(dx, dz);
        if (r < angLerp(shape.rWall, phi) + 4) continue;
        n++;
        const d = p[v * 3 + 1] - skirtSurfaceY(world, shape, phi, r);
        if (d > 0.3) over++;
        worst = Math.max(worst, d);
      }
      // Cells are 1.3-5.5 m: a vertex may sit up to about half a cell off the cap plane, and the
      // apron mesh is polar rows; almost every vertex stays under the apron surface.
      expect(n, `over ${over} worst ${worst.toFixed(2)}`).toBeGreaterThan(0);
      expect(over / n, `over ${over} of ${n}, worst ${worst.toFixed(2)}`).toBeLessThan(0.01);
      expect(worst).toBeLessThan(3);
    });
  }

  it('splits shading at a fold and keeps a smooth surface whole', () => {
    // A 90 degree edge: two quads sharing the edge (0,1).
    const position = new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0, 1, 0, -1, 0, 0, -1, 1]);
    const s = Math.SQRT1_2;
    const normal = new Float32Array([s, s, 0, s, s, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0]);
    const index = new Uint32Array([0, 1, 2, 1, 3, 2, 0, 1, 4, 1, 5, 4]);
    const out = splitCreases({ position, normal, index, count: 6 }, 35);
    expect(out.count).toBe(10); // vertices 0 and 1 copied once for each side
    for (let t = 0; t < out.index.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const v = out.index[t + k];
        expect(Math.abs(out.normal[v * 3]) + Math.abs(out.normal[v * 3 + 1])).toBeGreaterThan(0.99);
      }
    }
    const flat = splitCreases({ position, normal: new Float32Array(18).map((_, i) => (i % 3 === 1 ? 1 : 0)), index: index.slice(0, 6), count: 6 }, 35);
    expect(flat.count).toBe(6);
  });
});
