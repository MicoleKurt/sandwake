/**
 * Waker geometry (docs/specs/waker-worm-design.md): a great ringed worm. A tube of irregular
 * annular rings 3 to 4.5 m long (ring size never scales with the body: it is the scale cue),
 * a head as wide as the trunk that ends in four heavy, uneven, always parted jaws (mouth/
 * jawShape.js; how they shut, and why like that: mouth/jawShut.js) round a maw full of thick curved teeth, a dark
 * ribbed gullet, a blunt tail, and the Caller's rope-and-strap rig cinched into one ring groove
 * at the saddle.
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
import { SPINE_NODES, presetOf, MOUTH_DEAD, RING_PROFILE, GULLET_RIB_M, GAPE, gapeAt, TOOTH_AIM, TOOTH_CURVE, TOOTH_CURVE_POW } from './wormMaterial.js';
import { wakeHeightAt, sandLineHalfWidth } from './wormFx.js';
import { bodyRadius, WORM } from './wormSim.js';
import { buildToothLayout, toothRings, TOOTH_SPEC } from './mouth/toothLayout.js';
import { toothDraw, TOOTH_LOD } from './mouth/mouthLod.js';
import { createJawShape, LAYOUT, RIM } from './mouth/jawShape.js';
import { SHUT, shutTo } from './mouth/jawShut.js';

/** Tooth ring positions (rim to hinge, then down the throat). */
const TOOTH_RINGS = toothRings();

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
/** Arc distance of the jaws' root ring (the first groove): the jaws grow forward from here. */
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
 * @property {number} [fth] @property {number} [fw] @property {number} [fk] where the groove dies out:
 *   centre angle, half-width (radians) and the depth share left there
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
  ageRings(grooves, seed);
  return { grooves, count: grooves.length, end: WORM.LENGTH, arc: null };
}

/**
 * Grooves between these arc positions keep the plain layout exactly: the Caller's harness, the
 * hooks and the saddle sit there (rideRig/hookPlacement.js reads them).
 */
export const RING_KEEP = Object.freeze([58, 96]);

/**
 * Ring kinds outside the saddle: broad old rings, ordinary ones and tight young ones, in runs.
 * `share` by count; lengths L and groove depths D in metres (they shrink with the body's own
 * ring size toward the head and the tail).
 */
export const RING_AGE = Object.freeze({
  KINDS: [
    { name: 'broad', share: 0.22, L: [5, 6.5], D: [0.7, 1.1] },
    { name: 'plain', share: 0.5, L: [3, 4.5], D: [0.4, 0.9] },
    { name: 'tight', share: 0.28, L: [1.6, 2.6], D: [0.25, 0.6] },
  ],
  /** Rings to a run of one kind. */
  RUN: [2, 5],
  /** Share of grooves that die out part of the way round, and what is left of them there. */
  FADE: 0.38,
  FADE_K: 0.12,
  WAVER: 0.8,
  BULGE: [0.15, 0.6],
});

/**
 * Second pass over the plain layout: re-lays the trunk's grooves in runs of broad, ordinary and
 * tight rings, lets some grooves die out on one flank and gives the groove lines more waver.
 * Grooves inside RING_KEEP and the last groove are left alone.
 * @param {Groove[]} G edited in place
 * @param {number} seed
 */
function ageRings(G, seed) {
  const rand = rng(seed * 7919 + 13);
  const kept = G.filter((g) => g.s >= RING_KEEP[0] && g.s <= RING_KEEP[1]);
  const head = G.filter((g) => g.s < 30);
  const last = G[G.length - 1];
  const age = (g, D) => {
    g.d = lerp(D[0], D[1], rand()) * g.k;
    g.b = lerp(RING_AGE.BULGE[0], RING_AGE.BULGE[1], rand()) * g.k;
    if (rand() < RING_AGE.FADE) {
      g.fth = (rand() * 2 - 1) * Math.PI;
      g.fw = 0.7 + rand() * 0.9;
      g.fk = RING_AGE.FADE_K;
    }
  };
  for (let i = 1; i < head.length; i++) age(head[i], RING_AGE.KINDS[1].D);
  const lay = (a, b) => {
    /** @type {{L: number, k: number, D: number[]}[]} */
    const rings = [];
    let s = a;
    let kind = RING_AGE.KINDS[1];
    let run = 0;
    while (s < b) {
      if (run-- <= 0) {
        let r = rand();
        kind = RING_AGE.KINDS.find((q) => (r -= q.share) < 0) ?? RING_AGE.KINDS[1];
        run = RING_AGE.RUN[0] + Math.floor(rand() * (RING_AGE.RUN[1] - RING_AGE.RUN[0] + 1)) - 1;
      }
      const k = Math.min(1, nominalRingLength(s) / RING.LEN);
      const L = lerp(kind.L[0], kind.L[1], rand()) * k;
      rings.push({ L, k, D: kind.D });
      s += L;
    }
    // Fit the run of rings to the gap exactly: drop the last one if that is nearer.
    if (rings.length > 1 && s - b > 0.5 * rings[rings.length - 1].L) s -= rings.pop().L;
    const f = (b - a) / (s - a);
    const out = [];
    let at = a;
    for (let i = 0; i + 1 < rings.length; i++) {
      at += rings[i].L * f;
      const { k, D } = rings[i + 1];
      const g = {
        s: at,
        k,
        b: 0,
        d: 0,
        gw: lerp(RING.HALF_W[0], RING.HALF_W[1], rand()) * Math.max(0.5, k),
        wa: Math.min(RING_AGE.WAVER * k, 0.17 * Math.min(rings[i].L, rings[i + 1].L)) * (0.4 + 0.6 * rand()),
        wp1: rand() * TAU,
        wp2: rand() * TAU,
        wm: 1 + Math.floor(rand() * 3),
        seed: rand(),
      };
      age(g, D);
      out.push(g);
    }
    return out;
  };
  const next = [...head, ...lay(head[head.length - 1].s, kept[0].s), ...kept, ...lay(kept[kept.length - 1].s, last.s), last];
  G.length = 0;
  G.push(...next);
  layHead(G, seed);
}

/**
 * Third pass: the rings in front of RING_KEEP, laid again now that the head is as wide as the
 * trunk. They keep the trunk's sizes to the very root of the jaws (rings that tighten toward the
 * front, and a full-depth groove round the head, would draw the old cap and collar again), and
 * the first groove, where the jaws join, is hardly there: seen edge-on it must not cut the outline.
 */
