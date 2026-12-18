/**
 * Waker geometry (docs/specs/waker-worm-design.md): a great ringed worm. A tube of irregular
 * annular rings 3 to 4.5 m long (ring size never scales with the body: it is the scale cue),
 * a blunt domed head closed by four thick lips that meet in a cross seam and peel back into
 * four broad lobes around a 46 m mouth full of thick curved teeth in spiral rows, a dark ribbed
 * gullet, a blunt tail, and the Caller's rope-and-strap rig cinched into one ring groove at
 * the saddle.
 * Nothing projects beyond the ringed tube.
 *
 * Everything is authored in spine space and bent on the GPU by `tSpine`; the CPU only writes
 * that texture (`writeSpine`), moves the group to the head and picks the level of detail of
 * each body chunk.
 *
 * Level of detail along the body: the rings are split into chunks of CHUNK_RINGS. Each chunk
 * has three tiers:
 * - near: the full ring relief in the geometry (12 rows per ring), the rider's and walker's view;
 * - mid:  4 rows per ring (the groove notch only), shading and parallax do the relief;
 * - far:  2 rows per ring, ring banding by shading only (the 1 km view).
 * The shadow is cast by one merged far-tier proxy on SHADOW_LAYER.
 *
 * Pure layout helpers (`ringLayout`, `ringOffset`, `buildBodyGeometry`, `buildLipGeometry`,
 * ...) are exported for tests.
 * @module worm/wormMesh
 */
import * as THREE from 'three';
import { SPINE_NODES, presetOf, MOUTH_DEAD, RING_PROFILE, GULLET_RIB_M, GAPE, gapeAt } from './wormMaterial.js';
import { wakeHeightAt, sandLineHalfWidth } from './wormFx.js';
import { bodyRadius, WORM } from './wormSim.js';

const TAU = Math.PI * 2;
/** Render layer seen only by the sun shadow camera (shadow proxies). */
export const SHADOW_LAYER = 7;

/** smooth(x) = x*x*(3-2x) on [0, 1]. */
function smooth(x) {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
}
function smoothstep(a, b, x) {
  return smooth((x - a) / (b - a));
}
const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Rest radius profile: the simulation's `bodyRadius`, one source of truth.
 * @type {(s: number) => number} s = arc distance behind the snout, metres
 */
export const restRadius = bodyRadius;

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

// ---------------------------------------------------------------------------------------
// Rings
// ---------------------------------------------------------------------------------------

/**
 * Ring design numbers (design 2, Body). Lengths in metres; they never scale with the body.
 * BULGE: rise of the band crown over the groove lip; DEPTH: groove depth below the lip;
 * HALF_W: groove half-width (grooves 0.3 to 0.6 m wide); WAVER: groove-line waver amplitude.
 */
export const RING = Object.freeze({
  LEN: 3.75,
  VAR: 0.2,
  MIN: 3,
  MAX: 4.5,
  TIP_LEN: 1.5,
  TAIL_LEN: 2.2,
  BULGE: [0.3, 0.5],
  DEPTH: [0.5, 0.9],
  HALF_W: [0.15, 0.3],
  WAVER: 0.3,
});
/** Band profile exponent: a low, flat-topped band with rolled shoulders (not a tyre). */
export const RING_FLAT = RING_PROFILE;
/** Arc distance of the lip root ring (the first groove): the lips grow forward from here. */
export const LIP_ROOT_S = 4;
/** Length of the blunt rounded tail cap beyond WORM.LENGTH, metres. */
export const TAIL_CAP_LEN = 3.2;
/** Arc length where the ringed tube ends (the tail cap follows). Legacy name. */
export const CORE_END = WORM.LENGTH;

/** Nominal ring length at arc s: 3.75 m on the trunk, tightening toward the tip and the tail. */
export function nominalRingLength(s) {
  const head = smoothstep(LIP_ROOT_S, 34, s);
  const tail = smoothstep(WORM.LENGTH - 45, WORM.LENGTH, s);
  return RING.TIP_LEN + (RING.LEN - RING.TIP_LEN) * head + (RING.TAIL_LEN - RING.LEN) * tail;
}

/**
 * @typedef {Object} Groove
 * @property {number} s   arc position of the groove centre on the dorsal line
 * @property {number} k   size factor (1 on the trunk, smaller where rings tighten)
 * @property {number} b   band bulge at this groove
 * @property {number} d   groove depth
 * @property {number} gw  groove half-width
 * @property {number} wa  waver amplitude
 * @property {number} wp1 @property {number} wp2 waver phases
 * @property {number} wm  waver order
 * @property {number} seed
 */

/**
 * Irregular ring layout from the lip root to the tail: groove centres and their shapes.
 * Ring i runs from grooves[i] to grooves[i + 1]; the last ring runs to WORM.LENGTH.
 * @param {number} [seed]
 * @returns {{ grooves: Groove[], count: number, end: number }}
 */
export function ringLayout(seed = 11) {
  const rand = rng(seed);
  /** @type {Groove[]} */
  const grooves = [];
  let s = LIP_ROOT_S;
  for (;;) {
    const nom = nominalRingLength(s);
    const k = Math.min(1, nom / RING.LEN);
    const first = grooves.length === 0;
    grooves.push({
      s,
      k,
      b: lerp(RING.BULGE[0], RING.BULGE[1], rand()) * k,
      d: lerp(RING.DEPTH[0], RING.DEPTH[1], rand()) * k,
      gw: lerp(RING.HALF_W[0], RING.HALF_W[1], rand()) * Math.max(0.5, k),
      wa: first ? 0 : RING.WAVER * k * (0.35 + 0.65 * rand()),
      wp1: rand() * TAU,
      wp2: rand() * TAU,
      wm: 1 + Math.floor(rand() * 3),
      seed: rand(),
    });
    let L = nom * (1 + RING.VAR * (2 * rand() - 1));
    if (k >= 1) L = Math.min(RING.MAX, Math.max(RING.MIN, L));
    if (s + L > WORM.LENGTH - 0.45 * nominalRingLength(s + L)) break;
    s += L;
  }
  return { grooves, count: grooves.length, end: WORM.LENGTH };
}

/** Length of ring i (the last ring is mirrored: its crown sits at WORM.LENGTH). */
export function ringLength(R, i) {
  const g = R.grooves;
  return i + 1 < g.length ? g[i + 1].s - g[i].s : 2 * (R.end - g[i].s);
}

/**
 * Groove-line waver at angle theta (metres along the body).
 * @param {Groove} g @param {number} th
 */
export function grooveWaver(g, th) {
  return g.wa * (0.7 * Math.sin(g.wm * th + g.wp1) + 0.3 * Math.sin((g.wm + 3) * th + g.wp2));
}

/**
 * Relief below the crown (metres, <= 0) at distance x into ring i: a low convex band between
 * narrow grooves. The band level at each groove belongs to that groove, so neighbouring
 * rings meet without a step.
 * @param {ReturnType<typeof ringLayout>} R
 * @param {number} i ring
 * @param {number} x metres from groove i (0..ringLength)
 */
export function ringOffset(R, i, x) {
  const g0 = R.grooves[i];
  const g1 = R.grooves[i + 1];
  const L = ringLength(R, i);
  const f = Math.min(1, Math.max(0, x / L));
  const b = g1 ? lerp(g0.b, g1.b, f) : g0.b;
  const xm = Math.min(x, L - x);
  const band = -b * (1 - Math.pow(Math.max(1e-4, Math.sin((Math.PI * xm) / L)), RING_FLAT));
  const ga = g0.d * (1 - smoothstep(0, g0.gw, x));
  const gb = g1 ? g1.d * (1 - smoothstep(0, g1.gw, L - x)) : 0;
  return band - ga - gb;
}

/**
 * Ring index containing arc s (dorsal line, ignoring waver).
 * @param {ReturnType<typeof ringLayout>} R
 * @param {number} s
 */
export function ringAt(R, s) {
  const g = R.grooves;
  let lo = 0;
  let hi = g.length - 1;
  if (s <= g[0].s) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g[mid].s <= s) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Relief at arc s on the dorsal line (metres below the crown). */
