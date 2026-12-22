import { describe, it, expect } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import {
  planLandmarks,
  shapeFormation,
  buildFormationGeometry,
  buildArchGeometry,
  archColliders,
  archParams,
  skirtSurfaceY,
  walkableGroundAt,
  pavementTopAt,
  buildPavementTile,
  tileHasRock,
  planBrinePools,
  REC,
} from '../src/world/scatter.js';
import { jointAt } from '../src/world/rockMaterial.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};
const specs = run(planLandmarks(world));

describe('landmark planning', () => {
  it('is deterministic and places buttes, spires, fins and arches', () => {
    const again = run(planLandmarks(world));
    expect(again.map((s) => [s.kind, s.x, s.z])).toEqual(specs.map((s) => [s.kind, s.x, s.z]));
    const kinds = new Set(specs.map((s) => s.kind));
    for (const k of ['butte', 'spire', 'fin', 'arch', 'tower']) expect(kinds.has(k)).toBe(true);
    expect(specs.filter((s) => s.wrap).length).toBeGreaterThan(10);
  });

  it('keeps First Camp and the beacon sites clear', () => {
    for (const s of specs) {
      expect(Math.hypot(s.x - HF.FIRST_CAMP.x, s.z - HF.FIRST_CAMP.z)).toBeGreaterThan(400);
      for (const b of HF.BEACON_SITES) expect(Math.hypot(s.x - b.x, s.z - b.z)).toBeGreaterThan(140);
    }
  });

  it('keeps landmarks inside the chart (horizon wraps at most 300 m past the edge)', () => {
    for (const s of specs) {
      const m = Math.max(Math.abs(s.x), Math.abs(s.z));
      if (s.wrap) expect(m).toBeLessThanOrEqual(HF.CHART_HALF + 300);
      else expect(m).toBeLessThanOrEqual(HF.CHART_HALF);
    }
    const narrowsArches = specs.filter((s) => s.kind === 'arch' && HF.regionAt(s.x, s.z).id === 'narrows');
    expect(narrowsArches.length).toBeGreaterThanOrEqual(3);
    expect(narrowsArches.length).toBeLessThanOrEqual(6);
  });

  it('stands free formations and arches on exposed rock (seen by surfaceAt and rockDistance)', () => {
    for (const s of specs.filter((q) => !q.wrap)) {
      expect(HF.surfaceAt(s.x, s.z)).toBe('rock');
      const r = s.kind === 'arch' ? s.r + 12 : s.r * s.stretch * 1.1;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        expect(HF.rockDistance(s.x + Math.cos(a) * r, s.z + Math.sin(a) * r)).toBeLessThan(20);
      }
    }
  });
});