function layHead(G, seed) {
  const rand = rng(seed * 104729 + 7);
  const b = G.find((g) => g.s >= RING_KEEP[0]).s;
  while (G[0].s < RING_KEEP[0]) G.shift();
  const S = [LIP_ROOT_S];
  while (S[S.length - 1] < b - 1.2) S.push(S[S.length - 1] + lerp(1.9, 5.4, rand()));
  const f = (b - LIP_ROOT_S) / (S[S.length - 1] - LIP_ROOT_S);
  const out = [];
  for (let i = 0; i + 1 < S.length; i++) {
    const first = i === 0;
    const L = (S[i + 1] - S[i]) * f;
    const fade = !first && rand() < 0.45;
    out.push({
      s: LIP_ROOT_S + (S[i] - LIP_ROOT_S) * f,
      k: 1,
      b: first ? 0.1 : lerp(0.15, 0.45, rand()),
      d: first ? 0.12 : lerp(0.3, 0.85, rand()),
      gw: lerp(RING.HALF_W[0], RING.HALF_W[1], rand()),
      wa: first ? 0 : Math.min(0.7, 0.15 * L) * (0.5 + 0.5 * rand()),
      wp1: rand() * TAU,
      wp2: rand() * TAU,
      wm: 1 + Math.floor(rand() * 3),
      seed: rand(),
      ...(fade ? { fth: (rand() * 2 - 1) * Math.PI, fw: 0.7 + rand() * 0.9, fk: RING_AGE.FADE_K } : {}),
    });
  }
  G.unshift(...out);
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
 * Share of a groove's depth at angle theta: 1, or falling to `fk` over a stretch of the way
 * round where the groove dies out and its neighbour takes over.
 * @param {Groove} g @param {number} th
 */
export function grooveDepthK(g, th) {
  if (!(g.fw > 0)) return 1;
  const d = Math.abs(Math.atan2(Math.sin(th - g.fth), Math.cos(th - g.fth)));
  return lerp(g.fk, 1, smoothstep(g.fw * 0.55, g.fw, d));
}

/**
 * Arc length along the skin from the lip root to a point x metres into ring i, over the band
 * and down into the grooves (skin coordinates: groove walls get their share of the texture).
 * @param {ReturnType<typeof ringLayout>} R @param {number} i @param {number} x
 */
export function ringArc(R, i, x) {
  if (!R.arc) {
    R.arc = [R.grooves[0].s];
    for (let k = 0; k < R.count; k++) R.arc.push(R.arc[k] + arcIn(R, k, ringLength(R, k)));
  }
  return R.arc[i] + arcIn(R, i, x);
}
function arcIn(R, i, x) {
  if (x <= 0) return 0;
  const g0 = R.grooves[i];
  const g1 = R.grooves[i + 1];
  const L = ringLength(R, i);
  // The walls are the only steep part: add their drop where it happens.
  const a = g0.d * smoothstep(0, g0.gw, x);
  const b = g1 ? g1.d * smoothstep(0, g1.gw, x - (L - g1.gw)) : 0;
  return x + 0.8 * (a + b);
}

/**
 * Relief below the crown (metres, <= 0) at distance x into ring i: a low convex band between
 * narrow grooves. The band level at each groove belongs to that groove, so neighbouring
 * rings meet without a step.
 * @param {ReturnType<typeof ringLayout>} R
 * @param {number} i ring
 * @param {number} x metres from groove i (0..ringLength)
 * @param {number} [th] angle from the back: grooves that fade out part of the way round are
 *   shallower there. Left out, every groove has its full depth (the ride rig's view).
 */
export function ringOffset(R, i, x, th) {
  const g0 = R.grooves[i];
  const g1 = R.grooves[i + 1];
  const L = ringLength(R, i);
  const f = Math.min(1, Math.max(0, x / L));
  const b = g1 ? lerp(g0.b, g1.b, f) : g0.b;
  const xm = Math.min(x, L - x);
  const band = -b * (1 - Math.pow(Math.max(1e-4, Math.sin((Math.PI * xm) / L)), RING_FLAT));
  const ka = th === undefined ? 1 : grooveDepthK(g0, th);
  const ga = ka * g0.d * (1 - smoothstep(0, g0.gw, x));
  const gb = g1 ? (th === undefined ? 1 : grooveDepthK(g1, th)) * g1.d * (1 - smoothstep(0, g1.gw, L - x)) : 0;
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

export const DEFAULT_RINGS = ringLayout();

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
 * @param {{inset?: number, cap?: boolean, flangeFront?: boolean, lid?: boolean}} [o]  lid: closed at the front end (the shadow proxy)
 */
export function buildBodyGeometry(R, r0, r1, tier, radial, o = {}) {
  const inset = o.inset ?? 0;
  const near = tier === 'near';
  const pos = [];
  const nor = [];
  const ring = [];
  const grv = [];
  const arcs = [];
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
  const off = (i, x, th) => {
    const o0 = ringOffset(R, i, x, th);
    if (tier === 'far') {
      // Gentle undulation only: shading carries the rings at a distance.
      return x < 1e-3 ? -0.4 * (R.grooves[i].b + R.grooves[i].d * grooveDepthK(R.grooves[i], th)) : 0;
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
    for (let j = 0; j <= radial; j++) {
      const th = -Math.PI + (j / radial) * TAU;
      const o0 = off(i, x, th) + extraOff - inset;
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
          dO = (ringOffset(R, i, xb, th) - ringOffset(R, i, xa, th)) / Math.max(1e-6, xb - xa);
        }
        nz = -(dR + dO);
        const l = Math.hypot(1, nz);
        ny = 1 / l;
        nz /= l;
      }
      pos.push(th, o0, s);
      nor.push(0, ny, nz);
      ring.push(i + x / L, near ? 1 : 0, L, radFactor);
      grv.push(nearest.gw, nearest.b, nearest.d * grooveDepthK(nearest, th), nearest.seed);
      arcs.push(ringArc(R, i, x) + (sOverride === null ? s - g0.s - x : s - R.end));
    }
  };
  const FLANGE = 0.7;
  let rowCount = 0;
  const flange = (i, x, dir) => {
    addRow(i, x, -FLANGE, [0.2, dir]);
    rowCount++;
  };
  if (o.lid) {
    addRow(rows[0][0], rows[0][1], 0, [0.2, -1], 1e-3);
    rowCount++;
  } else if (o.flangeFront !== false && rows.length) flange(rows[0][0], rows[0][1], -1);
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
  geo.setAttribute('aArc', new THREE.Float32BufferAttribute(arcs, 1));
  geo.setIndex(idx);
  return geo;
}

// ---------------------------------------------------------------------------------------
// Head: four parted jaws, teeth, gullet
// ---------------------------------------------------------------------------------------

/**
 * Jaw numbers the mesh, the teeth and the tests share (design 2, Head). The layout itself, and
 * why the head has it, is in mouth/jawShape.js.
 */
export const LIP = Object.freeze({
  /** The four jaws are one piece from the root ring out to here, metres; past it the clefts gape. */
  WEB: LAYOUT.WEB,
  /** Jaw thickness at the root, extra halfway out, and at the rim, metres: heavy, not a flap. */
  T_ROOT: LAYOUT.T_ROOT,
  T_MID: LAYOUT.T_MID,
  T_RIM: LAYOUT.T_RIM,
  /** How far the long edges of a jaw are rounded off: metres taken from the hide and the gum. */
  EDGE: [1.5, 1.2],
  /** The torn gum along a cleft stands out this far, metres. */
  SIDE: 0.7,
  /** The jaws run on under the end of the body: metres back along it, and metres in under it. */
  SKIRT: [1.8, 1.2],
});
/** Number of jaws: four, uneven (above, right, below, left). Never three. */
export const LOBES = 4;
/** Root radius of the jaws at rest: the floor of the first groove. */
export const LIP_ROOT_R = restRadius(LIP_ROOT_S) - DEFAULT_RINGS.grooves[0].b - DEFAULT_RINGS.grooves[0].d;
/**
 * Root radius of the jaws for a key pose: the head distends as the mouth opens (GAPE), so
 * their root follows the first groove's floor outward.
 * @param {0|1|2} key
 */
export function lipRootRadius(key) {
  return LIP_ROOT_R + restRadius(LIP_ROOT_S) * (GAPE.K[key] - 1);
}
/** The jaws' centre lines and outlines for the rest, half and open poses. */
export const JAWS = createJawShape(LAYOUT, { rootS: LIP_ROOT_S, rootR: GAPE.K.map((k) => restRadius(LIP_ROOT_S) * k) });
/** Mouth-open amount (uJaw) of each key pose. */
export const KEY_JAW = [MOUTH_DEAD, MOUTH_DEAD + 0.5 * (1 - MOUTH_DEAD), 1];
/** Arc position where the gullet ends in the dark. */
export const GULLET_END = 40;
export { MOUTH_DEAD };

/**
 * Relief of the hide on jaw `li`, metres outward from its smooth crown: the jaw muscle over the
 * hinge, cords, rolled folds and calluses. It rises out of the first groove like any other ring,
 * so there is no border between body and jaw. Nothing but that rise at the edges below WEB, where
 * two jaws share their skin.
 * @param {number} li @param {number} a @param {number} y metres out from the root
 */
export function lipRelief(li, a, y) {
  const g = DEFAULT_RINGS.grooves[0];
  const w = (1 - a * a * a * a) * smoothstep(0, 4, y);
  const cords = 0.36 * Math.abs(Math.sin(a * 6.1 + li * 1.9 + 0.12 * y)) - 0.2;
  const folds = 0.3 * Math.abs(Math.sin((Math.PI * (y + 0.6 * Math.sin(a * 3.3 + li * 2))) / 4.6)) - 0.18;
  const lumps = 0.55 * Math.sin(a * 4.4 + li * 2.7 + 1.3) * Math.sin(y * 0.52 + li * 1.7 + a * 1.9);
  return JAWS.muscle(li, a, y) + w * (cords + folds + lumps) - (g.b + g.d) * (1 - smoothstep(0, 1.2, y));
}

/**
 * Point on the hide of jaw `li` (0 top, 1 right, 2 bottom, 3 left) at across `a` (-1..1, +-1 its
 * edges) and `v` (0 root .. 1 rim) for key pose `key` (0 rest, 1 half, 2 open), before its long
 * edges are rounded off, with an outward hint.
 * @param {number} li @param {number} a @param {number} v @param {0|1|2} key
 * @returns {{p: number[], hint: number[], phi: number, y: number}}
 */
export function lipPoint(li, a, v, key) {
  const y = JAWS.metres(li, a, v);
  const c = JAWS.crown(li, a, v, key, lipRelief(li, a, y));
  const hint = [Math.sin(c.phi) * Math.cos(c.al), Math.cos(c.phi) * Math.cos(c.al), Math.sin(c.al)];
  return { p: c.p, hint, phi: c.phi, y };
}

/** Thickness of jaw li at v, metres: even through the web the jaws share, thickest halfway out. */
export function lipThick(li, v) {
  const { len } = JAWS.jaws[li];
  const x = Math.max(0, (v * len - LIP.WEB) / (len - LIP.WEB));
  return lerp(LIP.T_ROOT, LIP.T_RIM, x) + LIP.T_MID * Math.sin(Math.PI * x);
}

/** Hide-side unit normal of a jaw by finite differences, oriented by the analytic hint. */
export function lipFrame(li, a, v, key) {
  const e = 2e-3;
  const P = lipPoint(li, a, v, key);
  const pa1 = lipPoint(li, Math.min(1, a + e), v, key).p;
  const pa0 = lipPoint(li, Math.max(-1, a - e), v, key).p;
  const pv1 = lipPoint(li, a, Math.min(1, v + e), key).p;
  const pv0 = lipPoint(li, a, Math.max(0, v - e), key).p;
  const da = [pa1[0] - pa0[0], pa1[1] - pa0[1], pa1[2] - pa0[2]];
  const dv = [pv1[0] - pv0[0], pv1[1] - pv0[1], pv1[2] - pv0[2]];
  let n = [da[1] * dv[2] - da[2] * dv[1], da[2] * dv[0] - da[0] * dv[2], da[0] * dv[1] - da[1] * dv[0]];
  const l = Math.hypot(n[0], n[1], n[2]);
  if (l < 1e-9) n = P.hint;
  else n = [n[0] / l, n[1] / l, n[2] / l];
  if (n[0] * P.hint[0] + n[1] * P.hint[1] + n[2] * P.hint[2] < 0) n = [-n[0], -n[1], -n[2]];
  const tl = Math.hypot(dv[0], dv[1], dv[2]) || 1;
  // Metres per unit of v (jaw length here) and per unit of a (half the jaw's width here).
  const lenV = tl / (Math.min(1, v + e) - Math.max(0, v - e));
  const lenA = Math.hypot(da[0], da[1], da[2]) / (Math.min(1, a + e) - Math.max(-1, a - e));
  return { p: P.p, n, tv: [dv[0] / tl, dv[1] / tl, dv[2] / tl], phi: P.phi, y: P.y, lenV, lenA };
}

/** Direction out of a jaw's side at edge sg, square to its hide and its length. */
function acrossOf(f, sg) {
  const c = [f.tv[1] * f.n[2] - f.tv[2] * f.n[1], f.tv[2] * f.n[0] - f.tv[0] * f.n[2], f.tv[0] * f.n[1] - f.tv[1] * f.n[0]];
  const sgn = (c[0] * Math.cos(f.phi) - c[1] * Math.sin(f.phi)) * sg < 0 ? -1 : 1;
  const l = Math.hypot(c[0], c[1], c[2]) || 1;
  return [(c[0] * sgn) / l, (c[1] * sgn) / l, (c[2] * sgn) / l];
}

/**
 * Frame with the shared corners welded (below WEB two jaws meet, so their normals there are the
 * mean of both and the skin has no crease) plus the two faces: H on the hide, G on the gum.
 */
function lipSection(li, a, v, key) {
  const f = lipFrame(li, a, v, key);
  let n = f.n;
  const w = smoothstep(0.86, 1, Math.abs(a)) * (1 - smoothstep(LIP.WEB + 1e-6, LIP.WEB + 2, f.y));
  if (w > 0) {
    const sg = a < 0 ? -1 : 1;
    const nb = (li + (sg > 0 ? 1 : 3)) % 4;
    const m = lipFrame(li, sg, v, key).n;
    const o = lipFrame(nb, -sg, Math.min(1, f.y / JAWS.jaws[nb].len), key).n;
    const c = [m[0] + o[0], m[1] + o[1], m[2] + o[2]];
    const cl = Math.hypot(c[0], c[1], c[2]) || 1;
    n = n.map((x, j) => x + (c[j] / cl - x) * w);
    const nl = Math.hypot(n[0], n[1], n[2]) || 1;
    n = n.map((x) => x / nl);
  }
  const e = JAWS.edgeK(li, a, f.y);
  const T = lipThick(li, v);
  const across = acrossOf({ ...f, n }, a < 0 ? -1 : 1);
  // Shut, the hide is too broken to measure the thickness square to it: straight in, or straight back.
  const m = key === 3 ? lipPoint(li, a, v, 3).hint : n;
  const G = f.p.map((x, j) => x - m[j] * (T - LIP.EDGE[1] * e));
  if (key === 3 && li % 2 === 0) {
    // The inner face runs on behind the neighbours (SHUT.LEDGE): sideways, and past the rim.
    const w = smoothstep(LIP.WEB, LIP.WEB + 3, f.y);
    const s = w * Math.pow(Math.abs(a), 5);
    const r = smoothstep(0.75, 1, v) * (1 - Math.pow(Math.abs(a), 8));
    const h = JAWS.shut.heart[li];
    const o = [f.p[0] - h[0], f.p[1] - h[1]];
    const ol = Math.hypot(o[0], o[1]) || 1;
    const pl = Math.hypot(f.p[0], f.p[1]) || 1;
    const sg = a < 0 ? -1 : 1;
    G[0] += (sg * f.p[1] * s * SHUT.LEDGE[0]) / pl + (o[0] / ol) * r * SHUT.LEDGE[1];
    G[1] += (-sg * f.p[0] * s * SHUT.LEDGE[0]) / pl + (o[1] / ol) * r * SHUT.LEDGE[1];
    // Along the flank it lies close under the hide, so the notch at the shoulder has a floor.
    const u = Math.hypot(m[0], m[1]) * s * (T - LIP.EDGE[1] * e - SHUT.LEDGE[3]);
    G[0] += m[0] * u;
    G[1] += m[1] * u;
    G[2] += Math.max(s * (1 - Math.hypot(m[0], m[1])), r) * SHUT.LEDGE[2];
  }
  return {
    ...f,
    n,
    e,
    across,
    H: f.p.map((x, j) => x - n[j] * LIP.EDGE[0] * e),
    G,
  };
}

/** Point and outward direction on the rounded rim, `beta` radians round from the hide (0) to the gum (PI). */
export function lipRimAt(li, a, key, beta) {
  const f = lipSection(li, a, 1, key);
  const r = Math.hypot(f.H[0] - f.G[0], f.H[1] - f.G[1], f.H[2] - f.G[2]) / 2;
  const d = f.n.map((x, j) => x * Math.cos(beta) + f.tv[j] * Math.sin(beta));
  // Torn and lumpy between its two edges, never a smooth roll.
  const s = Math.sin(beta);
  const k = r * (1 + s * (0.14 * Math.sin(a * 13 + li * 2.1 + beta * 2) + 0.1 * Math.sin(a * 29 + li + beta * 5)));
  if (key === 3) {
    // From edge to edge whatever stands between them: the inner face is not square to the hide here.
    const q = Math.min(k, LIP.T_RIM / 2) * s * SHUT.ROLL;
    return { p: [0, 1, 2].map((j) => (f.H[j] + f.G[j]) / 2 + ((f.H[j] - f.G[j]) / 2) * Math.cos(beta) + f.tv[j] * q), d, phi: f.phi };
  }
  return { p: [0, 1, 2].map((j) => (f.H[j] + f.G[j]) / 2 + d[j] * k), d, phi: f.phi };
}

/**
 * Point on the gum wall along a cleft: jaw `li`, edge `sg`, `u` from the hide (0) to the inner
 * face (1), with the wall's frame. The wall swells out of the web as the cleft opens.
 */
/**
 * A point inside the flesh of a jaw: `y` metres out along it, `u` of the way from the hide to the
 * gum. Teeth are rooted here.
 */
export function lipDeepAt(li, a, y, key, u) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const v = (lo + hi) / 2;
    if (JAWS.metres(li, a, v) < y) lo = v;
    else hi = v;
  }
  const f = lipSection(li, a, lo, key);
  return f.H.map((x, j) => x + (f.G[j] - x) * u);
}

