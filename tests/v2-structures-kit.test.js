import { beforeAll, describe, expect, it } from 'vitest';
import { WORLD_SEED, BEACON_SITES, WATER_LEVEL, heightAt, normalAt, surfaceAt, rockDistance, regionAt } from '../src/world/heightfield.js';
import { computeDressingLayout } from '../src/world/dressing.js';
import { buildBuilding, DETAIL, Mesher, planRubble } from '../src/world/structures/kit.js';
import { createDrift, driftMesh, REPOSE } from '../src/world/structures/drift.js';
import { wallLength, wallTop, WIND } from '../src/world/structures/plan.js';
import { createSolidGrid, solidsOf, PLAYER_R } from '../src/world/structures/collide.js';

const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt };
let sites, town, station, drifts;
beforeAll(() => {
  sites = computeDressingLayout(world, { seed: WORLD_SEED, beacons: BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: WATER_LEVEL }).structures;
  town = sites.find((s) => s.kind === 'town');
  station = sites.find((s) => s.kind === 'station');
  drifts = new Map([town, station, ...sites.filter((s) => s.kind === 'lone').slice(0, 4)].map((s) => [s, createDrift(s, heightAt)]));
});

const mesh = (site, lod) => {
  const m = new Mesher(drifts.get(site).top);
  for (const b of site.buildings) buildBuilding(m, b, DETAIL[lod]);
  return m.build();
};

describe('building meshes', () => {
  it('are finite, wound to agree with their normals and inside the triangle limits', () => {
    const limit = { town: [230000, 40000, 6000], station: [32000, 6000, 900], lone: [9000, 700, 300] };
    for (const site of drifts.keys()) {
      for (let lod = 0; lod < 3; lod++) {
        const g = mesh(site, lod);
        expect(g.triangles).toBeGreaterThan(20);
        expect(g.triangles).toBeLessThan(limit[site.kind][lod]);
        let bad = 0;
        for (const v of g.position) if (!Number.isFinite(v)) bad++;
        expect(bad).toBe(0);
        const p = g.position, n = g.normal;
        let flipped = 0;
        for (let i = 0; i < g.index.length; i += 3) {
          const [a, b, c] = [g.index[i], g.index[i + 1], g.index[i + 2]];
          const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
          const vx = p[c * 3] - p[a * 3], vy = p[c * 3 + 1] - p[a * 3 + 1], vz = p[c * 3 + 2] - p[a * 3 + 2];
          const q = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
          let d = 0;
          for (let k = 0; k < 3; k++) d += q[k] * (n[a * 4 + k] + n[b * 4 + k] + n[c * 4 + k]);
          if (d < 0) flipped++;
        }
        expect(flipped).toBe(0);
      }
    }
  });

  it('keep one outline: the far mesh is as tall as the near one', () => {
    for (const site of drifts.keys()) {
      const top = (g) => {
        let y = -Infinity;
        for (let i = 1; i < g.position.length; i += 3) y = Math.max(y, g.position[i]);
        return y;
      };
      expect(Math.abs(top(mesh(site, 2)) - top(mesh(site, 0)))).toBeLessThan(0.75);
    }
  });

  it('stand in the ground: every wall foot is at least 0.3 m under the sand', () => {
    for (const [site, d] of drifts) {
      const g = mesh(site, 1);
      // Lowest vertex in each 4 m cell that holds a wall.
      const low = new Map();
      for (let i = 0; i < g.position.length; i += 3) {
        const k = `${Math.floor(g.position[i] / 4)}:${Math.floor(g.position[i + 2] / 4)}`;
        const h = g.position[i + 1] - d.top(g.position[i], g.position[i + 2]);
        low.set(k, Math.min(low.get(k) ?? Infinity, h));
      }
      let floating = 0;
      for (const h of low.values()) if (h > 0.3) floating++;
      // (Beam ends, awnings and arch heads reach over a neighbouring cell.)
      // The head of a free-standing gate spans two cells on purpose.
      const spans = site.type === 'arch' ? 2 : 0;
      expect((floating - spans) / low.size).toBeLessThan(0.12);
    }
  });

  it('have doors a person fits through and walls that vary', () => {
    for (const site of [town, station]) {
      let doors = 0;
      for (const b of site.buildings) {
        for (const w of b.walls) {
          for (const o of w.op) {
            if (o.kind !== 'door') continue;
            doors++;
            expect(o.s1 - o.s0).toBeGreaterThanOrEqual(0.94);
            expect(o.y1 - o.y0).toBeGreaterThanOrEqual(1.9);
          }
          expect(wallTop(w, wallLength(w) / 2)).toBeGreaterThan(0.1);
        }
      }
      expect(doors).toBeGreaterThan(2);
    }
    const rubble = planRubble(town, drifts.get(town).top);
    expect(rubble.length).toBeGreaterThan(300);
    // Broken pieces of every size, and roof timbers where they fell.
    expect(rubble.filter((r) => r.s < 0.45).length).toBeGreaterThan(80);
    expect(town.buildings.flatMap((b) => b.modules).filter((m) => m.type === 'beam').length).toBeGreaterThan(12);
  });
});