describe('formation geometry', () => {
  const wrap = specs.find((s) => s.wrap && s.r > 90) ?? specs.find((s) => s.wrap);
  const shape = run(shapeFormation(world, wrap));

  it('gives 80..300 m tall formations', () => {
    expect(shape.height).toBeGreaterThanOrEqual(80);
    expect(shape.height).toBeLessThanOrEqual(300);
  });

  it('encloses the heightfield butte it wraps (no terrain cliff pokes through the walls)', () => {
    const geo = run(buildFormationGeometry(world, shape, 1));
    const pos = geo.attributes.position.array;
    const rk = geo.attributes.aRock.array;
    let poke = 0;
    let total = 0;
    for (let i = 0; i < pos.length; i += 3) {
      if (rk[(i / 3) * 4 + 3] < 0) continue; // apron
      const rel = (pos[i + 1] - shape.floor) / shape.peak;
      if (rel < 0.25 || rel > 1) continue;
      const dx = pos[i] - wrap.x;
      const dz = pos[i + 2] - wrap.z;
      const r = Math.hypot(dx, dz);
      if (r < 1) continue;
      total++;
      const ox = wrap.x + (dx / r) * (r + 1.5);
      const oz = wrap.z + (dz / r) * (r + 1.5);
      if (HF.heightAt(ox, oz) > pos[i + 1] + 1.5) poke++;
    }
    expect(total).toBeGreaterThan(50);
    expect(poke / total).toBeLessThan(0.03);
  });

  it('builds three LODs from one field with outward normals and finite data', () => {
    const geos = [0, 1, 2].map((l) => run(buildFormationGeometry(world, shape, l)));
    const tris = geos.map((g) => g.index.count / 3);
    expect(tris[0]).toBeGreaterThan(tris[1]);
    expect(tris[1]).toBeGreaterThan(tris[2]);
    expect(tris[0]).toBeLessThan(120000);
    for (const g of geos) {
      const n = g.attributes.normal.array;
      for (let i = 0; i < n.length; i++) expect(Number.isFinite(n[i])).toBe(true);
    }
    // Wall normals point away from the formation axis.
    const g = geos[1];
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    let out = 0;
    let cnt = 0;
    for (let i = 0; i < p.length; i += 3) {
      if (Math.abs(n[i + 1]) > 0.5) continue;
      cnt++;
      if (n[i] * (p[i] - wrap.x) + n[i + 2] * (p[i + 2] - wrap.z) > 0) out++;
    }
    expect(out / cnt).toBeGreaterThan(0.8);
    // Silhouettes agree between LODs: same height span within a few metres.
    for (const q of geos) q.computeBoundingBox();
    expect(Math.abs(geos[0].boundingBox.max.y - geos[2].boundingBox.max.y)).toBeLessThan(0.12 * shape.height);
  }, 30000); // v2-props: ~3 s alone; the default 5 s fails when other tracks load the CPU

  it('walkable ground on the apron is at or above the apron mesh (the Caller does not wade in it)', () => {
    // Walkable band: from the collider outline (block) out to the apron's outer edge.
    const A = shape.rOut.length;
    let checked = 0;
    let proud = 0;
    for (let k = 0; k < A; k++) {
      const phi = (k / A) * Math.PI * 2;
      for (const t of [0.02, 0.2, 0.5, 0.8]) {
        const r = shape.block[k] + 0.5 + t * (shape.rOut[k] - shape.block[k] - 1);
        if (r >= shape.rOut[k] - 0.5) continue;
        const x = wrap.x + Math.cos(phi) * r;
        const z = wrap.z + Math.sin(phi) * r;
        const apron = skirtSurfaceY(world, shape, phi, r);
        if (apron - HF.heightAt(x, z) > 0.5) proud++;
        expect(walkableGroundAt(world, [shape], x, z)).toBeGreaterThanOrEqual(apron - 0.05);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(100);
    // The apron really stands above the heightfield there (what the Caller used to wade in).
    expect(proud).toBeGreaterThan(10);
  });

  it('rests every fallen block on the talus apron (no floating blocks)', () => {
    const recs = shape.talusRecs;
    expect(recs.length / REC.STRIDE).toBeGreaterThan(50);
    for (let o = 0; o < recs.length; o += REC.STRIDE) {
      const x = recs[o + REC.X];
      const z = recs[o + REC.Z];
      const s = recs[o + REC.SCALE];
      const phi = Math.atan2(z - wrap.z, x - wrap.x);
      const surf = skirtSurfaceY(world, shape, phi, Math.hypot(x - wrap.x, z - wrap.z));
      expect(Math.abs(recs[o + REC.GROUND] - surf)).toBeLessThan(0.2 * s + 1e-3);
      const sink = recs[o + REC.GROUND] - recs[o + REC.Y];
      expect(sink).toBeGreaterThanOrEqual(0);
      expect(sink).toBeLessThan(0.45 * s);
      expect(surf).toBeGreaterThanOrEqual(HF.heightAt(x, z) - 1.25);
    }
  });
});

describe('arches', () => {
  const arch = specs.find((s) => s.kind === 'arch');

  it('builds a fin with an open window and buried legs', () => {
    const { geometry, baseY } = run(buildArchGeometry(world, arch, 1));
    geometry.computeBoundingBox();
    expect(geometry.boundingBox.min.y).toBeLessThan(baseY);
    expect(geometry.boundingBox.max.y).toBeGreaterThan(baseY + arch.height * 0.9);
    // No vertex inside the middle of the window.
    const P = archParams(arch);
    const p = geometry.attributes.position.array;
    let inside = 0;
    for (let i = 0; i < p.length; i += 3) {
      const dx = p[i] - arch.x;
      const dz = p[i + 2] - arch.z;
      const u = dx * P.cy + dz * P.sy;
      const yr = p[i + 1] - baseY;
      if (Math.hypot(u / (P.a * 0.6), (yr - P.b * 0.4) / (P.b * 0.3)) < 1) inside++;
    }
    expect(inside).toBe(0);
  });

  it('has colliders covering the legs and the parent fin, none in the window', () => {
    const P = archParams(arch);
    const cs = archColliders(world, arch);
    const covered = (x, z) => {
      for (let k = 0; k < cs.length; k += 3) if (Math.hypot(x - cs[k], z - cs[k + 1]) <= cs[k + 2]) return true;
      return false;
    };
    for (const u of [-(P.a + P.leg * 0.5), P.a + P.leg * 0.5]) expect(covered(arch.x + P.cy * u, arch.z + P.sy * u)).toBe(true);
    expect(covered(arch.x, arch.z)).toBe(false);
  });
});

describe('rock pavement', () => {
  it('covers the First Camp shelf close to the ground', () => {
    for (const [x, z] of [
      [0, 0],
      [10, -5],
      [-20, 15],
      [30, 30],
    ]) {
      expect(HF.surfaceAt(x, z)).toBe('rock');
      const d = pavementTopAt(world, x, z) - HF.heightAt(x, z);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThan(0.6);
    }
  });

  it('builds one welded surface that follows the heightfield (no prisms or floating plates)', () => {
    for (const [tx, tz] of [
      [0, 0],
      [-1, -1],
      [1, -2],
    ]) {
      const a = run(buildPavementTile(world, tx, tz, 0));
      if (!a) continue;
      // Surface vertices (the border skirt hangs below them).
      const p = a.position.subarray(0, 81 * 81 * 3);
      for (let i = 0; i < p.length; i += 3) expect(Math.abs(p[i + 1] - HF.heightAt(p[i], p[i + 2]))).toBeLessThan(0.65);
      for (let i = 0; i < a.normal.length; i += 3) expect(Math.hypot(a.normal[i], a.normal[i + 1], a.normal[i + 2])).toBeGreaterThan(0.3);
    }
    // Steep Narrows canyon ground too.
    const t = run(buildPavementTile(world, Math.floor(560 / 48), Math.floor(3761 / 48), 0));
    if (t) for (let i = 0; i < 81 * 81 * 3; i += 3) expect(Math.abs(t.position[i + 1] - HF.heightAt(t.position[i], t.position[i + 2]))).toBeLessThan(0.65);
  });

  it('is deterministic, and empty on open sand', () => {
    const a = run(buildPavementTile(world, 0, 0, 0));
    const b = run(buildPavementTile(world, 0, 0, 0));
    expect(Array.from(a.position.slice(0, 600))).toEqual(Array.from(b.position.slice(0, 600)));
    expect(a.index.length % 3).toBe(0);
    expect(tileHasRock(world, 0, 0)).toBe(true);
    expect(tileHasRock(world, -30, -28)).toBe(false);
    expect(run(buildPavementTile(world, -30, -28, 1))).toBeNull();
  });

  it('keeps the same mean height at every LOD (no popping)', () => {
    const mean = (lod, T) => {
      const t = run(buildPavementTile(world, 0, 0, lod));
      let s = 0;
      let n = 0;
      for (let i = 0; i < t.position.length; i += 3) {
        const x = t.position[i];
        const z = t.position[i + 2];
        if (x < 4 || z < 4 || x > T - 4 || z > T - 4) continue;
        s += t.position[i + 1] - HF.heightAt(x, z);
        n++;
      }
      return s / n;
    };
    expect(Math.abs(mean(0, 48) - mean(1, 48))).toBeLessThan(0.05);
  });

  it('shares its joint network with the shader (narrow joints, varied plates)', () => {
    const J = { d: 0, master: 0, plate: 0, open: 0 };
    let near = 0;
    const plates = new Set();
    for (let i = 0; i < 4000; i++) {
      jointAt((i % 64) * 0.37, Math.floor(i / 64) * 0.41, J);
      if (J.d < 0.1) near++;
      plates.add(J.plate);
    }
    expect(near / 4000).toBeLessThan(0.15);
    expect(plates.size).toBeGreaterThan(8);
  });
});

describe('Saltglass Pan', () => {
  it('places up to eight brine pools on flat salt, far apart', () => {
    const pools = run(planBrinePools(world));
    expect(pools.length).toBeGreaterThan(0);
    expect(pools.length).toBeLessThanOrEqual(8);
    for (const p of pools) {
      expect(HF.surfaceAt(p.x, p.z)).toBe('salt');
      expect(p.r).toBeGreaterThanOrEqual(3);
      expect(p.r).toBeLessThanOrEqual(10);
      for (const q of pools) if (q !== p) expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThanOrEqual(300);
    }
  });
});
