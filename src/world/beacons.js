/**
 * Beacon Spires (PLAN 3.5, spec WP2 section 5). One spire stands on each of the seven rock
 * plinths that the heightfield stamps at `BEACON_SITES`: a flagstone pavement of chipped,
 * cracked slabs bedded in drifted sand, a stepped three-sided pedestal, a 34 m monolith of
 * stacked carved courses that turns 75 degrees from foot to broken cap, with an emissive seam
 * channel down each face, and a verdigris-bronze ring on three cast brackets at 24 m.
 *
 * Unlit, the ring hangs tilted and still and the seams hum faintly. Standing beside the
 * pedestal on foot and holding E fills the seams from the bottom; at full the spire lights:
 * the seams flood, the ring levels and turns, and a vertical beam rises from the cap. The
 * beam is an additive billboard that never gets thinner than 4 px, survives the far plane and
 * is dimmed (not erased) by haze, so it reads from 6 km. A shaft-glow card keeps a lit spire
 * reading as lit at range, and a ground-glow decal lights the sand around the plinth.
 *
 * Visuals are derived from `ctx.state.objectives.beacons` every frame: a beacon that turns
 * lit through `beacon:lit` plays the ignition; one that is already lit (save restore) is
 * shown lit at once. After `game:complete` the beams run the finale chorus.
 *
 * Events: emits `beacon:near`, `beacon:wake:progress`, `beacon:lit`, `ui:prompt`,
 * `ui:prompt:clear`; listens to `beacon:lit`, `game:complete`, `game:start`, `quality:change`.
 * @module world/beacons
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { hashString, mulberry32 } from '../core/rng.js';
import { createNoise } from '../core/noise.js';
import { BEACON_SITES } from './heightfield.js';

// ---------------------------------------------------------------------------------------
// Constants

/** Beacon ids in pitch order, lowest note first (the finale chorus plays in this order). */
export const BEACON_ORDER = ['low-hum', 'quiet-tooth', 'salt-bell', 'rib-lantern', 'ash-choir', 'narrow-voice', 'ember-reed'];
/** Total number of spires. */
export const BEACON_TOTAL = 7;

/**
 * Spire sites (spec 5.1). The heightfield already stamps a plinth at each of these, so this
 * is the same frozen list.
 * @returns {ReadonlyArray<{id: string, name: string, region: string, x: number, y: number, z: number, radius: number}>}
 */
export function computeBeaconSites() {
  return BEACON_SITES;
}

/** Spire dimensions, metres. */
export const SPIRE = Object.freeze({
  pedestalTop: 1.6,
  height: 34,
  capHeight: 1.7,
  ringY: 24,
  ringRadius: 6.6,
  ringTube: 0.5,
  baseSide: 5.6,
  topSide: 2.6,
  twist: (75 * Math.PI) / 180,
  beamLength: 3000,
});

/** Pedestal tier sides (bottom to top), metres. */
const PED_SIDES = [9.6, 8.4, 7.2];

/** Interaction tuning (spec 5.4). */
export const WAKE = Object.freeze({
  radius: 4.5,
  /** Also in reach within this distance of the pedestal's footprint. */
  pedestalReach: 1.6,
  holdTime: 2.5,
  decay: 1.5,
  nearIn: 60,
  nearOut: 80,
});

const RING_TILT = (12 * Math.PI) / 180;
/** The ring hangs on a collar this far below its plane. */
const RING_DROP = 3.2;
const RING_SPEED = 0.15;
const LIGHT_RANGE = 70;
/** Pedestal and pavement are built lazily within this distance of the camera. */
const BUILD_DISTANCE = 4500;
const PROMPT = { id: 'beacon', key: 'E', text: 'Hold — wake the spire' };
const drawSize = new THREE.Vector2();

// ---------------------------------------------------------------------------------------
// Pure logic (tested in tests/beacons-*.test.js)

/**
 * Wake progress after `dt`: fills over 2.5 s while held, drains at 1.5x that rate when
 * released (floor 0, ceiling 1).
 * @param {number} p current progress 0..1
 * @param {boolean} holding
 * @param {number} dt seconds
 * @returns {number}
 */
export function stepWakeProgress(p, holding, dt) {
  if (holding) return Math.min(1, p + dt / WAKE.holdTime);
  return Math.max(0, p - (dt * WAKE.decay) / WAKE.holdTime);
}

/**
 * Near-state hysteresis: becomes near inside 60 m, stops being near beyond 80 m.
 * @param {boolean} wasNear
 * @param {number} dist metres to the spire
 * @returns {boolean}
 */