/**
 * Where a front tooth's root goes when the jaws shut: the same place in the flesh (less deep: it
 * is bared to the outside), the hide normal and the way across the nearest seam.
 */
export function shutRootAt(li, a, y, u, onRim) {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const v = (lo + hi) / 2;
    if (JAWS.metres(li, a, v) < y) lo = v;
    else hi = v;
  }
  // A rim tooth in a tear is rooted far back from the plain rim line; shut, it stands at the rim.
  if (onRim) lo = Math.max(lo, 0.9);
  const f = lipSection(li, a, lo, 3);
  const c = f.H.map((x, i) => x + (f.G[i] - x) * u);
  let t = f.tv;
  if (onRim) {
    const [p, q] = [lipPoint(li, Math.max(-1, a - 0.06), 1, 3).p, lipPoint(li, Math.min(1, a + 0.06), 1, 3).p];
    t = q.map((x, i) => x - p[i]);
  }
  let o = [t[1] * f.n[2] - t[2] * f.n[1], t[2] * f.n[0] - t[0] * f.n[2], t[0] * f.n[1] - t[1] * f.n[0]];
  const l = Math.hypot(o[0], o[1], o[2]) || 1;
  const h = JAWS.shut.heart[li];
  const e = onRim ? lipPoint(li, a, 1, 3).p : f.p;
  const s = (o[0] * (e[0] - h[0]) + o[1] * (e[1] - h[1])) / l < 0 ? -l : l;
  o = o.map((x) => x / s);
  const tl = Math.hypot(t[0], t[1], t[2]) || 1;
  return { c, n: f.n, across: o, along: t.map((x) => x / tl) };
}

