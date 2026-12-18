import { describe, it, expect, beforeAll } from 'vitest';
import {
  WORLD_SEED,
  BEACON_SITES,
  WATER_LEVEL,
  REGION_INDEX,
  heightAt,
  normalAt,
  surfaceAt,
  rockDistance,
  regionAt,
} from '../src/world/heightfield.js';
import {
  computeDressingLayout,
  planSkeletons,
  ribPoint,
  collidersOf,
  landmarksOf,
  hash32,
  PIECE,
} from '../src/world/dressing.js';

const world = { heightAt, normalAt, surfaceAt, rockDistance, regionAt };
const opts = { seed: WORLD_SEED, beacons: BEACON_SITES, camp: { x: 0, z: 0 }, waterLevel: WATER_LEVEL };

function drain(gen) {
  let r = gen.next();
  while (!r.done) r = gen.next();
  return r.value;
}

const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

let layout;
beforeAll(() => {
  layout = computeDressingLayout(world, opts);
});

describe('hash32', () => {
  it('is deterministic and depends on every input', () => {
    expect(hash32(1, 2, 3, 4)).toBe(hash32(1, 2, 3, 4));
    expect(hash32(1, 2, 3, 4)).not.toBe(hash32(1, 2, 3, 5));
    expect(hash32(1, 2, 3, 4)).not.toBe(hash32(2, 2, 3, 4));
    expect(hash32(1, 2, 3, 4)).toBeGreaterThanOrEqual(0);
  });
});

describe('dressing layout', () => {
  it('is identical across calls', () => {
    const again = computeDressingLayout(world, opts);
    const digest = (l) =>
      JSON.stringify({
        s: l.skeletons.map((s) => [s.x, s.z, s.yaw, s.ribs.length]),
        r: l.ruins.map((r) => [r.x, r.z, r.pieces.length]),
        c: l.cairns.map((c) => [c.x, c.z, c.stones.length]),
        w: l.wrecks.map((w) => [w.x, w.z, w.sledges.length]),
        o: [l.oasis.palms.length, l.oasis.reeds.length, l.oasis.palms[0].x],
      });
    expect(digest(again)).toBe(digest(layout));
  });

  it('changes with the seed', () => {
    const a = drain(planSkeletons(world, WORLD_SEED, []));
    const b = drain(planSkeletons(world, WORLD_SEED + 1, []));
    expect(a[0].x).not.toBe(b[0].x);
  });
});

describe('The Ribs', () => {
  it('places 4 skeletons at least 900 m apart deep in the Ribs, on sand', () => {
    const sk = layout.skeletons;
    expect(sk.length).toBe(4);
    for (let i = 0; i < sk.length; i++) {
      expect(regionAt(sk[i].x, sk[i].z).weights[REGION_INDEX.ribs]).toBeGreaterThan(0.6);
      expect(surfaceAt(sk[i].x, sk[i].z)).toBe('sand');
      for (let j = i + 1; j < sk.length; j++) expect(dist(sk[i], sk[j])).toBeGreaterThanOrEqual(900);
      expect(sk[i].length).toBeGreaterThanOrEqual(224);
      expect(sk[i].length).toBeLessThanOrEqual(480);
    }
  });

  it('builds 9-13 rib pairs, 38-72 m tall, feet 45-65 m out, tips 10-25 m apart', () => {
    const p = { x: 0, y: 0, z: 0 };
    for (const s of layout.skeletons) {
      expect(s.ribs.length % 2).toBe(0);
      expect(s.ribs.length / 2).toBeGreaterThanOrEqual(9);
      expect(s.ribs.length / 2).toBeLessThanOrEqual(13);
      for (const rib of s.ribs) {
        expect(rib.H).toBeGreaterThanOrEqual(38);
        expect(rib.H).toBeLessThanOrEqual(72);
        expect(rib.L).toBeGreaterThanOrEqual(43);
        expect(rib.L).toBeLessThanOrEqual(67);
        expect(rib.gap).toBeGreaterThanOrEqual(10);
        expect(rib.gap).toBeLessThanOrEqual(25);
        // The foot starts 6 m under the sand; the tip curls in over the nave.
        ribPoint(rib, 0, p);
        expect(p.y).toBeCloseTo(rib.footY - 6, 5);
        ribPoint(rib, 1, p);
        const lateral = Math.abs(-(p.x - rib.ox) * rib.dz + (p.z - rib.oz) * rib.dx);
        expect(lateral).toBeCloseTo(rib.gap / 2, 5);
        expect(p.y).toBeGreaterThan(rib.spineY + 0.9 * rib.H);
      }
    }
  });

  it('keeps the nave clear: rib-foot colliders stay outside 40 m of the spine', () => {
    const p = { x: 0, y: 0, z: 0 };
    for (const s of layout.skeletons) {
      const dx = Math.cos(s.yaw);
      const dz = Math.sin(s.yaw);
      for (const rib of s.ribs) {
        for (let t = 0; t <= 0.3; t += 0.02) {
          ribPoint(rib, t, p);
          if (p.y < rib.footY) continue;
          expect(Math.abs(-(p.x - s.x) * dz + (p.z - s.z) * dx)).toBeGreaterThan(40);
          break;
        }
      }
    }
  });
});

