/**
 * Verlet cloth for the Caller (PLAN 4, WP2 spec 2.1, character-direction.md): the long cloak
 * (yoke and hanging cloak as one surface) and the sash tail.
 *
 * The solver (`createCloth`, `stepCloth`) is pure: typed arrays in, typed arrays out, no
 * three.js, no ctx, so it runs in Vitest. Particles live in world space, so moving anchors
 * through still air produces the speed coupling for free. Fixed 120 Hz substeps, Gauss-Seidel
 * distance constraints (structural, shear, bend), long-range attachments against stretch at
 * riding speed, sphere and capsule colliders with friction, a ground plane, per-triangle
 * aerodynamic drag (growing faster than linearly with speed) with edge flutter, bearing
 * wedges round the body axis (the cloak stays behind the frontal plane, the sash tail in
 * front of it), pins that sweep round the body in turns, and a teleport guard.
 *
 * `createClothRig(ctx, rider)` builds the Caller's pieces, steps them from the rider's
 * sockets and colliders, and renders each piece as a Catmull-Rom upsampled mesh in the
 * rider's local space, the cloak with fold relief driven by its compression.
 * @module player/cloth
 */
import * as THREE from 'three';
import { createDrape, applyDrape, edgeThickness } from './body/drape.js';
import { createLocalWind } from './body/wind.js';

/** Fixed substep, seconds. */
export const CLOTH_STEP = 1 / 120;
const MAX_SUBSTEPS = 4;
const GRAVITY = -9.81;
const LRA_SLACK = 1.05;
const COLLIDE_MARGIN = 0.006;
const COLLIDE_FRICTION = 0.6;
const GROUND_CLEARANCE = 0.015;
const GROUND_FRICTION = 0.5;
const MAX_REL_WIND = 32;
const TELEPORT_DIST = 3;

/**
 * @typedef {Object} ClothSpec
 * @property {number} cols
 * @property {number} rows
 * @property {Float32Array|number[]} rest   rest positions, row-major (row 0 first), xyz
 * @property {number[]} pinned              particle indices held by anchors (anchor order)
 * @property {number} [damp=0.98]           velocity kept per substep
 * @property {number} [cDrag=6]             aerodynamic coefficient, 1/s per m/s of normal wind
 * @property {number} [iters=4]             constraint passes per substep
 * @property {number} [flutter=2.2]         flutter amplitude, m/s
 * @property {number} [bendK=0.25]          stiffness of the skip-one bend links
 * @property {number} [bend2K=0]            stiffness of skip-two bend links (0: none)
 * @property {number} [bendKu]              stiffness of the skip-one links along a row (default bendK);
 *   a stiffer value keeps a curved rest shape (a cloak's curve round the body) from flattening
 * @property {number} [bend2Ku]             same for the skip-two links along a row (default bend2K)
 * @property {number} [maxAccel=Infinity]   cap on the air acceleration of one particle, m/s^2
 * @property {number} [hang=-1]             if >= 0: a free particle may rise at most to
 *   `pinY - hang * restDistanceAlongColumn` (stops a skirt flipping over its waist)
 * @property {number} [upDamp=0]            0..1: share of upward velocity (relative to the
 *   pins) removed per substep
 * @property {number} [dragPow=0]           drag grows with (relative wind / dragRef)^dragPow on
 *   top of the linear term, so a light cloak hangs at a walk and streams at a sprint
 * @property {number} [dragRef=4]           reference air speed of `dragPow`, m/s
 * @property {number} [flutterEdge=0]       0..1: share of the flutter kept away from the free
 *   edges (1: flutter only at the hem and the free side edges)
 */

/**
 * @typedef {Object} Cloth
 * @property {number} n @property {number} cols @property {number} rows
 * @property {Float32Array} pos @property {Float32Array} prev @property {Float32Array} invMass
 * @property {{a: Uint16Array, b: Uint16Array, rest: Float32Array, k: Float32Array, count: number}} cons
 * @property {{root: Int32Array, maxLen: Float32Array}} lra
 * @property {Uint16Array} tris
 * @property {Int32Array} pins
 */

/**
 * Build a rectangular cloth from rest positions. Pure.
 * @param {ClothSpec} spec
 * @returns {Cloth & Record<string, any>}
 */
export function createCloth(spec) {
  const { cols, rows } = spec;
  const n = cols * rows;
  const pos = Float32Array.from(spec.rest);
  const prev = Float32Array.from(spec.rest);
  const invMass = new Float32Array(n).fill(1);
  const pins = Int32Array.from(spec.pinned);
  for (const i of pins) invMass[i] = 0;

  const ca = [];
  const cb = [];
  const ck = [];
  const link = (i, j, k) => {
    ca.push(i);
    cb.push(j);
    ck.push(k);
  };
  const id = (r, c) => r * cols + c;
  const bendK = spec.bendK ?? 0.25;
  const bend2K = spec.bend2K ?? 0;
  const bendKu = spec.bendKu ?? bendK;
  const bend2Ku = spec.bend2Ku ?? bend2K;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (c + 1 < cols) link(id(r, c), id(r, c + 1), 1.0);
      if (r + 1 < rows) link(id(r, c), id(r + 1, c), 1.0);
      if (r + 1 < rows && c + 1 < cols) {
        link(id(r, c), id(r + 1, c + 1), 0.8);
        link(id(r, c + 1), id(r + 1, c), 0.8);
      }
      if (c + 2 < cols) link(id(r, c), id(r, c + 2), bendKu);
      if (r + 2 < rows) link(id(r, c), id(r + 2, c), bendK);
      if (bend2Ku > 0 && c + 3 < cols) link(id(r, c), id(r, c + 3), bend2Ku);
      if (bend2K > 0 && r + 3 < rows) link(id(r, c), id(r + 3, c), bend2K);
    }
  }
  const count = ca.length;
  const rest = new Float32Array(count);
  for (let k = 0; k < count; k++) {
    const i = ca[k] * 3;
    const j = cb[k] * 3;
    rest[k] = Math.hypot(pos[j] - pos[i], pos[j + 1] - pos[i + 1], pos[j + 2] - pos[i + 2]);
  }

  // Long-range attachment: each free particle is tied to the pin nearest along its column.
  const root = new Int32Array(n).fill(-1);
  const maxLen = new Float32Array(n);
  const sAlong = new Float32Array(n);
  for (let c = 0; c < cols; c++) {
    let pinRow = -1;
    let acc = 0;
    for (let r = 0; r < rows; r++) {
      const i = id(r, c);
      if (invMass[i] === 0) {
        pinRow = r;
        acc = 0;
        continue;
      }
      if (pinRow < 0) continue;
      const j = id(r - 1, c);
      acc += Math.hypot(pos[i * 3] - pos[j * 3], pos[i * 3 + 1] - pos[j * 3 + 1], pos[i * 3 + 2] - pos[j * 3 + 2]);
      root[i] = id(pinRow, c);
      maxLen[i] = acc;
      sAlong[i] = acc;
    }
  }

  const tris = new Uint16Array((rows - 1) * (cols - 1) * 6);
  const triCount = new Float32Array(n);
  let t = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = id(r, c);
      const b = id(r, c + 1);
      const d = id(r + 1, c);
      const e = id(r + 1, c + 1);
      tris[t++] = a; tris[t++] = d; tris[t++] = b;
      tris[t++] = b; tris[t++] = d; tris[t++] = e;
      triCount[a] += 2; triCount[b] += 2; triCount[d] += 2; triCount[e] += 2;
    }
  }
  for (let i = 0; i < n; i++) triCount[i] = triCount[i] > 0 ? 1 / triCount[i] : 0;
  // Flutter weight per particle: 1 at the hem and the free side edges, falling inward.
  const fe = spec.flutterEdge ?? 0;
  const edgeW = new Float32Array(n).fill(1);
  if (fe > 0) {
    let maxS = 0;
    for (let i = 0; i < n; i++) maxS = Math.max(maxS, sAlong[i]);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = id(r, c);
        const side = Math.min(c, cols - 1 - c) / Math.max(1, (cols - 1) * 0.25);
        const hem = maxS > 0 ? sAlong[i] / maxS : 1;
        const w = Math.max(hem * hem, 1 - Math.min(1, side));
        edgeW[i] = 1 - fe + fe * w;
      }
    }
  }

  const anchorPrev = new Float32Array(pins.length * 3);
  for (let p = 0; p < pins.length; p++) {
    anchorPrev[p * 3] = pos[pins[p] * 3];
    anchorPrev[p * 3 + 1] = pos[pins[p] * 3 + 1];
    anchorPrev[p * 3 + 2] = pos[pins[p] * 3 + 2];
  }

  return {
    n,
    cols,
    rows,
    pos,
    prev,
    invMass,
    cons: { a: Uint16Array.from(ca), b: Uint16Array.from(cb), rest, k: Float32Array.from(ck), count },
    lra: { root, maxLen },
    tris,
    pins,
    sAlong,
    triInv: triCount,
    accel: new Float32Array(n * 3),
    anchorPrev,
    anchorNow: new Float32Array(pins.length * 3),
    damp: spec.damp ?? 0.98,
    cDrag: spec.cDrag ?? 6,
    iters: spec.iters ?? 4,
    flutter: spec.flutter ?? 2.2,
    maxAccel: spec.maxAccel ?? Infinity,
    hang: spec.hang ?? -1,
    upDamp: spec.upDamp ?? 0,
    dragPow: spec.dragPow ?? 0,
    dragRef: spec.dragRef ?? 4,
    edgeW,
    acc: 0,
    time: 0,
  };
}

