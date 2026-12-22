import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { generateChunk, REC, ROCK_TYPE, rockLod, buildRockArchetype, hash32, planBrinePools } from '../src/world/scatter.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
// Kessamir highland (rock and talus), the camp shelf edge, open erg.
const CHUNKS = [
  [0, -14],
  [2, -13],
  [0, 0],
  [-4, -4],
];

function records(arr) {
  const out = [];
  for (let o = 0; o < arr.length; o += REC.STRIDE) out.push(Array.from(arr.slice(o, o + REC.STRIDE)));
  return out;
}

describe('small-rock chunks', () => {
  it('are deterministic and independent of call order', () => {
    const a = CHUNKS.map(([x, z]) => generateChunk(world, x, z));
    const b = CHUNKS.slice()
      .reverse()
      .map(([x, z]) => generateChunk(world, x, z))
      .reverse();
    for (let i = 0; i < a.length; i++) expect(Array.from(a[i])).toEqual(Array.from(b[i]));
    expect(a[0].length).toBeGreaterThan(0);
  });

  it('make Low a subset of Ultra and keep colliders on every preset', () => {
    for (const [x, z] of CHUNKS) {
      const recs = records(generateChunk(world, x, z));
      const low = recs.filter((r) => r[REC.PRIORITY] < 0.35);
      const ultra = recs.filter((r) => r[REC.PRIORITY] < 1.0);
      for (const r of low) expect(ultra).toContainEqual(r);
      for (const r of recs) if (r[REC.SCALE] >= 1.2) expect(r[REC.PRIORITY]).toBe(0);
    }
  });

  it('respect the exclusion discs and the slope rules', () => {
    const n = { x: 0, y: 1, z: 0 };
    for (const [x, z] of CHUNKS) {
      for (const r of records(generateChunk(world, x, z))) {
        const px = r[REC.X];
        const pz = r[REC.Z];
        expect(Math.hypot(px - HF.FIRST_CAMP.x, pz - HF.FIRST_CAMP.z)).toBeGreaterThan(8.9);
        if (r[REC.SCALE] >= 1.2) expect(Math.hypot(px - HF.FIRST_CAMP.x, pz - HF.FIRST_CAMP.z)).toBeGreaterThan(30);
        for (const b of HF.BEACON_SITES) expect(Math.hypot(px - b.x, pz - b.z)).toBeGreaterThan(5.9);
        HF.normalAt(px, pz, n);
        if (r[REC.TYPE] === ROCK_TYPE.BOULDER) expect(n.y).toBeGreaterThan(0.8);
        expect(Number.isFinite(r[REC.Y])).toBe(true);
        expect(HF.surfaceAt(px, pz)).not.toBe('water');
      }
    }
  });

  it('chooses coarser LODs with distance and culls tiny far rocks', () => {
    let prev = 0;
    for (let d = 1; d < 4000; d *= 1.5) {
      const l = rockLod(ROCK_TYPE.BOULDER, 2, d);
      if (l >= 0) {
        expect(l).toBeGreaterThanOrEqual(prev);
        prev = l;
      }
    }
    expect(rockLod(ROCK_TYPE.SCREE, 0.2, 500)).toBe(-1);
    expect(rockLod(ROCK_TYPE.BOULDER, 3, 5)).toBe(0);
  });

  it('builds archetypes of unit width that share their silhouette across LODs', () => {
    const hi = buildRockArchetype(ROCK_TYPE.BOULDER, 1, 0);
    const lo = buildRockArchetype(ROCK_TYPE.BOULDER, 1, 2);
    expect(hi.geometry.attributes.position.count).toBeGreaterThan(300);
    expect(Math.abs(hi.height - lo.height)).toBeLessThan(0.12);
    hi.geometry.computeBoundingBox();
    expect(hi.geometry.boundingBox.min.y).toBeCloseTo(0, 5);
    expect(hi.geometry.attributes.aRockAO.count).toBe(hi.geometry.attributes.position.count);
  });

  it('dresses the Saltglass Pan with crystal clusters and paired pressure plates', () => {
    const g = planBrinePools(world);
    let r = g.next();
    while (!r.done) r = g.next();
    const p = r.value[0];
    let crystals = 0;
    let plates = 0;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const rec of records(generateChunk(world, Math.floor(p.x / 256) + dx, Math.floor(p.z / 256) + dz))) {
          if (rec[REC.TYPE] === ROCK_TYPE.CRYSTAL) {
            crystals++;
            expect(rec[REC.SCALE]).toBeLessThan(0.4);
          }
          if (rec[REC.TYPE] === ROCK_TYPE.SLAB && HF.surfaceAt(rec[REC.X], rec[REC.Z]) === 'salt') plates++;
        }
      }
    }
    expect(crystals).toBeGreaterThan(5);
    expect(plates % 2).toBe(0);
    expect(rockLod(ROCK_TYPE.CRYSTAL, 0.2, 130)).toBe(-1);
    const c = buildRockArchetype(ROCK_TYPE.CRYSTAL, 0, 0);
    expect(c.geometry.attributes.aRockAO.count).toBe(c.geometry.attributes.position.count);
  });

  it('hashes integers deterministically', () => {
    expect(hash32(1, 2, 3, 4)).toBe(hash32(1, 2, 3, 4));
    expect(hash32(1, 2, 3, 4)).not.toBe(hash32(1, 2, 3, 5));
  });
});