export function nextNear(wasNear, dist) {
  return wasNear ? dist <= WAKE.nearOut : dist < WAKE.nearIn;
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (v) => v * v * (3 - 2 * v);
const smoothstep = (a, b, v) => smooth(clamp01((v - a) / (b - a)));

/**
 * Ignition timeline at `age` seconds after the spire was lit (spec 5.4).
 * seam: flood 0..1 over 0-1.2 s; ring: level and spin-up 0..1 over 0.4-1.6 s;
 * grow: beam height 0..1 (ease-out) over 1.2-2.7 s; pulse: 2.5 decaying to 1 over 1.2-2.7 s.
 * @param {number} age seconds (Infinity = settled)
 * @param {{seam: number, ring: number, grow: number, pulse: number}} out
 * @returns {{seam: number, ring: number, grow: number, pulse: number}}
 */
export function ignition(age, out) {
  out.seam = clamp01(age / 1.2);
  out.ring = smooth(clamp01((age - 0.4) / 1.2));
  const g = clamp01((age - 1.2) / 1.5);
  out.grow = 1 - (1 - g) * (1 - g) * (1 - g);
  out.pulse = 1 + 1.5 * (1 - g) * (1 - g);
  return out;
}

/**
 * Finale modulation of one beam `s` seconds after `game:complete` (spec 8.2, times shifted
 * so 0 = game:complete). `s < 0` means no finale; `Infinity` means long settled (restore).
 * @param {number} s seconds since game:complete
 * @param {number} order 0..6 position in pitch order
 * @param {{pulse: number, width: number, band: number, ring: number}} out
 *   pulse multiplier, width multiplier, band position 0..1 (or -1 for none), ring speed x
 * @returns {{pulse: number, width: number, band: number, ring: number}}
 */
export function finaleBeam(s, order, out) {
  out.pulse = 1;
  out.width = 1;
  out.band = -1;
  out.ring = 1;
  if (s < 0) return out;
  const chorus = order * 0.6;
  if (s >= chorus && s < chorus + 1.2) out.pulse = 2.2;
  if (s >= 4.5) {
    // Swell for 20 s, then settle over 3 s to the permanent finale look.
    const settle = smooth(clamp01((s - 24.5) / 3));
    out.width = 2.5 + (1.5 - 2.5) * settle;
    out.pulse = 1.8 + (1.2 - 1.8) * settle;
    if (s < 24.5) out.ring = 3;
    if (s < 34.5) {
      const ph = (s - 4.5) % 6;
      if (ph < 3) out.band = ph / 3;
    }
  }
  return out;
}

/**
 * Beam half-width core in metres at `dist`, never thinner than 2 px (4 px wide).
 * Mirrors the vertex shader.
 * @param {number} dist metres from the camera
 * @param {number} tanHalfFov tan of half the vertical field of view
 * @param {number} viewportH viewport height in pixels
 * @param {number} v 0 at the beam base, 1 at its top
 * @param {number} [widthMul]
 * @returns {number}
 */
export function beamHalfWidth(dist, tanHalfFov, viewportH, v, widthMul = 1) {
  const px = (dist * 2 * tanHalfFov) / viewportH;
  return Math.max((1 + 6 * Math.sqrt(v)) * widthMul, 2 * px);
}

/**
 * Storm dimming applied to the beams: full storm normally, eased to nothing over 3 s once
 * the finale has started (the chorus must be visible even if a storm is raging).
 * @param {number} storm 0..1 from the weather
 * @param {number} sinceComplete seconds since the seventh lighting (negative: no finale)
 * @returns {number}
 */
export function beamStorm(storm, sinceComplete) {
  if (sinceComplete < 0) return storm;
  return storm * (1 - smooth(clamp01(sinceComplete / 3)));
}

/**
 * Signed distance from (x, z) to an equilateral triangle centred on the origin with one
 * corner at +z, circumradius `R` (negative inside).
 * @param {number} x
 * @param {number} z
 * @param {number} R
 * @returns {number}
 */
export function triangleSdf(x, z, R) {
  const k = Math.sqrt(3);
  const r = (R * k) / 2; // half side
  let px = Math.abs(x) - r;
  let py = z + r / k;
  if (px + k * py > 0) {
    const nx = (px - k * py) / 2;
    const ny = (-k * px - py) / 2;
    px = nx;
    py = ny;
  }
  px -= Math.min(Math.max(px, -2 * r), 0);
  return -Math.hypot(px, py) * Math.sign(py);
}

// ---------------------------------------------------------------------------------------
// Geometry

/** Circumradius of an equilateral triangle with side `s`. */
const circum = (s) => s / Math.sqrt(3);

/**
 * Collects flat-shaded triangles with the stone attributes:
 * aFace (x: seam mask where > 0, minus the distance to the seam elsewhere; y: height;
 * z: arris wear, or -1 for the sand bed) and aExtra (x: per-block tone 0..1, y: baked AO).
 */
class Emitter {
  constructor() {
    /** Vertex data, 11 floats per vertex: position, normal, aFace, aExtra. */
    this.data = new Float32Array(11 * 3 * 4096);
    this.n = 0;
  }

  /** Append one vertex. */
  vert(v, nx, ny, nz) {
    if ((this.n + 1) * 11 > this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
    const d = this.data;
    const o = this.n * 11;
    d[o] = v[0];
    d[o + 1] = v[1];
    d[o + 2] = v[2];
    d[o + 3] = nx;
    d[o + 4] = ny;
    d[o + 5] = nz;
    d[o + 6] = v[3];
    d[o + 7] = v[4];
    d[o + 8] = v[5];
    d[o + 9] = v[6];
    d[o + 10] = v[7];
    this.n++;
  }

  /**
   * Push a triangle whose geometric normal is flipped to agree with (dx, dy, dz).
   * Each vertex: [x, y, z, seam, height, edge, tone, ao].
   * @param {number[]} a @param {number[]} b @param {number[]} c
   * @param {number} dx @param {number} dy @param {number} dz
   * @param {number} [minNy] drop the triangle if its normal's y is below this
   */
  tri(a, b, c, dx, dy, dz, minNy = -2) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) return;
    nx /= l;
    ny /= l;
    nz /= l;
    if (nx * dx + ny * dy + nz * dz < 0) {
      const t = b;
      b = c;
      c = t;
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    if (ny < minNy) return;
    this.vert(a, nx, ny, nz);
    this.vert(b, nx, ny, nz);
    this.vert(c, nx, ny, nz);
  }

  /**
   * Push a triangle with explicit per-vertex normals ([.., nx, ny, nz] at 8..10), wound so
   * its front face agrees with those normals.
   */
  smoothTri(a, b, c) {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    const gx = uy * vz - uz * vy, gy = uz * vx - ux * vz, gz = ux * vy - uy * vx;
    if (gx * (a[8] + b[8] + c[8]) + gy * (a[9] + b[9] + c[9]) + gz * (a[10] + b[10] + c[10]) < 0) {
      const t = b;
      b = c;
      c = t;
    }
    this.vert(a, a[8], a[9], a[10]);
    this.vert(b, b[8], b[9], b[10]);
    this.vert(c, c[8], c[9], c[10]);
  }

  /** @param {boolean} [indexed] add an identity index (flat triangles share nothing) */
  build(indexed = false) {
    const n = this.n;
    const d = this.data;
    const pos = new Float32Array(n * 3);
    const nor = new Float32Array(n * 3);
    const face = new Float32Array(n * 3);
    const extra = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      const o = i * 11;
      pos[i * 3] = d[o];
      pos[i * 3 + 1] = d[o + 1];
      pos[i * 3 + 2] = d[o + 2];
      nor[i * 3] = d[o + 3];
      nor[i * 3 + 1] = d[o + 4];
      nor[i * 3 + 2] = d[o + 5];
      face[i * 3] = d[o + 6];
      face[i * 3 + 1] = d[o + 7];
      face[i * 3 + 2] = d[o + 8];
      extra[i * 2] = d[o + 9];
      extra[i * 2 + 1] = d[o + 10];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('aFace', new THREE.BufferAttribute(face, 3));
    g.setAttribute('aExtra', new THREE.BufferAttribute(extra, 2));
    if (indexed) {
      const idx = n > 65535 ? new Uint32Array(n) : new Uint16Array(n);
      for (let i = 0; i < n; i++) idx[i] = i;
      g.setIndex(new THREE.BufferAttribute(idx, 1));
    }
    g.computeBoundingSphere();
    return g;
  }
}

/**
 * Profile of one monolith course: a three-sided plan whose faces are each cut into two
 * planes meeting at the seam (a slight outward ridge), with chamfered corners of varying
 * size (chips) and an inset seam channel. Returns segments in order around the plan.
 * Each segment: [x0, z0, x1, z1, seam0, seam1, edge0, edge1, aoMul, outX, outZ].
 * @param {number} R circumradius
 * @param {number[]} ch corner chamfer sizes (3)
 * @returns {number[][]}
 */
function courseProfile(R, ch) {
  const half = (R * Math.sqrt(3)) / 2;
  const bulge = 0.085 * R;
  const CH = 0.17;
  const CF = 0.11;
  const CD = 0.14;
  const faces = [];
  for (let s = 0; s < 3; s++) {
    const ak = Math.PI / 2 + (s * 2 * Math.PI) / 3;
    const fa = ak + Math.PI / 3;
    const nx = Math.cos(fa);
    const nz = Math.sin(fa);
    const px = Math.cos(ak) * R;
    const pz = Math.sin(ak) * R;
    const qx = Math.cos(ak + (2 * Math.PI) / 3) * R;
    const qz = Math.sin(ak + (2 * Math.PI) / 3) * R;
    const tx = (qx - px) / (2 * half);
    const tz = (qz - pz) / (2 * half);
    const mx = (px + qx) / 2;
    const mz = (pz + qz) / 2;
    const P = (u, d) => [mx + tx * u + nx * d, mz + tz * u + nz * d];
    const bl = (u) => bulge * (1 - Math.abs(u) / half);
    const c0 = ch[s];
    const c1 = ch[(s + 1) % 3];
    faces.push({
      nx, nz, tx, tz,
      S: P(-half + c0, bl(-half + c0)),
      L1: P(-CH, bl(CH)),
      L2: P(-CF, bl(CH) - CD),
      R2: P(CF, bl(CH) - CD),
      R1: P(CH, bl(CH)),
      E: P(half - c1, bl(half - c1)),
      dS: half - c0,
      dE: half - c1,
      cx: Math.cos(ak),
      cz: Math.sin(ak),
    });
  }
  const segs = [];
  for (let s = 0; s < 3; s++) {
    const f = faces[s];
    const prev = faces[(s + 2) % 3];
    // Corner chamfer (worn arris).
    segs.push([prev.E[0], prev.E[1], f.S[0], f.S[1], -prev.dE, -f.dS, 1, 1, 0.92, f.cx, f.cz]);
    segs.push([f.S[0], f.S[1], f.L1[0], f.L1[1], -f.dS, -0.17, 0.25, 0, 1, f.nx, f.nz]);
    segs.push([f.L1[0], f.L1[1], f.L2[0], f.L2[1], 0.85, 0.85, 0, 0, 0.72, f.nx * 0.4 + f.tx, f.nz * 0.4 + f.tz]);
    segs.push([f.L2[0], f.L2[1], f.R2[0], f.R2[1], 1, 1, 0, 0, 0.6, f.nx, f.nz]);
    segs.push([f.R2[0], f.R2[1], f.R1[0], f.R1[1], 0.85, 0.85, 0, 0, 0.72, f.nx * 0.4 - f.tx, f.nz * 0.4 - f.tz]);
    segs.push([f.R1[0], f.R1[1], f.E[0], f.E[1], -0.17, -f.dE, 0, 0.25, 1, f.nx, f.nz]);
  }
  return segs;
}

/**
 * The monolith: a stack of carved stone courses, each a three-sided block slightly smaller
 * than the one below and turned a little further (75 degrees over the height), with
 * chamfered joints that read as real setbacks, chipped corners, every fourth course a
 * projecting band, and a broken cap. Flat-shaded planes so the sun side and the shade side
 * separate. Attributes: position, normal, aFace, aExtra (see Emitter), identity index.
 * @param {number} [seed]
 * @returns {THREE.BufferGeometry}
 */
export function buildMonolithGeometry(seed = 0x5a17c) {
  const H = SPIRE.height;
  const R0 = circum(SPIRE.baseSide);
  const R1 = circum(SPIRE.topSide);
  const rnd = mulberry32(seed);
  const Rat = (y) => R0 + (R1 - R0) * clamp01(y / H);
  const em = new Emitter();

  /** @type {Array<{y0: number, y1: number, band: boolean}>} */
  const courses = [];
  for (let y = 0, k = 0; y < H - 0.01; k++) {
    const band = k % 4 === 3;
    let h = band ? 0.85 : 1.9 + rnd() * 0.75;
    if (!band && H - (y + h) < 1.4) h = H - y;
    if (band && H - (y + h) < 1.4) h = H - y;
    courses.push({ y0: y, y1: y + h, band });
    y += h;
  }

  /** Emit a band of quads between two rings of the same profile. */
  function bandQuads(segs, ya, sa, aoA, yb, sb, aoB, tone, rot, vy) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const V = (x, y, z, seam, edge, ao) => [x * c - z * s, y, x * s + z * c, seam, y, edge, tone, ao];
    const oc = (ox, oz) => [ox * c - oz * s, ox * s + oz * c];
    for (const g of segs) {
      const [x0, z0, x1, z1, s0, s1, e0, e1, am, ox, oz] = g;
      const a = V(x0 * sa, ya, z0 * sa, s0, e0, aoA * am);
      const b = V(x1 * sa, ya, z1 * sa, s1, e1, aoA * am);
      const A = V(x0 * sb, yb, z0 * sb, s0, e0, aoB * am);
      const B = V(x1 * sb, yb, z1 * sb, s1, e1, aoB * am);
      const [dx, dz] = oc(ox, oz);
      em.tri(a, b, B, dx, vy, dz);
      em.tri(a, B, A, dx, vy, dz);
    }
  }

  /** Emit a fan cap over a ring (normal up). */
  function capFan(segs, y, sc, cy, tone, ao, rot, jitter) {
    const c = Math.cos(rot);
    const s = Math.sin(rot);
    const V = (x, yy, z, edge) => [x * c - z * s, yy, x * s + z * c, -1, yy, edge, tone, ao];
    const mid = V(0, cy, 0, 0);
    for (const g of segs) {
      const ya = y + (jitter ? jitter(g[0], g[1]) : 0);
      const yb = y + (jitter ? jitter(g[2], g[3]) : 0);
      em.tri(mid, V(g[0] * sc, ya, g[1] * sc, 0.3), V(g[2] * sc, yb, g[3] * sc, 0.3), 0, 1, 0);
    }
  }

  let lastSegs = null;
  let lastRot = 0;
  for (let k = 0; k < courses.length; k++) {
    const { y0, y1, band } = courses[k];
    const ym = (y0 + y1) / 2;
    const out = band ? 0.24 : 0;
    const R = Rat(ym) + out;
    const chip = () => (rnd() < 0.14 ? 0.45 + rnd() * 0.35 : 0.12 + rnd() * 0.18);
    const ch = [chip(), chip(), chip()];
    const segs = courseProfile(R, ch);
    const rot = SPIRE.twist * (ym / H) + (rnd() - 0.5) * 0.02;
    const tone = rnd();
    const c = band ? 0.17 : 0.09 + rnd() * 0.06;
    const inset = 1 - c / (R / 2);
    // Scale for the taper within the block (frustum).
    const sb = Rat(y0) / Rat(ym);
    const st = Rat(y1) / Rat(ym);
    const lift = smoothstep(0, 4, y0);
    const aoBase = 0.62 + 0.38 * lift;
    const aoBelowBand = k + 1 < courses.length && courses[k + 1].band ? 0.55 : 0.75;
    const bottomInset = k === 0 ? 1 : inset;
    const bottomAo = k === 0 ? 0.35 : 0.48;
    // bottom chamfer, face, top chamfer
    bandQuads(segs, y0, sb * bottomInset, bottomAo, y0 + c, sb, 0.8 * aoBase, tone, rot, -0.3);
    bandQuads(segs, y0 + c, sb, 0.8 * aoBase, y1 - c, st, 0.97, tone, rot, 0);
    bandQuads(segs, y1 - c, st, 0.97, y1, st * inset, aoBelowBand, tone, rot, 0.3);
    if (k < courses.length - 1) capFan(segs, y1, st * inset, y1, tone, 0.6, rot, null);
    lastSegs = segs;
    lastRot = rot;
  }

  // Broken cap: a short truncated pyramid whose top is a fractured, tilted break.
  const H1 = H + SPIRE.capHeight;
  const ang = rnd() * Math.PI * 2;
  const tdx = Math.cos(ang);
  const tdz = Math.sin(ang);
  const Rt = Rat(H);
  const capScale = 0.42;
  const jitter = (x, z) => ((x * tdx + z * tdz) / Rt) * 0.45 + (rnd() - 0.5) * 0.12;
  const capSegs = lastSegs ? courseProfile(Rt, [0.16, 0.5, 0.22]) : [];
  const capTone = rnd();
  const rotC = lastRot + 0.05;
  {
    const c = Math.cos(rotC);
    const s = Math.sin(rotC);
    const V = (x, y, z, seam, edge, ao) => [x * c - z * s, y, x * s + z * c, seam, y, edge, capTone, ao];
    const ys = [];
    for (const g of capSegs) ys.push([H1 - 0.55 + jitter(g[0], g[1]), H1 - 0.55 + jitter(g[2], g[3])]);
    capSegs.forEach((g, i) => {
      const [x0, z0, x1, z1, s0, s1, e0, e1, am, ox, oz] = g;
      const sa = 1 - 0.1 / (Rt / 2);
      const a = V(x0 * sa, H, z0 * sa, s0, e0, 0.55 * am);
      const b = V(x1 * sa, H, z1 * sa, s1, e1, 0.55 * am);
      const A = V(x0 * capScale, ys[i][0], z0 * capScale, s0, 1, 0.95 * am);
      const B = V(x1 * capScale, ys[i][1], z1 * capScale, s1, 1, 0.95 * am);
      const dx = ox * c - oz * s;
      const dz = ox * s + oz * c;
      em.tri(a, b, B, dx, 0.5, dz);
      em.tri(a, B, A, dx, 0.5, dz);
      const mid = [0, H1 - 0.75, 0, -1, H1, 0.2, capTone, 0.85];
      em.tri(mid, A, B, 0, 1, 0);
    });
  }
  return em.build(true);
}

/** Rounded equilateral triangle shape (corner at +z after the extrude rotation). */
function triangleShape(R, round) {
  const shape = new THREE.Shape();
  for (let k = 0; k < 3; k++) {
    const ak = Math.PI / 2 + (k * 2 * Math.PI) / 3;
    const cx = Math.cos(ak) * (R - 2 * round);
    const cy = -Math.sin(ak) * (R - 2 * round);
    const a0 = -(ak - Math.PI / 3);
    const a1 = -(ak + Math.PI / 3);
    shape.absarc(cx, cy, round, a0, a1, true);
  }
  shape.closePath();
  return shape;
}

/**
 * Attach aFace (0, y, edge) and aExtra (tone, ao) to a non-indexed geometry; `ao(y, ny)`
 * gives the baked occlusion per vertex.
 */
function withStoneAttrs(g, edge, tone, ao) {
  const p = g.getAttribute('position');
  const n = g.getAttribute('normal');
  const f = new Float32Array(p.count * 3);
  const e = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    f[i * 3 + 1] = p.getY(i);
    f[i * 3 + 2] = edge;
    e[i * 2] = tone;
    e[i * 2 + 1] = ao(p.getY(i), n.getY(i));
  }
  g.setAttribute('aFace', new THREE.BufferAttribute(f, 3));
  g.setAttribute('aExtra', new THREE.BufferAttribute(e, 2));
  if (g.getAttribute('uv')) g.deleteAttribute('uv');
  return g;
}

