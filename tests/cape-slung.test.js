// The slung horn and its strap on the real Caller (src/player/cape/slung.js): both lie outside the
// cloak in every gait. Until this check the horn was fixed to the chest: at a run the cloth, driven
// back by the arm, stood 13 cm out over the bell, and the strap ran half through the yoke.
import * as THREE from 'three';
import { describe, it, expect, beforeAll } from 'vitest';
import { buildCaller, pose } from './cape-rig-helpers.js';

const POSES = [
  ['idle', { mode: 'foot', speed: 0 }],
  ['walk', { mode: 'foot', speed: 1.6 }],
  ['jog', { mode: 'foot', speed: 4.1 }],
  ['run on sand', { mode: 'foot', speed: 7 }],
  ['run on hard ground', { mode: 'foot', speed: 8.2 }],
  ['mount', { mode: 'mount', speed: 20, saddle: true }],
  ['ride, still', { mode: 'ride', speed: 0, saddle: true }],
  ['ride 32 m/s', { mode: 'ride', speed: 32, saddle: true }],
  ['ride 62 m/s', { mode: 'ride', speed: 62, saddle: true }],
];
/** Vertices round a ring of the horn's sweep and of the strap (the last repeats the first). */
const ROUND = 17;
/** The horn's rings, and the first one clear of the shoulder it is tucked in at. */
const HORN_RINGS = 40;
const HORN_CLEAR = 13;
/** The strap's rings, and those of its run from the left shoulder to the bell. */
const STRAP_RINGS = 100;
const STRAP_LEFT = 60;

const v = new THREE.Vector3();
const inv = new THREE.Matrix4();
const toRoot = new THREE.Matrix4();

