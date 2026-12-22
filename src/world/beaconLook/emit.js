/**
 * Flat-shaded triangle collector for the beacon look (spec beacon-realism B3-B6).
 *
 * Every vertex carries the stone attributes the beacon materials read:
 *   aFace  (x: kind / seam distance, y: height above the pedestal top, z: arris wear or -1 for
 *           the sand bed)
 *   aExtra (x: per-block tone 0..1, y: baked AO, z: block width m, w: block height m)
 *   aBlk   (x, y: block-local position in metres from the block's lower-left corner,
 *           z: block hash 0..1, w: auxiliary value, see the material using it)
 *
 * A vertex is passed as a plain array:
 *   [x, y, z, f0, f1, f2, tone, ao, bw, bh, bu, bv, hash, aux]
 * An optional transform (`xf`) is applied to every position before the normal is taken, so a
 * shaft can be built untwisted and twisted per vertex (spec T12: rotation is a function of
 * height at every vertex).
 * @module world/beaconLook/emit
 */
import * as THREE from 'three';

/** Floats per stored vertex: position 3, normal 3, aFace 3, aExtra 4, aBlk 4. */
const STRIDE = 17;
/** Input vertex length (without the normal). */
export const VLEN = 14;

/**
 * Make an input vertex.
 * @returns {number[]}
 */
export function V(x, y, z, f0 = 0, f1 = y, f2 = 0, tone = 0.5, ao = 1, bw = 0, bh = 0, bu = 0, bv = 0, hash = 0, aux = 0) {
  return [x, y, z, f0, f1, f2, tone, ao, bw, bh, bu, bv, hash, aux];
}

export class Emitter {
  /**
   * @param {((p: number[]) => void) | null} [xf] in-place position transform (p[0..2])
   */
  constructor(xf = null) {
    this.data = new Float32Array(STRIDE * 3 * 2048);
    this.n = 0;
    this.xf = xf;
    /** Triangles whose normal y is below this are dropped (buried undersides). */
    this.minNy = -2;
    this._a = new Array(VLEN);
    this._b = new Array(VLEN);
    this._c = new Array(VLEN);
  }

  /** Triangle count so far. */
  get triangles() {
    return Math.floor(this.n / 3);
  }

  _push(v, nx, ny, nz) {
    if ((this.n + 1) * STRIDE > this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    const d = this.data;
    const o = this.n * STRIDE;
    d[o] = v[0];
    d[o + 1] = v[1];
    d[o + 2] = v[2];
    d[o + 3] = nx;
    d[o + 4] = ny;
    d[o + 5] = nz;
    for (let k = 3; k < VLEN; k++) d[o + 3 + k] = v[k];
    this.n++;
  }

  /**
   * Push a flat triangle whose normal is flipped to agree with the hint (dx, dy, dz), given
   * in the untransformed frame (it is transformed with the triangle).
   * @param {number[]} a @param {number[]} b @param {number[]} c
   * @param {number} dx @param {number} dy @param {number} dz
   */
  tri(a, b, c, dx, dy, dz) {
    let A = a;
    let B = b;
    let C = c;
    if (this.xf) {
      for (let k = 0; k < VLEN; k++) {
        this._a[k] = a[k];
        this._b[k] = b[k];
        this._c[k] = c[k];
      }
      // Transform the hint as an offset from the centroid.
      const cx = (a[0] + b[0] + c[0]) / 3;
      const cy = (a[1] + b[1] + c[1]) / 3;
      const cz = (a[2] + b[2] + c[2]) / 3;
      const h = [cx + dx, cy + dy, cz + dz];
      const o = [cx, cy, cz];
      this.xf(h);
      this.xf(o);
      dx = h[0] - o[0];
      dy = h[1] - o[1];
      dz = h[2] - o[2];
      this.xf(this._a);
      this.xf(this._b);
      this.xf(this._c);
      A = this._a;
      B = this._b;
      C = this._c;
    }
    const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2];
    const vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-10) return;
    nx /= l;
    ny /= l;
    nz /= l;
    if (nx * dx + ny * dy + nz * dz < 0) {
      const t = B;
      B = C;
      C = t;
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    if (ny < this.minNy) return;
    this._push(A, nx, ny, nz);
    this._push(B, nx, ny, nz);
    this._push(C, nx, ny, nz);
  }

  /** Quad a-b-c-d (in order round its edge) as two triangles. */
  quad(a, b, c, d, dx, dy, dz) {
    this.tri(a, b, c, dx, dy, dz);
    this.tri(a, c, d, dx, dy, dz);
  }

