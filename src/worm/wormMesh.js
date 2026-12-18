/**
 * Waker geometry (WP1 spec section 2): overlapping keratin plates, glowing core, bone set
 * (ram-crest, hinge collar, sense pits, saddle boss, finial), four-petal beak, sail spines
 * and membranes. Everything is authored in spine space and bent on the GPU by `tSpine`;
 * the CPU only writes that texture (`writeSpine`) and moves the group to the head.
 *
 * Pure layout helpers (`plateLayout`, `sailLayout`, `buildPlateGeometry`, ...) are exported
 * for tests.
 * @module worm/wormMesh
 */
import * as THREE from 'three';
import { SPINE_NODES, SPINE_DS, presetOf } from './wormMaterial.js';
import { wakeHeightAt, sandLineHalfWidth } from './wormFx.js';
import { bodyRadius } from './wormSim.js';

const TAU = Math.PI * 2;
/** Render layer seen only by the sun shadow camera (shadow proxies). */
export const SHADOW_LAYER = 7;
const UP = () => [0, 1, 0];
const DOWN = () => [0, -1, 0];
const RADIAL = (p) => [p[0], p[1], 0];
const DEG = Math.PI / 180;

/** smooth(x) = x*x*(3-2x) on [0, 1]. */
function smooth(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
function smoothstep(a, b, x) {
  return smooth((x - a) / (b - a));
}
const sstep = smoothstep;

/**
 * Rest radius profile: the simulation's `bodyRadius` (WP1 spec section 1), one source of truth.
 * @type {(s: number) => number} s = arc distance behind the snout, metres
 */
export const restRadius = bodyRadius;

/** Sail spine height (WP1 2.3). */
export function spineHeight(s) {
  return 1.2 + 8.3 * Math.exp(-(((s - 44) / 38) ** 2));
}

/** Seeded PRNG (mulberry32). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Plate top-grid resolution and extras per quality (WP1 2.4). */
export const PLATE_GRID = {
  low: { nu: 5, nv: 4, under: 0, sides: false },
  medium: { nu: 7, nv: 5, under: 1, sides: true },
  high: { nu: 9, nv: 7, under: 2, sides: true },
  ultra: { nu: 13, nv: 9, under: 2, sides: true },
};

/** Plate surface (WP1 2.2), plate space: x = u - 0.5, y in lift units, z = v. */
function plateTop(u, v) {
  const a = 2 * u - 1;
  return -0.24 + 1.24 * Math.pow(Math.max(v, 0), 1.6) + 0.22 * (1 - a * a) * smoothstep(0, 0.2, v);
}
/** Rear outline: a rounded shield point, so overlapping rings read as scales, not bricks. */
export const PLATE_TIP = { k: 0.4, p: 1.6 };
function plateRear(u) {
  return 1 - PLATE_TIP.k * Math.pow(Math.abs(2 * u - 1), PLATE_TIP.p);
}
function plateThick(v) {
  return 0.19 + 0.52 * v;
}

/**
 * Build one plate in plate space: top grid, perimeter skirt with hard normals (rear only at
 * Low) and an underside strip under the rear 40%.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @returns {THREE.BufferGeometry}
 */
export function buildPlateGeometry(preset) {
  const g = PLATE_GRID[preset] || PLATE_GRID.medium;
  const pos = [];
  const nor = [];
  const idx = [];
  // Rows: the last top row is a rounded bevel that rolls over the rear lip, so the lip
  // catches a highlight instead of ending in a knife edge.
  const LIP_DROP = 0.16;
  const rowV = (j, u) => (j === g.nv - 1 ? plateRear(u) : (plateRear(u) * 0.92 * j) / (g.nv - 2));
  const top = (i, j) => {
    const u = i / (g.nu - 1);
    const v = rowV(j, u);
    return [u - 0.5, plateTop(u, v) - (j === g.nv - 1 ? LIP_DROP : 0), v];
  };
  const topN = (i, j) => {
    const u = i / (g.nu - 1);
    const v = rowV(j, u);
    const e = 1e-3;
    const dx = (plateTop(u + e, v) - plateTop(u - e, v)) / (2 * e);
    const dz = (plateTop(u, v + e) - plateTop(u, Math.max(0, v - e))) / (v > e ? 2 * e : e);
    let n = [-dx, 1, -dz];
    if (j === g.nv - 2) n = [n[0], n[1], n[2] + 0.45];
    if (j === g.nv - 1) n = [n[0] * 0.5, 0.55, 1.0];
    const l = Math.hypot(n[0], n[1], n[2]);
    return [n[0] / l, n[1] / l, n[2] / l];
  };
  // Top grid.
  for (let j = 0; j < g.nv; j++) {
    for (let i = 0; i < g.nu; i++) {
      pos.push(...top(i, j));
      nor.push(...topN(i, j));
    }
  }
  for (let j = 0; j < g.nv - 1; j++) {
    for (let i = 0; i < g.nu - 1; i++) {
      const a = j * g.nu + i;
      const b = a + 1;
      const c = a + g.nu;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  // Skirt quads with hard outward normals.
  const quad = (p0, p1) => {
    const t0 = plateThick(p0[2]);
    const t1 = plateThick(p1[2]);
    const b0 = [p0[0], p0[1] - t0, p0[2]];
    const b1 = [p1[0], p1[1] - t1, p1[2]];
    const ex = p1[0] - p0[0];
    const ez = p1[2] - p0[2];
    let nx = ez;
    let nz = -ex;
    const mx = (p0[0] + p1[0]) / 2;
    const mz = (p0[2] + p1[2]) / 2 - 0.5;
    if (nx * mx + nz * mz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const l = Math.hypot(nx, nz) || 1;
    nx /= l;
    nz /= l;
    const base = pos.length / 3;
    pos.push(...p0, ...b0, ...p1, ...b1);
    for (let k = 0; k < 4; k++) nor.push(nx, 0, nz);
    // Winding so the face normal agrees with (nx, 0, nz).
    const cx = (b0[1] - p0[1]) * (p1[2] - p0[2]) - (b0[2] - p0[2]) * (p1[1] - p0[1]);
    const cz = (b0[0] - p0[0]) * (p1[1] - p0[1]) - (b0[1] - p0[1]) * (p1[0] - p0[0]);
    if (cx * nx + cz * nz > 0) idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
    else idx.push(base, base + 2, base + 1, base + 2, base + 3, base + 1);
  };
  const last = g.nv - 1;
  for (let i = 0; i < g.nu - 1; i++) quad(top(i, last), top(i + 1, last));
  if (g.sides) {
    for (let i = 0; i < g.nu - 1; i++) quad(top(i, 0), top(i + 1, 0));
    for (let j = 0; j < g.nv - 1; j++) {
      quad(top(0, j), top(0, j + 1));
      quad(top(g.nu - 1, j), top(g.nu - 1, j + 1));
    }
  }
  // Underside strip under the rear 40% (lip overhang seen from behind and below).
  if (g.under > 0) {
    const base = pos.length / 3;
    for (let r = 0; r <= g.under; r++) {
      const tv = 0.6 + (0.4 * r) / g.under;
      for (let i = 0; i < g.nu; i++) {
        const u = i / (g.nu - 1);
        const v = tv * plateRear(u);
        pos.push(u - 0.5, plateTop(u, v) - plateThick(v) - (r === g.under ? LIP_DROP : 0), v);
        nor.push(0, -1, 0);
      }
    }
    for (let r = 0; r < g.under; r++) {
      for (let i = 0; i < g.nu - 1; i++) {
        const a = base + r * g.nu + i;
        const b = a + 1;
        const c = a + g.nu;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setIndex(idx);
  return geo;
}

/**
 * Plate ring layout (WP1 2.2, revised after the art review): 56 rings of 14 plates. Plates in
 * a ring alternate between a lower and an upper shingle layer and are 30% wider than their
 * pitch, so every upper plate overlaps both neighbours and the core never shows on the flank
 * or between dorsal plates. Rings overlap lengthwise by about a third.
 */
export const PLATE_RINGS = { first: 11.0, last: 156.4, rings: 56, perRing: 14, overlap: 1.3, layer: 0.5 };

/**
 * Per-instance plate attributes: 56 rings x 14, odd rings staggered by pi/14.
 * aDim = (length m, angular width rad, lift scale m, shingle layer lift units).
 * @param {number} [seed]
 * @returns {{ count: number, aRing: Float32Array, aTheta: Float32Array, aDim: Float32Array, aVar: Float32Array, spacing: number }}
 */
export function plateLayout(seed = 7) {
  const rand = rng(seed);
  const { first, last, rings, perRing, overlap, layer } = PLATE_RINGS;
  const count = rings * perRing;
  const spacing = (last - first) / (rings - 1);
  const aRing = new Float32Array(count);
  const aTheta = new Float32Array(count);
  const aDim = new Float32Array(count * 4);
  const aVar = new Float32Array(count * 3);
  const pitch = TAU / perRing;
  let n = 0;
  for (let r = 0; r < rings; r++) {
    const s = first + r * spacing;
    const R = restRadius(s);
    for (let k = 0; k < perRing; k++, n++) {
      // k = 0 sits on the belly, so the one place two lower plates meet is under the sand.
      let th = Math.PI + k * pitch + (r % 2 ? pitch / 2 : 0);
      th += (rand() - 0.5) * 4 * DEG;
      th = ((th + Math.PI) % TAU + TAU) % TAU - Math.PI;
      const at = Math.abs(th);
      const dorsal = 1.25 + (0.55 - 1.25) * smoothstep(40 * DEG, 150 * DEG, at);
      aRing[n] = s - 0.6;
      aTheta[n] = th;
      aDim[n * 4] = spacing * 1.45 * (0.94 + 0.12 * rand());
      aDim[n * 4 + 1] = pitch * overlap * (k % 2 ? 1.04 : 1);
      aDim[n * 4 + 2] = 0.42 * Math.min(1, Math.max(0.35, R / 6)) * dorsal * (0.9 + 0.2 * rand());
      aDim[n * 4 + 3] = k % 2 ? layer : k === 0 ? -0.12 : 0;
      aVar[n * 3] = Math.floor(rand() * 3);
      aVar[n * 3 + 1] = rand() < 0.5 ? -1 : 1;
      aVar[n * 3 + 2] = rand();
    }
  }
  return { count, aRing, aTheta, aDim, aVar, spacing };
}

/** Sail rows (WP1 2.3). */
export const SAIL = { theta: 24 * DEG, firstNode: 8, lastNode: 68, gap: [25.5, 32.5] };

/**
 * Sail spine positions: two rows at +-24 deg, every second node 8..68, none over the saddle.
 * @returns {Array<{s: number, theta: number, height: number, row: number}>}
 */
export function sailLayout() {
  const out = [];
  for (const row of [0, 1]) {
    const th = row === 0 ? SAIL.theta : -SAIL.theta;
    for (let node = SAIL.firstNode; node <= SAIL.lastNode; node += 2) {
      const s = node * SPINE_DS;
      if (s >= SAIL.gap[0] && s <= SAIL.gap[1]) continue;
      out.push({ s, theta: th, height: spineHeight(s), row });
    }
  }
  return out;
}

/**
 * Membrane panels: one between consecutive spines in a row, none across the saddle gap.
 * @param {ReturnType<typeof sailLayout>} spines
 * @returns {Array<{a: object, b: object}>}
 */
export function membraneLayout(spines) {
  const out = [];
  for (let i = 0; i + 1 < spines.length; i++) {
    const a = spines[i];
    const b = spines[i + 1];
    if (a.row !== b.row) continue;
    if (a.s < SAIL.gap[0] && b.s > SAIL.gap[1]) continue;
    out.push({ a, b });
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Geometry builder for rigid parts (spine-space positions, normals, tangents, uv metres)
// ---------------------------------------------------------------------------------------

class Builder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.uv = [];
    this.emit = [];
    this.hinge = [];
    this.axis = [];
    this.tan = [];
    this.idx = [];
    this.groups = [];
  }
  get count() {
    return this.pos.length / 3;
  }
  /**
   * Add a parametric surface sampled on an (nu x nv) grid. Normals and tangents come from
   * central differences of `fn`; the facing follows `orient` (an outward hint, majority vote) or `flip`.
   * @param {number} nu
   * @param {number} nv
   * @param {(u: number, v: number) => number[]} fn  returns [x, y, s]
   * @param {{orient?: (p: number[], u: number, v: number) => number[], flip?: boolean, emit?: (u: number, v: number) => number[], hinge?: number[], axis?: number[],
   *          uvScale?: number[]}} [o]
   */
  grid(nu, nv, fn, o = {}) {
    const base = this.count;
    const e = 1e-3;
    const us = o.uvScale || [1, 1];
    const P = [];
    const N = [];
    const T = [];
    let vote = 0;
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const u = i / (nu - 1);
        const v = j / (nv - 1);
        const p = fn(u, v);
        const pu1 = fn(Math.min(1, u + e), v);
        const pu0 = fn(Math.max(0, u - e), v);
        const pv1 = fn(u, Math.min(1, v + e));
        const pv0 = fn(u, Math.max(0, v - e));
        const tu = [pu1[0] - pu0[0], pu1[1] - pu0[1], pu1[2] - pu0[2]];
        const tv = [pv1[0] - pv0[0], pv1[1] - pv0[1], pv1[2] - pv0[2]];
        let n = [tv[1] * tu[2] - tv[2] * tu[1], tv[2] * tu[0] - tv[0] * tu[2], tv[0] * tu[1] - tv[1] * tu[0]];
        const l = Math.hypot(n[0], n[1], n[2]);
        n = l < 1e-12 ? [0, 0, 0] : [n[0] / l, n[1] / l, n[2] / l];
        if (o.orient) {
          const h = o.orient(p, u, v);
          vote += Math.sign(n[0] * h[0] + n[1] * h[1] + n[2] * h[2]);
        }
        const tl = Math.hypot(tu[0], tu[1], tu[2]);
        P.push(p);
        N.push(n);
        T.push(tl < 1e-9 ? null : [tu[0] / tl, tu[1] / tl, tu[2] / tl]);
      }
    }
    const flip = o.orient ? vote < 0 : !!o.flip;
    for (let k = 0; k < P.length; k++) {
      const u = (k % nu) / (nu - 1);
      const v = Math.floor(k / nu) / (nv - 1);
      let n = N[k];
      if (n[0] === 0 && n[1] === 0 && n[2] === 0) n = N[k >= nu ? k - nu : k + nu];
      const t = T[k] || T[k >= nu ? k - nu : k + nu] || [1, 0, 0];
      const sg = flip ? -1 : 1;
      this.pos.push(P[k][0], P[k][1], P[k][2]);
      this.nor.push(n[0] * sg, n[1] * sg, n[2] * sg);
      this.tan.push(t[0], t[1], t[2], sg);
      this.uv.push(u * us[0], v * us[1]);
      const em = o.emit ? o.emit(u, v) : [0, 0];
      this.emit.push(em[0], em[1]);
      if (o.hinge) {
        this.hinge.push(...o.hinge);
        this.axis.push(...o.axis);
      } else {
        this.hinge.push(0, 0, 0, -1);
        this.axis.push(1, 0, 0);
      }
    }
    for (let j = 0; j < nv - 1; j++) {
      for (let i = 0; i < nu - 1; i++) {
        const a = base + j * nu + i;
        const b = a + 1;
        const c = a + nu;
        const d = c + 1;
        if (flip) this.idx.push(a, b, c, b, d, c);
        else this.idx.push(a, c, b, b, c, d);
      }
    }
  }
  /** Start a material group at the current index position. */
  group(materialIndex) {
    this.groups.push({ start: this.idx.length, materialIndex });
  }
  /** @returns {THREE.BufferGeometry} */
  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aEmit', new THREE.Float32BufferAttribute(this.emit, 2));
    geo.setAttribute('aHinge', new THREE.Float32BufferAttribute(this.hinge, 4));
    geo.setAttribute('aAxis', new THREE.Float32BufferAttribute(this.axis, 3));
    geo.setAttribute('aTan', new THREE.Float32BufferAttribute(this.tan, 4));
    geo.setIndex(this.idx);
    for (let i = 0; i < this.groups.length; i++) {
      const g = this.groups[i];
      const end = i + 1 < this.groups.length ? this.groups[i + 1].start : this.idx.length;
      geo.addGroup(g.start, end - g.start, g.materialIndex);
    }
    return geo;
  }
}

/** Point on the rest ellipse cross-section at angle th (from dorsal), radius r, arc s. */
function ell(th, r, s) {
  return [Math.sin(th) * r * 1.06, Math.cos(th) * r * 0.94, s];
}

/** Beak petal outer radius at hinge-relative v (0 at the hinge s = 9, 1 at the tip). */
const HINGE_S = 9;
const HINGE_R = 4.6;
const PETAL_S0 = 11.6;
const PETAL_R0 = 5.6;
const TIP_S = -2.6;
/** Helical twist of the petal seams along the beak, radians root to tip. */
export const PETAL_TWIST = 35 * DEG;
function petalRadius(v) {
  // Long pointed bud: full at the root, swelling slightly, drawn out to a point.
  return PETAL_R0 * Math.pow(Math.max(0, 1 - v), 0.8) * (1 + 0.12 * Math.sin(Math.PI * v));
}

/** Head dorsal radius used to seat the crest (petals in front of the hinge, body behind). */
function headRadius(s) {
  if (s < PETAL_S0) return petalRadius((PETAL_S0 - s) / (PETAL_S0 - TIP_S)) + 0.1;
  return restRadius(s);
}

/**
 * Bone set: ram-crest, saddle boss, tail finial.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 */
export function buildBoneGeometry(preset) {
  const q = { low: 0.5, medium: 0.75, high: 1, ultra: 1.25 }[preset] || 0.75;
  const b = new Builder();
  // --- Ram-crest (spec 2.2 surface, sharpened): a knife-edged prow rising off the beak that
  // splits into two lobes. The lobes flare outward, sweep back and lift clear of the body so
  // their free-standing 0.5 m rear edge overhangs the first plate rings by ~1.5 m. The rear
  // rim is chipped and broken.
  const cu = Math.round(30 * q) | 1;
  const cv = Math.round(20 * q);
  const crestFrame = (u, v) => {
    const uu = 2 * u - 1;
    const au = Math.abs(uu);
    // Narrow knife prow at the front, widening into two lobes; the lobe tips (au ~ 0.8)
    // sweep furthest back, so the rear edge reads as two swept points with a notch between.
    const w = 0.9 + 4.4 * Math.pow(v, 0.85);
    const tip = Math.exp(-(((au - 0.8) / 0.26) ** 2));
    const chip = (0.9 * Math.pow(Math.abs(Math.sin(uu * 8.3 + 1.1)), 12) + 0.5 * Math.pow(Math.abs(Math.sin(uu * 13.1 + 0.4)), 16)) * sstep(0.55, 1, v);
    const s = 2 + 12 * v + 9.5 * v * v * tip + 2.5 * v * v * au * au - chip * 0.8;
    const x = uu * w * (1 + 0.12 * v * v * au);
    const Rh = headRadius(Math.min(s, 30));
    const yb = 0.94 * Rh * Math.sqrt(Math.max(0.3, 1 - (x / (1.06 * Rh)) ** 2));
    return { uu, au, s, x, yb, chip, tip };
  };
  const crestTop = (u, v) => {
    const f = crestFrame(u, v);
    // Centre ridge rises off the beak, then drops into the notch between the lobes.
    const prow = (0.5 + 2.6 * v) * (1 - Math.pow(f.au, 1.2)) * (1 - 0.8 * sstep(0.5, 1, v));
    const keel = (0.6 + 2.0 * v * (1 - v)) * Math.pow(Math.max(0, 1 - f.au * 4), 2);
    // Lobes climb steeply toward their swept tips.
    const lobe = 6.2 * Math.pow(v, 2.0) * Math.pow(f.au, 1.4) * (0.45 + 0.55 * f.tip);
    const broken = 0.35 * f.chip;
    return [f.x, f.yb + 0.15 + prow + keel + lobe - broken, f.s];
  };
  const crestBot = (u, v) => {
    const t = crestTop(u, v);
    const f = crestFrame(u, v);
    // Attached over the head, free-standing (top - 0.5 m) at the outer rear lobes.
    // Solid down to the head along the centre ridge; a 0.5 m shell that overhangs the head
    // everywhere else, so the edges throw a shadow line instead of standing as a wall.
    const free = Math.max(sstep(0.25, 0.6, f.au), sstep(0.4, 0.75, f.au) * sstep(0.35, 0.8, v));
    const thin = t[1] - 0.5 - 0.25 * (1 - f.au) * (1 - v);
    const hug = Math.min(thin, f.yb - 0.4);
    return [t[0] * 0.995, hug + (thin - hug) * free, t[2] - 0.12];
  };
  const uvs = [14, 18];
  b.grid(cu, cv, crestTop, { orient: UP, uvScale: uvs });
  b.grid(cu, cv, crestBot, { orient: DOWN, uvScale: uvs });
  // Crest rim (thickness): along the outline from left-front, around the rear, to right-front.
  const rim = (fnA, fnB) => {
    const perim = (t) => {
      // t 0..1: left edge front->rear, rear edge left->right, right edge rear->front
      if (t < 1 / 3) return [0, t * 3];
      if (t < 2 / 3) return [(t - 1 / 3) * 3, 1];
      return [1, 1 - (t - 2 / 3) * 3];
    };
    b.grid(
      cu * 3,
      2,
      (t, k) => {
        const [u, v] = perim(t);
        const pa = fnA(u, v);
        const pb = fnB(u, v);
        return [pa[0] + (pb[0] - pa[0]) * k, pa[1] + (pb[1] - pa[1]) * k, pa[2] + (pb[2] - pa[2]) * k];
      },
      { orient: (p) => [p[0], 0, (p[2] - 9) * 0.3], uvScale: [30, 0.5] },
    );
  };
  rim(crestTop, crestBot);

  // --- Saddle boss: a low bone mound on the dorsal line, standing clear of the plates.
  b.grid(Math.round(14 * q), Math.round(12 * q), (u, v) => {
    const uu = 2 * u - 1;
    const vv = 2 * v - 1;
    const x = 1.6 * uu;
    const s = 29 + 1.9 * vv;
    const R = restRadius(s);
    const ys = 0.94 * R * Math.sqrt(Math.max(0, 1 - (x / (1.06 * R)) ** 2));
    const bump = Math.max(0, 1 - uu * uu) * Math.pow(Math.max(0, 1 - vv * vv), 0.6);
    return [x, ys - 0.3 + 1.55 * Math.pow(bump, 0.8), s];
  }, { orient: UP, uvScale: [3.2, 3.8] });

  // --- Finial: bone spade with three short trailing prongs.
  const spade = (sign) => (u, v) => {
    const uu = 2 * u - 1;
    const s = 155.2 + 5.3 * v;
    const w = 1.6 * Math.sin(Math.PI * Math.min(1, 0.12 + 0.95 * v)) + 0.25;
    const th = 0.32 * (1 - uu * uu) * (0.5 + 0.5 * Math.sin(Math.PI * (0.2 + 0.8 * v)));
    return [uu * w, 0.35 + sign * th, s];
  };
  b.grid(Math.round(14 * q), Math.round(10 * q), spade(1), { orient: UP, uvScale: [3.4, 5.3] });
  b.grid(Math.round(14 * q), Math.round(10 * q), spade(-1), { orient: DOWN, uvScale: [3.4, 5.3] });
  for (const px of [-0.85, 0, 0.85]) {
    const len = px === 0 ? 3.4 : 2.6;
    b.grid(8, 5, (u, v) => {
      const a = u * TAU;
      const s = 159.6 + len * v;
      const r = 0.24 * Math.pow(1 - v, 0.8) + 0.01;
      return [px * (1 + 0.5 * v) + Math.cos(a) * r, 0.35 + Math.sin(a) * r * 0.7, s];
    }, { orient: (p) => [p[0] - px * (1 + 0.5 * (p[2] - 159.6) / len), p[1] - 0.35, 0], uvScale: [1.2, len] });
  }
  // --- Tail collar: a bone root ring around the tail end that the finial grows from and
  // that hides the end of the core.
  b.grid(Math.round(18 * q) + 2, 6, (u, v) => {
    const a = u * TAU;
    const s = 150.5 + 6.2 * v;
    const r = restRadius(s) + 0.18 + 0.22 * Math.sin(Math.PI * v) - 0.35 * sstep(0.75, 1, v) + 0.05 * Math.sin(a * 7);
    return ell(a, Math.max(0.3, r), s);
  }, { orient: RADIAL, uvScale: [6, 3] });
  b.grid(Math.round(18 * q) + 2, 3, (u, v) => {
    const a = u * TAU;
    const s = 156.7;
    const r0 = Math.max(0.3, restRadius(s) + 0.05);
    return ell(a, r0 * (1 - 0.85 * v), s + 0.4 * v);
  }, { orient: () => [0, 0, 1], uvScale: [6, 0.6] });

  // --- Hinge bosses: four bone knobs on the diagonals over the petal hinges, sunk into the
  // first plate ring (replaces the old continuous cowl band).
  for (const d of [45, -45, 135, -135]) {
    const th0 = d * DEG;
    b.grid(Math.round(12 * q) + 2, Math.round(10 * q) + 2, (u, v) => {
      const uu = 2 * u - 1;
      const vv = 2 * v - 1;
      const th = th0 + uu * 0.24;
      const s = 10.7 + vv * 1.25;
      const bump = Math.max(0, 1 - uu * uu) * Math.max(0, 1 - vv * vv);
      const knob = 0.6 * Math.pow(bump, 0.8) * (0.9 + 0.3 * Math.max(0, -vv));
      return ell(th, restRadius(s) + 0.05 + knob, s);
    }, { orient: RADIAL, uvScale: [2.6, 2.5] });
  }

  // --- Sense plates: one bone plate per side between the upper and lower petals, carrying
  // five recessed pore sockets in a slanting row: dark rim, deep wall, glow from the floor.
  const sockets = [];
  for (let k = 0; k < 5; k++) sockets.push({ s: 10.0 + 0.62 * k, th: (86 - 5 * k) * DEG });
  const sockAt = (th, s, R) => {
    let depth = 0;
    let rim = 0;
    let sock = 0;
    for (const c of sockets) {
      const ds = (s - c.s) / 0.42;
      const dl = ((Math.abs(th) - c.th) * R) / 0.17;
      const d = Math.hypot(ds, dl);
      depth = Math.max(depth, 0.22 * (1 - sstep(0.55, 1.0, d)));
      rim = Math.max(rim, 0.06 * Math.exp(-(((d - 1.12) / 0.18) ** 2)));
      sock = Math.max(sock, Math.min(1, Math.max(0, 1.15 - d)));
    }
    return { depth, rim, sock };
  };
  for (const side of [1, -1]) {
    const qs = Math.min(q, 1);
    const nu = Math.round(52 * qs) + 4;
    const nv = Math.round(52 * qs * qs) + 8;
    const fn = (u, v) => {
      const uu = 2 * u - 1;
      const vv = 2 * v - 1;
      const th = side * (90 * DEG + uu * 0.3);
      const s = 11.3 + vv * 2.2;
      const R = restRadius(s);
      const bump = Math.max(0, 1 - uu * uu) * Math.max(0, 1 - vv ** 4);
      const k = sockAt(th, s, R);
      return ell(th, R + 0.05 + 0.5 * Math.pow(bump, 0.6) - k.depth + k.rim, s);
    };
    b.grid(nu, nv, fn, {
      orient: RADIAL,
      uvScale: [3.6, 5],
      emit: (u, v) => {
        const uu = 2 * u - 1;
        const vv = 2 * v - 1;
        const th = side * (90 * DEG + uu * 0.3);
        const s = 11.3 + vv * 2.2;
        return [sockAt(th, s, restRadius(s)).sock, 0];
      },
    });
  }
  return b.build();
}

/**
 * The four-petal beak: outer horn shells (group 0) and folded palate (group 1). Petals are
 * hinged on the diagonals and their seams twist 35 deg along the bud, so the closed beak
 * reads as a spiral bud from every side with no straight mouth line.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 */
export function buildPetalGeometry(preset) {
  const q = { low: 0.6, medium: 0.8, high: 1, ultra: 1.2 }[preset] || 0.8;
  const nu = Math.round(18 * q);
  const nv = Math.round(22 * q);
  // Petals are 4 deg wider than a quarter so neighbours overlap; a small radial shingle tilt
  // (+u edge high, -u edge low) keeps every overlap ordered the same way round the beak, so
  // the closed bud has no see-through gap.
  const half = 47 * DEG;
  const b = new Builder();
  const petals = [45, -45, 135, -135].map((d) => d * DEG);
  const petalAngle = (phi, u, v, k = 1) => phi + PETAL_TWIST * v + (2 * u - 1) * half * k;
  const outerR = (u, v, a, phi) => {
    const uu = 2 * u - 1;
    const roll = 1 - 0.05 * Math.pow(Math.abs(uu), 6);
    return petalRadius(v) * (0.93 + 0.07 * Math.cos((a - phi - PETAL_TWIST * v) * 2.0)) * (1 + 0.022 * uu) * roll;
  };
  const outer = (phi) => (u, v) => {
    const a = petalAngle(phi, u, v);
    const s = PETAL_S0 + (TIP_S - PETAL_S0) * v;
    return ell(a, outerR(u, v, a, phi), s);
  };
  const inner = (phi) => (u, v) => {
    const a = petalAngle(phi, u, v, 0.97);
    // Longitudinal palate folds, shallow near the tip.
    const fold = 0.5 + 0.5 * Math.cos(4 * TAU * u);
    const th = 0.5 * (1 - v) + 0.07 + 0.08 * fold * (1 - v);
    const vi = Math.min(1, v + 0.015);
    const rad = Math.max(0.02, outerR(u, vi, a, phi) - th);
    const s = PETAL_S0 + (TIP_S + 0.3 - PETAL_S0) * v;
    return ell(a, rad, s);
  };
  petals.forEach((phi, i) => {
    const pivot = ell(phi, HINGE_R, HINGE_S);
    const axis = [Math.cos(phi), -Math.sin(phi), 0];
    const hinge = [pivot[0], pivot[1], pivot[2], i];
    const lower = Math.cos(phi) < 0;
    hinge[3] = lower ? (i % 2) + 2 : i % 2;
    b.group(0);
    b.grid(nu, nv, outer(phi), { orient: RADIAL, hinge, axis, uvScale: [6, 12] });
    // Bevelled rims (petal sides): a rounded strip joining outer and inner along u = 0 and 1.
    for (const ue of [0, 1]) {
      b.grid(3, nv, (k, v) => {
        const po = outer(phi)(ue, v);
        const pi = inner(phi)(ue, v);
        const bulge = Math.sin(Math.PI * k) * 0.06;
        const a = petalAngle(phi, ue, v) + (ue ? 1 : -1) * bulge;
        const r = Math.hypot(po[0] / 1.06, po[1] / 0.94) * (1 - k) + Math.hypot(pi[0] / 1.06, pi[1] / 0.94) * k;
        const pe = ell(a, r, po[2] + (pi[2] - po[2]) * k);
        return pe;
      }, { orient: (p) => {
        const a = petalAngle(phi, ue, 0.5);
        return [Math.cos(a) * (ue ? 1 : -1), -Math.sin(a) * (ue ? 1 : -1), 0];
      }, hinge, axis, uvScale: [0.6, 12] });
    }
    b.group(1);
    b.grid(nu, nv, inner(phi), {
      orient: (p) => [-p[0], -p[1], 0],
      hinge,
      axis,
      emit: (u, v) => [0, 0.12 * Math.pow(1 - v, 3) * (0.6 + 0.4 * Math.cos(4 * TAU * u))],
      uvScale: [4, 12],
    });
  });
  return b.build();
}

/** Arc length where the core ends, inside the tail collar. */
export const CORE_END = 155.4;

/**
 * Core tube under the plates (radius R - 0.25 in the shader), with the throat gullet at the
 * hinge and a dark tail cone. position = (theta, radius factor, s).
 */
export function buildCoreGeometry() {
  const radial = 16;
  const rings = SPINE_NODES;
  const pos = [];
  const nor = [];
  const uv = [];
  const emit = [];
  const idx = [];
  const s0 = 8.6;
  const s1 = CORE_END;
  for (let j = 0; j < rings; j++) {
    const s = s0 + ((s1 - s0) * j) / (rings - 1);
    for (let i = 0; i <= radial; i++) {
      const th = (i / radial) * TAU;
      pos.push(th, 1, s);
      nor.push(0, 1, 0);
      uv.push(th * 5.8, s);
      emit.push(1, 0);
    }
  }
  const row = radial + 1;
  for (let j = 0; j < rings - 1; j++) {
    for (let i = 0; i < radial; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  // Throat: a deep gullet behind the petal roots. Its cross-section is four-cusped (lobes on
  // the diagonals follow the petal roots, cusps between them) and twists with depth; only the
  // deepest part glows. emit.y = depth fraction 0..1 (the shader keeps the glow deep).
  {
    const base = pos.length / 3;
    const levels = 8;
    const depthM = 6.5;
    for (let l = 0; l <= levels; l++) {
      const f = 1 - l / levels;
      const depth = depthM * (1 - f * f);
      for (let i = 0; i <= radial; i++) {
        const th = (i / radial) * TAU;
        const tw = th + 0.6 * (1 - f);
        const lobe = 0.6 + 0.4 * Math.pow(Math.abs(Math.sin(2 * tw)), 0.6);
        pos.push(tw, Math.max(f * lobe, 0.001), s0 + depth);
        nor.push(0, -0.5 * f, -1);
        uv.push(th * f * 2, f * 2 + depth);
        emit.push(0, 1 - f);
      }
    }
    for (let l = 0; l < levels; l++) {
      for (let i = 0; i < radial; i++) {
        const a = base + l * row + i;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
  }
  // Tail end: a dark, non-emissive cone closing the core inside the bone collar.
  {
    const base = pos.length / 3;
    const levels = 3;
    for (let l = 0; l <= levels; l++) {
      const f = 1 - l / levels;
      for (let i = 0; i <= radial; i++) {
        const th = (i / radial) * TAU;
        pos.push(th, Math.max(f, 0.001), s1 + 1.6 * (1 - f));
        nor.push(0, 0.6, 1);
        uv.push(th * f * 2, f * 2);
        emit.push(0, 0);
      }
    }
    for (let l = 0; l < levels; l++) {
      for (let i = 0; i < radial; i++) {
        const a = base + l * row + i;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        idx.push(a, c, b, b, c, d);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aEmit', new THREE.Float32BufferAttribute(emit, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Sail spine blade (instanced): 6 radial x 7 rings plus a tip, position = (across, h, chord).
 * @param {ReturnType<typeof sailLayout>} spines
 */
export function buildSpineGeometry(spines) {
  const radial = 6;
  const rings = 7;
  const pos = [];
  const nor = [];
  const uv = [];
  const idx = [];
  for (let j = 0; j < rings; j++) {
    const h = (j / (rings - 1)) * 0.97;
    for (let i = 0; i <= radial; i++) {
      const a = (i / radial) * TAU;
      pos.push(Math.cos(a), h, Math.sin(a));
      nor.push(Math.cos(a), 0, Math.sin(a));
      uv.push((i / radial) * 1.5, h * 7);
    }
  }
  const tip = pos.length / 3;
  pos.push(0, 1, 0.3);
  nor.push(0, 1, 0);
  uv.push(0.75, 7);
  const row = radial + 1;
  for (let j = 0; j < rings - 1; j++) {
    for (let i = 0; i < radial; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  for (let i = 0; i < radial; i++) {
    const a = (rings - 1) * row + i;
    idx.push(a, a + 1, tip);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  const inst = new Float32Array(spines.length * 4);
  const rand = rng(31);
  spines.forEach((sp, i) => {
    inst[i * 4] = sp.s;
    inst[i * 4 + 1] = sp.theta;
    inst[i * 4 + 2] = sp.height * (0.94 + 0.12 * rand());
    inst[i * 4 + 3] = rand();
  });
  geo.setAttribute('aSpine', new THREE.InstancedBufferAttribute(inst, 4));
  geo.instanceCount = spines.length;
  return geo;
}

/** Membrane panel grid (columns, rows) per preset. */
export const MEMBRANE_GRID = { low: [5, 4], medium: [7, 6], high: [9, 8], ultra: [9, 8] };

/**
 * Membranes: one 9 x 8 panel between each consecutive pair of spines in a row.
 * @param {ReturnType<typeof membraneLayout>} panels
 * @param {Float32Array} spineInst  aSpine array from buildSpineGeometry (for matching heights)
 * @param {ReturnType<typeof sailLayout>} spines
 * @param {number} [NA] columns per panel @param {number} [NB] rows per panel
 */
export function buildMembraneGeometry(panels, spineInst, spines, NA = 9, NB = 8) {
  const pos = [];
  const mem = [];
  const memH = [];
  const idx = [];
  const heightOf = (sp) => spineInst[spines.indexOf(sp) * 4 + 2];
  panels.forEach((p, k) => {
    const base = pos.length / 3;
    const side = p.a.theta > 0 ? 1 : -1;
    for (let j = 0; j < NB; j++) {
      for (let i = 0; i < NA; i++) {
        pos.push(i / (NA - 1), j / (NB - 1), 0);
        mem.push(p.a.s, p.b.s, p.a.theta, side);
        memH.push(heightOf(p.a), heightOf(p.b), (k * 0.618) % 1);
      }
    }
    for (let j = 0; j < NB - 1; j++) {
      for (let i = 0; i < NA - 1; i++) {
        const a = base + j * NA + i;
        const b = a + 1;
        const c = a + NA;
        const d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length), 3));
  geo.setAttribute('aMem', new THREE.Float32BufferAttribute(mem, 4));
  geo.setAttribute('aMemH', new THREE.Float32BufferAttribute(memH, 3));
  geo.setIndex(idx);
  return geo;
}

/**
 * Plate InstancedBufferGeometry for a preset.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @param {ReturnType<typeof plateLayout>} layout
 */
function buildPlates(preset, layout) {
  const src = buildPlateGeometry(preset);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', src.getAttribute('position'));
  geo.setAttribute('normal', src.getAttribute('normal'));
  geo.setIndex(src.getIndex());
  geo.setAttribute('aRing', new THREE.InstancedBufferAttribute(layout.aRing, 1));
  geo.setAttribute('aTheta', new THREE.InstancedBufferAttribute(layout.aTheta, 1));
  geo.setAttribute('aDim', new THREE.InstancedBufferAttribute(layout.aDim, 4));
  geo.setAttribute('aVar', new THREE.InstancedBufferAttribute(layout.aVar, 3));
  geo.instanceCount = layout.count;
  return geo;
}

/**
 * Create the Waker mesh group. Not added to the scene until `writeSpine` has run once.
 * @param {import('../main.js').Ctx} ctx
 * @param {import('./wormMaterial.js').WakerMaterials} mats  from createWormMaterial
 * @returns {WakerMesh}
 */
export function createWormMesh(ctx, mats) {
  let preset = presetOf(ctx.quality);
  const group = new THREE.Group();
  group.name = 'waker';
  group.visible = false;

  const layout = plateLayout();
  const spines = sailLayout();
  const panels = membraneLayout(spines);
  let platesGeo = buildPlates(preset, layout);
  const platesLow = buildPlates('low', layout);
  const spineGeo = buildSpineGeometry(spines);
  const spineInst = spineGeo.getAttribute('aSpine').array;
  const geos = {
    core: buildCoreGeometry(),
    bone: buildBoneGeometry(preset),
    petals: buildPetalGeometry(preset),
    spines: spineGeo,
    membranes: buildMembraneGeometry(panels, spineInst, spines, ...MEMBRANE_GRID[preset]),
    membranesLow: buildMembraneGeometry(panels, spineInst, spines, 5, 4),
  };

  const make = (geo, m, name, castShadow = true) => {
    const mesh = new THREE.Mesh(geo, m.material);
    mesh.customDepthMaterial = m.depth;
    mesh.frustumCulled = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.name = `waker-${name}`;
    group.add(mesh);
    return mesh;
  };
  const plates = make(platesGeo, mats.plate, 'plates');
  const core = make(geos.core, mats.core, 'core', false);
  const bone = make(geos.bone, mats.bone, 'bone');
  const petals = make(geos.petals, mats.horn, 'petals');
  petals.material = [mats.horn.material, mats.palate.material];
  make(geos.spines, mats.spine, 'spines');
  const membranes = make(geos.membranes, mats.membrane, 'membranes');

  // Shadow proxies (spec 2.4 / 10): Low plate and coarse membrane geometry that only the sun's
  // shadow camera sees (layer SHADOW_LAYER). Used at Low and Medium and in the far LOD.
  const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const proxy = (geo, m, name) => {
    const mesh = new THREE.Mesh(geo, proxyMat);
    mesh.customDepthMaterial = m.depth;
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    mesh.layers.set(SHADOW_LAYER);
    mesh.name = `waker-${name}-shadow`;
    group.add(mesh);
    return mesh;
  };
  const platesProxy = proxy(platesLow, mats.plate, 'plates');
  const membranesProxy = proxy(geos.membranesLow, mats.membrane, 'membranes');

  const u = mats.uniforms;
  const throatBase = u.uThroat.value.clone();
  const data = mats.spineData;
  const ROW = SPINE_NODES * 4;
  let added = false;
  let far = false;
  const tmp = new THREE.Vector3();

  /** Decide which meshes draw and which cast, from the preset and the distance LOD. */
  function applyLod() {
    const cheapShadow = far || preset === 'low' || preset === 'medium';
    plates.geometry = far ? platesLow : platesGeo;
    plates.castShadow = !cheapShadow;
    platesProxy.visible = cheapShadow;
    membranes.castShadow = !cheapShadow;
    membranesProxy.visible = cheapShadow && !far && preset !== 'low';
  }
  applyLod();

  // Quality changes rebuild every resolution-dependent part, not only the plates.
  const offQuality = ctx.events.on('quality:change', () => {
    const p = presetOf(ctx.quality);
    if (p === preset) return;
    preset = p;
    const next = buildPlates(p, layout);
    platesGeo.dispose();
    platesGeo = next;
    const nb = buildBoneGeometry(p);
    const np = buildPetalGeometry(p);
    const nm = buildMembraneGeometry(panels, spineInst, spines, ...MEMBRANE_GRID[p]);
    membranes.geometry = nm;
    geos.membranes.dispose();
    geos.membranes = nm;
    bone.geometry = nb;
    petals.geometry = np;
    geos.bone.dispose();
    geos.petals.dispose();
    geos.bone = nb;
    geos.petals = np;
    applyLod();
  });

  // Scratch for the sand-line lift.
  const rgt = { x: 0, z: 0 };

  return {
    object3d: group,
    uniforms: u,
    spineTexture: mats.spineTexture,
    counts: { plates: layout.count, spines: spines.length, membranes: panels.length },
    /**
     * Upload the spine (WP1 2.1 layout, world space as produced by the simulation) and move
     * the group to the head. Rows: 0 = position + radius, 1 = forward + sandY, 2 = up +
     * emergence. Positions and sandY are stored relative to the head. The stored sandY
     * includes the current wake lift at the flank (`wakeHeightAt`), so the damp band and
     * contact darkening sit on the sand the player actually sees.
     * @param {Float32Array} spine  91 * 4 * 3 floats, world space
     * @param {number} hx @param {number} hy @param {number} hz  head position
     */
    writeSpine(spine, hx, hy, hz) {
      for (let i = 0; i < SPINE_NODES; i++) {
        const o = i * 4;
        data[o] = spine[o] - hx;
        data[o + 1] = spine[o + 1] - hy;
        data[o + 2] = spine[o + 2] - hz;
        data[o + 3] = spine[o + 3];
        data[ROW + o] = spine[ROW + o];
        data[ROW + o + 1] = spine[ROW + o + 1];
        data[ROW + o + 2] = spine[ROW + o + 2];
        data[ROW + o + 3] = spine[ROW + o + 3] + flankLift(spine, i, rgt) - hy;
        data[2 * ROW + o] = spine[2 * ROW + o];
        data[2 * ROW + o + 1] = spine[2 * ROW + o + 1];
        data[2 * ROW + o + 2] = spine[2 * ROW + o + 2];
        data[2 * ROW + o + 3] = spine[2 * ROW + o + 3];
      }
      mats.spineTexture.needsUpdate = true;
      group.position.set(hx, hy, hz);
      if (!added) {
        ctx.scene.add(group);
        added = true;
      }
    },
    /** @param {boolean} v */
    setVisible(v) {
      group.visible = v;
    },
    /**
     * Per-frame: time, sun and sky, throat glow from the jaw, far plate LOD, shadow layer.
     * @param {number} _dt @param {number} t
     */
    update(_dt, t) {
      u.uTime.value = t % 1000;
      const w = ctx.world;
      if (w.sunDir) u.uSunDirW.value.copy(w.sunDir);
      if (w.sunColor) u.uSunColW.value.copy(w.sunColor);
      const sky = ctx.systems?.world?.sky;
      if (sky?.hemi) u.uSkyColW.value.copy(sky.hemi.color).multiplyScalar(sky.hemi.intensity);
      // Let the sun's shadow camera see the proxies (layer 0 stays enabled).
      if (sky?.sun?.shadow) sky.sun.shadow.camera.layers.enable(SHADOW_LAYER);
      u.uThroat.value.copy(throatBase).multiplyScalar(Math.max(0, u.uJaw.value));
      const dist = tmp.copy(group.position).distanceTo(ctx.camera.position);
      const wantFar = dist > 400;
      if (wantFar !== far) {
        far = wantFar;
        applyLod();
      }
    },
    dispose() {
      offQuality();
      if (added) ctx.scene.remove(group);
      platesGeo.dispose();
      platesLow.dispose();
      proxyMat.dispose();
      for (const g of Object.values(geos)) g.dispose();
    },
  };
}

/**
 * Wake lift of the sand at a node's flanks (mean of both sides), metres.
 * @param {Float32Array} spine  world-space spine
 * @param {number} i node
 * @param {{x: number, z: number}} out scratch
 */
function flankLift(spine, i, out) {
  const ROW = SPINE_NODES * 4;
  const o = i * 4;
  const fx = spine[ROW + o];
  const fy = spine[ROW + o + 1];
  const fz = spine[ROW + o + 2];
  const ux = spine[2 * ROW + o];
  const uy = spine[2 * ROW + o + 1];
  const uz = spine[2 * ROW + o + 2];
  // r = cross(f, up), horizontal part only.
  let rx = fy * uz - fz * uy;
  let rz = fx * uy - fy * ux;
  const l = Math.hypot(rx, rz) || 1;
  out.x = rx / l;
  out.z = rz / l;
  const R = spine[o + 3];
  const hw = sandLineHalfWidth(R, spine[ROW + o + 3] - spine[o + 1]) || 1.06 * R;
  const x = spine[o];
  const z = spine[o + 2];
  return 0.5 * (wakeHeightAt(x + out.x * hw, z + out.z * hw) + wakeHeightAt(x - out.x * hw, z - out.z * hw));
}

/**
 * @typedef {Object} WakerMesh
 * @property {THREE.Group} object3d
 * @property {Record<string, {value: any}>} uniforms  shared rig and material uniforms
 * @property {THREE.DataTexture} spineTexture
 * @property {{plates: number, spines: number, membranes: number}} counts
 * @property {(spine: Float32Array, hx: number, hy: number, hz: number) => void} writeSpine
 * @property {(v: boolean) => void} setVisible
 * @property {(dt: number, t: number) => void} update
 * @property {() => void} dispose
 */
