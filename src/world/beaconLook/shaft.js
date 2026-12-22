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
import { emitBlock, courseHeights } from './block.js';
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
/** Depth of the joint line behind the faces, and half the open width of a joint (m). */
const JOINT_D = 0.034;
const JOINT_W = 0.005;
/** Width of the upright jamb stones beside each niche (m). */
export const JAMB = 0.36;
/** Deepest undercut of the foot (m); the shader reads the scour as a fraction of it. */
const SCOUR = 0.15;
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
      // Three courses beside the niche, between its upright jamb stones.
      const w = [0.82 + rnd() * 0.22, 0.66 + rnd() * 0.2, 0.56 + rnd() * 0.2];
      const sum = w[0] + w[1] + w[2];
      for (const v of w) heights.push((v / sum) * NICHE.h);
      y0 += NICHE.h;
    }
    heights.push(...courseHeights(s.wallTop - y0, rnd, 1 - 0.12 * s.i));
    let yy = s.y0;
    for (const h of heights) {
      const ci = courses.length;
      const parity = ci % 2;
      const n2 = s.i <= 1 ? 2 + parity : 1 + parity;
      const inNiche = s.i === 0 && yy + h <= NICHE.h + 1e-6;
      courses.push({ y0: yy, y1: yy + h, stage: s.i, inner: inNiche ? NICHE.w / 2 + JAMB : SLOT_HALF, n: n2, joints: [] });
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
          // Hand-cut lengths: each joint wanders by an eighth of a stone, then steps clear of
          // the joints of the course below.
          let t = Math.min(0.88, Math.max(0.12, (k + (rnd() - 0.5) * 0.34) / c.n));
          if (below) {
            const bj = below.joints[f][hs];
            const spanB = half(below, c.y0) - below.inner;
            const clear = (q) => bj.every((tb) => Math.abs(below.inner + tb * spanB - (c.inner + q * span)) >= 0.27);
            for (let step = 1; step < 40 && !clear(t); step++) {
              const q = t + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 0.02;
              if (q >= 0.1 && q <= 0.9 && clear(q)) {
                t = q;
                break;
              }
            }
          }
          js.push(t);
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

  // Repairs: two to four stones on the lower stages replaced by small brickwork, one by a paler
  // new stone. Keys are course:face:half:block.
  const patches = [];
  const low = courses.map((c, i) => i).filter((i) => courses[i].y0 > 2.6 && courses[i].y1 < H * 0.42 && courses[i].y1 - courses[i].y0 > 0.5);
  const np = 3 + Math.floor(rnd() * 2);
  for (let k = 0; k < np && low.length; k++) {
    const ci = low[Math.floor(rnd() * low.length)];
    patches.push({ key: `${ci}:${Math.floor(rnd() * 3)}:${Math.floor(rnd() * 2)}:${Math.floor(rnd() * courses[ci].n)}`, kind: k === 0 ? 'stone' : 'brick' });
  }

  return { H, patches, twist: p.twist, lantern: p.lantern, throat: p.throat ?? 1.6, finial: p.finial ?? 0, sideFoot: p.sideFoot, sideTop: p.sideTop, stages, courses, pieces, missing, corner, seed: p.seed, shear: p.shear ?? 0 };
}

