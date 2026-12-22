// The cape solver never sees world coordinates: the same motion at the map origin and at
// x = 4100 m (where a float32 step is 0.5 mm) gives the same cloth.
import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { makeCape, SECTOR } from './cape-helpers.js';
import { stepCapeSim } from '../src/player/cape/sim.js';

function runAt(x0) {
  const cape = makeCape();
  const local = Float32Array.from(cape.anchors);
  const root = new THREE.Matrix4();
  const inv = new THREE.Matrix4();
  const v = new THREE.Vector3();
  // World collider and anchor buffers in float64, as the rig keeps them.
  const capW = new Float64Array(7);
  const capL = new Float32Array(7);
  const f = { anchors: cape.anchors, capsules: capL, capsuleCount: 1, ground: { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 }, vel: [0, 0, -4.25], omega: [0, 0, 0], wind: [1, 0, 0.4], gravity: [0, -9.81, 0], sector: SECTOR };
  let t = 0;
  for (let i = 0; i < 600; i++) {
    t += 1 / 60;
    const px = x0 + Math.sin(t * 0.3) * 2;
    const pz = 300 - 4.25 * t;
    root.makeRotationY(0.4).setPosition(px, 12.5, pz);
    inv.copy(root).invert();
    for (let k = 0; k < local.length; k += 3) {
      // Skinned anchor: world = root * (local + a stride bob), then back to local.
      v.set(local[k], local[k + 1] + 0.02 * Math.sin(t * 11), local[k + 2]).applyMatrix4(root).applyMatrix4(inv);
      cape.anchors[k] = v.x;
      cape.anchors[k + 1] = v.y;
      cape.anchors[k + 2] = v.z;
    }
    for (const [o, y] of [[0, 0.9], [3, 1.4]]) {
      v.set(0, y, 0).applyMatrix4(root);
      capW[o] = v.x; capW[o + 1] = v.y; capW[o + 2] = v.z;
      v.set(capW[o], capW[o + 1], capW[o + 2]).applyMatrix4(inv);
      capL[o] = v.x; capL[o + 1] = v.y; capL[o + 2] = v.z;
    }
    capL[6] = 0.14;
    stepCapeSim(cape.sim, 1 / 60, f);
  }
  return cape.sim.render;
}

describe('cape precision', () => {
  it('identical motion at x = 0 and x = 4100 m agrees within 0.5 mm', () => {
    const a = runAt(0);
    const b = runAt(4100);
    let worst = 0;
    for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    expect(worst).toBeLessThan(0.0005);
  });
});
