/**
 * The court and base of a Beacon Spire (spec beacon-realism B4, B9): the stepped pedestal
 * built of separate site-stone blocks, a flagstone court laid on the ground the player
 * actually stands on (`scatter.groundAt`, so it sits above the rock pavement), a kerb of
 * dressed blocks broken on the windward side, a sand bed in the joints, a lee drift against
 * the steps trailing downwind, fallen blocks from the top stage half buried in the lee half
 * with spall flakes, and on the mound a lee apron, a broken causeway with two marker stones,
 * and a debris skirt on the windward slope.
 *
 * Frames: the steps are built in the spire group's frame (corner at +z, y = 0 at the plinth
 * surface); everything else is world-aligned around the spire base (the mesh is turned by
 * -yaw inside the group), with heights relative to the base.
 * @module world/beaconLook/court
 */
import { mulberry32 } from '../../core/rng.js';
import { Emitter, V, chamferBox, hash01 } from './emit.js';

const SQ3 = Math.sqrt(3);
/** Pedestal tier sides and heights (spec 2.2; the collider keeps this plan). */
export const TIERS = Object.freeze([
  Object.freeze({ side: 9.6, y0: 0, y1: 0.3 }),
  Object.freeze({ side: 8.4, y0: 0.3, y1: 0.6 }),
  Object.freeze({ side: 7.2, y0: 0.6, y1: 1.6 }),
]);
/** Court radius and kerb ring (m). */
export const COURT = Object.freeze({ r: 12.4, kerbIn: 12.45, kerbOut: 13.15, bedOut: 15.2 });
/** Prevailing wind (direction it blows toward). */
const WIND = { x: Math.cos(0.5236), z: Math.sin(0.5236) };
/** Paving top above the ground the player stands on (m); within the 5 cm walk tolerance. */
export const PAVE_LIFT = 0.07;
const BED_LIFT = 0.05;

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Signed distance to an equilateral triangle (corner at +z, circumradius R). */
function triSdf(x, z, R) {
  const k = SQ3;
  const r = (R * k) / 2;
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

/** Smooth value noise in 2D (deterministic, cheap; for drift modulation at build time). */
function vnoise(x, z, seed) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const h = (i, j) => hash01((i * 73856093) ^ (j * 19349663) ^ seed);
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = h(xi, zi), b = h(xi + 1, zi), c = h(xi, zi + 1), d = h(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * Drift height (m) at a world-aligned local point: a lee drift against the steps trailing
 * downwind, small drifts in the lee of fallen blocks, and the court bed elsewhere at 0.
 * @param {number} x @param {number} z
 * @param {(x: number, z: number) => number} pedSdf
 * @param {{ both: boolean, mounds: Array<{x: number, z: number, h: number}>, seed: number }} o
 */
export function driftHeight(x, z, pedSdf, o) {
  const s = x * WIND.x + z * WIND.z;
  const c = -x * WIND.z + z * WIND.x;
  const n = 0.78 + 0.44 * vnoise(x / 2.7, z / 2.7, o.seed);
  const lee = (sa, k) => {
    const env = smoothstep(0.8, 3.0, sa) * (1 - smoothstep(4.5, 10.5, sa));
    const wide = 2.4 + 0.2 * Math.max(sa, 0);
    const heap = 0.42 + 0.58 * Math.exp(-Math.max(pedSdf(x, z), 0) / 2.2);
    return k * 0.95 * env * Math.exp(-((c / wide) ** 2)) * heap;
  };
  let h = lee(s, 1);
  if (o.both) h = Math.max(h, lee(-s, 0.7));
  for (const m of o.mounds) {
    const ds = (x - m.x) * WIND.x + (z - m.z) * WIND.z - 0.9;
    const dc = -(x - m.x) * WIND.z + (z - m.z) * WIND.x;
    h = Math.max(h, m.h * Math.exp(-((ds / 1.3) ** 2) - (dc / 0.9) ** 2) * (ds > -0.6 ? 1 : 0.4));
  }
  return h * n;
}

/**
 * Sand of the court bed above the ground at a world-aligned local point (m, without BED_LIFT):
 * the drifts, and a low skirt banked against the bottom step. The drawn bed and the height the
 * player stands at (courtStandHeight) both come from here.
 */
export function bedSand(x, z, pedSdf, o) {
  const pd = pedSdf(x, z);
  const skirt = 0.16 * Math.exp(-Math.max(pd, 0) / 0.9) * (0.7 + 0.6 * vnoise(x * 0.9, z * 0.9, o.seed + 5));
  return Math.max(driftHeight(x, z, pedSdf, o), skirt);
}

/** Signed distance to the pedestal's bottom step, world-aligned local frame. */
export function pedestalSdf(yaw) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const R = TIERS[0].side / SQ3;
  return (x, z) => triSdf(x * cy - z * sy, x * sy + z * cy, R);
}

/**
 * How far the sand bed stands above the walkable ground at a world-aligned local point, for the
 * feet and the camera (without it the Caller stood chest-deep in the lee drift). 0 off the bed.
 */
export function courtStandHeight(x, z, pedSdf, o) {
  if (x * x + z * z > COURT.r * COURT.r) return 0;
  const b = bedSand(x, z, pedSdf, o);
  return b + BED_LIFT * smoothstep(0, 0.1, b);
}

/**
 * The stepped pedestal of separate blocks (group frame). Returns the stone geometry.
 * @param {number} seed
 */
export function buildStepsGeometry(seed) {
  const rnd = mulberry32((seed ^ 0x57e9) >>> 0);
  const em = new Emitter();
  let id = 0;
  for (let ti = 0; ti < TIERS.length; ti++) {
    const T = TIERS[ti];
    const a = T.side / (2 * SQ3);
    const half = T.side / 2;
    const ch = ti === 0 ? 0.05 : 0.035;
    for (let k = 0; k < 3; k++) {
      const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
      const n = [Math.cos(fa), Math.sin(fa)];
      const t = [-Math.sin(fa), Math.cos(fa)];
      // Joints along the face (1.2-1.8 m blocks), corners at u = -half and +half.
      const js = [-half];
      let u = -half;
      while (u < half - 2.0) {
        u += 1.2 + rnd() * 0.6;
        js.push(u);
      }
      js.push(half);
      for (let b = 0; b + 1 < js.length; b++) {
        id++;
        const tone = 0.15 + 0.7 * hash01(seed * 17 + id);
        const hsh = hash01(seed * 7 + id * 13);
        const u0 = js[b], u1 = js[b + 1];
        const ua = u0 + ch, ub = u1 - ch;
        const ya = T.y0 + ch, yb = T.y1 - ch;
        // Inset at depth d: the corner of the inset triangle at u = +-(a - d) * sqrt3.
        const P = (uu, y, d, ao) => {
          const aa = a - d;
          const lim = aa * SQ3;
          const cu = Math.max(-lim, Math.min(lim, uu));
          const bw = u1 - u0;
          const lu = cu - u0;
          const cao = ao * (0.6 + 0.4 * smoothstep(0, 1.0, y));
          return V(n[0] * aa + t[0] * cu, y, n[1] * aa + t[1] * cu, -6, y, smoothstep(0.4, 0, lim - Math.abs(cu)), tone, cao, bw, T.y1 - T.y0, lu, y - T.y0, hsh, 6);
        };
        const f = [P(ua, ya, 0, 1), P(ub, ya, 0, 1), P(ub, yb, 0, 1), P(ua, yb, 0, 1)];
        em.quad(f[0], f[1], f[2], f[3], n[0], 0, n[1]);
        const j = [P(u0, T.y0, ch, 0.42), P(u1, T.y0, ch, 0.42), P(u1, T.y1, ch, 0.6), P(u0, T.y1, ch, 0.6)];
        em.quad(j[0], j[1], f[1], f[0], n[0], -1, n[1]);
        em.quad(j[3], j[2], f[2], f[3], n[0], 1, n[1]);
        em.quad(j[0], j[3], f[3], f[0], n[0] - t[0], 0, n[1] - t[1]);
        em.quad(j[1], j[2], f[2], f[1], n[0] + t[0], 0, n[1] + t[1]);
      }
    }
    // Tread: the top of the tier, inset by the chamfer.
    const at = a - ch;
    const mid = V(0, T.y1, 0, -6, T.y1, 0, 0.5, 0.9, 0, 0, 0, 0, 0.5, 6);
    for (let k = 0; k < 3; k++) {
      const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
      const n = [Math.cos(fa), Math.sin(fa)];
      const t = [-Math.sin(fa), Math.cos(fa)];
      const c0 = V(n[0] * at - t[0] * at * SQ3, T.y1, n[1] * at - t[1] * at * SQ3, -6, T.y1, 0.3, 0.5, 0.85, 0, 0, 0, 0, 0.5, 6);
      const c1 = V(n[0] * at + t[0] * at * SQ3, T.y1, n[1] * at + t[1] * at * SQ3, -6, T.y1, 0.3, 0.5, 0.85, 0, 0, 0, 0, 0.5, 6);
      em.tri(mid, c0, c1, 0, 1, 0);
    }
  }
  return em.build();
}

/**
 * The court: flagstones, kerb, sand bed and drifts (site stone and sand), world-aligned.
 * @param {{ ground: (x: number, z: number) => number, base: {x: number, y: number, z: number}, yaw: number, seed: number,
 *           both?: boolean, fallen?: Array<{x: number, z: number, h: number}>, part: 'paving'|'bed' }} o
 *   ground: world height of the walkable ground
 */
export function buildCourtGeometry(o) {
  const rnd = mulberry32((o.seed ^ (o.part === 'bed' ? 0xbed : 0x51ab)) >>> 0);
  const em = new Emitter();
  em.minNy = -0.5;
  const pedSdf = pedestalSdf(o.yaw);
  const G = (x, z) => o.ground(o.base.x + x, o.base.z + z) - o.base.y;
  const wantSide = (x, z) => x * WIND.x + z * WIND.z; // > 0 lee
  const driftOpt = { both: !!o.both, mounds: o.fallen ?? [], seed: o.seed };

  if (o.part === 'paving') {
    // Ring widths vary per site; a slab now and then runs across two rings, some are lifted
    // or tipped by heave, a few are gone (spec T13: no neat concentric rings).
    const radii = [1.3, 2.9, 4.5, 6.1, 7.8, 9.4, 10.95, COURT.r].map((r, i, a) => (i === 0 || i === a.length - 1 ? r : r + (rnd() - 0.5) * 0.55));
    /** Angular spans taken in ring ri by long slabs from the ring inside it. */
    const taken = radii.map(() => []);
    const GAP = 0.035;
    const BEV = 0.03;
    let id = 0;
    const slab = (poly, ri) => {
      let cx = 0, cz = 0;
      for (const p of poly) {
        cx += p[0] / poly.length;
        cz += p[1] / poly.length;
      }
      for (const p of poly) if (pedSdf(p[0], p[1]) < 0.06) return;
      id++;
      const tone = 0.15 + 0.7 * rnd();
      const hsh = rnd();
      const heave = rnd() < 0.12;
      const sink = ri >= 4 ? rnd() * 0.025 : rnd() * 0.008;
      const tx = (rnd() - 0.5) * (heave ? 0.06 : 0.022), tz = (rnd() - 0.5) * (heave ? 0.06 : 0.022);
      const contact = (x, z) => 0.45 + 0.55 * smoothstep(0, 1.6, pedSdf(x, z));
      // Block-local UV: metres from the slab's first vertex.
      const ox = poly[0][0], oz = poly[0][1];
      const top = [];
      const bev = [];
      const bot = [];
      let bw = 0;
      for (const p of poly) bw = Math.max(bw, Math.hypot(p[0] - cx, p[1] - cz) * 2);
      for (const [x, z] of poly) {
        const y = G(x, z) + PAVE_LIFT - sink + (x - cx) * tx + (z - cz) * tz;
        const dl = Math.max(0.2, Math.hypot(cx - x, cz - z));
        const ix = x + ((cx - x) * BEV) / dl;
        const iz = z + ((cz - z) * BEV) / dl;
        const ct = contact(x, z);
        const uv = [Math.hypot(ix - ox, iz - oz), 0.5 * Math.abs((ix - ox) * 0.7 - (iz - oz) * 0.7)];
        top.push(V(ix, y, iz, -6, y, 0, tone, ct, 0, 0, uv[0], uv[1], hsh, 1));
        bev.push(V(x, y - BEV, z, -6, y, 0.6, tone, 0.8 * ct, 0, 0, uv[0], uv[1], hsh, 1));
        bot.push(V(x, y - 0.14, z, -6, y, 0, tone, 0.35, 0, 0, uv[0], uv[1], hsh, 1));
      }
      const yc = G(cx, cz) + PAVE_LIFT - sink;
      const mid = V(cx, yc, cz, -6, yc, 0, tone, contact(cx, cz), 0, 0, Math.hypot(cx - ox, cz - oz), 0.3, hsh, 1);
      const n = poly.length;
      for (let i = 0; i < n; i++) em.tri(mid, top[i], top[(i + 1) % n], 0, 1, 0);
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const ox2 = (poly[i][0] + poly[j][0]) / 2 - cx;
        const oz2 = (poly[i][1] + poly[j][1]) / 2 - cz;
        em.quad(top[i], top[j], bev[j], bev[i], ox2, 0.5, oz2);
        em.quad(bev[i], bev[j], bot[j], bot[i], ox2, 0, oz2);
      }
    };
    for (let ri = 0; ri < radii.length - 1; ri++) {
      const r0 = radii[ri], r1 = radii[ri + 1];
      const n = Math.max(6, Math.round((Math.PI * (r0 + r1)) / (1.25 + rnd() * 0.45)));
      const off = rnd() * 6.283;
      const cuts = [];
      for (let k = 0; k <= n; k++) cuts.push(off + ((k + (k > 0 && k < n ? (rnd() - 0.5) * 0.5 : 0)) / n) * Math.PI * 2);
      const miss = ri >= 5 ? 0.12 : 0.02;
      for (let k = 0; k < n; k++) {
        if (rnd() < miss) continue;
        const a0 = cuts[k] + GAP / r0;
        const a1 = cuts[k + 1] - GAP / r0;
        const wrapA = (v) => ((v % 6.283185) + 6.283185) % 6.283185;
        if (taken[ri].some(([b0, b1]) => {
          const m = wrapA((a0 + a1) / 2 - b0);
          return m < wrapA(b1 - b0);
        })) continue;
        const am = (a0 + a1) / 2 + (rnd() - 0.5) * 0.06;
        const i0 = r0 + GAP + (rnd() - 0.5) * 0.08;
        // A long slab across into the next ring (that ring leaves the span free).
        const long = ri + 2 < radii.length && rnd() < 0.16;
        const o0 = (long ? radii[ri + 2] : r1) - GAP + (rnd() - 0.5) * 0.08;
        if (long) taken[ri + 1].push([a0 - 0.12 / r1, a1 + 0.12 / r1]);
        const P = (r, a) => [Math.cos(a) * r, Math.sin(a) * r];
        let poly = [P(i0, a0), P((i0 + o0) / 2, a0 + (rnd() - 0.5) * 0.015), P(o0, a0), P(o0, am), P(o0, a1), P((i0 + o0) / 2, a1 + (rnd() - 0.5) * 0.015), P(i0, a1), P(i0, am)];
        // Irregular outline, a chipped corner now and then.
        let cx = 0, cz = 0;
        for (const p of poly) {
          cx += p[0] / poly.length;
          cz += p[1] / poly.length;
        }
        poly = poly.map(([x, z]) => {
          const pull = rnd() * 0.05;
          const l = Math.hypot(cx - x, cz - z) || 1;
          return [x + ((cx - x) / l) * pull, z + ((cz - z) / l) * pull];
        });
        if (rnd() < 0.35) {
          const ci = 2 * Math.floor(rnd() * 4);
          const A = poly[(ci + poly.length - 1) % poly.length];
          const C = poly[ci];
          const B = poly[(ci + 1) % poly.length];
          const t = 0.2 + rnd() * 0.3;
          poly.splice(ci, 1, [C[0] + (A[0] - C[0]) * t, C[1] + (A[1] - C[1]) * t], [C[0] + (B[0] - C[0]) * t, C[1] + (B[1] - C[1]) * t]);
        }
        slab(poly, ri);
      }
    }
    // Kerb: dressed blocks round the court, broken on the windward third.
    const rm = (COURT.kerbIn + COURT.kerbOut) / 2;
    let a = rnd() * 6.283;
    const aEnd = a + Math.PI * 2 - 0.2;
    let kid = 0;
    let missed = 0;
    let leaned = 0;
    while (a < aEnd) {
      const len = 1.1 + rnd() * 0.6;
      const da = len / rm;
      const am = a + da / 2;
      a += da + (0.04 + rnd() * 0.05) / rm;
      kid++;
      const x = Math.cos(am) * rm;
      const z = Math.sin(am) * rm;
      const windward = -(x * WIND.x + z * WIND.z) / rm > 0.5;
      if (windward && missed < 3 && rnd() < 0.3) {
        missed++;
        continue;
      }
      const lean = windward && leaned < 2 && rnd() < 0.35 ? 0.2 + rnd() * 0.15 : (rnd() - 0.5) * 0.05;
      if (o.casters) o.casters.push({ x, z, h: 0.45, len, depth: 0.5 });
      if (lean > 0.15) leaned++;
      const hh = 0.45 + 0.12;
      const gy = Math.min(G(x, z), G(Math.cos(a) * rm, Math.sin(a) * rm), G(Math.cos(am - da / 2) * rm, Math.sin(am - da / 2) * rm));
      const yc = gy - 0.12 + hh / 2 + (lean > 0.15 ? -0.05 : 0);
      const tone = 0.2 + 0.6 * rnd();
      const attr = V(0, 0, 0, -6, 0.3, 0.1, tone, 1, 0, 0, 0, 0, hash01(kid * 7 + o.seed), 6);
      const tx = -Math.sin(am), tz = Math.cos(am);
      const rx = Math.cos(am), rz = Math.sin(am);
      const cl = Math.cos(lean), sl = Math.sin(lean);
      chamferBox(em, (v) => {
        const lx = v[0];
        // Lean outward: rotate (y, z) about the tangent axis.
        const ly = v[1] * cl - v[2] * sl;
        const lz = v[1] * sl + v[2] * cl;
        v[0] = x + tx * lx + rx * lz;
        v[2] = z + tz * lx + rz * lz;
        v[1] = yc + ly + (lz * 0.0);
        v[4] = v[1];
      }, len, hh, 0.5, 0.04, attr, (y) => 0.5 + 0.5 * smoothstep(-hh / 2, hh / 2, y));
    }
    return em.build();
  }

  // Sand bed with the drifts: a staggered polar grid with smooth normals and a ragged rim.
  const NR = 48;
  const NA = 144;
  const R0 = 2.4;
  const grid = [];
  const fray = (a) => 0.55 + 0.9 * vnoise(Math.cos(a) * 2.2 + 5, Math.sin(a) * 2.2 + 5, o.seed) + 0.4 * vnoise(Math.cos(a) * 6 + 9, Math.sin(a) * 6, o.seed + 3);
  for (let ir = 0; ir <= NR; ir++) {
    const row = [];
    const f = ir / NR;
    for (let ia = 0; ia < NA; ia++) {
      const a = ((ia + (ir % 2) * 0.5) / NA) * Math.PI * 2;
      const rOut = COURT.bedOut - 0.6 + fray(a);
      let r = R0 + (rOut - R0) * Math.pow(f, 1.3);
      const x = Math.cos(a) * r;
      const z = Math.sin(a) * r;
      const dh = driftHeight(x, z, pedSdf, driftOpt);
      const pd = pedSdf(x, z);
      const y = G(x, z) + BED_LIFT + bedSand(x, z, pedSdf, driftOpt);
      const ao = (0.62 + 0.38 * clamp01(dh / 0.15 + smoothstep(12.3, 13.4, r))) * (0.55 + 0.45 * smoothstep(-0.1, 1.2, pd));
      // Edge alpha: the outer 0.8 m of the bed frays (discarded against noise in the shader).
      const edge = ir === NR ? 0 : clamp01((rOut - r) / 0.8);
      row.push({ v: V(x, y, z, -6, y, -1, 0.5, ao, 0, 0, 0, 0, 0.5, edge < 1 ? edge * 0.99 : 1), inside: pd < -0.4 });
    }
    grid.push(row);
  }
  const nrm = (ir, ia) => {
    const row = grid[ir];
    const p = row[(ia + NA - 1) % NA].v, nx = row[(ia + 1) % NA].v;
    const o2 = grid[Math.min(NR, ir + 1)][ia].v, i2 = grid[Math.max(0, ir - 1)][ia].v;
    const ta = [nx[0] - p[0], nx[1] - p[1], nx[2] - p[2]];
    const tr = [o2[0] - i2[0], o2[1] - i2[1], o2[2] - i2[2]];
    let n0 = tr[1] * ta[2] - tr[2] * ta[1];
    let n1 = tr[2] * ta[0] - tr[0] * ta[2];
    let n2 = tr[0] * ta[1] - tr[1] * ta[0];
    if (n1 < 0) {
      n0 = -n0;
      n1 = -n1;
      n2 = -n2;
    }
    const l = Math.hypot(n0, n1, n2) || 1;
    return [n0 / l, n1 / l, n2 / l];
  };
  const N = grid.map((row, ir) => row.map((_, ia) => nrm(ir, ia)));
  for (let ir = 0; ir < NR; ir++) {
    for (let ia = 0; ia < NA; ia++) {
      const ib = (ia + 1) % NA;
      const A0 = grid[ir][ia], A1 = grid[ir][ib], B0 = grid[ir + 1][ia], B1 = grid[ir + 1][ib];
      if (A0.inside && A1.inside && B0.inside && B1.inside) continue;
      if (ir % 2 === 0) {
        em.smoothTri(A0.v, N[ir][ia], B0.v, N[ir + 1][ia], A1.v, N[ir][ib]);
        em.smoothTri(A1.v, N[ir][ib], B0.v, N[ir + 1][ia], B1.v, N[ir + 1][ib]);
      } else {
        em.smoothTri(A0.v, N[ir][ia], B1.v, N[ir + 1][ib], A1.v, N[ir][ib]);
        em.smoothTri(A0.v, N[ir][ia], B0.v, N[ir + 1][ia], B1.v, N[ir + 1][ib]);
      }
    }
  }
  void wantSide;
  return em.build();
}