export function lipSideAt(li, sg, v, key, u) {
  const f = lipSection(li, sg, v, key);
  const b = LIP.SIDE * 4 * u * (1 - u) * smoothstep(LIP.WEB, LIP.WEB + 3, f.y) * (0.75 + 0.5 * Math.sin(f.y * 1.9 + li * 2 + sg));
  return { p: f.H.map((x, j) => x + (f.G[j] - x) * u + f.across[j] * b), n: f.n, tv: f.tv, across: f.across, phi: f.phi, y: f.y };
}

/**
 * Continuous tooth-row index at v on a jaw's inner face (0 at the front row, rising toward
 * the hinge): the gum ridges run under the rows of teeth.
 * @param {number} v
 */
export function gumRow(v) {
  const V = TOOTH_RINGS.lipV;
  const n = V.length;
  if (v >= V[0]) return -(v - V[0]) / (V[0] - V[1]);
  for (let i = 0; i < n - 1; i++) {
    if (v >= V[i + 1]) return i + (V[i] - v) / (V[i] - V[i + 1]);
  }
  return n - 1 + (V[n - 1] - v) / (V[n - 2] - V[n - 1]);
}

/**
 * Skin coordinates on a jaw: metres round the body and metres forward from the root, the same
 * measure as the body's own, so the skin runs on without a border and keeps its size; it goes on
 * over the rim and down the inside.
 * @param {number} li @param {number} a @param {number} y
 * @param {number} inside 0 hide face .. 1 gum face (across the rounded rim)
 */
export function lipSkin(li, a, y, inside) {
  const far = inside >= 1 ? 2 * (JAWS.length(li, a) - y) : 0;
  return [JAWS.azimuth(li, a, 0, y) * restRadius(LIP_ROOT_S), y + inside * (Math.PI / 2) * LIP.T_RIM + far];
}

/** Unit normal of a surface point(u, v) by central differences, on the side of `hint`. */
function surfaceNormal(point, u, v, hint) {
  const e = 4e-3;
  const a1 = point(Math.min(1, u + e), v);
  const a0 = point(Math.max(0, u - e), v);
  const b1 = point(u, Math.min(1, v + e));
  const b0 = point(u, Math.max(0, v - e));
  const A = a1.map((x, j) => x - a0[j]);
  const B = b1.map((x, j) => x - b0[j]);
  const n = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
  const l = Math.hypot(n[0], n[1], n[2]);
  if (l < 1e-9) return hint;
  const sg = n[0] * hint[0] + n[1] * hint[1] + n[2] * hint[2] < 0 ? -l : l;
  return n.map((x) => x / sg);
}

/** Jaw grid resolution per preset (across, root-to-rim, rim rows). */
export const LIP_GRID = { low: [9, 9, 3], medium: [14, 14, 4], high: [28, 22, 7], ultra: [36, 30, 9] };

/** Rows past the web on Low, as shares of the way to the rim (the shoulder: SHUT.BEND). */
const LOW_ROWS = [0.17, 0.31, 0.41, 0.58, 0.8, 1];

/**
 * Rows of a jaw as v: the web rows sit at the same metres on every jaw (neighbours share those
 * points), the rest are spread evenly out to the rim.
 * @param {number} li @param {number} nv
 */
export function lipRows(li, nv) {
  const web = nv < 12 ? [0, 0.8, LIP.WEB] : [0, 0.45, 1.3, LIP.WEB];
  const vw = JAWS.webV(li);
  const out = web.map((y) => y / JAWS.jaws[li].len);
  const n = nv - web.length;
  // Few rows go where the jaw breaks over its shoulder when it shuts, and toward the rim.
  const few = n === LOW_ROWS.length;
  for (let k = 1; k <= n; k++) out.push(k === n ? 1 : vw + (1 - vw) * (few ? LOW_ROWS[k - 1] : k / n));
  return { v: out, web: web.length - 1 };
}

/**
 * Columns across a jaw as u (0..1): the corners of its torn rim, then the widest gaps halved until
 * there are `na`. With fewer columns than corners the shallowest corners are left out.
 * @param {number} li @param {number} na
 */
export function lipCols(li, na) {
  const R = RIM[li].map((p) => [...p]);
  while (R.length > na) {
    let k = 1;
    let least = Infinity;
    for (let i = 1; i < R.length - 1; i++) {
      const f = (R[i][0] - R[i - 1][0]) / (R[i + 1][0] - R[i - 1][0]);
      const h = Math.abs(R[i][1] - R[i - 1][1] - (R[i + 1][1] - R[i - 1][1]) * f);
      if (h < least) [k, least] = [i, h];
    }
    R.splice(k, 1);
  }
  const a = R.map((p) => p[0]);
  while (a.length < na) {
    let k = 0;
    for (let i = 0; i + 1 < a.length; i++) if (a[i + 1] - a[i] > a[k + 1] - a[k] + 1e-9) k = i;
    a.splice(k + 1, 0, (a[k] + a[k + 1]) / 2);
  }
  return a.map((x) => (x + 1) / 2);
}

/**
 * The four jaws with their three key poses: hide face, gum face, a rounded torn rim, and the gum
 * walls along the clefts.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 */