/**
 * Stepped three-sided pedestal (two shallow steps under a 1 m chamfered block) plus fallen
 * fragments half sunk in the paving, merged. Local origin at the plinth surface.
 * @param {number} seed
 * @returns {THREE.BufferGeometry}
 */
export function buildPedestalGeometry(seed) {
  const rnd = mulberry32(seed ^ 0x7ed);
  const parts = [];
  const tiers = [
    [circum(PED_SIDES[0]), 0.0, 0.3],
    [circum(PED_SIDES[1]), 0.3, 0.3],
    [circum(PED_SIDES[2]), 0.6, 1.0],
  ];
  for (const [R, y0, h] of tiers) {
    const g = new THREE.ExtrudeGeometry(triangleShape(R, 0.3), {
      depth: h - 0.1,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.07,
      bevelSegments: 1,
      curveSegments: 3,
    });
    g.rotateX(-Math.PI / 2);
    g.translate(0, y0 + 0.05, 0);
    const ng = g.index ? g.toNonIndexed() : g;
    ng.computeVertexNormals();
    parts.push(withStoneAttrs(ng, 0, rnd(), (y, ny) => (y < y0 + 0.06 ? 0.4 : ny > 0.9 ? 1 : 0.88)));
    if (ng !== g) g.dispose();
  }
  // Fallen fragments of cap and course: chunky broken blocks.
  for (let i = 0; i < 9; i++) {
    const s = 0.3 + rnd() * 0.55;
    const g = new THREE.IcosahedronGeometry(1, 0);
    g.scale(s * (1.1 + rnd() * 0.8), s * (0.55 + rnd() * 0.4), s * (0.8 + rnd() * 0.6));
    g.rotateX((rnd() - 0.5) * 0.6);
    g.rotateZ((rnd() - 0.5) * 0.6);
    g.rotateY(rnd() * Math.PI);
    const a = rnd() * Math.PI * 2;
    const r = 5.9 + rnd() * 5.5;
    g.translate(Math.cos(a) * r, s * 0.25, Math.sin(a) * r);
    const ng = g.index ? g.toNonIndexed() : g;
    ng.computeVertexNormals();
    parts.push(withStoneAttrs(ng, 0.5, rnd(), (y) => (y < 0.12 ? 0.45 : 0.9)));
    if (ng !== g) g.dispose();
  }
  const merged = /** @type {THREE.BufferGeometry} */ (mergeGeometries(parts));
  for (const p of parts) p.dispose();
  return merged;
}

/** Keep the part of polygon `poly` where nx*x + nz*z <= d (Sutherland-Hodgman). */
function clipPoly(poly, nx, nz, d) {
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = nx * a[0] + nz * a[1] - d;
    const db = nx * b[0] + nz * b[1] - d;
    if (da <= 0) out.push(a);
    if (da * db < 0) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return out;
}

/**
 * Flagstone pavement around the pedestal: rings of chipped, irregular slabs (some cracked
 * into two pieces, some sunk and tilted toward the rim) bedded in a tessellated sand bed
 * that fills the joints, mounds against the pedestal, drifts over outer slabs and frays at
 * the rim, plus loose chips and pebbles. Heights conform to `heightAt` (world space minus
 * `origin`); the geometry is world-aligned around the origin.
 * @param {(x: number, z: number) => number} heightAt
 * @param {THREE.Vector3} origin spire base in world space
 * @param {number} seed
 * @param {number} [yaw] spire yaw (orients the pedestal footprint for contact shading)
 * @param {'all'|'slabs'|'bed'} [part] build only the slabs (with their chips) or only the
 *   sand bed (with its pebbles), so the work can be spread over two frames
 * @returns {THREE.BufferGeometry}
 */
export function buildPavementGeometry(heightAt, origin, seed, yaw = 0, part = 'all') {
  const doSlabs = part !== 'bed';
  const doBed = part !== 'slabs';
  const rnd = mulberry32(seed ^ 0x51ab);
  const rndBed = mulberry32(seed ^ 0x9eb1);
  const noise = createNoise(seed ^ 0x2d1);
  const em = new Emitter();
  const radii = [1.3, 2.9, 4.5, 6.3, 8.3, 10.4, 12.4];
  const GAP = 0.045;
  const BEV = 0.04;
  const T = 0.2;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const PED_R = circum(PED_SIDES[0]);
  /** Distance to the pedestal footprint (negative inside). */
  const pedSdf = (x, z) => triangleSdf(x * cy - z * sy, x * sy + z * cy, PED_R);

  // Coarse polar height samples, interpolated (the plinth top is near flat; this keeps the
  // build cheap while still conforming).
  const HR = 9;
  const HA = 24;
  const RMAX = 17;
  const hs = new Float32Array((HR + 1) * HA);
  const h0 = heightAt(origin.x, origin.z) - origin.y;
  for (let i = 0; i <= HR; i++) {
    const r = (i / HR) * RMAX;
    for (let j = 0; j < HA; j++) {
      const a = (j / HA) * Math.PI * 2;
      hs[i * HA + j] = i === 0 ? h0 : heightAt(origin.x + Math.cos(a) * r, origin.z + Math.sin(a) * r) - origin.y;
    }
  }
  const ground = (x, z) => {
    const r = Math.min(Math.hypot(x, z), RMAX - 1e-3);
    let a = Math.atan2(z, x) / (Math.PI * 2);
    if (a < 0) a += 1;
    const fr = (r / RMAX) * HR;
    const fa = a * HA;
    const i0 = Math.floor(fr);
    const j0 = Math.floor(fa) % HA;
    const j1 = (j0 + 1) % HA;
    const tr = fr - i0;
    const ta = fa - Math.floor(fa);
    const i1 = Math.min(HR, i0 + 1);
    const v0 = hs[i0 * HA + j0] * (1 - ta) + hs[i0 * HA + j1] * ta;
    const v1 = hs[i1 * HA + j0] * (1 - ta) + hs[i1 * HA + j1] * ta;
    return v0 * (1 - tr) + v1 * tr;
  };

  // Sand bed level (relative to the spire base).
  const BED_OUT = 15.4;
  const drift = (x, z, r) =>
    smoothstep(0.35, 0.8, noise.simplex(x / 3.4, z / 3.4) * 0.5 + 0.5 + 0.15 * noise.simplex(x / 1.1, z / 1.1)) *
    smoothstep(6.5, 11, r) *
    (1 - smoothstep(13.8, 15.4, r)) *
    0.13;
  const mound = (x, z) => {
    const d = pedSdf(x, z);
    return 0.2 * (1 - smoothstep(0, 1.1, d)) * (0.55 + 0.45 * (noise.simplex(x / 1.7, z / 1.7) * 0.5 + 0.5));
  };
  const bedY = (x, z) => {
    const r = Math.hypot(x, z);
    const edge = smoothstep(12.5, BED_OUT, r);
    return ground(x, z) + 0.04 * (1 - edge) + 0.025 * edge + drift(x, z, r) + mound(x, z) + 0.008 * noise.simplex(x * 1.9, z * 1.9);
  };

  /** @type {Array<{poly: number[][], top: number}>} */
  const pieces = [];
  function slab(poly, ri) {
    let cx = 0;
    let cz = 0;
    for (const p of poly) {
      cx += p[0];
      cz += p[1];
    }
    cx /= poly.length;
    cz /= poly.length;
    let inside = true;
    for (const p of poly) if (pedSdf(p[0], p[1]) > -0.25) inside = false;
    if (inside) return;
    const sink = ri >= 4 ? rnd() * 0.05 * (ri - 3) : 0;
    const lift = 0.05 + rnd() * 0.04 - sink;
    const tk = ri >= 4 ? 0.05 : 0.025;
    const tiltX = (rnd() - 0.5) * tk;
    const tiltZ = (rnd() - 0.5) * tk;
    const tone = rnd();
    const yOf = (x, z) => ground(x, z) + lift + (x - cx) * tiltX + (z - cz) * tiltZ;
    const contact = (x, z) => 0.42 + 0.58 * smoothstep(0, 1.5, pedSdf(x, z));
    const top = [];
    const bev = [];
    const bot = [];
    for (const [x, z] of poly) {
      const y = yOf(x, z);
      const dl = Math.max(0.3, Math.hypot(cx - x, cz - z));
      const ix = x + ((cx - x) * BEV) / dl;
      const iz = z + ((cz - z) * BEV) / dl;
      const ct = contact(x, z);
      top.push([ix, y, iz, 0, y, 0, tone, ct]);
      bev.push([x, y - BEV, z, 0, y, 0.6, tone, 0.82 * ct]);
      bot.push([x, y - T, z, 0, y, 0, tone, 0.35]);
    }
    const yc = yOf(cx, cz);
    const mid = [cx, yc, cz, 0, yc, 0, tone, contact(cx, cz)];
    const n = poly.length;
    for (let i = 0; i < n; i++) em.tri(mid, top[i], top[(i + 1) % n], 0, 1, 0);
    const ym = yc - T / 2;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      for (const [A, B, C, D] of [[top[i], top[j], bev[j], bev[i]], [bev[i], bev[j], bot[j], bot[i]]]) {
        const ox = (A[0] + B[0] + C[0]) / 3 - cx;
        const oy = (A[1] + B[1] + C[1]) / 3 - ym;
        const oz = (A[2] + B[2] + C[2]) / 3 - cz;
        em.tri(A, B, C, ox, oy, oz);
        em.tri(A, C, D, ox, oy, oz);
      }
    }
    pieces.push({ poly, top: yc, cx, cz });
  }

  for (let ri = 0; doSlabs && ri < radii.length - 1; ri++) {
    const r0 = radii[ri];
    const r1 = radii[ri + 1];
    const n = Math.max(6, Math.round((Math.PI * 2 * (r0 + r1)) / 2 / 1.9));
    const off = rnd() * 6.283;
    const cuts = [];
    for (let k = 0; k <= n; k++) cuts.push(off + ((k + (k > 0 && k < n ? (rnd() - 0.5) * 0.55 : 0)) / n) * Math.PI * 2);
    const outerMiss = ri >= 4 ? 0.16 + 0.1 * (ri - 4) : 0.03;
    for (let k = 0; k < n; k++) {
      if (rnd() < outerMiss) continue;
      const a0 = cuts[k] + GAP / r0;
      const a1 = cuts[k + 1] - GAP / r0;
      const am = (a0 + a1) / 2 + (rnd() - 0.5) * 0.08;
      const i0 = r0 + GAP + (rnd() - 0.5) * 0.08;
      const o0 = r1 - GAP + (rnd() - 0.5) * 0.08;
      const rm = (i0 + o0) / 2 + (rnd() - 0.5) * 0.15;
      const P = (r, a) => [Math.cos(a) * r, Math.sin(a) * r];
      /** @type {number[][]} */
      let poly = [P(i0, a0), P(rm, a0 + (rnd() - 0.5) * 0.02), P(o0, a0), P(o0, am), P(o0, a1), P(rm, a1 + (rnd() - 0.5) * 0.02), P(i0, a1), P(i0, am)];
      // Irregular outline: points pulled in toward the centre by a few centimetres.
      let cx = 0;
      let cz = 0;
      for (const p of poly) {
        cx += p[0] / poly.length;
        cz += p[1] / poly.length;
      }
      poly = poly.map(([x, z], i) => {
        const pull = (i % 2 === 1 ? 0.02 : 0) + rnd() * 0.06;
        const l = Math.hypot(cx - x, cz - z) || 1;
        return [x + ((cx - x) / l) * pull, z + ((cz - z) / l) * pull];
      });
      // Chipped corner: cut one corner off with a short diagonal.
      if (rnd() < 0.45) {
        const ci = 2 * Math.floor(rnd() * 4);
        const A = poly[(ci + poly.length - 1) % poly.length];
        const C = poly[ci];
        const B = poly[(ci + 1) % poly.length];
        const t = 0.2 + rnd() * 0.35;
        poly.splice(ci, 1, [C[0] + (A[0] - C[0]) * t, C[1] + (A[1] - C[1]) * t], [C[0] + (B[0] - C[0]) * t, C[1] + (B[1] - C[1]) * t]);
      }
      if (ri >= 1 && rnd() < 0.2) {
        // Cracked slab: split along a line through its middle, the halves settling apart.
        const ang = rnd() * Math.PI;
        const nx = Math.cos(ang);
        const nz = Math.sin(ang);
        const d = nx * cx + nz * cz + (rnd() - 0.5) * 0.2;
        const A = clipPoly(poly, nx, nz, d - 0.025);
        const B = clipPoly(poly, -nx, -nz, -(d + 0.025));
        if (A.length >= 3) slab(A, ri);
        if (B.length >= 3) slab(B, ri);
      } else {
        slab(poly, ri);
      }
    }
  }

  // Sand bed: a staggered polar grid with smooth normals.
  if (doBed) {
  const NR = 40;
  const NA = 120;
  const BED_IN = 2.2;
  const fray = (a) => 0.9 * (noise.simplex(Math.cos(a) * 2.2, Math.sin(a) * 2.2) * 0.5 + 0.5) + 0.35 * noise.simplex(Math.cos(a) * 7, Math.sin(a) * 7);
  /** @type {number[][][]} */
  const grid = [];
  for (let ir = 0; ir <= NR; ir++) {
    const row = [];
    const f = ir / NR;
    for (let ia = 0; ia < NA; ia++) {
      const a = ((ia + (ir % 2) * 0.5) / NA) * Math.PI * 2;
      let r = BED_IN + (BED_OUT - BED_IN) * f;
      if (ir === NR) r += fray(a);
      else if (ir === NR - 1) r += fray(a) * 0.5;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const rr = Math.hypot(x, z);
      const dr = drift(x, z, rr);
      const md = mound(x, z);
      const edge = smoothstep(12.5, BED_OUT, rr);
      const y = ir === NR ? ground(x, z) + 0.005 : ground(x, z) + 0.04 * (1 - edge) + 0.025 * edge + dr + md + 0.008 * noise.simplex(x * 1.9, z * 1.9);
      const pd = pedSdf(x, z);
      const ao = (0.5 + 0.5 * clamp01(dr / 0.05 + smoothstep(12.2, 13.6, rr) + md / 0.08)) * (0.55 + 0.45 * smoothstep(0, 1.3, pd));
      row.push([x, y, z, 0, y, -1, 0.5, ao, 0, 1, 0]);
    }
    grid.push(row);
  }
  // Smooth normals from the neighbouring grid points (radial x angular tangents).
  const ta = [0, 0, 0];
  const tr = [0, 0, 0];
  for (let ir = 0; ir <= NR; ir++) {
    const row = grid[ir];
    const inner = grid[Math.max(0, ir - 1)];
    const outer = grid[Math.min(NR, ir + 1)];
    for (let ia = 0; ia < NA; ia++) {
      const v = row[ia];
      const p = row[(ia + NA - 1) % NA];
      const n = row[(ia + 1) % NA];
      const o = outer[ia];
      const i = inner[ia];
      for (let k = 0; k < 3; k++) {
        ta[k] = n[k] - p[k];
        tr[k] = o[k] - i[k];
      }
      let nx = tr[1] * ta[2] - tr[2] * ta[1];
      let ny = tr[2] * ta[0] - tr[0] * ta[2];
      let nz = tr[0] * ta[1] - tr[1] * ta[0];
      if (ny < 0) {
        nx = -nx;
        ny = -ny;
        nz = -nz;
      }
      const l = Math.hypot(nx, ny, nz) || 1;
      v[8] = nx / l;
      v[9] = ny / l;
      v[10] = nz / l;
    }
  }
  for (let ir = 0; ir < NR; ir++) {
    const A = grid[ir];
    const B = grid[ir + 1];
    for (let ia = 0; ia < NA; ia++) {
      const ib = (ia + 1) % NA;
      if (ir % 2 === 0) {
        em.smoothTri(A[ia], B[ia], A[ib]);
        em.smoothTri(A[ib], B[ia], B[ib]);
      } else {
        em.smoothTri(A[ia], B[ib], A[ib]);
        em.smoothTri(A[ia], B[ia], B[ib]);
      }
    }
  }

  }

  // Loose chips on the slabs and pebbles on the bed (lower halves are buried, so dropped).
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const ip = ico.getAttribute('position');
  const v3 = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const eul = new THREE.Euler();
  function stone(x, y, z, s, tone) {
    eul.set(rnd() * 6, rnd() * 6, rnd() * 6);
    q.setFromEuler(eul);
    const sx = s * (1 + rnd() * 0.8);
    const syy = s * (0.45 + rnd() * 0.4);
    const sz = s * (0.8 + rnd() * 0.6);
    const pts = [];
    for (let i = 0; i < ip.count; i++) {
      v3.fromBufferAttribute(ip, i).multiply({ x: sx, y: syy, z: sz }).applyQuaternion(q);
      pts.push([x + v3.x, y + v3.y * 0.9 + syy * 0.25, z + v3.z, 0, y, 0.3, tone, 0.85]);
    }
    for (let i = 0; i < pts.length; i += 3) {
      const a = pts[i];
      const b = pts[i + 1];
      const c = pts[i + 2];
      em.tri(a, b, c, (a[0] + b[0] + c[0]) / 3 - x, (a[1] + b[1] + c[1]) / 3 - y, (a[2] + b[2] + c[2]) / 3 - z, -0.5);
    }
  }
  for (let i = 0; i < 70 && pieces.length; i++) {
    const p = pieces[Math.floor(rnd() * pieces.length)];
    const k = Math.floor(rnd() * p.poly.length);
    const t = 0.3 + rnd() * 0.5;
    const x = p.cx + (p.poly[k][0] - p.cx) * t;
    const z = p.cz + (p.poly[k][1] - p.cz) * t;
    stone(x, p.top, z, 0.025 + rnd() * 0.05, rnd());
  }
  for (let i = 0; doBed && i < 90; i++) {
    const a = rndBed() * Math.PI * 2;
    const r = 11.5 + rndBed() * 4.5;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    stone(x, bedY(x, z) - 0.01, z, 0.03 + rndBed() * rndBed() * 0.16, rndBed());
  }
  ico.dispose();
  return em.build(false);
}