/**
 * Fallen blocks from the top stage and spall flakes (shaft stone), world-aligned. Also
 * returns the lee mounds the bed should heap behind them.
 * @param {{ ground: (x: number, z: number) => number, base: {x: number, y: number, z: number}, yaw: number, seed: number,
 *           count: number, dims: Array<{len: number, h: number, depth: number}> }} o
 */
export function planFallen(o) {
  const rnd = mulberry32((o.seed ^ 0xfa11) >>> 0);
  const cy = Math.cos(o.yaw), sy = Math.sin(o.yaw);
  const PED_R = TIERS[0].side / SQ3;
  const pedSdf = (x, z) => triSdf(x * cy - z * sy, x * sy + z * cy, PED_R);
  const out = [];
  const leeA = Math.atan2(WIND.z, WIND.x);
  for (let i = 0, tries = 0; out.length < o.count && tries < 200; tries++) {
    const a = leeA + (rnd() - 0.5) * 2.6;
    const r = 5.8 + rnd() * 5.2;
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (pedSdf(x, z) < 1.2) continue;
    if (out.some((b) => Math.hypot(b.x - x, b.z - z) < 2.2)) continue;
    const d = o.dims[i % Math.max(1, o.dims.length)] ?? { len: 1.3, h: 0.8, depth: 0.7 };
    const s = i < o.dims.length ? 1 : 0.75 + rnd() * 0.3;
    out.push({
      x, z,
      len: Math.max(0.7, d.len * s), h: d.h * s, depth: d.depth * s,
      yaw: rnd() * Math.PI * 2,
      tilt: (10 + rnd() * 25) * (Math.PI / 180),
      tiltAxis: rnd() * Math.PI * 2,
      bury: 0.33 + rnd() * 0.33,
      tone: rnd(),
    });
    i++;
  }
  return out;
}

