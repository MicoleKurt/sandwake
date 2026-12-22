/**
 * The court and base of a Beacon Spire (spec beacon-realism B4, B9; v2-structures plan 3.3):
 * the stepped pedestal of separate blocks with worn treads, straight-cut paving in broken
 * rings that goes under the sand along a ragged line, a threshold stone and a worn path on the
 * side facing First Camp, a kerb broken on the windward side, fallen blocks, the rubble
 * revetment of the mound, a broken causeway with two marker stones and a debris skirt.
 *
 * Every vertex of the site stone carries its height over the sand (aBlk.w, metres, from
 * courtSand.js), so the shader covers the stone exactly where the drawn sand reaches it.
 *
 * Frames: the steps are built in the spire group's frame (corner at +z, y = 0 at the plinth
 * surface); everything else is world-aligned around the spire base (the mesh is turned by
 * -yaw inside the group), with heights relative to the base.
 * @module world/beaconLook/court
 */
import { mulberry32 } from '../../core/rng.js';
import { Emitter, V, chamferBox, hash01 } from './emit.js';
import { emitBlock } from './block.js';
import { WIND, triSdf, vnoise, smoothstep } from './courtSand.js';

const SQ3 = Math.sqrt(3);
/** Pedestal tier sides and heights (spec 2.2; the collider keeps this plan). */
export const TIERS = Object.freeze([
  Object.freeze({ side: 9.6, y0: 0, y1: 0.3 }),
  Object.freeze({ side: 8.4, y0: 0.3, y1: 0.6 }),
  Object.freeze({ side: 7.2, y0: 0.6, y1: 1.6 }),
]);
/** Court radius and kerb ring (m). */
export const COURT = Object.freeze({ r: 12.4, kerbIn: 12.45, kerbOut: 13.15 });
/** Paving top above the ground the player stands on (m); within the walking tolerance. */
export const PAVE_LIFT = 0.07;
/** aux of stone that no sand reaches (m). */
const CLEAR = 6;

/**
 * The stepped pedestal of separate blocks (group frame). Returns the stone geometry.
 * @param {number} seed
 * @param {{ sandAt?: (x: number, z: number) => number, path?: number[], wind?: number[] }} [o]
 *   sandAt: top of the sand in the group frame; path, wind: unit directions in the group frame
 *   (the worn way in, and where the wind blows toward)
 */