/**
 * The ring: a heavy verdigris-bronze torus with raised rib lips, an inner rail and clamp
 * bands, carried on three solid cast brackets that rise from a collar clamped around
 * the monolith RING_DROP metres below the ring plane. Origin at the collar centre, so a
 * tilt pivots the whole ring about its clamp; ring plane at y = RING_DROP.
 * @returns {THREE.BufferGeometry}
 */
export function buildRingGeometry() {
  const R = SPIRE.ringRadius;
  const T = SPIRE.ringTube;
  const Y = RING_DROP;
  const parts = [];
  const torus = (r, tube, rs, ts, y) => {
    const g = new THREE.TorusGeometry(r, tube, rs, ts);
    g.rotateX(Math.PI / 2);
    g.translate(0, y, 0);
    return g;
  };
  parts.push(torus(R, T, 14, 84, Y));
  parts.push(torus(R + 0.36, 0.12, 6, 96, Y + 0.34), torus(R + 0.36, 0.12, 6, 96, Y - 0.34));
  parts.push(torus(R - 0.52, 0.1, 6, 84, Y));
  // Collar: a thick band with two thinner lips, clamped around the stone.
  const CR = 2.8;
  parts.push(torus(CR, 0.3, 10, 40, 0), torus(CR - 0.05, 0.11, 6, 40, 0.42), torus(CR - 0.05, 0.11, 6, 40, -0.42));
  const r0 = CR + 0.1;
  const rE = R - T * 0.55;
  for (let k = 0; k < 3; k++) {
    const a = (k * 2 * Math.PI) / 3 + Math.PI / 6;
    // Cast bracket: a solid tapering arm in the radial plane, thick at the collar, with a
    // short gusset under the ring shoe (no piercing: it reads as one clean strut at range).
    const sh = new THREE.Shape();
    sh.moveTo(r0 - 0.3, -0.7);
    sh.lineTo(r0 + 0.5, -0.7);
    sh.lineTo(rE - 0.9, Y - 0.55);
    sh.lineTo(rE, Y - 0.42);
    sh.lineTo(rE, Y + 0.3);
    sh.lineTo(rE - 0.7, Y + 0.12);
    sh.lineTo(r0 - 0.3, 0.75);
    sh.closePath();
    const g = new THREE.ExtrudeGeometry(sh, { depth: 0.36, bevelEnabled: true, bevelThickness: 0.05, bevelSize: 0.05, bevelSegments: 1, curveSegments: 2 });
    g.translate(0, 0, -0.18);
    g.rotateY(-a);
    parts.push(g);
    // Clamp shoe around the tube and a lug on the collar.
    const shoe = new THREE.BoxGeometry(0.7, 1.5, 0.75);
    shoe.translate(R - 0.1, Y, 0);
    shoe.rotateY(-a);
    const lug = new THREE.BoxGeometry(0.55, 1.1, 0.6);
    lug.translate(CR + 0.15, 0, 0);
    lug.rotateY(-a);
    parts.push(shoe, lug);
  }
  for (let k = 0; k < 18; k++) {
    const a = (k / 18) * Math.PI * 2;
    const band = new THREE.CylinderGeometry(T + 0.06, T + 0.06, 0.16, 14, 1, true);
    band.rotateX(Math.PI / 2);
    band.translate(R, Y, 0);
    band.rotateY(-a);
    parts.push(band);
  }
  const clean = parts.map((g) => {
    const n = g.index ? g.toNonIndexed() : g;
    if (n.getAttribute('uv')) n.deleteAttribute('uv');
    return n;
  });
  const merged = /** @type {THREE.BufferGeometry} */ (mergeGeometries(clean));
  for (const g of parts) g.dispose();
  for (const g of clean) if (!parts.includes(g)) g.dispose();
  return merged;
}

// ---------------------------------------------------------------------------------------
// Materials

/** Tiling 32^3 RGBA value-noise texture: one fetch gives four independent smooth noises. */
let noiseTexture = null;
function getNoiseTexture() {
  if (noiseTexture) return noiseTexture;
  const N = 32;
  const data = new Uint8Array(N * N * N * 4);
  const rnd = mulberry32(0x6e015e);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(rnd() * 256);
  const t = new THREE.Data3DTexture(data, N, N, N);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  noiseTexture = t;
  return t;
}
const noiseUniform = { value: /** @type {THREE.Data3DTexture|null} */ (null) };

const NOISE_GLSL = /* glsl */ `
varying vec3 vObj;
varying vec3 vWN;
varying vec3 vWPos;
uniform highp sampler3D uNoise3;
// Smooth value noise from the tiling texture (cubic-eased lattice lookup, one fetch).
vec4 swTex( vec3 p ) {
	vec3 i = floor( p );
	vec3 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return texture( uNoise3, ( i + f + 0.5 ) * ( 1.0 / 32.0 ) );
}
vec3 swBump( vec3 surfPos, vec3 surfNorm, float h ) {
	vec3 dpx = dFdx( surfPos );
	vec3 dpy = dFdy( surfPos );
	vec3 r1 = cross( dpy, surfNorm );
	vec3 r2 = cross( surfNorm, dpx );
	float det = dot( dpx, r1 );
	vec3 grad = sign( det ) * ( dFdx( h ) * r1 + dFdy( h ) * r2 );
	return normalize( abs( det ) * surfNorm - grad );
}
`;

const VERT_PARS = /* glsl */ `
varying vec3 vObj;
varying vec3 vWN;
varying vec3 vWPos;
#ifdef SW_FACE
attribute vec3 aFace;
attribute vec2 aExtra;
varying vec3 vFace;
varying vec2 vExtra;
#endif
`;

const VERT_MAIN = /* glsl */ `
vObj = position;
vWN = normalize( mat3( modelMatrix ) * objectNormal );
vWPos = ( modelMatrix * vec4( position, 1.0 ) ).xyz;
#ifdef SW_FACE
vFace = aFace;
vExtra = aExtra;
#endif
`;

