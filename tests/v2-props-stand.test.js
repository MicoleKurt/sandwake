// v2-props G0: the standing height equals the drawn pavement mesh.
import { describe, it, expect, beforeEach } from 'vitest';
import * as HF from '../src/world/heightfield.js';
import { buildPavementTile, pavementTopAt, paveVertex, PAVE } from '../src/world/scatter.js';
import { paveMeshY, clearStandCache, STAND_CELL } from '../src/world/rockLook/standHeight.js';
import { mulberry32 } from '../src/core/rng.js';

const world = { heightAt: HF.heightAt, normalAt: HF.normalAt, surfaceAt: HF.surfaceAt, rockDistance: HF.rockDistance, regionAt: HF.regionAt };
const run = (g) => {
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
};

/** Vertical ray through the surface triangles of a LOD 0 tile: highest hit or null. */
function tileRay(t) {
  const W = 81;
  const P = t.position;
  const bins = new Map();
  for (let k = 0; k < t.index.length; k += 3) {
    const a = t.index[k];
    const b = t.index[k + 1];
    const c = t.index[k + 2];
    if (a >= W * W || b >= W * W || c >= W * W) continue; // skirt
    const cx = (P[a * 3] + P[b * 3] + P[c * 3]) / 3;
    const cz = (P[a * 3 + 2] + P[b * 3 + 2] + P[c * 3 + 2]) / 3;
    const key = `${Math.floor(cx / STAND_CELL)},${Math.floor(cz / STAND_CELL)}`;
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(a, b, c);
  }
  return (x, z) => {
    const list = bins.get(`${Math.floor(x / STAND_CELL)},${Math.floor(z / STAND_CELL)}`);
    if (!list) return null;
    let best = null;
    for (let k = 0; k < list.length; k += 3) {
      const [a, b, c] = [list[k], list[k + 1], list[k + 2]];
      const x1 = P[a * 3], z1 = P[a * 3 + 2], x2 = P[b * 3], z2 = P[b * 3 + 2], x3 = P[c * 3], z3 = P[c * 3 + 2];
      const d = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
      const l1 = ((z2 - z3) * (x - x3) + (x3 - x2) * (z - z3)) / d;
      const l2 = ((z3 - z1) * (x - x3) + (x1 - x3) * (z - z3)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
      const y = l1 * P[a * 3 + 1] + l2 * P[b * 3 + 1] + l3 * P[c * 3 + 1];
      if (best === null || y > best) best = y;
    }
    return best;
  };
}

const SITES = [
  ['First Camp', [[0, 0], [-1, -1], [-1, 0], [0, -1]]],
  // Pans south of the camp: tiles with a rock/sand border (pavement tucks under sand).
  ['pan pavement edge', [[0, -67], [1, -67], [4, -67]]],
  ['Narrows terrace', [[Math.floor(560 / 48), Math.floor(3761 / 48)]]],
];

describe('v2-props G0: standing height', () => {
  beforeEach(() => clearStandCache());

  for (const [name, tiles] of SITES) {
    it(`matches the drawn LOD 0 pavement within 2 cm (${name})`, () => {
      const rnd = mulberry32(1234);
      let hits = 0;
      for (const [tx, tz] of tiles) {
        const t = run(buildPavementTile(world, tx, tz, 0));
        if (!t) continue;
        const ray = tileRay(t);
        for (let k = 0; k < 5000 / tiles.length; k++) {
          const x = tx * 48 + rnd() * 48;
          const z = tz * 48 + rnd() * 48;
          // Tile positions are float32 (0.1 mm off near cell edges at these coordinates).
          const fx = x / STAND_CELL - Math.floor(x / STAND_CELL);
          const fz = z / STAND_CELL - Math.floor(z / STAND_CELL);
          if (Math.min(fx, 1 - fx, fz, 1 - fz) < 0.002) continue;
          const h = HF.heightAt(x, z);
          const hit = ray(x, z);
          const stand = pavementTopAt(world, x, z);
          if (hit !== null && hit > h) {
            hits++;
            expect(Math.abs(stand - hit)).toBeLessThanOrEqual(0.02);
          } else if (hit === null) {
            expect(stand).toBeCloseTo(h, 5);
          }
        }
      }
      expect(hits).toBeGreaterThan(100);
    }, 120000);
  }

  it('the tile vertices are the shared vertex function', () => {
    const t = run(buildPavementTile(world, 0, 0, 0));
    const out = { y: 0, e: 0 };
    for (const [i, j] of [[0, 0], [10, 33], [80, 80], [41, 7]]) {
      paveVertex(i, j, null, out);
      expect(t.position[(j * 81 + i) * 3 + 1]).toBeCloseTo(out.y, 4);
    }
  });

  it('tucks every border of the pavement under the sand (B1.6: no border vertex exposed)', () => {
    for (const [tx, tz] of [[0, -67], [1, -67], [4, -67]]) {
      const t = run(buildPavementTile(world, tx, tz, 0));
      if (!t) continue;
      // Cells emitted, from the index (a cell is the lowest column and row of its triangle).
      const W = 81;
      const emitted = new Set();
      for (let k = 0; k < t.index.length; k += 3) {
        const v = [t.index[k], t.index[k + 1], t.index[k + 2]];
        if (v.some((q) => q >= W * W)) continue;
        emitted.add(Math.min(...v.map((q) => Math.floor(q / W))) * W + Math.min(...v.map((q) => q % W)));
      }
      const out = { y: 0, e: 0 };
      let border = 0;
      for (const a of emitted) {
        const i = a % W;
        const j = Math.floor(a / W);
        // A corner shared with a cell that is not emitted is on the border.
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const vi = i + di;
          const vj = j + dj;
          let open = false;
          for (const [ci, cj] of [[vi - 1, vj - 1], [vi, vj - 1], [vi - 1, vj], [vi, vj]]) {
            if (ci < 0 || cj < 0 || ci >= 80 || cj >= 80) continue;
            if (!emitted.has(cj * W + ci)) open = true;
          }
          if (!open) continue;
          border++;
          paveVertex(tx * 80 + vi, tz * 80 + vj, null, out);
          expect(out.e).toBeLessThanOrEqual(0);
        }
      }
      expect(border).toBeGreaterThan(0);
    }
  }, 60000);

  it('flattens the plates under the camp (shelter on a floor)', () => {
    expect(PAVE.STEP).toBeLessThanOrEqual(0.22);
    // Height spread of the drawn surface over the camp floor (12 m) is small.
    let lo = Infinity;
    let hi = -Infinity;
    for (let x = -6; x <= 6; x += 0.5) {
      for (let z = -6; z <= 6; z += 0.5) {
        const d = paveMeshY(x, z) - HF.heightAt(x, z);
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
      }
    }
    expect(hi - lo).toBeLessThan(0.3);
  });

  it('is fast: sand and rock queries', () => {
    const time = (f, x0, z0) => {
      const t0 = performance.now();
      let s = 0;
      for (let k = 0; k < 50000; k++) s += f(x0 + (k % 400) * 0.05, z0 + Math.floor(k / 400) * 0.002);
      expect(Number.isFinite(s)).toBe(true);
      return ((performance.now() - t0) * 1000) / 50000;
    };
    const stand = (x, z) => pavementTopAt(world, x, z);
    expect(HF.surfaceAt(-1440, -1344)).not.toBe('rock');
    // Relative to the bare heightfield in the same run (the machine may be busy): spec 3.4
    // asks 2.4 us on sand and 4.5 us on rock against heightAt's 1.9 us.
    // Best of three interleaved rounds (other work on the machine only ever adds time).
    let base = Infinity;
    let sand = Infinity;
    let rock = Infinity;
    for (let r = 0; r < 3; r++) {
      base = Math.min(base, time(HF.heightAt, -1440, -1344));
      sand = Math.min(sand, time(stand, -1440, -1344));
      rock = Math.min(rock, time(stand, 2, 2));
    }
    expect(sand).toBeLessThan(base * 1.4 + 0.4);
    expect(rock).toBeLessThan(base * 2.6 + 0.8);
  }, 120000);
});