export function buildStepsGeometry(seed, o = {}) {
  const em = new Emitter();
  const sandAt = o.sandAt ?? (() => -CLEAR);
  const path = o.path ?? [0, 1];
  const wind = o.wind ?? [1, 0];
  const over = (x, y, z) => Math.min(CLEAR, y - sandAt(x, z));
  let id = 0;
  // Courses: one for each low step, two for the top tier.
  const courses = [
    { a: TIERS[0].side, y0: -0.12, y1: TIERS[0].y1, tread: TIERS[1].side },
    { a: TIERS[1].side, y0: TIERS[1].y0 - 0.02, y1: TIERS[1].y1, tread: TIERS[2].side },
    { a: TIERS[2].side, y0: TIERS[2].y0 - 0.02, y1: TIERS[2].y0 + 0.54, tread: 0 },
    { a: TIERS[2].side, y0: TIERS[2].y0 + 0.54, y1: TIERS[2].y1, tread: 6.2 },
  ];
  for (let ci = 0; ci < courses.length; ci++) {
    const T = courses[ci];
    const a = T.a / (2 * SQ3);
    const half = T.a / 2;
    // How far a corner of the plan is rounded off belongs to the corner, not to a face: both
    // faces, the tread and the core all end there, or slivers of them stand out past it.
    const cornerR = [0, 1, 2].map((k) => {
      const ca = Math.PI / 2 + (k * 2 * Math.PI) / 3;
      return 0.05 + 0.05 * hash01(seed * 7 + ci * 53 + k * 911) + 0.03 * smoothstep(-0.2, 0.7, -(Math.cos(ca) * wind[0] + Math.sin(ca) * wind[1]));
    });
    for (let k = 0; k < 3; k++) {
      const rcl = cornerR[k], rcr = cornerR[(k + 1) % 3];
      const fa = (5 * Math.PI) / 6 + (k * 2 * Math.PI) / 3;
      const n = [Math.cos(fa), Math.sin(fa)];
      const t = [-Math.sin(fa), Math.cos(fa)];
      const toPath = smoothstep(0.35, 0.9, n[0] * path[0] + n[1] * path[1]);
      const uPath = (path[0] * t[0] + path[1] * t[1]) * a / Math.max(0.4, n[0] * path[0] + n[1] * path[1]);
      const windward = smoothstep(-0.2, 0.7, -(n[0] * wind[0] + n[1] * wind[1]));
      // Joints along the face, hand-cut lengths, breaking joint with the course below.
      const js = [-half];
      let u = -half + (ci % 2 ? 0.45 : 0.9) + 0.4 * hash01(seed * 3 + ci * 11 + k);
      while (u < half - 0.6) {
        js.push(u);
        u += 0.75 + 0.95 * hash01(seed * 5 + js.length * 17 + ci * 131 + k * 7);
      }
      js.push(half);
      const seen = T.y1 - Math.max(T.y0, 0) > 0.4;
      for (let b = 0; b + 1 < js.length; b++) {
        id++;
        const hh = (q) => hash01(seed * 7 + id * 13 + q * 911);
        const u0 = js[b], u1 = js[b + 1];
        const first = b === 0, last = b + 2 === js.length;
        const bw = u1 - u0;
        const tone = 0.12 + 0.76 * hh(0);
        const hsh = hh(1);
        const r = 0.016 + 0.022 * hh(2) + 0.02 * windward;
        const rTop = T.tread ? 0.022 + 0.02 * hh(3) + 0.03 * toPath : r;
        const chip = [0, 0, 0, 0];
        for (let q = 2; q < 4; q++) if (hh(10 + q) < 0.16 + 0.12 * windward) chip[q] = 0.012 + 0.016 * hh(20 + q);
        const set = 0.022 * hh(5);
        // The scour of blown sand along the weather side, just over the bank.
        const eat = (uu, y) => 0.055 * windward * Math.exp(-(((y - 0.85 - 0.1 * Math.sin(uu * 1.4)) / 0.24) ** 2)) * (0.6 + 0.4 * Math.sin(uu * 2.3 + seed)) * smoothstep(0.15, 0.6, a * SQ3 - Math.abs(uu));
        // Lateral position at depth d stays inside the plan (the corner is mitred).
        const U = (q, d) => Math.max(-(a - d) * SQ3, Math.min((a - d) * SQ3, q));
        const at = (q, y, d0) => {
          const d = d0 + eat(q, y);
          const uu = U(q, d);
          return [n[0] * (a - d) + t[0] * uu, y, n[1] * (a - d) + t[1] * uu];
        };
        emitBlock(em, {
          P: at,
          vert: (q, y, d, aoK, edge) => {
            const p = at(q, y, d);
            const e = eat(q, y) / 0.055;
            const wear = Math.min(1, edge * (0.3 + 0.4 * toPath) + 0.8 * e + smoothstep(0.35, 0, a * SQ3 - Math.abs(q)) * 0.7);
            const ao = aoK * (0.62 + 0.38 * smoothstep(-0.05, 0.9, y));
            return V(0, 0, 0, -6, y, wear, tone, ao, bw, T.y1 - T.y0, q - u0, y - T.y0, hsh, over(p[0], y, p[2]));
          },
          a0: u0 + (first ? 0 : 0.005), a1: u1 - (last ? 0 : 0.005), w: bw - (first ? 0 : 0.005) - (last ? 0 : 0.005),
          y0: T.y0, y1: T.y1,
          nu: Math.max(2, Math.round(bw / 0.36)), nv: seen ? 2 : 1,
          e: { l: { r: first ? rcl * SQ3 : r, d: first ? rcl : 0.036 }, r: { r: last ? rcr * SQ3 : r, d: last ? rcr : 0.036 }, b: { r, d: 0.036 }, t: { r: rTop, d: T.tread ? rTop : 0.036 } },
          off: 0.012 + set, tu: (hh(6) - 0.5) * 0.014, tv: (hh(7) - 0.5) * 0.012, belly: 0.008 * hh(8),
          chip, chipR: 0.11 + 0.1 * hh(9), 
        });
      }
      // Core behind the joints.
      {
        const q = (uu, y, ao) => V(n[0] * (a - 0.048 - 0.05 * windward) + t[0] * uu, y, n[1] * (a - 0.048 - 0.05 * windward) + t[1] * uu, -6, y, 0, 0.5, ao, 0, 0, 0, 0, 0.5, over(n[0] * a + t[0] * uu, y, n[1] * a + t[1] * uu) - 0.01);
        const wl = (a - rcl - 0.01) * SQ3, wr = (a - rcr - 0.01) * SQ3;
        em.quad(q(-wl, T.y0, 0.36), q(wr, T.y0, 0.36), q(wr, T.y1 - 0.03, 0.42), q(-wl, T.y1 - 0.03, 0.42), n[0], 0, n[1]);
      }
      if (!T.tread) continue;
      // Tread: slabs across the step, their noses rounded by the riser below them.
      const din = a - T.tread / (2 * SQ3) + 0.06;
      const ts = [-1];
      let q = -1;
      while (q < 1 - 0.42 / half) {
        q += (0.62 + 0.55 * hash01(seed * 11 + ts.length * 29 + ci * 7 + k * 3)) / half;
        if (q < 1 - 0.3 / half) ts.push(q);
      }
      ts.push(1);
      for (let b = 0; b + 1 < ts.length; b++) {
        id++;
        const hh = (m) => hash01(seed * 19 + id * 31 + m * 577);
        const tone = 0.12 + 0.76 * hh(0);
        const nu = 3, nd = 3;
        const lift = -0.012 * hh(1), tilt = (hh(2) - 0.5) * 0.016;
        const g0 = b === 0 ? 0 : 0.006 / half, g1 = b + 2 === ts.length ? 0 : 0.006 / half;
        const grid = [];
        const y = (fu, fd, uu) => {
          const worn = 0.034 * toPath * Math.exp(-(((uu - uPath) / 0.85) ** 2));
          return T.y1 - 0.004 + lift + tilt * (fu - 0.5) - (worn + 0.006) * Math.sin(Math.PI * Math.min(1, 0.25 + fd * 0.75)) - (fd === 0 ? 0.004 : 0);
        };
        const pt = (fu, fd) => {
          const d = 0.03 + (din - 0.03) * fd;
          const uu = Math.max(-(a - Math.max(d, rcl)) * SQ3, Math.min((a - Math.max(d, rcr)) * SQ3, (ts[b] + g0 + (ts[b + 1] - g1 - ts[b] - g0) * fu) * (a - d) * SQ3));
          return [n[0] * (a - d) + t[0] * uu, y(fu, fd, uu), n[1] * (a - d) + t[1] * uu, uu, d];
        };
        for (let i = 0; i <= nd; i++) {
          const row = [];
          for (let j = 0; j <= nu; j++) {
            const fu = j / nu, fd = i / nd;
            const p = pt(fu, fd);
            const pu = pt(Math.min(1, fu + 0.1), fd), pm = pt(Math.max(0, fu - 0.1), fd), pd = pt(fu, Math.min(1, fd + 0.1)), pe = pt(fu, Math.max(0, fd - 0.1));
            const ux = pu[0] - pm[0], uy = pu[1] - pm[1], uz = pu[2] - pm[2], vx = pd[0] - pe[0], vy = pd[1] - pe[1], vz = pd[2] - pe[2];
            let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            if (ny < 0) {
              nx = -nx;
              ny = -ny;
              nz = -nz;
            }
            const edge = j === 0 || j === nu ? 0.35 : 0;
            nx += n[0] * (i === 0 ? 0.5 : 0) * ny;
            nz += n[1] * (i === 0 ? 0.5 : 0) * ny;
            const l = Math.hypot(nx, ny, nz) || 1;
            const wear = Math.min(1, 0.25 + 0.6 * toPath * Math.exp(-(((p[3] - uPath) / 1.0) ** 2)) + (i === 0 ? 0.25 : 0));
            const ao = (0.55 + 0.45 * smoothstep(din, din - 0.3, p[4])) * (edge ? 0.7 : 1);
            row.push([V(p[0], p[1], p[2], -6, p[1], wear, tone, ao, 0, 0, p[3], p[4], hh(3), over(p[0], p[1], p[2])), [nx / l, ny / l, nz / l]]);
          }
          grid.push(row);
        }
        for (let i = 0; i < nd; i++) {
          for (let j = 0; j < nu; j++) {
            const A = grid[i][j], B = grid[i][j + 1], C = grid[i + 1][j + 1], D = grid[i + 1][j];
            em.smoothTri(A[0], A[1], B[0], B[1], C[0], C[1]);
            em.smoothTri(A[0], A[1], C[0], C[1], D[0], D[1]);
          }
        }
      }
      // Bed under the tread joints.
      {
        const yb = T.y1 - 0.035;
        const q2 = (uu, d) => V(n[0] * (a - d) + t[0] * uu, yb, n[1] * (a - d) + t[1] * uu, -6, yb, 0, 0.5, 0.42, 0, 0, uu, d, 0.5, over(n[0] * (a - d) + t[0] * uu, yb, n[1] * (a - d) + t[1] * uu) - 0.02);
        const wl = (a - rcl - 0.01) * SQ3, wr = (a - rcr - 0.01) * SQ3, w1 = (a - din) * SQ3;
        em.quad(q2(-wl, 0.03), q2(wr, 0.03), q2(w1, din), q2(-w1, din), 0, 1, 0);
        // The noses of the slabs are solid: a lip hangs behind the riser's arris.
        const lip = (uu, d, y) => V(n[0] * (a - d) + t[0] * uu, y, n[1] * (a - d) + t[1] * uu, -6, y, 0, 0.5, 0.5, 0, 0, uu, d, 0.5, over(n[0] * (a - d) + t[0] * uu, y, n[1] * (a - d) + t[1] * uu));
        em.quad(lip(-wl, 0.05, yb - 0.01), lip(wr, 0.05, yb - 0.01), lip(wr, 0.05, T.y1 - 0.02), lip(-wl, 0.05, T.y1 - 0.02), n[0], 0, n[1]);
      }
    }
  }
  return em.build();
}

