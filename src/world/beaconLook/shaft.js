/**
 * The beacon shaft as masonry (spec beacon-realism B3): five stages closed by projecting
 * string courses, coursed ashlar in running bond with chamfered (V-jointed) blocks, a
 * continuous helical twist, a door-high blind niche at the foot of each face, a seam slot up
 * the middle of each face lined with glass pieces (some missing), an eroded and undercut foot,
 * lifting bosses, a broken corner at the top, and a bronze lantern on the top.
 *
 * `planShaft` is pure data (tested); `buildShaftGeometry` turns a plan into three geometries:
 * stone (shaft material), glass (seam pieces, niche grilles, lantern throat) and bronze (race,
 * lantern fins, finial). Local frame: y = 0 at the pedestal top, shaft axis on y.
 *
 * Faces: corner k sits at angle pi/2 + k * 2pi/3 (corner 0 on +z, as the pedestal collider);
 * face k runs from corner k (u = -half) to corner k + 1 (u = +half).
 * @module world/beaconLook/shaft
 */
import { mulberry32 } from '../../core/rng.js';
import { Emitter, V, chamferBox, hash01 } from './emit.js';
import { STAGE_FRACTIONS } from './sites.js';

const SQ3 = Math.sqrt(3);
/** Seam slot half-width, depth, glass depth (m). */
export const SLOT_HALF = 0.12;
export const SLOT_DEPTH = 0.3;
export const GLASS_DEPTH = 0.25;
/** Blind niche at the foot of each face (m). */
export const NICHE = Object.freeze({ h: 2.1, w: 0.9, d: 0.45 });
/** String course: height, projection, step-in of the stage above (m). */
export const STRING = Object.freeze({ h: 0.55, p: 0.18, step: 0.1 });
/** Cornice on top of the last stage (m). */
const CORNICE = 0.5;
/** Glass kinds (aBlk.w on the glass geometry). */
export const GLASS_KIND = Object.freeze({ seam: 0, niche: 1, plate: 2, throat: 3 });
/** Block chamfer by course: the lowest three are worn rounder (spec B3). */
const chamfOf = (ci) => (ci === 0 ? 0.055 : ci === 1 ? 0.035 : ci === 2 ? 0.028 : 0.02);
/** Side of the pedestal's top tier, which carries the wake plates (court.js TIERS[2]). */
const PLATE_TIER_SIDE = 7.2;
/** Prevailing wind (direction the wind blows toward), as heightfield.PREVAILING_WIND. */
const WIND = { x: Math.cos(0.5236), z: Math.sin(0.5236) };

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const smoothstep = (a, b, v) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/**
 * @typedef {Object} ShaftParams
 * @property {number} H         shaft height, m
 * @property {number} sideFoot  side at the foot, m
 * @property {number} sideTop   side at the top, m
 * @property {number} twist     total twist, radians
 * @property {number} lantern   lantern height, m
 * @property {number} [throat]  throat diameter, m
 * @property {number} [finial]  finial height, m
 * @property {number} [missing] blocks missing from the top corner (3-5)
 * @property {number} [shear]   sheared head: the top is broken off on a slant this deep (m)
 * @property {number} seed
 */

/**
 * Plan the shaft: stages, courses, joints, seam pieces and missing blocks. Pure data.
 * @param {ShaftParams} p
 */