export function buildLipGeometry(preset) {
  const [na, nv, nr] = LIP_GRID[preset] || LIP_GRID.medium;
  const P = [[], [], [], []];
  const N = [[], [], [], []];
  const lobe = [];
  let li = 0;
  const lipA = [];
  const gum = [];
  const uv = [];
  const skin = [];
  const idx = [];
  let count = 0;
  /** Rows of columns; faces wound to agree with the stored normals of the open pose. */
  const grid = (us, vs, fn) => {
    const base = count;
    const cols = us.length;
    const rows = vs.length;
    for (const v of vs) {
      for (const u of us) {
        const out = fn(u, v);
        lobe.push(li);
        for (let k = 0; k < 4; k++) {
          P[k].push(...out.p[k]);
          N[k].push(...out.n[k]);
        }
        lipA.push(...out.lip);
        gum.push(out.gum ?? -1);
        uv.push(...out.uv);
        skin.push(...out.skin);
        count++;
      }
    }
    let vote = 0;
    const Q = P[2];
    const M = N[2];
    const tri = (a, b, c) => {
      const e1 = [Q[b] - Q[a], Q[b + 1] - Q[a + 1], Q[b + 2] - Q[a + 2]];
      const e2 = [Q[c] - Q[a], Q[c + 1] - Q[a + 1], Q[c + 2] - Q[a + 2]];
      vote += (e1[1] * e2[2] - e1[2] * e2[1]) * M[a] + (e1[2] * e2[0] - e1[0] * e2[2]) * M[a + 1] + (e1[0] * e2[1] - e1[1] * e2[0]) * M[a + 2];
    };
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = (base + j * cols + i) * 3;
        tri(a, a + 3, a + cols * 3);
        tri(a + 3, a + cols * 3 + 3, a + cols * 3);
      }
    }
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = base + j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        if (vote > 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
  };
  const even = (n) => Array.from({ length: n }, (_, i) => i / (n - 1));
  const unit = (n) => {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    return n.map((x) => x / l);
  };
  const dorsal = (phi) => 0.5 + 0.5 * Math.cos(phi);
  // Rest, half, open and shut.
  const keys = /** @type {(0|1|2|3)[]} */ ([0, 1, 2, 3]);
  // Texture address along the jaw, metres: the body map reaches 24 m ahead of the root.
  const uy = (y) => Math.min(23.9, y);
  const starts = [];
  for (li = 0; li < 4; li++) {
    starts.push(idx.length);
    const R = lipRows(li, nv);
    // Closer columns toward the edges, where the jaw rounds off.
    const cols = lipCols(li, na);
    // The rounded edges turn their normals out toward the cleft.
    const face = (gumSide) => (u, v) => {
      const a = 2 * u - 1;
      const F = keys.map((k) => lipSection(li, a, v, k));
      const s = gumSide ? -1 : 1;
      return {
        p: F.map((f) => (gumSide ? f.G : f.H)),
        n: F.map((f) => unit(f.n.map((x, j) => s * x + 1.3 * f.e * f.across[j]))),
        lip: [dorsal(F[0].phi), gumSide ? 1 : 0, v, a],
        gum: gumSide ? gumRow(v) : -1,
        uv: [F[0].phi, uy(F[0].y)],
        skin: lipSkin(li, a, F[0].y, gumSide ? 1 : 0),
      };
    };
    const rim = (u, b) => {
      const a = 2 * u - 1;
      const F = keys.map((k) => lipRimAt(li, a, k, b * Math.PI));
      const y = JAWS.metres(li, a, 1);
      return { p: F.map((f) => f.p), n: F.map((f, k) => surfaceNormal((uu, bb) => lipRimAt(li, 2 * uu - 1, /** @type {0|1|2} */ (k), bb * Math.PI).p, u, b, f.d)), lip: [dorsal(F[0].phi), b, 1, a], uv: [F[0].phi, uy(y + b * 2)], skin: lipSkin(li, a, y, b * 0.999) };
    };
    // Gum walls along the clefts (from the web out: further back the jaws are one piece).
    const side = (sg) => (u, v) => {
      const F = keys.map((k) => lipSideAt(li, sg, v, k, u));
      const t = 1.1 * (1 - 2 * u);
      return {
        p: F.map((f) => f.p),
        n: F.map((f) => unit(f.across.map((x, j) => x + t * f.n[j]))),
        lip: [dorsal(F[0].phi), 0.45 + 0.55 * u, v, sg],
        gum: -0.5,
        uv: [F[0].phi, uy(F[0].y)],
        skin: [lipSkin(li, sg, F[0].y, 0)[0] + sg * u * 3, F[0].y],
      };
    };
    // The end of a cleft wall: a fan from its middle to the rim's curve.
    const cap = (sg) => (u, b) => {
      const M = keys.map((k) => lipSideAt(li, sg, 1, k, 0.5));
      const E = keys.map((k) => lipRimAt(li, sg, k, b * Math.PI));
      return {
        p: M.map((m, k) => m.p.map((x, j) => x + (E[k].p[j] - x) * u)),
        n: M.map((m, k) => unit(m.across.map((x, j) => x + 0.8 * u * E[k].d[j]))),
        lip: [dorsal(M[0].phi), 0.45 + 0.55 * b, 1, sg],
        gum: -0.5,
        uv: [M[0].phi, uy(M[0].y + b * 2)],
        skin: [lipSkin(li, sg, M[0].y, 0)[0] + sg * b * 3, M[0].y + u * 2],
      };
    };
    grid(cols, R.v, face(false));
    // A skirt under the end of the body: the tube and the jaws have different corners round the
    // neck, so their edges cannot meet; from behind one looks through the crack onto this.
    grid(cols, [0, 1], (u, b) => {
      const a = 2 * u - 1;
      const F = keys.map((k) => lipSection(li, a, 0, k));
      return {
        p: F.map((f) => {
          const r = Math.hypot(f.p[0] / 1.06, f.p[1] / 0.94);
          return [f.p[0] * (1 - (b * LIP.SKIRT[1]) / r), f.p[1] * (1 - (b * LIP.SKIRT[1]) / r), f.p[2] + b * LIP.SKIRT[0]];
        }),
        n: F.map((f) => f.n),
        lip: [dorsal(F[0].phi), 0, 0, a],
        uv: [F[0].phi, -b * LIP.SKIRT[0]],
        skin: [lipSkin(li, a, 0, 0)[0], -b * LIP.SKIRT[0]],
      };
    });
    grid(cols, R.v, face(true));
    grid(cols, even(nr), rim);
    for (const sg of [1, -1]) {
      grid([0, 0.5, 1], R.v.slice(R.web), side(sg));
      grid([0, 1], even(nr), cap(sg));
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P[0], 3));
  geo.setAttribute('aMid', new THREE.Float32BufferAttribute(P[1], 3));
  geo.setAttribute('aOpen', new THREE.Float32BufferAttribute(P[2], 3));
  // Shut pose, and which jaw the vertex belongs to: every jaw shuts in its own time.
  geo.setAttribute('aShut', new THREE.Float32BufferAttribute(lobe.flatMap((l, i) => [P[3][i * 3], P[3][i * 3 + 1], P[3][i * 3 + 2], l]), 4));
  geo.setAttribute('aNShut', new THREE.Float32BufferAttribute(N[3], 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(N[0], 3));
  geo.setAttribute('aNMid', new THREE.Float32BufferAttribute(N[1], 3));
  geo.setAttribute('aNOpen', new THREE.Float32BufferAttribute(N[2], 3));
  geo.setAttribute('aLip', new THREE.Float32BufferAttribute(lipA, 4));
  geo.setAttribute('aGum', new THREE.Float32BufferAttribute(gum, 1));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aSkin', new THREE.Float32BufferAttribute(skin, 2));
  geo.setIndex(idx);
  geo.userData.jaws = [...starts, idx.length];
  return geo;
}