/** Shared time uniform for every spire material. */
const timeUniform = { value: 0 };
/** Sky ambient (hemisphere sky colour times intensity). */
const skyUniform = { value: new THREE.Color() };
/** True while the High/Ultra stone detail (tooling, fine grain) is compiled in. */
let stoneDetail = false;

/**
 * Carved stone: base stone with a paler sand-scoured band near the ground, desert-varnish
 * streaks, worn paler arrises, hairline cracks, per-block tone, chisel tooling, sand on
 * ledges and drifted at the base, baked AO, a sky fill and horizon rim so the shade side
 * stays readable, the emissive seam channel (monolith) and the beacon's ground glow
 * (pedestal and pavement).
 * @param {{ base: string, pale: string, sand: THREE.Color, scour: number, seam: boolean, glow: boolean,
 *           drift: number, baseDrift: number, streak: number }} o
 * @returns {THREE.MeshStandardMaterial & { userData: { uniforms: Record<string, {value: any}> } }}
 */
function createStoneMaterial(o) {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.78, metalness: 0 });
  const uniforms = {
    uTime: timeUniform,
    uNoise3: noiseUniform,
    uSkyAmb: skyUniform,
    uBase: { value: new THREE.Color(o.base) },
    uPale: { value: new THREE.Color(o.pale) },
    uSand: { value: o.sand },
    uScour: { value: o.scour },
    uDrift: { value: o.drift },
    uBaseDrift: { value: o.baseDrift },
    uStreak: { value: o.streak },
    uHumCol: { value: new THREE.Color('#3FE0C0') },
    uLitCol: { value: new THREE.Color('#9CFFE6') },
    uHum: { value: 0.05 },
    uSeamI: { value: 0 },
    uFill: { value: 0 },
    uLit: { value: 0 },
    uGlow: { value: 0 },
    uGlowCenter: { value: new THREE.Vector3() },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    const defines = { ...(shader.defines || {}), SW_FACE: '' };
    if (o.seam) defines.SW_SEAM = '';
    if (o.glow) defines.SW_GLOW = '';
    if (stoneDetail) defines.SW_DETAIL = '';
    shader.defines = defines;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${NOISE_GLSL}
varying vec3 vFace;
varying vec2 vExtra;
uniform float uTime;
uniform vec3 uSkyAmb;
uniform vec3 uBase;
uniform vec3 uPale;
uniform vec3 uSand;
uniform float uScour;
uniform float uDrift;
uniform float uBaseDrift;
uniform float uStreak;
uniform vec3 uHumCol;
uniform vec3 uLitCol;
uniform float uHum;
uniform float uSeamI;
uniform float uFill;
uniform float uLit;
uniform float uGlow;
uniform vec3 uGlowCenter;
float swScour;
float swDust;
float swN1;
float swN2;
float swCrack;
float swGrit;
vec4 swNA;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
	swNA = swTex( vObj * vec3( 0.8, 0.3, 0.8 ) );
	vec4 swNB = swTex( vObj * 3.1 + 5.3 );
	swN1 = swNA.r * 0.65 + swNB.r * 0.35;
	swN2 = swNB.g;
	swScour = 1.0 - smoothstep( uScour - 1.5, uScour + 1.0, vFace.y + ( swN1 - 0.5 ) * 2.5 );
	vec3 swAlb = mix( uBase, uPale, swScour );
	swAlb *= 0.8 + 0.4 * swN1;
	// Fine bedding lines in the stone.
	swAlb *= 0.94 + 0.06 * sin( vObj.y * 9.0 + swNA.g * 6.0 );
	// Desert varnish run-off streaks.
	float swStreak = smoothstep( 0.5, 0.78, swTex( vec3( ( vObj.x - vObj.z ) * 2.6, vObj.y * 0.09, ( vObj.x + vObj.z ) * 0.6 ) ).b );
	swAlb *= 1.0 - 0.42 * swStreak * ( 1.0 - swScour ) * uStreak;
	// Worn, paler arrises.
	swAlb = mix( swAlb, uPale * 1.2, max( vFace.z, 0.0 ) * ( 0.35 + 0.4 * swN2 ) );
	// Per-block tone and a slight hue drift between blocks.
	swAlb *= ( 0.84 + 0.32 * vExtra.x ) * mix( vec3( 1.05, 0.99, 0.93 ), vec3( 0.95, 1.0, 1.05 ), vExtra.x );
	// Hairline cracks.
	swCrack = 1.0 - smoothstep( 0.0, 0.02, abs( swTex( vObj * vec3( 1.1, 0.7, 1.1 ) + 2.0 ).a - 0.5 ) );
	swCrack *= smoothstep( 0.45, 0.7, swNA.b );
	swAlb *= 1.0 - 0.5 * swCrack;
	float swUp = vWN.y + 0.35 * ( swN2 - 0.5 );
	swDust = smoothstep( 0.55, 0.9, swUp ) * uBaseDrift;
	swDust = max( swDust, uDrift * smoothstep( 0.42, 0.75, swNA.a + 0.15 * swN2 ) * smoothstep( 0.3, 0.8, vWN.y ) );
	swDust = max( swDust, uBaseDrift * smoothstep( 0.5, 0.0, vFace.y + swN2 * 0.5 ) * 0.8 );
	swAlb = mix( swAlb, uSand, clamp( swDust, 0.0, 1.0 ) * 0.9 );
	// The sand bed (aFace.z < 0) under and around the paving.
	swGrit = step( vFace.z, -0.5 );
	swAlb = mix( swAlb, uSand * ( 0.82 + 0.3 * swN1 ), swGrit );
	swDust = max( swDust, swGrit );
	diffuseColor.rgb = swAlb;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = clamp( 0.74 + 0.12 * swScour - 0.2 * max( vFace.z, 0.0 ) + 0.22 * swDust + 0.12 * ( swN2 - 0.5 ), 0.45, 0.97 );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
	{
		vec3 fw = fwidth( vObj );
		float fade = 1.0 - smoothstep( 0.01, 0.06, max( max( fw.x, fw.y ), fw.z ) );
		float h = 0.03 * swN1 + 0.012 * swN2 - 0.012 * swCrack;
		#ifdef SW_DETAIL
		{
			vec4 nC = swTex( vObj * 17.0 );
			// Chisel tooling: parallel strokes, one direction per block.
			float ang = vExtra.x * 6.2832;
			vec3 td = normalize( vec3( cos( ang ), 0.7, sin( ang ) ) );
			float tool = sin( dot( vObj, td ) * 34.0 + nC.r * 3.0 ) * 0.5 + 0.5;
			h += fade * ( 0.004 * nC.g + 0.0025 * tool * ( 1.0 - swGrit ) );
		}
		#endif
		// Wind ripples in the sand bed.
		h += swGrit * fade * 0.012 * sin( dot( vObj.xz, vec2( 0.8, 0.6 ) ) * 48.0 + swN1 * 9.0 );
		h *= 1.0 - 0.6 * swDust * ( 1.0 - swGrit );
		normal = swBump( - vViewPosition, normal, h );
	}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	{
		// Sky fill and a horizon rim: shade faces stay readable, edges part from the sky.
		vec3 V = normalize( cameraPosition - vWPos );
		float rim = pow( 1.0 - clamp( dot( vWN, V ), 0.0, 1.0 ), 3.0 );
		vec3 fill = max( uSkyAmb, vec3( 0.05, 0.06, 0.08 ) );
		totalEmissiveRadiance += diffuseColor.rgb * fill * ( 0.24 + 0.08 * vWN.y ) * vExtra.y;
		totalEmissiveRadiance += fill * rim * 0.08 * vExtra.y * ( 1.0 - swGrit );
	}
	#ifdef SW_SEAM
	{
		float sh = vFace.y / ${SPIRE.height.toFixed(1)};
		float filled = 1.0 - smoothstep( uFill - 0.006, uFill + 0.006, sh );
		float front = exp( - abs( sh - uFill ) * 90.0 ) * step( 0.001, uFill ) * ( 1.0 - uLit );
		float pulse = 0.7 + 0.3 * sin( uTime * 1.2566 );
		float shimmer = 0.75 + 0.25 * swTex( vec3( vFace.y * 0.8 - uTime * 2.4, vObj.x * 3.0, vObj.z * 3.0 ) ).r;
		vec3 fillCol = mix( uHumCol, uLitCol, uLit );
		vec3 e = uHumCol * uHum * pulse + fillCol * uSeamI * ( filled * shimmer + front * 1.5 );
		totalEmissiveRadiance += e * max( vFace.x, 0.0 );
		// The lit seam lights the stone beside it, and the broken cap glows.
		float spill = vFace.x < 0.0 ? exp( vFace.x * 4.5 ) : 1.0;
		totalEmissiveRadiance += fillCol * uSeamI * filled * spill * diffuseColor.rgb * 0.35;
		totalEmissiveRadiance += fillCol * uSeamI * uLit * smoothstep( ${(SPIRE.height - 0.2).toFixed(1)}, ${(SPIRE.height + SPIRE.capHeight).toFixed(1)}, vFace.y ) * 0.6;
	}
	#endif
	#ifdef SW_GLOW
	{
		float r = length( vWPos.xz - uGlowCenter.xz );
		float g = ( exp( - r / 6.5 ) + 0.25 * exp( - r / 18.0 ) ) * uGlow;
		totalEmissiveRadiance += vec3( 0.12, 0.85, 0.66 ) * diffuseColor.rgb * g * ( 0.5 + 0.5 * vExtra.y ) * 1.6;
	}
	#endif`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
	reflectedLight.indirectDiffuse *= vExtra.y;
	reflectedLight.indirectSpecular *= vExtra.y;
	reflectedLight.directDiffuse *= mix( 1.0, vExtra.y, 0.55 );`,
      );
  };
  m.customProgramCacheKey = () => `sandwake-stone-${o.seam ? 1 : 0}${o.glow ? 1 : 0}${stoneDetail ? 1 : 0}`;
  return /** @type {any} */ (m);
}

/**
 * Verdigris over bronze: patina where noise and up-facing, bare metal elsewhere, with a
 * cheap sky reflection on the bare metal (the scene has no environment map), a sky fill so
 * it never crushes to black, and the beacon's under-glow.
 * @returns {THREE.MeshStandardMaterial & { userData: { uniforms: Record<string, {value: any}> } }}
 */
function createBronzeMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55, metalness: 0.9 });
  const uniforms = {
    uNoise3: noiseUniform,
    uBronze: { value: new THREE.Color('#8E7A45') },
    uPatina: { value: new THREE.Color('#6E8A74') },
    uSky: skyUniform,
    uGlowCol: { value: new THREE.Color('#9FF5E0') },
    uGlow: { value: 0 },
  };
  m.userData.uniforms = uniforms;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
${NOISE_GLSL}
uniform vec3 uBronze;
uniform vec3 uPatina;
uniform vec3 uSky;
uniform vec3 uGlowCol;
uniform float uGlow;
float swPatina;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
	vec4 nA = swTex( vObj * 2.4 );
	vec4 nB = swTex( vObj * 9.0 + 3.0 );
	float pn = nA.r * 0.65 + nB.r * 0.35;
	swPatina = smoothstep( 0.36, 0.56, pn + 0.22 * vWN.y );
	vec3 bronze = uBronze * ( 0.75 + 0.5 * nB.g );
	vec3 pat = uPatina * ( 0.8 + 0.4 * nA.g );
	pat = mix( pat, pat * vec3( 0.75, 0.95, 0.9 ), smoothstep( 0.5, 0.8, nA.b ) );
	diffuseColor.rgb = mix( bronze, pat, swPatina );`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
	roughnessFactor = mix( 0.36, 0.8, swPatina );`,
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
	metalnessFactor = mix( 0.9, 0.08, swPatina );`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
	normal = swBump( - vViewPosition, normal, 0.006 * nB.b + 0.003 * swPatina );`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
	{
		vec3 nW = vWN;
		float skyF = 0.5 + 0.5 * nW.y;
		vec3 fill = max( uSky, vec3( 0.05, 0.06, 0.08 ) );
		vec3 V = normalize( cameraPosition - vWPos );
		float rim = pow( 1.0 - clamp( dot( nW, V ), 0.0, 1.0 ), 3.0 );
		totalEmissiveRadiance += ( 1.0 - swPatina ) * uBronze * fill * skyF * 0.35;
		totalEmissiveRadiance += diffuseColor.rgb * fill * 0.12 * swPatina + fill * rim * 0.05;
		totalEmissiveRadiance += uGlowCol * uGlow * ( 1.0 - swPatina * 0.6 ) * smoothstep( -0.2, -0.9, nW.y ) * 0.12;
	}`,
      );
  };
  m.customProgramCacheKey = () => 'sandwake-bronze-2';
  return /** @type {any} */ (m);
}