/**
 * One paving slab: a straight-cut polygon of four corners with a dished, worn top on a 4 x 4
 * grid, rounded edges and visible thickness.
 * @param {Emitter} em
 * @param {number[][]} c four corners [x, z] in order round the slab
 * @param {{ G: (x: number, z: number) => number, sandAt: (x: number, z: number) => number, ao: (x: number, z: number) => number,
 *           lift: number, tx: number, tz: number, dish: number, tone: number, hsh: number, wear?: number, thick?: number }} o
 */
function slabStone(em, c, o) {
  const N = 4;
  const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, mz = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
  // Block frame along the first edge, for the tooling.
  let ex = c[1][0] - c[0][0], ez = c[1][1] - c[0][1];
  const el = Math.hypot(ex, ez) || 1;
  ex /= el;
  ez /= el;
  const y0 = o.G(mx, mz) + PAVE_LIFT + o.lift;
  const P = (s, t) => {
    const x = (c[0][0] * (1 - s) + c[1][0] * s) * (1 - t) + (c[3][0] * (1 - s) + c[2][0] * s) * t;
    const z = (c[0][1] * (1 - s) + c[1][1] * s) * (1 - t) + (c[3][1] * (1 - s) + c[2][1] * s) * t;
    return [x, z];
  };
  const e = 0.045 / Math.max(0.4, el);
  const fr = [0, e, 0.5, 1 - e, 1];
  const grid = [];
  for (let j = 0; j <= N; j++) {
    const row = [];
    for (let i = 0; i <= N; i++) {
      const [x, z] = P(fr[i], fr[j]);
      const li = i === 0 ? -1 : i === N ? 1 : 0, lj = j === 0 ? -1 : j === N ? 1 : 0;
      const rim = li || lj;
      const mid = 4 * fr[i] * (1 - fr[i]) * 4 * fr[j] * (1 - fr[j]);
      const y = y0 + (x - mx) * o.tx + (z - mz) * o.tz - o.dish * mid - (rim ? 0.024 : 0);
      // Outward direction at the rim (from the centre), leaned into the normal.
      const ox = x - mx, oz = z - mz, ol = Math.hypot(ox, oz) || 1;
      const k = rim ? 0.85 : i === 1 || i === N - 1 || j === 1 || j === N - 1 ? 0.12 : 0;
      const nx = -o.tx + (ox / ol) * k, nz = -o.tz + (oz / ol) * k, l = Math.hypot(nx, 1, nz);
      const v = V(x, y, z, -6, y, Math.min(1, (o.wear ?? 0.15) + (rim ? 0.25 : 0)), o.tone, o.ao(x, z) * (rim ? 0.72 : 1), 0, 0, (x - c[0][0]) * ex + (z - c[0][1]) * ez, -(x - c[0][0]) * ez + (z - c[0][1]) * ex, o.hsh, Math.min(CLEAR, y - o.sandAt(x, z)));
      row.push([v, [nx / l, 1 / l, nz / l]]);
    }
    grid.push(row);
  }
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const A = grid[j][i], B = grid[j][i + 1], C = grid[j + 1][i + 1], D = grid[j + 1][i];
      if ((i < 2) === (j < 2)) {
        em.smoothTri(A[0], A[1], B[0], B[1], C[0], C[1]);
        em.smoothTri(A[0], A[1], C[0], C[1], D[0], D[1]);
      } else {
        em.smoothTri(A[0], A[1], B[0], B[1], D[0], D[1]);
        em.smoothTri(B[0], B[1], C[0], C[1], D[0], D[1]);
      }
    }
  }
  // Sides.
  const th = o.thick ?? 0.13;
  const ring = [[0, 0], [N, 0], [N, N], [0, N]];
  for (let q = 0; q < 4; q++) {
    const a = grid[ring[q][1]][ring[q][0]][0], b = grid[ring[(q + 1) % 4][1]][ring[(q + 1) % 4][0]][0];
    const dn = (v) => {
      const w = v.slice();
      w[1] -= th;
      w[7] *= 0.35;
      w[13] = Math.min(CLEAR, w[13] - th);
      return w;
    };
    em.quad(a, b, dn(b), dn(a), (a[0] + b[0]) / 2 - mx, 0.05, (a[2] + b[2]) / 2 - mz);
  }
}