/**
 * Is a tooth's foot (all but its outer edge) inside a jaw? For placing them: a foot outside is a tooth in the air. It
 * asks the drawn jaws of the presets in the three key poses: from a point in the flesh a ray
 * straight ahead leaves through the hide an odd number of times (never back through the open root).
 * @returns {(li: number, C: number[][], D: number[][], rb: number) => boolean}
 */
/** The jaws the teeth were fitted to, by preset: the mesh takes its own from here, not built twice. */
const laidLips = new Map();
function footing() {
  // Triangles of each jaw and pose by the 2 m squares, seen from ahead, that they lie in.
  const cell = (x, y) => (Math.floor(x / 2) + 64) * 128 + Math.floor(y / 2) + 64;
  const sets = ['high', 'medium', 'low'].map((p) => {
    const g = buildLipGeometry(/** @type {any} */ (p));
    laidLips.set(p, g);
    const I = g.index.array;
    const J = g.userData.jaws;
    return ['position', 'aMid', 'aOpen'].map((k) => {
      const P = g.getAttribute(k).array;
      return [0, 1, 2, 3].map((li) => {
        const bins = new Map();
        for (let t = J[li]; t < J[li + 1]; t += 3) {
          const [a, b, c] = [I[t] * 3, I[t + 1] * 3, I[t + 2] * 3];
          const y1 = Math.max(P[a + 1], P[b + 1], P[c + 1]);
          const x1 = Math.max(P[a], P[b], P[c]);
          for (let x = Math.floor(Math.min(P[a], P[b], P[c]) / 2) * 2; x <= x1; x += 2) {
            for (let y = Math.floor(Math.min(P[a + 1], P[b + 1], P[c + 1]) / 2) * 2; y <= y1; y += 2) {
              const k2 = cell(x, y);
              if (!bins.has(k2)) bins.set(k2, []);
              bins.get(k2).push(P[a], P[a + 1], P[a + 2], P[b], P[b + 1], P[b + 2], P[c], P[c + 1], P[c + 2]);
            }
          }
        }
        return bins;
      });
    });
  });
  const odd = (S, li, key, x, y, z) => {
    const T = S[key][li].get(cell(x, y));
    let n = 0;
    for (let t = 0; T && t < T.length; t += 9) {
      const [ax, ay, bx, by, cx, cy] = [T[t] - x, T[t + 1] - y, T[t + 3] - x, T[t + 4] - y, T[t + 6] - x, T[t + 7] - y];
      const u = bx * cy - by * cx;
      const v = cx * ay - cy * ax;
      const w = ax * by - ay * bx;
      if ((u < 0 || v < 0 || w < 0) && (u > 0 || v > 0 || w > 0)) continue;
      const D = u + v + w;
      if (D !== 0 && (u * T[t + 2] + v * T[t + 5] + w * T[t + 8]) / D < z) n++;
    }
    return n % 2 === 1;
  };
  return (li, C, D, rb) => {
    for (let key = 0; key < 3; key++) {
      const [c, d] = [C[key], D[key]];
      const e = Math.abs(d[1]) < 0.8 ? [d[2], 0, -d[0]] : [0, -d[2], d[1]];
      const el = Math.hypot(e[0], e[1], e[2]);
      const s = e.map((x) => x / el);
      const t = [d[1] * s[2] - d[2] * s[1], d[2] * s[0] - d[0] * s[2], d[0] * s[1] - d[1] * s[0]];
      for (const S of sets) {
        if (!odd(S, li, key, c[0], c[1], c[2])) return false;
        for (let i = 0; i < 6; i++) {
          const [x, y] = [Math.cos((i * TAU) / 6) * rb * 0.62, Math.sin((i * TAU) / 6) * rb * 0.62];
          if (!odd(S, li, key, c[0] + s[0] * x + t[0] * y, c[1] + s[1] * x + t[1] * y, c[2] + s[2] * x + t[2] * y)) return false;
        }
      }
    }
    return true;
  };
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
 * Point [x, y] on the gullet wall at angle th from the back. Never a round pipe seen down its axis:
 * past the hinge it turns wide and lopsided, bulges in where the throat muscles lie, and sinks to
 * one side, so its ribs and its rows of teeth are no concentric rings round a hole.
 * @param {number} th @param {number} s @param {number} [out] metres outward
 */
export function gulletWall(th, s, out = 0) {
  const m = smoothstep(LIP_ROOT_S + 0.5, 15, s);
  const w = 0.1 * Math.cos(2 * th) + 0.09 * Math.sin(3 * th + 0.9) + 0.05 * Math.cos(5 * th + 2.1 + 0.05 * s);
  const r = gulletRadius(s) * (1 - 0.06 * m - m * w) + out;
  const d = smoothstep(LIP_ROOT_S, 34, s);
  return [Math.sin(th) * r * 1.06 - 2.4 * d, Math.cos(th) * r * 0.94 - 5 * d];
}

/**
 * Teeth (design 2, Head, revised; docs/notes/v2-mouth.md section 3): the mouth is full of
 * thick, curved, opaque teeth in spiral rows on the inner face of every lobe and on down the
 * throat. The lattice is in mouth/toothLayout.js; these are the drawing numbers.
 */
export const TEETH = Object.freeze({
  ...TOOTH_SPEC,
  /** Share of the teeth drawn per preset (the first teeth of the list, evenly spread). */
  SHARE: TOOTH_LOD.SHARE,
});

/** Points at heights `ys` (0..1) on the curved axis of a tooth: base c, direction d (the shader's curve). */
export function toothAxis(c, d, len, ys) {
  const g = [-c[0], -c[1], Math.max(c[2], TOOTH_AIM[0]) + TOOTH_AIM[1] - c[2]];
  const gd = g[0] * d[0] + g[1] * d[1] + g[2] * d[2];
  const b = g.map((x, i) => x - d[i] * gd);
  const k = TOOTH_CURVE / (Math.hypot(b[0], b[1], b[2]) || 1);
  return ys.map((y) => [0, 1, 2].map((i) => c[i] + (d[i] * y + b[i] * Math.pow(y, TOOTH_CURVE_POW) * k) * len));
}

/**
 * Does the outer part of a tooth come out through the hide of a jaw? The curve of the shader's
 * tooth against a coarse sheet of every jaw's hide, rolled a little way over the torn rim. (A
 * tooth lying half in the gum is fine, that is where they grow.)
 * @returns {(c: number[], d: number[], len: number, key: 0|1|2) => boolean}
 */
function hidePiercing() {
  const NV = 18;
  // The three key poses and the two half-way between them: the blend is not straight.
  const POSES = [0, 0.25, 0.5, 0.75, 1].map((t) => [(1 - t) * (1 - 2 * t), 4 * t * (1 - t), t * (2 * t - 1)]);
  const mix = (w, k) => [0, 1, 2].map((i) => w[0] * k[0][i] + w[1] * k[1][i] + w[2] * k[2][i]);
  const keys = /** @type {(0|1|2)[]} */ ([0, 1, 2]);
  const grids = [0, 1, 2, 3].map((li) => {
    const cols = lipCols(li, 28).map((u) => 2 * u - 1);
    return Array.from({ length: NV + 4 }, (_, j) =>
      cols.map((a) => keys.map((key) => (j <= NV ? lipSection(li, a, 0.06 + (0.94 * j) / NV, key).H : lipRimAt(li, a, key, 0.4 * (j - NV)).p))));
  });
  const sheets = POSES.map((w) => {
    const T = [];
    for (let li = 0; li < 4; li++) {
      const NA = grids[li][0].length - 1;
      const row = (j) => grids[li][j].map((k) => mix(w, k));
      let lo = row(0);
      for (let j = 1; j <= NV + 3; j++) {
        const hi = row(j);
        for (let i = 0; i < NA; i++) for (const t of [[lo[i], lo[i + 1], hi[i]], [lo[i + 1], hi[i + 1], hi[i]]]) {
          const [a, b, c] = t;
          T.push(...a, b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]);
        }
        lo = hi;
      }
    }
    return new Float32Array(T);
  });
  return (C, D, len, y0) => POSES.some((w, pose) => {
    const d = mix(w, D);
    const l = Math.hypot(d[0], d[1], d[2]);
    const P = toothAxis(mix(w, C), d.map((x) => x / l), len, [0, 0.25, 0.5, 0.75, 1].map((x) => y0 + (1 - y0) * x));
    const T = sheets[pose];
    for (let t = 0; t < T.length; t += 9) {
      if (Math.abs(T[t] - P[1][0]) > 7 || Math.abs(T[t + 1] - P[1][1]) > 7 || Math.abs(T[t + 2] - P[1][2]) > 7) continue;
      const [ux, uy, uz, vx, vy, vz] = [T[t + 3], T[t + 4], T[t + 5], T[t + 6], T[t + 7], T[t + 8]];
      for (let s = 1; s < P.length; s++) {
        const [o, e] = [P[s - 1], P[s]];
        const [dx, dy, dz] = [e[0] - o[0], e[1] - o[1], e[2] - o[2]];
        const [hx, hy, hz] = [dy * vz - dz * vy, dz * vx - dx * vz, dx * vy - dy * vx];
        const D = ux * hx + uy * hy + uz * hz;
        if (Math.abs(D) < 1e-9) continue;
        const [sx, sy, sz] = [o[0] - T[t], o[1] - T[t + 1], o[2] - T[t + 2]];
        const p = (sx * hx + sy * hy + sz * hz) / D;
        if (p < 0 || p > 1) continue;
        const [qx, qy, qz] = [sy * uz - sz * uy, sz * ux - sx * uz, sx * uy - sy * ux];
        const q = (dx * qx + dy * qy + dz * qz) / D;
        if (q < 0 || p + q > 1) continue;
        const r = (vx * qx + vy * qy + vz * qz) / D;
        if (r >= 0 && r <= 1) return true;
      }
    }
    return false;
  });
}