// ---------------------------------------------------------------------------------------
// Beam

const BEAM_ROWS = 56;
/** The beam quad spans this many core half-widths each side (room for halo and dust). */
const BEAM_EXT = 10;
/** Metres the beam quad reaches below the apex (hidden inside the cap). */
const BEAM_SINK = 8;

const BEAM_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iParams;   // grow, pulse, width, band
uniform float uTanHalfFov;
uniform float uViewportH;
uniform float uLength;
varying float vLat;
varying float vHalfW;
varying float vV;
varying float vDist;
varying vec4 vParams;
void main() {
	vec3 toCam = cameraPosition - iBase;
	toCam.y = 0.0;
	float dist = max( length( toCam ), 1.0 );
	vec3 right = vec3( toCam.z, 0.0, - toCam.x ) / dist;
	float v = position.y;
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float halfW = max( ( 1.0 + 6.0 * sqrt( max( v, 0.0 ) ) ) * iParams.z, 2.0 * px );
	// Lateral offset in metres: affine per triangle, so the core stays on the true centre
	// line however the width changes between rows.
	vLat = position.x * halfW * ${BEAM_EXT.toFixed(1)};
	vHalfW = halfW;
	vec3 wp = iBase + vec3( 0.0, v * uLength * iParams.x, 0.0 ) + right * vLat;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	#ifdef USE_REVERSED_DEPTH_BUFFER
		gl_Position.z = max( gl_Position.z, gl_Position.w * 1e-6 );
	#else
		gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99999 );
	#endif
	vV = v;
	vDist = dist;
	vParams = iParams;
}
`;

const BEAM_FRAG = /* glsl */ `
uniform float uTime;
uniform float uStorm;
uniform float uNight;
uniform float uLength;
varying float vLat;
varying float vHalfW;
varying float vV;
varying float vDist;
varying vec4 vParams;
float bHash( vec2 p ) { return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 ); }
float bNoise( vec2 p ) {
	vec2 i = floor( p );
	vec2 f = fract( p );
	f = f * f * ( 3.0 - 2.0 * f );
	return mix( mix( bHash( i ), bHash( i + vec2( 1.0, 0.0 ) ), f.x ), mix( bHash( i + vec2( 0.0, 1.0 ) ), bHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
void main() {
	if ( vParams.x <= 0.0 ) discard;
	float x = abs( vLat / vHalfW );
	float h = vV * uLength * vParams.x;
	float core = exp( - pow( x * 2.2, 2.0 ) );
	// Haze halo: dust scatters more of the beam low down and far away.
	float halo = exp( - x * 1.0 ) * mix( 0.32, 0.12, min( h / 1500.0, 1.0 ) ) * mix( 1.0, 3.0, smoothstep( 500.0, 4000.0, vDist ) );
	halo *= 1.0 - smoothstep( 5.0, 8.0, x );
	// A second, wider and slower layer of drifting dust gives the column depth.
	float dustN = bNoise( vec2( vLat * 0.12 + uTime * 0.06, h * 0.018 - uTime * 0.22 ) ) * 0.6 + bNoise( vec2( vLat * 0.4 - uTime * 0.1, h * 0.06 - uTime * 0.5 ) ) * 0.4;
	float dust = exp( - x * 0.42 ) * ( 0.35 + 0.65 * dustN ) * 0.1 * ( 1.0 - smoothstep( 8.0, 10.0, x ) ) * exp( - h / 600.0 );
	// The column starts at the apex; its soft foot is covered by the crown sprite.
	core *= smoothstep( -0.6, 0.4, h );
	halo *= smoothstep( -0.5, 6.0, h );
	dust *= smoothstep( -0.5, 6.0, h );
	float shimmer = 0.85 + 0.15 * bNoise( vec2( vLat / vHalfW * 2.0, vV * 60.0 - uTime * 4.0 ) );
	// Dust thins with altitude: bright for the first kilometre, fading well before the top.
	float fadeTop = exp( - h / 1100.0 ) * ( 1.0 - smoothstep( 0.6, 1.0, vV ) );
	float haze = mix( 1.0, 0.35, 1.0 - exp( - vDist / 6000.0 ) ) * ( 1.0 - 0.85 * uStorm );
	// Far away, the foot of the column sinks into the horizon haze.
	haze *= 1.0 - 0.55 * exp( - h / 120.0 ) * smoothstep( 1500.0, 6000.0, vDist );
	vec3 c1 = vec3( 0.0319, 0.745, 0.527 );  // #3FE0C0 linear
	vec3 c2 = vec3( 0.686, 1.0, 0.904 );     // #D8FFF4 linear
	vec3 col = mix( c1, c2, core ) * ( core + halo ) * shimmer + c1 * dust;
	float band = vParams.w >= 0.0 ? exp( - pow( ( h - vParams.w * 900.0 ) / 40.0, 2.0 ) ) * exp( h / 1100.0 ) * 0.6 : 0.0;
	col += c2 * band * 2.5 * ( core + halo * 0.5 );
	col *= fadeTop * haze * 7.0 * vParams.y * mix( 1.0, 0.4, uNight );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

function buildBeamGeometry() {
  const pos = [];
  const idx = [];
  // Row 0 sits a few metres below the apex, inside the cap, so the column has no visible
  // lower edge.
  for (let j = 0; j <= BEAM_ROWS + 1; j++) {
    const v = j === 0 ? -BEAM_SINK / SPIRE.beamLength : Math.pow((j - 1) / BEAM_ROWS, 1.6);
    pos.push(-1, v, 0, 1, v, 0);
    if (j <= BEAM_ROWS) {
      const a = j * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

// Crown: a fully camera-facing glow sprite on the apex (a vertical billboard foreshortens to
// a hard edge when seen from below), nudged toward the camera so the cap never clips it.
const CROWN_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iParams;   // grow, pulse, width, band
uniform float uTanHalfFov;
uniform float uViewportH;
varying vec2 vUv;
varying float vI;
varying float vDist;
void main() {
	vec3 right = vec3( viewMatrix[ 0 ][ 0 ], viewMatrix[ 1 ][ 0 ], viewMatrix[ 2 ][ 0 ] );
	vec3 up = vec3( viewMatrix[ 0 ][ 1 ], viewMatrix[ 1 ][ 1 ], viewMatrix[ 2 ][ 1 ] );
	vec3 toCam = cameraPosition - iBase;
	float dist = max( length( toCam ), 1.0 );
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float size = max( 6.5, 9.0 * px ) * ( 0.8 + 0.2 * iParams.z );
	vUv = position.xy;
	vI = iParams.x > 0.0 ? min( iParams.x * 6.0, 1.0 ) * iParams.y : 0.0;
	vDist = dist;
	vec3 wp = iBase + toCam / dist * min( 3.5, dist * 0.5 ) + ( right * position.x + up * position.y ) * size;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	#ifdef USE_REVERSED_DEPTH_BUFFER
		gl_Position.z = max( gl_Position.z, gl_Position.w * 1e-6 );
	#else
		gl_Position.z = min( gl_Position.z, gl_Position.w * 0.99999 );
	#endif
}
`;

const CROWN_FRAG = /* glsl */ `
uniform float uStorm;
uniform float uNight;
varying vec2 vUv;
varying float vI;
varying float vDist;
void main() {
	if ( vI <= 0.0 ) discard;
	float r2 = dot( vUv, vUv );
	if ( r2 >= 1.0 ) discard;
	float g = exp( - r2 * 14.0 ) * 1.3 + exp( - sqrt( r2 ) * 4.5 ) * 0.22 * ( 1.0 - smoothstep( 0.6, 1.0, r2 ) );
	vec3 c1 = vec3( 0.0319, 0.745, 0.527 );
	vec3 c2 = vec3( 0.686, 1.0, 0.904 );
	float haze = mix( 1.0, 0.35, 1.0 - exp( - vDist / 6000.0 ) ) * ( 1.0 - 0.85 * uStorm );
	vec3 col = mix( c1, c2, exp( - r2 * 30.0 ) ) * g * vI * haze * mix( 1.4, 0.8, uNight );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

function buildCrownGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  return g;
}

// Shaft glow: a camera-facing card in front of the monolith that keeps a lit (or waking)
// spire reading as lit when its seams are sub-pixel. Faded out close up, where the real
// seams carry it.
const GLOW_VERT = /* glsl */ `
attribute vec3 iBase;
attribute vec4 iP;   // seam intensity, fill 0..1, -, -
uniform float uTanHalfFov;
uniform float uViewportH;
uniform float uH;
uniform float uR0;
uniform float uR1;
varying float vLat;
varying float vHalfW;
varying float vCore;
varying float vV;
varying float vDist;
varying vec4 vP;
void main() {
	vec3 toCam = cameraPosition - iBase;
	toCam.y = 0.0;
	float dist = max( length( toCam ), 1.0 );
	vec3 dir = toCam / dist;
	vec3 right = vec3( dir.z, 0.0, - dir.x );
	float v = position.y;
	float px = dist * 2.0 * uTanHalfFov / uViewportH;
	float R = mix( uR0, uR1, v );
	float halfW = max( R * 0.9, 7.0 * px );
	vLat = position.x * halfW;
	vHalfW = halfW;
	vCore = max( 0.16, 0.9 * px );
	vec3 wp = iBase + vec3( 0.0, v * uH, 0.0 ) + dir * ( R + 0.4 ) + right * vLat;
	gl_Position = projectionMatrix * viewMatrix * vec4( wp, 1.0 );
	vV = v;
	vDist = dist;
	vP = iP;
}
`;

const GLOW_FRAG = /* glsl */ `
uniform float uStorm;
varying float vLat;
varying float vHalfW;
varying float vCore;
varying float vV;
varying float vDist;
varying vec4 vP;
void main() {
	if ( vP.x <= 0.0 ) discard;
	float a = abs( vLat );
	float core = exp( - pow( a / vCore, 2.0 ) );
	float halo = exp( - 3.0 * a / vHalfW ) * 0.3 * ( 1.0 - smoothstep( 0.6, 1.0, a / vHalfW ) );
	float filled = 1.0 - smoothstep( vP.y - 0.01, vP.y + 0.01, vV );
	float far = smoothstep( 45.0, 160.0, vDist ) * mix( 1.0, 0.45, smoothstep( 2000.0, 7000.0, vDist ) );
	vec3 c1 = vec3( 0.0319, 0.745, 0.527 );
	vec3 c2 = vec3( 0.686, 1.0, 0.904 );
	vec3 col = ( mix( c1, c2, core * 0.7 ) * core * 2.2 + c1 * halo ) * vP.x * filled * far * ( 1.0 - 0.7 * uStorm );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

function buildGlowGeometry() {
  const pos = [];
  const idx = [];
  const rows = 12;
  for (let j = 0; j <= rows; j++) {
    pos.push(-1, j / rows, 0, 1, j / rows, 0);
    if (j < rows) {
      const a = j * 2;
      idx.push(a, a + 1, a + 3, a, a + 3, a + 2);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  return g;
}

// Ground glow: an additive decal on the sand around the plinth, beyond the paving (the
// paving and pedestal take the same glow in the stone shader).
const DECAL_VERT = /* glsl */ `
varying vec2 vXZ;
varying float vDist;
void main() {
	vXZ = position.xz;
	vec4 wp = modelMatrix * vec4( position, 1.0 );
	vDist = length( cameraPosition - wp.xyz );
	gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const DECAL_FRAG = /* glsl */ `
uniform float uGlow;
uniform float uStorm;
varying vec2 vXZ;
varying float vDist;
void main() {
	float r = length( vXZ );
	float g = ( exp( - r / 7.0 ) * 0.8 + exp( - r / 16.0 ) * 0.35 ) * smoothstep( 11.5, 14.5, r ) * ( 1.0 - smoothstep( 24.0, 30.0, r ) );
	float fade = 1.0 - smoothstep( 600.0, 1600.0, vDist );
	vec3 col = vec3( 0.04, 0.55, 0.42 ) * g * uGlow * fade * ( 1.0 - 0.6 * uStorm );
	gl_FragColor = vec4( col, 1.0 );
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

/**
 * Polar disc of radius 30 conforming to the terrain (local to the spire base).
 * @param {(x: number, z: number) => number} heightAt
 * @param {THREE.Vector3} origin
 */
function buildDecalGeometry(heightAt, origin) {
  const NR = 10;
  const NA = 48;
  const pos = [];
  const idx = [];
  for (let i = 0; i <= NR; i++) {
    const r = 11 + (i / NR) * 19;
    for (let j = 0; j < NA; j++) {
      const a = (j / NA) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      pos.push(x, heightAt(origin.x + x, origin.z + z) - origin.y + 0.07, z);
    }
  }
  for (let i = 0; i < NR; i++) {
    for (let j = 0; j < NA; j++) {
      const a = i * NA + j;
      const b = i * NA + ((j + 1) % NA);
      idx.push(a, a + NA, b, b, a + NA, b + NA);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

// ---------------------------------------------------------------------------------------
// System

/** Sand tone per region id for the dust on the stone. */
const REGION_SAND = {
  tharn: '#B99A68',
  kessamir: '#B79A78',
  saltglass: '#E4DED0',
  ribs: '#CDB083',
  ashen: '#A99477',
  narrows: '#C98F5C',
  emberfall: '#B8734A',
  erg: '#C2A075',
};

/**
 * @param {import('../main.js').Ctx} ctx
 */
export function createBeaconSystem(ctx) {
  const { scene, camera, world, events, state } = ctx;
  noiseUniform.value = getNoiseTexture();
  const presetOf = () => ctx.quality?.preset ?? 'medium';
  stoneDetail = presetOf() === 'high' || presetOf() === 'ultra';

  const monolithGeo = buildMonolithGeometry();
  const ringGeo = buildRingGeometry();
  const bronze = createBronzeMaterial();
  const R0 = circum(SPIRE.baseSide);
  const R1 = circum(SPIRE.topSide);

  /**
   * @typedef {Object} Spire
   * @property {string} id
   * @property {number} order        pitch order index
   * @property {THREE.Group} group
   * @property {THREE.Group} ringTilt
   * @property {THREE.Vector3} base   plinth surface at the centre (world)
   * @property {number} yaw
   * @property {number} seed
   * @property {any} stone            monolith material
   * @property {any} pedMat
   * @property {any} paveMat
   * @property {THREE.ShaderMaterial} decalMat
   * @property {number} built         pieces built: pedestal, slabs, sand bed, ground glow (4 = all)
   * @property {THREE.BufferGeometry[]} owned geometries to dispose
   * @property {any[]} mats           materials to dispose
   * @property {number} ign           seconds since ignition (-1 not lit, Infinity settled)
   * @property {boolean} pending      a beacon:lit event asked for an ignition
   * @property {number} spin          ring spin angle
   * @property {number} progress      wake progress 0..1
   * @property {number} pin           debug: progress held at this value (-1 off)
   * @property {number} fill0         seam fill when ignition started
   * @property {boolean} near
   * @property {boolean} dusted       ignition dust ring emitted
   */
  /** @type {Spire[]} */
  const spires = [];
  for (const id of BEACON_ORDER) {
    const b = state.objectives.beacons.find((e) => e.id === id);
    if (!b) continue;
    const seed = hashString(id);
    const region = world.regionAt(b.x, b.z).id;
    const sand = new THREE.Color(REGION_SAND[region] ?? REGION_SAND.erg);
    const base = new THREE.Vector3(b.x, world.heightAt(b.x, b.z), b.z);
    const yaw = mulberry32(seed)() * Math.PI * 2;
    const group = new THREE.Group();
    group.name = `spire-${id}`;
    group.position.copy(base);
    group.rotation.y = yaw;

    const stone = createStoneMaterial({ base: '#7E6E5C', pale: '#A69479', sand, scour: 5, seam: true, glow: false, drift: 0, baseDrift: 1, streak: 1 });
    const pedMat = createStoneMaterial({ base: '#8A7963', pale: '#AE9C80', sand, scour: 0.9, seam: false, glow: true, drift: 0.3, baseDrift: 1, streak: 0.7 });
    const paveMat = createStoneMaterial({ base: '#94826A', pale: '#B7A485', sand, scour: -5, seam: false, glow: true, drift: 0.45, baseDrift: 0, streak: 0.3 });
    for (const m of [pedMat, paveMat]) m.userData.uniforms.uGlowCenter.value.copy(base);
    // Integration (wp/sand): far terrain shadow, measured from the plinth so the spire's top
    // clears a crest that shades its foot.
    const farShadow = /** @type {any} */ (world).farShadow;
    if (farShadow) for (const m of [stone, pedMat, paveMat]) farShadow.install(m, { ground: base.y });
    const decalMat = new THREE.ShaderMaterial({
      name: 'sandwake-beacon-ground-glow',
      uniforms: { uGlow: { value: 0 }, uStorm: { value: 0 } },
      vertexShader: DECAL_VERT,
      fragmentShader: DECAL_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      fog: false,
    });

    const mono = new THREE.Mesh(monolithGeo, stone);
    mono.position.y = SPIRE.pedestalTop;
    const ringTilt = new THREE.Group();
    ringTilt.position.y = SPIRE.pedestalTop + SPIRE.ringY - RING_DROP;
    const ring = new THREE.Mesh(ringGeo, bronze);
    ringTilt.add(ring);
    for (const m of [mono, ring]) {
      m.castShadow = true;
      m.receiveShadow = true;
    }
    group.add(mono, ringTilt);
    scene.add(group);
    spires.push({
      id, order: BEACON_ORDER.indexOf(id), group, ringTilt, base, yaw, seed, stone, pedMat, paveMat, decalMat, built: 0,
      owned: [], mats: [stone, pedMat, paveMat, decalMat],
      ign: -1, pin: -1, pending: false, spin: (seed % 628) / 100, progress: 0, fill0: 0, near: false, dusted: false,
    });
  }

  /** Build one more piece of the nearest unbuilt spire (keeps each frame's work small). */
  function buildStep(s) {
    if (s.built === 0) {
      const geo = buildPedestalGeometry(s.seed);
      const ped = new THREE.Mesh(geo, s.pedMat);
      ped.castShadow = true;
      ped.receiveShadow = true;
      s.group.add(ped);
      s.owned.push(geo);
    } else if (s.built === 1 || s.built === 2) {
      // The pavement conforms to the terrain in world space, so build it unrotated; slabs
      // and sand bed on separate frames.
      const geo = buildPavementGeometry(world.heightAt, s.base, s.seed, s.yaw, s.built === 1 ? 'slabs' : 'bed');
      const pave = new THREE.Mesh(geo, s.paveMat);
      pave.rotation.y = -s.yaw;
      pave.receiveShadow = true;
      s.group.add(pave);
      s.owned.push(geo);
    } else if (s.built === 3) {
      const geo = buildDecalGeometry(world.heightAt, s.base);
      const decal = new THREE.Mesh(geo, s.decalMat);
      decal.rotation.y = -s.yaw;
      decal.renderOrder = 4;
      decal.name = 'beacon-ground-glow';
      s.group.add(decal);
      s.owned.push(geo);
    }
    s.built++;
  }

  // Beam and shaft glow: one instanced additive billboard each per spire.
  const beamGeo = buildBeamGeometry();
  const beamBase = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 3), 3);
  const beamParams = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
  spires.forEach((s, i) => beamBase.setXYZ(i, s.base.x, s.base.y + SPIRE.pedestalTop + SPIRE.height + SPIRE.capHeight - 0.5, s.base.z));
  beamGeo.setAttribute('iBase', beamBase);
  beamGeo.setAttribute('iParams', beamParams);
  beamGeo.instanceCount = spires.length;
  const viewUniforms = { uTanHalfFov: { value: 0.6 }, uViewportH: { value: 900 } };
  const stormUniform = { value: 0 };
  const beamMat = new THREE.ShaderMaterial({
    name: 'sandwake-beacon-beam',
    uniforms: {
      ...viewUniforms,
      uLength: { value: SPIRE.beamLength },
      uTime: timeUniform,
      uStorm: stormUniform,
      uNight: { value: 0 },
    },
    vertexShader: BEAM_VERT,
    fragmentShader: BEAM_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const beam = new THREE.Mesh(beamGeo, beamMat);
  beam.name = 'beacon-beams';
  beam.frustumCulled = false;
  beam.renderOrder = 5;
  scene.add(beam);

  const crownGeo = buildCrownGeometry();
  crownGeo.setAttribute('iBase', beamBase);
  crownGeo.setAttribute('iParams', beamParams);
  crownGeo.instanceCount = spires.length;
  const crownMat = new THREE.ShaderMaterial({
    name: 'sandwake-beacon-crown',
    uniforms: { ...viewUniforms, uStorm: stormUniform, uNight: beamMat.uniforms.uNight },
    vertexShader: CROWN_VERT,
    fragmentShader: CROWN_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const crown = new THREE.Mesh(crownGeo, crownMat);
  crown.name = 'beacon-crowns';
  crown.frustumCulled = false;
  crown.renderOrder = 6;
  scene.add(crown);

  const glowGeo = buildGlowGeometry();
  const glowBase = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 3), 3);
  const glowParams = new THREE.InstancedBufferAttribute(new Float32Array(spires.length * 4), 4).setUsage(THREE.DynamicDrawUsage);
  spires.forEach((s, i) => glowBase.setXYZ(i, s.base.x, s.base.y + SPIRE.pedestalTop, s.base.z));
  glowGeo.setAttribute('iBase', glowBase);
  glowGeo.setAttribute('iP', glowParams);
  glowGeo.instanceCount = spires.length;
  const glowMat = new THREE.ShaderMaterial({
    name: 'sandwake-beacon-shaft-glow',
    uniforms: {
      ...viewUniforms,
      uH: { value: SPIRE.height + SPIRE.capHeight * 0.6 },
      uR0: { value: R0 },
      uR1: { value: R1 },
      uStorm: stormUniform,
    },
    vertexShader: GLOW_VERT,
    fragmentShader: GLOW_FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const shaftGlow = new THREE.Mesh(glowGeo, glowMat);
  shaftGlow.name = 'beacon-shaft-glow';
  shaftGlow.frustumCulled = false;
  shaftGlow.renderOrder = 5;
  scene.add(shaftGlow);

  // One light, moved to the nearest lit spire and set out toward the camera so it lights
  // the faces the player sees. Always present so programs never recompile.
  const light = new THREE.PointLight('#8FF2DA', 0, LIGHT_RANGE, 2);
  light.name = 'beacon-light';
  scene.add(light);

  // Events --------------------------------------------------------------------------------
  const offLit = events.on('beacon:lit', (e) => {
    const s = spires.find((sp) => sp.id === e?.id);
    if (s) s.pending = true;
  });
  let finaleAt = -1;
  let now = 0;
  /** Time the seventh spire was lit this session (storm clearing), -1 none. */
  let allLitAt = -1;
  const offComplete = events.on('game:complete', () => {
    finaleAt = now;
  });
  const offStart = events.on('game:start', () => {
    finaleAt = -1;
    allLitAt = -1;
  });
  const offQuality = events.on('quality:change', () => {
    const d = presetOf() === 'high' || presetOf() === 'ultra';
    if (d === stoneDetail) return;
    stoneDetail = d;
    for (const s of spires) for (const m of [s.stone, s.pedMat, s.paveMat]) m.needsUpdate = true;
  });
  // True while any spire is mid-ignition or was lit this session (not restored).
  let liveLit = false;

  // The particle system is created after this one, so the dust look registers on first use.
  let dustRegistered = false;
  function ensureDust() {
    const ps = ctx.systems.particles;
    if (!ps) return false;
    if (!dustRegistered) {
      ps.register('beacon-dust', {
        count: 2, life: 6, size0: 1.6, size1: 6, speed: 0.6, up: 0.5, spread: 0.6, inherit: 1,
        drag: 0.6, gravity: 0.12, windFollow: 0.5, alpha: 0.16, color: [0.66, 0.5, 0.34],
      });
      dustRegistered = true;
    }
    return true;
  }
  const dustPos = { x: 0, y: 0, z: 0 };
  const dustVel = { x: 0, y: 0, z: 0 };
  function dustRing(s) {
    if (!ensureDust()) return;
    const n = 24;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const c = Math.cos(a);
      const sn = Math.sin(a);
      dustPos.x = s.base.x + c * 5.6;
      dustPos.y = s.base.y + 0.6;
      dustPos.z = s.base.z + sn * 5.6;
      dustVel.x = c * 9;
      dustVel.y = 0.8;
      dustVel.z = sn * 9;
      ctx.systems.particles.emit('beacon-dust', dustPos, dustVel);
    }
  }

  /** Find the state entry for a spire (no allocation). */
  function entry(id) {
    const list = state.objectives.beacons;
    for (let i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function countLit() {
    let n = 0;
    for (const b of state.objectives.beacons) if (b.lit) n++;
    return n;
  }

  /**
   * Light one beacon now (as if woken): emits `beacon:lit` (objectives records it).
   * @param {string} id
   * @returns {boolean} false if unknown id or already lit
   */
  function light1(id) {
    const b = entry(id);
    if (!b || b.lit) return false;
    // Objectives owns the lit / known / litCount state (it handles beacon:lit).
    events.emit('beacon:lit', { id, litCount: countLit() + 1, total: BEACON_TOTAL });
    if (countLit() === BEACON_TOTAL && allLitAt < 0) allLitAt = now;
    return true;
  }

  if (ctx.debug) {
    /** Debug: light a single spire by id. */
    ctx.debug.lightBeacon = light1;
    /** Debug: hold an unlit spire part-way woken (seam filled to `p`); a negative `p` releases it. */
    ctx.debug.wakeProgress = (id, p) => {
      const s = spires.find((sp) => sp.id === id);
      if (s) s.pin = p < 0 ? -1 : Math.min(0.999, p);
    };
  }

  // Interaction ---------------------------------------------------------------------------
  let promptShown = false;
  const local = { x: 0, z: 0 };
  const PED_R = circum(PED_SIDES[0]) + 0.12;

  function toLocal(s, x, z) {
    const dx = x - s.base.x;
    const dz = z - s.base.z;
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    // Inverse of the group's Y rotation.
    local.x = dx * c - dz * sn;
    local.z = dx * sn + dz * c;
  }

  /** Keep the walking Caller out of the pedestal (rounded-triangle collider). */
  function collide(s) {
    const p = state.player.position;
    toLocal(s, p.x, p.z);
    const PR = 0.35;
    const d = triangleSdf(local.x, local.z, PED_R) - PR;
    if (d >= 0) return;
    const e = 0.01;
    let gx = triangleSdf(local.x + e, local.z, PED_R) - triangleSdf(local.x - e, local.z, PED_R);
    let gz = triangleSdf(local.x, local.z + e, PED_R) - triangleSdf(local.x, local.z - e, PED_R);
    const gl = Math.hypot(gx, gz) || 1;
    gx /= gl;
    gz /= gl;
    // Back to world space (forward Y rotation).
    const c = Math.cos(s.yaw);
    const sn = Math.sin(s.yaw);
    const wx = gx * c + gz * sn;
    const wz = -gx * sn + gz * c;
    p.x -= wx * d;
    p.z -= wz * d;
    const v = state.player.velocity;
    const vn = v.x * wx + v.z * wz;
    if (vn < 0) {
      v.x -= wx * vn;
      v.z -= wz * vn;
    }
  }

  function setPrompt(on) {
    if (on === promptShown) return;
    promptShown = on;
    if (on) events.emit('ui:prompt', PROMPT);
    else events.emit('ui:prompt:clear', { id: PROMPT.id });
  }

  // Per-frame -----------------------------------------------------------------------------
  const ign = { seam: 0, ring: 0, grow: 0, pulse: 1 };
  const fin = { pulse: 1, width: 1, band: -1, ring: 1 };

  return {
    /** Spire world positions and ids (read-only), in pitch order. */
    spires: Object.freeze(spires.map((s) => Object.freeze({ id: s.id, x: s.base.x, y: s.base.y, z: s.base.z }))),
    /** Light every unlit beacon (debug and scripted use); the finale follows from objectives. */
    lightAll() {
      for (const s of spires) light1(s.id);
    },
    lightBeacon: light1,
    /** @param {number} dt @param {number} t */
    update(dt, t) {
      now = t;
      timeUniform.value = t % 1000;
      const mode = state.mode;
      const player = state.player.position;
      const e = world.sunDir.y;
      const night = 1 - Math.min(1, Math.max(0, (e + 0.12) / 0.14));
      const hemi = ctx.systems.world?.sky?.hemi;
      if (hemi) skyUniform.value.copy(hemi.color).multiplyScalar(hemi.intensity);

      const holding = mode === 'foot' && ctx.input?.down?.('KeyE');
      let wantPrompt = false;
      let lightSpire = null;
      let lightD2 = Infinity;
      const cam = camera.position;
      // Seconds since game:complete; a finale restored from a save is long settled.
      const finS = finaleAt >= 0 ? t - finaleAt : state.objectives.complete && !liveLit ? Infinity : -1;
      let anyLive = false;

      // Lazy construction: one piece per frame for the nearest unbuilt spire in range.
      let next = null;
      let nextD2 = BUILD_DISTANCE * BUILD_DISTANCE;
      for (const s of spires) {
        if (s.built >= 4) continue;
        const d2 = (s.base.x - cam.x) ** 2 + (s.base.z - cam.z) ** 2;
        if (d2 < nextD2) {
          nextD2 = d2;
          next = s;
        }
      }
      if (next) buildStep(next);

      for (let i = 0; i < spires.length; i++) {
        const s = spires[i];
        const b = entry(s.id);
        const lit = !!b?.lit;
        const dx = player.x - s.base.x;
        const dz = player.z - s.base.z;
        const dist = Math.hypot(dx, dz);

        // Near event with hysteresis.
        const near = mode !== 'title' && nextNear(s.near, dist);
        if (near && !s.near) events.emit('beacon:near', { id: s.id });
        s.near = near;

        if (mode === 'foot' && dist < 9) collide(s);

        // Waking: within 4.5 m of the axis, or close beside the pedestal anywhere round it.
        let inReach = false;
        if (mode === 'foot' && !lit && dist < 12) {
          toLocal(s, player.x, player.z);
          inReach = dist <= WAKE.radius || triangleSdf(local.x, local.z, PED_R) <= WAKE.pedestalReach;
        }
        if (inReach) wantPrompt = true;
        if (!lit && s.pin >= 0) {
          s.progress = s.pin;
        } else if (!lit) {
          const p = stepWakeProgress(s.progress, inReach && !!holding, dt);
          if (p !== s.progress) {
            s.progress = p;
            events.emit('beacon:wake:progress', { id: s.id, p });
            if (p >= 1) light1(s.id);
          }
        }

        // Visual state from `lit`.
        if (b?.lit && s.ign < 0) {
          s.ign = s.pending ? 0 : Infinity;
          s.fill0 = s.progress;
          s.dusted = !s.pending;
        } else if (!b?.lit && s.ign >= 0) {
          s.ign = -1;
          s.progress = 0;
          s.dusted = false;
        }
        s.pending = false;
        if (s.ign >= 0 && s.ign !== Infinity) {
          s.ign += dt;
          anyLive = true;
        }
        if (s.ign >= 0) ignition(s.ign, ign);
        else {
          ign.seam = 0;
          ign.ring = 0;
          ign.grow = 0;
          ign.pulse = 1;
        }
        if (s.ign >= 1.2 && !s.dusted) {
          s.dusted = true;
          dustRing(s);
        }
        finaleBeam(s.ign >= 0 ? finS : -1, s.order, fin);

        const u = s.stone.userData.uniforms;
        const fill = s.ign >= 0 ? s.fill0 + (1 - s.fill0) * ign.seam : s.progress;
        u.uFill.value = fill;
        u.uLit.value = ign.seam;
        // HDR seam: well above the bloom threshold once lit, so the glow carries.
        u.uSeamI.value = s.ign >= 0 ? 1.5 + 5 * ign.seam * (0.85 + 0.15 * fin.pulse) : s.progress > 0 ? 1.6 : 0;
        u.uHum.value = 0.08 * (1 - ign.seam) + night * 0.06 * (1 - ign.seam);
        const pulse = ign.pulse * fin.pulse;
        const glow = ign.seam * (0.9 + 0.1 * Math.sin(t * 1.2566)) * (0.75 + 0.25 * pulse) * (0.35 + 0.65 * night);
        s.pedMat.userData.uniforms.uGlow.value = glow;
        s.paveMat.userData.uniforms.uGlow.value = glow;
        s.decalMat.uniforms.uGlow.value = glow;

        // Ring: tilted and still when dormant; levels and turns when lit.
        const level = ign.ring;
        s.spin += dt * RING_SPEED * level * fin.ring;
        s.ringTilt.rotation.set(RING_TILT * (1 - level), s.spin, 0, 'XYZ');
        const tremble = !lit && s.progress > 0 && inReach && holding ? 0.002 : 0;
        s.ringTilt.position.set(
          tremble * Math.sin(t * 91.3),
          SPIRE.pedestalTop + SPIRE.ringY - RING_DROP + tremble * Math.sin(t * 77.1),
          tremble * Math.sin(t * 83.7),
        );

        beamParams.setXYZW(i, s.ign >= 0 ? ign.grow : 0, pulse, fin.width, fin.band);
        glowParams.setXYZW(i, s.ign >= 0 ? (0.4 + 0.6 * ign.seam) * (0.8 + 0.2 * pulse) : s.progress > 0 ? 0.35 : 0, fill, 0, 0);

        if (s.ign >= 0) {
          const ldx = s.base.x - cam.x;
          const ldz = s.base.z - cam.z;
          const d2 = ldx * ldx + ldz * ldz;
          if (d2 < lightD2) {
            lightD2 = d2;
            lightSpire = s;
          }
        }
      }
      liveLit = anyLive;
      beamParams.needsUpdate = true;
      glowParams.needsUpdate = true;
      setPrompt(wantPrompt);

      if (lightSpire && lightD2 < 400 * 400) {
        const ls = lightSpire;
        const d = Math.sqrt(lightD2) || 1;
        const off = R0 + 3.5;
        light.position.set(ls.base.x + ((cam.x - ls.base.x) / d) * off, ls.base.y + 7, ls.base.z + ((cam.z - ls.base.z) / d) * off);
        ignition(ls.ign, ign);
        finaleBeam(finS, ls.order, fin);
        light.intensity = 80 * ign.seam * (1 + 0.3 * (fin.pulse - 1)) * (0.4 + 0.6 * night);
        bronze.userData.uniforms.uGlow.value = ign.seam;
      } else {
        light.intensity = 0;
        bronze.userData.uniforms.uGlow.value = 0;
      }

      viewUniforms.uTanHalfFov.value = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      const size = ctx.renderer.getDrawingBufferSize(drawSize);
      viewUniforms.uViewportH.value = size.y;
      if (state.objectives.complete && allLitAt < 0) allLitAt = t - 10; // restored finale: clear at once
      if (!state.objectives.complete && countLit() < BEACON_TOTAL) allLitAt = -1;
      stormUniform.value = beamStorm(world.storm, allLitAt >= 0 ? t - allLitAt : -1);
      for (const s of spires) s.decalMat.uniforms.uStorm.value = stormUniform.value;
      beamMat.uniforms.uNight.value = night;
    },
    dispose() {
      offLit();
      offComplete();
      offStart();
      offQuality();
      setPrompt(false);
      for (const s of spires) {
        scene.remove(s.group);
        for (const g of s.owned) g.dispose();
        for (const m of s.mats) m.dispose();
      }
      monolithGeo.dispose();
      ringGeo.dispose();
      bronze.dispose();
      scene.remove(beam, light, shaftGlow, crown);
      beamGeo.dispose();
      crownGeo.dispose();
      crownMat.dispose();
      beamMat.dispose();
      glowGeo.dispose();
      glowMat.dispose();
    },
  };
}
