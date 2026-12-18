import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { clusterGeometry, RIDER_LOD, RIDER_LOD_KEYS, RIDER_LOD_LAYER } from '../src/player/riderMesh.js';
import { SHADOW_LAYER } from '../src/worm/wormMesh.js';

function skinnedSphere(r, w, h) {
  const g = new THREE.SphereGeometry(r, w, h);
  const n = g.attributes.position.count;
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4).fill(2), 4));
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(new Float32Array(n * 4).map((_, i) => (i % 4 === 0 ? 1 : 0)), 4));
  g.setAttribute('aAO', new THREE.Float32BufferAttribute(new Float32Array(n).fill(0.7), 1));
  return g;
}

describe('rider level of detail', () => {
  it('reduces a dense part several times and keeps every attribute', () => {
    const g = skinnedSphere(0.12, 128, 96);
    const before = g.index.count / 3;
    const lod = clusterGeometry(g, RIDER_LOD.cell, 0);
    const after = lod.index.count / 3;
    expect(after).toBeLessThan(before / 3);
    expect(after).toBeGreaterThan(200);
    for (const name of Object.keys(g.attributes)) expect(lod.attributes[name].itemSize).toBe(g.attributes[name].itemSize);
    expect(lod.attributes.skinIndex.array[0]).toBe(2);
    expect(lod.attributes.aAO.array[0]).toBeCloseTo(0.7);
  });
  it('stays within one cell of the surface, and inside it by the shrink', () => {
    const r = 0.12;
    const g = skinnedSphere(r, 128, 96);
    const lod = clusterGeometry(g, RIDER_LOD.cell, RIDER_LOD.shrink);
    const p = lod.attributes.position;
    let maxOut = -Infinity;
    let maxIn = 0;
    for (let i = 0; i < p.count; i++) {
      const d = Math.hypot(p.getX(i), p.getY(i), p.getZ(i)) - r;
      maxOut = Math.max(maxOut, d);
      maxIn = Math.max(maxIn, -d);
    }
    expect(maxOut).toBeLessThan(0); // never outside the full surface (no self-shadow acne)
    expect(maxIn).toBeLessThan(RIDER_LOD.cell); // and never far inside it
  });
  it('never merges the two faces of a thin shell', () => {
    const a = new THREE.PlaneGeometry(0.5, 0.5, 40, 40);
    const b = new THREE.PlaneGeometry(0.5, 0.5, 40, 40);
    b.rotateY(Math.PI);
    b.translate(0, 0, -0.003);
    const ia = a.index.array;
    const ib = Array.from(b.index.array, (v) => v + a.attributes.position.count);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...a.attributes.position.array, ...b.attributes.position.array], 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute([...a.attributes.normal.array, ...b.attributes.normal.array], 3));
    g.setIndex([...ia, ...ib]);
    const lod = clusterGeometry(g, RIDER_LOD.cell, 0);
    const nz = lod.attributes.normal;
    let front = 0;
    let back = 0;
    for (let i = 0; i < nz.count; i++) (nz.getZ(i) > 0 ? front++ : back++);
    expect(front).toBeGreaterThan(100);
    expect(back).toBeGreaterThan(100);
  });
  it('casts on the layer the sun cascades already see and covers the big parts', () => {
    expect(RIDER_LOD_LAYER).toBe(SHADOW_LAYER);
    for (const k of ['skin', 'leather', 'cloth']) expect(RIDER_LOD_KEYS).toContain(k);
    expect(RIDER_LOD_KEYS).not.toContain('eye');
    expect(RIDER_LOD_KEYS).not.toContain('hair');
  });
});