/**
 * Tooth placements for the Waker's lips and gullet (see mouth/toothLayout.js).
 * @param {number} [seed]
 */
export function toothLayout(seed = 5) {
  return buildToothLayout({ lipFrame, lipThick, lipRimAt, lipSideAt, lipDeepAt, jaws: JAWS.jaws, jawLength: JAWS.length, gulletWall, gapeAt, keyJaw: KEY_JAW, hingeS: LIP_ROOT_S, trunkR: restRadius(LIP_ROOT_S), toothAxis, shutRootAt, pierces: hidePiercing(), rooted: footing() }, seed);
}

/** Tooth mesh resolution per preset: [around, along]; FAR is the cheap distant tooth. */
export const TOOTH_GRID = { low: [5, 2], medium: [6, 3], high: [9, 4], ultra: [10, 5], far: [5, 2] };
/** Tooth section: across the curve, as a share of the width along it (oval, 1 : 0.78). */
export const TOOTH_OVAL = 0.78;

/** Shared instanced attributes of one layout (near and far geometries use the same buffers). */
export function toothInstanceAttributes(L) {
  const ia = (arr, k) => new THREE.InstancedBufferAttribute(arr, k);
  return { iC0: ia(L.C[0], 3), iC1: ia(L.C[1], 3), iC2: ia(L.C[2], 3), iD0: ia(L.D[0], 3), iD1: ia(L.D[1], 3), iD2: ia(L.D[2], 3), iS: ia(L.S, 4), iC3: ia(L.C[3], 4), iD3: ia(L.D[3], 4) };
}

/**
 * Instanced teeth: one short thick cone of unit base radius and unit height along +y, oval
 * in section, with a gum collar and a blunt worn tip; the shader curves it toward the throat.
 * @param {'low'|'medium'|'high'|'ultra'|'far'} preset  'far' builds the cheap distant tooth
 * @param {ReturnType<typeof toothLayout>} L
 * @param {ReturnType<typeof toothInstanceAttributes>} [attrs]  share buffers with another geometry
 */
export function buildToothGeometry(preset, L, attrs) {
  const [ar, rr] = TOOTH_GRID[preset] || TOOTH_GRID.medium;
  const pos = [];
  const nor = [];
  const idx = [];
  for (let j = 0; j <= rr; j++) {
    const t = j / rr;
    // Gum collar, thick root, then an even taper to a point: never a rounded peg.
    const r = j === rr ? 0.02 : (1 + 0.16 * Math.exp(-t * 9)) * Math.pow(1 - Math.pow(t, 1.35), 0.85);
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
  const A = attrs || toothInstanceAttributes(L);
  for (const k of Object.keys(A)) geo.setAttribute(k, A[k]);
  geo.instanceCount = L.front + Math.round((L.count - L.front) * (TEETH.SHARE[preset] ?? 1));
  return geo;
}

/** Spine-space rim points per lobe for the lip-sand effects: across positions. */
export const RIM_A = [-0.8, -0.4, 0, 0.4, 0.8];

/**
 * Rim points of the four lobes (the middle of the rolled rim) for the three key poses:
 * Float32Array(4 lobes x 5 points x 3 poses x 3), pose-major.
 */
export function lipRimKeys() {
  const out = new Float32Array(4 * RIM_A.length * 3 * 4);
  let o = 0;
  for (let key = 0; key < 4; key++) {
    for (let li = 0; li < 4; li++) {
      for (const a of RIM_A) {
        const f = lipFrame(li, a, 1, /** @type {0|1|2|3} */ (key));
        const T = lipThick(li, 1) * 0.5;
        out[o++] = f.p[0] - f.n[0] * T;
        out[o++] = f.p[1] - f.n[1] * T;
        out[o++] = f.p[2] - f.n[2] * T;
      }
    }
  }
  return out;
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
    // Ribs of uneven height that wander and run out: folds of a throat, not rings.
    const wave = s + 0.5 * Math.sin(2 * th + 0.6) + 0.3 * Math.sin(5 * th + 0.21 * s);
    const rib = (0.14 + 0.12 * Math.sin(3 * th + 0.4 * s)) * (1 - Math.cos((wave / GULLET_RIB) * TAU)) * smoothstep(LIP_ROOT_S, LIP_ROOT_S + 2, s);
    return [...gulletWall(th, Math.max(LIP_ROOT_S, s), rib + 0.5 * (1 - smoothstep(sA, LIP_ROOT_S, s))), s];
  }, { orient: (p, u) => [-Math.sin(u * TAU), -Math.cos(u * TAU), 0], part: (u, v) => [0, 0, smoothstep(LIP_ROOT_S, GULLET_END, sA + (GULLET_END - sA) * v), 0], uvScale: [gulletRadius(LIP_ROOT_S) * TAU, len] });
  // The end, far down in the dark.
  const Rp = gulletRadius(GULLET_END) + 0.3;
  b.grid(Math.round(16 * q) + 1, 3, (u, v) => {
    const c = gulletWall(u * TAU, GULLET_END, 0.9);
    const o = [-2.4, -5];
    return [o[0] + (c[0] - o[0]) * (1 - v), o[1] + (c[1] - o[1]) * (1 - v), GULLET_END - 0.6 + 2.5 * v];
  }, { orient: () => [0, 0, -1], part: () => [1, 0, 1, 0], uvScale: [Rp * TAU * 0.5, Rp] });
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

/** Stones caught in the grooves near the saddle, per preset. */
export const STONES = Object.freeze({ low: 0, medium: 60, high: 180, ultra: 300 });

/**
 * Where the stones lie: in grooves within 14 m of the saddle (the skin map has no deep relief
 * there, so they rest on the hide), more of them on top, none by the harness or underfoot.
 * @param {'low'|'medium'|'high'|'ultra'} preset
 * @returns {{s: number, th: number, r: number, size: number, stretch: number, seed: number, col: number[]}[]}
 */