/**
 * @typedef {Object} ClothEnv
 * @property {Float32Array} anchors      target pin positions this frame (xyz per pin, pin order)
 * @property {number[]|Float32Array} wind  air velocity, m/s, world
 * @property {Float32Array} [spheres]    x, y, z, r per sphere
 * @property {number} [sphereCount]
 * @property {Float32Array} [capsules]   ax, ay, az, bx, by, bz, r per capsule
 * @property {number} [capsuleCount]
 * @property {number} [sphereMask]       bit i enables sphere i (default all)
 * @property {number} [capsuleMask]      bit i enables capsule i (default all)
 * @property {{x: number, y: number, z: number, nx: number, ny: number, nz: number}|null} [ground]
 * @property {Float32Array} [points]     extra one-way colliders: xyz per point (another cloth)
 * @property {number} [pointCount]
 * @property {number} [pointR]           radius of the point colliders, metres
 * @property {{x: number, z: number, fx: number, fz: number, lo: number, hi?: number}|null} [sector]
 *   keep free particles in a wedge round a vertical axis at (x, z) facing (fx, fz): the
 *   absolute bearing from the facing must stay within [lo, hi] (hi defaults to pi), so
 *   lo = pi/2 keeps a cloak behind the body's frontal plane and hi < pi/2 keeps a sash in
 *   front of it
 * @property {{x0: number, z0: number, x1: number, z1: number, a: number}|null} [spin]  the body
 *   turned by `a` radians (about +y) about an axis that moved from (x0, z0) to (x1, z1) this
 *   frame: substep anchors sweep along that arc instead of cutting the chord
 * @property {boolean} [snap]            move the cloth rigidly onto its anchors (resync after
 *   skipped frames), like the teleport guard
 */

/**
 * Advance a cloth by `dt` seconds in fixed substeps. Pure apart from mutating `c`.
 * @param {ReturnType<typeof createCloth>} c
 * @param {number} dt
 * @param {ClothEnv} env
 * @returns {number} substeps taken
 */
export function stepCloth(c, dt, env) {
  const { anchors } = env;
  const ap = c.anchorPrev;
  // Teleport guard: a big anchor jump moves the whole cloth rigidly.
  const jx = anchors[0] - ap[0];
  const jy = anchors[1] - ap[1];
  const jz = anchors[2] - ap[2];
  if (env.snap || jx * jx + jy * jy + jz * jz > TELEPORT_DIST * TELEPORT_DIST) {
    const { pos, prev } = c;
    for (let i = 0; i < c.n; i++) {
      pos[i * 3] += jx; pos[i * 3 + 1] += jy; pos[i * 3 + 2] += jz;
      prev[i * 3] = pos[i * 3]; prev[i * 3 + 1] = pos[i * 3 + 1]; prev[i * 3 + 2] = pos[i * 3 + 2];
    }
    ap.set(anchors);
  }

  c.acc += Math.min(dt, 0.1);
  let steps = Math.floor(c.acc / CLOTH_STEP);
  if (steps > MAX_SUBSTEPS) {
    steps = MAX_SUBSTEPS;
    c.acc = 0;
  } else {
    c.acc -= steps * CLOTH_STEP;
  }
  const an = c.anchorNow;
  const sp = env.spin;
  const spinA = sp && Math.abs(sp.a) > 1e-4 ? sp.a : 0;
  const cA = Math.cos(spinA);
  const sA = Math.sin(spinA);
  for (let s = 0; s < steps; s++) {
    const f = (s + 1) / steps;
    if (spinA) {
      // A(f) = c(f) + R(f a)(A0 - c0) + f [(A1 - c1) - R(a)(A0 - c0)]: exact at both ends,
      // and the pins sweep round the body instead of cutting through it.
      const cf = Math.cos(spinA * f);
      const sf = Math.sin(spinA * f);
      const cx = sp.x0 + (sp.x1 - sp.x0) * f;
      const cz = sp.z0 + (sp.z1 - sp.z0) * f;
      for (let k = 0; k < an.length; k += 3) {
        const lx = ap[k] - sp.x0;
        const lz = ap[k + 2] - sp.z0;
        const rx1 = cA * lx + sA * lz;
        const rz1 = -sA * lx + cA * lz;
        const ex = anchors[k] - sp.x1 - rx1;
        const ez = anchors[k + 2] - sp.z1 - rz1;
        an[k] = cx + cf * lx + sf * lz + ex * f;
        an[k + 1] = ap[k + 1] + (anchors[k + 1] - ap[k + 1]) * f;
        an[k + 2] = cz - sf * lx + cf * lz + ez * f;
      }
    } else {
      for (let k = 0; k < an.length; k++) an[k] = ap[k] + (anchors[k] - ap[k]) * f;
    }
    c.time += CLOTH_STEP;
    integrate(c, CLOTH_STEP, env);
    // Pinned particles have zero inverse mass, so the passes never move them.
    for (let it = 0; it < c.iters; it++) solveDistances(c);
    solveLra(c);
    if (c.hang >= 0) solveHang(c);
    solveColliders(c, env);
    if (env.points && env.pointCount) solvePoints(c, env.points, env.pointCount, env.pointR ?? 0.04);
    if (env.sector) solveSector(c, env.sector);
    solveGround(c, env.ground);
  }
  if (steps > 0) ap.set(anchors);
  return steps;
}