/**
 * @param {ReturnType<typeof planFallen>} blocks
 * @param {{ ground: (x: number, z: number) => number, base: {x: number, y: number, z: number}, seed: number }} o
 */
export function buildFallenGeometry(blocks, o) {
  const rnd = mulberry32((o.seed ^ 0xf1a4e) >>> 0);
  const em = new Emitter();
  em.minNy = -0.6;
  const G = (x, z) => o.ground(o.base.x + x, o.base.z + z) - o.base.y;
  const place = (b, hy) => {
    const cyw = Math.cos(b.yaw), syw = Math.sin(b.yaw);
    const ax = Math.cos(b.tiltAxis), az = Math.sin(b.tiltAxis);
    const ct = Math.cos(b.tilt), st = Math.sin(b.tilt);
    const g = Math.min(G(b.x, b.z), G(b.x + 0.5, b.z), G(b.x, b.z + 0.5));
    const yc = g + hy * (1 - 2 * b.bury);
    return (v) => {
      // Yaw, then tilt about a horizontal axis (Rodrigues).
      const x = v[0] * cyw - v[2] * syw;
      const z = v[0] * syw + v[2] * cyw;
      const y = v[1];
      // p' = p cos + (k x p) sin + k (k . p)(1 - cos), k = (ax, 0, az).
      const dot = ax * x + az * z;
      const nx = x * ct - az * y * st + ax * dot * (1 - ct);
      const ny = y * ct + (az * x - ax * z) * st;
      const nz = z * ct + ax * y * st + az * dot * (1 - ct);
      v[0] = b.x + nx;
      v[1] = yc + ny;
      v[2] = b.z + nz;
      v[4] = Math.max(0, v[1]);
    };
  };
  for (const b of blocks) {
    const attr = V(0, 0, 0, -6, 0.5, 0.4, b.tone, 1, 0, 0, 0, 0, hash01(Math.floor(b.x * 100)), 4);
    chamferBox(em, place(b, b.h / 2), b.len, b.h, b.depth, 0.04, attr, (y) => 0.55 + 0.45 * smoothstep(-b.h / 2, b.h / 3, y));
  }
  // Spall flakes near the blocks and the steps' lee.
  const nf = 12 + Math.floor(rnd() * 8);
  for (let i = 0; i < nf; i++) {
    const b = blocks[i % Math.max(1, blocks.length)];
    if (!b) break;
    const a = rnd() * Math.PI * 2;
    const r = b.len * 0.6 + rnd() * 1.6;
    const s = 0.05 + rnd() * 0.15;
    const f = { x: b.x + Math.cos(a) * r, z: b.z + Math.sin(a) * r, yaw: rnd() * 6, tilt: rnd() * 0.5, tiltAxis: rnd() * 6, bury: 0.3, tone: rnd() };
    const attr = V(0, 0, 0, -6, 0.1, 0.6, f.tone, 1, 0, 0, 0, 0, rnd(), 4);
    chamferBox(em, place(f, s * 0.2), s * (1.2 + rnd()), s * 0.4, s, 0.01, attr);
  }
  return em.build();
}