export function surfaceOffset(R, s) {
  const i = ringAt(R, s);
  return ringOffset(R, i, Math.max(0, s - R.grooves[i].s));
}

/** Dorsal surface height above the spine centre at arc s, at rest (legacy name). */
export function spineHeight(s, R = DEFAULT_RINGS) {
  return 0.94 * (restRadius(s) + surfaceOffset(R, s));
}

const DEFAULT_RINGS = ringLayout();

/**
 * Legacy name for the ring layout (the plates are gone; their rings are now the worm's).
 * first/last: arc range of the groove centres; rings: ring count; pitch: mean trunk ring length.
 */
export const PLATE_RINGS = Object.freeze({
  first: DEFAULT_RINGS.grooves[0].s,
  last: DEFAULT_RINGS.grooves[DEFAULT_RINGS.count - 1].s,
  rings: DEFAULT_RINGS.count,
  pitch: RING.LEN,
});

/** Rings per body chunk (level of detail is chosen per chunk). */
export const CHUNK_RINGS = 16;

/** Row positions within a ring per tier, as functions of (L, gw0, gw1). */
const TIER_ROWS = {
  near: (L, a, b) => [0, 0.5 * a, a, 2 * a, 0.1 * L, 0.22 * L, 0.5 * L, 0.78 * L, 0.9 * L, L - 2 * b, L - b, L - 0.5 * b],
  mid: (L, a, b) => [0, 1.2 * a, 0.5 * L, L - 1.2 * b],
  far: (L) => [0, 0.5 * L],
};
/** Radial segments per tier and preset. */
export const RADIAL = {
  near: { low: 32, medium: 48, high: 64, ultra: 80 },
  mid: { low: 20, medium: 28, high: 36, ultra: 44 },
  far: { low: 14, medium: 16, high: 20, ultra: 24 },
};
/** Tier switch distances (metres from the camera to the nearest point of a chunk). */
export const LOD_DIST = {
  near: { low: 35, medium: 70, high: 110, ultra: 160 },
  mid: 520,
};

/**
 * Build one chunk of the ringed body at a tier.
 * position = (theta, relief offset m, s), normal = local (around, radial, along),
 * aRing = (ring coordinate, relief-in-geometry, ring length, radius factor),
 * aGroove = (half-width, bulge, depth, seed) of the nearest groove.
 * @param {ReturnType<typeof ringLayout>} R
 * @param {number} r0 first ring @param {number} r1 one past the last ring
 * @param {'near'|'mid'|'far'} tier
 * @param {number} radial
 * @param {{inset?: number, cap?: boolean, flangeFront?: boolean}} [o]
 */