describe.each(['low', 'high', 'ultra'])('horn and strap over the cloak, %s', (preset) => {
  let c;
  let horn;
  let strap;
  let chest;
  let hornAt;
  let strapAt;
  const cloth = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  const ray = new THREE.Raycaster();
  beforeAll(async () => {
    c = await buildCaller(preset);
    c.rider.object3d.traverse((m) => {
      if (m.isSkinnedMesh && m.name === 'caller-bone') horn = m;
      if (m.isSkinnedMesh && m.name === 'caller-leather') strap = m;
    });
    const bones = horn.skeleton.bones;
    chest = bones.find((b) => b.name === 'chest');
    const first = (mesh, bone) => {
      const si = mesh.geometry.attributes.skinIndex;
      const sw = mesh.geometry.attributes.skinWeight;
      const k = bones.findIndex((b) => b.name === bone);
      for (let i = 0; i < si.count; i++) if (si.getX(i) === k && sw.getX(i) > 0.99) return i;
      return -1;
    };
    hornAt = first(horn, 'hornPack');
    strapAt = first(strap, 'strap60') - STRAP_LEFT * ROUND;
    expect(hornAt).toBeGreaterThanOrEqual(0);
    expect(strapAt).toBeGreaterThanOrEqual(0);
  }, 60000);

  /** Middle of a ring, root space. */
  const middle = (mesh, start, q) => {
    const p = new THREE.Vector3();
    for (let j = 0; j < ROUND - 1; j++) p.add(mesh.getVertexPosition(start + q * ROUND + j, v));
    return p.divideScalar(ROUND - 1).applyMatrix4(mesh.matrixWorld).applyMatrix4(inv);
  };
  /** How much further out than a point the cloak's outer face lies (0: none over it), metres. */
  const covered = (p, dir) => {
    ray.set(p, dir);
    ray.far = 0.2;
    let far = 0;
    for (const hit of ray.intersectObject(cloth, false)) far = Math.max(far, hit.distance);
    return far;
  };

  it.each(POSES)('%s', (_name, pv) => {
    pose(c, pv, 90);
    const root = c.rider.object3d;
    let hornIn = 0;
    let strapIn = 0;
    let at = '';
    for (let f = 0; f < 15; f++) {
      pose(c, pv, 3);
      root.updateMatrixWorld(true);
      inv.copy(root.matrixWorld).invert();
      toRoot.multiplyMatrices(inv, chest.matrixWorld);
      const m = c.cape.pieces[0].mesh;
      const n = m.S.ns;
      // The outer face alone, at full detail.
      const index = [];
      for (let r = 0; r + 1 < m.S.upRows * 0.7; r++) {
        for (let q = 0; q + 1 < m.S.upCols; q++) {
          const i = r * m.S.upCols + q;
          index.push(i, i + m.S.upCols, i + 1, i + 1, i + m.S.upCols, i + m.S.upCols + 1);
        }
      }
      cloth.geometry.dispose();
      cloth.geometry = new THREE.BufferGeometry();
      cloth.geometry.setAttribute('position', new THREE.BufferAttribute(m.geo.attributes.position.array.slice(0, n * 3), 3));
      cloth.geometry.setIndex(index);
      const back = new THREE.Vector3(-0.2, 0.1, 0.97).normalize().transformDirection(toRoot);
      for (let q = HORN_CLEAR; q < HORN_RINGS; q += 3) {
        const d = covered(middle(horn, hornAt, q), back);
        if (d > hornIn) {
          hornIn = d;
          at = `horn ring ${q}, frame ${f}`;
        }
      }
      for (let q = STRAP_LEFT; q < STRAP_RINGS; q++) {
        const p = middle(strap, strapAt, q);
        // Out of the body there: up over the shoulder, back behind it, forward on the chest.
        const l = p.clone().applyMatrix4(toRoot.clone().invert());
        const out = new THREE.Vector3(0, Math.max(l.z > 0 ? 0 : -1, l.y - 0.1), l.z).normalize().transformDirection(toRoot);
        const d = covered(p, out);
        if (d > strapIn) {
          strapIn = d;
          at += ` strap ring ${q}, frame ${f}`;
        }
      }
    }
    console.log(`${preset} ${_name}: horn ${(hornIn * 1000).toFixed(1)} mm, strap ${(strapIn * 1000).toFixed(1)} mm under the cloth at most`);
    // The middle of the horn (9 to 40 mm thick through) and of the strap never lies under the cloth.
    expect(hornIn, at).toBeLessThan(0.004);
    expect(strapIn, at).toBeLessThan(0.008);
  }, 60000);

  it('lies still on the back when he stands', () => {
    pose(c, { mode: 'foot', speed: 7 }, 60);
    pose(c, { mode: 'foot', speed: 0 }, 240);
    const pack = horn.skeleton.bones.find((b) => b.name === 'hornPack');
    v.set(-0.2, 0, 0.15);
    const bell = v.clone().applyQuaternion(pack.quaternion).add(pack.position).distanceTo(v);
    expect(bell).toBeLessThan(0.02);
  }, 60000);
});

describe('after a quality change', () => {
  it('the rebuilt cloak still carries horn and strap', async () => {
    const c = await buildCaller('low');
    let change = null;
    c.rider.dispose();
    c.ctx.events.on = (name, fn) => {
      if (name === 'quality:change') change = fn;
      return () => {};
    };
    const { createRiderMesh } = await import('../src/player/riderMesh.js');
    c.rider = createRiderMesh(c.ctx);
    c.cape = c.ctx.debug.cape;
    pose(c, { mode: 'foot', speed: 7 }, 30);
    const before = c.cape.pieces[0].mesh.S.upCols;
    c.ctx.quality.preset = 'high';
    change();
    expect(c.cape.pieces[0].mesh.S.upCols).toBeGreaterThan(before); // the cloak, not the sash
    pose(c, { mode: 'foot', speed: 7 }, 60);
    let bell = 0;
    c.rider.object3d.traverse((o) => {
      if (o.name === 'hornPack') bell = 2 * Math.acos(Math.min(1, Math.abs(o.quaternion.w)));
    });
    expect(bell).toBeGreaterThan(0.05); // lifted off the back by the cloth over the swung arm
  }, 60000);
});
