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
import { createDrape, applyDrape, DRAPE } from './body/drape.js';
import { createLocalWind } from './body/wind.js';
import { createCapeSim, stepCapeSim, setCapeTick, setCapeIters, renderAccel, CAPE_TICK } from './cape/sim.js';
import { createSurface, fillPadded, evalSurface, metricUVs, shellThickness, buildIndex } from './cape/surface.js';
import { createCapeWind, updateCapeWind } from './cape/wind.js';
import { fitBodySpheres, placeFitSpheres, colliderDistance, pushOutAlong } from './cape/bodyfit.js';
import { capeShadeDebug } from './body/shading.js';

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

/** Render steps of the three distance bands (near, mid, far): every 1st, 2nd or 4th vertex. */
/** Render-vertex steps of the near, mid and far bands for a mesh built at `sub` vertices per cell. */
const bandSteps = (sub) => [1, Math.max(1, sub >> 1), sub];

/**
 * Render mesh for one cape piece (cape/surface.js): the smooth upsampled surface as a closed
 * shell, the outer layer at +t/2 and the inner at -t/2 along the normal, joined by strips
 * along the free edges (left, right, hem), so the cloth shows its thickness there. Index sets
 * for the near, mid and far bands are built once; the far band draws the outer layer only.
 * @param {ReturnType<typeof createCapeSim>} sim
 * @param {object} o
 * @param {number} o.sub render vertices per simulated cell (2 or 4)
 * @param {(v: number, u: number) => number} o.dirt 0..1 sand staining at render vertex (v, u in 0..1)
 * @param {THREE.Material} o.material
 * @param {(v: number, u: number, out: THREE.Color) => THREE.Color} o.color outer vertex colour
 * @param {(v: number, u: number, out: THREE.Color) => THREE.Color} [o.innerColor]
 * @param {(v: number, u: number) => number} [o.ao] ambient occlusion of the outer face
 * @param {number} [o.innerAO] ambient occlusion of the inner face (before the sim's lining AO)
 * @param {number} o.thick0 @param {number} o.thick1 thickness in the body and at the free edges, metres
 * @param {{ vPin: number }} [o.drape] the cloak's fold field (body/drape.js)
 * @param {{ count: number, maxA: number, gather: (v: number) => number, rowWeight: (v: number) => number }} [o.folds]
 */
