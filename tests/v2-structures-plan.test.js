import { beforeAll, describe, expect, it } from 'vitest';
import { WORLD_SEED, BEACON_SITES, WATER_LEVEL, heightAt, normalAt, surfaceAt, rockDistance, regionAt } from '../src/world/heightfield.js';
import { computeDressingLayout, landmarksOf } from '../src/world/dressing.js';
import { FIELD_TABLE } from '../src/world/glassbloom.js';
import { tourOf } from '../tools/route-model.mjs';
import { planStructures, routesOf, legsOf, routeDistance, RULES } from '../src/world/structures/plan.js';

const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt };
const drain = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
let avoid;
beforeAll(() => {
  const l = computeDressingLayout(world, { seed: WORLD_SEED, beacons: BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: WATER_LEVEL });
  avoid = landmarksOf({ ...l, structures: [] });
});

// Where the beacons stood before they moved nearer to camp (4.2 to 5.2 km out).
const OLD_SITES = [
  ['low-hum', 3208, -3570], ['quiet-tooth', -1636, -4085], ['salt-bell', -4183, 382], ['rib-lantern', -2880, 3057],
  ['ash-choir', 4061, -1073], ['narrow-voice', 24, 4200], ['ember-reed', 2948, 2991],
].map(([id, x, z]) => ({ id, x, z }));

describe('the rides between beacons', () => {
  it('are the legs of the tour', () => {
    const { order } = tourOf(BEACON_SITES);
    const legs = legsOf({ x: 0, z: 0 }, BEACON_SITES).map((l) => l.id.split('>').sort().join());
    for (let i = 0; i + 1 < order.length; i++) expect(legs).toContain([order[i], order[i + 1]].sort().join());
  });
});

// The plan must hold wherever the beacons stand: today's sites, and the old ones drawn in.
describe.each([['today', BEACON_SITES, 1], ['old', OLD_SITES, 1], ['old', OLD_SITES, 0.7], ['old', OLD_SITES, 0.5]])('building sites with the beacons of %s', (_, from, k) => {
  const beacons = from.map((b) => ({ id: b.id, x: b.x * k, z: b.z * k }));
  const plan = () => drain(planStructures(world, { seed: WORLD_SEED, beacons, camp: { x: 0, z: 0 }, avoid }));
  let sites;
  beforeAll(() => {
    sites = plan();
  });

  it('is the same every time', () => {
    expect(JSON.stringify(plan())).toBe(JSON.stringify(sites));
  });

  it('has one town, one way-station and ten or more lone works', () => {
    expect(sites.filter((s) => s.kind === 'town').length).toBe(1);
    expect(sites.filter((s) => s.kind === 'station').length).toBe(1);
    expect(sites.filter((s) => s.kind === 'lone').length).toBeGreaterThanOrEqual(10);
    expect(new Set(sites.filter((s) => s.kind === 'lone').map((s) => s.type)).size).toBe(4);
    expect(sites[0].buildings.length).toBeGreaterThan(45);
  });

  it('keeps clear of camp, beacons, other landmarks, bloom fields, rock and each other', () => {
    for (const s of sites) {
      expect(Math.hypot(s.x, s.z)).toBeGreaterThanOrEqual(RULES.camp);
      for (const b of beacons) expect(Math.hypot(s.x - b.x, s.z - b.z)).toBeGreaterThanOrEqual(RULES.beacon);
      for (const a of [...avoid, ...FIELD_TABLE]) expect(Math.hypot(s.x - a.x, s.z - a.z)).toBeGreaterThanOrEqual(a.r + RULES.clear);
      expect(surfaceAt(s.x, s.z)).toBe('sand');
      expect(rockDistance(s.x, s.z)).toBeGreaterThan(s.kind === 'town' ? s.r : 25);
      for (const o of sites) if (o !== s) expect(Math.hypot(o.x - s.x, o.z - s.z)).toBeGreaterThan(o.keep + s.keep + 60);
    }
  });

  it('never blocks a ride: no keep-out disc touches the corridor of a route', () => {
    for (const rt of [...routesOf({ x: 0, z: 0 }, beacons), ...legsOf({ x: 0, z: 0 }, beacons)]) for (const s of sites) expect(routeDistance(rt, s.x, s.z) - s.keep).toBeGreaterThanOrEqual(RULES.corridor - 1e-6);
  });

  it('can be seen from the saddle: town and way-station from at least 60% of their route', () => {
    for (const s of sites) if (s.kind !== 'lone') expect(s.seen).toBeGreaterThanOrEqual(0.6);
  });
});