export function grooveStones(preset, R = DEFAULT_RINGS) {
  const rand = rng(4242);
  const cols = ['#7d6f5e', '#94836b', '#5d5348', '#a8977c', '#6f5a48'].map(srgb);
  const gs = R.grooves.filter((g) => Math.abs(g.s - WORM.SADDLE_S) < 14 && Math.abs(g.s - SAIL.groove) > 0.8);
  const out = [];
  for (let k = 0; out.length < (STONES[preset] ?? 0) && k < 4000; k++) {
    const g = gs[Math.floor(rand() * gs.length)];
    const u = 2 * rand() - 1;
    const th = 0.8 * Math.sign(u) * Math.pow(Math.abs(u), 1.3);
    const size = 0.035 + 0.2 * Math.pow(rand(), 3.2);
    const off = (rand() - 0.5) * 1.1 * g.gw;
    const seed = rand();
    const stretch = 1 + 0.5 * rand();
    const col = cols[Math.floor(rand() * cols.length)];
    // The Caller stands, walks and kneels on the crown round the pad.
    if (Math.abs(th) < 0.17 && Math.abs(g.s - WORM.SADDLE_S) < 7.5) continue;
    const s = g.s + grooveWaver(g, th) + off;
    const i = ringAt(R, s);
    const r = restRadius(s) + ringOffset(R, i, Math.max(0, s - R.grooves[i].s), th) + 0.25 * size;
    out.push({ s, th, r, size, stretch, seed, col });
  }
  return out;
}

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
  // Stones and grit caught in the ring grooves round the saddle: something of known size next
  // to the rider. Clear of the harness, the hooks, the pad and where the Caller stands.
  for (const st of grooveStones(preset, R)) {
    const n = [Math.sin(st.th), Math.cos(st.th)];
    const c = ell(st.th, st.r, st.s);
    b.grid(6, 4, (u, v) => {
      const a = u * TAU;
      const e = (v - 0.5) * Math.PI;
      const h = Math.sin((Math.floor(u * 5 + 0.5) % 5) * 12.9 + Math.floor(v * 3 + 0.5) * 78.2 + st.seed * 437) * 43758.5;
      const rr = st.size * (0.62 + 0.72 * (v === 0 || v === 1 ? 0.4 : h - Math.floor(h)));
      const x = Math.cos(a) * Math.cos(e) * rr * st.stretch;
      const z = Math.sin(a) * Math.cos(e) * rr;
      const y = Math.sin(e) * rr * 0.72;
      return [c[0] + n[1] * x + n[0] * y, c[1] - n[0] * x + n[1] * y, c[2] + z];
    }, { orient: (p) => [p[0] - c[0], p[1] - c[1], p[2] - c[2]], part: () => [5, 0, st.seed, 0], col: () => st.col, uvScale: [1, 1] });
  }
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
 * Create the Waker mesh group. It joins the scene hidden, at once: the loading screen compiles and
 * draws what is hidden in the scene (core/preload-warm.js). While it was added on the first call,
 * its eight programs compiled inside that frame, a freeze of over three seconds.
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
  const teethA = toothInstanceAttributes(teethL);
  // Lip rim points (spine space) for the lip-sand effects: key poses and this frame's blend.
  const rimKeys = lipRimKeys();
  const lipRim = new Float32Array(rimKeys.length / 4);
  /** Scratch points of the bite, so it leaves no garbage. */
  const rimQ = [0, 0, 0];
  const rimS = [0, 0, 0];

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
      const o = { cap: r1 === R.count };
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
    lips: laidLips.get(preset) ?? buildLipGeometry(preset),
    teeth: buildToothGeometry(preset, teethL, teethA),
    teethFar: buildToothGeometry('far', teethL, teethA),
    throat: buildThroatGeometry(preset),
    rig: buildRigGeometry(preset, R),
  };
  laidLips.clear();
  const lips = make(geos.lips, mats.lip, 'lips', true);
  const teeth = make(geos.teeth, mats.tooth, 'teeth');
  teeth.visible = false;
  const throat = make(geos.throat, mats.flesh, 'throat');
  const rig = make(geos.rig, mats.rig, 'rig', true);

  // Shadow proxy: the whole body at the far tier, inset 0.3 m, seen only by the sun's shadow
  // cameras (layer SHADOW_LAYER), one draw per cascade. Only faces turned from the sun cast, so it
  // has a lid at the front: without one a low sun behind the head shone in through the near flank
  // and out through the open mouth, a bright striped band across the head's shadow.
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
    proxyGeo = buildBodyGeometry(R, 0, R.count, p === 'high' || p === 'ultra' ? 'mid' : 'far', RADIAL.far[p], { inset: 0.3, cap: true, lid: true });
    proxy.geometry = proxyGeo;
  }
  buildProxy(preset);

  ctx.scene?.add(group);
  // From the start, so that the proxy's shadow program is warmed as well.
  ctx.systems?.world?.sky?.sun?.shadow?.camera.layers.enable(SHADOW_LAYER);

  const u = mats.uniforms;
  const data = mats.spineData;
  const ROW = SPINE_NODES * 4;

  // Identity glow drivers: the horn call and the roar light the grooves for a while.
  let callT = 0;
  const offHorn = ctx.events?.on?.('horn:sound', (e) => { if (e?.ok !== false) callT = 4; }); // v2-callride: a refused call does not light the grooves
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
    const ns = buildToothGeometry(p, teethL, teethA);
    const nt = buildThroatGeometry(p);
    const nr = buildRigGeometry(p, R);
    lips.geometry = nl;
    if (teeth.geometry === geos.teeth) teeth.geometry = ns;
    throat.geometry = nt;
    rig.geometry = nr;
    // The instanced attributes are shared with teethFar and the new near tooth: take them off
    // the old geometry first so its dispose frees only its own position, normal and index.
    for (const k of Object.keys(teethA)) geos.teeth.deleteAttribute(k);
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
  /** Last frame's tooth tier (hysteresis on the near/far swap). @type {'near'|'far'|'none'} */
  let toothTier = 'none';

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
      // Teeth and gullet: always drawn, through the gaps of shut jaws too; fewer, cheaper and fatter teeth
      // with distance; from behind only the big front teeth that cross the clefts
      // (mouth/mouthLod.js).
      const jaw = Math.max(u.uJaw.value, u.uJawLow.value);
      const fx = data[ROW];
      const fy = data[ROW + 1];
      const fz = data[ROW + 2];
      u.uMouthAxis.value.set(fx, fy, fz);
      const d = camLocal.length();
      const facing = d > 1e-6 ? (camLocal.x * fx + camLocal.y * fy + camLocal.z * fz) / d : 1;
      const td = toothDraw(preset, jaw, d, facing, teethL.count, toothTier, teethL.front);
      toothTier = td.tier;
      throat.visible = facing >= TOOTH_LOD.BEHIND[1];
      teeth.visible = td.count > 0;
      if (td.count > 0) {
        const g = td.tier === 'far' ? geos.teethFar : geos.teeth;
        if (teeth.geometry !== g) teeth.geometry = g;
        /** @type {any} */ (g).instanceCount = td.count;
        u.uToothFat.value = td.fat;
      }
      // Lip rim points for this frame's pose (same blend as the shader's wkLag).
      const tj = Math.min(1, Math.max(0, (u.uJaw.value - MOUTH_DEAD) / (1 - MOUTH_DEAD)));
      const w0 = (1 - tj) * (1 - 2 * tj);
      const w1 = 4 * tj * (1 - tj);
      const w2 = tj * (2 * tj - 1);
      const nR = lipRim.length;
      for (let i = 0; i < nR; i++) lipRim[i] = rimKeys[i] * w0 + rimKeys[nR + i] * w1 + rimKeys[2 * nR + i] * w2;
      const sh = u.uShut.value;
      for (let i = 0; i < nR; i += 3) {
        const k = sh.getComponent(Math.floor((i * 4) / nR));
        if (k === 0) continue;
        const o = 3 * nR + i;
        for (let m = 0; m < 3; m++) {
          rimQ[m] = lipRim[i + m];
          rimS[m] = rimKeys[o + m];
        }
        shutTo(rimQ, rimS, k, Math.floor((i * 4) / nR), 4, rimQ);
        lipRim[i] = rimQ[0];
        lipRim[i + 1] = rimQ[1];
        lipRim[i + 2] = rimQ[2];
      }
    },
    /** Lip rim points in spine space (4 lobes x RIM_A points x 3), updated every frame. */
    lipRim,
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