export function buildBodyGeometry(R, r0, r1, tier, radial, o = {}) {
  const inset = o.inset ?? 0;
  const near = tier === 'near';
  const pos = [];
  const nor = [];
  const ring = [];
  const grv = [];
  const rows = [];
  const n = R.count;
  // Rows: [ring index, x, offset scale] with the closing groove of the next ring at the end.
  for (let i = r0; i < r1; i++) {
    const L = ringLength(R, i);
    const g0 = R.grooves[i];
    const g1 = R.grooves[i + 1];
    const xs = TIER_ROWS[tier](L, g0.gw, g1 ? g1.gw : g0.gw).filter((x, k, a) => (k === 0 || x > a[k - 1] + 1e-3) && x < (g1 ? L - 1e-3 : L / 2 + 1e-3));
    if (!g1 && xs[xs.length - 1] < L / 2 - 1e-3) xs.push(L / 2);
    for (const x of xs) rows.push([i, x]);
  }
  if (r1 < n) rows.push([r1, 0]);
  const off = (i, x) => {
    const o0 = ringOffset(R, i, x);
    if (tier === 'far') {
      // Gentle undulation only: shading carries the rings at a distance.
      return x < 1e-3 ? -0.4 * (R.grooves[i].b + R.grooves[i].d) : 0;
    }
    return o0;
  };
  const sOf = (i, x, th) => {
    const g0 = R.grooves[i];
    const g1 = R.grooves[i + 1];
    const L = ringLength(R, i);
    const f = Math.min(1, x / L);
    return g0.s + x + (1 - f) * grooveWaver(g0, th) + (g1 ? f * grooveWaver(g1, th) : 0);
  };
  const addRow = (i, x, extraOff, nAlong, radFactor = 1, sOverride = null) => {
    const L = ringLength(R, i);
    const g0 = R.grooves[i];
    const g1 = R.grooves[i + 1];
    const nearest = g1 && x > L / 2 ? g1 : g0;
    const o0 = off(i, x) + extraOff - inset;
    for (let j = 0; j <= radial; j++) {
      const th = -Math.PI + (j / radial) * TAU;
      const s = sOverride ?? sOf(i, x, th);
      let ny = 1;
      let nz = 0;
      if (nAlong !== null) {
        ny = nAlong[0];
        nz = nAlong[1];
      } else {
        // Radial profile slope: rest radius, plus the relief where the geometry carries it.
        const e = 0.02;
        const dR = (restRadius(s + e) - restRadius(s - e)) / (2 * e);
        let dO = 0;
        if (near) {
          const xa = Math.max(0, x - e);
          const xb = Math.min(L, x + e);
          dO = (ringOffset(R, i, xb) - ringOffset(R, i, xa)) / Math.max(1e-6, xb - xa);
        }
        nz = -(dR + dO);
        const l = Math.hypot(1, nz);
        ny = 1 / l;
        nz /= l;
      }
      pos.push(th, o0, s);
      nor.push(0, ny, nz);
      ring.push(i + x / L, near ? 1 : 0, L, radFactor);
      grv.push(nearest.gw, nearest.b, nearest.d, nearest.seed);
    }
  };
  const FLANGE = 0.7;
  let rowCount = 0;
  const flange = (i, x, dir) => {
    addRow(i, x, -FLANGE, [0.2, dir]);
    rowCount++;
  };
  if (o.flangeFront !== false && rows.length) flange(rows[0][0], rows[0][1], -1);
  const firstRow = rowCount;
  for (const [i, x] of rows) {
    addRow(i, x, 0, null);
    rowCount++;
  }
  const lastBodyRow = rowCount - 1;
  if (o.cap) {
    // Blunt rounded tail tip.
    const iL = n - 1;
    const xL = ringLength(R, iL) / 2;
    const steps = 5;
    for (let k = 1; k <= steps; k++) {
      const a = (k / steps) * (Math.PI / 2);
      const C = TAIL_CAP_LEN;
      const Rr = restRadius(R.end);
      const nyc = C * Math.cos(a);
      const nzc = Rr * Math.sin(a);
      const l = Math.hypot(nyc, nzc) || 1;
      addRow(iL, xL, 0, [nyc / l, nzc / l], Math.max(1e-3, Math.cos(a)), R.end + C * Math.sin(a));
      rowCount++;
    }
  } else if (rows.length) {
    const [i, x] = rows[rows.length - 1];
    flange(i, x, 1);
  }
  const idx = [];
  const W = radial + 1;
  // Rows run toward +s (or inward, for the flanges): (p, q, p + 1) faces away from the axis
  // on the tube, toward the head on the front flange and toward the tail on the back one.
  const quadRows = (a, b) => {
    for (let j = 0; j < radial; j++) {
      const p = a * W + j;
      const q = b * W + j;
      idx.push(p, q, p + 1, p + 1, q, q + 1);
    }
  };
  if (firstRow > 0) quadRows(0, firstRow);
  for (let r = firstRow; r < rowCount - 1; r++) {
    if (!o.cap && r === lastBodyRow) break;
    quadRows(r, r + 1);
  }
  if (!o.cap && rowCount - 1 > lastBodyRow) quadRows(lastBodyRow, rowCount - 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('aRing', new THREE.Float32BufferAttribute(ring, 4));
  geo.setAttribute('aGroove', new THREE.Float32BufferAttribute(grv, 4));
  geo.setIndex(idx);
  return geo;
}

// ---------------------------------------------------------------------------------------
// Head: four lips, teeth, gullet
// ---------------------------------------------------------------------------------------

/** Lip shape numbers (design 2, Head). */
export const LIP = Object.freeze({
  /** Open lip-rim radius at a lobe's centre: the mouth opens to about 46 m across. */
  OPEN_R: 23,
  /** Rim reach at the mouth corners relative to a lobe's centre (open and half poses). */
  CORNER_K: 0.8,
  /** Open pose: each lobe narrows toward its rim by this share of its sector (the notches). */
  NOTCH: [0, 0.04, 0.1],
  /** Closed cross seam: arm length as a fraction of the root radius. */
  SEAM_K: 0.72,
  /** Lip thickness at the root and at the rim, metres. */
  T_ROOT: 3.2,
  T_RIM: 1.7,
  /** Turn of the lip centre line, radians, for the closed, half and open key poses. */
  TURN: [-Math.PI / 2, 0.4, 1.0],
  /** Half pose: lip length at a lobe's centre, metres. */
  HALF_LEN: 16,
});
/** Root radius of the closed lips: the floor of the first groove. */
export const LIP_ROOT_R = restRadius(LIP_ROOT_S) - DEFAULT_RINGS.grooves[0].b - DEFAULT_RINGS.grooves[0].d;
/**
 * Root radius of the lips for a key pose: the head distends as the mouth opens (GAPE), so
 * the lips' root follows the first groove's floor outward.
 * @param {0|1|2} key
 */
export function lipRootRadius(key) {
  return LIP_ROOT_R + restRadius(LIP_ROOT_S) * (GAPE.K[key] - 1);
}
/** Mouth-open amount (uJaw) of each key pose. */
export const KEY_JAW = [MOUTH_DEAD, MOUTH_DEAD + 0.5 * (1 - MOUTH_DEAD), 1];
/** Arc position where the gullet ends in the dark. */
export const GULLET_END = 40;
export { MOUTH_DEAD };

/**
 * Point on lip `li` (0 top, 1 right, 2 bottom, 3 left) at across `a` (-1..1, +-1 = the mouth
 * corners) and `v` (0 root .. 1 rim) for key pose `key` (0 closed, 1 half, 2 open).
 * Closed, the four lips curl in to a cross seam; open, they peel back and outward into four
 * broad lobes around a funnel 46 m across, on a head that has distended to the body's width.
 * Returns the hide (outer) surface point in spine space and the analytic outward hint.
 * @param {number} li @param {number} a @param {number} v @param {0|1|2} key
 * @returns {{p: number[], hint: number[], phi: number}}
 */
export function lipPoint(li, a, v, key) {
  const R0 = lipRootRadius(key);
  const phiK = (li * Math.PI) / 2;
  const notch = 1 - LIP.NOTCH[key] * smoothstep(0.3, 1, v);
  const phi = phiK + ((a * Math.PI) / 4) * notch;
  const lobe = 1 - (1 - LIP.CORNER_K) * Math.pow(Math.abs(a), 1.6);
  let A;
  let Ln;
  let snap = 0;
  if (key === 0) {
    const rimR = LIP.SEAM_K * R0 * Math.abs(a);
    const ae = Math.acos(Math.min(1, rimR / R0));
    A = -Math.max(1e-3, ae);
    Ln = R0 * Math.abs(A);
    snap = smoothstep(0.2, 1, v);
  } else if (key === 1) {
    A = LIP.TURN[1];
    Ln = LIP.HALF_LEN * (0.55 + 0.45 * lobe);
    snap = 0.12 * smoothstep(0.3, 1, v);
  } else {
    A = LIP.TURN[2];
    const rimTarget = R0 + (LIP.OPEN_R - R0) * lobe;
    const kappa = (1 - Math.cos(A)) / (rimTarget - R0);
    Ln = A / kappa;
  }
  const al = A * v;
  const kap = A / Ln;
  let r = R0 + (1 - Math.cos(al)) / kap;
  let s = LIP_ROOT_S - Math.sin(al) / kap;
  const seamAz = phiK + Math.sign(a) * (Math.PI / 4);
  const psi = phi + (seamAz - phi) * snap;
  // Closed: each lip bulges forward at its centre, the seam sinks; radial wrinkles everywhere.
  if (key === 0) {
    s -= 1.1 * (1 - a * a) * Math.sin(Math.PI * v);
    s += 0.5 * smoothstep(0.6, 1, Math.abs(a)) * Math.sin(Math.PI * v);
  }
  // Wrinkles: even in `a` (or zero at the corners), so neighbouring lips meet without a step.
  r += 0.12 * Math.cos(a * 9) * v;
  if (key === 2) r += (0.45 * Math.cos(a * 6.3) + 0.4 * Math.sin(li * 1.7 + a * 3) * (1 - a * a)) * v * v;
  r = Math.max(0, r);
  const p = [Math.sin(psi) * r * 1.06, Math.cos(psi) * r * 0.94, s];
  const hint = [Math.sin(psi) * Math.cos(al), Math.cos(psi) * Math.cos(al), Math.sin(al)];
  return { p, hint, phi };
}

/** Lip thickness at v for a key pose (thinner while closed, so the seam stays tight). */
export function lipThick(v, key) {
  return lerp(LIP.T_ROOT, LIP.T_RIM, v) * (key === 0 ? 0.55 : 1);
}

/** Hide-side unit normal of a lip by finite differences, oriented by the analytic hint. */
export function lipFrame(li, a, v, key) {
  const e = 1e-3;
  const P = lipPoint(li, a, v, key);
  const pa1 = lipPoint(li, Math.min(1, a + e), v, key).p;
  const pa0 = lipPoint(li, Math.max(-1, a - e), v, key).p;
  const pv1 = lipPoint(li, a, Math.min(1, v + e), key).p;
  const pv0 = lipPoint(li, a, Math.max(0, v - e), key).p;
  const da = [pa1[0] - pa0[0], pa1[1] - pa0[1], pa1[2] - pa0[2]];
  const dv = [pv1[0] - pv0[0], pv1[1] - pv0[1], pv1[2] - pv0[2]];
  let n = [da[1] * dv[2] - da[2] * dv[1], da[2] * dv[0] - da[0] * dv[2], da[0] * dv[1] - da[1] * dv[0]];
  let l = Math.hypot(n[0], n[1], n[2]);
  if (l < 1e-9) n = P.hint;
  else n = [n[0] / l, n[1] / l, n[2] / l];
  if (n[0] * P.hint[0] + n[1] * P.hint[1] + n[2] * P.hint[2] < 0) n = [-n[0], -n[1], -n[2]];
  const tl = Math.hypot(dv[0], dv[1], dv[2]) || 1;
  // Metres per unit of v (lip length here) and per unit of a (half the lobe's width here).
  const lenV = tl / (Math.min(1, v + e) - Math.max(0, v - e));
  const lenA = Math.hypot(da[0], da[1], da[2]) / (Math.min(1, a + e) - Math.max(-1, a - e));
  return { p: P.p, n, tv: [dv[0] / tl, dv[1] / tl, dv[2] / tl], phi: P.phi, lenV, lenA };
}

/** Lip grid resolution per preset (across, root-to-rim, rim rows). */
export const LIP_GRID = { low: [8, 8, 3], medium: [12, 12, 4], high: [16, 16, 5], ultra: [20, 20, 6] };

/**
 * The four lips with their three key poses: hide face, flesh face and a rounded rim.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 */
export function buildLipGeometry(preset) {
  const [na, nv, nr] = LIP_GRID[preset] || LIP_GRID.medium;
  const P = [[], [], []];
  const N = [[], [], []];
  const lipA = [];
  const uv = [];
  const idx = [];
  let count = 0;
  const grid = (cols, rows, fn, flip) => {
    const base = count;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const out = fn(i / (cols - 1), j / (rows - 1));
        for (let k = 0; k < 3; k++) {
          P[k].push(...out.p[k]);
          N[k].push(...out.n[k]);
        }
        lipA.push(...out.lip);
        uv.push(...out.uv);
        count++;
      }
    }
    if (flip === 'auto') {
      // Wind the faces to agree with the stored normals of the open pose (majority vote).
      let vote = 0;
      const Q = P[2];
      const M = N[2];
      for (let j = 0; j < rows - 1; j++) {
        for (let i = 0; i < cols - 1; i++) {
          const a = (base + j * cols + i) * 3;
          const b = a + 3;
          const c = a + cols * 3;
          const e1 = [Q[b] - Q[a], Q[b + 1] - Q[a + 1], Q[b + 2] - Q[a + 2]];
          const e2 = [Q[c] - Q[a], Q[c + 1] - Q[a + 1], Q[c + 2] - Q[a + 2]];
          // Normal of (a, b, c).
          const fn = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
          vote += Math.sign(fn[0] * M[a] + fn[1] * M[a + 1] + fn[2] * M[a + 2]);
        }
      }
      flip = vote > 0;
    }
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = base + j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (flip) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
  };
  for (let li = 0; li < 4; li++) {
    const frames = (a, v) => [0, 1, 2].map((k) => lipFrame(li, a, v, /** @type {0|1|2} */ (k)));
    const dorsal = (phi) => 0.5 + 0.5 * Math.cos(phi);
    // Hide face.
    const hide = (u, v) => {
      const a = 2 * u - 1;
      const F = frames(a, v);
      return { p: F.map((f) => f.p), n: F.map((f) => f.n), lip: [dorsal(F[0].phi), 0, v, a], uv: [a * 7, v * 15] };
    };
    // Flesh face (inside).
    const flesh = (u, v) => {
      const a = 2 * u - 1;
      const F = frames(a, v);
      return {
        p: F.map((f, k) => {
          const T = lipThick(v, k);
          return [f.p[0] - f.n[0] * T, f.p[1] - f.n[1] * T, f.p[2] - f.n[2] * T];
        }),
        n: F.map((f) => [-f.n[0], -f.n[1], -f.n[2]]),
        lip: [dorsal(F[0].phi), 1, v, a],
        uv: [a * 7, v * 15],
      };
    };
    // Rounded rim joining the two faces.
    const rim = (u, b) => {
      const a = 2 * u - 1;
      const F = frames(a, 1);
      const beta = b * Math.PI;
      const pts = [];
      const nrm = [];
      F.forEach((f, k) => {
        const T = lipThick(1, k);
        const c = [f.p[0] - (f.n[0] * T) / 2, f.p[1] - (f.n[1] * T) / 2, f.p[2] - (f.n[2] * T) / 2];
        const d = [f.n[0] * Math.cos(beta) + f.tv[0] * Math.sin(beta), f.n[1] * Math.cos(beta) + f.tv[1] * Math.sin(beta), f.n[2] * Math.cos(beta) + f.tv[2] * Math.sin(beta)];
        pts.push([c[0] + (d[0] * T) / 2, c[1] + (d[1] * T) / 2, c[2] + (d[2] * T) / 2]);
        nrm.push(d);
      });
      return { p: pts, n: nrm, lip: [dorsal(F[0].phi), b, 1, a], uv: [a * 7, 15 + b * 2] };
    };
    // Side walls closing each lobe's two edges (seen through the notches when open).
    const side = (sg) => (u, v) => {
      const F = frames(sg, v);
      return {
        p: F.map((f, k) => {
          const T = lipThick(v, k) * u;
          return [f.p[0] - f.n[0] * T, f.p[1] - f.n[1] * T, f.p[2] - f.n[2] * T];
        }),
        n: F.map((f) => {
          // Across direction: tv x n, pointing out of the lobe on this edge.
          const c = [f.tv[1] * f.n[2] - f.tv[2] * f.n[1], f.tv[2] * f.n[0] - f.tv[0] * f.n[2], f.tv[0] * f.n[1] - f.tv[1] * f.n[0]];
          const h = [Math.cos(f.phi) * sg, -Math.sin(f.phi) * sg, 0];
          const sgn = c[0] * h[0] + c[1] * h[1] + c[2] * h[2] < 0 ? -1 : 1;
          return [c[0] * sgn, c[1] * sgn, c[2] * sgn];
        }),
        lip: [dorsal(F[0].phi), 0.5 + 0.5 * u, v, sg],
        uv: [sg * 7 + u, v * 15],
      };
    };
    grid(na, nv, hide, true);
    grid(na, nv, flesh, false);
    grid(na, nr, rim, true);
    grid(2, nv, side(1), 'auto');
    grid(2, nv, side(-1), 'auto');
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P[0], 3));
  geo.setAttribute('aMid', new THREE.Float32BufferAttribute(P[1], 3));
  geo.setAttribute('aOpen', new THREE.Float32BufferAttribute(P[2], 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(N[0], 3));
  geo.setAttribute('aNMid', new THREE.Float32BufferAttribute(N[1], 3));
  geo.setAttribute('aNOpen', new THREE.Float32BufferAttribute(N[2], 3));
  geo.setAttribute('aLip', new THREE.Float32BufferAttribute(lipA, 4));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Gullet wall radius at arc s (spine space, before the 1.06 / 0.94 section and before the
 * gape, which widens it with the head). Sized so the open gullet meets the lips' inner faces.
 */
export function gulletRadius(s) {
  const g0 = (lipRootRadius(2) - LIP.T_ROOT) / GAPE.K[2];
  return g0 * (1 - 0.45 * smoothstep(LIP_ROOT_S, GULLET_END, s));
}

/**
 * Teeth (design 2, Head, revised): the mouth is full of thick, curved, opaque teeth in
 * spiral rows on the inner face of every lobe and on down the throat. Lengths in metres.
 */
export const TEETH = Object.freeze({
  /** Length at the lip rim (range), at the lip root and deep in the throat. */
  LEN_RIM: [2.5, 4],
  LEN_ROOT: 1.3,
  LEN_DEEP: 0.5,
  /** Base radius as a fraction of the length: thick teeth, not needles. */
  THICK: 0.23,
  /** Rows run from this v at the rim down to this v at the root. */
  V_RIM: 0.95,
  V_ROOT: 0.08,
  /** Last arc position of the throat rows. */
  THROAT_END: 27,
  /** Share of teeth missing and broken. */
  MISSING: 0.04,
  BROKEN: 0.07,
  /** Lean of a tooth from the gum's normal toward the throat, radians, per key pose. */
  LEAN: [1.5, 0.85, 0.5],
  /** Row-to-row shift across the lobe, in tooth spacings: the rows read as spirals. */
  SPIRAL: 0.37,
  /** Share of the teeth drawn per preset (the first teeth of the list, evenly spread). */
  SHARE: { low: 0.42, medium: 0.72, high: 1, ultra: 1 },
  /** Beyond these head distances only FAR_SHARE and FARTHEST_SHARE of that are drawn. */
  FAR: 320,
  FARTHEST: 700,
  FAR_SHARE: 0.7,
  FARTHEST_SHARE: 0.4,
});

/**
 * Tooth placements. Per tooth: base point and axis for each key pose (closed, half, open;
 * the teeth fold flat as the lips close), base radius, length, dorsal weight and a seed
 * (seed + 1 marks a broken tooth). The list is shuffled, so any leading share of it is an
 * even subsample: presets and distance draw fewer teeth by instance count alone.
 * @param {number} [seed]
 * @returns {{count: number, lips: number, throat: number, C: Float32Array[], D: Float32Array[], S: Float32Array}}
 */
export function toothLayout(seed = 5) {
  const rand = rng(seed);
  /** @type {Array<{C: number[][], D: number[][], rb: number, len: number, dors: number, seed: number, pri: number}>} */
  const list = [];
  const norm = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const add = (C, D, len, dors) => {
    if (rand() < TEETH.MISSING) return;
    const broken = rand() < TEETH.BROKEN;
    const L = len * (broken ? 0.35 + 0.25 * rand() : 1);
    list.push({ C, D, rb: TEETH.THICK * len * (0.9 + 0.2 * rand()), len: L, dors, seed: rand() * 0.999 + (broken ? 1 : 0), pri: rand() });
  };
  let lips = 0;
  for (let li = 0; li < 4; li++) {
    let v = TEETH.V_RIM;
    let row = 0;
    while (v > TEETH.V_ROOT) {
      const k = smoothstep(TEETH.V_ROOT, TEETH.V_RIM, v);
      const lenRow = lerp(TEETH.LEN_ROOT, 0.5 * (TEETH.LEN_RIM[0] + TEETH.LEN_RIM[1]), k);
      const f0 = lipFrame(li, 0, v, 2);
      // Teeth across the lobe at this row: bases nearly touching.
      const width = f0.lenA * 1.8;
      const n = Math.max(3, Math.round(width / (2.7 * TEETH.THICK * lenRow + 0.5)));
      for (let i = 0; i < n; i++) {
        const a = -0.9 + (1.8 * (i + ((row * TEETH.SPIRAL) % 1))) / n + (rand() - 0.5) * (0.5 / n);
        if (Math.abs(a) > 0.93) continue;
        const vv = Math.min(0.97, Math.max(0.05, v + (rand() - 0.5) * 0.012));
        const len = lenRow * (k > 0.6 ? lerp(TEETH.LEN_RIM[0], TEETH.LEN_RIM[1], rand()) / (0.5 * (TEETH.LEN_RIM[0] + TEETH.LEN_RIM[1])) : 0.85 + 0.3 * rand());
        const C = [];
        const D = [];
        let dors = 0.5;
        for (let key = 0; key < 3; key++) {
          const f = lipFrame(li, a, vv, /** @type {0|1|2} */ (key));
          const T = lipThick(vv, key) - 0.18;
          C.push([f.p[0] - f.n[0] * T, f.p[1] - f.n[1] * T, f.p[2] - f.n[2] * T]);
          const cl = Math.cos(TEETH.LEAN[key]);
          const sl = Math.sin(TEETH.LEAN[key]);
          D.push(norm([-f.n[0] * cl - f.tv[0] * sl, -f.n[1] * cl - f.tv[1] * sl, -f.n[2] * cl - f.tv[2] * sl]));
          if (key === 0) dors = 0.5 + 0.5 * Math.cos(f.phi);
        }
        const before = list.length;
        add(C, D, len, dors);
        lips += list.length - before;
      }
      v -= (0.42 * lenRow + 0.75) / f0.lenV;
      row++;
    }
  }
  // Throat: the same spiral rows on down the gullet, shrinking to 0.5 m.
  let throat = 0;
  let s = LIP_ROOT_S + 0.9;
  let ring = 0;
  while (s < TEETH.THROAT_END) {
    const k = (s - LIP_ROOT_S) / (TEETH.THROAT_END - LIP_ROOT_S);
    const lenRow = lerp(TEETH.LEN_ROOT, TEETH.LEN_DEEP, k);
    const gr = gulletRadius(s);
    const n = Math.max(6, Math.round((TAU * gr) / (4 * TEETH.THICK * lenRow + 0.75)));
    for (let i = 0; i < n; i++) {
      const th = ((i + ((ring * TEETH.SPIRAL) % 1)) / n) * TAU + (rand() - 0.5) * (1.5 / n);
      const ss = s + (rand() - 0.5) * 0.25;
      const c = [Math.sin(th) * (gr + 0.12) * 1.06, Math.cos(th) * (gr + 0.12) * 0.94, ss];
      const d = norm([-Math.sin(th) * 0.62, -Math.cos(th) * 0.62, 0.78]);
      // The throat widens with the gape: bake it into the key poses.
      const C = KEY_JAW.map((jaw) => {
        const g = gapeAt(ss, jaw);
        return [c[0] * g, c[1] * g, c[2]];
      });
      const before = list.length;
      add(C, [d, d, d], lenRow * (0.8 + 0.4 * rand()), 0.5 + 0.5 * Math.cos(th));
      throat += list.length - before;
    }
    s += 0.8 * lenRow + 0.85;
    ring++;
  }
  list.sort((x, y) => x.pri - y.pri);
  const n = list.length;
  const C = [new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n * 3)];
  const D = [new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n * 3)];
  const S = new Float32Array(n * 4);
  list.forEach((t, i) => {
    for (let k = 0; k < 3; k++) {
      for (let c = 0; c < 3; c++) {
        C[k][i * 3 + c] = t.C[k][c];
        D[k][i * 3 + c] = t.D[k][c];
      }
    }
    S[i * 4] = t.rb;
    S[i * 4 + 1] = t.len;
    S[i * 4 + 2] = t.dors;
    S[i * 4 + 3] = t.seed;
  });
  return { count: n, lips, throat, C, D, S };
}

