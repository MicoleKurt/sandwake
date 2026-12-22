// The real Caller (riderMesh.js) built in Node for rig-level cape tests: a stub 2D canvas is
// enough for the procedural textures (nothing is uploaded). Measures the cloak's render mesh
// against the real body colliders and the real skinned body surface.
import * as THREE from 'three';
import { CAPSULE, CLOTH_SLEEVE } from '../src/player/cloth.js';

const fake2d = () =>
  new Proxy(
    {},
    {
      get(t, p) {
        if (p in t) return t[p];
        if (p === 'createImageData' || p === 'getImageData') {
          return (a, b, c, d) => {
            const w = c ?? a;
            const h = d ?? b;
            return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
          };
        }
        if (p === 'measureText') return () => ({ width: 1 });
        if (typeof p === 'string' && p.startsWith('create')) return () => ({ addColorStop() {} });
        return () => {};
      },
      set(t, p, v) {
        t[p] = v;
        return true;
      },
    },
  );

if (!globalThis.document) {
  globalThis.document = { createElement: () => ({ width: 1, height: 1, style: {}, getContext: () => fake2d() }) };
}

/** Build the real rider at a preset; returns { rider, ctx, cape } (cape = ctx.debug.cape). */
export async function buildCaller(preset = 'high') {
  const { createRiderMesh } = await import('../src/player/riderMesh.js');
  const ctx = {
    quality: { preset },
    events: { on: () => () => {}, emit() {} },
    debug: {},
    systems: {}, // the pose asks for the call and the ride rig (v2-callride); none here
    world: {
      heightAt: () => 0,
      normalAt: (x, z, o) => o.set(0, 1, 0),
      sunDir: new THREE.Vector3(0.3, 0.8, 0.2),
      sunColor: new THREE.Color(1, 1, 1),
      fogColor: new THREE.Color(1, 1, 1),
      storm: 0,
      wind: { strength: 0.3, dir: { x: 1, y: 0 }, gust: 0.3 },
    },
    state: { mode: 'foot', player: { position: new THREE.Vector3(), velocity: new THREE.Vector3(), yaw: 0, onGround: true, surface: 'sand' } },
    camera: new THREE.PerspectiveCamera(),
  };
  ctx.camera.position.set(0, 1.5, 3);
  const rider = createRiderMesh(ctx);
  return { rider, ctx, cape: ctx.debug.cape };
}

/** Run `frames` frames of 1/60 s in a preview pose. */
export function pose(c, preview, frames = 90, dt = 1 / 60) {
  c.rider.setPreview(preview);
  for (let i = 0; i < frames; i++) c.rider.update(dt, c.ctx.state);
}

/**
 * Deepest penetration of any cloak render vertex (outer and inner layer) into the cloak's
 * colliders (the spheres in its mask and every capsule), metres (positive = inside).
 */
export function colliderPenetration(cape, rowMin = 0, edge = 0, onlyCapsules = -1, rowMax = Infinity) {
  const cloak = cape.pieces[0];
  const pos = cloak.mesh.geo.attributes.position.array;
  const ns = cloak.mesh.S.ns;
  const { spheres, capsules } = cape.colliders;
  let worst = -Infinity;
  let where = -1;
  const nv = pos.length / 3;
  const { upCols } = cloak.mesh.S;
  let which = -1;
  for (let i = 0; i < nv; i++) {
    const row = Math.floor((i % ns) / upCols);
    if (row < rowMin || row > rowMax) continue;
    const uq = ((i % ns) % upCols) / (upCols - 1);
    if (uq < edge || uq > 1 - edge) continue;
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    for (let s = 0; s < spheres.length / 4; s++) {
      if (!(cloak.sphereMask & (1 << s)) || onlyCapsules !== -1) continue;
      const d = spheres[s * 4 + 3] - Math.hypot(x - spheres[s * 4], y - spheres[s * 4 + 1], z - spheres[s * 4 + 2]);
      if (d > worst) { worst = d; where = i; which = s; }
    }
    for (let s = 0; s < capsules.length / 7; s++) {
      if (!(onlyCapsules & (1 << s))) continue;
      const o = s * 7;
      const hx = capsules[o + 3] - capsules[o], hy = capsules[o + 4] - capsules[o + 1], hz = capsules[o + 5] - capsules[o + 2];
      const bl = hx * hx + hy * hy + hz * hz;
      let t = bl > 0 ? ((x - capsules[o]) * hx + (y - capsules[o + 1]) * hy + (z - capsules[o + 2]) * hz) / bl : 0;
      t = Math.min(1, Math.max(0, t));
      // The rider's own radius (the rig adds the sleeve to the upper arms for the cloth).
      // The yoke's arm slots (12, 13) are the rider's arms too: the real arm lies 1 to 2 cm inside.
      const rr = capsules[o + 6] - (s === CAPSULE.armL || s === CAPSULE.armR || s === 12 || s === 13 ? CLOTH_SLEEVE : 0);
      const d = rr - Math.hypot(x - capsules[o] - hx * t, y - capsules[o + 1] - hy * t, z - capsules[o + 2] - hz * t);
      if (d > worst) { worst = d; where = i; which = 100 + s; }
    }
  }
  const j = where % ns;
  return { depth: worst, vertex: where, row: Math.floor(j / upCols), col: j % upCols, collider: which, layer: where >= ns ? 'inner' : 'outer' };
}

