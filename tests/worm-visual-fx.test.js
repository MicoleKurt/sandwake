import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { sandLineHalfWidth, wakeShape, speed01, sstep, WAKE_S, FX_CAPACITY, STEADY_SHARE, FLANK_FALLOFF, TRAIL_ACROSS, trailSection, createWormFx } from '../src/worm/wormFx.js';
import { buildPoseSpine } from '../src/worm/devPose.js';
import { SPINE_NODES, SPINE_DS, presetOf } from '../src/worm/wormMaterial.js';
import { WORM, SCALE, REAR_H } from '../src/worm/wormSim.js';

const ROW = SPINE_NODES * 4;

describe('fx helpers', () => {
  it('finds the flank sand line on the body ellipse', () => {
    expect(sandLineHalfWidth(6, 0)).toBeCloseTo(6.36, 6);
    expect(sandLineHalfWidth(6, 6)).toBe(0);
    expect(sandLineHalfWidth(6, -6)).toBe(0);
    expect(sandLineHalfWidth(6, 3)).toBeLessThan(6.36);
  });

  it('builds a berm only when moving and exposed, a swell only when buried', () => {
    const still = wakeShape(6, 0.5, 0);
    expect(still.berm).toBe(0);
    expect(still.mound).toBe(0);
    const cruise = wakeShape(6, 0.5, WORM.V_CRUISE);
    expect(cruise.berm).toBeGreaterThan(0.25);
    expect(cruise.mound).toBe(0);
    const buried = wakeShape(6, -0.1, 30);
    // The travelling swell of a buried worm is 0.21 R (about 4 m on the 19 m trunk).
    expect(buried.mound).toBeCloseTo(0.21 * 6, 6);
    expect(buried.berm).toBe(0);
    expect(buried.radius).toBeLessThan(cruise.radius);
  });

  it('uses the spec shorthand', () => {
    expect(speed01(WORM.V_MIN)).toBe(0);
    expect(speed01(WORM.V_SURGE)).toBe(1);
    expect(sstep(0, 1, 0.5)).toBeCloseTo(0.5, 6);
    // Berm stations along the 420 m body (bow swell and the two neck troughs are separate).
    expect(WAKE_S.length).toBe(13);
    expect(presetOf(undefined)).toBe('medium');
    expect(presetOf({ preset: 'bogus' })).toBe('medium');
    for (const p of ['low', 'medium', 'high', 'ultra']) expect(FX_CAPACITY[p].puffs + FX_CAPACITY[p].grains).toBeLessThanOrEqual(3300);
  });
});

describe('dev poses', () => {
  const flat = () => 10;
  it('lays a straight cruise with node spacing DS and unit frames', () => {
    const { spine, head } = buildPoseSpine(flat, { pose: 'cruise', hx: 0, hz: 0, heading: 0.7, emergence: 0.5 });
    expect(head.y).toBeCloseTo(10, 0);
    for (let i = 0; i < SPINE_NODES; i++) {
      for (let k = 0; k < 12; k++) expect(Number.isFinite(spine[(k >> 2) * ROW + i * 4 + (k & 3)])).toBe(true);
      const f = [spine[ROW + i * 4], spine[ROW + i * 4 + 1], spine[ROW + i * 4 + 2]];
      const u = [spine[2 * ROW + i * 4], spine[2 * ROW + i * 4 + 1], spine[2 * ROW + i * 4 + 2]];
      expect(Math.hypot(...f)).toBeCloseTo(1, 5);
      expect(Math.abs(f[0] * u[0] + f[1] * u[1] + f[2] * u[2])).toBeLessThan(1e-5);
      if (i > 0) {
        const d = Math.hypot(spine[i * 4] - spine[(i - 1) * 4], spine[i * 4 + 2] - spine[(i - 1) * 4 + 2]);
        expect(d).toBeGreaterThan(SPINE_DS * 0.9);
        expect(d).toBeLessThan(SPINE_DS * 1.15);
      }
    }
  });

  it('rears the head about REAR_H (110 m) above the sand', () => {
    const { spine, head } = buildPoseSpine(flat, { pose: 'rear', hx: 0, hz: 0, heading: 0 });
    expect(head.y - 10).toBeGreaterThan(REAR_H - 12);
    expect(head.y - 10).toBeLessThan(REAR_H + 25);
    // Well behind the rear base the body stays half buried.
    const tail = Math.round((0.6 * WORM.LENGTH) / SPINE_DS);
    expect(Math.abs(spine[tail * 4 + 1] - 10)).toBeLessThan(3 * SCALE.RAD_K);
    // Frames stay orthonormal through the vertical section.
    for (let i = 0; i < SPINE_NODES; i++) {
      const f = [spine[ROW + i * 4], spine[ROW + i * 4 + 1], spine[ROW + i * 4 + 2]];
      const u = [spine[2 * ROW + i * 4], spine[2 * ROW + i * 4 + 1], spine[2 * ROW + i * 4 + 2]];
      expect(Math.hypot(...u)).toBeCloseTo(1, 4);
      expect(Math.abs(f[0] * u[0] + f[1] * u[1] + f[2] * u[2])).toBeLessThan(1e-4);
    }
  });
});

