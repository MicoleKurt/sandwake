import { describe, it, expect } from 'vitest';
import { buildTileData, lastCliffMoves, detailSize, fromHalf } from '../src/world/terrain.worker.js';
import { sampleTerrain } from '../src/world/heightfield.js';
import { sampleLook, createPropLook } from '../src/world/terrainLook/propLook.js';
import { coverForDay } from '../src/world/sky/skyLayers.js';
import { gradeFor } from '../src/fx/grade.js';

// Review round 1 fixes (docs/notes/look-terrain.md).
describe('look-terrain review fixes', () => {
  it('I2: sampleLook gives the ground look in range, without allocating when out is passed', () => {
    const o = createPropLook();
    for (const [x, z] of [
      [-1350, -1350],
      [90, -3170],
      [-4083, 382],
      [3900, -3690],
    ]) {
      expect(sampleLook(x, z, o)).toBe(o);
      for (const v of [...o.look, ...o.noise, ...o.surf]) {
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(1);
      }
    }
    // The salt pan reports salt, the Kessamir floor reports lag gravel.
    expect(sampleLook(-4083, 382, o).surf[1]).toBeGreaterThan(0.5);
    expect(sampleLook(90, -3170, o).look[3]).toBeGreaterThan(0.3);
  });

  it('aLook.x stores the form height over 16 m (the shader derives the 2-6 m and 6-14 m weights)', () => {
    const n = 48;
    const { buffers } = buildTileData(-1392, -1392, 48, n, null);
    let mx = 0;
    for (let i = 0; i < (n + 1) * (n + 1); i++) mx = Math.max(mx, buffers.look[i * 4]);
    let fm = 0;
    for (let j = 0; j <= 2 * n; j++) for (let i = 0; i <= 2 * n; i++) fm = Math.max(fm, sampleTerrain(-1392 + i * 0.5, -1392 + j * 0.5).form);
    expect(mx / 255).toBeCloseTo(Math.min(1, fm / 16), 1);
  });

  it('small forms: detail slopes are never steeper than the plain central difference allows', () => {
    // The softened slope is an average of true slopes over a 4-sample span, so it can only
    // lower the peak slope of a tile; and tiles agree along a shared border.
    const n = 48;
    const a = buildTileData(-1392, -1392, 48, n, null).buffers.detail.slice();
    const b = buildTileData(-1344, -1392, 48, n, null).buffers.detail;
    const M = detailSize(n);
    for (let j = 0; j < M; j += 3) {
      for (let c = 0; c < 4; c++) {
        expect(fromHalf(a[(j * M + (M - 1)) * 4 + c])).toBeCloseTo(fromHalf(b[(j * M + 0) * 4 + c]), 3);
      }
    }
    let peak = 0;
    for (let k = 0; k < M * M; k++) peak = Math.max(peak, Math.hypot(fromHalf(a[k * 4]), fromHalf(a[k * 4 + 1])));
    expect(peak).toBeLessThan(0.75); // repose is 0.65
  });

  it('T8: slid vertices carry a unit normal sampled at their new position', () => {
    const n = 48;
    const { buffers } = buildTileData(-48, 0, 48, n, null);
    expect(lastCliffMoves()).toBeGreaterThan(0);
    const row = n + 1;
    let checked = 0;
    for (let v = 0; v < row * row; v++) {
      const dx = buffers.pos[v * 3] - (v % row);
      const dz = buffers.pos[v * 3 + 2] - Math.floor(v / row);
      if (Math.abs(dx) < 1e-6 && Math.abs(dz) < 1e-6) continue;
      const nx = buffers.nor[v * 3];
      const ny = buffers.nor[v * 3 + 1];
      const nz = buffers.nor[v * 3 + 2];
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
      const x = -48 + buffers.pos[v * 3];
      const z = buffers.pos[v * 3 + 2];
      const gx = (sampleTerrain(x + 0.5, z).h - sampleTerrain(x - 0.5, z).h) / 1;
      const gz = (sampleTerrain(x, z + 0.5).h - sampleTerrain(x, z - 0.5).h) / 1;
      expect(ny).toBeCloseTo(1 / Math.sqrt(gx * gx + 1 + gz * gz), 4);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
  });

  it('daily cloud cover stays between 26% and 40%', () => {
    for (let d = 0; d < 400; d++) {
      const c = coverForDay(d);
      expect(c).toBeGreaterThanOrEqual(0.26);
      expect(c).toBeLessThanOrEqual(0.4);
    }
  });

  it('the grade adds no saturation with a low sun', () => {
    const g = { sat: 1, shadowTint: [1, 1, 1], highTint: [1, 1, 1], bloom: 0, contrast: 0 };
    expect(gradeFor(8, 0, 0, g).sat).toBeLessThanOrEqual(1.0);
    expect(gradeFor(8, 0, 0, g).sat).toBeGreaterThan(0.95);
    expect(gradeFor(68, 0, 0, g).sat).toBeGreaterThanOrEqual(1.0); // v2-terrain review 1: noon 1.0
  });
});