export function planShaft(p) {
  const rnd = mulberry32((p.seed ^ 0x5ba1f) >>> 0);
  const H = p.H;
  const stages = [];
  let y = 0;
  for (let i = 0; i < STAGE_FRACTIONS.length; i++) {
    const h = i === STAGE_FRACTIONS.length - 1 ? H - y : STAGE_FRACTIONS[i] * H;
    const last = i === STAGE_FRACTIONS.length - 1;
    stages.push({ i, y0: y, y1: y + h, wallTop: last ? y + h : y + h - STRING.h, last });
    y += h;
  }
  const sideAt = (yy) => p.sideFoot + (p.sideTop - p.sideFoot) * clamp01(yy / H);
  const stageAt = (yy) => {
    for (const s of stages) if (yy < s.y1 - 1e-6) return s.i;
    return stages.length - 1;
  };
  /** Face apothem of stage `si` at height `yy` (before the string-course projection). */
  const apothem = (yy, si = stageAt(yy)) => sideAt(yy) / (2 * SQ3) - STRING.step * si;

  /** @type {Array<{y0: number, y1: number, stage: number, inner: number, n: number, joints: number[][][]}>} */
  const courses = [];
  for (const s of stages) {
    let y0 = s.y0;
    const heights = [];
    if (s.i === 0) {
      heights.push(NICHE.h);
      y0 += NICHE.h;
    }
    const len = s.wallTop - y0;
    const target = 1.2 - 0.45 * ((y0 + s.wallTop) / 2 / H);
    const n = Math.max(1, Math.round(len / target));
    const w = [];
    let sum = 0;
    for (let k = 0; k < n; k++) {
      const v = 1 + (rnd() - 0.5) * 0.16;
      w.push(v);
      sum += v;
    }
    for (const v of w) heights.push((v / sum) * len);
    let yy = s.y0;
    for (const h of heights) {
      const ci = courses.length;
      const parity = ci % 2;
      const n2 = s.i <= 1 ? 2 + parity : 1 + parity;
      courses.push({ y0: yy, y1: yy + h, stage: s.i, inner: ci === 0 ? NICHE.w / 2 : SLOT_HALF, n: n2, joints: [] });
      yy += h;
    }
  }
  // Joints: per face, per half, normalised positions t in (0, 1) from the inner edge (slot or
  // niche) to the arris. Running bond: a joint never within 0.25 m of one in the course below.
  const half = (c, yy) => apothem(yy, c.stage) * SQ3;
  for (let ci = 0; ci < courses.length; ci++) {
    const c = courses[ci];
    const below = ci > 0 && courses[ci - 1].stage === c.stage ? courses[ci - 1] : null;
    for (let f = 0; f < 3; f++) {
      const faces = [];
      for (let hs = 0; hs < 2; hs++) {
        const js = [];
        const span = half(c, c.y0) - c.inner;
        for (let k = 1; k < c.n; k++) {
          let t = k / c.n + (rnd() - 0.5) * 0.04;
          if (below) {
            const bj = below.joints[f][hs];
            const spanB = half(below, c.y0) - below.inner;
            for (let tries = 0; tries < 6; tries++) {
              const u = c.inner + t * span;
              let clash = false;
              for (const tb of bj) if (Math.abs(below.inner + tb * spanB - u) < 0.26) clash = true;
              if (!clash) break;
              t = clamp01(t + (k / c.n < 0.5 ? -0.06 : 0.06));
            }
          }
          js.push(Math.min(0.9, Math.max(0.1, t)));
        }
        faces.push(js);
      }
      c.joints.push(faces);
    }
  }

  // Seam glass pieces: from the niche head to near the top, skipping the string courses.
  const gaps = stages.filter((s) => !s.last).map((s) => [s.wallTop - 0.06, s.y1 + 0.12]);
  const pieces = [];
  for (let f = 0; f < 3; f++) {
    const list = [];
    let yy = NICHE.h + 0.12;
    let lastMissing = false;
    while (yy < H - 0.5) {
      const gap = gaps.find((g) => yy >= g[0] - 1e-6 && yy < g[1]);
      if (gap) {
        yy = gap[1];
        continue;
      }
      let y1 = Math.min(H - 0.4, yy + 0.9 + rnd() * 0.5);
      const cut = gaps.find((g) => g[0] > yy && g[0] < y1);
      if (cut) y1 = cut[0];
      if (y1 - yy < 0.3) {
        yy = y1 + 0.12;
        continue;
      }
      const missing = !lastMissing && list.length > 1 && rnd() < 0.11;
      list.push({ y0: yy, y1, present: !missing });
      lastMissing = missing;
      yy = y1 + 0.12;
    }
    // At least two missing pieces per face, never the lowest two.
    let miss = list.filter((q) => !q.present).length;
    for (let k = 3; miss < 2 && k < list.length; k += 7) {
      if (list[k].present && list[k - 1].present && (k + 1 >= list.length || list[k + 1].present)) {
        list[k].present = false;
        miss++;
      }
    }
    pieces.push(list);
  }

  // Missing blocks at one top corner (corner c + 1, between face c and face c + 1).
  const corner = Math.floor(rnd() * 3);
  const count = Math.max(3, Math.min(5, p.missing ?? 4));
  const last = courses.length - 1;
  const want = [
    [last, corner, 1],
    [last, (corner + 1) % 3, 0],
    [last - 1, corner, 1],
    [last - 1, (corner + 1) % 3, 0],
    [last - 2, corner, 1],
  ].slice(0, count);
  const missing = want.map(([ci, face, hs]) => {
    const c = courses[ci];
    const span = half(c, c.y0) - c.inner;
    const tLast = c.n > 1 ? c.joints[face][hs][c.n - 2] : 0;
    return { course: ci, face, half: hs, len: (1 - tLast) * span, h: c.y1 - c.y0, depth: 0.7 };
  });

  return { H, twist: p.twist, lantern: p.lantern, throat: p.throat ?? 1.6, finial: p.finial ?? 0, sideFoot: p.sideFoot, sideTop: p.sideTop, stages, courses, pieces, missing, corner, seed: p.seed, shear: p.shear ?? 0 };
}

/** One course per stage wall (the niche course kept), for the mid LOD. */
function midCourses(plan) {
  const out = [plan.courses[0]];
  for (const s of plan.stages) {
    const y0 = s.i === 0 ? plan.courses[0].y1 : s.y0;
    out.push({ y0, y1: s.wallTop, stage: s.i, inner: SLOT_HALF, n: 1, joints: [[[], []], [[], []], [[], []]] });
  }
  return out;
}

/** Apothem of the plan's stage face at `y` (stage chosen by `y` unless given). */
export function planApothem(plan, y, si) {
  const side = plan.sideFoot + (plan.sideTop - plan.sideFoot) * clamp01(y / plan.H);
  let s = si;
  if (s === undefined) {
    s = plan.stages.length - 1;
    for (const st of plan.stages)
      if (y < st.y1 - 1e-6) {
        s = st.i;
        break;
      }
  }
  return side / (2 * SQ3) - STRING.step * s;
}

/** Twist angle at height y. */
export function twistAt(plan, y) {
  return plan.twist * clamp01(y / plan.H);
}

/**
 * Build the shaft geometries from a plan.
 * @param {ReturnType<typeof planShaft>} plan
 * @param {{ lod?: 'near'|'mid', yaw?: number, tone?: number, plates?: boolean, stage?: number }} [opt]
 *   stage: build only this stage (and what sits on it), for building a spire over several frames
 * @returns {{ stone: import('three').BufferGeometry, glass: import('three').BufferGeometry, bronze: import('three').BufferGeometry, triangles: number }}
 */