function integrate(c, h, env) {
  const { pos, prev, invMass, accel, tris, triInv, sAlong, edgeW, dragPow, dragRef } = c;
  const n = c.n;
  accel.fill(0);
  const wx = env.wind[0];
  const wy = env.wind[1];
  const wz = env.wind[2];
  const inv3h = 1 / (3 * h);
  for (let t = 0; t < tris.length; t += 3) {
    const a = tris[t] * 3;
    const b = tris[t + 1] * 3;
    const d = tris[t + 2] * 3;
    // Triangle velocity and normal.
    const vx = (pos[a] - prev[a] + pos[b] - prev[b] + pos[d] - prev[d]) * inv3h;
    const vy = (pos[a + 1] - prev[a + 1] + pos[b + 1] - prev[b + 1] + pos[d + 1] - prev[d + 1]) * inv3h;
    const vz = (pos[a + 2] - prev[a + 2] + pos[b + 2] - prev[b + 2] + pos[d + 2] - prev[d + 2]) * inv3h;
    let rx = wx - vx;
    let ry = wy - vy;
    let rz = wz - vz;
    let rl = Math.sqrt(rx * rx + ry * ry + rz * rz);
    if (rl > MAX_REL_WIND) {
      const s = MAX_REL_WIND / rl;
      rx *= s; ry *= s; rz *= s;
      rl = MAX_REL_WIND;
    }
    const e1x = pos[b] - pos[a], e1y = pos[b + 1] - pos[a + 1], e1z = pos[b + 2] - pos[a + 2];
    const e2x = pos[d] - pos[a], e2y = pos[d + 1] - pos[a + 1], e2z = pos[d + 2] - pos[a + 2];
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (nl < 1e-12) continue;
    nx /= nl; ny /= nl; nz /= nl;
    // Flutter: a travelling wave along the piece, faster in faster air.
    const s = (sAlong[tris[t]] + sAlong[tris[t + 1]] + sAlong[tris[t + 2]]) / 3;
    const ew = (edgeW[tris[t]] + edgeW[tris[t + 1]] + edgeW[tris[t + 2]]) / 3;
    const flutter = c.flutter * ew * Math.sin(6.0 * s - c.time * (4.0 + 0.5 * rl)) * Math.min(1, rl / 6);
    const dn = (rx * nx + ry * ny + rz * nz + flutter) * c.cDrag * (dragPow > 0 ? 1 + Math.pow(rl / dragRef, dragPow) : 1);
    const fx = dn * nx;
    const fy = dn * ny;
    const fz = dn * nz;
    for (let q = 0; q < 3; q++) {
      const i = tris[t + q];
      const w = triInv[i];
      accel[i * 3] += fx * w;
      accel[i * 3 + 1] += fy * w;
      accel[i * 3 + 2] += fz * w;
    }
  }
  const damp = c.damp;
  const h2 = h * h;
  const amax = c.maxAccel;
  // Mean vertical motion of the pins this substep (the body's own up/down).
  const { pins, anchorNow } = c;
  // Velocity damping acts relative to the pins' mean motion (the body), not the world:
  // damping world velocity would act as an uncapped head wind on a running body.
  let bx = 0;
  let by = 0;
  let bz = 0;
  if (pins.length) {
    for (let p = 0; p < pins.length; p++) {
      bx += anchorNow[p * 3] - pos[pins[p] * 3];
      by += anchorNow[p * 3 + 1] - pos[pins[p] * 3 + 1];
      bz += anchorNow[p * 3 + 2] - pos[pins[p] * 3 + 2];
    }
    bx /= pins.length;
    by /= pins.length;
    bz /= pins.length;
  }
  const keep = 1 - damp;
  let pinDy = 0;
  if (c.upDamp > 0 && pins.length) {
    for (let p = 0; p < pins.length; p++) pinDy += anchorNow[p * 3 + 1] - pos[pins[p] * 3 + 1];
    pinDy /= pins.length;
  }
  for (let i = 0; i < n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    const x = pos[k], y = pos[k + 1], z = pos[k + 2];
    if (amax < Infinity) {
      const al = Math.sqrt(accel[k] * accel[k] + accel[k + 1] * accel[k + 1] + accel[k + 2] * accel[k + 2]);
      if (al > amax) {
        const sc = amax / al;
        accel[k] *= sc; accel[k + 1] *= sc; accel[k + 2] *= sc;
      }
    }
    if (c.upDamp > 0) {
      const rel = y - prev[k + 1] - pinDy;
      if (rel > 0) prev[k + 1] += rel * c.upDamp;
    }
    pos[k] = x + (x - prev[k]) * damp + bx * keep + accel[k] * h2;
    pos[k + 1] = y + (y - prev[k + 1]) * damp + by * keep + (GRAVITY + accel[k + 1]) * h2;
    pos[k + 2] = z + (z - prev[k + 2]) * damp + bz * keep + accel[k + 2] * h2;
    prev[k] = x; prev[k + 1] = y; prev[k + 2] = z;
  }
  // Pins follow their anchors; prev keeps last position so pin velocity is known.
  for (let p = 0; p < pins.length; p++) {
    const k = pins[p] * 3;
    prev[k] = pos[k]; prev[k + 1] = pos[k + 1]; prev[k + 2] = pos[k + 2];
    pos[k] = anchorNow[p * 3]; pos[k + 1] = anchorNow[p * 3 + 1]; pos[k + 2] = anchorNow[p * 3 + 2];
  }
}

function solveDistances(c) {
  const { pos, invMass } = c;
  const { a, b, rest, k, count } = c.cons;
  for (let q = 0; q < count; q++) {
    const i = a[q] * 3;
    const j = b[q] * 3;
    const wi = invMass[a[q]];
    const wj = invMass[b[q]];
    const w = wi + wj;
    if (w === 0) continue;
    const dx = pos[j] - pos[i];
    const dy = pos[j + 1] - pos[i + 1];
    const dz = pos[j + 2] - pos[i + 2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1e-9) continue;
    const s = ((d - rest[q]) / (d * w)) * k[q];
    pos[i] += dx * s * wi; pos[i + 1] += dy * s * wi; pos[i + 2] += dz * s * wi;
    pos[j] -= dx * s * wj; pos[j + 1] -= dy * s * wj; pos[j + 2] -= dz * s * wj;
  }
}

function solveLra(c) {
  const { pos } = c;
  const { root, maxLen } = c.lra;
  for (let i = 0; i < c.n; i++) {
    const r = root[i];
    if (r < 0) continue;
    const k = i * 3;
    const q = r * 3;
    const dx = pos[k] - pos[q];
    const dy = pos[k + 1] - pos[q + 1];
    const dz = pos[k + 2] - pos[q + 2];
    const lim = maxLen[i] * LRA_SLACK;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 > lim * lim) {
      const s = lim / Math.sqrt(d2);
      pos[k] = pos[q] + dx * s; pos[k + 1] = pos[q + 1] + dy * s; pos[k + 2] = pos[q + 2] + dz * s;
    }
  }
}

/** A skirt may swing out but never rise over its own waist: cap height per column. */
function solveHang(c) {
  const { pos, prev } = c;
  const { root } = c.lra;
  const sAlong = c.sAlong;
  for (let i = 0; i < c.n; i++) {
    const r = root[i];
    if (r < 0) continue;
    const k = i * 3 + 1;
    const top = pos[r * 3 + 1] - c.hang * sAlong[i];
    if (pos[k] > top) {
      const d = pos[k] - top;
      pos[k] = top;
      prev[k] = Math.min(prev[k], pos[k] + d * 0.5);
    }
  }
}

/** One-way collision against points of another cloth (sash tails against the hem). */
function solvePoints(c, pts, count, rad) {
  const { pos, prev, invMass } = c;
  const r2 = rad * rad;
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    for (let q = 0; q < count; q++) {
      const o = q * 3;
      const dx = pos[k] - pts[o];
      const dy = pos[k + 1] - pts[o + 1];
      const dz = pos[k + 2] - pts[o + 2];
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r2 && d2 > 1e-12) {
        const d = Math.sqrt(d2);
        pushOut(pos, prev, k, dx / d, dy / d, dz / d, rad - d, COLLIDE_FRICTION);
      }
    }
  }
}

/** Push particle k out along unit normal (nx,ny,nz) by `depth`, damping its tangential motion. */
function pushOut(pos, prev, k, nx, ny, nz, depth, friction) {
  pos[k] += nx * depth; pos[k + 1] += ny * depth; pos[k + 2] += nz * depth;
  const vx = pos[k] - prev[k];
  const vy = pos[k + 1] - prev[k + 1];
  const vz = pos[k + 2] - prev[k + 2];
  const vn = vx * nx + vy * ny + vz * nz;
  const tx = (vx - vn * nx) * friction;
  const ty = (vy - vn * ny) * friction;
  const tz = (vz - vn * nz) * friction;
  const keep = vn > 0 ? vn : 0;
  prev[k] = pos[k] - (tx + nx * keep);
  prev[k + 1] = pos[k + 1] - (ty + ny * keep);
  prev[k + 2] = pos[k + 2] - (tz + nz * keep);
}

