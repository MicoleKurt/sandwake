import { describe, expect, it } from 'vitest';
import { resolveState, saddleOrigin } from '../src/player/riderMesh.js';

describe('Caller contract', () => {
  const state = { mode: 'foot', player: { velocity: { x: 0, y: 0, z: 0 } } };
  const fallback = { mode: 'riding', player: { velocity: { x: 1, y: 0, z: 0 } } };

  it('update(dt, state) uses the state it is given', () => {
    expect(resolveState(state, fallback)).toBe(state);
  });

  it('update(dt, t) as the system signature writes it falls back to ctx.state', () => {
    expect(resolveState(12.5, fallback)).toBe(fallback);
    expect(resolveState(undefined, fallback)).toBe(fallback);
    expect(resolveState(null, fallback)).toBe(fallback);
    expect(resolveState({ t: 3 }, fallback)).toBe(fallback);
  });

  it('riding origin is the saddle surface under the seat (seat = saddle + up * 0.9)', () => {
    const up = { x: 0.6, y: 0.8, z: 0 };
    const saddle = { x: 10, y: 5, z: -3 };
    const seat = { x: saddle.x + up.x * 0.9, y: saddle.y + up.y * 0.9, z: saddle.z + up.z * 0.9 };
    const out = saddleOrigin(seat, up, { x: 0, y: 0, z: 0 });
    expect(out.x).toBeCloseTo(saddle.x, 9);
    expect(out.y).toBeCloseTo(saddle.y, 9);
    expect(out.z).toBeCloseTo(saddle.z, 9);
  });
});

describe('Caller module exports (player.js, camera.js, ride.js, footprints and creature code rely on these)', () => {
  it('riderMesh keeps its exports', async () => {
    const m = await import('../src/player/riderMesh.js');
    for (const k of ['createRiderMesh', 'stepLength', 'advanceGait', 'phaseLock', 'stanceShape', 'footCycle', 'twoBoneAngles', 'resolveState', 'saddleOrigin']) {
      expect(typeof m[k]).toBe('function');
    }
  });

  it('cloth keeps its exports', async () => {
    const m = await import('../src/player/cloth.js');
    for (const k of ['createCloth', 'stepCloth', 'createClothRig', 'catmullTaps', 'solveSector', 'cloakPanels', 'turnResponse']) expect(typeof m[k]).toBe('function');
    for (const k of ['CLOAK_PARAMS', 'SASH_PARAMS', 'SEPARATION', 'SPHERE', 'CAPSULE']) expect(typeof m[k]).toBe('object');
    // The sash's wedge lies wholly in front of the cloak's: they can never cross.
    expect(m.SEPARATION.sashHi).toBeLessThan(m.SEPARATION.cloakLo);
    expect(m.SEPARATION.cloakLo).toBeGreaterThanOrEqual(Math.PI / 2);
    expect(m.CLOTH_STEP).toBeCloseTo(1 / 120, 9);
    for (const q of ['low', 'medium', 'high', 'ultra']) expect(m.CLOTH_BUDGET[q].iters).toBeGreaterThan(0);
  });
});
