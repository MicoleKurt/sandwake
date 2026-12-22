import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { recall, shutTo } from '../src/worm/mouth/jawShut.js';
import { createAutoTuner, sessionLadder } from '../src/core/quality.js';
import { createWormMesh } from '../src/worm/wormMesh.js';
import { hiddenGroups } from '../src/core/preload-warm.js';

describe('smoothness: the Waker', () => {
  it('waits hidden in the scene, so the loading screen compiles and draws it', () => {
    const scene = new THREE.Scene();
    const ctx = /** @type {any} */ ({ scene, camera: new THREE.PerspectiveCamera(), quality: { preset: 'low' }, world: {}, state: {}, systems: {} });
    const part = () => ({ material: new THREE.MeshBasicMaterial(), depth: new THREE.MeshDepthMaterial() });
    const mats = /** @type {any} */ ({ hide: part(), lip: part(), tooth: part(), flesh: part(), rig: part(), uniforms: {}, spineData: new Float32Array(4096) });
    const mesh = createWormMesh(ctx, mats);
    const g = hiddenGroups(scene).find((x) => x.top.name === 'waker');
    expect(g).toBeTruthy();
    const names = g.objects.map((o) => o.name);
    for (const n of ['waker-lips', 'waker-teeth', 'waker-throat', 'waker-rig', 'waker-body-0', 'waker-body-shadow']) expect(names).toContain(n);
    expect(mesh.object3d.visible).toBe(false);
  });
  it('blends a bite in place, with the same result as a fresh point', () => {
    for (const lobe of [0, 2]) {
      for (const k of [0.2, 0.7, 1]) {
        const q = [3, 5, -8];
        const s = [1, 2, -14];
        const fresh = shutTo(q, s, k, lobe);
        expect(q).toEqual([3, 5, -8]);
        expect(shutTo(q, s, k, lobe, 4, q)).toBe(q);
        expect(q).toEqual(fresh);
      }
    }
  });
  it('recalls answers without changing them', () => {
    let calls = 0;
    const f = (i, x) => (calls++, Math.sin(x * 7 + i));
    const r = recall(f);
    for (let n = 0; n < 200; n++) {
      const i = n % 3;
      const x = ((n * 5) % 7) / 7;
      expect(r(i, x)).toBe(Math.sin(x * 7 + i));
    }
    const before = calls;
    r(1, 0.123);
    r(1, 0.123);
    expect(calls).toBe(before + 1);
  });
});

describe('smoothness: Auto', () => {
  const feed = (t, seconds, ms, cost, gpu) => {
    const out = [];
    for (let s = 0; s < seconds * 1000; s += ms) {
      const d = t.sample(ms, cost, gpu);
      if (d) out.push(d);
    }
    return out;
  };
  it('keeps the resolution when the processor is slow and the GPU is not', () => {
    const ladder = sessionLadder('low');
    const t = createAutoTuner({ ladder, start: 2 });
    expect(feed(t, 60, 45, 43, 8)).toEqual([]);
    expect(t.rung).toBe(2);
    expect(t.info.state).toBe('cpu');
  });
  it('then wishes for the preset below, without a softer picture on the way', () => {
    const ladder = sessionLadder('medium');
    const t = createAutoTuner({ ladder, start: ladder.length - 2 });
    const d = feed(t, 25, 40, 38, 6)[0];
    expect(ladder[d.rung].preset).toBe('low');
    expect(d.why).toBe('down');
  });
  it('still lowers the resolution when the GPU is what is slow', () => {
    const t = createAutoTuner({ ladder: sessionLadder('low'), start: 2 });
    expect(feed(t, 10, 45, 43, 43)[0].rung).toBe(1);
  });
});