/** Tooth mesh resolution per preset: [around, along]. */
export const TOOTH_GRID = { low: [5, 2], medium: [6, 3], high: [7, 4], ultra: [8, 5] };

/**
 * Instanced teeth: one thick cone of unit base radius and unit height along +y with a
 * flared root and a blunt tip; the shader curves it toward the throat.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @param {ReturnType<typeof toothLayout>} L
 */
export function buildToothGeometry(preset, L) {
  const [ar, rr] = TOOTH_GRID[preset] || TOOTH_GRID.medium;
  const pos = [];
  const nor = [];
  const idx = [];
  for (let j = 0; j <= rr; j++) {
    const t = j / rr;
    // Flared root, thick belly, blunt worn tip.
    const r = j === rr ? 0.07 : (1 + 0.16 * Math.exp(-t * 9)) * Math.pow(1 - Math.pow(t, 1.8), 0.62);
    for (let i = 0; i <= ar; i++) {
      const az = (i / ar) * TAU;
      pos.push(Math.cos(az) * r, t, Math.sin(az) * r);
      const n = [Math.cos(az), 0.12 + 1.3 * t * t * t, Math.sin(az)];
      const l = Math.hypot(n[0], n[1], n[2]);
      nor.push(n[0] / l, n[1] / l, n[2] / l);
    }
  }
  const W = ar + 1;
  for (let j = 0; j < rr; j++) {
    for (let i = 0; i < ar; i++) {
      const a = j * W + i;
      const b = a + 1;
      const c = a + W;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setIndex(idx);
  const ia = (arr, k) => new THREE.InstancedBufferAttribute(arr, k);
  geo.setAttribute('iC0', ia(L.C[0], 3));
  geo.setAttribute('iC1', ia(L.C[1], 3));
  geo.setAttribute('iC2', ia(L.C[2], 3));
  geo.setAttribute('iD0', ia(L.D[0], 3));
  geo.setAttribute('iD1', ia(L.D[1], 3));
  geo.setAttribute('iD2', ia(L.D[2], 3));
  geo.setAttribute('iS', ia(L.S, 4));
  geo.instanceCount = Math.round(L.count * (TEETH.SHARE[preset] ?? 1));
  return geo;
}

// ---------------------------------------------------------------------------------------
// Static spine-space parts (gullet, pads, rig)
// ---------------------------------------------------------------------------------------

class Builder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.uv = [];
    this.part = [];
    this.col = [];
    this.idx = [];
  }
  get count() {
    return this.pos.length / 3;
  }
  /**
   * Parametric surface on an (nu x nv) grid; normals by central differences, oriented by
   * `orient` (majority vote against an outward hint).
   * @param {number} nu @param {number} nv
   * @param {(u: number, v: number) => number[]} fn  returns [x, y, s]
   * @param {{orient: (p: number[], u: number, v: number) => number[], part?: (u: number, v: number) => number[], col?: (u: number, v: number) => number[], uvScale?: number[]}} o
   */
  grid(nu, nv, fn, o) {
    const base = this.count;
    const e = 1e-3;
    const us = o.uvScale || [1, 1];
    let vote = 0;
    const N = [];
    const P = [];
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
        n = l < 1e-12 ? [0, 0, 1] : [n[0] / l, n[1] / l, n[2] / l];
        const h = o.orient(p, u, v);
        vote += Math.sign(n[0] * h[0] + n[1] * h[1] + n[2] * h[2]);
        N.push(n);
        P.push(p);
      }
    }
    const flip = vote < 0;
    for (let k = 0; k < P.length; k++) {
      const u = (k % nu) / (nu - 1);
      const v = Math.floor(k / nu) / (nv - 1);
      const sg = flip ? -1 : 1;
      this.pos.push(...P[k]);
      this.nor.push(N[k][0] * sg, N[k][1] * sg, N[k][2] * sg);
      this.uv.push(u * us[0], v * us[1]);
      this.part.push(...(o.part ? o.part(u, v) : [0, 0, 0, 0]));
      this.col.push(...(o.col ? o.col(u, v) : [1, 1, 1]));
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
  /** Tube of radius `rad(t)` along a centre-line `path(t)` (spine space). */
  tube(path, rad, nAlong, nAround, o) {
    const frame = (t) => {
      const e = 1e-3;
      const a = path(Math.max(0, t - e));
      const b = path(Math.min(1, t + e));
      let T = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const l = Math.hypot(T[0], T[1], T[2]) || 1;
      T = [T[0] / l, T[1] / l, T[2] / l];
      // Reference: radial direction from the body axis.
      const p = path(t);
      let R = [p[0], p[1], 0];
      const rl = Math.hypot(R[0], R[1]) || 1;
      R = [R[0] / rl, R[1] / rl, 0];
      // B = T x R, then re-orthogonalise R = B x T.
      let B = [T[1] * R[2] - T[2] * R[1], T[2] * R[0] - T[0] * R[2], T[0] * R[1] - T[1] * R[0]];
      const bl = Math.hypot(B[0], B[1], B[2]) || 1;
      B = [B[0] / bl, B[1] / bl, B[2] / bl];
      R = [B[1] * T[2] - B[2] * T[1], B[2] * T[0] - B[0] * T[2], B[0] * T[1] - B[1] * T[0]];
      return { p, R, B };
    };
    this.grid(
      nAround,
      nAlong,
      (u, v) => {
        const f = frame(v);
        const a = u * TAU;
        const r = rad(v);
        return [f.p[0] + (f.R[0] * Math.cos(a) + f.B[0] * Math.sin(a)) * r, f.p[1] + (f.R[1] * Math.cos(a) + f.B[1] * Math.sin(a)) * r, f.p[2] + (f.R[2] * Math.cos(a) + f.B[2] * Math.sin(a)) * r];
      },
      { ...o, orient: (p, u, v) => {
        const c = path(v);
        return [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
      } },
    );
  }
  /** @returns {THREE.BufferGeometry} */
  build() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 4));
    geo.setAttribute('aCol', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.idx);
    return geo;
  }
}