/**
 * The court paving, threshold and kerb (site stone), world-aligned.
 * @param {{ sand: ReturnType<typeof import('./courtSand.js').createCourtSand>, seed: number,
 *           casters?: Array<{x: number, z: number, h: number, len: number, depth: number}> }} o
 */
export function buildCourtGeometry(o) {
  const rnd = mulberry32((o.seed ^ 0x51ab) >>> 0);
  const em = new Emitter();
  em.minNy = -0.5;
  const { sand } = o;
  const { G, pedSdf } = sand;
  const sandAt = sand.top;
  const contact = (x, z) => 0.45 + 0.55 * smoothstep(0, 1.6, pedSdf(x, z));
  const pathAt = (x, z) => {
    const along = x * sand.pathX + z * sand.pathZ;
    const lat = -x * sand.pathZ + z * sand.pathX;
    return along > 0 ? Math.exp(-((lat / 1.1) ** 2)) : 0;
  };
  /** The threshold: one broad stone where the path meets the steps. */
  const th = (() => {
    // Walk in along the path to the foot of the steps.
    let r = 9;
    while (r > 2 && pedSdf(sand.pathX * r, sand.pathZ * r) > 0.5) r -= 0.05;
    const x = sand.pathX * r, z = sand.pathZ * r;
    let best = sand.faces[0];
    for (const f of sand.faces) if (f[0] * x + f[1] * z > best[0] * x + best[1] * z) best = f;
    return { x, z, n: best, t: [-best[1], best[0]] };
  })();
  const inThreshold = (x, z) => {
    const dx = x - th.x, dz = z - th.z;
    return Math.abs(dx * th.t[0] + dz * th.t[1]) < 1.12 && Math.abs(dx * th.n[0] + dz * th.n[1]) < 0.56;
  };
  const cornerOf = (cx, cz, hu, hv, u, v) => [cx + u[0] * hu + v[0] * hv, cz + u[1] * hu + v[1] * hv];
  slabStone(em, [cornerOf(th.x, th.z, -0.97, -0.4, th.t, th.n), cornerOf(th.x, th.z, 0.97, -0.4, th.t, th.n), cornerOf(th.x, th.z, 0.95, 0.42, th.t, th.n), cornerOf(th.x, th.z, -0.95, 0.4, th.t, th.n)], {
    G, sandAt, ao: contact, lift: 0.015, tx: 0, tz: 0, dish: 0.028, tone: 1.2, hsh: 0.93, wear: 0.9,
  });

  // Paving: broken rings of straight-cut stones; long ones run across two rings, cuts wander,
  // the outer half has lost a quarter of them and tipped others.
  const radii = [2.2, 3.7, 5.1, 6.6, 7.9, 9.3, 10.8, COURT.r - 0.05].map((r, i, a) => (i === 0 || i === a.length - 1 ? r : r + (rnd() - 0.5) * 0.4));
  const taken = radii.map(() => []);
  const wrapA = (v) => ((v % 6.283185) + 6.283185) % 6.283185;
  for (let ri = 0; ri < radii.length - 1; ri++) {
    const r0 = radii[ri], r1 = radii[ri + 1];
    const outer = smoothstep(6.5, 11, (r0 + r1) / 2);
    let a = rnd() * 6.283;
    const end = a + Math.PI * 2;
    let guard = 0;
    while (a < end - 0.25 / r1 && guard++ < 120) {
      const len = 0.95 + rnd() * 1.15;
      let da = len / ((r0 + r1) / 2);
      if (a + da > end - 0.5 / r1) da = end - a;
      const a0 = a, a1 = a + da;
      a = a1;
      if (taken[ri].some(([b0, b1]) => wrapA((a0 + a1) / 2 - b0) < wrapA(b1 - b0))) continue;
      const long = ri + 2 < radii.length && rnd() < 0.14;
      const ro = long ? radii[ri + 2] : r1;
      if (long) taken[ri + 1].push([a0 - 0.1 / r1, a1 + 0.1 / r1]);
      if (rnd() < 0.03 + 0.24 * outer) continue;
      const g = 0.008 + 0.02 * rnd() + 0.012 * outer;
      const sk = (rnd() - 0.5) * 0.09;
      const R0 = r0 + g + rnd() * 0.05, R1 = ro - g - rnd() * 0.07;
      const pt = (r, ang) => [Math.cos(ang) * r, Math.sin(ang) * r];
      // Straight inner and outer edges: chords, not arcs.
      let c = [pt(R0, a0 + g / R0), pt(R0, a1 - g / R0), pt(R1, a1 - g / R1 + sk / R1), pt(R1, a0 + g / R1 + sk / R1)];
      if (c.some((p) => pedSdf(p[0], p[1]) < 0.05)) {
        // Trim against the steps by pulling the inner edge out.
        let ok = false;
        for (let q = 1; q <= 8 && !ok; q++) {
          const R = R0 + ((R1 - R0) * q) / 11;
          const d = [pt(R, a0 + g / R), pt(R, a1 - g / R), c[2], c[3]];
          if (d.every((p) => pedSdf(p[0], p[1]) >= 0.05)) {
            c = d;
            ok = true;
          }
        }
        if (!ok) continue;
      }
      const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, mz = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
      if (inThreshold(mx, mz) || c.some((p) => inThreshold(p[0], p[1]))) continue;
      const small = da * r0 < 1.05;
      const heave = rnd() < 0.1 + 0.3 * outer;
      const tl = heave ? (small ? 0.075 : 0.045) : 0.014;
      const pw = pathAt(mx, mz);
      const base = {
        G, sandAt, ao: contact, tone: 0.1 + 0.8 * rnd(), hsh: rnd(), wear: 0.1 + 0.55 * pw,
        lift: -0.03 * rnd() * (1 + outer) - 0.01 * pw, tx: (rnd() - 0.5) * tl * 2, tz: (rnd() - 0.5) * tl * 2, dish: 0.006 + 0.016 * rnd() + 0.018 * pw,
      };
      if (rnd() < 0.17) {
        // Cracked through: two halves at slightly different heights.
        const f = 0.32 + rnd() * 0.36, f2 = f + (rnd() - 0.5) * 0.22;
        const w = 0.007;
        const at = (A, B, q) => [A[0] + (B[0] - A[0]) * q, A[1] + (B[1] - A[1]) * q];
        slabStone(em, [c[0], at(c[0], c[1], f - w), at(c[3], c[2], f2 - w), c[3]], base);
        slabStone(em, [at(c[0], c[1], f + w), c[1], c[2], at(c[3], c[2], f2 + w)], { ...base, lift: base.lift - 0.008 - rnd() * 0.02, tx: base.tx + (rnd() - 0.5) * 0.02 });
      } else {
        // A lost corner now and then: the corner pulls in along both edges.
        if (rnd() < 0.25) {
          const q = Math.floor(rnd() * 4), k = 0.08 + rnd() * 0.14;
          c[q] = [c[q][0] + (mx - c[q][0]) * k, c[q][1] + (mz - c[q][1]) * k];
        }
        slabStone(em, c, base);
      }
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
    const len = 0.8 + rnd() * 0.95;
    const da = len / rm;
    const am = a + da / 2;
    a += da + (0.012 + rnd() * rnd() * 0.12) / rm;
    kid++;
    const x = Math.cos(am) * rm;
    const z = Math.sin(am) * rm;
    const windward = -(x * WIND.x + z * WIND.z) / rm > 0.4;
    if (Math.abs(wrapA(am - sand.pathAngle + Math.PI) - Math.PI) * rm < 1.25) continue; // the way in
    if (missed < 6 && rnd() < (windward ? 0.3 : 0.07)) {
      missed++;
      continue;
    }
    const lean = windward && leaned < 4 && rnd() < 0.4 ? 0.16 + rnd() * 0.2 : (rnd() - 0.5) * 0.09;
    const hh = 0.46 + 0.14 * rnd();
    const sunk = 0.12 + 0.12 * rnd();
    if (o.casters) o.casters.push({ x, z, h: hh - sunk, len, depth: 0.5 });
    if (lean > 0.15) leaned++;
    const gy = Math.min(G(x, z), G(Math.cos(am + da / 2) * rm, Math.sin(am + da / 2) * rm), G(Math.cos(am - da / 2) * rm, Math.sin(am - da / 2) * rm));
    const yc = gy - sunk + hh / 2;
    const attr = V(0, 0, 0, -6, 0.3, 0.1, 0.1 + 0.8 * rnd(), 1, 0, 0, 0, 0, hash01(kid * 7 + o.seed), CLEAR);
    const tx = -Math.sin(am + (rnd() - 0.5) * 0.05), tz = Math.cos(am);
    const rx = Math.cos(am), rz = Math.sin(am);
    const cl = Math.cos(lean), sl = Math.sin(lean);
    const pitch = (rnd() - 0.5) * 0.05;
    chamferBox(em, (v) => {
      const lx = v[0];
      const wob = 0.02 * Math.sin(lx * 9 + kid * 3 + v[1] * 7);
      const ly = v[1] * cl - v[2] * sl + lx * pitch;
      const lz = v[1] * sl + v[2] * cl + wob;
      v[0] = x + tx * lx + rx * lz;
      v[2] = z + tz * lx + rz * lz;
      v[1] = yc + ly;
      v[4] = v[1];
      v[13] = Math.min(CLEAR, v[1] - sandAt(v[0], v[2]));
    }, len, hh, 0.46 + 0.12 * rnd(), 0.045 + 0.03 * rnd(), attr, (y) => 0.5 + 0.5 * smoothstep(-hh / 2, hh / 2, y));
  }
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
 * @param {{ sand: ReturnType<typeof import('./courtSand.js').createCourtSand>, seed: number }} o
 */
export function buildFallenGeometry(blocks, o) {
  const rnd = mulberry32((o.seed ^ 0xf1a4e) >>> 0);
  const em = new Emitter();
  em.minNy = -0.6;
  const { G } = o.sand;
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
      // (The fallen blocks are shaft stone: aux stays the distance under a ledge.)
    };
  };
  for (const b of blocks) {
    const attr = V(0, 0, 0, -6, 0.5, 0.4, b.tone, 1, 0, 0, 0, 0, hash01(Math.floor(b.x * 100)), 4);
    chamferBox(em, place(b, b.h / 2), b.len, b.h, b.depth, 0.06, attr, (y) => 0.55 + 0.45 * smoothstep(-b.h / 2, b.h / 3, y));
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
 * Siting on the mound (spec B9, plan 3.4): a revetment of rough stone in broken rings that
 * holds the slope, a broken causeway of kerb stones and sunk slabs down the side facing First
 * Camp, two marker stelae where it meets the sand, and a debris skirt of slid blocks on the
 * windward slope. World-aligned site stone; the sand over it is courtSand.js.
 * @param {{ sand: ReturnType<typeof import('./courtSand.js').createCourtSand>, base: {x: number, y: number, z: number}, seed: number, toward?: {x: number, z: number} }} o
 *   toward: world point the causeway faces (First Camp; the origin by default)
 */
export function buildMoundGeometry(o) {
  const rnd = mulberry32((o.seed ^ 0x30d) >>> 0);
  const em = new Emitter();
  em.minNy = -0.6;
  const { G } = o.sand;
  const sandAt = o.sand.top;
  // Revetment: rough stones two courses high in rings; whole runs have slid or are drowned.
  let sid = 0;
  for (const [ring, courses] of [[16.6, 2], [21.6, 2], [27.2, 1]]) {
    let ang = rnd() * 6.283;
    const stop = ang + Math.PI * 2;
    while (ang < stop) {
      const len = 0.45 + rnd() * 0.75;
      ang += (len + 0.03) / ring;
      const r = ring + 0.5 * (vnoise(ang * 3.1, ring, o.seed + 41) - 0.5);
      const gap = vnoise(ang * 5.5, ring * 1.7, o.seed + 43);
      const off = Math.abs(((ang - o.sand.pathAngle) % 6.283185 + 9.424778) % 6.283185 - Math.PI) * ring;
      if (gap < 0.3 || off < 2.1) continue;
      const cx = Math.cos(ang) * r, cz = Math.sin(ang) * r;
      const g = G(cx, cz);
      if (sandAt(cx, cz) - g > 0.5) continue;
      const nC = gap > 0.55 ? courses : 1;
      let y = g - 0.12;
      for (let c = 0; c < nC; c++) {
        sid++;
        const h = 0.3 + rnd() * 0.24, d = 0.42 + rnd() * 0.3;
        const yc = y + h / 2;
        y += h * 0.96;
        const yaw = -(ang + Math.PI / 2) + (rnd() - 0.5) * 0.16;
        const cw = Math.cos(yaw), sw = Math.sin(yaw), rock = (rnd() - 0.5) * 0.12, s0 = sid * 2.17;
        const rr = r - c * 0.12;
        const px = Math.cos(ang) * rr, pz = Math.sin(ang) * rr;
        const attr = V(0, 0, 0, -6, 0.3, 0.45, 0.08 + 0.84 * rnd(), 1, 0, 0, 0, 0, rnd(), CLEAR);
        chamferBox(em, (v) => {
          // Rough, unsquared stones: every corner is pushed about.
          const q = 0.055;
          const jx = q * Math.sin(v[1] * 11 + v[2] * 7 + s0), jy = q * 0.7 * Math.sin(v[0] * 6 + v[2] * 9 + s0 * 1.7), jz = q * Math.sin(v[0] * 8 + v[1] * 9 + s0 * 2.3);
          const lx = v[0] + jx, ly = v[1] + jy + v[0] * rock, lz = v[2] + jz;
          v[0] = px + lx * cw - lz * sw;
          v[2] = pz + lx * sw + lz * cw;
          v[1] = yc + ly;
          v[4] = v[1];
          v[13] = Math.min(CLEAR, v[1] - sandAt(v[0], v[2]));
        }, len, h, d, 0.07 + 0.04 * rnd(), attr, (yy) => 0.5 + 0.5 * smoothstep(-h / 2, h / 2, yy));
      }
    }
  }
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
      v[13] = Math.min(CLEAR, v[1] - sandAt(v[0], v[2]));
    }, sx, sy, sz, 0.05, attr, (y) => 0.55 + 0.45 * smoothstep(-sy / 2, sy / 2, y));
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