function solveColliders(c, env) {
  const { pos, prev, invMass } = c;
  const sp = env.spheres;
  const cp = env.capsules;
  const sc = sp ? (env.sphereCount ?? sp.length / 4) : 0;
  const cc = cp ? (env.capsuleCount ?? cp.length / 7) : 0;
  const sm = env.sphereMask ?? -1;
  const cm = env.capsuleMask ?? -1;
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    for (let s = 0; s < sc; s++) {
      if (!(sm & (1 << s))) continue;
      const o = s * 4;
      const dx = pos[k] - sp[o];
      const dy = pos[k + 1] - sp[o + 1];
      const dz = pos[k + 2] - sp[o + 2];
      const r = sp[o + 3] + COLLIDE_MARGIN;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r && d2 > 1e-12) {
        const d = Math.sqrt(d2);
        pushOut(pos, prev, k, dx / d, dy / d, dz / d, r - d, COLLIDE_FRICTION);
      }
    }
    for (let s = 0; s < cc; s++) {
      if (!(cm & (1 << s))) continue;
      const o = s * 7;
      // Cheap reject: outside the capsule's bounding sphere.
      const mx = pos[k] - (cp[o] + cp[o + 3]) * 0.5;
      const my = pos[k + 1] - (cp[o + 1] + cp[o + 4]) * 0.5;
      const mz = pos[k + 2] - (cp[o + 2] + cp[o + 5]) * 0.5;
      const hx = cp[o + 3] - cp[o];
      const hy = cp[o + 4] - cp[o + 1];
      const hz = cp[o + 5] - cp[o + 2];
      const br = 0.5 * Math.sqrt(hx * hx + hy * hy + hz * hz) + cp[o + 6] + COLLIDE_MARGIN;
      if (mx * mx + my * my + mz * mz > br * br) continue;
      const ax = cp[o], ay = cp[o + 1], az = cp[o + 2];
      const bx = cp[o + 3] - ax, by = cp[o + 4] - ay, bz = cp[o + 5] - az;
      const bl = bx * bx + by * by + bz * bz;
      let t = bl > 0 ? ((pos[k] - ax) * bx + (pos[k + 1] - ay) * by + (pos[k + 2] - az) * bz) / bl : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = pos[k] - (ax + bx * t);
      const dy = pos[k + 1] - (ay + by * t);
      const dz = pos[k + 2] - (az + bz * t);
      const r = cp[o + 6] + COLLIDE_MARGIN;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < r * r && d2 > 1e-12) {
        const d = Math.sqrt(d2);
        pushOut(pos, prev, k, dx / d, dy / d, dz / d, r - d, COLLIDE_FRICTION);
      }
    }
  }
}

/**
 * Keep free particles behind and beside a body: never inside the cone of half-angle `lo` in
 * front of the vertical axis through (x, z) facing (fx, fz). A particle that strays in is
 * rotated about the axis back to the cone's edge (same radius and height), so a cloak can
 * swing round the sides but can never wrap through the body to the front. With `hi`, the
 * particles are also kept from swinging further back than that bearing (the sash tail, which
 * hangs in front of the frontal plane the cloak stays behind).
 * @param {ReturnType<typeof createCloth>} c
 * @param {{x: number, z: number, fx: number, fz: number, lo: number, hi?: number}} sec
 */
export function solveSector(c, sec) {
  const { pos, prev, invMass } = c;
  const rx = -sec.fz;
  const rz = sec.fx;
  const cl = Math.cos(sec.lo);
  const sl = Math.sin(sec.lo);
  const hi = sec.hi ?? Math.PI;
  const ch = Math.cos(hi);
  const shi = Math.sin(hi);
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    const dx = pos[k] - sec.x;
    const dz = pos[k + 2] - sec.z;
    const f = dx * sec.fx + dz * sec.fz;
    const r = dx * rx + dz * rz;
    const rad = Math.sqrt(f * f + r * r);
    if (rad < 1e-6) continue;
    // Inside the front cone (forward component above rad * cos(lo)), or behind the back
    // limit (below rad * cos(hi)): rotate to the nearer edge, same radius and height.
    const front = f > rad * cl;
    if (front || f < rad * ch) {
      const sgn = r >= 0 ? 1 : -1;
      const nf = rad * (front ? cl : ch);
      const nr = rad * (front ? sl : shi) * sgn;
      const nx = sec.x + sec.fx * nf + rx * nr;
      const nz = sec.z + sec.fz * nf + rz * nr;
      prev[k] += nx - pos[k];
      prev[k + 2] += nz - pos[k + 2];
      pos[k] = nx;
      pos[k + 2] = nz;
    }
  }
}

function solveGround(c, g) {
  if (!g) return;
  const { pos, prev, invMass } = c;
  for (let i = 0; i < c.n; i++) {
    if (invMass[i] === 0) continue;
    const k = i * 3;
    const h = (pos[k] - g.x) * g.nx + (pos[k + 1] - g.y) * g.ny + (pos[k + 2] - g.z) * g.nz;
    if (h < GROUND_CLEARANCE) pushOut(pos, prev, k, g.nx, g.ny, g.nz, GROUND_CLEARANCE - h, GROUND_FRICTION);
  }
}


// ---------------------------------------------------------------------------------------
// Rendering: Catmull-Rom upsampled grid in the rider's local space.

/**
 * Catmull-Rom taps for `out` samples spread over `n` control points.
 * @param {number} n control points
 * @param {number} out samples (>= 2)
 * @returns {{ base: Int32Array, w: Float32Array }} 4 weights per sample, taps base-1..base+2
 */