describe('ruins', () => {
  it('places 5 flat sites near region borders, 1500 m apart', () => {
    const n = { x: 0, y: 0, z: 0 };
    expect(layout.ruins.length).toBe(5);
    for (const r of layout.ruins) {
      const reg = regionAt(r.x, r.z);
      expect(reg.weights[reg.index]).toBeLessThanOrEqual(0.9);
      expect(normalAt(r.x, r.z, n).y).toBeGreaterThan(0.95);
      expect(['water', 'salt']).not.toContain(surfaceAt(r.x, r.z));
      for (const o of layout.ruins) if (o !== r) expect(dist(o, r)).toBeGreaterThanOrEqual(1500);
    }
  });

  it('has every piece type, standing columns and pieces close to the ground', () => {
    for (const r of layout.ruins) {
      const types = new Set(r.pieces.map((p) => p.t));
      for (const t of Object.values(PIECE)) expect(types.has(t)).toBe(true);
      for (const p of r.pieces) {
        expect(dist(p, r)).toBeLessThan(60);
        expect(p.y).toBeGreaterThan(p.ground - 1);
        expect(p.y).toBeLessThan(p.ground + 9);
      }
    }
  });
});

describe('cairns', () => {
  it('lines the way from camp to the nearest beacon every 290-410 m, and rings every beacon', () => {
    const near = [...BEACON_SITES].sort((a, b) => Math.hypot(a.x, a.z) - Math.hypot(b.x, b.z))[0];
    const line = layout.cairns.slice(0, layout.cairns.length - 3 * BEACON_SITES.length);
    expect(line.length).toBeGreaterThan(3);
    for (let i = 1; i < line.length; i++) {
      const d = dist(line[i], line[i - 1]);
      expect(d).toBeGreaterThan(290 - 80);
      expect(d).toBeLessThan(410 + 80);
    }
    expect(dist(line[line.length - 1], near)).toBeLessThan(700);
    const rings = layout.cairns.slice(line.length);
    for (let i = 0; i < BEACON_SITES.length; i++) {
      for (let k = 0; k < 3; k++) {
        const d = dist(rings[i * 3 + k], BEACON_SITES[i]);
        expect(d).toBeGreaterThan(100);
        expect(d).toBeLessThan(140);
      }
    }
  });

  it('stacks 5-9 stones 1.2-2.0 m tall, widest at the bottom, with a rag under the top', () => {
    for (const c of layout.cairns) {
      expect(c.stones.length).toBeGreaterThanOrEqual(5);
      expect(c.stones.length).toBeLessThanOrEqual(9);
      expect(c.height).toBeGreaterThanOrEqual(1.2);
      expect(c.height).toBeLessThanOrEqual(2.0);
      expect(c.stones[0].w).toBeGreaterThan(c.stones[c.stones.length - 1].w);
      expect(c.rag.y).toBeGreaterThan(c.y);
      expect(surfaceAt(c.x, c.z)).not.toBe('water');
    }
  });
});

