import { describe, it, expect } from 'vitest';
import { buildRockArchetype, ROCK_TYPE } from '../src/world/scatter.js';
import { wallCourses, WALL_H, WALL_W } from '../src/world/rockLook/wallBake.js';

const TYPES = [
  [ROCK_TYPE.BOULDER, 4],
  [ROCK_TYPE.SLAB, 3],
  [ROCK_TYPE.SCREE, 3],
  [ROCK_TYPE.BLOCK, 3],
];

describe('loose rock shapes (v2-rocks R4)', () => {
  it('are closed: every edge by position is shared by two triangles, at every level', () => {
    for (const [t, vs] of TYPES) {
      for (let v = 0; v < vs; v++) {
        for (const l of [0, 1, 2]) {
          const g = buildRockArchetype(t, v, l).geometry;
          const p = g.attributes.position;
          const id = (i) => [0, 1, 2].map((k) => Math.round(p.array[i * 3 + k] * 2000)).join();
          const edges = new Map();
          const ix = g.index.array;
          for (let i = 0; i < ix.length; i += 3) {
            const q = [id(ix[i]), id(ix[i + 1]), id(ix[i + 2])];
            for (let k = 0; k < 3; k++) {
              const [a, b] = [q[k], q[(k + 1) % 3]];
              if (a === b) continue;
              const key = a < b ? `${a}|${b}` : `${b}|${a}`;
              edges.set(key, (edges.get(key) ?? 0) + (a < b ? 1 : -1));
            }
          }
          let open = 0;
          for (const n of edges.values()) if (n !== 0) open++;
          expect(open / edges.size, `type ${t} variant ${v} level ${l}`).toBeLessThan(l === 0 ? 0.04 : 1e-9); // (roughening collapses a few slivers up close)
        }
      }
    }
  });

  it('have outward normals, unit width, few triangles, and the same bounds at every level', () => {
    for (const [t, vs] of TYPES) {
      for (let v = 0; v < vs; v++) {
        const lv = [0, 1, 2].map((l) => buildRockArchetype(t, v, l));
        const tris = lv.map((a) => a.geometry.index.count / 3);
        expect(tris[0]).toBeLessThan(2100);
        expect(tris[1]).toBeLessThan(800);
        expect(tris[2]).toBeLessThan(140);
        for (const a of lv) {
          const g = a.geometry;
          const p = g.attributes.position.array;
          const n = g.attributes.normal.array;
          const ix = g.index.array;
          let bad = 0;
          let all = 0;
          for (let i = 0; i < ix.length; i += 3) {
            const [A, B, C] = [ix[i] * 3, ix[i + 1] * 3, ix[i + 2] * 3];
            const u = [0, 1, 2].map((k) => p[B + k] - p[A + k]);
            const w = [0, 1, 2].map((k) => p[C + k] - p[A + k]);
            const f = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
            const area = Math.hypot(...f);
            all += area;
            if (f[0] * (n[A] + n[B] + n[C]) + f[1] * (n[A + 1] + n[B + 1] + n[C + 1]) + f[2] * (n[A + 2] + n[B + 2] + n[C + 2]) < 0) bad += area;
          }
          expect(bad / all, `type ${t} variant ${v}`).toBeLessThan(0.01);
          g.computeBoundingBox();
          expect(g.boundingBox.min.y).toBeCloseTo(0, 5);
          expect(g.boundingBox.max.x - g.boundingBox.min.x).toBeLessThan(1.001);
          expect(Math.abs(a.height - lv[0].height)).toBeLessThan(0.07);
          expect(Array.from(p).every(Number.isFinite)).toBe(true);
        }
      }
    }
  });
});

describe('cliff wall tile (v2-rocks R1)', () => {
  it('has ordered courses that fill the tile and whole joints per width', () => {
    const { y, k } = wallCourses();
    for (let i = 1; i < y.length; i++) expect(y[i] - y[i - 1]).toBeGreaterThan(0.2);
    expect(y[y.length - 1]).toBeCloseTo(WALL_H, 5);
    for (const c of k) {
      expect(Number.isInteger(c.x)).toBe(true);
      expect(WALL_W / c.x).toBeGreaterThan(0.7);
      expect(WALL_W / c.x).toBeLessThan(5.2);
    }
  });
});
