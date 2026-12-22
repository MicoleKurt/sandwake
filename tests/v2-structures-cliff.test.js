import { beforeAll, describe, expect, it } from 'vitest';
import { WORLD_SEED, BEACON_SITES, heightAt, normalAt, surfaceAt, rockDistance, regionAt } from '../src/world/heightfield.js';
import { planLandmarks, shapeFormation, walkableGroundAt } from '../src/world/scatter.js';
import { cliffCandidates, planCliff, TERRACES } from '../src/world/structures/cliff.js';
import { routesOf, legsOf, routeDistance } from '../src/world/structures/plan.js';
import { buildBuilding, DETAIL, Mesher } from '../src/world/structures/kit.js';
import { createSolidGrid, solidsOf } from '../src/world/structures/collide.js';

const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt, seed: WORLD_SEED };
const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
const routes = routesOf({ x: 0, z: 0 }, BEACON_SITES);
const legs = legsOf({ x: 0, z: 0 }, BEACON_SITES);
let site, opts, cand;
beforeAll(() => {
  const marks = run(planLandmarks(world)).map((s) => ({ type: s.kind, x: s.x, z: s.z, r: s.r * s.stretch, spec: s }));
  for (cand of cliffCandidates(marks, { routes, legs, beacons: BEACON_SITES, avoid: [] })) {
    const shape = run(shapeFormation(world, cand.m.spec));
    const m = cand.m, n = shape.block.length;
    opts = {
      groundAt: (x, z) => walkableGroundAt(world, [shape], x, z), sandAt: heightAt, blocked: () => false, routes, seed: WORLD_SEED,
      radiusAt: (x, z) => shape.block[Math.floor((((Math.atan2(z - m.z, x - m.x) / (2 * Math.PI)) % 1) + 1) % 1 * n) % n],
    };
    site = planCliff(cand, opts);
    if (site) break;
  }
}, 120000);

describe('the settlement at the rock', () => {
  it('finds a butte, clear of every route, and is the same every time', () => {
    expect(site).toBeTruthy();
    for (const r of [...routes, ...legs]) expect(routeDistance(r, site.x, site.z)).toBeGreaterThanOrEqual(45 + site.keep);
    const again = planCliff(cand, opts);
    expect(again.buildings.length).toBe(site.buildings.length);
    expect(again.floors).toEqual(site.floors);
    expect(site.buildings.filter((b) => b.walls.length > 2).length).toBeGreaterThanOrEqual(8);
  });

  it('steps up in terraces a wall can hold, with the back row set into the rock', () => {
    for (let i = 1; i < 3; i++) {
      expect(site.floors[i] - site.floors[i - 1]).toBeGreaterThan(2.5);
      expect(site.floors[i] - site.floors[i - 1]).toBeLessThan(5.3);
    }
    // The floors cover their terraces and nothing in front of them.
    for (let i = 0; i < 3; i++) {
      const p = site.at(0, TERRACES[i].q - 1);
      expect(site.ground(p[0], p[1])).toBeGreaterThanOrEqual(site.floors[i] - 1e-6);
    }
    const f = site.at(28, TERRACES[0].q + 6);
    expect(site.ground(f[0], f[1])).toBeLessThan(site.floors[0] - 0.4);
  });

  it('founds every terrace wall on the ground in front of it, not on its own floor', () => {
    const Y = (x, z) => opts.groundAt(site.x + x, site.z + z) - site.y;
    let n = 0;
    for (const b of site.buildings) {
      if (b.walls.length !== 1 || b.kind !== 'wall') continue;
      const w = b.walls[0], L = Math.hypot(w.bx - w.ax, w.bz - w.az);
      const nx = ((w.bz - w.az) / L) * 0.35, nz = (-(w.bx - w.ax) / L) * 0.35;
      const floor = w.y0 + w.h - 0.72;
      for (const t of [0.2, 0.5, 0.8]) {
        const x = w.ax + (w.bx - w.ax) * t, z = w.az + (w.bz - w.az) * t;
        const low = Math.min(site.ground(x + nx, z + nz), site.ground(x - nx, z - nz));
        if (Math.min(Y(x + nx, z + nz), Y(x - nx, z - nz)) > floor - 1) continue;
        if (L < 3 && low > floor - 0.8) continue; // the head of the stair
        expect(low).toBeLessThan(floor - 0.3);
        n++;
      }
    }
    expect(n).toBeGreaterThan(40);
  });

  it('lets the Caller climb every stair and stops him at the walls beside it', () => {
    const grid = createSolidGrid();
    for (const s of solidsOf(site, site.ground)) grid.add(s);
    const go = (x, z, dx, dz, dist) => {
      const p = { x: site.x + x, y: 0, z: site.z + z }, v = { x: 0, z: 0 };
      let y = site.ground(x, z), step = 0;
      p.y = site.y + y;
      for (let t = 0; t < dist / 0.13; t++) {
        v.x = dx * 3.9;
        v.z = dz * 3.9;
        p.x += v.x / 30;
        p.z += v.z / 30;
        grid.push(p, v);
        const h = site.ground(p.x - site.x, p.z - site.z);
        step = Math.max(step, h - y);
        y = h;
        p.y = site.y + y;
      }
      return { y, step };
    };
    site.stairs.forEach((s, i) => {
      const c = Math.cos(s.yaw), n = Math.sin(s.yaw);
      const up = go(s.x + c * (s.len + 0.8), s.z + n * (s.len + 0.8), -c, -n, s.len + 2.4);
      expect(up.y).toBeCloseTo(site.floors[i], 1);
      expect(up.step).toBeLessThan(0.45);
      // Three metres to the side there is only the wall.
      const x = s.x - n * 3.4 + c * 2, z = s.z + c * 3.4 + n * 2;
      if (site.ground(x, z) < site.floors[i] - 1) expect(go(x, z, -c, -n, 4).y).toBeLessThan(site.floors[i] - 0.5);
    });
  });

  it('stops him at the side of a stair instead of lifting him onto it', () => {
    const grid = createSolidGrid();
    for (const q of solidsOf(site, site.ground)) grid.add(q);
    let tries = 0, lift = 0;
    for (const s of site.stairs) {
      const c = Math.cos(s.yaw), n = Math.sin(s.yaw);
      for (const g of [-1, 1]) for (let u = 0.4; u < s.len - 0.3; u += 0.3) {
        const p = { x: site.x + s.x + c * u - n * g * 2.2, y: 0, z: site.z + s.z + n * u + c * g * 2.2 }, v = { x: 0, z: 0 };
        p.y = site.y + site.ground(p.x - site.x, p.z - site.z);
        tries++;
        for (let k = 0; k < 60; k++) {
          p.x += (n * g * 3.5) / 60;
          p.z -= (c * g * 3.5) / 60;
          grid.push(p, v);
          const y = site.y + site.ground(p.x - site.x, p.z - site.z);
          lift = Math.max(lift, y - p.y);
          p.y = y;
        }
      }
    }
    expect(tries).toBeGreaterThan(30);
    expect(lift).toBeLessThan(0.75);
  });

  it('builds finite meshes inside the triangle limits', () => {
    const limit = [100000, 20000, 3000];
    for (let l = 0; l < 3; l++) {
      const m = new Mesher(site.ground);
      for (const b of site.buildings) buildBuilding(m, b, DETAIL[l]);
      const g = m.build();
      expect(g.triangles).toBeLessThan(limit[l]);
      expect(g.position.every(Number.isFinite)).toBe(true);
    }
  });
});
