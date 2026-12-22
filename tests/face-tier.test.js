// The head follows the quality tier while the game runs (round 8): every shader's program key
// changes with it, a page started on Low asks its worker for the close-up level when the tier
// rises, and the per-frame level choice does nothing while nothing changed.
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { createCallerHead, faceTier } from '../src/player/head/head.js';

/** Just enough of the rider for the head: one bone per name, empty part sets. */
function rig(tier) {
  const posted = [];
  vi.stubGlobal('Worker', class {
    constructor() {
      posted.worker = this;
    }
    postMessage(m) {
      posted.push(m);
    }
    terminate() {}
  });
  const bones = ['chest', 'neck', 'head'].map((name) => Object.assign(new THREE.Bone(), { name }));
  const root = new THREE.Group();
  for (const b of bones) root.add(b);
  const skeleton = new THREE.Skeleton(bones);
  const hair = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshPhysicalMaterial());
  hair.name = 'caller-hair';
  hair.material.alphaMap = { image: { width: 8, height: 8, getContext: () => null }, needsUpdate: false };
  root.add(hair);
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(0, 1.6, -4);
  cam.updateMatrixWorld();
  const ctx = { quality: { preset: tier }, camera: cam, debug: {}, world: {} };
  const parts = { eye: { add() {} }, hair: { add() {} } };
  const riderShader = (mat, shared, o) => {
    mat.onBeforeCompile = () => {};
    mat.customProgramCacheKey = () => `rider-${o.key}`;
    return mat;
  };
  const head = createCallerHead(ctx, { parts, skeleton, bones: { chest: 0, neck: 1, head: 2 }, riderShader, shared: {}, env: null });
  head.attach(root);
  root.updateMatrixWorld(true);
  return { ctx, head, root, posted, hair };
}

describe('the head and the quality tier', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('every program key changes from Low to Medium to High (skin, far skin, eye, hair)', () => {
    const doc = { createElement: () => ({ getContext: () => null }) };
    vi.stubGlobal('document', doc);
    const { ctx, head } = rig('low');
    head.update(0.016);
    const at = (t) => {
      ctx.quality.preset = t;
      head.update(0.016);
      return ctx.debug.face.state().keys;
    };
    const low = at('low');
    const med = at('medium');
    const high = at('high');
    expect(low).toHaveLength(4);
    for (let i = 0; i < 4; i++) expect(med[i], `low/medium ${i}`).not.toBe(low[i]);
    // (The eye is the same on Medium and High.)
    for (const i of [0, 1, 3]) expect(high[i], `medium/high ${i}`).not.toBe(med[i]);
    expect(high[1]).not.toBe(high[0]); // the far skin has its own, plainer program
    expect(at('low')).toEqual(low);
    head.dispose();
  });

  it('asks for the close-up level when a page started on Low goes up, once, and for larger maps on Ultra', () => {
    const { ctx, head, posted } = rig('low');
    expect([...posted]).toEqual([{ tier: 'low' }]);
    ctx.quality.preset = 'high';
    head.update(0.016);
    head.update(0.016);
    expect(posted.slice(1)).toEqual([{ tier: 'high', upgrade: true }]);
    ctx.quality.preset = 'medium';
    head.update(0.016);
    ctx.quality.preset = 'high';
    head.update(0.016);
    expect(posted).toHaveLength(2);
    ctx.quality.preset = 'ultra';
    head.update(0.016);
    expect(posted[2]).toEqual({ tier: 'ultra', upgrade: true });
    head.dispose();
  });

  it('only High and Ultra pay for pores, fuzz and two specular lobes', () => {
    expect(faceTier('medium')).toMatchObject({ fuzz: false, lobes: false, thin: false, refract: true });
    expect(faceTier('low')).toMatchObject({ fuzz: false, lobes: false, refract: false, low: true });
    expect(faceTier('ultra')).toEqual(faceTier('high'));
  });
});