/** One course per stage wall (the niche course kept), for the mid LOD. */
function midCourses(plan) {
  const none = [[[], []], [[], []], [[], []]];
  const out = [{ y0: 0, y1: NICHE.h, stage: 0, inner: NICHE.w / 2, n: 1, joints: none }];
  for (const s of plan.stages) {
    const y0 = s.i === 0 ? NICHE.h : s.y0;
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
    if (y > 2.6 || !near) return 0;
    const a0 = ap(Math.min(y, 1.8), 0);
    const px = FN[k][0] * a0 + FT[k][0] * u;
    const pz = FN[k][1] * a0 + FT[k][1] * u;
    const l = Math.hypot(px, pz) || 1;
    const th = Math.atan2(pz, px);
    const wx = (px * cyaw + pz * syaw) / l;
    const wz = (-px * syaw + pz * cyaw) / l;
    const wk = smoothstep(-0.2, 0.6, -(wx * WIND.x + wz * WIND.z));
    const ym = 0.62 + 0.16 * Math.sin(th * 3 + 1.3 + plan.seed % 7) + 0.07 * Math.sin(th * 7);
    const wd = 0.42 * (0.85 + 0.25 * Math.sin(th * 5 + 0.4));
    const dep = SCOUR * (0.12 + 0.88 * wk) * (0.7 + 0.2 * Math.sin(th * 4 + 2) + 0.1 * Math.sin(th * 11 + 1));
    return dep * Math.exp(-(((y - ym) / wd) ** 2)) * smoothstep(2.6, 1.9, y);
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
  const missingSet = new Set(plan.missing.map((m) => `${m.course}:${m.face}:${m.half}`));

  // --- Blocks -------------------------------------------------------------------------
  const patchOf = new Map(plan.patches.map((q) => [q.key, q.kind]));
  /** Slow relief of the wall (m), so long faces are never quite true. */
  const heave = (k, u, y) => 0.007 * Math.sin(u * 1.7 + y * 0.9 + k * 2.1 + plan.seed % 11) + 0.004 * Math.sin(u * 4.1 - y * 3.3 + k);
  /** Final (twisted) position on face k. */
  const PW = (k, u, y, d, si) => {
    const p = W(k, u, y, d, si);
    xf(p);
    return p;
  };
  /** Stones of a course: [t0, t1, y0, y1] in normalised lateral position; a tall one is sometimes two. */
  const stones = (c, k, hs, ci) => {
    const ts = near ? [0, ...c.joints[k][hs], 1] : [0, 1];
    const out = [];
    for (let b = 0; b + 1 < ts.length; b++) {
      const key = `${ci}:${k}:${hs}:${b}`;
      const h = c.y1 - c.y0;
      const q = hash01(plan.seed * 17 + ci * 977 + k * 61 + hs * 13 + b);
      if (near && h > 0.72 && q < 0.2 && !patchOf.has(key) && !missingSet.has(`${ci}:${k}:${hs}`)) {
        const m = c.y0 + h * (0.42 + q * 0.8);
        out.push([ts[b], ts[b + 1], c.y0, m, b, key], [ts[b], ts[b + 1], m, c.y1, b, key]);
      } else out.push([ts[b], ts[b + 1], c.y0, c.y1, b, key]);
    }
    return out;
  };
  let blockId = 0;
  /** One stone between lateral parameters t0..t1 of a course half. */
  const layStone = (c, si, k, hs, t0, t1, y0, y1, kind, last, jamb) => {
    blockId++;
    const sgn = hs === 0 ? -1 : 1;
    const st = plan.stages[si];
    const hh = (n) => hash01(plan.seed * 131 + blockId * 7 + n * 1013);
    const hsh = hh(0);
    const inner = jamb ? NICHE.w / 2 : c.inner;
    const U = (t, y, d) => sgn * (inner + t * (jamb ? JAMB : (ap(y, si) - d) * SQ3 - inner));
    const ym = (y0 + y1) / 2;
    const bw = Math.abs(U(t1, ym, 0) - U(t0, ym, 0));
    const bh = y1 - y0;
    if (bw < 0.05) return;
    let tone = 0.12 + 0.76 * hh(1);
    if (kind === 'brick') tone = 2 + hh(1);
    else if (kind === 'stone') tone = 1.25;
    // Weather side: rounder arrises, more knocked corners, low down most of all.
    const wk = windK[k];
    const lowK = 1 - smoothstep(1.5, 13, y0);
    const r = near ? (0.012 + 0.02 * hh(2)) * (1 + 1.3 * wk * (0.35 + 0.65 * lowK)) : 0.05;
    // The arris of the plan belongs to two faces: its radius depends on the corner and the
    // course only, so both stones meet on one line.
    const cn = hs === 1 ? (k + 1) % 3 : k;
    const wc = Math.max(windK[cn], windK[(cn + 2) % 3]);
    const rA = near ? 0.02 + 0.05 * (0.3 + 0.7 * wc) * (0.4 + 0.6 * (1 - smoothstep(1.5, 13, c.y0))) * (0.6 + 0.8 * hash01(plan.seed * 29 + Math.round(c.y0 * 50) * 13 + cn)) : 0.06;
    const chip = [0, 0, 0, 0];
    if (near && kind !== 'brick') {
      const p = 0.1 + 0.13 * lowK + 0.08 * wk;
      for (let q = 0; q < 4; q++) if (hh(10 + q) < p) chip[q] = 0.012 + 0.016 * hh(20 + q);
    }
    const fine = near && y0 < 6.5;
    const eMid = { r, d: JOINT_D };
    const seam = t0 === 0 && !jamb;
    emitBlock(stone, {
      P: (t, y, d) => PW(k, U(t, y, d), y, d, si),
      vert: (t, y, d, aoK, edge) => {
        const u = U(t, y, d);
        const er = near && y < 2.6 ? erosion(k, u, y) / SCOUR : 0;
        const lu = Math.abs(u - U(t0, y, d));
        const wear = Math.min(1, arris(u, y, si) * 0.8 + 0.9 * er + edge * (0.25 + 0.35 * wk));
        return V(0, 0, 0, seamDist(u, y), y, wear, tone, aoK * hAO(y) * (1 - 0.25 * er), bw, bh, lu, y - y0, hsh, Math.max(0, st.wallTop - y));
      },
      a0: t0 + (seam || t0 === 0 ? 0 : (JOINT_W / bw) * (t1 - t0)),
      a1: t1 - (last ? 0 : (JOINT_W / bw) * (t1 - t0)),
      w: bw,
      y0: y0 + JOINT_W,
      y1: y1 - JOINT_W,
      nu: near ? Math.max(1, Math.round(bw / (fine ? 0.34 : 1.3))) : 1,
      nv: near ? Math.max(1, Math.round(bh / (fine ? 0.3 : 0.9))) : 1,
      e: { l: { r: near ? r : 0.03, d: JOINT_D }, r: last ? { r: rA * SQ3, d: rA } : eMid, b: eMid, t: eMid },
      off: near ? (hh(4) - 0.5) * 0.024 + (kind === 'brick' ? 0.03 : 0) - (hh(9) < 0.06 ? 0.022 : 0) : 0,
      tu: near ? (hh(5) - 0.5) * 0.02 : 0,
      tv: near ? (hh(6) - 0.5) * 0.02 : 0,
      belly: near && kind !== 'brick' ? 0.006 * hh(7) : 0,
      chip: near ? chip : undefined,
      chipR: 0.12 + 0.12 * hh(8),
      rough: near ? (t, y) => heave(k, U(t, y, 0), y) : undefined,
      flip: sgn,
    });
    // Lifting boss left on one stone in twelve.
    if (near && si <= 1 && y0 > 2 && !kind && hsh < 0.08) {
      const uc = U((t0 + t1) / 2, ym, 0);
      const attr = V(0, 0, 0, seamDist(uc, ym), ym, 0.4, tone, hAO(ym), 0.14, 0.14, 0, 0, hsh, 0);
      chamferBox(stone, (v) => {
        const p = W(k, uc + v[0] * sgn, ym + v[1], -(v[2] + 0.05), si);
        v[0] = p[0];
        v[1] = p[1];
        v[2] = p[2];
        v[4] = ym;
      }, 0.13, 0.13, 0.12, 0.03, attr);
    }
  };
  for (let ci = 0; ci < courses.length; ci++) {
    const c = courses[ci];
    const si = c.stage;
    // Stone numbers are fixed per course, so a stage built alone matches the whole shaft.
    blockId = ci * 40;
    if (!inStage(si)) continue;
    for (let k = 0; k < 3; k++) {
      for (let hs = 0; hs < 2; hs++) {
        const sg = hs === 0 ? -1 : 1;
        const gone = near && missingSet.has(`${ci}:${k}:${hs}`);
        // Core behind the joints: packed mortar and shade, so no joint shows the sky.
        if (!gone && !(sheared(k, sg * c.inner, c.y0) || sheared(k, sg * ap(c.y0, si) * SQ3 * 0.95, c.y0))) {
          const D = JOINT_D + 0.008;
          const cp = (y, outer) => {
            // (Beside the niche it reaches in behind the jamb stone.)
            const u = sg * (outer ? (ap(y, si) - D) * SQ3 : near && c.inner > 0.6 ? NICHE.w / 2 + 0.03 : c.inner);
            const p = W(k, u, y, D, si);
            // aux under 0 marks mortar; the lowest joints are packed with sand.
            return V(p[0], p[1], p[2], -6, y, 0, 0.5, 0.42 * hAO(y), 0, 0, 0, 0, 0.5, -1);
          };
          const nc = near && c.y0 < 2.2 ? 4 : 1;
          for (let q = 0; q < nc; q++) {
            const ya = c.y0 + ((c.y1 - c.y0) * q) / nc, yb = c.y0 + ((c.y1 - c.y0) * (q + 1)) / nc;
            // Split along the wall too: the twist bends a long quad off the stones.
            const m = (p, q2) => p.map((v, i) => (v + q2[i]) / 2);
            const A = cp(ya, false), B = cp(ya, true), C = cp(yb, true), E = cp(yb, false);
            stone.quad(A, m(A, B), m(E, C), E, FN[k][0], 0, FN[k][1]);
            stone.quad(m(A, B), B, C, m(E, C), FN[k][0], 0, FN[k][1]);
          }
        }
        const list = stones(c, k, hs, ci);
        const bMax = list[list.length - 1][4];
        for (const [t0, t1, y0, y1, b, key] of list) {
          const last = b === bMax;
          if (sheared(k, sg * (c.inner + ((t0 + t1) / 2) * (ap(c.y0, si) * SQ3 - c.inner)), (y0 + y1) / 2)) {
            blockId++;
            continue;
          }
          if (gone && last) {
            // The stone is gone: a dark socket into the core.
            blockId++;
            const U = (t, y, d) => sg * (c.inner + t * ((ap(y, si) - d) * SQ3 - c.inner));
            const mk = (t, y, d, ao, tone) => {
              const u = U(t, y, d);
              const p = W(k, u, y, d, si);
              return V(p[0], p[1], p[2], seamDist(u, y), y, 0, tone, ao * hAO(y), 0, 0, 0, 0, 0.3, Math.max(0, plan.stages[si].wallTop - y));
            };
            const D = 0.7;
            const p00 = mk(t0, y0, 0, 0.5, 0.3), p10 = mk(t1, y0, 0, 0.5, 0.3), p11 = mk(t1, y1, 0, 0.5, 0.3), p01 = mk(t0, y1, 0, 0.5, 0.3);
            const q00 = mk(t0, y0, D, 0.3, 0.05), q10 = mk(t1, y0, D, 0.3, 0.05), q11 = mk(t1, y1, D, 0.3, 0.05), q01 = mk(t0, y1, D, 0.3, 0.05);
            const n = FN[k];
            stone.quad(q00, q10, q11, q01, n[0], 0, n[1]);
            stone.quad(p00, p10, q10, q00, 0, 1, 0);
            stone.quad(p01, p11, q11, q01, 0, -1, 0);
            stone.quad(p00, p01, q01, q00, FT[k][0] * sg, 0, FT[k][1] * sg);
            stone.quad(p10, p11, q11, q10, -FT[k][0] * sg, 0, -FT[k][1] * sg);
            continue;
          }
          layStone(c, si, k, hs, t0, t1, y0, y1, patchOf.get(key), last, false);
        }
        // The upright jamb stone beside the niche, full height.
        if (near && ci === 0) layStone(c, 0, k, hs, 0, 1, 0, NICHE.h, undefined, false, true);
      }
    }
  }

  // --- Niche ----------------------------------------------------------------------------
  const c0 = { y1: NICHE.h };
  for (let k = 0; k < 3 && inStage(0); k++) {
    const n = FN[k];
    const hw = NICHE.w / 2;
    const ch0 = JOINT_D;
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
    // The seam starts over the niche head.
    if (!inStage(si) || c.y0 < NICHE.h - 1e-6) continue;
    const st = plan.stages[si];
    for (let k = 0; k < 3; k++) {
      const n = FN[k];
      const P = (u, y, d, f0, ao) => {
        const p = W(k, u, y, d, si);
        return V(p[0], p[1], p[2], f0, y, 0, 0.35, ao * hAO(y), 0, 0, 0, 0, 0.5, Math.max(0, st.wallTop - y));
      };
      const d0 = near ? JOINT_D : 0.02;
      if (sheared(k, 0, (c.y0 + c.y1) / 2)) continue;
      for (const s of [-1, 1]) {
        stone.quad(P(s * SLOT_HALF, c.y0, d0, 2, 0.8), P(s * SLOT_HALF, c.y1, d0, 2, 0.8), P(s * SLOT_HALF, c.y1, SLOT_DEPTH, 3, 0.45), P(s * SLOT_HALF, c.y0, SLOT_DEPTH, 3, 0.45), -FT[k][0] * s, 0, -FT[k][1] * s);
      }
      stone.quad(P(-SLOT_HALF, c.y0, SLOT_DEPTH, 3.5, 0.35), P(SLOT_HALF, c.y0, SLOT_DEPTH, 3.5, 0.35), P(SLOT_HALF, c.y1, SLOT_DEPTH, 3.5, 0.35), P(-SLOT_HALF, c.y1, SLOT_DEPTH, 3.5, 0.35), n[0], 0, n[1]);
      // Close the slot under each string course and over the stage foot.
      const first = courses[ci - 1].stage !== si || Math.abs(c.y0 - NICHE.h) < 1e-6;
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
      // (Bed and top reach in behind the wall faces, or the joints beside them show the sky.)
      [0.16, s.wallTop, 0.4, 0],
      [0, s.wallTop, 0.55, 0],
      [-p, s.wallTop, 0.75, 0.3],
      [-p, s.y1 - 0.14, 1, 0.6],
      [STRING.step, s.y1, 0.85, 0.2],
      [STRING.step + 0.16, s.y1, 0.5, 0],
    ], 2.1, false);
  }
  const top = plan.stages[plan.stages.length - 1];
  const topOn = inStage(top.i);
  if (topOn && !(near && plan.shear > 0)) ring(top.i, [
    [0.16, H, 0.45, 0],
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