/** Point on the rest ellipse cross-section at angle th (from dorsal), radius r, arc s. */
function ell(th, r, s) {
  return [Math.sin(th) * r * 1.06, Math.cos(th) * r * 0.94, s];
}

/** Gullet rib spacing, metres. */
export const GULLET_RIB = GULLET_RIB_M;

/**
 * Dark ribbed gullet from the lip root down to GULLET_END, closed by a cap in the dark.
 * aPart.x: 0 gullet wall, 1 the cap; aPart.z: depth 0..1.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 */
export function buildThroatGeometry(preset) {
  const q = { low: 0.6, medium: 0.8, high: 1, ultra: 1.2 }[preset] || 0.8;
  const b = new Builder();
  const len = GULLET_END - LIP_ROOT_S;
  const ribs = Math.round(len / GULLET_RIB);
  // The wall starts a little ahead of the lip root, under the lips' inner faces.
  const sA = LIP_ROOT_S - 1.5;
  b.grid(Math.round(28 * q) + 1, ribs * 2 + 1, (u, v) => {
    const th = u * TAU;
    const s = sA + (GULLET_END - sA) * v;
    const rib = 0.24 * (1 - Math.cos(((s - LIP_ROOT_S) / GULLET_RIB) * TAU)) * smoothstep(LIP_ROOT_S, LIP_ROOT_S + 2, s);
    return ell(th, gulletRadius(Math.max(LIP_ROOT_S, s)) + rib + 0.5 * (1 - smoothstep(sA, LIP_ROOT_S, s)), s);
  }, { orient: (p) => [-p[0], -p[1], 0], part: (u, v) => [0, 0, smoothstep(LIP_ROOT_S, GULLET_END, sA + (GULLET_END - sA) * v), 0], uvScale: [gulletRadius(LIP_ROOT_S) * TAU, len] });
  // The end, far down in the dark.
  const Rp = gulletRadius(GULLET_END) + 0.3;
  b.grid(Math.round(16 * q) + 1, 3, (u, v) => ell(u * TAU, Rp * (1 - v), GULLET_END + 2.5 * v), { orient: () => [0, 0, -1], part: () => [1, 0, 1, 0], uvScale: [Rp * TAU * 0.5, Rp] });
  return b.build();
}

