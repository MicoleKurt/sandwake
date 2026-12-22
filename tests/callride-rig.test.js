import { describe, it, expect } from 'vitest';
import { rigStateFor, THROW_END, RELEASE_END, STOW_END } from '../src/rideRig/rideRigSystem.js';
import { HOOK_S, HOOK_THETA, HOOK_GROOVE, biteS, hideHeight } from '../src/rideRig/hookPlacement.js';
import { buildHookGeometry, HOOK_LEN } from '../src/rideRig/hookGeometry.js';
import { createReinPoseLayer } from './helpers/reinPoseLayer.js';
import { MOUNT_TIME } from '../src/game/ride.js';

describe('anchor hooks: rig states', () => {
  it('follows the mount, ride and dismount table', () => {
    expect(rigStateFor('foot', 0, 1)).toBe('belt');
    expect(rigStateFor('waiting', 3, -1)).toBe('belt');
    expect(rigStateFor('mounting', 0.1, 1)).toBe('throw');
    expect(rigStateFor('mounting', 0.03, -1)).toBe('belt');
    expect(rigStateFor('mounting', 0.2, -1)).toBe('throw');
    expect(rigStateFor('mounting', THROW_END[1] + 0.01, 1)).toBe('set');
    expect(rigStateFor('mounting', 0.28, -1)).toBe('throw');
    expect(rigStateFor('mounting', 0.32, -1)).toBe('set');
    expect(rigStateFor('mounting', MOUNT_TIME - 0.01, -1)).toBe('set');
    // An instant mountNow lands straight in riding.
    expect(rigStateFor('riding', 0, 1)).toBe('ride');
    expect(rigStateFor('dismounting', 0.05, 1)).toBe('release');
    expect(rigStateFor('dismounting', RELEASE_END + 0.1, 1)).toBe('stow');
    expect(rigStateFor('dismounting', STOW_END + 0.01, -1)).toBe('belt');
  });

  it('bites 0.12 rad either side at the groove ahead of the harness, on its tail-side half', () => {
    expect(HOOK_THETA).toBe(0.12);
    expect(Math.abs(HOOK_S - 70.11)).toBeLessThan(0.05);
    for (const s of [1, -1]) {
      const b = biteS(s);
      expect(b).toBeGreaterThanOrEqual(HOOK_GROOVE.s - HOOK_GROOVE.wa);
      expect(b).toBeLessThanOrEqual(HOOK_GROOVE.s + HOOK_GROOVE.wa + HOOK_GROOVE.gw + 1e-9);
    }
    // The hide ahead of the pad lies below the pad's plane; the groove floor is deeper still.
    expect(hideHeight(0, 0)).toBeCloseTo(0, 1);
    expect(hideHeight(0, HOOK_S - 76)).toBeLessThan(-0.3);
  });

  it('builds a 0.9 m hook on every tier', () => {
    for (const t of ['low', 'medium', 'high', 'ultra']) {
      const g = buildHookGeometry(t);
      g.computeBoundingBox();
      const h = g.boundingBox.max.y - g.boundingBox.min.y;
      expect(Math.abs(h - HOOK_LEN)).toBeLessThan(0.03);
      expect(g.index.count / 3).toBeLessThan(700);
    }
  });

  it('the rein stance stands and leans back more with speed; a pull brings that fist to the hip', () => {
    const { layer, CH, pose } = createReinPoseLayer();
    pose({ speed01: 0, steer: 0, surge: 0, breach: 0, land: 0, bounce: 0 });
    const slowLean = layer[CH.pelPitch] + layer[CH.spPitch] + layer[CH.chPitch];
    expect(layer[CH.toeL]).toBe(0);
    pose({ speed01: 0.42, steer: 0, surge: 1, breach: 0, land: 0, bounce: 0 });
    const surgeLean = layer[CH.pelPitch] + layer[CH.spPitch] + layer[CH.chPitch];
    expect(surgeLean).toBeGreaterThan(slowLean + 0.2);
    pose({ speed01: 0.42, steer: 1, surge: 0, breach: 0, land: 0, bounce: 0 });
    expect(layer[CH.elL]).toBeGreaterThan(layer[CH.elR]);
  });
});