export function catmullTaps(n, out) {
  const base = new Int32Array(out);
  const w = new Float32Array(out * 4);
  for (let s = 0; s < out; s++) {
    const x = (s / (out - 1)) * (n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    const t = x - i;
    const t2 = t * t;
    const t3 = t2 * t;
    base[s] = i;
    w[s * 4] = 0.5 * (-t3 + 2 * t2 - t);
    w[s * 4 + 1] = 0.5 * (3 * t3 - 5 * t2 + 2);
    w[s * 4 + 2] = 0.5 * (-3 * t3 + 4 * t2 + t);
    w[s * 4 + 3] = 0.5 * (t3 - t2);
  }
  return { base, w };
}

/**
 * Render mesh for one cloth piece: the upsampled surface and, when `thick` > 0, an inner
 * layer offset along the normal plus a strip joining the two along the free edges (the
 * left, right and bottom borders), so the cloth shows its thickness at the hem and edges.
 * @param {ReturnType<typeof createCloth>} c
 * @param {object} o
 * @param {number} o.upCols @param {number} o.upRows render grid size
 * @param {(v: number, u: number) => number} o.dirt 0..1 sand staining at render vertex (v, u in 0..1)
 * @param {number} o.lenM @param {number} o.widthM physical size for metre UVs
 * @param {THREE.Material} o.material
 * @param {(v: number, u: number, out: THREE.Color) => THREE.Color} o.color outer vertex colour
 * @param {(v: number, u: number, out: THREE.Color) => THREE.Color} [o.innerColor]
 * @param {(v: number, u: number) => number} [o.ao] ambient occlusion of the outer face
 * @param {number} [o.innerAO] ambient occlusion of the inner face
 * @param {number} [o.thick] cloth thickness, metres
 */
function createPieceMesh(c, o) {
  const { upCols, upRows } = o;
  const thick = o.thick ?? 0;
  const layers = thick > 0 ? 2 : 1;
  const ns = upCols * upRows;
  const nv = ns * layers;
  const geo = new THREE.BufferGeometry();
  const position = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const normal = new THREE.BufferAttribute(new Float32Array(nv * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const uv = new Float32Array(nv * 2);
  const uv1 = new Float32Array(nv * 2);
  const aDirt = new Float32Array(nv);
  const aAO = new Float32Array(nv);
  const color = new Float32Array(nv * 3);
  const col = new THREE.Color();
  for (let L = 0; L < layers; L++) {
    for (let r = 0; r < upRows; r++) {
      for (let q = 0; q < upCols; q++) {
        const i = L * ns + r * upCols + q;
        const u = q / (upCols - 1);
        const v = r / (upRows - 1);
        uv[i * 2] = u * o.widthM;
        uv[i * 2 + 1] = v * o.lenM;
        uv1[i * 2] = u;
        uv1[i * 2 + 1] = v;
        aDirt[i] = o.dirt(v, u);
        aAO[i] = L === 0 ? (o.ao ? o.ao(v, u) : 1) : (o.innerAO ?? 0.6);
        (L === 0 || !o.innerColor ? o.color : o.innerColor)(v, u, col);
        color[i * 3] = col.r;
        color[i * 3 + 1] = col.g;
        color[i * 3 + 2] = col.b;
      }
    }
  }
  const idx = [];
  for (let r = 0; r < upRows - 1; r++) {
    for (let q = 0; q < upCols - 1; q++) {
      const a = r * upCols + q;
      idx.push(a, a + upCols, a + 1, a + 1, a + upCols, a + upCols + 1);
      if (layers > 1) {
        const b = a + ns;
        idx.push(b, b + 1, b + upCols, b + 1, b + upCols + 1, b + upCols);
      }
    }
  }
  if (layers > 1) {
    // Edge strips: left column, right column, bottom row.
    const strip = (a, b) => idx.push(a, b, a + ns, b, b + ns, a + ns);
    for (let r = 0; r < upRows - 1; r++) {
      strip((r + 1) * upCols, r * upCols);
      strip(r * upCols + upCols - 1, (r + 1) * upCols + upCols - 1);
    }
    const last = (upRows - 1) * upCols;
    for (let q = 0; q < upCols - 1; q++) strip(last + q, last + q + 1);
  }
  geo.setIndex(idx);
  geo.setAttribute('position', position);
  geo.setAttribute('normal', normal);
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  geo.setAttribute('aDirt', new THREE.BufferAttribute(aDirt, 1));
  geo.setAttribute('aAO', new THREE.BufferAttribute(aAO, 1));
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  const mesh = new THREE.Mesh(geo, o.material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  const rowsT = catmullTaps(c.rows, upRows);
  const colsT = catmullTaps(c.cols, upCols);
  // Index of the outer surface only, for its normals.
  const surfIndex = new Uint32Array((upRows - 1) * (upCols - 1) * 6);
  let k = 0;
  for (let r = 0; r < upRows - 1; r++) {
    for (let q = 0; q < upCols - 1; q++) {
      const a = r * upCols + q;
      surfIndex[k++] = a; surfIndex[k++] = a + upCols; surfIndex[k++] = a + 1;
      surfIndex[k++] = a + 1; surfIndex[k++] = a + upCols; surfIndex[k++] = a + upCols + 1;
    }
  }
  let folds = null;
  if (o.folds) {
    // Fold layout (see addFolds): rest segment lengths, gather per row, phase per column.
    const F = o.folds;
    const { cols, rows, pos } = c;
    const restSeg = new Float32Array(rows * (cols - 1));
    for (let r = 0; r < rows; r++) {
      for (let q = 0; q < cols - 1; q++) {
        const a = (r * cols + q) * 3;
        restSeg[r * (cols - 1) + q] = Math.hypot(pos[a + 3] - pos[a], pos[a + 4] - pos[a + 1], pos[a + 5] - pos[a + 2]);
      }
    }
    const gather = new Float32Array(rows);
    for (let r = 0; r < rows; r++) gather[r] = F.gather(r / (rows - 1));
    const phase = new Float32Array(upCols);
    const colWeight = new Float32Array(upCols);
    for (let q = 0; q < upCols; q++) {
      const u = q / (upCols - 1);
      const ph = 2 * Math.PI * F.count * u + 0.9 * Math.sin(2 * Math.PI * 2.3 * u + 1.2) + 0.5 * Math.sin(2 * Math.PI * 5.1 * u + 0.3);
      // Each fold its own depth (a hash of its index), with a shallower secondary ripple, so
      // the folds never read as regular pleats.
      const k = Math.floor(ph / (2 * Math.PI) + 0.25);
      const h = Math.sin(k * 127.1 + 311.7) * 43758.5453;
      const depth = 0.45 + 0.55 * (h - Math.floor(h));
      phase[q] = Math.max(-1, Math.sin(ph) * depth + 0.22 * Math.sin(2.3 * ph + 1.7));
      // Shallower at the free edges (rolled hem), uneven across the cloak.
      const edge = Math.min(u, 1 - u);
      colWeight[q] = (0.35 + 0.65 * Math.min(1, edge / 0.07)) * (0.7 + 0.3 * Math.sin(2 * Math.PI * 1.3 * u + 0.3));
    }
    const rowWeight = new Float32Array(upRows);
    for (let r = 0; r < upRows; r++) rowWeight[r] = F.rowWeight(r / (upRows - 1));
    folds = { count: F.count, maxA: F.maxA, restSeg, gather, phase, colWeight, rowWeight, k: new Float32Array(rows * (cols - 1)), width: new Float32Array(rows) };
    // Body realism (body/drape.js): the cloak's tubular fold field, its valley amount per
    // vertex for the shader (aFold) and a doubled hem and edges.
    if (F.drape) {
      folds.drape = createDrape({ upCols, upRows, rows, cols, vPin: F.drape.vPin });
      folds.aFold = new THREE.BufferAttribute(new Float32Array(nv), 1).setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aFold', folds.aFold);
      folds.thickAt = edgeThickness(upCols, upRows);
    }
  }
  return { mesh, geo, rowsT, colsT, upCols, upRows, index: surfIndex, thick, ns, folds };
}

/** Write the upsampled cloth surface into the piece mesh, in the space given by `toLocal`. */
function writePiece(c, piece, toLocal) {
  const { rowsT, colsT, upCols, upRows, ns, thick } = piece;
  const out = piece.geo.attributes.position.array;
  const nrm = piece.geo.attributes.normal.array;
  const pos = c.pos;
  const cols = c.cols;
  const rows = c.rows;
  const e = toLocal.elements;
  for (let r = 0; r < upRows; r++) {
    const rb = rowsT.base[r];
    for (let q = 0; q < upCols; q++) {
      const cbase = colsT.base[q];
      let x = 0, y = 0, z = 0;
      for (let i = 0; i < 4; i++) {
        const ri = Math.min(rows - 1, Math.max(0, rb - 1 + i));
        const wr = rowsT.w[r * 4 + i];
        for (let j = 0; j < 4; j++) {
          const ci = Math.min(cols - 1, Math.max(0, cbase - 1 + j));
          const w = wr * colsT.w[q * 4 + j];
          const k = (ri * cols + ci) * 3;
          x += pos[k] * w; y += pos[k + 1] * w; z += pos[k + 2] * w;
        }
      }
      const o = (r * upCols + q) * 3;
      out[o] = e[0] * x + e[4] * y + e[8] * z + e[12];
      out[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
      out[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
    }
  }
  computeNormals(out, nrm, piece.index, ns * 3);
  if (piece.folds?.drape) {
    const F = piece.folds;
    applyDrape(F.drape, c, F.restSeg, upCols, upRows, out, nrm);
    computeNormals(out, nrm, piece.index, ns * 3);
    const af = F.aFold.array;
    af.set(F.drape.fold, 0);
    if (af.length > ns) af.set(F.drape.fold, ns);
    F.aFold.needsUpdate = true;
  } else if (piece.folds) {
    addFolds(c, piece, out, nrm);
    computeNormals(out, nrm, piece.index, ns * 3);
  }
  if (thick > 0) {
    // Inner layer: offset against the outer normal, facing the other way.
    const off = ns * 3;
    const tk = piece.folds?.thickAt;
    for (let i = 0; i < off; i++) {
      nrm[off + i] = -nrm[i];
      out[off + i] = out[i] - nrm[i] * (tk ? tk[(i / 3) | 0] : thick);
    }
  }
  piece.geo.attributes.position.needsUpdate = true;
  piece.geo.attributes.normal.needsUpdate = true;
}

/**
 * Fold relief for a cloth cut wider than its pin line and gathered there (the cloak): the
 * simulated grid is too coarse to buckle into flutes, so every rendered vertex is lifted
 * along its normal by vertical folds whose depth follows the cloth's local compression. A
 * row of fabric `gather` times as wide as the simulated row would need folds of amplitude
 * (wavelength / pi) * sqrt(gather - 1) to fit; columns squeezed together (legs pushing,
 * turning) deepen them, columns spread by the wind flatten them. Outward only, so the
 * relief never pushes the cloth into the body it rests on.
 */
function addFolds(c, piece, out, nrm) {
  const F = piece.folds;
  const { upCols, upRows } = piece;
  const { cols, rows, pos } = c;
  const kRow = F.k;
  const width = F.width;
  // Compression per simulated segment, and each row's current width.
  for (let r = 0; r < rows; r++) {
    let w = 0;
    for (let q = 0; q < cols - 1; q++) {
      const a = (r * cols + q) * 3;
      const d = Math.hypot(pos[a + 3] - pos[a], pos[a + 4] - pos[a + 1], pos[a + 5] - pos[a + 2]);
      kRow[r * (cols - 1) + q] = (F.gather[r] * F.restSeg[r * (cols - 1) + q]) / Math.max(d, 1e-4);
      w += d;
    }
    width[r] = w;
  }
  const N = F.count;
  for (let ur = 0; ur < upRows; ur++) {
    const v = ur / (upRows - 1);
    const wv = F.rowWeight[ur];
    if (wv <= 0) continue;
    const xr = v * (rows - 1);
    const r0 = Math.min(rows - 2, Math.floor(xr));
    const tr = xr - r0;
    const lam = (width[r0] * (1 - tr) + width[r0 + 1] * tr) / N;
    for (let uq = 0; uq < upCols; uq++) {
      const u = uq / (upCols - 1);
      const xc = u * (cols - 1);
      const q = Math.min(cols - 2, Math.floor(xc));
      const k = kRow[r0 * (cols - 1) + q] * (1 - tr) + kRow[(r0 + 1) * (cols - 1) + q] * tr;
      let A = (lam / Math.PI) * Math.sqrt(Math.max(0, k - 1));
      if (A > F.maxA) A = F.maxA;
      const o = (ur * upCols + uq) * 3;
      const d = A * wv * F.colWeight[uq] * (1 + F.phase[uq]);
      out[o] += nrm[o] * d;
      out[o + 1] += nrm[o + 1] * d;
      out[o + 2] += nrm[o + 2] * d;
    }
  }
}

/** Area-weighted vertex normals of the first `count` floats without allocation. */
function computeNormals(p, n, index, count = n.length) {
  n.fill(0, 0, count);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, d = index[t + 2] * 3;
    const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
    const e2x = p[d] - p[a], e2y = p[d + 1] - p[a + 1], e2z = p[d + 2] - p[a + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    n[a] += nx; n[a + 1] += ny; n[a + 2] += nz;
    n[b] += nx; n[b + 1] += ny; n[b + 2] += nz;
    n[d] += nx; n[d + 1] += ny; n[d + 2] += nz;
  }
  for (let i = 0; i < count; i += 3) {
    const l = Math.sqrt(n[i] * n[i] + n[i + 1] * n[i + 1] + n[i + 2] * n[i + 2]) || 1;
    n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
  }
}

// ---------------------------------------------------------------------------------------
// The Caller's cloth rig.

/**
 * Cloak grid and solver passes per quality preset. Columns run round the cloak from the
 * right front edge to the left; at least 3 strands fall in each side panel and the back
 * panel at every preset. The first `pinRows` rows are the yoke over the shoulders (skinned
 * to the body, so cloak and yoke are one surface); the last of them is the old pin line.
 * `hemCols`/`hemRows` are kept as aliases of the cloak grid.
 */
export const CLOTH_BUDGET = {
  low: { cloakCols: 13, cloakRows: 10, pinRows: 4, iters: 2, hemCols: 13, hemRows: 10 },
  medium: { cloakCols: 15, cloakRows: 11, pinRows: 4, iters: 2, hemCols: 15, hemRows: 11 },
  high: { cloakCols: 19, cloakRows: 14, pinRows: 4, iters: 3, hemCols: 19, hemRows: 14 },
  ultra: { cloakCols: 23, cloakRows: 16, pinRows: 4, iters: 4, hemCols: 23, hemRows: 16 },
};

/** Collider slots filled by the rider (bit positions for the masks). */
export const SPHERE = { pelvis: 0, pack: 1, coil: 2, hipL: 3, hipR: 4 };
export const CAPSULE = {
  torso: 0,
  thighL: 1,
  thighR: 2,
  shinL: 3,
  shinR: 4,
  thighFrontL: 5,
  thighFrontR: 6,
  armL: 7,
  armR: 8,
  foreL: 9,
  foreR: 10,
  torso2: 11,
};
const SPHERE_COUNT = 5;
const CAPSULE_COUNT = 12;

/**
 * Cloak cloth parameters: light wool that sways at a walk and streams at a sprint. The drag
 * grows faster than linearly with the air speed (`dragPow`), so a walk at 4.25 m/s lifts the
 * back about 10 to 15 degrees and a sprint at 7.65 m/s about 35 to 55; `hang` caps any lift at
 * about 70 degrees (turns, gusts); `gather` is how much wider the cut cloth is than its
 * simulated row (fold relief).
 */
export const CLOAK_PARAMS = {
  damp: 0.975,
  cDrag: 0.56,
  dragPow: 2.2,
  dragRef: 5,
  flutter: 1.4,
  flutterEdge: 0.75,
  bendK: 0.4,
  bend2K: 0.2,
  bendKu: 0.55,
  bend2Ku: 0.3,
  maxAccel: 2.2 * 9.81,
  hang: 0.34,
  upDamp: 0.15,
  thick: 0.0025,
  folds: 9,
  gatherTop: 1.55,
  gatherHem: 1.22,
};

/** Sash tail parameters: a light band of the same order of drag as the cloak. */
export const SASH_PARAMS = { cols: 5, rows: 12, length: 0.64, width: 0.064, cDrag: 0.9, dragPow: 1.6, dragRef: 5, flutter: 1.2, bendK: 0.1, bendKu: 0.03 };

/**
 * Bearing limits round the body axis (0 straight ahead): the cloak's free particles stay
 * behind the frontal plane, the sash tail in front of it, with a gap between them, so the two
 * can never cross whatever the motion (see the separation test).
 */
export const SEPARATION = { cloakLo: Math.PI / 2 + 0.04, sashLo: 0.55, sashHi: Math.PI / 2 - 0.1 };

/**
 * A facing change this fast (rad/s, over more than `TURN_JUMP` radians in one frame) can only
 * be a scripted yaw jump: player turning eases at most 12 pi rad/s at any frame rate.
 */
const TURN_RATE_JUMP = 45;
const TURN_JUMP = 0.7;
/** Seconds over which the cloth eases back onto its rest shape after a scripted yaw jump. */
const RESET_BLEND = 0.18;

/**
 * Cloak column split for a grid of `cols` columns spanning angles a0..(2*pi - a0) from the
 * right front edge round the back: how many strands fall in the right side panel, the back
 * panel (within `backHalf` radians of straight back) and the left side panel. Pure.
 * @param {number} cols @param {number} a0 @param {number} backHalf
 */
export function cloakPanels(cols, a0, backHalf) {
  let right = 0;
  let back = 0;
  let left = 0;
  for (let c = 0; c < cols; c++) {
    const a = a0 + (2 * Math.PI - 2 * a0) * (c / (cols - 1));
    if (Math.abs(a - Math.PI) <= backHalf) back++;
    else if (a < Math.PI) right++;
    else left++;
  }
  return { right, back, left };
}

/**
 * Decide what a facing change between two frames calls for. Pure.
 * @param {number} dYaw radians this frame (wrapped)
 * @param {number} dt seconds
 * @returns {'none'|'blend'} 'blend' only for a scripted jump (too fast for any player turn)
 */
export function turnResponse(dYaw, dt) {
  const a = Math.abs(dYaw);
  if (a <= TURN_JUMP) return 'none';
  return a / Math.max(dt, 1e-4) > TURN_RATE_JUMP ? 'blend' : 'none';
}

/**
 * @typedef {Object} ClothRider
 * @property {THREE.Object3D} object3d
 * @property {{ hipKnot: THREE.Object3D }} sockets
 * @property {(spheres: Float32Array, capsules: Float32Array) => void} fillColliders  world space
 * @property {(out: {x:number,y:number,z:number,nx:number,ny:number,nz:number}) => boolean} groundPlane
 * @property {{ sashTail: THREE.Material, cloak: THREE.Material }} materials
 * @property {{ sash: THREE.Color, cloak: THREE.Color, lining: THREE.Color }} tints
 * @property {(c: number, cols: number, out: THREE.Vector3, r?: number, pinRows?: number) => THREE.Vector3} cloakAnchor
 *   pinned cloak particle (column c, yoke row r of pinRows; default the pin line) on the current pose, world
 * @property {(c: number, r: number, cols: number, rows: number, out: THREE.Vector3) => THREE.Vector3} cloakRest
 *   rest particle below the pin line (r = 0 is the pin line), world
 * @property {(v: number, u: number, x: number, y: number, z: number, out: THREE.Color) => THREE.Color} cloakColor
 * @property {(out: {x: number, z: number, fx: number, fz: number}) => void} bodyAxis  pelvis axis and facing, world
 * @property {() => boolean} [onFoot]  true on foot (only a breeze reaches the cloth)
 * @property {() => {x: number, y: number, z: number}} extraWind  additional air velocity (preview)
 */

/**
 * Build and drive the Caller's cloth pieces: the cloak and the sash tail.
 * @param {import('../main.js').Ctx} ctx
 * @param {ClothRider} rider
 * @param {{ cloakCols: number, cloakRows: number, pinRows?: number, iters: number }} budget
 * @returns {{ update: (dt: number, resync?: boolean) => void, setBudget: (b: object) => void, dispose: () => void, pieces: object[] }}
 */
export function createClothRig(ctx, rider, budget) {
  const root = rider.object3d;
  root.updateMatrixWorld(true);
  const tmp = new THREE.Vector3();
  const tmp2 = new THREE.Vector3();
  const sm = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };

  /** One piece: cloth + anchor offsets + mesh. */
  const pieces = [];
  let iters = budget.iters;

  const rootInv = new THREE.Matrix4();
  function addPiece(piece) {
    root.add(piece.mesh.mesh);
    // Rest shape in the root's frame, for resets after teleports and scripted turns.
    rootInv.copy(root.matrixWorld).invert();
    const restLocal = Float32Array.from(piece.cloth.pos);
    for (let i = 0; i < restLocal.length; i += 3) {
      tmp.set(restLocal[i], restLocal[i + 1], restLocal[i + 2]).applyMatrix4(rootInv);
      restLocal[i] = tmp.x;
      restLocal[i + 1] = tmp.y;
      restLocal[i + 2] = tmp.z;
    }
    const p = { ...piece, restLocal, anchors: new Float32Array(piece.cloth.pins.length * 3) };
    pieces.push(p);
    return p;
  }

  // The cloak: one surface from the neckline to mid-calf, open at the front. Its top rows
  // are the yoke over the shoulders (pinned to skinned anchors); below the pin line it is
  // free and collides with the torso, hips, legs and arms (and the tether coil).
  let cloak = null;
  function buildCloak(b) {
    if (cloak) {
      root.remove(cloak.mesh.mesh);
      cloak.mesh.geo.dispose();
      pieces.splice(pieces.indexOf(cloak), 1);
    }
    const cols = b.cloakCols ?? b.hemCols;
    const rows = b.cloakRows ?? b.hemRows;
    const P = Math.max(1, Math.min(rows - 2, b.pinRows ?? 1));
    const free = rows - P + 1;
    const rest = new Float32Array(cols * rows * 3);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (r < P) rider.cloakAnchor(c, cols, tmp, r, P);
        else rider.cloakRest(c, r - P + 1, cols, free, tmp);
        rest[(r * cols + c) * 3] = tmp.x;
        rest[(r * cols + c) * 3 + 1] = tmp.y;
        rest[(r * cols + c) * 3 + 2] = tmp.z;
      }
    }
    const pinned = [];
    for (let i = 0; i < P * cols; i++) pinned.push(i);
    const K = CLOAK_PARAMS;
    const cloth = createCloth({
      cols,
      rows,
      rest,
      pinned,
      damp: K.damp,
      cDrag: K.cDrag,
      dragPow: K.dragPow,
      dragRef: K.dragRef,
      iters,
      flutter: K.flutter,
      flutterEdge: K.flutterEdge,
      bendK: K.bendK,
      bend2K: K.bend2K,
      bendKu: K.bendKu,
      bend2Ku: K.bend2Ku,
      maxAccel: K.maxAccel,
      hang: K.hang,
      upDamp: K.upDamp,
    });
    const pinRow = P - 1;
    let width = 0;
    for (let c = 1; c < cols; c++) {
      const a = (pinRow * cols + c) * 3;
      width += Math.hypot(rest[a] - rest[a - 3], rest[a + 2] - rest[a - 1]);
    }
    const len = rest[1] - rest[((rows - 1) * cols + (cols >> 1)) * 3 + 1];
    const yAt = (v, u) => {
      const c = Math.round(u * (cols - 1));
      const r = Math.round(v * (rows - 1));
      return rest[(r * cols + c) * 3 + 1] - root.position.y;
    };
    // v of the pin line on the render grid: the yoke above it, the hanging cloak below.
    const vPin = pinRow / (rows - 1);
    const vFree = (v) => Math.max(0, (v - vPin) / (1 - vPin));
    const upF = Math.max(3, Math.ceil(60 / (cols - 1)));
    const mesh = createPieceMesh(cloth, {
      upCols: (cols - 1) * upF + 1,
      upRows: (rows - 1) * 3 + 1,
      // The free fraction itself: the cloak shader lays a ragged dust tide line from it
      // (body/shading.js), not an airbrushed ramp.
      dirt: (v) => vFree(v),
      lenM: len,
      widthM: width,
      material: rider.materials.cloak,
      color: (v, u, out) => rider.cloakColor(vFree(v), u, 0, yAt(v, u), 0, out),
      innerColor: (v, u, out) => out.copy(rider.tints.lining).multiplyScalar(0.94 + 0.06 * Math.sin(u * 23 + v * 7)),
      // Darker under the arms and where the cloak meets the yoke's shadowed underside;
      // the yoke itself sits on the shoulders in open light.
      ao: (v, u) => {
        const f = vFree(v);
        const edge = 1 - 0.12 * sm(0.12, 0.0, Math.min(u, 1 - u));
        return (v < vPin ? 0.9 - 0.12 * (v / vPin) : 0.72 + 0.26 * sm(0.0, 0.45, f)) * edge;
      },
      innerAO: 0.5,
      thick: K.thick,
      folds: {
        count: K.folds,
        maxA: 0.013,
        gather: (v) => (v <= vPin ? 1 : K.gatherTop + (K.gatherHem - K.gatherTop) * vFree(v)),
        rowWeight: (v) => sm(vPin, vPin + 0.1, v),
        drape: { vPin },
      },
    });
    mesh.mesh.name = 'caller-cloth';
    cloak = addPiece({
      cloth,
      anchorOf: (p, out) => rider.cloakAnchor(p % cols, cols, out, Math.floor(p / cols), P),
      mesh,
      sphereMask: (1 << SPHERE.pelvis) | (1 << SPHERE.coil) | (1 << SPHERE.hipL) | (1 << SPHERE.hipR),
      capsuleMask: -1,
      sector: { x: 0, z: 0, fx: 0, fz: -1, lo: SEPARATION.cloakLo },
    });
    cloak.pinRows = P;
  }
  buildCloak(budget);

  // The sash's one long tail, hanging from the knot at the left hip down the outside of the
  // left thigh, in front of the cloak's left edge (it never crosses the cloak: see SEPARATION).
  {
    const S = SASH_PARAMS;
    const { rows, cols, length } = S;
    const w0 = S.width;
    const rest = new Float32Array(cols * rows * 3);
    const knot = rider.sockets.hipKnot;
    const offsets = [];
    for (let c = 0; c < cols; c++) offsets.push(new THREE.Vector3(0.012, 0, (c / (cols - 1) - 0.5) * w0));
    for (let r = 0; r < rows; r++) {
      const v = r / (rows - 1);
      const w = w0 * (1 - 0.08 * v);
      for (let c = 0; c < cols; c++) {
        // A slow twist down the tail and a soft curl across it, so it never hangs as a board.
        const tw = 0.7 * v;
        const x = (c / (cols - 1) - 0.5) * w;
        const curl = 0.012 * (x / (w * 0.5)) ** 2 * Math.sin(Math.PI * v);
        tmp.set(0.012 + 0.01 * v + Math.sin(tw) * x + curl, -v * length, Math.cos(tw) * x);
        knot.localToWorld(tmp);
        rest.set([tmp.x, tmp.y, tmp.z], (r * cols + c) * 3);
      }
    }
    const pinned = [];
    for (let c = 0; c < cols; c++) pinned.push(c);
    const cloth = createCloth({
      cols,
      rows,
      rest,
      pinned,
      damp: 0.982,
      cDrag: S.cDrag,
      dragPow: S.dragPow,
      dragRef: S.dragRef,
      iters,
      flutter: S.flutter,
      flutterEdge: 0.5,
      maxAccel: 2.5 * 9.81,
      bendK: S.bendK,
      bendKu: S.bendKu,
      hang: 0.2,
    });
    const tint = rider.tints.sash;
    const mesh = createPieceMesh(cloth, {
      upCols: (cols - 1) * 4 + 1,
      upRows: (rows - 1) * 3 + 1,
      dirt: (v) => 0.15 * v * v,
      lenM: length,
      widthM: w0,
      material: rider.materials.sashTail,
      color: (v, u, out) => out.copy(tint).multiplyScalar(0.9 + 0.1 * Math.sin(u * 17.0 + v * 5.0)),
      innerColor: (v, u, out) => out.copy(tint).multiplyScalar(0.72),
      ao: (v) => 0.72 + 0.28 * sm(0, 0.25, v),
      innerAO: 0.7,
      thick: 0.0018,
      // Soft lengthwise creases (a band of cloth, not a board).
      folds: { count: 2.5, maxA: 0.0035, gather: () => 1.25, rowWeight: (v) => sm(0.0, 0.12, v) },
    });
    mesh.mesh.name = 'caller-cloth';
    addPiece({
      cloth,
      anchorOf: (p, out) => out.copy(offsets[p]).applyMatrix4(knot.matrixWorld),
      mesh,
      sphereMask: (1 << SPHERE.hipL) | (1 << SPHERE.coil),
      // The outside of the left thigh and the left arm push it; the frontal plane keeps it off
      // the cloak.
      capsuleMask: (1 << CAPSULE.thighL) | (1 << CAPSULE.thighFrontL) | (1 << CAPSULE.shinL) | (1 << CAPSULE.foreL) | (1 << CAPSULE.armL),
      sector: { x: 0, z: 0, fx: 0, fz: -1, lo: SEPARATION.sashLo, hi: SEPARATION.sashHi },
    });
  }

  const spheres = new Float32Array(SPHERE_COUNT * 4);
  const capsules = new Float32Array(CAPSULE_COUNT * 7);
  const ground = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
  const wind = [0, 0, 0];
  const spin = { x0: 0, z0: 0, x1: 0, z1: 0, a: 0 };
  const env = {
    anchors: null,
    wind,
    spheres,
    sphereCount: SPHERE_COUNT,
    capsules,
    capsuleCount: CAPSULE_COUNT,
    sphereMask: -1,
    capsuleMask: -1,
    ground: null,
    points: null,
    pointCount: 0,
    sector: null,
    spin,
    snap: false,
  };
  const inv = new THREE.Matrix4();
  let gustT = 0;
  /** Local wind on foot (gusts, squalls, wobble): body/wind.js; the posture reads its squall. */
  const localWind = createLocalWind();
  const timing = !!ctx.debug;
  /** Milliseconds in the last update (debug only): solver, mesh writing, colliders and anchors. */
  const stats = { step: 0, write: 0, setup: 0 };
  /** Body axis (pelvis) and facing, world. */
  const axis = { x: 0, z: 0, fx: 0, fz: -1 };
  const last = { x: 0, z: 0, yaw: 0, set: false };
  /** Seconds left of an ease back to the rest shape (after a scripted yaw jump). */
  let blendLeft = 0;

  /** Rest shape of a piece on the current root placement, world, into `out`. */
  function restWorld(piece, i, out) {
    const L = piece.restLocal;
    return out.set(L[i], L[i + 1], L[i + 2]).applyMatrix4(root.matrixWorld);
  }

  /** Put a piece back on its rest shape, at rest (resync after skipped frames). */
  function resetPiece(piece) {
    const { pos, prev } = piece.cloth;
    for (let i = 0; i < pos.length; i += 3) {
      restWorld(piece, i, tmp);
      pos[i] = prev[i] = tmp.x;
      pos[i + 1] = prev[i + 1] = tmp.y;
      pos[i + 2] = prev[i + 2] = tmp.z;
    }
    piece.cloth.acc = 0;
  }

  /** Ease the free particles toward the rest shape by share k (velocity kept). */
  function easePiece(piece, k) {
    const { pos, prev, invMass } = piece.cloth;
    for (let i = 0; i < pos.length; i += 3) {
      if (invMass[i / 3] === 0) continue;
      restWorld(piece, i, tmp);
      const dx = (tmp.x - pos[i]) * k;
      const dy = (tmp.y - pos[i + 1]) * k;
      const dz = (tmp.z - pos[i + 2]) * k;
      pos[i] += dx; pos[i + 1] += dy; pos[i + 2] += dz;
      prev[i] += dx; prev[i + 1] += dy; prev[i + 2] += dz;
    }
  }

  function stepPiece(piece, dt) {
    for (let p = 0; p < piece.cloth.pins.length; p++) {
      piece.anchorOf(p, tmp2);
      piece.anchors[p * 3] = tmp2.x;
      piece.anchors[p * 3 + 1] = tmp2.y;
      piece.anchors[p * 3 + 2] = tmp2.z;
    }
    // Keep the teleport guard from also translating a freshly reset piece.
    if (piece.justReset) piece.cloth.anchorPrev.set(piece.anchors);
    piece.justReset = false;
    env.anchors = piece.anchors;
    if (piece.sector) {
      piece.sector.x = axis.x;
      piece.sector.z = axis.z;
      piece.sector.fx = axis.fx;
      piece.sector.fz = axis.fz;
    }
    env.sector = piece.sector ?? null;
    env.sphereMask = piece.sphereMask;
    env.capsuleMask = piece.capsuleMask;
    const t0 = timing ? performance.now() : 0;
    stepCloth(piece.cloth, dt, env);
    const t1 = timing ? performance.now() : 0;
    writePiece(piece.cloth, piece.mesh, inv);
    if (timing) {
      stats.step += t1 - t0;
      stats.write += performance.now() - t1;
    }
  }

  return {
    pieces,
    stats,
    localWind,
    /**
     * @param {number} dt
     * @param {boolean} [resync] the rider was not simulated for a while: put the cloth back
     *   on its rest shape first
     */
    update(dt, resync = false) {
      const tS = timing ? performance.now() : 0;
      stats.step = 0;
      stats.write = 0;
      const w = ctx.world;
      gustT += dt;
      // On foot only a breeze moves the cloth (the body's own motion does the rest); the
      // Waker's slipstream and storms carry far more.
      const ws = w.wind?.strength ?? 0.3;
      const onFoot = rider.onFoot ? rider.onFoot() : true;
      const strength = (onFoot ? 0.4 + 2.2 * ws : 2 + 14 * ws) + 12 * (w.storm ?? 0);
      const gust = 1 + 0.15 * (Math.sin(gustT * 0.7) * 0.6 + Math.sin(gustT * 1.73 + 1.1) * 0.4);
      const extra = rider.extraWind();
      wind[0] = (w.wind?.dir?.x ?? 1) * strength * gust + extra.x;
      wind[1] = extra.y;
      wind[2] = (w.wind?.dir?.y ?? 0) * strength * gust + extra.z;
      localWind.update(dt, ws, w.storm ?? 0, w.wind?.dir?.x ?? 1, w.wind?.dir?.y ?? 0);
      if (onFoot) {
        // On foot: gusts, squalls, a wandering direction and a vertical part (body/wind.js).
        wind[0] = localWind.x + extra.x;
        wind[1] = localWind.y + extra.y;
        wind[2] = localWind.z + extra.z;
      }
      rider.fillColliders(spheres, capsules);
      env.ground = rider.groundPlane(ground) ? ground : null;
      // Body axis and facing; the turn this frame is swept by the pins (spin), and only a
      // scripted yaw jump (faster than any player turn) eases the cloth back to rest.
      rider.bodyAxis(axis);
      const yaw = Math.atan2(-axis.fx, -axis.fz);
      let dYaw = 0;
      if (last.set) {
        dYaw = Math.atan2(Math.sin(yaw - last.yaw), Math.cos(yaw - last.yaw));
        spin.x0 = last.x;
        spin.z0 = last.z;
      } else {
        spin.x0 = axis.x;
        spin.z0 = axis.z;
      }
      spin.x1 = axis.x;
      spin.z1 = axis.z;
      spin.a = dYaw;
      last.x = axis.x;
      last.z = axis.z;
      last.yaw = yaw;
      last.set = true;
      if (resync) {
        for (const p of pieces) {
          resetPiece(p);
          p.justReset = true;
        }
        blendLeft = 0;
        spin.a = 0;
      } else if (turnResponse(dYaw, dt) === 'blend') {
        blendLeft = RESET_BLEND;
        spin.a = 0;
      }
      if (blendLeft > 0) {
        const k = Math.min(1, dt / blendLeft);
        for (const p of pieces) easePiece(p, k);
        blendLeft = Math.max(0, blendLeft - dt);
      }
      env.snap = false;
      if (timing) stats.setup = performance.now() - tS;
      inv.copy(root.matrixWorld).invert();
      for (let i = 0; i < pieces.length; i++) stepPiece(pieces[i], dt);
    },
    /** Apply a quality budget: solver passes, and the cloak grid (rebuilt if it changed). */
    setBudget(b) {
      iters = b.iters;
      const cols = b.cloakCols ?? b.hemCols;
      const rows = b.cloakRows ?? b.hemRows;
      if (cols !== cloak.cloth.cols || rows !== cloak.cloth.rows || (b.pinRows ?? 1) !== cloak.pinRows) buildCloak(b);
      for (const p of pieces) p.cloth.iters = iters;
    },
    dispose() {
      for (const piece of pieces) {
        root.remove(piece.mesh.mesh);
        piece.mesh.geo.dispose();
      }
    },
  };
}
