import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WORLD_SEED, BEACON_SITES, WATER_LEVEL, heightAt, normalAt, surfaceAt, rockDistance, regionAt } from '../src/world/heightfield.js';
import { computeDressingLayout, ruinDiscs } from '../src/world/dressing.js';
import { groundLook } from '../src/world/structures/propSand.js';
import { brokenTop } from '../src/world/structures/kit.js';
import { LAYER, TILE_M, rubbleCourses } from '../src/world/structures/masonGen.js';
import { MAT, routesOf, legsOf, routeDistance } from '../src/world/structures/plan.js';
import { safeNormals } from '../src/world/beaconLook/emit.js';

const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};

describe('blown sand', () => {
  it('takes the look of the ground under every vertex', () => {
    const g = new THREE.PlaneGeometry(40, 40, 20, 20).rotateX(-Math.PI / 2);
    // A look that changes across the mesh, as at the edge of a red field.
    const look = (x, z, out = { look: [0, 0, 0, 0], surf: [0, 0, 0, 0], noise: [0, 0] }) => {
      out.look[0] = (x - 480) / 40;
      out.look[2] = (z + 720) / 40;
      out.surf[1] = 0.5;
      out.noise[1] = 0.25;
      return out;
    };
    run(groundLook(g, 500, -700, look));
    const p = g.attributes.position, a = g.attributes.aPropLook, s = g.attributes.aPropSurf, n = g.attributes.aPropNoise;
    for (let i = 0; i < p.count; i += 7) {
      expect(a.getX(i)).toBeCloseTo((p.getX(i) + 20) / 40, 1);
      expect(a.getZ(i)).toBeCloseTo((p.getZ(i) + 20) / 40, 1);
      expect(s.getY(i)).toBeCloseTo(0.5, 1);
      expect(n.getY(i)).toBeCloseTo(0.25, 1);
    }
  });
});

describe('blown sand without a place', () => {
  it('fails loudly instead of painting default sand', () => {
    const g = new THREE.PlaneGeometry(4, 4);
    const nowhere = (x, z) => ({ look: [NaN, NaN, NaN, NaN], surf: [NaN, NaN, NaN, NaN], noise: [NaN, NaN], x, z });
    expect(() => run(groundLook(g, 0, 0, nowhere))).toThrow(/no ground/);
  });
});

describe('broken stone walls', () => {
  it('lose whole stones: the top steps from joint to joint and never exceeds the wall', () => {
    const TILE = TILE_M[LAYER.RUBBLE];
    const beds = rubbleCourses().map((r) => r.y1 * TILE);
    for (let seed = 1; seed < 30; seed++) {
      const w = { ax: 0, az: 0, bx: 9, bz: 0, th: 0.5, y0: 0, h: 2.6, ruin: 0.6, mat: MAT.STONE, plaster: 0, op: [], seed: seed * 7919, inside: 0 };
      const t = brokenTop(w, 0, 9, 9, 3.3, 0.12);
      expect(t[0].s0).toBe(0);
      expect(t[t.length - 1].s1).toBeCloseTo(9, 6);
      for (let i = 0; i < t.length; i++) {
        if (i) expect(t[i].s0).toBe(t[i - 1].s1);
        expect(t[i].h).toBeLessThan(w.h + 0.4);
        const h = t[i].h % TILE;
        const onBed = beds.some((b) => Math.abs(h - b) < 2e-3 || Math.abs(h - b + TILE) < 2e-3 || h < 2e-3);
        // Lone stacks are cut down to just over their neighbours.
        if (!onBed && t[i].h > 0.06) expect(t[i].s1 - t[i].s0).toBeLessThanOrEqual(0.9);
      }
    }
  });
});

describe('column ruins', () => {
  it('push the Waker aside only where no route needs the room', () => {
    const layout = computeDressingLayout({ heightAt, normalAt, surfaceAt, rockDistance, regionAt }, { seed: WORLD_SEED, beacons: BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: WATER_LEVEL });
    const routes = [...routesOf({ x: 0, z: 0 }, BEACON_SITES), ...legsOf({ x: 0, z: 0 }, BEACON_SITES)];
    const discs = ruinDiscs(layout, BEACON_SITES);
    expect(discs.length).toBeLessThanOrEqual(layout.ruins.length);
    for (const d of discs) for (const r of routes) expect(routeDistance(r, d.x, d.z)).toBeGreaterThanOrEqual(45 + d.keep);
  }, 60000);
});

describe('normals', () => {
  it('have a direction everywhere: one NaN pixel blackens the whole bloom', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0]), 3));
    expect(safeNormals(g)).toBe(1);
    expect(g.attributes.normal.getY(0)).toBe(1);
    expect(g.attributes.normal.getX(1)).toBe(1);
  });
});
