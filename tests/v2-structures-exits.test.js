import { beforeAll, describe, expect, it } from 'vitest';
import { WORLD_SEED, BEACON_SITES, WATER_LEVEL, heightAt, normalAt, surfaceAt, rockDistance, regionAt } from '../src/world/heightfield.js';
import { computeDressingLayout } from '../src/world/dressing.js';
import { planLandmarks, shapeFormation, walkableGroundAt } from '../src/world/scatter.js';
import { cliffCandidates, planCliff } from '../src/world/structures/cliff.js';
import { routesOf, legsOf } from '../src/world/structures/plan.js';
import { createDrift } from '../src/world/structures/drift.js';
import { createSolidGrid, solidsOf } from '../src/world/structures/collide.js';

/** Metres between the points tried, and how high his feet come in a jump (5.4 m/s, 20 m/s2). */
const STEP = 0.1;
const JUMP = 0.73;

/**
 * Free standing areas of a site that no jump gets out of: [m2, x, z], largest first. Tried with
 * the feet at the top of a jump everywhere, so what stays closed is closed for good.
 */
function closedRooms(site, rock = () => false) {
  const drift = site.ground ? { top: site.ground } : createDrift(site, heightAt);
  const grid = createSolidGrid();
  for (const s of solidsOf(site, drift.top)) grid.add(s);
  const R = site.r + 4;
  const N = Math.ceil((2 * R) / STEP);
  // 0 not tried, 1 free, 2 solid, 3 free and seen
  const cell = new Uint8Array(N * N);
  const p = { x: 0, y: 0, z: 0 }, v = { x: 0, z: 0 };
  const free = (k) => {
    if (!cell[k]) {
      const x = site.x - R + (k % N) * STEP, z = site.z - R + Math.floor(k / N) * STEP;
      p.x = x;
      p.z = z;
      p.y = site.y + drift.top(x - site.x, z - site.z) + JUMP;
      grid.push(p, v);
      cell[k] = Math.hypot(p.x - x, p.z - z) < 0.004 && !rock(x, z) ? 1 : 2;
    }
    return cell[k] === 1;
  };
  /** Room to stand: not the footprint of a low wall, which only a jump passes over. */
  const stands = (k) => {
    const x = site.x - R + (k % N) * STEP, z = site.z - R + Math.floor(k / N) * STEP;
    p.x = x;
    p.z = z;
    p.y = site.y + drift.top(x - site.x, z - site.z);
    grid.push(p, v);
    return Math.hypot(p.x - x, p.z - z) < 0.004;
  };
  const fill = (k0, count = true) => {
    const todo = [k0];
    cell[k0] = 3;
    let n = 0;
    while (todo.length) {
      const k = todo.pop();
      const i = k % N;
      if (count && stands(k)) n++;
      for (const [q, ok] of [[k - 1, i > 0], [k + 1, i < N - 1], [k - N, k >= N], [k + N, k < N * (N - 1)]]) {
        if (ok && free(q)) {
          cell[q] = 3;
          todo.push(q);
        }
      }
    }
    return n * STEP * STEP;
  };
  // Outside is all that joins the rim of the square round the site.
  for (let i = 0; i < N; i++) for (const k of [i, N * (N - 1) + i, N * i, N * i + N - 1]) if (free(k)) fill(k, false);
  const out = [];
  for (let k = 0; k < N * N; k++) {
    if (!free(k)) continue;
    const m2 = fill(k);
    if (m2 > 0.1) out.push([+m2.toFixed(1), +(site.x - R + (k % N) * STEP).toFixed(1), +(site.z - R + Math.floor(k / N) * STEP).toFixed(1)]);
  }
  return out.sort((a, b) => b[0] - a[0]);
}

describe('rooms of the building sites', () => {
  let sites;
  beforeAll(() => {
    const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt };
    sites = computeDressingLayout(world, { seed: WORLD_SEED, beacons: BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: WATER_LEVEL }).structures;
  }, 60000);

  it.each(['town', 'station', 'lone'])('can all be left again: %s', (kind) => {
    const of = sites.filter((s) => s.kind === kind);
    expect(of.length).toBeGreaterThan(0);
    for (const s of of) expect(closedRooms(s), `${s.kind} at ${s.x.toFixed(0)}, ${s.z.toFixed(0)}`).toEqual([]);
  }, 60000);

  it('can all be left again: the settlement at the rock', () => {
    const run = (g) => {
      let r = g.next();
      while (!r.done) r = g.next();
      return r.value;
    };
    const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt, seed: WORLD_SEED };
    const camp = { x: 0, z: 0 };
    const routes = routesOf(camp, BEACON_SITES), legs = legsOf(camp, BEACON_SITES);
    const marks = run(planLandmarks(world)).map((s) => ({ type: s.kind, x: s.x, z: s.z, r: s.r * s.stretch, spec: s }));
    let site, rock;
    for (const cand of cliffCandidates(marks, { routes, legs, beacons: BEACON_SITES, avoid: [] })) {
      const shape = run(shapeFormation(world, cand.m.spec));
      const m = cand.m, n = shape.block.length;
      const radiusAt = (x, z) => shape.block[Math.floor((((Math.atan2(z - m.z, x - m.x) / (2 * Math.PI)) % 1) + 1) % 1 * n) % n];
      rock = (x, z) => Math.hypot(x - m.x, z - m.z) < radiusAt(x, z) + 0.35;
      site = planCliff(cand, { groundAt: (x, z) => walkableGroundAt(world, [shape], x, z), sandAt: heightAt, blocked: () => false, routes, seed: WORLD_SEED, radiusAt });
      if (site) break;
    }
    expect(site).toBeTruthy();
    expect(closedRooms(site, rock)).toEqual([]);
  }, 60000);
});