describe('caravan wrecks', () => {
  it('places 6 wrecks on sand, 500 m or more from rock and 900 m apart', () => {
    expect(layout.wrecks.length).toBe(6);
    for (const w of layout.wrecks) {
      expect(surfaceAt(w.x, w.z)).toBe('sand');
      expect(rockDistance(w.x, w.z)).toBeGreaterThanOrEqual(500);
      expect(w.sledges.length).toBeGreaterThanOrEqual(1);
      expect(w.sledges.length).toBeLessThanOrEqual(3);
      for (const s of w.sledges) {
        expect(Math.abs(s.roll)).toBeGreaterThanOrEqual((10 * Math.PI) / 180 - 1e-9);
        expect(Math.abs(s.roll)).toBeLessThanOrEqual((25 * Math.PI) / 180 + 1e-9);
        expect(s.bury).toBeGreaterThanOrEqual(0.4);
        expect(s.bury).toBeLessThanOrEqual(0.6);
      }
      for (const o of layout.wrecks) if (o !== w) expect(dist(o, w)).toBeGreaterThanOrEqual(900);
    }
  });
});

describe('Tharn Hollow oasis', () => {
  it('bakes depth that matches the heightfield and covers the water', () => {
    const o = layout.oasis;
    expect(o).not.toBeNull();
    expect(o.level).toBe(WATER_LEVEL);
    const N = o.N;
    let wet = 0;
    for (let j = 0; j < N; j += 7) {
      for (let i = 0; i < N; i += 7) {
        const x = o.minX + ((i + 0.5) / N) * (o.maxX - o.minX);
        const z = o.maxZ - ((j + 0.5) / N) * (o.maxZ - o.minZ);
        expect(o.depth[j * N + i]).toBeCloseTo(o.level - heightAt(x, z), 4);
        if (o.depth[j * N + i] > 0) wet++;
      }
    }
    expect(wet).toBeGreaterThan(10);
  });

  it('puts 40-70 palms on dry ground within 25 m of the water, reeds at the waterline', () => {
    const o = layout.oasis;
    expect(o.palms.length).toBeGreaterThanOrEqual(40);
    expect(o.palms.length).toBeLessThanOrEqual(70);
    for (const p of o.palms) {
      expect(p.y).toBeGreaterThan(o.level + 0.2);
      let near = false;
      for (let a = 0; a < 24 && !near; a++) {
        for (const r of [8, 16, 26]) {
          if (heightAt(p.x + Math.cos((a / 24) * Math.PI * 2) * r, p.z + Math.sin((a / 24) * Math.PI * 2) * r) < o.level) near = true;
        }
      }
      expect(near).toBe(true);
    }
    expect(o.reeds.length).toBeGreaterThan(20);
    for (const r of o.reeds) expect(Math.abs(r.y - o.level)).toBeLessThan(0.45);
  });
});

describe('landmarks and colliders', () => {
  it('lists every landmark and gives every solid piece a collider', () => {
    const lm = landmarksOf(layout);
    const count = (t) => lm.filter((l) => l.type === t).length;
    expect(count('skeleton')).toBe(4);
    expect(count('ruin')).toBe(5);
    expect(count('wreck')).toBe(6);
    expect(count('oasis')).toBe(1);
    expect(count('cairn')).toBe(layout.cairns.length);
    const cols = collidersOf(layout);
    const ribs = layout.skeletons.reduce((n, s) => n + s.ribs.length, 0);
    expect(cols.length).toBeGreaterThan(ribs + layout.oasis.palms.length);
    for (const c of cols) expect(c.r).toBeGreaterThan(0);
  });
});
