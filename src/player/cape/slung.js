/**
 * What hangs outside the cloak: the bone horn across the back and its strap. Both were fixed to
 * the chest, so an arm swung back drove the cloth out over the bell, and the strap over the left
 * shoulder ran half in and half out of the yoke. Here they ride on the cloth: after each cloth
 * update the horn turns about its mouthpiece until its visible length lies on the cloak, and the
 * strap is laid on the cloth from the left shoulder to the bell. Bones carry both, so nothing new
 * is drawn.
 * @module player/cape/slung
 */
import * as THREE from 'three';

/** The strap's middle over the cloth, metres (it is 4 mm thick). */
const STRAP_LIE = 0.006;
/** Half the strap's width, metres. */
const STRAP_HALF = 0.0095;
/** Clear air left under the horn, metres. */
const HORN_GAP = 0.002;
/** Seconds in which horn and strap settle back once the cloth has gone from under them. */
const SETTLE = 0.3;
/** Furthest either is lifted, metres. */
const LIFT_MAX = 0.14;
/** The horn is tucked in at the shoulder up to this share of its chord from the mouthpiece. */
const TUCKED = 0.3;
/** Which way the bell is lifted, chest space: straight back. */
const OUT_BELL = new THREE.Vector3(-0.2, 0.1, 0.97).normalize();

/** The cloak's rows that can lie under horn and strap (share of all, from the neckline down). */
const ROWS = 0.6;
/** Longest side of a drawn cloth cell up there, on the coarsest preset, metres. */
const CELL = 0.06;
/** Drawn columns above which every second vertex is read. */
const FINE = 60;

/**
 * Where the line from the origin along d meets a triangle (corners a, b, c), or -Infinity.
 * Both sides of the cloth count.
 */
function meets(ax, ay, az, bx, by, bz, cx, cy, cz, d) {
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const hx = d.y * vz - d.z * vy, hy = d.z * vx - d.x * vz, hz = d.x * vy - d.y * vx;
  const det = ux * hx + uy * hy + uz * hz;
  if (Math.abs(det) < 1e-10) return -Infinity;
  const u = -(ax * hx + ay * hy + az * hz) / det;
  if (u < 0 || u > 1) return -Infinity;
  const qx = -ay * uz + az * uy, qy = -az * ux + ax * uz, qz = -ax * uy + ay * ux;
  const v = (d.x * qx + d.y * qy + d.z * qz) / det;
  if (v < 0 || u + v > 1) return -Infinity;
  return (vx * qx + vy * qy + vz * qz) / det;
}

/**
 * How far a ball has to go along a direction to lie outside the cloak: past the outermost cloth
 * in its way. Folds do not matter (the yoke turns sharply over the shoulders), and where no cloth
 * is in the way, as beyond its open front edges, the answer is 0.
 * @param {{ mesh: { S: { upCols: number, upRows: number }, steps: number[], band: number, geo: THREE.BufferGeometry } }} cloak
 * @param {{ x: number, y: number, z: number }} p the ball's middle, root space
 * @param {{ x: number, y: number, z: number }} d unit direction, root space
 * @param {number} r its radius, metres
 * @param {number} [wide] cloth points this far beside the line count in full (half the width of a strap), metres
 * @returns {number} metres, 0 to LIFT_MAX
 */
export function wayOut(cloak, p, d, r, wide = 0) {
  const { S, steps, band, geo } = cloak.mesh;
  const pos = geo.attributes.position.array;
  const { upCols, upRows } = S;
  // Up close the cloth is drawn four times finer than it is simulated: half of that is enough here.
  const step = band === 0 && steps[0] === 1 && upCols > FINE && (upCols - 1) % 2 === 0 ? 2 : steps[band];
  const last = Math.floor((ROWS * (upRows - 1)) / step) * step;
  const reach = LIFT_MAX + r + CELL;
  const near = Math.max(r, CELL) ** 2;
  let most = 0;
  for (let j = 0; j < last; j += step) {
    const down = step * upCols * 3;
    for (let q = 0; q + step < upCols; q += step) {
      const i = (j * upCols + q) * 3;
      const y = pos[i + 1] - p.y;
      if (y > reach || y < -reach) continue;
      const x = pos[i] - p.x, z = pos[i + 2] - p.z;
      const along = x * d.x + y * d.y + z * d.z;
      const beside = x * x + y * y + z * z - along * along;
      if (beside > near) continue;
      if (beside < wide * wide && along > -r && along < LIFT_MAX) most = Math.max(most, along + r);
      // The ball against the corner, and the line through its middle against the two triangles.
      if (beside < r * r && along > -r && along < LIFT_MAX) most = Math.max(most, along + Math.sqrt(r * r - Math.max(0, beside)));
      const e = i + step * 3, f = i + down, g = f + step * 3;
      const ex = pos[e] - p.x, ey = pos[e + 1] - p.y, ez = pos[e + 2] - p.z;
      const fx = pos[f] - p.x, fy = pos[f + 1] - p.y, fz = pos[f + 2] - p.z;
      const gx = pos[g] - p.x, gy = pos[g + 1] - p.y, gz = pos[g + 2] - p.z;
      const at = Math.max(meets(x, y, z, fx, fy, fz, ex, ey, ez, d), meets(ex, ey, ez, fx, fy, fz, gx, gy, gz, d));
      if (at > -r && at < LIFT_MAX) most = Math.max(most, at + r);
    }
  }
  return Math.min(LIFT_MAX, most);
}