/**
 * One sand lobe on the mound (world-aligned local frame). Coverage is 1 inside, falling to 0 at
 * a tapered outline (wide at the court, narrowing to a tail) with slow lobes along it.
 * @param {Emitter} em
 * @param {(x: number, z: number) => number} G ground height relative to the base
 * @param {number} seed
 * @param {{ a: number, half: number, r0: number, r1: number, h: number, bend: number, na: number, nr: number }} p
 */
function lobe(em, G, seed, p) {
  const grid = [];
  const cov = [];
  for (let ir = 0; ir <= p.nr; ir++) {
    const row = [];
    const crow = [];
    const tr = ir / p.nr;
    const r = p.r0 + (p.r1 - p.r0) * tr;
    for (let ia = 0; ia <= p.na; ia++) {
      const fa = ia / p.na;
      const phi = (fa - 0.5) * 2 * p.half;
      const a = p.a + phi;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      // Tapered half-width with slow lobes, bent a little downwind toward the tail.
      const ha = p.half * (1 - 0.62 * Math.pow(tr, 1.25)) * (0.6 + 0.8 * vnoise(r / 3.6, 3.3, seed)) * (0.85 + 0.3 * vnoise(r / 1.7, 8.1, seed + 6));
      const off = phi - p.bend * tr * tr;
      const lat = 1 - (off / ha) ** 2;
      const tip = 1 - smoothstep(0.62, 1.0, tr + 0.25 * (vnoise(fa * 5, 7.1, seed + 2) - 0.5));
      const c = Math.min(1.4, lat * 1.6) * tip + 0.5 * (vnoise(x / 3.2, z / 3.2, seed + 4) - 0.5) + 0.25 * (vnoise(x / 1.4, z / 1.4, seed + 7) - 0.5);
      const cc = Math.max(-0.5, Math.min(1, c));
      // Height: a smooth ridge, sinking to the rock where the coverage ends.
      const prof = Math.pow(Math.sin(Math.PI * Math.min(1, 0.08 + tr * 1.05)), 0.8);
      const n = 0.75 + 0.5 * vnoise(x / 4, z / 4, seed + 9);
      const h = 0.03 + p.h * prof * n * smoothstep(0.1, 0.9, cc);
      const y = G(x, z) + h;
      row.push(V(x, y, z, -6, y, -1, 0.5, 0.92, 0, 0, 0, 0, 0.5, 2 + Math.max(0, cc) * 0.999));
      crow.push(cc);
    }
    grid.push(row);
    cov.push(crow);
  }
  // Smooth normals from the grid (the sand reads as one soft form, not facets).
  const N = grid.map((row, ir) => row.map((_, ia) => {
    const a = grid[ir][Math.min(p.na, ia + 1)], b = grid[ir][Math.max(0, ia - 1)];
    const c = grid[Math.min(p.nr, ir + 1)][ia], d = grid[Math.max(0, ir - 1)][ia];
    const tu = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
    const tv = [c[0] - d[0], c[1] - d[1], c[2] - d[2]];
    let nx = tu[1] * tv[2] - tu[2] * tv[1], ny = tu[2] * tv[0] - tu[0] * tv[2], nz = tu[0] * tv[1] - tu[1] * tv[0];
    if (ny < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const l = Math.hypot(nx, ny, nz) || 1;
    return [nx / l, ny / l, nz / l];
  }));
  for (let ir = 0; ir < p.nr; ir++) {
    for (let ia = 0; ia < p.na; ia++) {
      // Quads that are certainly bare rock are not drawn at all.
      if (Math.max(cov[ir][ia], cov[ir][ia + 1], cov[ir + 1][ia], cov[ir + 1][ia + 1]) < -0.15) continue;
      const A = grid[ir][ia], B = grid[ir][ia + 1], C = grid[ir + 1][ia + 1], D = grid[ir + 1][ia];
      em.smoothTri(A, N[ir][ia], B, N[ir][ia + 1], C, N[ir + 1][ia + 1]);
      em.smoothTri(A, N[ir][ia], C, N[ir + 1][ia + 1], D, N[ir + 1][ia]);
    }
  }
}

/**
 * Siting on the mound (spec B9): a sand apron on the lee third of the mound, a broken
 * causeway of kerb stones and sunk slabs down the side facing First Camp, two marker stelae
 * where it meets the sand, and a debris skirt of slid blocks on the windward slope. Breaks
 * the machined outline of the plinth mound. World-aligned, site stone and sand.
 * @param {{ ground: (x: number, z: number) => number, base: {x: number, y: number, z: number}, seed: number, toward?: {x: number, z: number} }} o
 *   toward: world point the causeway faces (First Camp; the origin by default)
 */
export function buildMoundGeometry(o) {
  const rnd = mulberry32((o.seed ^ 0x30d) >>> 0);
  const em = new Emitter();
  em.minNy = -0.6;
  const G = (x, z) => o.ground(o.base.x + x, o.base.z + z) - o.base.y;
  // Sand lobes on the mound: a tapered lee apron and a smaller skirt on the crosswind flank.
  // Coverage is a smooth field in mound space (angle and radius) carried per vertex on a fine
  // grid (aux = 2 + coverage); the shader pushes it about with two octaves of world noise per
  // fragment and thins the sand toward the rock, so no edge is ruler-straight or stepped.
  const leeA = Math.atan2(WIND.z, WIND.x) + (rnd() - 0.5) * 0.3;
  lobe(em, G, o.seed, { a: leeA + (rnd() - 0.5) * 0.15, half: 1.05, r0: 13.9, r1: 39, h: 0.9, bend: 0.18, na: 76, nr: 40 });
  lobe(em, G, o.seed + 31, { a: leeA - 1.55 + (rnd() - 0.5) * 0.3, half: 0.42, r0: 14.6, r1: 27, h: 0.35, bend: -0.1, na: 30, nr: 22 });
  // Causeway toward First Camp.
  const tw = o.toward ?? { x: 0, z: 0 };
  const ca = Math.atan2(tw.z - o.base.z, tw.x - o.base.x);
  const dx = Math.cos(ca), dz = Math.sin(ca);
  const px = -dz, pz = dx;
  const box = (cx, cz, sx, sy, sz, yaw, tilt, sink, tone) => {
    const g = Math.min(G(cx, cz), G(cx + 0.4, cz), G(cx, cz + 0.4), G(cx - 0.4, cz - 0.4));
    const yc = g + sy / 2 - sink;
    const cyw = Math.cos(yaw), syw = Math.sin(yaw), ct = Math.cos(tilt), st = Math.sin(tilt);
    const attr = V(0, 0, 0, -6, 0.3, 0.2, tone, 1, 0, 0, 0, 0, rnd(), 6);
    chamferBox(em, (v) => {
      const ly = v[1] * ct - v[2] * st;
      const lz = v[1] * st + v[2] * ct;
      const x = v[0] * cyw - lz * syw;
      const z = v[0] * syw + lz * cyw;
      v[0] = cx + x;
      v[2] = cz + z;
      v[1] = yc + ly;
      v[4] = v[1];
    }, sx, sy, sz, 0.035, attr, (y) => 0.55 + 0.45 * smoothstep(-sy / 2, sy / 2, y));
  };
  const along = Math.atan2(dz, dx);
  for (const side of [-1, 1]) {
    let r = 13.8 + rnd() * 0.6;
    while (r < 34) {
      const len = 0.9 + rnd() * 0.5;
      if (rnd() > 0.42) {
        const cx = dx * (r + len / 2) + px * side * 1.5 + (rnd() - 0.5) * 0.15;
        const cz = dz * (r + len / 2) + pz * side * 1.5 + (rnd() - 0.5) * 0.15;
        const tilt = rnd() < 0.25 ? (rnd() - 0.5) * 0.5 : (rnd() - 0.5) * 0.08;
        // Kerb stones half drowned in the sand and the slope wash.
        box(cx, cz, len, 0.42, 0.42, -along + (rnd() - 0.5) * 0.12, tilt, 0.2 + rnd() * 0.14, rnd() * 0.6);
      }
      r += len + 0.06 + (rnd() < 0.15 ? 1.2 : 0);
    }
  }
  // Sunk paving between the lines, at irregular intervals.
  for (let r = 14.5; r < 33; r += 1.1 + rnd() * 1.8) {
    if (rnd() < 0.5) continue;
    const cx = dx * r + px * (rnd() - 0.5) * 0.6, cz = dz * r + pz * (rnd() - 0.5) * 0.6;
    box(cx, cz, 0.9 + rnd() * 0.5, 0.2, 1.2 + rnd() * 0.6, -along + (rnd() - 0.5) * 0.3, (rnd() - 0.5) * 0.12, 0.17, rnd() * 0.5);
  }
  // Marker stelae where the causeway meets the sand (one leaning 6 degrees).
  for (const side of [-1, 1]) {
    const r = 35.5 + rnd() * 1.5;
    const cx = dx * r + px * side * 2.4, cz = dz * r + pz * side * 2.4;
    box(cx, cz, 0.62, 2.55, 0.46, -along + (rnd() - 0.5) * 0.2, side > 0 ? 0.105 : 0.01, 0.35, 0.3 + rnd() * 0.3);
  }
  // Debris skirt on the windward slope.
  const windA = Math.atan2(-WIND.z, -WIND.x);
  const nd = 10 + Math.floor(rnd() * 7);
  for (let i = 0; i < nd; i++) {
    const a = windA + (rnd() - 0.5) * 2.0;
    const r = 14 + rnd() * 14;
    const s = 0.4 + rnd() * 0.8;
    box(Math.cos(a) * r, Math.sin(a) * r, s * (1 + rnd()), s * (0.4 + rnd() * 0.4), s, rnd() * 6, (rnd() - 0.5) * 0.6, s * 0.25, rnd());
  }
  return em.build();
}