describe('head yaw contract', () => {
  it('turns the head toward spec +r = cross(up, f) for positive uHeadYaw', async () => {
    const { headYawLateral, HEAD_YAW_SIGN } = await import('../src/worm/wormMaterial.js');
    // Forward along +z, up +y. This file's spine x axis is cross(f, up); spec +r is cross(up, f).
    const f = [0, 0, 1];
    const up = [0, 1, 0];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const xAxis = cross(f, up);
    const specR = cross(up, f);
    const lat = headYawLateral(2, 0.2);
    const offset = xAxis.map((c) => c * lat);
    expect(offset[0] * specR[0] + offset[1] * specR[1] + offset[2] * specR[2]).toBeGreaterThan(0);
    expect(headYawLateral(WORM.HEAD_LEN + 1, 0.2)).toBe(0);
    expect(HEAD_YAW_SIGN).toBe(-1);
  });
});

describe('review fixes: fx', () => {
  const makeCtx = (heightAt, preset = 'medium') => {
    const handlers = {};
    return {
      scene: new THREE.Scene(),
      camera: Object.assign(new THREE.PerspectiveCamera(50, 1, 0.1, 5000), {}),
      world: {
        heightAt,
        fogColor: new THREE.Color(0.8, 0.7, 0.6),
        wind: { dir: { x: 1, y: 0 }, strength: 0.3 },
        sunDir: new THREE.Vector3(0.4, 0.6, 0.3).normalize(),
        sunColor: new THREE.Color(1, 0.9, 0.8),
      },
      events: {
        on(name, fn) {
          (handlers[name] ||= []).push(fn);
          return () => {};
        },
        emit(name, p) {
          for (const fn of handlers[name] || []) fn(p);
        },
      },
      quality: { preset, particleBudget: 2000 },
      systems: {},
    };
  };

  it('keeps the summed flank rise of the wake fallback at or under 0.6 m', () => {
    const w = wakeShape(6, 0.5, 55);
    expect(w.berm).toBeGreaterThan(0.3);
    expect(w.berm).toBeLessThanOrEqual(0.38 + 1e-9);
    let worst = 0;
    for (let s = 9; s <= 140; s += 0.5) {
      let h = 0;
      for (const ws of WAKE_S) {
        const d2 = (s - ws) ** 2 + (1.06 * 6) ** 2;
        h += Math.exp((-2 * d2) / (w.radius * w.radius)) * w.strength;
      }
      worst = Math.max(worst, h);
    }
    expect(worst).toBeLessThanOrEqual(0.6);
    expect(w.strength * FLANK_FALLOFF).toBeCloseTo(w.berm, 9);
  });

  it('lays every trail vertex on the terrain, including on a cross-slope', () => {
    const tilted = (x, z) => 0.35 * x - 0.22 * z + 40;
    const ctx = makeCtx(tilted);
    const fx = createWormFx(ctx);
    const { spine } = buildPoseSpine(tilted, { pose: 'scurve', hx: 0, hz: 0, heading: 0.9, emergence: 0.5 });
    for (let i = 0; i < 30; i++) fx.update(1 / 30, i / 30, { spine, speed: 28, emergence: 0.5 });
    const { positions, count } = fx.trail;
    expect(count).toBeGreaterThan(TRAIL_ACROSS * 10);
    let worst = 0;
    for (let v = 0; v < count; v++) {
      const x = positions[v * 3];
      const y = positions[v * 3 + 1];
      const z = positions[v * 3 + 2];
      const d = y - tilted(x, z);
      expect(d).toBeGreaterThanOrEqual(0);
      worst = Math.max(worst, d);
    }
    expect(worst).toBeLessThanOrEqual(0.1);
    // Every drawn triangle faces up (it was back-face culled from above before).
    const { index, drawCount } = fx.trail;
    const up = (idx, P) => {
      let bad = 0;
      for (let k = 0; k < idx.length; k += 3) {
        const a = idx[k] * 3, b = idx[k + 1] * 3, c = idx[k + 2] * 3;
        const e1x = P[b] - P[a], e1z = P[b + 2] - P[a + 2];
        const e2x = P[c] - P[a], e2z = P[c + 2] - P[a + 2];
        const ny = e1z * e2x - e1x * e2z;
        if (Math.abs(ny) > 1e-6 && ny < 0) bad++;
      }
      return bad;
    };
    expect(up(Array.from(index).slice(0, drawCount), positions)).toBe(0);
    const sk = fx.skirt;
    expect(up(sk.index, sk.positions)).toBe(0);
    // The pure section helper puts lat = -hw first, at (x + dz hw, z - dx hw).
    const out = trailSection(tilted, 10, 20, 0.6, 0.8, 5, new Float32Array(TRAIL_ACROSS * 3));
    expect(out[0]).toBeCloseTo(10 + 0.8 * 5, 6);
    expect(out[2]).toBeCloseTo(20 - 0.6 * 5, 6);
    expect(out[1]).toBeCloseTo(tilted(out[0], out[2]), 6);
    fx.dispose();
  });

  it('gives a landing burst its full puff count with a busy steady pool', () => {
    for (const preset of ['medium', 'high']) {
      const flat = () => 10;
      const ctx = makeCtx(flat, preset);
      const fx = createWormFx(ctx);
      const { spine } = buildPoseSpine(flat, { pose: 'scurve', hx: 0, hz: 0, heading: 0.3, emergence: 0.55 });
      const src = { spine, speed: 55, emergence: 0.55, surging: true, rearing: 1 };
      for (let i = 0; i < 12 * 30; i++) fx.update(1 / 30, i / 30, src);
      const before = fx.puffs;
      expect(before.alive).toBeLessThanOrEqual(before.steadyCap);
      const res = fx.burst('land', 1);
      expect(res.requested).toBeGreaterThan(50);
      expect(res.spawned).toBe(res.requested);
      // A second burst right after evicts steady dust rather than dropping.
      const res2 = fx.burst('breach', 1);
      expect(res2.spawned).toBe(res2.requested);
      fx.dispose();
    }
  });

  it('resizes the pools on a quality change', () => {
    const flat = () => 10;
    const ctx = makeCtx(flat, 'medium');
    const fx = createWormFx(ctx);
    expect(fx.puffs.capacity).toBe(FX_CAPACITY.medium.puffs);
    ctx.quality.preset = 'high';
    ctx.events.emit('quality:change');
    expect(fx.puffs.capacity).toBe(FX_CAPACITY.high.puffs);
    expect(fx.puffs.steadyCap).toBe(Math.floor(FX_CAPACITY.high.puffs * STEADY_SHARE));
    fx.dispose();
  });
});