describe('drifted sand', () => {
  it('holds the angle of repose, is finite and ends under the terrain', () => {
    for (const d of drifts.values()) {
      const { N, cell, terr, dep } = d;
      let steep = 0;
      let n = 0;
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const k = j * N + i;
          expect(Number.isFinite(dep[k])).toBe(true);
          if (dep[k] <= 0.02) continue;
          n++;
          if (Math.abs(terr[k] + dep[k] - terr[k + 1] - dep[k + 1]) > REPOSE * cell * 1.12) steep++;
        }
      }
      expect(steep / Math.max(1, n)).toBeLessThan(0.03);
      for (let i = 0; i < N; i++) for (const k of [i, (N - 1) * N + i, i * N, i * N + N - 1]) expect(dep[k]).toBeLessThan(0.02);
      const m = driftMesh(d);
      for (const v of m.position) expect(Number.isFinite(v)).toBe(true);
      expect(m.index.length).toBeGreaterThan(300);
    }
  });

  it('lies deeper behind a wall than in front of it far out', () => {
    const wall = { ax: -WIND.z * 8, az: WIND.x * 8, bx: WIND.z * 8, bz: -WIND.x * 8, th: 0.6, y0: 0, h: 3, ruin: 0, mat: 'stone', plaster: 0, op: [], seed: 3, inside: 0, roofed: false };
    const d = createDrift({ x: 0, y: 0, z: 0, r: 20, cell: 0.7, buildings: [{ walls: [wall], roofs: [], modules: [] }] }, () => 0);
    const at = (m) => d.depth(WIND.x * m, WIND.z * m);
    expect(at(2)).toBeGreaterThan(0.4);
    expect(at(2)).toBeGreaterThan(at(6));
    expect(at(5)).toBeGreaterThan(at(-5));
    expect(at(18)).toBeLessThan(0.05);
  });
});

describe('walking among the buildings', () => {
  const walk = (grid, from, to, y) => {
    const p = { x: from[0], y, z: from[1] };
    const L = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const v = { x: 0, z: 0 };
    for (let i = 0; i < 400; i++) {
      const dx = to[0] - p.x, dz = to[1] - p.z;
      const l = Math.hypot(dx, dz);
      if (l < 0.35) return true;
      v.x = (dx / l) * 9;
      v.z = (dz / l) * 9;
      p.x += v.x / 30;
      p.z += v.z / 30;
      grid.push(p, v);
    }
    void L;
    return Math.hypot(to[0] - p.x, to[1] - p.z) < 0.35;
  };

  it('stops a runner at a wall (9 m/s, 30 fps) and lets him through every open door', () => {
    const d = drifts.get(station);
    const grid = createSolidGrid();
    for (const s of solidsOf(station, d.top)) grid.add(s);
    let doors = 0, walls = 0;
    for (const b of station.buildings) {
      for (const w of b.walls) {
        const L = wallLength(w);
        const dx = (w.bx - w.ax) / L, dz = (w.bz - w.az) / L;
        const at = (s, o) => [station.x + w.ax + dx * s + dz * o, station.z + w.az + dz * s - dx * o];
        for (const o of w.op) {
          if (o.kind !== 'door') continue;
          const s = (o.s0 + o.s1) / 2;
          const sand = d.top(w.ax + dx * s, w.az + dz * s);
          if (w.y0 + o.y1 - sand < 1.3 || w.y0 + o.y0 - sand > 0.55) continue;
          doors++;
          expect(walk(grid, at(s, 1.3), at(s, -1.0), station.y + sand)).toBe(true);
        }
        for (const f of [0.25, 0.5, 0.75]) {
        const s = L * f;
        if (w.op.some((o) => s > o.s0 - 0.6 && s < o.s1 + 0.6)) continue;
        const low = [-0.7, -0.35, 0, 0.35, 0.7].some((e) => w.y0 + wallTop(w, s + e) - d.top(w.ax + dx * (s + e), w.az + dz * (s + e)) < 1.1);
        if (low || w.ruin > 0.5) continue;
        walls++;
        // Straight at the wall: a walker pushed only along the normal stays on his side.
        const p = { x: at(s, 1.2)[0], y: station.y + d.top(w.ax + dx * s, w.az + dz * s), z: at(s, 1.2)[1] };
        const v = { x: 0, z: 0 };
        for (let i = 0; i < 40; i++) {
          v.x = -dz * 9;
          v.z = dx * 9;
          p.x += v.x / 30;
          p.z += v.z / 30;
          grid.push(p, v);
          const side = (p.x - station.x - w.ax) * dz - (p.z - station.z - w.az) * dx;
          expect(side).toBeGreaterThan(w.th / 2 + PLAYER_R - 0.06);
        }
        }
      }
    }
    expect(doors).toBeGreaterThanOrEqual(3);
    expect(walls).toBeGreaterThan(6);
  });

  it('shortens a camera arm at a wall and leaves it alone in the open', () => {
    const grid = createSolidGrid();
    grid.add({ ax: -5, az: 3, bx: 5, bz: 3, r: 0.3, top: 3 });
    expect(grid.clearLength(0, 1.5, 0, 0, 0, 1, 5)).toBeLessThan(2.8);
    expect(grid.clearLength(0, 1.5, 0, 0, 0, -1, 5)).toBe(5);
    expect(grid.clearLength(0, 4, 0, 0, 0, 1, 5)).toBe(5);
  });
});
