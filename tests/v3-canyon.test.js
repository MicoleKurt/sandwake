// v3 canyon: the foot of the terrain cliffs in the Narrows.
import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { generateChunk, pavementTopAt, REC } from '../src/world/scatter.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
/** The chunk of the wall north of (24, 4100). */
const CX = Math.floor(24 / 256);
const CZ = Math.floor(4040 / 256);

/** How far the ground rises within `r` metres of a point. */
const rise = (x, z, r) => {
  const h = HF.heightAt(x, z);
  let best = 0;
  for (let k = 0; k < 8; k++) best = Math.max(best, HF.heightAt(x + Math.cos((k * Math.PI) / 4) * r, z + Math.sin((k * Math.PI) / 4) * r) - h);
  return best;
};

describe('v3 canyon: wall foot in the Narrows', () => {
  it('has fallen rock under the wall, none of it large enough to need a collider', () => {
    const recs = generateChunk(world, CX, CZ);
    let foot = 0;
    for (let o = 0; o < recs.length; o += REC.STRIDE) {
      if (rise(recs[o + REC.X], recs[o + REC.Z], 9) < 2.5) continue;
      if (recs[o + REC.SCALE] < 1.2) foot++;
    }
    expect(foot).toBeGreaterThan(40);
    expect(generateChunk(world, CX, CZ)).toEqual(recs);
  });

  it('lays no pavement sheet within 4 m of a wall', () => {
    let tested = 0;
    for (let x = CX * 256 + 1; x < CX * 256 + 256; x += 3) {
      for (let z = CZ * 256 + 1; z < CZ * 256 + 256; z += 3) {
        const h = HF.heightAt(x, z);
        const wall = [[3.4, 0], [-3.4, 0], [0, 3.4], [0, -3.4]].some(([dx, dz]) => HF.heightAt(x + dx, z + dz) > h + 4);
        if (!wall) continue;
        tested++;
        expect(pavementTopAt(world, x, z) - h).toBeLessThan(0.02);
      }
    }
    expect(tested).toBeGreaterThan(20);
  });
});