  /**
   * Push a triangle with explicit smooth normals (n arrays) and no transform; wound to agree.
   */
  smoothTri(a, na, b, nb, c, nc) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    if (gx * (na[0] + nb[0] + nc[0]) + gy * (na[1] + nb[1] + nc[1]) + gz * (na[2] + nb[2] + nc[2]) < 0) {
      this._push(a, na[0], na[1], na[2]);
      this._push(c, nc[0], nc[1], nc[2]);
      this._push(b, nb[0], nb[1], nb[2]);
      return;
    }
    this._push(a, na[0], na[1], na[2]);
    this._push(b, nb[0], nb[1], nb[2]);
    this._push(c, nc[0], nc[1], nc[2]);
  }

  /** @returns {THREE.BufferGeometry} non-indexed */
  build() {
    const n = this.n;
    const d = this.data;
    const pos = new Float32Array(n * 3);
    const nor = new Float32Array(n * 3);
    const face = new Float32Array(n * 3);
    const extra = new Float32Array(n * 4);
    const blk = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const o = i * STRIDE;
      for (let k = 0; k < 3; k++) {
        pos[i * 3 + k] = d[o + k];
        nor[i * 3 + k] = d[o + 3 + k];
        face[i * 3 + k] = d[o + 6 + k];
      }
      for (let k = 0; k < 4; k++) {
        extra[i * 4 + k] = d[o + 9 + k];
        blk[i * 4 + k] = d[o + 13 + k];
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('aFace', new THREE.BufferAttribute(face, 3));
    g.setAttribute('aExtra', new THREE.BufferAttribute(extra, 4));
    g.setAttribute('aBlk', new THREE.BufferAttribute(blk, 4));
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * A chamfered box: six inset faces, twelve bevels and eight corner facets. `place(p)` maps a
 * box-local point (centred, axis-aligned) to the emitter frame in place; the attributes are
 * copied from `attr` (indices 3..13 of a vertex), with block-local UV set per face.
 * @param {Emitter} em
 * @param {(p: number[]) => void} place
 * @param {number} sx @param {number} sy @param {number} sz full sizes
 * @param {number} c chamfer
 * @param {number[]} attr template vertex (VLEN long)
 * @param {(y: number, ny: number) => number} [aoOf] AO from the box-local y (0 = centre) and normal y
 */
export function chamferBox(em, place, sx, sy, sz, c, attr, aoOf) {
  const hx = sx / 2, hy = sy / 2, hz = sz / 2;
  c = Math.min(c, hx * 0.45, hy * 0.45, hz * 0.45);
  const P = (x, y, z, ny) => {
    const v = attr.slice();
    v[0] = x;
    v[1] = y;
    v[2] = z;
    v[8] = Math.max(sx, sz);
    v[9] = sy;
    v[10] = x + hx + (z + hz) * 0.37;
    v[11] = y + hy;
    if (aoOf) v[7] = attr[7] * aoOf(y, ny);
    place(v);
    return v;
  };
  // Each corner of the box is cut by a plane; points are (sign x, sign y, sign z, which axis is full).
  const pt = (sxn, syn, szn, ax) => {
    const x = sxn * (ax === 0 ? hx : hx - c);
    const y = syn * (ax === 1 ? hy : hy - c);
    const z = szn * (ax === 2 ? hz : hz - c);
    return [x, y, z];
  };
  const cen = [0, 0, 0];
  place(cen);
  const emitPoly = (pts, nx, ny, nz) => {
    const vs = pts.map((p) => P(p[0], p[1], p[2], ny));
    // Outward hint: from the box centre (transformed) toward the polygon centroid.
    let mx = 0, my = 0, mz = 0;
    for (const v of vs) {
      mx += v[0] / vs.length;
      my += v[1] / vs.length;
      mz += v[2] / vs.length;
    }
    const hxv = mx - cen[0], hyv = my - cen[1], hzv = mz - cen[2];
    for (let i = 1; i + 1 < vs.length; i++) em.tri(vs[0], vs[i], vs[i + 1], hxv, hyv, hzv);
  };
  // Faces.
  for (const s of [-1, 1]) {
    emitPoly([pt(s, -1, -1, 0), pt(s, 1, -1, 0), pt(s, 1, 1, 0), pt(s, -1, 1, 0)], s, 0, 0);
    emitPoly([pt(-1, s, -1, 1), pt(1, s, -1, 1), pt(1, s, 1, 1), pt(-1, s, 1, 1)], 0, s, 0);
    emitPoly([pt(-1, -1, s, 2), pt(1, -1, s, 2), pt(1, 1, s, 2), pt(-1, 1, s, 2)], 0, 0, s);
  }
  // Edge bevels (between two faces) and corner facets.
  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      // Edges along z (x = a, y = b)
      emitPoly([pt(a, b, -1, 0), pt(a, b, 1, 0), pt(a, b, 1, 1), pt(a, b, -1, 1)], a, b, 0);
      // Edges along x (y = a, z = b)
      emitPoly([pt(-1, a, b, 1), pt(1, a, b, 1), pt(1, a, b, 2), pt(-1, a, b, 2)], 0, a, b);
      // Edges along y (x = a, z = b)
      emitPoly([pt(a, -1, b, 0), pt(a, 1, b, 0), pt(a, 1, b, 2), pt(a, -1, b, 2)], a, 0, b);
      for (const d of [-1, 1]) emitPoly([pt(a, b, d, 0), pt(a, b, d, 1), pt(a, b, d, 2)], a, b, d);
    }
  }
}

/** Integer hash to 0..1. */
export function hash01(n) {
  let h = (n | 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Give slivers without a direction a normal: a zero normal is a NaN pixel, and the bloom
 * spreads one NaN pixel over the whole picture.
 * @param {THREE.BufferGeometry} g @returns {number} how many were mended
 */
export function safeNormals(g) {
  const n = g.attributes.normal;
  let bad = 0;
  for (let i = 0; i < n.count; i++) {
    const l = Math.hypot(n.getX(i), n.getY(i), n.getZ(i));
    if (l > 0.3) continue;
    n.setXYZ(i, 0, 1, 0);
    bad++;
  }
  return bad;
}
