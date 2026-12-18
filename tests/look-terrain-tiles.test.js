import { describe, it, expect } from 'vitest';
import { buildTileData, lastCliffMoves, tileVertexCount } from '../src/world/terrain.worker.js';
import { heightAt } from '../src/world/heightfield.js';

describe('look-terrain tiles', () => {
  it('moves no vertex on a tile without cliffs (open erg)', () => {
    buildTileData(-1392, -1392, 48, 48, null);
    expect(lastCliffMoves()).toBe(0);
  });

  it('slides riser vertices onto the camp shelf edge, at the true height, borders fixed', () => {
    const n = 48;
    const { buffers } = buildTileData(-48, 0, 48, n, null);
    const moved = lastCliffMoves();
    expect(moved).toBeGreaterThan(0);
    const row = n + 1;
    for (let v = 0; v < row * row; v++) {
      const gi = v % row;
      const gj = Math.floor(v / row);
      const x = buffers.pos[v * 3];
      const z = buffers.pos[v * 3 + 2];
      if (gi === 0 || gj === 0 || gi === n || gj === n) {
        expect(x).toBe(gi);
        expect(z).toBe(gj);
      }
      expect(Math.abs(x - gi)).toBeLessThanOrEqual(0.46);
      expect(Math.abs(z - gj)).toBeLessThanOrEqual(0.46);
      if (Math.abs(x - gi) > 1e-6 || Math.abs(z - gj) > 1e-6) {
        expect(buffers.pos[v * 3 + 1]).toBeCloseTo(heightAt(-48 + x, z), 4);
      }
    }
  });

  it('writes the aLook attribute', () => {
    const { buffers } = buildTileData(-1392, -1392, 48, 48, null);
    expect(buffers.look.length).toBe(tileVertexCount(48) * 4);
    let any = 0;
    for (let i = 0; i < buffers.look.length; i += 4) any += buffers.look[i + 2];
    expect(any).toBeGreaterThan(0);
  });
});
