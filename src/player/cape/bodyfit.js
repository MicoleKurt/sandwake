/**
 * Body fit for the cape's colliders (docs/notes/v2-cape.md, review round 1, finding 1).
 *
 * The rider's capsules and spheres sit inside the body; the skinned jerkin, the shoulders and
 * the shoulder blades bulge up to 5 cm outside them, so cloth that rests on the colliders can
 * show the body through it (the mount leap with the arms thrown forward showed it plainly).
 * Here the real skinned body under the cloak is read once, at the rest pose, and every place
 * where it stands outside the collider set is covered by a few extra spheres. Each sphere is
 * bound to the bone that carries most of the skin there, so it follows every pose exactly as
 * the body does. A greedy cover: the most protruding vertex first, a sphere of radius `R`
 * tangent just outside it, repeat. Build time only; nothing here runs per frame except
 * `placeFitSpheres` (a matrix multiply per sphere) and `pushOutOf` (anchors only).
 * @module player/cape/bodyfit
 */
import * as THREE from 'three';

/** Signed distance of point (x, y, z) outside the collider set (negative inside). */
export function colliderDistance(x, y, z, spheres, sc, smask, capsules, cc, cmask, out) {
  let best = Infinity;
  let hit = -1;
  let nx = 0, ny = 1, nz = 0;
  for (let s = 0; s < sc; s++) {
    if (!(smask & (1 << s))) continue;
    const o = s * 4;
    const dx = x - spheres[o], dy = y - spheres[o + 1], dz = z - spheres[o + 2];
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const d = l - spheres[o + 3];
    if (d < best && l > 1e-9) {
      best = d;
      hit = s;
      nx = dx / l; ny = dy / l; nz = dz / l;
    }
  }
  for (let s = 0; s < cc; s++) {
    if (!(cmask & (1 << s))) continue;
    const o = s * 7;
    const hx = capsules[o + 3] - capsules[o], hy = capsules[o + 4] - capsules[o + 1], hz = capsules[o + 5] - capsules[o + 2];
    const bl = hx * hx + hy * hy + hz * hz;
    let t = bl > 0 ? ((x - capsules[o]) * hx + (y - capsules[o + 1]) * hy + (z - capsules[o + 2]) * hz) / bl : 0;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const dx = x - capsules[o] - hx * t, dy = y - capsules[o + 1] - hy * t, dz = z - capsules[o + 2] - hz * t;
    const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const d = l - capsules[o + 6];
    if (d < best && l > 1e-9) {
      best = d;
      hit = 100 + s;
      nx = dx / l; ny = dy / l; nz = dz / l;
    }
  }
  if (out) {
    out[0] = nx; out[1] = ny; out[2] = nz;
    out[3] = hit;
  }
  return best;
}

const dirTmp = new Float32Array(4);

/**
 * Move point `p` (xyz at offset `o`) out of the collider set to `margin` outside it.
 * Three passes (a point between two shapes settles outside both). No allocation.
 */
export function pushOutOf(p, o, margin, spheres, sc, smask, capsules, cc, cmask) {
  for (let pass = 0; pass < 3; pass++) {
    const d = colliderDistance(p[o], p[o + 1], p[o + 2], spheres, sc, smask, capsules, cc, cmask, dirTmp);
    if (d >= margin) return;
    const k = margin - d;
    p[o] += dirTmp[0] * k;
    p[o + 1] += dirTmp[1] * k;
    p[o + 2] += dirTmp[2] * k;
  }
}

/**
 * Fit cover spheres to the skinned body under the cloak.
 * @param {THREE.Object3D} root rider root (root space is the cape's space)
 * @param {THREE.Matrix4} inv world to root
 * @param {{ pos: ArrayLike<number>, nrm: ArrayLike<number>, upCols: number, rows: number }} shell
 *   the cloak's rest outer surface (render grid, root space) and how many render rows to use
 * @param {(x: number, y: number, z: number) => number} outside signed distance outside the colliders
 * @param {{ max?: number, R?: number, tol?: number, names?: RegExp }} [o]
 * @returns {{ bone: THREE.Bone, local: THREE.Vector3, r: number }[]}
 */