const tv = new THREE.Vector3();
const inv = new THREE.Matrix4();

/**
 * Skinned body vertices (root space) of the meshes under the cloak: the suit, skin, leather.
 * The horn's strap (in the leather mesh, on bones of its own) is worn over the cloak: left out here,
 * checked in cape-slung.test.js.
 * @returns {Float32Array}
 */
export function bodySurface(c, names = ['cloth', 'skin', 'leather', 'sash']) {
  const root = c.rider.object3d;
  root.updateMatrixWorld(true);
  inv.copy(root.matrixWorld).invert();
  const out = [];
  root.traverse((m) => {
    if (!m.isSkinnedMesh || !m.visible) return;
    if (/lod|far|face/.test(m.name) || !names.some((n) => m.name === 'caller-' + n)) return;
    const g = m.geometry;
    const n = g.attributes.position.count;
    const bones = m.skeleton.bones;
    for (let i = 0; i < n; i++) {
      if (bones[g.attributes.skinIndex.getX(i)].name.startsWith('strap')) continue;
      m.getVertexPosition(i, tv);
      tv.applyMatrix4(m.matrixWorld).applyMatrix4(inv);
      out.push(tv.x, tv.y, tv.z);
    }
  });
  return Float32Array.from(out);
}

/**
 * Body vertices that poke out through the cloak's outer layer: for each body vertex, the
 * nearest outer render vertex within `reach`; it pokes through when it lies on the outer
 * side of that vertex's normal by more than `tol`. Only the cloak's yoke and back (render
 * rows above `vMax`) are tested, where the cloth lies on the body.
 * @returns {{ count: number, worst: number, sample: number[] }}
 */
export function pokeThrough(cape, body, { reach = 0.03, tol = 0.002, vMax = 0.55, mask = null, inside = false, edge = 0 } = {}) {
  const cloak = cape.pieces[0];
  const { upCols, upRows } = cloak.mesh.S;
  const pos = cloak.mesh.geo.attributes.position.array;
  const nrm = cloak.mesh.geo.attributes.normal.array;
  const rMax = Math.round(vMax * (upRows - 1));
  // Bucket the outer vertices on a 3 cm grid.
  const cell = reach;
  const grid = new Map();
  const keyOf = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let r = 0; r <= rMax; r++) {
    for (let q = 0; q < upCols; q++) {
      const i = r * upCols + q;
      const k = keyOf(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
      let b = grid.get(k);
      if (!b) grid.set(k, (b = []));
      b.push(i);
    }
  }
  let count = 0;
  let worst = 0;
  let sample = [];
  const flags = inside ? new Uint8Array(body.length / 3) : null;
  for (let j = 0; j < body.length; j += 3) {
    if (mask && !mask[j / 3]) continue;
    const x = body[j], y = body[j + 1], z = body[j + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = -1;
    let bd = reach * reach;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let e = -1; e <= 1; e++) {
      const B = grid.get(`${cx + a},${cy + b},${cz + e}`);
      if (!B) continue;
      for (const i of B) {
        const d = (pos[i * 3] - x) ** 2 + (pos[i * 3 + 1] - y) ** 2 + (pos[i * 3 + 2] - z) ** 2;
        if (d < bd) { bd = d; best = i; }
      }
    }
    if (best < 0) continue;
    const bq = (best % upCols) / (upCols - 1);
    if (bq < edge || bq > 1 - edge) continue;
    const s = (x - pos[best * 3]) * nrm[best * 3] + (y - pos[best * 3 + 1]) * nrm[best * 3 + 1] + (z - pos[best * 3 + 2]) * nrm[best * 3 + 2];
    // The thickness offset: the outer vertex is already +t/2 out; the poke is past it.
    if (flags && s < tol) flags[j / 3] = 1;
    if (s > tol) {
      count++;
      if (s > worst) { worst = s; sample = [x, y, z, Math.floor(best / upCols), best % upCols]; }
    }
  }
  return { count, worst, sample, flags };
}