export function buildShaftGeometry(plan, opt = {}) {
  const lod = opt.lod ?? 'near';
  const near = lod === 'near';
  const yaw = opt.yaw ?? 0;
  const H = plan.H;
  const rnd = mulberry32((plan.seed ^ 0x77e1) >>> 0);
  const xf = (v) => {
    const r = twistAt(plan, v[1]);
    const c = Math.cos(r);
    const s = Math.sin(r);
    const x = v[0];
    const z = v[2];
    v[0] = x * c - z * s;
    v[2] = x * s + z * c;
  };
  const stone = new Emitter(xf);
  const glass = new Emitter(xf);
  const bronze = new Emitter(xf);

  // Face frames (untwisted).
  const FN = [];
  const FT = [];
  const windK = [];
  for (let k = 0; k < 3; k++) {
    const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
    FN.push([Math.cos(fa), Math.sin(fa)]);
    FT.push([-Math.sin(fa), Math.cos(fa)]);
    // World normal (group rotation.y = yaw), against the wind = windward.
    const wx = FN[k][0] * Math.cos(yaw) + FN[k][1] * Math.sin(yaw);
    const wz = -FN[k][0] * Math.sin(yaw) + FN[k][1] * Math.cos(yaw);
    windK.push(smoothstep(-0.2, 0.6, -(wx * WIND.x + wz * WIND.z)));
  }
  const ap = (y, si) => planApothem(plan, y, si);
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  /**
   * Sand-blast undercut of the foot (inward metres): a horizontal scoured band whose height,
   * width and depth vary slowly round the shaft. Everything is a function of the angle round
   * the axis and the outward direction there (not of the face), so two faces agree at their
   * shared arris and the band runs round the corner unbroken.
   */
  const erosion = (k, u, y) => {
    if (y > 1.9 || !near) return 0;
    const a0 = ap(Math.min(y, 1.8), 0);
    const px = FN[k][0] * a0 + FT[k][0] * u;
    const pz = FN[k][1] * a0 + FT[k][1] * u;
    const l = Math.hypot(px, pz) || 1;
    const th = Math.atan2(pz, px);
    const wx = (px * cyaw + pz * syaw) / l;
    const wz = (-px * syaw + pz * cyaw) / l;
    const wk = smoothstep(-0.2, 0.6, -(wx * WIND.x + wz * WIND.z));
    const ym = 0.74 + 0.15 * Math.sin(th * 3 + 1.3 + plan.seed % 7) + 0.05 * Math.sin(th * 7);
    const wd = 0.3 * (0.85 + 0.25 * Math.sin(th * 5 + 0.4));
    const dep = 0.065 * wk * (0.72 + 0.28 * Math.sin(th * 4 + 2));
    return dep * Math.exp(-(((y - ym) / wd) ** 2));
  };
  /**
   * Point on face k at lateral u, height y, depth d (inward) from stage si's face. Inside the
   * undercut the face is pushed in and the lateral position scaled with it, so the eroded faces
   * still meet at the arris.
   */
  const W = (k, u, y, d, si) => {
    const ab = ap(y, si);
    const e = erosion(k, u, y);
    const s = e > 0 ? (ab - d - e) / Math.max(1e-3, ab - d) : 1;
    const a = ab - d - e;
    return [FN[k][0] * a + FT[k][0] * u * s, y, FN[k][1] * a + FT[k][1] * u * s];
  };
  /** Contact darkening at the foot (about 40% at the tread, gone by 1.8 m). */
  const hAO = (y) => 0.6 + 0.4 * smoothstep(0, 1.8, y);
  const onlyStage = opt.stage;
  /** Sheared head (Quiet Tooth): height of the break at angle th round the axis. */
  const shearTh0 = plan.corner * 2.1 + 0.6;
  const shearCut = (k, u) => {
    const a0 = ap(H - 1, plan.stages.length - 1);
    const th = Math.atan2(FN[k][1] * a0 + FT[k][1] * u, FN[k][0] * a0 + FT[k][0] * u);
    return H + 0.01 - plan.shear * (0.5 + 0.5 * Math.cos(th - shearTh0)) - 0.4 * Math.sin(th * 3 + 1);
  };
  const sheared = (k, u, y) => near && plan.shear > 0 && y > shearCut(k, u);
  const inStage = (si) => onlyStage === undefined || si === onlyStage;
  const seamDist = (u, y) => (y < NICHE.h - 0.05 ? -6 : -Math.max(0, Math.abs(u) - SLOT_HALF));
  const arris = (u, y, si) => smoothstep(0.45, 0.0, ap(y, si) * SQ3 - Math.abs(u));
  // The mid LOD lays one course per stage wall (plus the niche course): no joints.
  const courses = near ? plan.courses : midCourses(plan);
  const stageOf = (ci) => plan.stages[courses[ci].stage];
  const missingSet = new Set(plan.missing.map((m) => `${m.course}:${m.face}:${m.half}`));

  // --- Blocks -------------------------------------------------------------------------
  let blockId = 0;
  for (let ci = 0; ci < courses.length; ci++) {
    const c = courses[ci];
    const st = stageOf(ci);
    const si = c.stage;
    if (!inStage(si)) {
      blockId += 6 * Math.max(1, near ? c.n : 1);
      continue;
    }
    const chamf = chamfOf(ci);
    // Bed joints close at one depth for both courses (the larger chamfer), so no gap opens
    // between the bevels of two courses.
    const jd0 = ci > 0 ? Math.max(chamf, chamfOf(ci - 1)) : chamf;
    const jd1 = ci + 1 < courses.length ? Math.max(chamf, chamfOf(ci + 1)) : chamf;
    const foot = near && ci === 0;
    const nv = foot ? 11 : 1;
    const nuBase = 1;
    // Dark core behind the joints: one quad each side of the slot (or niche), 2 cm behind the
    // deepest chamfer, so no joint ever shows the sky through the shell.
    {
      const D = Math.max(jd0, jd1) + 0.02;
      for (let k = 0; k < 3; k++) {
        for (let hs = 0; hs < 2; hs++) {
          if (near && missingSet.has(`${ci}:${k}:${hs}`)) continue;
          const sg = hs === 0 ? -1 : 1;
          if (sheared(k, sg * c.inner, c.y0) || sheared(k, sg * ap(c.y0, si) * SQ3 * 0.95, c.y0)) continue;
          const cp = (y, outer) => {
            const u = sg * (outer ? (ap(y, si) - D) * SQ3 : c.inner);
            const P = W(k, u, y, D, si);
            return V(P[0], P[1], P[2], -6, y, 0, 0.1, 0.2, 0, 0, 0, 0, 0.5, 0);
          };
          stone.quad(cp(c.y0, false), cp(c.y0, true), cp(c.y1, true), cp(c.y1, false), FN[k][0], 0, FN[k][1]);
        }
      }
    }
    for (let k = 0; k < 3; k++) {
      for (let hs = 0; hs < 2; hs++) {
        const sgn = hs === 0 ? -1 : 1;
        const ts = near ? [0, ...c.joints[k][hs], 1] : [0, 1];
        for (let b = 0; b + 1 < ts.length; b++) {
          blockId++;
          const hsh = hash01(plan.seed * 131 + blockId * 7);
          const tone = 0.15 + 0.7 * hash01(blockId * 31 + plan.seed);
          const isMissing = near && b === ts.length - 2 && missingSet.has(`${ci}:${k}:${hs}`);
          if (sheared(k, sgn * (c.inner + ((ts[b] + ts[b + 1]) / 2) * ((ap(c.y0, si)) * SQ3 - c.inner)), (c.y0 + c.y1) / 2)) continue;
          // Lateral position (m, signed) at parameter t, height y, depth d.
          const U = (t, y, d) => {
            const span = (ap(y, si) - d) * SQ3 - c.inner;
            return sgn * (c.inner + t * span);
          };
          const ta = ts[b];
          const tb = ts[b + 1];
          const bw = Math.abs(U(tb, c.y0, 0) - U(ta, c.y0, 0));
          const bh = c.y1 - c.y0;
          const drip = st.wallTop - c.y0;
          const mk = (t, y, d, aoMul, uOff = 0) => {
            const u = U(t, y, d) + sgn * uOff;
            const P = W(k, u, y, d, si);
            const lu = Math.abs(u - U(ta, y, d));
            // Inside the scoured band: blasted (pale, smoother) and darker in the groove.
            const er = foot ? erosion(k, u, y) / 0.065 : 0;
            return V(P[0], P[1], P[2], seamDist(u, y), y, Math.min(1, arris(u, y, si) + 0.9 * er), tone, aoMul * hAO(y) * (1 - 0.3 * er), bw, bh, lu, y - c.y0, hsh, Math.max(0, st.wallTop - y));
          };
          if (isMissing) {
            // The block is gone: a dark socket into the core.
            const D = 0.7;
            const p00 = mk(ta, c.y0, 0, 0.5), p10 = mk(tb, c.y0, 0, 0.5), p11 = mk(tb, c.y1, 0, 0.5), p01 = mk(ta, c.y1, 0, 0.5);
            const q00 = mk(ta, c.y0, D, 0.3), q10 = mk(tb, c.y0, D, 0.3), q11 = mk(tb, c.y1, D, 0.3), q01 = mk(ta, c.y1, D, 0.3);
            for (const q of [q00, q10, q11, q01]) q[6] = 0.05;
            const n = FN[k];
            stone.quad(q00, q10, q11, q01, n[0], 0, n[1]);
            stone.quad(p00, p10, q10, q00, 0, 1, 0);
            stone.quad(p01, p11, q11, q01, 0, -1, 0);
            stone.quad(p00, p01, q01, q00, FT[k][0] * sgn, 0, FT[k][1] * sgn);
            stone.quad(p10, p11, q11, q10, -FT[k][0] * sgn, 0, -FT[k][1] * sgn);
            continue;
          }
          // Inset face grid at depth 0 (chamfer c inside the joint outline).
          const cy0 = c.y0 + chamf;
          const cy1 = c.y1 - chamf;
          const nu = foot ? Math.max(2, Math.ceil(bw / 0.28)) : nuBase;
          // Points along t for the face, inset by the chamfer in metres.
          const Tface = (i, y) => {
            const span = ap(y, si) * SQ3 - c.inner;
            const tA = ta + chamf / span;
            const tB = tb - chamf / span;
            return tA + ((tB - tA) * i) / nu;
          };
          const grid = [];
          for (let j = 0; j <= nv; j++) {
            const y = cy0 + ((cy1 - cy0) * j) / nv;
            const row = [];
            for (let i = 0; i <= nu; i++) row.push(mk(Tface(i, y), y, 0, 1));
            grid.push(row);
          }
          const n = FN[k];
          if (foot) {
            // The scoured foot: smooth normals across the groove (twisted positions, normals
            // from the grid neighbours).
            const g2 = grid.map((row) => row.map((v) => {
              const w = v.slice();
              xf(w);
              return w;
            }));
            const on = [n[0], 0, n[1]];
            xf(on);
            const nn = g2.map((row, j) => row.map((_, i) => {
              const a = g2[j][Math.min(nu, i + 1)], b = g2[j][Math.max(0, i - 1)];
              const c2 = g2[Math.min(nv, j + 1)][i], d2 = g2[Math.max(0, j - 1)][i];
              const tu = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
              const tv = [c2[0] - d2[0], c2[1] - d2[1], c2[2] - d2[2]];
              let x = tu[1] * tv[2] - tu[2] * tv[1], y = tu[2] * tv[0] - tu[0] * tv[2], z = tu[0] * tv[1] - tu[1] * tv[0];
              if (x * on[0] + z * on[2] < 0) { x = -x; y = -y; z = -z; }
              const l = Math.hypot(x, y, z) || 1;
              return [x / l, y / l, z / l];
            }));
            for (let j = 0; j < nv; j++)
              for (let i = 0; i < nu; i++) {
                stone.smoothTri(g2[j][i], nn[j][i], g2[j][i + 1], nn[j][i + 1], g2[j + 1][i + 1], nn[j + 1][i + 1]);
                stone.smoothTri(g2[j][i], nn[j][i], g2[j + 1][i + 1], nn[j + 1][i + 1], g2[j + 1][i], nn[j + 1][i]);
              }
          } else {
            for (let j = 0; j < nv; j++)
              for (let i = 0; i < nu; i++) stone.quad(grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i], n[0], 0, n[1]);
          }
          // Joint outline at the joint depth; the bevels darken toward it (joints read dark, not
          // sky-lit, under the coarse shadow cascades: spec T11). Bed joints share one depth.
          const J = (t, y) => mk(t, y, y <= c.y0 + 1e-6 ? jd0 : y >= c.y1 - 1e-6 ? jd1 : chamf, 0.22);
          const dk = (v) => {
            const w = v.slice();
            w[7] *= 0.42;
            return w;
          };
          // Bottom and top bevels.
          for (let i = 0; i < nu; i++) {
            const t0 = ta + ((tb - ta) * i) / nu;
            const t1 = ta + ((tb - ta) * (i + 1)) / nu;
            stone.quad(J(t0, c.y0), J(t1, c.y0), dk(grid[0][i + 1]), dk(grid[0][i]), n[0], -1, n[1]);
            stone.quad(J(t0, c.y1), J(t1, c.y1), dk(grid[nv][i + 1]), dk(grid[nv][i]), n[0], 1, n[1]);
          }
          // Side bevels.
          for (let j = 0; j < nv; j++) {
            const ya = j === 0 ? c.y0 : grid[j][0][1];
            const yb = j + 1 === nv ? c.y1 : grid[j + 1][0][1];
            const s0 = FT[k][0] * sgn;
            const s1 = FT[k][1] * sgn;
            stone.quad(J(ta, ya), J(ta, yb), dk(grid[j + 1][0]), dk(grid[j][0]), n[0] - s0, 0, n[1] - s1);
            stone.quad(J(tb, ya), J(tb, yb), dk(grid[j + 1][nu]), dk(grid[j][nu]), n[0] + s0, 0, n[1] + s1);
          }
          // Lifting boss on one block in eleven (stages 1-2).
          if (near && si <= 1 && ci > 0 && hsh < 0.09) {
            const tm = (ta + tb) / 2;
            const ym = (c.y0 + c.y1) / 2 + (hsh - 0.045) * 4;
            const uc = U(tm, ym, 0);
            const attr = V(0, 0, 0, seamDist(uc, ym), ym, 0.4, tone, hAO(ym), 0.14, 0.14, 0, 0, hsh, 0);
            chamferBox(stone, (v) => {
              const P = W(k, uc + v[0] * sgn, ym + v[1], -(v[2] + 0.06), si);
              v[0] = P[0];
              v[1] = P[1];
              v[2] = P[2];
              v[4] = ym;
            }, 0.13, 0.13, 0.12, 0.025, attr);
          }
        }
      }
    }
  }

  // --- Niche (course 0) ----------------------------------------------------------------
  const c0 = plan.courses[0];
  for (let k = 0; k < 3 && inStage(0); k++) {
    const n = FN[k];
    const hw = NICHE.w / 2;
    const ch0 = chamfOf(0);
    const P = (u, y, d, ao, f0 = -6) => {
      const p = W(k, u, y, d, 0);
      return V(p[0], p[1], p[2], f0, y, 0, 0.3, ao * hAO(y), 0, 0, 0, 0, 0.5, 0);
    };
    // Side walls (from the chamfer to the back).
    for (const s of [-1, 1]) {
      stone.quad(P(s * hw, 0, ch0, 0.6), P(s * hw, c0.y1, ch0, 0.6), P(s * hw, c0.y1, NICHE.d, 0.3), P(s * hw, 0, NICHE.d, 0.3), -FT[k][0] * s, 0, -FT[k][1] * s);
    }
    // Head (soffit) and sill.
    stone.quad(P(-hw, c0.y1, 0, 0.55), P(hw, c0.y1, 0, 0.55), P(hw, c0.y1, NICHE.d, 0.3), P(-hw, c0.y1, NICHE.d, 0.3), 0, -1, 0);
    stone.quad(P(-hw, 0.0, 0, 0.5), P(hw, 0.0, 0, 0.5), P(hw, 0.0, NICHE.d, 0.3), P(-hw, 0.0, NICHE.d, 0.3), 0, 1, 0);
    // Back: a bronze grille over a glass panel that breathes when the spire is dormant.
    const G = (u, y, d) => {
      const p = W(k, u, y, d, 0);
      return V(p[0], p[1], p[2], 0, y, 0, k / 2, 1, 0, 0, 0, c0.y1, 0.5, GLASS_KIND.niche);
    };
    glass.quad(G(-hw, 0, NICHE.d), G(hw, 0, NICHE.d), G(hw, c0.y1, NICHE.d), G(-hw, c0.y1, NICHE.d), n[0], 0, n[1]);
    if (near) {
      const bar = V(0, 0, 0, 0, 1, 0.5, 0, 0.7, 0, 0, 0, 0, 0, 0);
      for (let b = 0; b < 5; b++) {
        const ub = -hw + ((b + 0.5) / 5) * NICHE.w * 0.94 + 0.02;
        chamferBox(bronze, (v) => {
          const p = W(k, ub + v[0], 1.05 + v[1], NICHE.d - 0.06 - v[2], 0);
          v[0] = p[0];
          v[1] = p[1];
          v[2] = p[2];
        }, 0.05, 2.0, 0.05, 0.01, bar);
      }
      for (const yb of [0.5, 1.6]) {
        chamferBox(bronze, (v) => {
          const p = W(k, v[0], yb + v[1], NICHE.d - 0.1 - v[2], 0);
          v[0] = p[0];
          v[1] = p[1];
          v[2] = p[2];
        }, NICHE.w, 0.06, 0.05, 0.01, bar);
      }
      // Bronze cramps let into the bed joint over the niche, one each side, and a lead-filled
      // lifting socket in the niche head block.
      const cramp = V(0, 0, 0, 0, c0.y1, 0.7, 0, 0.75);
      for (const s of [-1, 1]) {
        const uc = s * (hw + 0.32);
        chamferBox(bronze, (v) => {
          const p = W(k, uc + v[0], c0.y1 + v[1], -0.012 - v[2], 0);
          v[0] = p[0];
          v[1] = p[1];
          v[2] = p[2];
          v[4] = c0.y1;
        }, 0.075, 0.3, 0.025, 0.006, cramp);
        for (const yy of [-0.11, 0.11]) {
          chamferBox(bronze, (v) => {
            const p = W(k, uc + v[0], c0.y1 + yy + v[1], -0.022 - v[2], 0);
            v[0] = p[0];
            v[1] = p[1];
            v[2] = p[2];
          }, 0.035, 0.035, 0.015, 0.006, cramp);
        }
      }
      const plug = V(0, 0, 0, 0, c0.y1 + 0.45, 0.2, 0, 0.35);
      chamferBox(bronze, (v) => {
        const p = W(k, -0.05 + v[0], c0.y1 + 0.45 + v[1], -0.004 - v[2], 0);
        v[0] = p[0];
        v[1] = p[1];
        v[2] = p[2];
      }, 0.09, 0.09, 0.008, 0.003, plug);
    }
  }

  // --- Seam slot ------------------------------------------------------------------------
  for (let ci = 1; ci < courses.length; ci++) {
    const c = courses[ci];
    const si = c.stage;
    if (!inStage(si)) continue;
    const chamf = chamfOf(ci);
    const st = plan.stages[si];
    for (let k = 0; k < 3; k++) {
      const n = FN[k];
      const P = (u, y, d, f0, ao) => {
        const p = W(k, u, y, d, si);
        return V(p[0], p[1], p[2], f0, y, 0, 0.35, ao * hAO(y), 0, 0, 0, 0, 0.5, Math.max(0, st.wallTop - y));
      };
      const d0 = near ? chamf : 0;
      if (sheared(k, 0, (c.y0 + c.y1) / 2)) continue;
      for (const s of [-1, 1]) {
        stone.quad(P(s * SLOT_HALF, c.y0, d0, 2, 0.8), P(s * SLOT_HALF, c.y1, d0, 2, 0.8), P(s * SLOT_HALF, c.y1, SLOT_DEPTH, 3, 0.45), P(s * SLOT_HALF, c.y0, SLOT_DEPTH, 3, 0.45), -FT[k][0] * s, 0, -FT[k][1] * s);
      }
      stone.quad(P(-SLOT_HALF, c.y0, SLOT_DEPTH, 3.5, 0.35), P(SLOT_HALF, c.y0, SLOT_DEPTH, 3.5, 0.35), P(SLOT_HALF, c.y1, SLOT_DEPTH, 3.5, 0.35), P(-SLOT_HALF, c.y1, SLOT_DEPTH, 3.5, 0.35), n[0], 0, n[1]);
      // Close the slot under each string course and over the stage foot.
      const first = courses[ci - 1].stage !== si;
      const lastC = ci + 1 >= courses.length || courses[ci + 1].stage !== si;
      if (lastC) stone.quad(P(-SLOT_HALF, c.y1, 0, 2.5, 0.5), P(SLOT_HALF, c.y1, 0, 2.5, 0.5), P(SLOT_HALF, c.y1, SLOT_DEPTH, 3, 0.4), P(-SLOT_HALF, c.y1, SLOT_DEPTH, 3, 0.4), 0, -1, 0);
      if (first) stone.quad(P(-SLOT_HALF, c.y0, 0, 2.5, 0.5), P(SLOT_HALF, c.y0, 0, 2.5, 0.5), P(SLOT_HALF, c.y0, SLOT_DEPTH, 3, 0.4), P(-SLOT_HALF, c.y0, SLOT_DEPTH, 3, 0.4), 0, 1, 0);
    }
  }
  // Glass pieces.
  for (let k = 0; k < 3; k++) {
    const n = FN[k];
    for (const pc of plan.pieces[k]) {
      if (!pc.present || sheared(k, 0, pc.y1)) continue;
      if (onlyStage !== undefined && plan.stages[onlyStage] && !(pc.y0 >= plan.stages[onlyStage].y0 && pc.y0 < plan.stages[onlyStage].y1)) continue;
      const hw = SLOT_HALF - 0.025;
      // The pieces butt at joint width (2 cm): from a distance the seam reads as one line with
      // a few pieces missing, not as a dashed road line.
      const ya = pc.y0 - 0.05;
      const yb = pc.y1 + 0.05;
      const G = (u, y) => {
        const p = W(k, u, y, GLASS_DEPTH);
        return V(p[0], p[1], p[2], 1, y, 0, k / 2, 1, u / hw, 0, pc.y0, pc.y1, hash01(Math.round(pc.y0 * 100) + k * 977), GLASS_KIND.seam);
      };
      glass.quad(G(-hw, ya), G(0, ya), G(0, yb), G(-hw, yb), n[0], 0, n[1]);
      glass.quad(G(0, ya), G(hw, ya), G(hw, yb), G(0, yb), n[0], 0, n[1]);
    }
  }

  // --- Wake plates on the top tier of the pedestal (shaft frame: y < 0), with a bronze conduit
  // strip running up the tier face and across the tread into the niche (spec 2.2, B4).
  if (near && opt.plates !== false && inStage(0)) {
    const aT = PLATE_TIER_SIDE / (2 * SQ3);
    for (let k = 0; k < 3; k++) {
      const n = FN[k];
      const t = FT[k];
      const Pp = (u, y, d) => [n[0] * (aT + d) + t[0] * u, y, n[1] * (aT + d) + t[1] * u];
      const G = (u, y) => {
        const p = Pp(u, y, 0.035);
        return V(p[0], p[1], p[2], 0, y, 0, k / 2, 1, 0, 0, u / 0.25, (y + 0.5) / 0.25, 0.5, GLASS_KIND.plate);
      };
      glass.quad(G(-0.25, -0.75), G(0.25, -0.75), G(0.25, -0.25), G(-0.25, -0.25), n[0], 0, n[1]);
      const frame = V(0, 0, 0, 0, -0.5, 0.4, 0, 0.55);
      chamferBox(bronze, (v) => {
        const p = Pp(v[0], -0.5 + v[1], 0.015 + v[2]);
        v[0] = p[0];
        v[1] = p[1];
        v[2] = p[2];
      }, 0.62, 0.62, 0.03, 0.01, frame);
      const strip = V(0, 0, 0, 0, -0.1, 0.5, 0, 0.6);
      chamferBox(bronze, (v) => {
        const p = Pp(v[0], -0.125 + v[1], 0.012 + v[2]);
        v[0] = p[0];
        v[1] = p[1];
        v[2] = p[2];
      }, 0.07, 0.25, 0.024, 0.006, strip);
      const run = aT - ap(0, 0) + 0.06;
      chamferBox(bronze, (v) => {
        const p = Pp(v[0], 0.012 + v[1], -run / 2 + 0.02 + v[2]);
        v[0] = p[0];
        v[1] = p[1];
        v[2] = p[2];
      }, 0.07, 0.024, run, 0.006, strip);
    }
  }

  // --- String courses and cornice ---------------------------------------------------------
  const ring = (si, profile, jointsEvery, skipCorner) => {
    // profile: array of [d, y, ao, wear]; segments between consecutive points.
    for (let k = 0; k < 3; k++) {
      const n = FN[k];
      // Lateral samples (fractions of the half width at each depth).
      const fr = [-1, -0.62, -0.3, -0.12, 0, 0.12, 0.3, 0.62, 1];
      const js = [];
      if (near && jointsEvery > 0) {
        const nj = Math.max(1, Math.round((ap(profile[0][1], si) * SQ3 * 2) / jointsEvery));
        for (let j = 1; j < nj; j++) js.push(-1 + (2 * j) / nj + (rnd() - 0.5) * 0.06);
      }
      const all = [...fr];
      for (const j of js) all.push(j - 0.012, j, j + 0.012);
      all.sort((a, b) => a - b);
      const jointAo = (f) => {
        let m = 1;
        for (const j of js) if (Math.abs(f - j) < 0.006) m = 0.45;
        return m;
      };
      for (let i = 0; i + 1 < all.length; i++) {
        const fa = all[i];
        const fb = all[i + 1];
        if (fb - fa < 1e-6) continue;
        if (skipCorner && ((k === plan.corner && fa > 0.45) || (k === (plan.corner + 1) % 3 && fb < -0.45))) continue;
        for (let q = 0; q + 1 < profile.length; q++) {
          const [da, ya, aoa, wa] = profile[q];
          const [db, yb, aob, wb] = profile[q + 1];
          const pt = (f, d, y, ao, wear) => {
            const u = f * (ap(y, si) - d) * SQ3;
            const p = W(k, u, y, d, si);
            return V(p[0], p[1], p[2], -Math.max(0, Math.abs(u) - SLOT_HALF), y, wear, 0.55, ao * jointAo(f) * hAO(y), 0, 0, 0, 0, 0.5, 0);
          };
          // Profile normal: outward by the rise of the segment, up by its run inward.
          const ry = yb - ya;
          const rd = db - da;
          stone.quad(pt(fa, da, ya, aoa, wa), pt(fb, da, ya, aoa, wa), pt(fb, db, yb, aob, wb), pt(fa, db, yb, aob, wb), n[0] * ry, rd, n[1] * ry);
        }
      }
    }
  };
  for (const s of plan.stages) {
    if (s.last || !inStage(s.i)) continue;
    const p = STRING.p;
    ring(s.i, [
      [0, s.wallTop, 0.55, 0],
      [-p, s.wallTop, 0.75, 0.3],
      [-p, s.y1 - 0.14, 1, 0.6],
      [STRING.step, s.y1, 0.85, 0.2],
    ], 2.1, false);
  }
  const top = plan.stages[plan.stages.length - 1];
  const topOn = inStage(top.i);
  if (topOn && !(near && plan.shear > 0)) ring(top.i, [
    [0, H, 0.7, 0],
    [-0.24, H + 0.04, 0.8, 0.3],
    [-0.24, H + CORNICE - 0.08, 1, 0.6],
    [-0.05, H + CORNICE, 0.9, 0.2],
  ], 1.9, near);
  // Cap: flat top of the cornice (a sheared head has lost it).
  if (topOn && !(near && plan.shear > 0)) {
    const yC = H + CORNICE;
    const aC = ap(H, top.i) + 0.05;
    const mid = V(0, yC, 0, -2, yC, 0, 0.5, 0.9);
    for (let k = 0; k < 3; k++) {
      const a = [FN[k][0] * aC - FT[k][0] * aC * SQ3, yC, FN[k][1] * aC - FT[k][1] * aC * SQ3];
      const b = [FN[k][0] * aC + FT[k][0] * aC * SQ3, yC, FN[k][1] * aC + FT[k][1] * aC * SQ3];
      stone.tri(mid, V(a[0], yC, a[2], -2, yC, 0.4, 0.5, 0.9), V(b[0], yC, b[2], -2, yC, 0.4, 0.5, 0.9), 0, 1, 0);
    }
  }

  // --- Bronze lantern, throat and finial -------------------------------------------------
  const yL = H + CORNICE;
  const aTop = ap(H, top.i);
  const Rc = aTop * 2 * 0.92;
  const LH = plan.lantern;
  const thr = plan.throat / 2;
  // Throat: faceted glass prism.
  if (topOn) {
    const nSides = near ? 6 : 3;
    const y0 = yL + 0.7;
    const y1 = yL + Math.min(3.6, LH * 0.62);
    for (let i = 0; i < nSides; i++) {
      const a0 = (i / nSides) * Math.PI * 2;
      const a1 = ((i + 1) / nSides) * Math.PI * 2;
      const G = (a, y) => V(Math.cos(a) * thr, y, Math.sin(a) * thr, 1, y, 0, 0, 1, 0, 0, y0, y1, i / nSides, GLASS_KIND.throat);
      const am = (a0 + a1) / 2;
      glass.quad(G(a0, y0), G(a1, y0), G(a1, y1), G(a0, y1), Math.cos(am), 0, Math.sin(am));
    }
    // Bronze seat ring under the throat.
    const seat = V(0, 0, 0, 0, yL, 0.6, 0, 0.6);
    for (let i = 0; i < 3; i++) {
      const a = Math.PI / 2 + (i * 2 * Math.PI) / 3 + Math.PI / 3;
      chamferBox(bronze, (v) => {
        const x = v[0], y = v[1], z = v[2];
        const c = Math.cos(a), s = Math.sin(a);
        v[0] = c * (thr + 0.1 + z) - s * x;
        v[2] = s * (thr + 0.1 + z) + c * x;
        v[1] = y0 - 0.25 + y;
      }, thr * 1.9, 0.5, 0.3, 0.05, seat);
    }
  }
  // Fins at the three corners: tapering blades that curve in to prongs.
  for (let k = 0; k < 3 && topOn; k++) {
    const ak = Math.PI / 2 + (k * 2 * Math.PI) / 3;
    const cx = Math.cos(ak), cz = Math.sin(ak);
    const tx = -Math.sin(ak), tz = Math.cos(ak);
    const steps = near ? 6 : 3;
    const th = 0.13;
    const prof = [];
    for (let i = 0; i <= steps; i++) {
      const s = i / steps;
      const y = yL + s * LH;
      const rOut = Rc * (1 - 0.42 * s * s) + 0.1;
      const rIn = Math.max(thr + 0.15, rOut - (1.25 - 0.75 * s)) * (1 - 0.3 * s * s);
      prof.push([rIn, rOut, y]);
    }
    // Tip.
    prof.push([Rc * 0.5, Rc * 0.5 + 0.05, yL + LH + 0.9]);
    const at = (r, y, side) => V(cx * r + tx * side * th, y, cz * r + tz * side * th, 0, y, 0.2, 0, 0.6);
    for (let i = 0; i + 1 < prof.length; i++) {
      const [ri0, ro0, y0] = prof[i];
      const [ri1, ro1, y1] = prof[i + 1];
      for (const side of [-1, 1]) bronze.quad(at(ri0, y0, side), at(ro0, y0, side), at(ro1, y1, side), at(ri1, y1, side), tx * side, 0, tz * side);
      // Outer edge (bright, rubbed) and inner edge (in shade, verdigris).
      const oe = (r, y, side) => {
        const v = at(r, y, side);
        v[5] = 1;
        v[7] = 0.9;
        return v;
      };
      bronze.quad(oe(ro0, y0, -1), oe(ro0, y0, 1), oe(ro1, y1, 1), oe(ro1, y1, -1), cx, 0.2, cz);
      const ie = (r, y, side) => {
        const v = at(r, y, side);
        v[7] = 0.15;
        return v;
      };
      bronze.quad(ie(ri0, y0, -1), ie(ri0, y0, 1), ie(ri1, y1, 1), ie(ri1, y1, -1), -cx, 0, -cz);
    }
    // Foot: a cast shoe on the cornice.
    const shoe = V(0, 0, 0, 0, yL, 0.4, 0, 0.5);
    chamferBox(bronze, (v) => {
      const r = Rc * 0.82 + v[2];
      const x = v[0];
      v[0] = cx * r + tx * x;
      v[2] = cz * r + tz * x;
      v[1] = yL + 0.2 + v[1];
    }, 0.5, 0.4, 1.1, 0.05, shoe);
  }
  // Tie rings between the fins.
  if (near && topOn) {
    for (const s of [0.3, 0.68]) {
      const y = yL + s * LH;
      const r = (Rc * (1 - 0.42 * s * s) + 0.1) * 0.86;
      for (let k = 0; k < 3; k++) {
        const a0 = Math.PI / 2 + (k * 2 * Math.PI) / 3;
        const a1 = a0 + (2 * Math.PI) / 3;
        const p0 = [Math.cos(a0) * r, Math.sin(a0) * r];
        const p1 = [Math.cos(a1) * r, Math.sin(a1) * r];
        const mx = (p0[0] + p1[0]) / 2, mz = (p0[1] + p1[1]) / 2;
        const L = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const dx = (p1[0] - p0[0]) / L, dz = (p1[1] - p0[1]) / L;
        const bar = V(0, 0, 0, 0, y, 0.5, 0, 0.55);
        chamferBox(bronze, (v) => {
          const x = v[0], z = v[2];
          v[0] = mx + dx * x - dz * z;
          v[2] = mz + dz * x + dx * z;
          v[1] = y + v[1];
        }, L, 0.22, 0.14, 0.03, bar);
      }
    }
  }
  if (plan.finial > 0 && topOn) {
    const y0 = yL + LH * 0.55;
    const y1 = yL + LH + plan.finial;
    const r = 0.22;
    for (let i = 0; i < 4; i++) {
      const a0 = (i / 4) * Math.PI * 2 + 0.4;
      const a1 = ((i + 1) / 4) * Math.PI * 2 + 0.4;
      const am = (a0 + a1) / 2;
      bronze.tri(V(Math.cos(a0) * r, y0, Math.sin(a0) * r, 0, y0, 0.3, 0, 0.6), V(Math.cos(a1) * r, y0, Math.sin(a1) * r, 0, y0, 0.3, 0, 0.6), V(0, y1, 0, 0, y1, 1, 0, 1), Math.cos(am), 0.1, Math.sin(am));
    }
  }

  const out = { stone: stone.build(), glass: glass.build(), bronze: bronze.build(), triangles: 0 };
  out.triangles = stone.triangles + glass.triangles + bronze.triangles;
  return out;
}