/**
 * The Caller's rig (design 2): a strap and two ropes cinched into the groove just ahead of
 * the saddle, a low woven pad on the crown behind it, tie-downs, two tether lines, a rope
 * coil and a few cloth strips that flutter. Tiny against the body. Legacy name `SAIL` now
 * describes it.
 */
export const SAIL = Object.freeze({
  /** Arc position of the harness groove (nearest groove ahead of the saddle). */
  groove: DEFAULT_RINGS.grooves[ringAt(DEFAULT_RINGS, WORM.SADDLE_S - 0.6)].s,
  /** Strap and rope wrap, radians either side of the dorsal line. */
  wrap: 1.95,
  /** Pad length along the body and width across, metres, and its thickness. */
  pad: [2.8, 2.6, 0.24],
});

const srgb = (hex) => {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
};

/**
 * Build the rig in spine space.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @param {ReturnType<typeof ringLayout>} [R]
 */
export function buildRigGeometry(preset, R = DEFAULT_RINGS) {
  const q = { low: 0.6, medium: 0.8, high: 1, ultra: 1.2 }[preset] || 0.8;
  const b = new Builder();
  const gi = ringAt(R, WORM.SADDLE_S - 0.6);
  const g = R.grooves[gi];
  const gs = g.s;
  const L = ringLength(R, gi);
  const Rr = (s) => restRadius(s);
  const surf = (th, s, lift) => {
    const i = ringAt(R, s);
    const o = ringOffset(R, i, Math.max(0, s - R.grooves[i].s));
    return ell(th, Rr(s) + o + lift, s);
  };
  const rope = srgb('#8a7558');
  const strap = srgb('#4b3b2d');
  const padC = srgb('#3e4556');
  const padS = srgb('#9a7a4c');
  const linen = srgb('#b7a98f');
  const indigo = srgb('#4a5068');
  const madder = srgb('#6e4a3e');
  const wrap = SAIL.wrap;
  const nWrap = Math.round(64 * q);
  // Strap in the groove floor (follows the waver).
  b.grid(nWrap, 2, (u, v) => {
    const th = -wrap + 2 * wrap * u;
    const s = gs + grooveWaver(g, th) + (v - 0.5) * 0.42;
    return ell(th, Rr(s) - g.b - g.d * (1 - smoothstep(0, g.gw, Math.abs(s - gs - grooveWaver(g, th)))) + 0.1, s);
  }, { orient: (p) => [p[0], p[1], 0], part: () => [2, 0, 0, 0], col: () => strap, uvScale: [wrap * 2 * 19, 0.42] });
  // Two ropes along the groove lips.
  for (const side of [-1, 1]) {
    b.tube((t) => {
      const th = -wrap + 2 * wrap * t;
      const s = gs + grooveWaver(g, th) + side * 0.34;
      const i = ringAt(R, s);
      const o = ringOffset(R, i, Math.max(0, s - R.grooves[i].s));
      return ell(th, Rr(s) + o + 0.08, s);
    }, () => 0.09, nWrap, Math.round(6 * q) + 1, { part: () => [2, 0, 0, 0], col: () => rope, uvScale: [1, 40] });
  }
  // Woven pad on the crown behind the groove.
  const [pl, pw, pt] = SAIL.pad;
  const s0 = gs + Math.min(0.6, L * 0.18);
  const s1 = s0 + pl;
  const R1 = Rr(WORM.SADDLE_S);
  const thW = pw / 2 / (R1 * 1.06);
  const edge = (u, v) => Math.min(smoothstep(0, 0.12, u), smoothstep(0, 0.12, 1 - u), smoothstep(0, 0.1, v), smoothstep(0, 0.1, 1 - v));
  const stripe = (u, v) => (Math.abs(((v * 7) % 1) - 0.5) < 0.12 ? padS : padC);
  b.grid(Math.round(12 * q) + 2, Math.round(12 * q) + 2, (u, v) => surf(-thW + 2 * thW * u, s0 + pl * v, 0.04 + pt * edge(u, v)), {
    orient: (p) => [p[0], p[1], 0],
    part: () => [3, 0, 0, 0],
    col: stripe,
    uvScale: [pw, pl],
  });
  // Tie-downs from the pad corners into the groove.
  for (const sx of [-1, 1]) {
    b.tube((t) => {
      const th = sx * lerp(thW * 0.95, thW + 0.12, t);
      const s = lerp(s0 + 0.15, gs + grooveWaver(g, sx * (thW + 0.12)) + 0.3, t);
      const i = ringAt(R, s);
      const o = ringOffset(R, i, Math.max(0, s - R.grooves[i].s));
      return ell(th, Rr(s) + o + 0.07 + 0.1 * Math.sin(Math.PI * t), s);
    }, () => 0.05, 6, 5, { part: () => [2, 0, 0, 0], col: () => rope, uvScale: [1, 3] });
  }
  // Tether lines: from the strap on each flank, over the shoulder of the band, up to the
  // front of the pad where the rider holds them, with a little sag.
  for (const sx of [-1, 1]) {
    b.tube((t) => {
      const thA = sx * 0.42;
      const thB = sx * thW * 0.55;
      const th = lerp(thA, thB, t);
      const s = lerp(gs + grooveWaver(g, thA), s0 + 0.2, t);
      const i = ringAt(R, s);
      const o = ringOffset(R, i, Math.max(0, s - R.grooves[i].s));
      return ell(th, Rr(s) + Math.max(o, -0.3) + 0.12 + 0.35 * Math.sin(Math.PI * t) + (t > 0.9 ? pt * (t - 0.9) * 10 : 0), s);
    }, () => 0.055, Math.round(10 * q) + 2, 5, { part: () => [2, 0, 0, 0], col: () => rope, uvScale: [1, 6] });
  }
  // Rope coil on the pad's rear corner.
  b.tube((t) => {
    const a = t * TAU * 2.6;
    const th = thW * 0.45 + (0.32 / R1) * Math.cos(a);
    const s = s1 - 0.55 + 0.32 * Math.sin(a);
    return surf(th, s, pt + 0.08 + 0.05 * t);
  }, () => 0.06, Math.round(28 * q) + 2, 5, { part: () => [2, 0, 0, 0], col: () => rope, uvScale: [1, 12] });
  // Cloth strips tied to the strap and the pad's rear corners, trailing back.
  const strips = [
    { th: 0.78, s: null, len: 2.4, col: linen, ph: 0.1 },
    { th: -0.86, s: null, len: 2.1, col: indigo, ph: 0.5 },
    { th: 1.2, s: null, len: 1.8, col: madder, ph: 0.8 },
    { th: -1.24, s: null, len: 2.6, col: linen, ph: 0.3 },
    { th: thW * 0.9, s: s1 - 0.1, len: 1.6, col: indigo, ph: 0.65 },
    { th: -thW * 0.9, s: s1 - 0.1, len: 1.9, col: linen, ph: 0.95 },
  ];
  if (preset === 'low') strips.length = 3;
  for (const st of strips) {
    const sA = st.s ?? gs + grooveWaver(g, st.th) + 0.3;
    const lift = st.s ? pt : 0.12;
    b.grid(3, Math.round(8 * q) + 2, (u, v) => {
      const w = 0.2 * (1 - 0.35 * v);
      const th = st.th + ((u - 0.5) * w) / (R1 * 1.06);
      const s = sA + v * st.len;
      return surf(th, s, lift + 0.04 + 0.15 * v);
    }, { orient: (p) => [p[0], p[1], 0], part: (u, v) => [4, v, st.ph, 0], col: () => st.col, uvScale: [0.2, st.len] });
  }
  // Knots where the strips tie on.
  for (const st of strips) {
    const sA = st.s ?? gs + grooveWaver(g, st.th) + 0.3;
    const c = surf(st.th, sA, (st.s ? pt : 0.12) + 0.06);
    b.grid(7, 5, (u, v) => {
      const a = u * TAU;
      const e = (v - 0.5) * Math.PI;
      const r = 0.13;
      return [c[0] + Math.cos(a) * Math.cos(e) * r, c[1] + Math.sin(e) * r, c[2] + Math.sin(a) * Math.cos(e) * r];
    }, { orient: (p) => [p[0] - c[0], p[1] - c[1], p[2] - c[2]], part: () => [2, 0, 0, 0], col: () => rope, uvScale: [1, 1] });
  }
  return b.build();
}

