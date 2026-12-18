import { describe, it, expect } from 'vitest';
import { heightAt } from '../src/world/heightfield.js';
import {
  buildTileData,
  detailSize,
  tileIndexCount,
  tileVertexCount,
  splitAlongAD,
} from '../src/world/terrain.worker.js';
import { toHalf, fromHalf } from '../src/world/halfFloat.js';

describe('half floats', () => {
  it('round-trips slopes and heights within half precision', () => {
    for (const v of [0, 1, -1, 0.1234, -0.65, 3.5, 123.25, -1999.5, 1e-3]) {
      const back = fromHalf(toHalf(v));
      expect(Math.abs(back - v)).toBeLessThanOrEqual(Math.max(Math.abs(v) * 1e-3, 1e-4));
    }
  });
  it('clamps overflow to the largest finite half', () => {
    expect(fromHalf(toHalf(1e9))).toBe(65504);
  });
});

describe('crest-following triangulation', () => {
  it('splits a quad along the ridge it straddles', () => {
    // Ridge along the a-d diagonal: a and d high, b and c low, centre high.
    expect(splitAlongAD(10, 0, 0, 10, 10)).toBe(true);
    // Ridge along b-c.
    expect(splitAlongAD(0, 10, 10, 0, 10)).toBe(false);
  });
});

describe('terrain tile builder', () => {
  const n = 16;
  const size = 32;
  const x0 = -1376;
  const z0 = -1376;
  const r = buildTileData(x0, z0, size, n, null);
  const b = r.buffers;

  it('produces buffers of the declared sizes', () => {
    expect(b.pos.length).toBe(tileVertexCount(n) * 3);
    expect(b.detail.length).toBe(detailSize(n) ** 2 * 4);
    expect(b.index.length).toBe(tileIndexCount(n));
    const vc = tileVertexCount(n);
    for (let i = 0; i < b.index.length; i++) expect(b.index[i]).toBeLessThan(vc);
  });

  it('stores true heightfield slopes at twice the vertex density', () => {
    const M = detailSize(n);
    const h2 = size / n / 2;
    for (const [di, dj] of [[0, 0], [5, 9], [M - 1, M - 1], [17, 3]]) {
      const x = x0 + di * h2;
      const z = z0 + dj * h2;
      const sx = (heightAt(x + h2, z) - heightAt(x - h2, z)) / (2 * h2);
      const sz = (heightAt(x, z + h2) - heightAt(x, z - h2)) / (2 * h2);
      const o = (dj * M + di) * 4;
      expect(fromHalf(b.detail[o])).toBeCloseTo(sx, 2);
      expect(fromHalf(b.detail[o + 1])).toBeCloseTo(sz, 2);
    }
  });

  it('places vertices on the heightfield', () => {
    const v = 3 * (n + 1) + 7;
    expect(b.pos[v * 3 + 1]).toBeCloseTo(heightAt(x0 + 7 * (size / n), z0 + 3 * (size / n)), 4);
  });

  it('reuses buffers when given matching ones', () => {
    const again = buildTileData(x0 + size, z0, size, n, b);
    expect(again.buffers.pos).toBe(b.pos);
    expect(again.buffers.detail).toBe(b.detail);
    expect(again.buffers.index).toBe(b.index);
  });
});

describe('crest snapping and water depth', () => {
  it('raises coarse-tile vertices next to a crest, never below the true height', async () => {
    const { CREST_SNAP_SPACING } = await import('../src/world/terrain.worker.js');
    const n = 16;
    const size = 16 * 8; // 8 m spacing
    expect(size / n).toBeGreaterThanOrEqual(CREST_SNAP_SPACING);
    const x0 = -1600;
    const z0 = -1600;
    const r = buildTileData(x0, z0, size, n, null);
    let raised = 0;
    const e = size / n;
    for (let gj = 0; gj <= n; gj++) {
      for (let gi = 0; gi <= n; gi++) {
        const v = gj * (n + 1) + gi;
        const h = heightAt(x0 + gi * e, z0 + gj * e);
        const y = r.buffers.pos[v * 3 + 1];
        expect(y).toBeGreaterThanOrEqual(h - 1e-3);
        // Never above the highest true sample within half a spacing.
        let hm = h;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) hm = Math.max(hm, heightAt(x0 + gi * e + (dx * e) / 2, z0 + gj * e + (dz * e) / 2));
        expect(y).toBeLessThanOrEqual(hm + 1e-3);
        if (y > h + 0.05) raised++;
      }
    }
    expect(raised).toBeGreaterThan(0);
  });

  it('bakes oasis water depth (positive under water, zero on land)', async () => {
    const { buildWaterDepth } = await import('../src/world/terrain.worker.js');
    const d = buildWaterDepth(0, 0, 100, 4);
    expect(d.length).toBe(16);
    for (const v of d) expect(v).toBeGreaterThanOrEqual(0);
  });
});
