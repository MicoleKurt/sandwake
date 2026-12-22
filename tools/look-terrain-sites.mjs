/**
 * Records every placed site that depends on the heightfield (look-terrain T1b guard):
 * dressing landmarks, scatter formation specs, brine pools, bloom fields, beacons, camp.
 *   node tools/look-terrain-sites.mjs > tests/fixtures/look-terrain-sites.json
 */
import * as HF from '../src/world/heightfield.js';
import { planLandmarks, planBrinePools } from '../src/world/scatter.js';
import { computeDressingLayout, landmarksOf } from '../src/world/dressing.js';
import { bloomFieldsFor } from '../src/world/glassbloom.js';

export function recordSites() {
  const run = (g) => {
    let r = g.next();
    while (!r.done) r = g.next();
    return r.value;
  };
  const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const xz = (o) => [r3(o.x), r3(o.z)];
  const layout = computeDressingLayout(world, { seed: HF.WORLD_SEED, beacons: HF.BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: HF.WATER_LEVEL });
  const landmarks = landmarksOf({ ...layout, structures: [] }); // realism hook (v2-structures): new buildings are not in the fixture
  return {
    camp: [HF.FIRST_CAMP.x, HF.FIRST_CAMP.z, r3(HF.FIRST_CAMP.y)],
    beacons: HF.BEACON_SITES.map((b) => [b.x, b.z, r3(b.y)]),
    landmarks: landmarks.map(xz),
    formations: run(planLandmarks(world)).map((s) => [s.kind, ...xz(s)]),
    brine: run(planBrinePools(world)).map(xz),
    blooms: bloomFieldsFor(HF, HF.WORLD_SEED).map(xz),
  };
}

if (process.argv[1] && process.argv[1].endsWith('look-terrain-sites.mjs')) {
  process.stdout.write(JSON.stringify(recordSites()) + '\n');
}