// ---------------------------------------------------------------------------------------
// The creature
// ---------------------------------------------------------------------------------------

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

  const R = DEFAULT_RINGS;
  const nChunks = Math.ceil(R.count / CHUNK_RINGS);
  const teethL = toothLayout();

  const make = (geo, m, name, castShadow = false) => {
    const mesh = new THREE.Mesh(geo, m.material);
    mesh.customDepthMaterial = m.depth;
    mesh.frustumCulled = false;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.name = `waker-${name}`;
    group.add(mesh);
    return mesh;
  };

  /** Per-chunk tier geometries for the current preset. */
  let tiers = [];
  const chunkMeshes = [];
  const chunkS = [];
  function buildTiers(p) {
    for (const t of tiers) for (const g of Object.values(t)) g.dispose();
    tiers = [];
    for (let c = 0; c < nChunks; c++) {
      const r0 = c * CHUNK_RINGS;
      const r1 = Math.min(R.count, r0 + CHUNK_RINGS);
      const o = { cap: r1 === R.count, flangeFront: c > 0 };
      tiers.push({
        near: buildBodyGeometry(R, r0, r1, 'near', RADIAL.near[p], o),
        mid: buildBodyGeometry(R, r0, r1, 'mid', RADIAL.mid[p], o),
        far: buildBodyGeometry(R, r0, r1, 'far', RADIAL.far[p], o),
      });
    }
  }
  buildTiers(preset);
  for (let c = 0; c < nChunks; c++) {
    const r0 = c * CHUNK_RINGS;
    const r1 = Math.min(R.count, r0 + CHUNK_RINGS);
    chunkS.push([R.grooves[r0].s, r1 < R.count ? R.grooves[r1].s : R.end + TAIL_CAP_LEN]);
    const m = make(tiers[c].mid, mats.hide, `body-${c}`);
    m.userData.tier = 'mid';
    chunkMeshes.push(m);
  }
  const geos = {
    lips: buildLipGeometry(preset),
    teeth: buildToothGeometry(preset, teethL),
    throat: buildThroatGeometry(preset),
    rig: buildRigGeometry(preset, R),
  };
  const lips = make(geos.lips, mats.lip, 'lips', true);
  const teeth = make(geos.teeth, mats.tooth, 'teeth');
  teeth.visible = false;
  const throat = make(geos.throat, mats.flesh, 'throat');
  const rig = make(geos.rig, mats.rig, 'rig', true);

  // Shadow proxy: the whole body at the far tier, inset 0.3 m, seen only by the sun's shadow
  // cameras (layer SHADOW_LAYER), one draw per cascade.
  const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  let proxyGeo = null;
  const proxy = new THREE.Mesh(undefined, proxyMat);
  proxy.customDepthMaterial = mats.hide.depth;
  proxy.frustumCulled = false;
  proxy.castShadow = true;
  proxy.layers.set(SHADOW_LAYER);
  proxy.name = 'waker-body-shadow';
  group.add(proxy);
  function buildProxy(p) {
    proxyGeo?.dispose();
    proxyGeo = buildBodyGeometry(R, 0, R.count, p === 'high' || p === 'ultra' ? 'mid' : 'far', RADIAL.far[p], { inset: 0.3, cap: true, flangeFront: false });
    proxy.geometry = proxyGeo;
  }
  buildProxy(preset);

  const u = mats.uniforms;
  const data = mats.spineData;
  const ROW = SPINE_NODES * 4;
  let added = false;

  // Identity glow drivers: the horn call and the roar light the grooves for a while.
  let callT = 0;
  const offHorn = ctx.events?.on?.('horn:sound', () => (callT = 4));
  const offRoar = ctx.events?.on?.('worm:roar', () => (callT = Math.max(callT, 2.5)));
  let glow = 0;

  // Quality changes rebuild every resolution-dependent part.
  const offQuality = ctx.events?.on?.('quality:change', () => {
    const p = presetOf(ctx.quality);
    if (p === preset) return;
    preset = p;
    buildTiers(p);
    for (let c = 0; c < nChunks; c++) {
      const tier = chunkMeshes[c].userData.tier;
      chunkMeshes[c].geometry = tiers[c][tier];
    }
    const nl = buildLipGeometry(p);
    const ns = buildToothGeometry(p, teethL);
    const nt = buildThroatGeometry(p);
    const nr = buildRigGeometry(p, R);
    lips.geometry = nl;
    teeth.geometry = ns;
    throat.geometry = nt;
    rig.geometry = nr;
    for (const k of ['lips', 'teeth', 'throat', 'rig']) geos[k].dispose();
    Object.assign(geos, { lips: nl, teeth: ns, throat: nt, rig: nr });
    buildProxy(p);
  });

  const camLocal = new THREE.Vector3();
  /** Pick each chunk's tier from the camera distance to its nearest spine point. */
  function updateLod() {
    camLocal.copy(ctx.camera.position).sub(group.position);
    const dNear = LOD_DIST.near[preset];
    for (let c = 0; c < nChunks; c++) {
      const [sa, sb] = chunkS[c];
      let best = Infinity;
      const i0 = Math.max(0, Math.floor(sa / WORM.DS));
      const i1 = Math.min(SPINE_NODES - 1, Math.ceil(Math.min(sb, WORM.LENGTH) / WORM.DS));
      for (let i = i0; i <= i1; i += 2) {
        const o = i * 4;
        const d = Math.hypot(data[o] - camLocal.x, data[o + 1] - camLocal.y, data[o + 2] - camLocal.z) - data[o + 3];
        if (d < best) best = d;
      }
      const tier = best < dNear ? 'near' : best < LOD_DIST.mid ? 'mid' : 'far';
      const m = chunkMeshes[c];
      if (m.userData.tier !== tier) {
        m.userData.tier = tier;
        m.geometry = tiers[c][tier];
      }
    }
  }

  // Scratch for the sand-line lift.
  const rgt = { x: 0, z: 0 };

  const api = {
    object3d: group,
    uniforms: u,
    spineTexture: mats.spineTexture,
    counts: { rings: R.count, chunks: nChunks, teeth: teethL.count, lips: 4 },
    /** Ring layout in use (for tools and the effects). */
    rings: R,
    /**
     * Upload the spine (world space as produced by the simulation) and move the group to the
     * head. Rows: 0 = position + radius, 1 = forward + sandY, 2 = up + emergence. Positions and
     * sandY are stored relative to the head. The stored sandY includes the current wake lift
     * at the flank (`wakeHeightAt`), so the damp band sits on the sand the player sees.
     * @param {Float32Array} spine  WORM.NODE * 4 * 3 floats, world space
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
     * Per-frame: time, peristalsis, sun and sky, the groove glow, body level of detail and
     * the shadow layer.
     * @param {number} dt @param {number} t
     */
    update(dt, t) {
      u.uTime.value = t % 1000;
      const s01 = u.uSpeed01.value;
      u.uPeri.value = (u.uPeri.value + dt * (0.05 + 0.22 * s01)) % 1000;
      const w = ctx.world;
      if (w.sunDir) u.uSunDirW.value.copy(w.sunDir);
      if (w.sunColor) u.uSunColW.value.copy(w.sunColor);
      if (w.wind) u.uFlutter.value = Math.min(1.5, w.wind.strength ?? 0.3);
      const sky = ctx.systems?.world?.sky;
      if (sky?.hemi) u.uSkyColW.value.copy(sky.hemi.color).multiplyScalar(sky.hemi.intensity);
      // Let the sun's shadow camera see the proxy (layer 0 stays enabled).
      if (sky?.sun?.shadow) sky.sun.shadow.camera.layers.enable(SHADOW_LAYER);
      // Groove glow: off by day at rest; at night, on the horn call, the roar and the surge;
      // scaled by the Vigor reading.
      callT = Math.max(0, callT - dt);
      const sunY = w.sunDir ? w.sunDir.y : 1;
      const night = 1 - smoothstep(-0.06, 0.1, sunY);
      const roar = smoothstep(1.4, 3, u.uGlow.value - 0.35);
      const vig = ctx.state?.worm?.present ? (ctx.state.worm.vigor ?? 100) / 100 : 1;
      const want = (0.3 + 0.7 * vig) * Math.max(0.85 * night, 1.0 * u.uSurge.value, 0.9 * smoothstep(0, 1.5, callT), roar);
      glow += (want - glow) * (1 - Math.exp(-dt / 0.35));
      u.uGrooveGlow.value = api.glowOverride ?? glow;
      updateLod();
      // Teeth and gullet: drawn only while the mouth is open, fewer teeth with distance.
      const open = Math.max(u.uJaw.value, u.uJawLow.value) > MOUTH_DEAD + 0.005;
      teeth.visible = open;
      throat.visible = open;
      if (open) {
        const d = camLocal.length();
        const share = (TEETH.SHARE[preset] ?? 1) * (d > TEETH.FARTHEST ? TEETH.FARTHEST_SHARE : d > TEETH.FAR ? TEETH.FAR_SHARE : 1);
        /** @type {any} */ (teeth.geometry).instanceCount = Math.round(teethL.count * share);
      }
    },
    /** Set a number to pin the groove glow (dev captures); null follows the drivers. */
    glowOverride: /** @type {number|null} */ (null),
    /**
     * Triangles and draw calls this frame: main pass and shadow pass (per cascade count).
     * @param {number} [cascades]
     */
    drawStats(cascades = 1) {
      let tris = 0;
      let calls = 0;
      let shTris = 0;
      let shCalls = 0;
      group.traverse((o) => {
        const m = /** @type {THREE.Mesh} */ (o);
        if (!m.isMesh || !m.visible || !m.geometry) return;
        const g = m.geometry;
        const n = ((g.index ? g.index.count : g.attributes.position.count) / 3) * (/** @type {any} */ (g).isInstancedBufferGeometry ? /** @type {any} */ (g).instanceCount : 1);
        if (m.layers.isEnabled(0)) {
          tris += n;
          calls++;
        }
        if (m.castShadow) {
          shTris += n * cascades;
          shCalls += cascades;
        }
      });
      return { tris: Math.round(tris), calls, shadowTris: Math.round(shTris), shadowCalls: shCalls, tiers: chunkMeshes.map((m) => m.userData.tier) };
    },
    dispose() {
      offQuality?.();
      offHorn?.();
      offRoar?.();
      if (added) ctx.scene.remove(group);
      for (const tset of tiers) for (const g of Object.values(tset)) g.dispose();
      proxyGeo?.dispose();
      proxyMat.dispose();
      for (const g of Object.values(geos)) g.dispose();
    },
  };
  return api;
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
  const rx = fy * uz - fz * uy;
  const rz = fx * uy - fy * ux;
  const l = Math.hypot(rx, rz) || 1;
  out.x = rx / l;
  out.z = rz / l;
  const Rn = spine[o + 3];
  const hw = sandLineHalfWidth(Rn, spine[ROW + o + 3] - spine[o + 1]) || 1.06 * Rn;
  const x = spine[o];
  const z = spine[o + 2];
  return 0.5 * (wakeHeightAt(x + out.x * hw, z + out.z * hw) + wakeHeightAt(x - out.x * hw, z - out.z * hw));
}

/**
 * @typedef {Object} WakerMesh
 * @property {THREE.Group} object3d
 * @property {Record<string, {value: any}>} uniforms  shared rig and material uniforms
 * @property {THREE.DataTexture} spineTexture
 * @property {{rings: number, chunks: number, teeth: number, lips: number}} counts
 * @property {ReturnType<typeof ringLayout>} rings
 * @property {(spine: Float32Array, hx: number, hy: number, hz: number) => void} writeSpine
 * @property {(v: boolean) => void} setVisible
 * @property {(dt: number, t: number) => void} update
 * @property {number|null} glowOverride
 * @property {(cascades?: number) => {tris: number, calls: number, shadowTris: number, shadowCalls: number, tiers: string[]}} drawStats
 * @property {() => void} dispose
 */