export function fitBodySpheres(root, inv, shell, outside, o = {}) {
  const max = o.max ?? 12;
  const R = o.R ?? 0.08;
  const tol = o.tol ?? 0.004;
  const names = o.names ?? /^caller-(leather|cloth|skin)$/;
  const meshes = [];
  root.traverse((m) => {
    if (m.isSkinnedMesh && names.test(m.name)) meshes.push(m);
  });
  if (!meshes.length) return [];
  root.updateMatrixWorld(true);
  // The cloak's rest outer surface on a coarse hash grid (nearest vertex within `reach`).
  const reach = 0.08;
  const grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / reach)},${Math.floor(y / reach)},${Math.floor(z / reach)}`;
  const { pos, nrm, upCols, rows } = shell;
  for (let i = 0; i < upCols * rows; i++) {
    const k = key(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    let b = grid.get(k);
    if (!b) grid.set(k, (b = []));
    b.push(i);
  }
  // Body vertices under the cloak that stand outside the colliders.
  const cand = [];
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  for (const m of meshes) {
    const g = m.geometry;
    const P = g.attributes.position;
    const N = g.attributes.normal;
    const si = g.attributes.skinIndex;
    const sw = g.attributes.skinWeight;
    if (!P || !si || !sw) continue;
    nm.getNormalMatrix(m.matrixWorld);
    for (let i = 0; i < P.count; i++) {
      m.getVertexPosition(i, v);
      v.applyMatrix4(m.matrixWorld).applyMatrix4(inv);
      const cx = Math.floor(v.x / reach), cy = Math.floor(v.y / reach), cz = Math.floor(v.z / reach);
      let best = -1;
      let bd = reach * reach;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
        const B = grid.get(`${cx + a},${cy + b},${cz + c}`);
        if (!B) continue;
        for (const j of B) {
          const d = (pos[j * 3] - v.x) ** 2 + (pos[j * 3 + 1] - v.y) ** 2 + (pos[j * 3 + 2] - v.z) ** 2;
          if (d < bd) {
            bd = d;
            best = j;
          }
        }
      }
      if (best < 0) continue;
      // On the outer side of the cloak at rest: gear worn over it (horn, strap), not body.
      const s = (v.x - pos[best * 3]) * nrm[best * 3] + (v.y - pos[best * 3 + 1]) * nrm[best * 3 + 1] + (v.z - pos[best * 3 + 2]) * nrm[best * 3 + 2];
      if (s > 0) continue;
      const out = outside(v.x, v.y, v.z);
      if (out < tol) continue;
      if (N) n.fromBufferAttribute(N, i).applyMatrix3(nm).transformDirection(inv);
      else n.set(0, 0, 1);
      let wb = -1;
      let bone = 0;
      for (let k = 0; k < 4; k++) {
        const w = sw.getComponent(i, k);
        if (w > wb) {
          wb = w;
          bone = si.getComponent(i, k);
        }
      }
      cand.push({ x: v.x, y: v.y, z: v.z, nx: n.x, ny: n.y, nz: n.z, out, bone: m.skeleton.bones[bone] });
    }
  }
  // Greedy cover: a sphere tangent just outside the most protruding vertex, until none is left.
  const fit = [];
  const c = new THREE.Vector3();
  while (fit.length < max) {
    let worst = null;
    for (const q of cand) if (q.out >= tol && (!worst || q.out > worst.out)) worst = q;
    if (!worst) break;
    c.set(worst.x - worst.nx * R, worst.y - worst.ny * R, worst.z - worst.nz * R);
    const r = R + tol * 0.5;
    for (const q of cand) {
      const d = Math.hypot(q.x - c.x, q.y - c.y, q.z - c.z) - r;
      if (d < q.out) q.out = d;
    }
    worst.out = -1;
    // Bone-local centre: root space -> world -> bone.
    const local = c.clone().applyMatrix4(root.matrixWorld).applyMatrix4(new THREE.Matrix4().copy(worst.bone.matrixWorld).invert());
    fit.push({ bone: worst.bone, local, r });
  }
  /** Largest bulge left uncovered, metres (diagnostics). */
  fit.left = 0;
  for (const q of cand) if (q.out > fit.left) fit.left = q.out;
  return fit;
}

const pv = new THREE.Vector3();

/**
 * Write the fitted spheres for the current pose into `spheres` from slot `base` (root space).
 * @param {{ bone: THREE.Bone, local: THREE.Vector3, r: number }[]} fit
 */
export function placeFitSpheres(fit, inv, spheres, base) {
  for (let i = 0; i < fit.length; i++) {
    const f = fit[i];
    pv.copy(f.local).applyMatrix4(f.bone.matrixWorld).applyMatrix4(inv);
    const o = (base + i) * 4;
    spheres[o] = pv.x;
    spheres[o + 1] = pv.y;
    spheres[o + 2] = pv.z;
    spheres[o + 3] = f.r;
  }
}

/**
 * Move point `p` (offset `o`) along the unit direction (nx, ny, nz) until it is `margin`
 * outside the collider set. Used for the yoke's targets with the yoke's outward normal: a
 * target that a raised arm has come over is lifted over the arm, never pushed under it.
 */
export function pushOutAlong(p, o, nx, ny, nz, margin, spheres, sc, smask, capsules, cc, cmask) {
  const x0 = p[o], y0 = p[o + 1], z0 = p[o + 2];
  let moved = 0;
  for (let pass = 0; pass < 10; pass++) {
    const d = colliderDistance(p[o], p[o + 1], p[o + 2], spheres, sc, smask, capsules, cc, cmask, dirTmp);
    if (d >= margin) return;
    let ex = nx, ey = ny, ez = nz;
    const hit = dirTmp[3];
    if (hit >= 100) {
      // A limb: out over it, square to its axis (the normal may run along a raised arm).
      const q = (hit - 100) * 7;
      let ax = capsules[q + 3] - capsules[q], ay = capsules[q + 4] - capsules[q + 1], az = capsules[q + 5] - capsules[q + 2];
      const al = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
      ax /= al; ay /= al; az /= al;
      const t = nx * ax + ny * ay + nz * az;
      ex = nx - ax * t; ey = ny - ay * t; ez = nz - az * t;
      const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
      if (el < 0.3) break;
      ex /= el; ey /= el; ez /= el;
    }
    // At least a centimetre a step, so a target deep inside a shape crosses it in a few steps.
    const k = Math.max(margin - d, 0.01);
    moved += k;
    if (moved > 0.16) break;
    p[o] += ex * k;
    p[o + 1] += ey * k;
    p[o + 2] += ez * k;
  }
  // No way out over the shape: out the short way.
  p[o] = x0;
  p[o + 1] = y0;
  p[o + 2] = z0;
  pushOutOf(p, o, margin, spheres, sc, smask, capsules, cc, cmask);
}