/**
 * @param {object} o
 * @param {THREE.Object3D} o.root the Caller's root (the cloth's space)
 * @param {THREE.Object3D} o.chest
 * @param {THREE.Object3D} o.horn the slung horn's bone, a child of the chest at its origin
 * @param {{ p: THREE.Vector3, r: number }[]} o.line the horn's centre line from the mouthpiece to the
 *   bell, chest space at rest, with its radius
 * @param {{ bone: THREE.Object3D, rest: THREE.Vector3, out: THREE.Vector3, tie: number, entries: { b: THREE.Object3D, w: number, local: THREE.Vector3 }[] }[]} o.strap
 *   rings of the strap carried by a bone of their own (children of the chest at its origin): the
 *   ring's middle and outward direction in chest space at rest, how it is skinned (`entries`), and
 *   `tie`: how far it goes with the horn (1 where it is fastened to it), or -1 where it must stay
 *   as skinned
 */
export function createSlungGear({ root, chest, horn, line, strap }) {
  const inv = new THREE.Matrix4();
  const toRoot = new THREE.Matrix4();
  const toChest = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  const n = new THREE.Vector3();
  const e0 = line[0].p;
  const e1 = line[line.length - 1].p;
  const chord = new THREE.Vector3().subVectors(e1, e0).normalize();
  const len = e0.distanceTo(e1);
  /** Each point's share of the way from the mouthpiece to the bell, along the chord. */
  const share = line.map((s) => Math.min(1, Math.max(0, p.subVectors(s.p, e0).dot(chord) / len)));
  let lift = 0;
  const strapLift = new Float32Array(strap.length);
  const want = new Float32Array(strap.length);
  const at = strap.map(() => new THREE.Vector3());
  const way = strap.map(() => new THREE.Vector3());
  const settle = (now, want, k) => (want > now ? want : now + (want - now) * k);

  return {
    /** The bell's lift and each strap ring's, metres (tests). */
    get lift() {
      return lift;
    },
    strapLift,
    /**
     * @param {number} dt @param {any} cloak the cloth rig's cloak piece, just written
     * @param {boolean} [still] take the lifts as they are (after a jump), no easing
     */
    update(dt, cloak, still = false) {
      if (cloak.mesh.band > 1) return; // too far to see: keep what is there
      const k = still ? 1 : 1 - Math.exp(-dt / SETTLE);
      inv.copy(root.matrixWorld).invert();
      toRoot.multiplyMatrices(inv, chest.matrixWorld);
      toChest.copy(toRoot).invert();
      // --- The horn turns about its mouthpiece, which is tucked in at the right shoulder: the
      // least lift of the bell that brings every point of the visible part out onto the cloth.
      n.copy(OUT_BELL).transformDirection(toRoot);
      let out = 0;
      for (let i = 0; i < line.length; i++) {
        if (share[i] < TUCKED) continue;
        p.copy(line[i].p).applyMatrix4(toRoot);
        out = Math.max(out, wayOut(cloak, p, n, line[i].r + HORN_GAP) / share[i]);
      }
      lift = settle(lift, Math.min(LIFT_MAX, out), k);
      n.copy(e1).addScaledVector(OUT_BELL, lift).sub(e0).normalize();
      horn.quaternion.setFromUnitVectors(chord, n);
      horn.position.copy(e0).sub(n.copy(e0).applyQuaternion(horn.quaternion));
      // --- The strap: each carried ring where its skin puts it (or on the horn), then on the cloth.
      for (let i = 0; i < strap.length; i++) {
        const s = strap[i];
        p.set(0, 0, 0);
        for (let j = 0; j < s.entries.length; j++) {
          q.copy(s.entries[j].local).applyMatrix4(s.entries[j].b.matrixWorld);
          p.addScaledVector(q, s.entries[j].w);
        }
        p.applyMatrix4(inv);
        if (s.tie > 0) p.lerp(q.copy(s.rest).applyQuaternion(horn.quaternion).add(horn.position).applyMatrix4(toRoot), s.tie);
        at[i].copy(p);
        want[i] = s.tie < 0 ? 0 : wayOut(cloak, p, way[i].copy(s.out).transformDirection(toRoot), STRAP_LIE, STRAP_HALF);
      }
      for (let i = 0; i < strap.length; i++) {
        const s = strap[i];
        if (s.tie >= 0) {
          // The cloth's edge lies between two carried rings: the one past it comes along.
          const beside = Math.max(i > 0 ? want[i - 1] : 0, i + 1 < strap.length ? want[i + 1] : 0);
          strapLift[i] = settle(strapLift[i], Math.max(want[i], beside), k);
        }
        s.bone.position.copy(at[i]).addScaledVector(way[i], strapLift[i]).applyMatrix4(toChest).sub(s.rest);
      }
      horn.updateMatrixWorld(true);
      for (let i = 0; i < strap.length; i++) strap[i].bone.updateMatrixWorld(true);
    },
  };
}