function createCapeMesh(sim, o) {
  const S = createSurface(sim.cols, sim.rows, o.sub);
  const { upCols, upRows, ns } = S;
  const nv = ns * 2;
  const geo = new THREE.BufferGeometry();
  const posArr = new Float32Array(nv * 3);
  const nrmArr = new Float32Array(nv * 3);
  const position = new THREE.BufferAttribute(posArr, 3).setUsage(THREE.DynamicDrawUsage);
  const normal = new THREE.BufferAttribute(nrmArr, 3).setUsage(THREE.DynamicDrawUsage);
  const uv = new Float32Array(nv * 2);
  const uv1 = new Float32Array(nv * 2);
  const aDirt = new Float32Array(nv);
  const aAO = new THREE.BufferAttribute(new Float32Array(nv), 1).setUsage(THREE.DynamicDrawUsage);
  const color = new Float32Array(nv * 3);
  const col = new THREE.Color();
  // Metric UVs from the rest surface.
  fillPadded(S, sim.render);
  evalSurface(S, posArr, nrmArr, 1);
  metricUVs(posArr, upCols, upRows, uv);
  const thickAt = shellThickness(uv, upCols, upRows, o.thick0, o.thick1, 0.05);
  for (let L = 0; L < 2; L++) {
    for (let r = 0; r < upRows; r++) {
      for (let q = 0; q < upCols; q++) {
        const j = r * upCols + q;
        const i = L * ns + j;
        const u = q / (upCols - 1);
        const v = r / (upRows - 1);
        uv[i * 2] = uv[j * 2];
        uv[i * 2 + 1] = uv[j * 2 + 1];
        uv1[i * 2] = u;
        uv1[i * 2 + 1] = v;
        aDirt[i] = o.dirt(v, u);
        aAO.array[i] = L === 0 ? (o.ao ? o.ao(v, u) : 1) : (o.innerAO ?? 0.6);
        (L === 0 || !o.innerColor ? o.color : o.innerColor)(v, u, col);
        color[i * 3] = col.r;
        color[i * 3 + 1] = col.g;
        color[i * 3 + 2] = col.b;
      }
    }
  }
  // Every band draws both layers: the material is front-sided (riderMesh.js hook H2).
  const steps = bandSteps(o.sub);
  const draw = steps.map((s) => new THREE.BufferAttribute(buildIndex(upCols, upRows, s, true), 1));
  const surf = steps.map((s) => buildIndex(upCols, upRows, s, false));
  geo.setIndex(draw[0]);
  geo.setAttribute('position', position);
  geo.setAttribute('normal', normal);
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  geo.setAttribute('aDirt', new THREE.BufferAttribute(aDirt, 1));
  geo.setAttribute('aAO', aAO);
  geo.setAttribute('color', new THREE.BufferAttribute(color, 3));
  const mesh = new THREE.Mesh(geo, o.material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  const innerAO0 = o.innerAO ?? 0.6;
  // Rest segment lengths along each simulated row (the fold field's gather reference).
  const { cols, rows, rest } = sim;
  const restSeg = new Float32Array(rows * (cols - 1));
  for (let r = 0; r < rows; r++) {
    for (let q = 0; q < cols - 1; q++) {
      const a = (r * cols + q) * 3;
      restSeg[r * (cols - 1) + q] = Math.hypot(rest[a + 3] - rest[a], rest[a + 4] - rest[a + 1], rest[a + 5] - rest[a + 2]);
    }
  }
  let drape = null;
  let aFold = null;
  if (o.drape) {
    drape = createDrape({ upCols, upRows, rows, cols, vPin: o.drape.vPin });
    drape.amp = o.drape.amp ?? 1;
    if (o.drape.swag !== undefined) drape.swag = o.drape.swag;
    aFold = new THREE.BufferAttribute(new Float32Array(nv), 1).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aFold', aFold);
  }
  let folds = null;
  if (o.folds) {
    const F = o.folds;
    const phase = new Float32Array(upCols);
    const colWeight = new Float32Array(upCols);
    for (let q = 0; q < upCols; q++) {
      const u = q / (upCols - 1);
      phase[q] = Math.sin(2 * Math.PI * F.count * u + 0.9 * Math.sin(2 * Math.PI * 2.3 * u + 1.2));
      colWeight[q] = 0.35 + 0.65 * Math.min(1, Math.min(u, 1 - u) / 0.07);
    }
    const rowWeight = new Float32Array(upRows);
    for (let r = 0; r < upRows; r++) rowWeight[r] = F.rowWeight(r / (upRows - 1));
    const gather = new Float32Array(rows);
    for (let r = 0; r < rows; r++) gather[r] = F.gather(r / (rows - 1));
    folds = { count: F.count, maxA: F.maxA, restSeg, gather, phase, colWeight, rowWeight, k: new Float32Array(rows * (cols - 1)), width: new Float32Array(rows) };
  }
  const piece = { S, mesh, geo, draw, surf, steps, band: 0, coarseN: new Float32Array(sim.n * 3), thickAt, restSeg, drape, aFold, folds, aAO, innerAO0, simRef: { cols, rows, pos: sim.render, time: 0 } };
  writeCapeMesh(sim, piece, null);
  return piece;
}

/** Switch a piece mesh to a distance band (0 near, 1 mid, 2 far). */
function setMeshBand(piece, band) {
  if (piece.band === band) return;
  piece.band = band;
  piece.geo.setIndex(piece.draw[band]);
}

/**
 * Write the cape surface for the current interpolated sim state (`sim.render`, root space).
 * @param {ReturnType<typeof createCapeSim>} sim
 * @param {ReturnType<typeof createCapeMesh>} piece
 * @param {Float32Array|null} liningAO per simulated particle, 0..1 (near band only)
 * @param {Float32Array|null} [clear] per particle: clearance to the body and the direction away from it
 * @param {((out: Float32Array, upCols: number, upRows: number, step: number) => void)|null} [fit] last
 *   correction of the drawn surface, before its normals
 */
function writeCapeMesh(sim, piece, liningAO, clear = null, fit = null) {
  const { S, thickAt } = piece;
  const { upCols, upRows, ns } = S;
  const step = piece.steps[piece.band];
  const out = piece.geo.attributes.position.array;
  const nrm = piece.geo.attributes.normal.array;
  fillPadded(S, sim.render);
  // Positions only: the shading normals are computed once below, after the folds; the folds
  // are pushed along normals interpolated from the simulated grid (cheap, smooth enough).
  evalSurface(S, out, null, step);
  coarseNormals(sim, piece.coarseN);
  spreadNormals(S, piece.coarseN, nrm, step);
  const c = piece.simRef;
  c.pos = sim.render;
  c.time = sim.time;
  if (piece.drape) {
    piece.drape.air = sim.airSpeed;
    piece.drape.clear = clear;
    applyDrape(piece.drape, c, piece.restSeg, upCols, upRows, out, nrm, step);
    const af = piece.aFold.array;
    af.set(piece.drape.fold, 0);
    af.set(piece.drape.fold, ns);
    piece.aFold.needsUpdate = true;
  } else if (piece.folds) {
    addFolds(c, piece, out, nrm, step);
  }
  if (fit) fit(out, upCols, upRows, step);
  // Shading normals of the displaced surface (smooth: the grid is dense and C1).
  computeNormals(out, nrm, piece.surf[piece.band], ns * 3);
  {
    const off = ns * 3;
    for (let r = 0; r < upRows; r += step) {
      for (let q = 0; q < upCols; q += step) {
        const j = r * upCols + q;
        const i = j * 3;
        const h = thickAt[j] * 0.5;
        out[off + i] = out[i] - nrm[i] * h;
        out[off + i + 1] = out[i + 1] - nrm[i + 1] * h;
        out[off + i + 2] = out[i + 2] - nrm[i + 2] * h;
        nrm[off + i] = -nrm[i];
        nrm[off + i + 1] = -nrm[i + 1];
        nrm[off + i + 2] = -nrm[i + 2];
        out[i] += nrm[i] * h;
        out[i + 1] += nrm[i + 1] * h;
        out[i + 2] += nrm[i + 2] * h;
      }
    }
  }
  if (liningAO && piece.band === 0) {
    // Lining AO from the sim, bilinear onto the inner layer: dark where it lies on the body,
    // lit where the cape lifts away.
    const ao = piece.aAO.array;
    const { cols, rows, sub } = S;
    for (let r = 0; r < upRows; r++) {
      const fr = r / sub;
      const r0 = Math.min(rows - 2, Math.floor(fr));
      const tr = fr - r0;
      for (let q = 0; q < upCols; q++) {
        const fc = q / sub;
        const c0 = Math.min(cols - 2, Math.floor(fc));
        const tc = fc - c0;
        const a = r0 * cols + c0;
        const v = (liningAO[a] * (1 - tc) + liningAO[a + 1] * tc) * (1 - tr) + (liningAO[a + cols] * (1 - tc) + liningAO[a + cols + 1] * tc) * tr;
        ao[ns + r * upCols + q] = piece.innerAO0 * v;
      }
    }
    piece.aAO.needsUpdate = true;
  }
  piece.geo.attributes.position.needsUpdate = true;
  piece.geo.attributes.normal.needsUpdate = true;
}

/**
 * Soft lengthwise creases on a narrow band (the sash tail): every rendered vertex is lifted
 * along its normal by a fold whose depth follows the band's compression. Outward only.
 */
function addFolds(c, piece, out, nrm, step) {
  const F = piece.folds;
  const { upCols, upRows } = piece.S;
  const { cols, rows, pos } = c;
  const kRow = F.k;
  const width = F.width;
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
  for (let ur = 0; ur < upRows; ur += step) {
    const v = ur / (upRows - 1);
    const wv = F.rowWeight[ur];
    if (wv <= 0) continue;
    const xr = v * (rows - 1);
    const r0 = Math.min(rows - 2, Math.floor(xr));
    const tr = xr - r0;
    const lam = (width[r0] * (1 - tr) + width[r0 + 1] * tr) / N;
    for (let uq = 0; uq < upCols; uq += step) {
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


/** Unit normals of the simulated grid (central differences, dP/du x dP/dv: outward). */
function coarseNormals(sim, n) {
  const { cols, rows, render: p } = sim;
  for (let r = 0; r < rows; r++) {
    const r0 = r > 0 ? r - 1 : r;
    const r1 = r < rows - 1 ? r + 1 : r;
    for (let c = 0; c < cols; c++) {
      const c0 = c > 0 ? c - 1 : c;
      const c1 = c < cols - 1 ? c + 1 : c;
      const a = (r * cols + c0) * 3, b = (r * cols + c1) * 3;
      const d = (r0 * cols + c) * 3, e = (r1 * cols + c) * 3;
      const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
      const vx = p[e] - p[d], vy = p[e + 1] - p[d + 1], vz = p[e + 2] - p[d + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      const o = (r * cols + c) * 3;
      n[o] = nx / l; n[o + 1] = ny / l; n[o + 2] = nz / l;
    }
  }
}

/** Bilinear spread of the grid normals onto every `step`-th render vertex (unit length). */
function spreadNormals(S, cn, nrm, step) {
  const { cols, rows, sub, upCols, upRows } = S;
  for (let r = 0; r < upRows; r += step) {
    const fr = r / sub;
    const r0 = Math.min(rows - 2, Math.floor(fr));
    // Eased weights: a bilinear spread bends the fold direction at every simulated row and
    // column, a crease across the folds that showed as wavy lines in soft light (review round 2).
    const tl = fr - r0;
    const tr = tl * tl * (3 - 2 * tl);
    for (let q = 0; q < upCols; q += step) {
      const fc = q / sub;
      const c0 = Math.min(cols - 2, Math.floor(fc));
      const tcl = fc - c0;
      const tc = tcl * tcl * (3 - 2 * tcl);
      const a = (r0 * cols + c0) * 3, b = a + 3, d = a + cols * 3, e = d + 3;
      const w0 = (1 - tr) * (1 - tc), w1 = (1 - tr) * tc, w2 = tr * (1 - tc), w3 = tr * tc;
      const nx = cn[a] * w0 + cn[b] * w1 + cn[d] * w2 + cn[e] * w3;
      const ny = cn[a + 1] * w0 + cn[b + 1] * w1 + cn[d + 1] * w2 + cn[e + 1] * w3;
      const nz = cn[a + 2] * w0 + cn[b + 2] * w1 + cn[d + 2] * w2 + cn[e + 2] * w3;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
      const o = (r * upCols + q) * 3;
      nrm[o] = nx / l; nrm[o + 1] = ny / l; nrm[o + 2] = nz / l;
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
 * `hemCols`/`hemRows` are kept as aliases of the cloak grid. `sub` is the render subdivision
 * per simulated cell near the camera (Low and Medium 2: a vertex every 3 to 4 cm) and `ticks`
 * the most solver ticks per frame (Low 2: below 30 fps its cape runs in slow motion).
 */
export const CLOTH_BUDGET = {
  low: { cloakCols: 13, cloakRows: 10, pinRows: 4, iters: 2, hemCols: 13, hemRows: 10, sub: 2, ticks: 2 },
  medium: { cloakCols: 15, cloakRows: 11, pinRows: 4, iters: 2, hemCols: 15, hemRows: 11, sub: 2, ticks: 3 },
  high: { cloakCols: 19, cloakRows: 14, pinRows: 4, iters: 3, hemCols: 19, hemRows: 14, sub: 4, ticks: 3 },
  ultra: { cloakCols: 23, cloakRows: 16, pinRows: 4, iters: 4, hemCols: 23, hemRows: 16, sub: 4, ticks: 4 },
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
/** Shoulder balls derived inside the rig from the upper-arm capsules (sphere slots after the rider's). */
const SHOULDER_L = 5;
const SHOULDER_R = 6;
/** The two belt pouches on the back of the hips (riderMesh.js `pouch`), placed from the hip spheres. */
const POUCH_L = 7;
const POUCH_R = 8;
const DERIVED_SPHERES = 4;
/** Radius of the shoulder balls: the sleeve and the deltoid round the top of the upper arm. */
const SHOULDER_R_M = 0.06;
/** Added to the upper-arm capsules for the cloth: the sleeve round the arm. */
export const CLOTH_SLEEVE = 0.01;
const SLEEVE = CLOTH_SLEEVE;
/** Cover spheres fitted to the skinned body under the cloak (cape/bodyfit.js), after the derived ones. */
const FIT_BASE = SPHERE_COUNT + DERIVED_SPHERES;
const FIT_MAX = 20;
/** Radius of the fitted cover spheres below the shoulders. */
const FIT_R = 0.07;
const ALL_SPHERES = FIT_BASE + FIT_MAX;
const FIT_BITS = ((1 << FIT_MAX) - 1) << FIT_BASE;
/**
 * Furthest the yoke targets are drawn in from the carved rest shell onto the body, metres,
 * along the posed yoke's own inward normal, by sphere tracing the colliders and the fitted
 * cover (so the yoke settles onto the shoulders and chest and never into them).
 */
const YOKE_HUG = 0.1;
/** Clearance of the yoke targets outside the body: half the cloth plus the collision margin. */
const YOKE_CLEAR = 0.012;
/** Share of a yoke tether's radius its centre sits outside the target (the yoke lifts, never sinks). */
const TIE_LIFT = 0.2;
/** Extra tether radius over the shoulders (share of the radius), and how far the targets slip down there. */
const YOKE_CORNER_TIE = 0.25;
const YOKE_DROP = 0.08;
/** Cut width of the hanging cloak over its pin line (gathered at the yoke seam), and its broad folds. */
const GATHER = 1.18;
const GATHER_FOLDS = 4;
const CAPSULE_COUNT = 12;
/**
 * Slimmer upper-arm capsules for the yoke rows only (review round 2): the rider's arm capsules
 * plus the cloth's sleeve stand about 2 cm outside the real arm (median, measured on the rest
 * pose), which held the yoke's front and shoulder caps off the body over a dark hollow. Slimmer
 * than the rider's own radius let a sprint's arm swing push the sleeve through the side panels
 * and left the jerkin's shoulder uncovered by the fitted cover, so the yoke gives up the sleeve
 * and 4 mm only (docs/notes/v2-cape.md section 12).
 */
const YOKE_ARM_L = 12;
const YOKE_ARM_R = 13;
/** How much slimmer than the rider's arm capsule (no sleeve) the yoke's arm capsules are, metres. */
const YOKE_ARM_INSET = 0.004;
/** The drawn cloth's middle stays this far outside what is under it: half its thickness and a little more. */
const ARM_SKIN = 0.003;
/** What the rider wears at the belt under the cloak. */
const GEAR = [POUCH_L, POUCH_R, SPHERE.coil];
/** How far the folds of a swung sleeve stand outside the rider's arm capsule. */
const SLEEVE_FOLDS = 0.012;
/** Capsule slots in the cloth's collider arrays: the rider's, then the yoke's two slim arms. */
const CAP_ALL = 14;
const ARMS = (1 << CAPSULE.armL) | (1 << CAPSULE.armR);
const YOKE_ARMS = (1 << YOKE_ARM_L) | (1 << YOKE_ARM_R);
const LEG_CAPS = (1 << CAPSULE.thighL) | (1 << CAPSULE.thighR) | (1 << CAPSULE.shinL) | (1 << CAPSULE.shinR) | (1 << CAPSULE.thighFrontL) | (1 << CAPSULE.thighFrontR);
/** Capsules the yoke rows meet: the body without the legs, with the slim arms. */
const YOKE_CAPS = ~(ARMS | LEG_CAPS);
/** Capsules the first hanging row meets: no legs, the full arms (a sprint's arm swing pushed the sleeve through it on the slim ones). */
const ROW1_CAPS = ~(YOKE_ARMS | LEG_CAPS);
/** Spheres the cloak collides with: seat and hips, the tether coil, shoulders, pouches, the fitted cover. */
const CLOAK_SPHERES = (1 << SPHERE.pelvis) | (1 << SPHERE.coil) | (1 << SPHERE.hipL) | (1 << SPHERE.hipR) | (1 << SHOULDER_L) | (1 << SHOULDER_R) | (1 << POUCH_L) | (1 << POUCH_R) | FIT_BITS;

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

/**
 * Cape solver parameters (cape/sim.js): the cloak as heavy woven wool in the rider's local
 * frame. Row bend is eased (the sheet can fold across), the hang cap is soft, the sine
 * flutter is gone (turbulence comes from the air), and `transferV` / `rotShare` set how much
 * of the body's motion the cloth feels as inertia (the rest is air speed).
 */
export const CAPE_PARAMS = {
  damp: 0.975,
  cDrag: 0.45,
  shield: 0.7,
  dragPow: 2.2,
  dragRef: 5,
  tangK: 0.08,
  bendK: 0.4,
  bend2K: 0.2,
  bendKu: 0.3,
  bend2Ku: 0.12,
  maxAccel: 3 * 9.81,
  hang: 0.12,
  vMax: 12,
  transferV: 7.2,
  rotShare: 0.85,
  rotMax: 0.35,
  margin: 0.008,
  friction: 0.6,
  turb: 0.12,
  airSat: 80,
};

/**
 * Soft yoke (docs/notes/v2-cape.md 5.2): tether radius of cloak row r for P yoke rows. The
 * neckline (r = 0) is pinned; the radius grows to 2.8 cm at the old pin line (r = P - 1),
 * 9 cm one row below, and the rows under that are free.
 * @param {number} r @param {number} P
 */
export function capeTieRadius(r, P) {
  if (r <= 0) return 0;
  if (r < P) return 0.028 * (r / Math.max(1, P - 1));
  if (r === P) return 0.09;
  return Infinity;
}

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
 * Build and drive the Caller's cloth pieces, the cloak and the sash tail, on the cape solver
 * (cape/sim.js): simulated in the root's local frame at a fixed tick, rendered as an
 * interpolation of the last two ticks, written straight into root space.
 * @param {import('../main.js').Ctx} ctx
 * @param {ClothRider} rider
 * @param {{ cloakCols: number, cloakRows: number, pinRows?: number, iters: number }} budget
 * @returns {{ update: (dt: number, resync?: boolean) => void, setBudget: (b: object) => void, dispose: () => void, pieces: object[] }}
 */
export function createClothRig(ctx, rider, budget) {
  const root = rider.object3d;
  root.updateMatrixWorld(true);
  const tmp = new THREE.Vector3();
  const sm = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  /** World to root space (updated every frame). */
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const toLocal = (v) => v.applyMatrix4(inv);

  const pieces = [];
  let iters = budget.iters;

  // The cloak: one surface from the neckline to mid-calf, open at the front. Its top rows are
  // the yoke over the shoulders: the neckline is pinned, the rows below follow their skinned
  // anchors within a radius that opens to free (soft yoke); below it the cloth hangs free
  // and collides with the torso, hips, legs, shoulders and arms.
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
        toLocal(tmp);
        rest[(r * cols + c) * 3] = tmp.x;
        rest[(r * cols + c) * 3 + 1] = tmp.y;
        rest[(r * cols + c) * 3 + 2] = tmp.z;
      }
    }
    // Neck axis (centre of the neckline row).
    const neck = { x: 0, z: 0 };
    for (let c = 0; c < cols; c++) {
      neck.x += rest[c * 3] / cols;
      neck.z += rest[c * 3 + 2] / cols;
    }
    // Shoulder weight per column: 1 where the pin line runs over the side of a shoulder (the
    // carved yoke's square corner), 0 at the back centre and at the front edges.
    const shW = new Float32Array(cols);
    for (let c = 0; c < cols; c++) {
      const o = ((P - 1) * cols + c) * 3;
      const dx = rest[o] - neck.x;
      const dz = rest[o + 2] - neck.z;
      shW[c] = sm(0.55, 0.9, Math.abs(dx) / (Math.hypot(dx, dz) || 1));
    }
    const ties = [];
    const tieR = [];
    for (let r = 0; r <= Math.min(P, rows - 1); r++) {
      for (let c = 0; c < cols; c++) {
        ties.push(r * cols + c);
        // Over the shoulders the yoke gets more play, so it drapes round them (no square corner).
        tieR.push(capeTieRadius(r, P) * (r > 0 && r < P ? 1 + YOKE_CORNER_TIE * shW[c] : 1));
      }
    }
    // The hanging cloth is cut wider than its pin line (gathered at the yoke seam): its rows'
    // rest width is GATHER times the hanging width, and the particles start on a few broad
    // waves of that arc length, so gravity and the body hold real folds that move with the
    // cloth (the render's fold field adds the finer ones).
    const restSim = Float32Array.from(rest);
    const gOf = (r) => (r < P ? 1 : 1 + (GATHER - 1) * sm(0, 0.7, (r - P + 1) / (rows - P)));
    for (let r = P; r < rows; r++) {
      let w = 0;
      for (let c = 0; c < cols - 1; c++) {
        const o = (r * cols + c) * 3;
        w += Math.hypot(rest[o + 3] - rest[o], rest[o + 5] - rest[o + 2]);
      }
      const nF = Math.max(2, Math.min(GATHER_FOLDS, Math.floor((cols - 1) / 4)));
      const A = (w * Math.sqrt(gOf(r) - 1)) / (Math.PI * nF);
      for (let c = 0; c < cols; c++) {
        const o = (r * cols + c) * 3;
        const u = c / (cols - 1);
        const dx = rest[o] - neck.x;
        const dz = rest[o + 2] - neck.z;
        const l = Math.hypot(dx, dz) || 1;
        const e = Math.min(1, Math.min(u, 1 - u) / 0.12);
        const d = A * Math.sin(Math.PI * 2 * nF * u) * e;
        restSim[o] += (dx / l) * d;
        restSim[o + 2] += (dz / l) * d;
      }
    }
    const sim = createCapeSim({ cols, rows, rest: restSim, ties, tieR, corrRows: P, iters, maxTicks: b.ticks ?? 4, ...CAPE_PARAMS, maxSpheres: ALL_SPHERES, maxCapsules: CAP_ALL });
    // The yoke and the row under it never meet the legs; the yoke lies on the slim arms (it rests
    // on the shoulders); the rest of the cloak meets the full arms.
    sim.capMask = new Int32Array(sim.n).fill(~YOKE_ARMS);
    for (let i = 0; i < Math.min(rows, P + 1) * cols; i++) sim.capMask[i] = i < P * cols ? YOKE_CAPS : ROW1_CAPS;
    {
      // Row links (and the row share of the shear links) at the gathered width.
      const { a, b, rest: L, count } = sim.cons;
      for (let q = 0; q < count; q++) {
        const ra = Math.floor(a[q] / cols);
        const rb = Math.floor(b[q] / cols);
        if (ra < P || rb < P) continue;
        const i = a[q] * 3;
        const j = b[q] * 3;
        const g = 0.5 * (gOf(ra) + gOf(rb));
        const h = Math.hypot(rest[j] - rest[i], rest[j + 2] - rest[i + 2]) * g;
        L[q] = Math.hypot(h, rest[j + 1] - rest[i + 1]);
      }
    }
    const pinRow = P - 1;
    const vPin = pinRow / (rows - 1);
    const vFree = (v) => Math.max(0, (v - vPin) / (1 - vPin));
    const hemTmp = new THREE.Color();
    const yAt = (v, u) => {
      const c = Math.round(u * (cols - 1));
      const r = Math.round(v * (rows - 1));
      return rest[(r * cols + c) * 3 + 1];
    };
    const mesh = createCapeMesh(sim, {
      sub: b.sub ?? 4,
      // The free fraction itself: the cloak shader lays a ragged dust tide line from it
      // (body/shading.js), not an airbrushed ramp.
      dirt: (v) => vFree(v),
      material: rider.materials.cloak,
      color: (v, u, out) => rider.cloakColor(vFree(v), u, 0, yAt(v, u), 0, out),
      // The lining, turned into the outer cloth over the last few centimetres (a turned hem: the
      // fringe seen from below is the same cloth, not dark specks of lining).
      innerColor: (v, u, out) => {
        rider.cloakColor(vFree(v), u, 0, yAt(v, u), 0, hemTmp);
        out.copy(rider.tints.lining).multiplyScalar(0.94 + 0.06 * Math.sin(u * 23 + v * 7));
        return out.lerp(hemTmp, sm(0.9, 0.96, v));
      },
      // Darker under the arms and where the cloak meets the yoke's shadowed underside;
      // the yoke itself sits on the shoulders in open light.
      // One gentle, continuous ramp (no band at shoulder-blade height that reads as the body
      // showing through): the folds and the self-shadow do the rest.
      ao: (v, u) => {
        const f = vFree(v);
        const edge = 1 - 0.1 * sm(0.12, 0.0, Math.min(u, 1 - u));
        return (v < vPin ? 0.95 - 0.07 * sm(0, 1, v / vPin) : 0.88 + 0.1 * sm(0.0, 0.6, f)) * edge;
      },
      innerAO: 0.95,
      thick0: DRAPE.thick,
      thick1: DRAPE.thickEdge,
      // The simulated gather holds the broad folds; the field adds the finer ones on top.
      // No painted swags across the shoulder blades (their smile-shaped bands read as the body
      // showing through, review round 1): the gathered cloth hangs its own folds there.
      drape: { vPin, amp: 0.6, swag: 0 },
    });
    mesh.mesh.name = 'caller-cloth';
    // Soft yoke targets (rows 0..P) for the current pose, root space.
    // Rest offset of the first hanging row under the pin line, and how much of each column's
    // hug gives way when the arm on its side is raised (the shoulder rises into the yoke).
    const restOff = new Float32Array(cols * 3);
    const sideR = new Float32Array(cols);
    const sideL = new Float32Array(cols);
    for (let c = 0; c < cols; c++) {
      for (let k = 0; k < 3; k++) restOff[c * 3 + k] = rest[(P * cols + c) * 3 + k] - rest[((P - 1) * cols + c) * 3 + k];
      const x = rest[((P - 1) * cols + c) * 3] - neck.x;
      sideR[c] = Math.min(1, Math.max(0, x / 0.2));
      sideL[c] = Math.min(1, Math.max(0, -x / 0.2));
    }
    const yk = new Float32Array(P * cols * 3);
    const tieOf = new Float32Array(ties.length);
    for (let t = 0; t < ties.length; t++) tieOf[t] = tieR[t];
    function yokeAnchors(out) {
      for (let r = 0; r < P; r++) {
        for (let c = 0; c < cols; c++) {
          rider.cloakAnchor(c, cols, tmp, r, P);
          toLocal(tmp);
          const o = (r * cols + c) * 3;
          yk[o] = tmp.x;
          yk[o + 1] = tmp.y;
          yk[o + 2] = tmp.z;
        }
      }
      const raiseR = sm(0.02, 0.15, armRaise(CAPSULE.armR));
      const raiseL = sm(0.02, 0.15, armRaise(CAPSULE.armL));
      for (let r = 0; r < P; r++) {
        const r0 = Math.max(0, r - 1);
        const r1 = Math.min(P - 1, r + 1);
        for (let c = 0; c < cols; c++) {
          const o = (r * cols + c) * 3;
          const t = r * cols + c;
          out[t * 3] = yk[o];
          out[t * 3 + 1] = yk[o + 1];
          out[t * 3 + 2] = yk[o + 2];
          if (r === 0) continue;
          // Outward normal of the posed yoke (columns run round from the right front edge, rows
          // down): dP/du x dP/dv.
          const cA = (r * cols + Math.max(0, c - 1)) * 3;
          const cB = (r * cols + Math.min(cols - 1, c + 1)) * 3;
          const rA = (r0 * cols + c) * 3;
          const rB = (r1 * cols + c) * 3;
          const ux = yk[cB] - yk[cA], uy = yk[cB + 1] - yk[cA + 1], uz = yk[cB + 2] - yk[cA + 2];
          const vx = yk[rB] - yk[rA], vy = yk[rB + 1] - yk[rA + 1], vz = yk[rB + 2] - yk[rA + 2];
          let nx = uy * vz - uz * vy;
          let ny = uz * vx - ux * vz;
          let nz = ux * vy - uy * vx;
          const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
          nx /= nl; ny /= nl; nz /= nl;
          // An arm swung or raised away from the side takes the shoulder up into the yoke: the
          // hug on that side gives way.
          const give = 1 - 0.8 * Math.max(raiseR * sideR[c], raiseL * sideL[c]);
          // Hug: march in along the inward normal onto the body (the colliders and the fitted
          // cover hold it, sphere tracing never enters them), then a share by row.
          let reach = 0;
          for (let it = 0; it < 6; it++) {
            const d = colliderDistance(out[t * 3] - nx * reach, out[t * 3 + 1] - ny * reach, out[t * 3 + 2] - nz * reach, spheres, frame.sphereCount, CLOAK_SPHERES, capsules, CAP_ALL, YOKE_CAPS, null) - YOKE_CLEAR;
            if (d < 0.002) break;
            reach = Math.min(YOKE_HUG, reach + d);
            if (reach >= YOKE_HUG) break;
          }
          const k = reach * Math.min(1, 0.75 + r / (P - 1)) * give;
          // Over the shoulders the targets also slip down the column (rounds the square corner
          // of the carved yoke onto the deltoid).
          const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
          const dr = YOKE_DROP * shW[c] * (r / (P - 1)) * give;
          out[t * 3] -= nx * k - (vx / vl) * dr;
          out[t * 3 + 1] -= ny * k - (vy / vl) * dr;
          out[t * 3 + 2] -= nz * k - (vz / vl) * dr;
          pushOutAlong(out, t * 3, nx, ny, nz, YOKE_CLEAR, spheres, frame.sphereCount, CLOAK_SPHERES, capsules, CAP_ALL, YOKE_CAPS);
          if (r === P - 1 && P < rows) {
            // The first hanging row: its rest drop under the pin line, carried by the posed pin line.
            const q = (P * cols + c) * 3;
            out[q] = out[t * 3] + restOff[c * 3];
            out[q + 1] = out[t * 3 + 1] + restOff[c * 3 + 1];
            out[q + 2] = out[t * 3 + 2] + restOff[c * 3 + 2];
            pushOutAlong(out, q, nx, ny, nz, YOKE_CLEAR, spheres, frame.sphereCount, CLOAK_SPHERES, capsules, CAP_ALL, ROW1_CAPS);
          }
          // The tether's centre sits outside the target: the yoke may lift off the body, not sink.
          const lift = TIE_LIFT * tieOf[t];
          out[t * 3] += nx * lift;
          out[t * 3 + 1] += ny * lift;
          out[t * 3 + 2] += nz * lift;
        }
      }
      drapeOverArms(out);
      keepSide(out);
      if (P === 1 && P < rows) {
        for (let c = 0; c < cols; c++) {
          const q = (P * cols + c) * 3;
          for (let k = 0; k < 3; k++) out[q + k] = out[c * 3 + k] + restOff[c * 3 + k];
        }
      }
    }
    /**
     * One side of the arm for a whole column of targets. An arm swung well back or forward comes
     * up between two yoke rows; the upper target then lies over it and the lower one under it,
     * and the cloth between them was drawn through the sleeve. Where the line between two rows
     * passes through a slim arm, the lower target goes over the arm too, on the upper one's side.
     */
    function drapeOverArms(out) {
      const last = Math.min(P, rows - 1);
      for (let s = YOKE_ARM_L; s <= YOKE_ARM_R; s++) {
        const o = s * 7;
        const ax = capsules[o], ay = capsules[o + 1], az = capsules[o + 2];
        const hx = capsules[o + 3] - ax, hy = capsules[o + 4] - ay, hz = capsules[o + 5] - az;
        const hh = hx * hx + hy * hy + hz * hz || 1;
        const R = capsules[o + 6] + YOKE_CLEAR;
        const at = (x, y, z) => ((x - ax) * hx + (y - ay) * hy + (z - az) * hz) / hh;
        for (let c = 0; c < cols; c++) {
          for (let r = 2; r <= last; r++) {
            const a = ((r - 1) * cols + c) * 3;
            const b = (r * cols + c) * 3;
            // Square to the arm: both points relative to its axis.
            const ta = at(out[a], out[a + 1], out[a + 2]);
            const tb = at(out[b], out[b + 1], out[b + 2]);
            const ex = out[a] - ax - hx * ta, ey = out[a + 1] - ay - hy * ta, ez = out[a + 2] - az - hz * ta;
            const fx = out[b] - ax - hx * tb, fy = out[b + 1] - ay - hy * tb, fz = out[b + 2] - az - hz * tb;
            const gx = fx - ex, gy = fy - ey, gz = fz - ez;
            const gg = gx * gx + gy * gy + gz * gz;
            if (gg < 1e-8) continue;
            const w = Math.min(1, Math.max(0, -(ex * gx + ey * gy + ez * gz) / gg));
            const tm = ta + (tb - ta) * w;
            if (w <= 0 || w >= 1 || tm < 0 || tm > 1) continue;
            const mx = ex + gx * w, my = ey + gy * w, mz = ez + gz * w;
            const m = Math.sqrt(mx * mx + my * my + mz * mz);
            if (m >= R) continue;
            // Slide the lower target round the arm towards the upper one's side until the line
            // clears it: fully over it when the line runs through the axis.
            const el = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1;
            const fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
            const k = 1 - m / R;
            const want = Math.max(R, fl + (R - fl) * k);
            let dx = (fx / fl) * (1 - k) + (ex / el) * k, dy = (fy / fl) * (1 - k) + (ey / el) * k, dz = (fz / fl) * (1 - k) + (ez / el) * k;
            const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (dl < 1e-3) { dx = ex / el; dy = ey / el; dz = ez / el; } else { dx /= dl; dy /= dl; dz /= dl; }
            out[b] = ax + hx * tb + dx * want;
            out[b + 1] = ay + hy * tb + dy * want;
            out[b + 2] = az + hz * tb + dz * want;
          }
        }
      }
    }
    /**
     * The cloth stays on the side of an arm where it lies. The carved yoke does not know the arm:
     * as the elbow of a run goes back, a side column's target jumped from the top of the arm to
     * its outside within two frames, and the tether drew the cloth through the sleeve. A target
     * whose way from the cloth's present place leads through the arm waits on the near side; it is
     * free again as soon as the arm has gone by.
     */
    function keepSide(out) {
      if (frame.resync) return;
      const now = sim.render;
      const end = Math.min(P + 1, rows) * cols;
      for (let s = YOKE_ARM_L; s <= YOKE_ARM_R; s++) {
        const o = s * 7;
        const ax = capsules[o], ay = capsules[o + 1], az = capsules[o + 2];
        const hx = capsules[o + 3] - ax, hy = capsules[o + 4] - ay, hz = capsules[o + 5] - az;
        const hh = hx * hx + hy * hy + hz * hz || 1;
        const R = capsules[o + 6] + YOKE_CLEAR;
        for (let i = cols; i < end; i++) {
          const q = i * 3;
          const ta = ((now[q] - ax) * hx + (now[q + 1] - ay) * hy + (now[q + 2] - az) * hz) / hh;
          const tb = ((out[q] - ax) * hx + (out[q + 1] - ay) * hy + (out[q + 2] - az) * hz) / hh;
          const ex = now[q] - ax - hx * ta, ey = now[q + 1] - ay - hy * ta, ez = now[q + 2] - az - hz * ta;
          const gx = out[q] - ax - hx * tb - ex, gy = out[q + 1] - ay - hy * tb - ey, gz = out[q + 2] - az - hz * tb - ez;
          const gg = gx * gx + gy * gy + gz * gz;
          const el = Math.sqrt(ex * ex + ey * ey + ez * ez);
          if (gg < 1e-8 || el < 1e-3) continue;
          const w = -(ex * gx + ey * gy + ez * gz) / gg;
          const tm = ta + (tb - ta) * w;
          if (w <= 0 || w >= 1 || tm < 0 || tm > 1) continue;
          const m = Math.hypot(ex + gx * w, ey + gy * w, ez + gz * w);
          if (m >= R) continue;
          // Eased in with the depth of the way through, so a grazing target does not jump.
          const k = sm(0, 0.35, 1 - m / R);
          const c = Math.min(1, Math.max(0, tb));
          const px = ax + hx * c + (ex / el) * R, py = ay + hy * c + (ey / el) * R, pz = az + hz * c + (ez / el) * R;
          out[q] += (px - out[q]) * k;
          out[q + 1] += (py - out[q + 1]) * k;
          out[q + 2] += (pz - out[q + 2]) * k;
        }
      }
    }
    cloak = addPiece({
      sim,
      mesh,
      P,
      anchorsOf(out) {
        yokeAnchors(out);
      },
      anchors: new Float32Array(ties.length * 3),
      sphereMask: CLOAK_SPHERES,
      capsuleMask: -1,
      sector: { x: 0, z: 0, fx: 0, fz: -1, lo: SEPARATION.cloakLo },
      lining: new Float32Array(sim.n),
      /** Clearance to the body per particle: distance and the unit direction away from it. */
      clear: new Float32Array(sim.n * 4),
    });
    cloak.pinRows = P;
    // Always the first piece, also when a quality change builds it anew.
    pieces.unshift(pieces.pop());
  }

  function addPiece(p) {
    root.add(p.mesh.mesh);
    pieces.push(p);
    return p;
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
        toLocal(tmp);
        rest.set([tmp.x, tmp.y, tmp.z], (r * cols + c) * 3);
      }
    }
    const ties = [];
    const tieR = [];
    for (let c = 0; c < cols; c++) {
      ties.push(c);
      tieR.push(0);
    }
    const sim = createCapeSim({
      cols,
      rows,
      rest,
      ties,
      tieR,
      corrRows: 2,
      iters,
      damp: 0.982,
      cDrag: S.cDrag,
      dragPow: S.dragPow,
      dragRef: S.dragRef,
      maxAccel: 2.5 * 9.81,
      bendK: S.bendK,
      bendKu: S.bendKu,
      hang: 0.2,
      margin: 0.006,
      turb: 0.15,
      maxSpheres: ALL_SPHERES,
      maxCapsules: CAP_ALL,
    });
    const tint = rider.tints.sash;
    const mesh = createCapeMesh(sim, {
      sub: 4,
      dirt: (v) => 0.15 * v * v,
      material: rider.materials.sashTail,
      color: (v, u, out) => out.copy(tint).multiplyScalar(0.9 + 0.1 * Math.sin(u * 17.0 + v * 5.0)),
      innerColor: (v, u, out) => out.copy(tint).multiplyScalar(0.72),
      ao: (v) => 0.72 + 0.28 * sm(0, 0.25, v),
      innerAO: 0.7,
      thick0: 0.0018,
      thick1: 0.0026,
      // Soft lengthwise creases (a band of cloth, not a board).
      folds: { count: 2.5, maxA: 0.0035, gather: () => 1.25, rowWeight: (v) => sm(0.0, 0.12, v) },
    });
    mesh.mesh.name = 'caller-cloth';
    addPiece({
      sim,
      mesh,
      anchorsOf(out) {
        for (let p = 0; p < cols; p++) {
          tmp.copy(offsets[p]).applyMatrix4(knot.matrixWorld);
          toLocal(tmp);
          out[p * 3] = tmp.x;
          out[p * 3 + 1] = tmp.y;
          out[p * 3 + 2] = tmp.z;
        }
      },
      anchors: new Float32Array(cols * 3),
      sphereMask: (1 << SPHERE.hipL) | (1 << SPHERE.coil),
      // The outside of the left thigh and the left arm push it; the frontal plane keeps it off
      // the cloak.
      capsuleMask: (1 << CAPSULE.thighL) | (1 << CAPSULE.thighFrontL) | (1 << CAPSULE.shinL) | (1 << CAPSULE.foreL) | (1 << CAPSULE.armL),
      sector: { x: 0, z: 0, fx: 0, fz: -1, lo: SEPARATION.sashLo, hi: SEPARATION.sashHi },
      lining: null,
    });
  }

  // Colliders: filled in world space by the rider, kept in root space for the sims, plus the
  // shoulder spheres derived from the upper-arm capsules (the yoke drapes over them).
  // Float64: world coordinates reach +-4100 m, where a float32 step is 0.5 mm.
  const spheresW = new Float64Array(SPHERE_COUNT * 4);
  const capsulesW = new Float64Array(CAPSULE_COUNT * 7);
  const spheres = new Float32Array(ALL_SPHERES * 4);
  const capsules = new Float32Array(CAP_ALL * 7);
  const groundW = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
  const ground = { x: 0, y: 0, z: 0, nx: 0, ny: 1, nz: 0 };
  const frame = {
    anchors: null,
    spheres,
    sphereCount: FIT_BASE,
    sphereMask: -1,
    capsules,
    capsuleCount: CAP_ALL,
    capsuleMask: -1,
    ground: null,
    vel: new Float32Array(3),
    omega: new Float32Array(3),
    wind: new Float32Array(3),
    gravity: new Float32Array(3),
    sector: null,
    resync: false,
  };
  // Cover spheres fitted once to the skinned body at its rest pose (cape/bodyfit.js).
  let bodyFit = [];
  rider.fillColliders(spheresW, capsulesW);
  linkLocal();
  {
    const g = cloak.mesh.geo.attributes;
    const S = cloak.mesh.S;
    bodyFit = fitBodySpheres(
      root,
      inv,
      { pos: g.position.array, nrm: g.normal.array, upCols: S.upCols, rows: Math.round(0.8 * (S.upRows - 1)) + 1 },
      (x, y, z) => colliderDistance(x, y, z, spheres, FIT_BASE, CLOAK_SPHERES, capsules, CAP_ALL, -1),
      { max: FIT_MAX, R: FIT_R },
    );
    frame.sphereCount = FIT_BASE + bodyFit.length;
    linkLocal();
  }
  /** Local wind on foot (gusts, squalls, wobble): body/wind.js; the posture reads its squall. */
  const localWind = createLocalWind();
  const capeWind = createCapeWind();
  const timing = !!ctx.debug;
  /** Milliseconds in the last update (debug only): solver, mesh writing, colliders and anchors. */
  const stats = { step: 0, write: 0, setup: 0, band: 0, ticks: 0 };
  const axis = { x: 0, z: 0, fx: 0, fz: -1 };
  const pW = new THREE.Vector3();
  const qW = new THREE.Quaternion();
  const sW = new THREE.Vector3();
  const qInv = new THREE.Quaternion();
  const lastP = new THREE.Vector3();
  const lastQ = new THREE.Quaternion();
  const dq = new THREE.Quaternion();
  let haveLast = false;
  let needResync = false;
  let band = 0;
  /** Debug view: null, 'wire', 'normals', 'hidden', 'lining' (ctx.debug.cape.view). */
  let view = null;
  let debugMat = null;
  const probe = { on: false, t: 0, len: 0, n: 0, sum: 0, max: 0, dtMin: Infinity, dtMax: 0, a: null, b: null, d1: 0, result: null };

  /** 0 with the arm hanging, 1 raised level with the shoulder or above (root-space capsules). */
  function armRaise(cap) {
    const o = cap * 7;
    let ax = capsules[o + 3] - capsules[o], ay = capsules[o + 4] - capsules[o + 1], az = capsules[o + 5] - capsules[o + 2];
    const al = Math.sqrt(ax * ax + ay * ay + az * az) || 1;
    const t = CAPSULE.torso * 7;
    let ux = capsules[t + 3] - capsules[t], uy = capsules[t + 4] - capsules[t + 1], uz = capsules[t + 5] - capsules[t + 2];
    const ul = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
    return Math.min(1, Math.max(0, 1 + (ax * ux + ay * uy + az * uz) / (al * ul)));
  }

  /**
   * The drawn cloak off the arms, the belt pouches and the tether coil. The simulated points of a
   * cell stand clear of the arm, but the flat cloth between them (7 to 9 cm) cuts up to 14 mm into its round when a run's
   * swing draws the cloth tight over it. Every drawn point inside the sleeve moves out to it.
   * With the arm at the side the yoke lies on a slimmer arm (YOKE_ARM_INSET); swung or raised, the
   * sleeve's folds stand out to where the hanging cloth rests, and the cloth clears them.
   */
  function offLimbs(out, upCols, upRows, step) {
    const yokeRow = cloak.pinRows * cloak.mesh.S.sub;
    for (let k = 0; k < 4; k++) {
      const right = (k & 1) === 1;
      const o = (k > 1 ? (right ? CAPSULE.foreR : CAPSULE.foreL) : right ? CAPSULE.armR : CAPSULE.armL) * 7;
      const ax = capsules[o], ay = capsules[o + 1], az = capsules[o + 2];
      const hx = capsules[o + 3] - ax, hy = capsules[o + 4] - ay, hz = capsules[o + 5] - az;
      const hh = hx * hx + hy * hy + hz * hz || 1;
      const swung = sm(0.02, 0.15, armRaise(right ? CAPSULE.armR : CAPSULE.armL));
      const fore = k > 1;
      const full = capsules[o + 6] - (fore ? 0 : SLEEVE);
      const slim = fore ? full : capsules[(right ? YOKE_ARM_R : YOKE_ARM_L) * 7 + 6] - SLEEVE;
      const wide = full + (fore ? 0 : SLEEVE_FOLDS);
      const hang = full + ARM_SKIN + (wide - full) * swung;
      const yoke = slim + ARM_SKIN + (wide - slim) * swung;
      const top = Math.max(ay, ay + hy) + hang;
      const low = Math.min(ay, ay + hy) - hang;
      for (let r = step; r < upRows; r += step) {
        const R = r < yokeRow ? yoke : hang;
        for (let q = 0; q < upCols; q += step) {
          const i = (r * upCols + q) * 3;
          const py = out[i + 1];
          if (py > top || py < low) continue;
          const px = out[i] - ax, qy = py - ay, pz = out[i + 2] - az;
          const t = Math.min(1, Math.max(0, (px * hx + qy * hy + pz * hz) / hh));
          const dx = px - hx * t, dy = qy - hy * t, dz = pz - hz * t;
          const dd = dx * dx + dy * dy + dz * dz;
          if (dd >= R * R || dd < 1e-6) continue;
          const e = R / Math.sqrt(dd) - 1;
          out[i] += dx * e;
          out[i + 1] += dy * e;
          out[i + 2] += dz * e;
        }
      }
    }
    for (let k = 0; k < GEAR.length; k++) {
      const o = GEAR[k] * 4;
      const cx = spheres[o], cy = spheres[o + 1], cz = spheres[o + 2];
      const R = spheres[o + 3] + ARM_SKIN;
      for (let r = yokeRow; r < upRows; r += step) {
        for (let q = 0; q < upCols; q += step) {
          const i = (r * upCols + q) * 3;
          const dy = out[i + 1] - cy;
          if (dy > R || dy < -R) continue;
          const dx = out[i] - cx, dz = out[i + 2] - cz;
          const dd = dx * dx + dy * dy + dz * dz;
          if (dd >= R * R || dd < 1e-6) continue;
          const e = R / Math.sqrt(dd) - 1;
          out[i] += dx * e;
          out[i + 1] += dy * e;
          out[i + 2] += dz * e;
        }
      }
    }
  }

  function linkLocal() {
    for (let s = 0; s < SPHERE_COUNT; s++) {
      tmp.set(spheresW[s * 4], spheresW[s * 4 + 1], spheresW[s * 4 + 2]).applyMatrix4(inv);
      spheres[s * 4] = tmp.x;
      spheres[s * 4 + 1] = tmp.y;
      spheres[s * 4 + 2] = tmp.z;
      spheres[s * 4 + 3] = spheresW[s * 4 + 3];
    }
    for (let s = 0; s < CAPSULE_COUNT; s++) {
      const o = s * 7;
      tmp.set(capsulesW[o], capsulesW[o + 1], capsulesW[o + 2]).applyMatrix4(inv);
      capsules[o] = tmp.x;
      capsules[o + 1] = tmp.y;
      capsules[o + 2] = tmp.z;
      tmp.set(capsulesW[o + 3], capsulesW[o + 4], capsulesW[o + 5]).applyMatrix4(inv);
      capsules[o + 3] = tmp.x;
      capsules[o + 4] = tmp.y;
      capsules[o + 5] = tmp.z;
      // The sleeves stand about a centimetre outside the arm capsules round the upper arm.
      capsules[o + 6] = capsulesW[o + 6] + (s === CAPSULE.armL || s === CAPSULE.armR ? SLEEVE : 0);
    }
    // The yoke's slim arms: the rider's arm capsules, no sleeve, a little in.
    for (let k = 0; k < 2; k++) {
      const a = (k ? CAPSULE.armR : CAPSULE.armL) * 7;
      const o = (k ? YOKE_ARM_R : YOKE_ARM_L) * 7;
      for (let j = 0; j < 6; j++) capsules[o + j] = capsules[a + j];
      capsules[o + 6] = capsulesW[a + 6] - YOKE_ARM_INSET;
    }
    // Shoulder balls at the top of each upper arm, a little in from the joint.
    for (let k = 0; k < 2; k++) {
      const slot = k ? SHOULDER_R : SHOULDER_L;
      const o = (k ? CAPSULE.armR : CAPSULE.armL) * 7;
      spheres[slot * 4] = capsules[o] * 0.92;
      spheres[slot * 4 + 1] = capsules[o + 1] - 0.005;
      spheres[slot * 4 + 2] = capsules[o + 2];
      spheres[slot * 4 + 3] = SHOULDER_R_M;
    }
    // Pouches: rest offsets from the pelvis sphere in the pelvis frame (x from hip to hip, +z
    // to the back), so they follow the hips' turn and bob.
    const hl = SPHERE.hipL * 4;
    const hr = SPHERE.hipR * 4;
    const pc = SPHERE.pelvis * 4;
    let xx = spheres[hr] - spheres[hl];
    let xy = spheres[hr + 1] - spheres[hl + 1];
    let xz = spheres[hr + 2] - spheres[hl + 2];
    const xl = Math.hypot(xx, xy, xz) || 1;
    xx /= xl; xy /= xl; xz /= xl;
    // z = x cross up (0, 1, 0).
    let zx = -xz;
    let zz = xx;
    const zl = Math.hypot(zx, zz) || 1;
    zx /= zl; zz /= zl;
    for (let k = 0; k < 2; k++) {
      const slot = k ? POUCH_R : POUCH_L;
      const ox = k ? 0.09 : -0.135;
      const oz = k ? 0.11 : 0.085;
      spheres[slot * 4] = spheres[pc] + xx * ox + zx * oz;
      spheres[slot * 4 + 1] = spheres[pc + 1] + xy * ox + 0.008;
      spheres[slot * 4 + 2] = spheres[pc + 2] + xz * ox + zz * oz;
      spheres[slot * 4 + 3] = 0.058;
    }
    placeFitSpheres(bodyFit, inv, spheres, FIT_BASE);
  }

  const gTmp = new Float32Array(4);
  /**
   * Per cloak particle, at tick rate: the clearance to the body (distance and the direction
   * away from it, for the fold field: a fold never bulges into a limb) and the lining AO
   * (0.55 on the body, 1 where the cape stands 6 cm off it).
   */
  function bodyClearance(piece, ao) {
    const { sim } = piece;
    const r = sim.render;
    const out = piece.lining;
    const cl = piece.clear;
    const sc = frame.sphereCount;
    for (let i = 0; i < sim.n; i++) {
      const k = i * 3;
      const d = colliderDistance(r[k], r[k + 1], r[k + 2], spheres, sc, piece.sphereMask, capsules, CAP_ALL, -1, gTmp);
      cl[i * 4] = d;
      cl[i * 4 + 1] = gTmp[0];
      cl[i * 4 + 2] = gTmp[1];
      cl[i * 4 + 3] = gTmp[2];
      if (ao) out[i] = 0.55 + 0.45 * Math.min(1, Math.max(0, d / 0.06));
    }
  }

  function setView(mode) {
    view = mode || null;
    if (!debugMat) debugMat = { wire: new THREE.MeshBasicMaterial({ color: 0x20ff60, wireframe: true }), normals: new THREE.MeshNormalMaterial({ side: THREE.DoubleSide }) };
    const m = cloak.mesh.mesh;
    m.visible = view !== 'hidden';
    m.material = view === 'wire' ? debugMat.wire : view === 'normals' ? debugMat.normals : rider.materials.cloak;
    // Lining only: the inner layer's own triangles.
    if (view === 'lining') {
      if (!cloak.mesh.liningIdx) {
        const src = cloak.mesh.draw[0].array;
        const ns = cloak.mesh.S.ns;
        const keep = [];
        for (let t = 0; t < src.length; t += 3) if (src[t] >= ns && src[t + 1] >= ns && src[t + 2] >= ns) keep.push(src[t], src[t + 1], src[t + 2]);
        cloak.mesh.liningIdx = new THREE.BufferAttribute(Uint32Array.from(keep), 1);
      }
      m.geometry.setIndex(cloak.mesh.liningIdx);
    } else m.geometry.setIndex(cloak.mesh.draw[cloak.mesh.band]);
  }

  function probeFrame(dt) {
    if (!probe.on) return;
    const sim = cloak.sim;
    probe.t += dt;
    probe.dtMin = Math.min(probe.dtMin, dt);
    probe.dtMax = Math.max(probe.dtMax, dt);
    if (!probe.a) {
      probe.a = new Float32Array(sim.render.length);
      probe.b = new Float32Array(sim.render.length);
      probe.a.set(sim.render);
      probe.n = -1;
    } else if (probe.n < 0) {
      probe.b.set(sim.render);
      probe.n = 0;
    } else {
      const s = renderAccel(probe.a, probe.b, sim.render, probe.d1, dt, sim.invMass);
      probe.sum += s.mean;
      probe.max = Math.max(probe.max, s.max);
      probe.n++;
      probe.a.set(probe.b);
      probe.b.set(sim.render);
    }
    probe.d1 = dt;
    if (probe.t >= probe.len) {
      probe.on = false;
      probe.result = { mean: probe.n > 0 ? probe.sum / probe.n : 0, max: probe.max, frames: probe.n, dtMin: probe.dtMin, dtMax: probe.dtMax };
    }
  }

  if (ctx.debug) {
    ctx.debug.cape = {
      view: (mode) => setView(mode),
      /** Cloak shading switches (body/shading.js capeShadeDebug): x folds, y body shadow in the translucency, z translucency, w AO. */
      shade: capeShadeDebug.value,
      stats,
      pieces,
      /** Root-space colliders of the last frame (spheres x,y,z,r; capsules ax..bz,r). */
      colliders: { spheres, capsules },
      /** Cover spheres fitted to the body (bone-bound). */
      bodyFit: () => bodyFit,
      /** Measure the smoothness metric on the live render for `seconds`; read `.result`. */
      probe(seconds = 3) {
        Object.assign(probe, { on: true, t: 0, len: seconds, n: 0, sum: 0, max: 0, dtMin: Infinity, dtMax: 0, a: null, b: null, result: null });
        return probe;
      },
      probeState: probe,
    };
  }

  return {
    pieces,
    stats,
    localWind,
    /**
     * @param {number} dt
     * @param {boolean} [resync] the rider was not simulated for a while: settle the cloth
     *   onto the body where it is now (the shape is kept: it is in the body's frame)
     */
    update(dt, resync = false) {
      const tS = timing ? performance.now() : 0;
      stats.step = 0;
      stats.write = 0;
      dt = Math.min(Math.max(dt, 0), 0.1);
      const w = ctx.world;
      const M = root.matrixWorld;
      M.decompose(pW, qW, sW);
      inv.copy(M).invert();
      qInv.copy(qW).invert();
      // Body motion this frame, root space: the inertia the cloth feels.
      const v = frame.vel;
      const om = frame.omega;
      v[0] = v[1] = v[2] = 0;
      om[0] = om[1] = om[2] = 0;
      if (haveLast && dt > 1e-5 && !resync) {
        tmp.subVectors(pW, lastP).divideScalar(dt);
        // A jump faster than anything that moves is a teleport: no inertia from it.
        if (tmp.lengthSq() < 150 * 150) {
          tmp.applyQuaternion(qInv);
          v[0] = tmp.x;
          v[1] = tmp.y;
          v[2] = tmp.z;
        }
        dq.copy(lastQ).invert().premultiply(qW);
        if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
        const sh = Math.sqrt(dq.x * dq.x + dq.y * dq.y + dq.z * dq.z);
        if (sh > 1e-7) {
          const ang = 2 * Math.atan2(sh, dq.w);
          tmp.set(dq.x / sh, dq.y / sh, dq.z / sh).multiplyScalar(ang / dt).applyQuaternion(qInv);
          om[0] = tmp.x;
          om[1] = tmp.y;
          om[2] = tmp.z;
        }
      }
      lastP.copy(pW);
      lastQ.copy(qW);
      haveLast = true;
      tmp.set(0, -9.81, 0).applyQuaternion(qInv);
      frame.gravity[0] = tmp.x;
      frame.gravity[1] = tmp.y;
      frame.gravity[2] = tmp.z;
      // Air: the weather's wind through the gust field (cape/wind.js), plus the preview's.
      const ws = w.wind?.strength ?? 0.3;
      const onFoot = rider.onFoot ? rider.onFoot() : true;
      localWind.update(dt, ws, w.storm ?? 0, w.wind?.dir?.x ?? 1, w.wind?.dir?.y ?? 0);
      updateCapeWind(capeWind, dt, w, onFoot, localWind);
      const extra = rider.extraWind();
      tmp.set(capeWind.x + extra.x, capeWind.y + extra.y, capeWind.z + extra.z).applyQuaternion(qInv);
      frame.wind[0] = tmp.x;
      frame.wind[1] = tmp.y;
      frame.wind[2] = tmp.z;
      rider.fillColliders(spheresW, capsulesW);
      linkLocal();
      if (rider.groundPlane(groundW)) {
        tmp.set(groundW.x, groundW.y, groundW.z).applyMatrix4(inv);
        ground.x = tmp.x;
        ground.y = tmp.y;
        ground.z = tmp.z;
        tmp.set(groundW.nx, groundW.ny, groundW.nz).applyQuaternion(qInv).normalize();
        ground.nx = tmp.x;
        ground.ny = tmp.y;
        ground.nz = tmp.z;
        frame.ground = ground;
      } else frame.ground = null;
      rider.bodyAxis(axis);
      tmp.set(axis.x, pW.y, axis.z).applyMatrix4(inv);
      const ax = tmp.x;
      const az = tmp.z;
      tmp.set(axis.fx, 0, axis.fz).applyQuaternion(qInv);
      const fl = Math.hypot(tmp.x, tmp.z) || 1;
      const fx = tmp.x / fl;
      const fz = tmp.z / fl;
      // Distance band from the camera: near (sub 4, shell, lining AO), mid (sub 2), far
      // (30 Hz ticks, sub 1, outer layer only).
      const cam = ctx.camera;
      const d = cam ? cam.position.distanceTo(pW) : 0;
      const nb = d < 12 ? 0 : d < 60 ? 1 : 2;
      if (nb !== band) {
        band = nb;
        for (const p of pieces) {
          setMeshBand(p.mesh, band);
          setCapeTick(p.sim, band === 2 ? 1 / 30 : CAPE_TICK);
        }
      }
      stats.band = band;
      const rs = resync || needResync;
      needResync = false;
      frame.resync = rs;
      if (timing) stats.setup = performance.now() - tS;
      for (let i = 0; i < pieces.length; i++) {
        const p = pieces[i];
        p.anchorsOf(p.anchors);
        frame.anchors = p.anchors;
        frame.sphereMask = p.sphereMask;
        frame.capsuleMask = p.capsuleMask;
        p.sector.x = ax;
        p.sector.z = az;
        p.sector.fx = fx;
        p.sector.fz = fz;
        frame.sector = p.sector;
        const t0 = timing ? performance.now() : 0;
        stats.ticks = stepCapeSim(p.sim, dt, frame);
        const t1 = timing ? performance.now() : 0;
        // Lining AO at tick rate (it changes no faster than the cloth).
        if (p.clear && band < 2 && (stats.ticks > 0 || rs)) bodyClearance(p, band === 0);
        writeCapeMesh(p.sim, p.mesh, band === 0 ? p.lining : null, band < 2 ? p.clear : null, p === cloak && band < 2 ? offLimbs : null);
        if (timing) {
          stats.step += t1 - t0;
          stats.write += performance.now() - t1;
        }
      }
      probeFrame(dt);
    },
    /** Apply a quality budget: solver passes, and the cloak grid (rebuilt if it changed). */
    setBudget(b) {
      iters = b.iters;
      const cols = b.cloakCols ?? b.hemCols;
      const rows = b.cloakRows ?? b.hemRows;
      if (cols !== cloak.sim.cols || rows !== cloak.sim.rows || (b.pinRows ?? 1) !== cloak.pinRows || (b.sub ?? 4) !== cloak.mesh.S.sub || (b.ticks ?? 4) !== cloak.sim.maxTicks) {
        buildCloak(b);
        setMeshBand(cloak.mesh, band);
        setCapeTick(cloak.sim, band === 2 ? 1 / 30 : CAPE_TICK);
        if (view) setView(view);
        needResync = true;
      }
      for (const p of pieces) setCapeIters(p.sim, iters);
    },
    dispose() {
      for (const piece of pieces) {
        root.remove(piece.mesh.mesh);
        piece.mesh.geo.dispose();
      }
      if (debugMat) {
        debugMat.wire.dispose();
        debugMat.normals.dispose();
      }
      if (ctx.debug?.cape) delete ctx.debug.cape;
    },
  };
}
