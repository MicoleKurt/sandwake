/**
 * Tooth placement for the maw (docs/notes/v2-mouth.md, section 3; the front teeth: docs/notes/
 * v2-worm.md, Head). Two kinds of teeth:
 *
 * - FRONT: the big ones on the torn rims and along the clefts, about seventy, 3 to 8 m long.
 *   The longest (TUSKS) are placed by hand, the rest at random: spacing, size and lean all wander,
 *   some are broken, some gone. They carry on the line of their jaw and lean across the clefts, so they cut the outline from every side, and
 *   they are always drawn. Never an even ring.
 * - the rest: a banded helical lattice. One generator runs from each jaw's rim down its inner
 *   face to the hinge and on down the gullet; teeth sit in rings across it, and every ring is
 *   turned by the same fraction (SIGMA) of a tooth spacing, the same way, so they line up along
 *   spirals. Short, thick, curved: 3 m near the rim, 2 m at the hinge, 0.8 m deep in the throat.
 *
 * Pure: the lip and gullet shape come in as functions (wormMesh passes its own), so there is
 * no import cycle and the tests can call it directly.
 * @module worm/mouth/toothLayout
 */

const TAU = Math.PI * 2;
const lerp = (a, b, t) => a + (b - a) * t;

const TUSKS = Object.freeze([
  [[-0.47, 1.3, 7.2], [-0.62, 1.2, 4.6], [-0.33, 1.25, 5], [-0.1, 1.1, 5.6], [0.57, 1.25, 6.4], [0.42, 1.1, 4.4], [0.86, 1.3, 5.4], [-0.86, 1.35, 5.8]],
  [[-0.36, 1.25, 6.8], [-0.2, 1.3, 4.4], [0.48, 1.2, 7], [0.32, 1.35, 4.8], [-0.8, 1.15, 6], [-0.62, 1.3, 4.2], [0.76, 1.25, 5.2], [0.1, 1.4, 5]],
  [[-0.82, 1.4, 6], [-0.44, 1.6, 7], [-0.26, 1.5, 4.6], [0.14, 1.6, 6], [0.5, 1.5, 4.8], [0.8, 1.4, 7]],
  [[-0.2, 1.2, 7.4], [-0.04, 1.3, 4.6], [0.46, 1.25, 6.6], [0.3, 1.35, 4.2], [0.82, 1.15, 6.2], [0.64, 1.3, 4.6], [-0.56, 1.25, 5.8], [-0.76, 1.35, 4.8]],
]);

/** Lattice numbers. */
export const TOOTH_SPEC = Object.freeze({
  FRONT: Object.freeze({
    /** Gap between neighbours, metres, and lengths, metres (short ones are the commonest). */
    GAP: [0.4, 1.8],
    LEN: [2.6, 5.6],
    /** Radius of the foot = R0 + RK * length out of the flesh, at most R_MAX: thick, never a needle. */
    R0: 0.35,
    RK: 0.21,
    R_MAX: 1.7,
    MISSING: 0.13,
    BROKEN: 0.16,
    /** Round the rim from the hide (0) to the gum (PI): where a rim tooth is rooted. */
    BETA: [1.35, 2.35],
    /**
     * This share leans out over the outer edge instead, and is long: the teeth the rider sees.
     * Every rim tooth still points ahead, along its jaw (FORWARD: least share of its direction, jaw
     * by jaw), so none stands up like a horn or lies back along the hide.
     */
    OUT: 0.45,
    BETA_OUT: [0.85, 1.3],
    FORWARD: [0.78, 0.56, 0.7, 0.56],
    /**
     * The tusks, by hand, jaw by jaw: [across, round the rim, metres long]. They stand at the corners
     * of the torn rims and beside the split in the upper jaw, where they cross the outline from
     * the saddle, from above and from the side.
     */
    TUSKS: TUSKS,
    /** Metres out along a cleft where its first tooth stands. */
    SIDE_Y0: 5,
    /** Shut (jawShut.js): root this share of its depth under the hide; lengths, rise off the hide and lean along the seam to try, in this order. */
    SHUT_BARE: 0.78,
    /** Most of its length that a tooth beside a cleft keeps, shut. */
    SHUT_FLANK: 0.95,
    SHUT_LEN: [1.2, 1.05, 0.85],
    SHUT_UP: [0.62, 0.85, 0.42, 1.1],
    /** The longest tusks stand ahead of the shut front instead: they break its outline from the side. */
    LONG: 6.8,
    SHUT_LEN_LONG: [1.2, 1.1, 1],
    SHUT_UP_LONG: [1.2, 1.05, 1.35],
    SHUT_SIDE: [0.15, -0.25, 0.5, -0.6],
    /**
     * Shut, these are laid by hand: [jaw, across, share of its length (1: on the rim), point: x, y, metres
     * ahead of the root]. On a slope the sand hides the lower half of the front: the first ones cross the
     * upper jaw's face, high up, and its long crease. The others cross the notches where clefts end.
     */
    SHUT_HAND: [
      [3, 0.82, 1, [4, 11.4, 18.5]],
      [1, -0.2, 1, [4.2, 15.2, 17.5]],
      [1, -1, 0.43, [10, 13.2, 16]],
      [0, -1, 0.43, [-10, 9, 17]],
      [0, -1, 0.53, [-18, 7.4, 17]],
      [2, -0.93, 1, [15.6, -8.6, 17]],
      [2, 0.95, 1, [-8.6, -1.6, 17.5]],
    ],
    /** How far the foot stays inside the flesh: metres, plus this share of the base radius. */
    SINK: [0.2, 0.3],
    /** Least share of a rim tooth's direction that points ahead, measured from its foot. */
    AHEAD: 0.47,
    /** Most of a rim tooth's direction, foot to point, that stands off the hide, per jaw. A row that
     * stands up on the upper jaw is a crest; a tooth that hangs off the open lower jaw looks like a
     * drip, so those stay hooked into the mouth. */
    STAND: [0.36, 0.6, -0.25, 0.6],
    /** Steps a tooth is turned outward (and shortened) so that it does not come out through a jaw's hide. */
    TURN: 0.35,
    TURNS: 7,
  }),
  /** Rings per lobe (rim to hinge) and teeth per ring per lobe (44 round the mouth). */
  LIP_RINGS: 9,
  N_LOBE: 11,
  /** Across range of a lip ring (a = -0.84 .. +0.84 at the lobe edges). */
  A_SPAN: 0.84,
  /** Teeth per ring down the throat. */
  N_BAND: [44, 44, 44, 44, 36, 36, 36, 28, 28, 28],
  /** Ring-to-ring turn, in tooth spacings: the spiral. */
  SIGMA: 1 / 3,
  /** Rim ring and hinge ring along the lobe (v: 0 hinge .. 1 rim). */
  V_RIM: 0.84,
  V_ROOT: 0.06,
  /** Spacing rule: next ring = this one + K_LEN * length + GAP metres. */
  K_LEN: 0.62,
  GAP: 0.75,
  /** Lengths, metres: front rows (range), their mean, at the hinge, first and last throat ring. */
  LEN_RIM: [2.5, 4],
  LEN_RIM_MEAN: 3.25,
  LEN_HINGE: 2,
  LEN_THROAT0: 1.9,
  LEN_DEEP: 0.8,
  /** Throat rings run from THROAT_S0 to THROAT_END (arc position, metres). */
  THROAT_S0: 5.2,
  THROAT_END: 24,
  /** Base radius as a share of the length (thick teeth, never needles), +-10%. */
  THICK: 0.3,
  /** Tooth bases sit this far into the gum. */
  SINK: 0.5,
  /** Jitter: across, in spacings (+-); along, metres (+-). */
  JIT_A: 0.12,
  JIT_S: 0.15,
  /** Shares missing and broken. */
  MISSING: 0.04,
  BROKEN: 0.07,
  /** Lean of a lip tooth from the gum normal toward the throat, radians: rest, half, open. */
  LEAN: [0.5, 0.35, 0.25],
  /** Shut: metres inside the trunk's radius, how far down the throat they point, share of the length. */
  SHUT_IN: 2.6,
  SHUT_AIM: 8,
  SHUT_SHARE: 0.75,
  /** Lean of a throat tooth from the wall's inward normal down the gullet, radians. */
  LEAN_THROAT: 0.9,
});

const frac = (x) => x - Math.floor(x);

/**
 * Ring generator distances and mean lengths for the lips (rim first) and the throat.
 * @returns {{lipM: number[], lipLen: number[], lipV: number[], throatS: number[], throatLen: number[]}}
 */
export function toothRings() {
  const T = TOOTH_SPEC;
  const lipLen = [];
  const lipM = [];
  let m = 0;
  for (let i = 0; i < T.LIP_RINGS; i++) {
    const len = lerp(T.LEN_RIM_MEAN, T.LEN_HINGE, Math.pow(i / (T.LIP_RINGS - 1), 0.9));
    lipLen.push(len);
    lipM.push(m);
    m += T.K_LEN * len + T.GAP;
  }
  const mLast = lipM[lipM.length - 1];
  const lipV = lipM.map((x) => T.V_RIM - ((T.V_RIM - T.V_ROOT) * x) / mLast);
  const throatS = [];
  const throatLen = [];
  const nT = T.N_BAND.length;
  for (let j = 0; j < nT; j++) {
    const k = j / (nT - 1);
    throatS.push(T.THROAT_S0 + (T.THROAT_END - T.THROAT_S0) * Math.pow(k, 0.9));
    throatLen.push(lerp(T.LEN_THROAT0, T.LEN_DEEP, k));
  }
  return { lipM, lipLen, lipV, throatS, throatLen };
}

/**
 * @typedef {Object} ToothDeps
 * @property {(li: number, a: number, v: number, key: 0|1|2) => {p: number[], n: number[], tv: number[], phi: number, lenV: number, lenA: number}} lipFrame
 * @property {(li: number, v: number) => number} lipThick
 * @property {(th: number, s: number, out: number) => number[]} gulletWall  [x, y] on the rest wall (before the gape), `out` metres behind it
 * @property {(s: number, jaw: number) => number} gapeAt
 * @property {(li: number, a: number, key: 0|1|2, beta: number) => {p: number[], d: number[], phi: number}} lipRimAt
 * @property {(li: number, sg: number, v: number, key: 0|1|2, u: number) => {p: number[], n: number[], tv: number[], across: number[], phi: number, y: number}} lipSideAt
 * @property {{len: number, w: number, gapR: number, edge: number}[]} jaws
 * @property {number[]} keyJaw  mouth-open amount of the rest, half and open key poses
 * @property {(C: number[][], D: number[][], len: number, y0: number) => boolean} pierces  does a tooth, from the share y0 of its length on, come out through a jaw's hide anywhere from rest to open (roots and directions of the three key poses)
 * @property {(li: number, a: number, y: number, key: 0|1|2, u: number) => number[]} lipDeepAt  a point in the flesh, y metres out, u of the way from hide to gum
 * @property {(li: number, C: number[][], D: number[][], rb: number) => boolean} rooted  is the foot of a tooth wholly inside the jaw, in the three key poses
 * @property {(li: number, a: number) => number} jawLength  metres from the root to the torn rim
 * @property {(c: number[], d: number[], len: number, ys: number[]) => number[][]} toothAxis  points along the curved axis of a tooth
 * @property {number} trunkR    crown radius of the shut head at its root, metres
 * @property {number} hingeS    arc position of the lobes' hinge
 */

/**
 * Lay out every tooth. Per tooth: base point and axis for each key pose (rest, half, open),
 * base radius, length, dorsal weight and seed (+1 marks a broken tooth). The `front` big teeth
 * lead the list; the others are shuffled, so any leading share of them is an even subsample.
 * `meta` (same order) carries the lattice coordinates for tests and tools, and for a front tooth the
 * metres of its length that are in the flesh (`sink`).
 * @param {ToothDeps} deps
 * @param {number} [seed]
 */
export function buildToothLayout(deps, seed = 5) {
  const T = TOOTH_SPEC;
  let a32 = seed >>> 0;
  const rand = () => {
    a32 = (a32 + 0x6d2b79f5) >>> 0;
    let t = a32;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const norm = (v) => {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  };
  const R = toothRings();
  /** @type {any[]} */
  const list = [];
  const add = (C, D, len, dors, meta) => {
    if (rand() < T.MISSING) return false;
    const broken = rand() < T.BROKEN;
    const L = len * (broken ? 0.35 + 0.25 * rand() : 1);
    list.push({ C, D, rb: T.THICK * len * (0.9 + 0.2 * rand()), len: L, dors, seed: rand() * 0.999 + (broken ? 1 : 0), pri: rand(), meta });
    return true;
  };
  // The big front teeth, their own way: zone 2, no lattice.
  const F = T.FRONT;
  const keys = /** @type {(0|1|2)[]} */ ([0, 1, 2]);
  /** Curved axes of the front teeth so far, per pose: points out of the gum with their radii. */
  const grown = [[], [], []];
  const YS = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1];
  /** Does a tooth run through one that stands already? */
  const clash = (key, P, rb) => grown[key].some((t) => {
    for (let i = 0; i < YS.length; i++) {
      for (let j = 0; j < YS.length; j++) {
        const r = (rb * Math.pow(1 - Math.pow(YS[i], 1.35), 0.85) + t.rb * Math.pow(1 - Math.pow(YS[j], 1.35), 0.85)) * 0.95;
        if ((P[i][0] - t.P[j][0]) ** 2 + (P[i][1] - t.P[j][1]) ** 2 + (P[i][2] - t.P[j][2]) ** 2 < r * r) return true;
      }
    }
    return false;
  });
  /**
   * The same tooth with the jaws shut: rooted where it was, it leans out across its seam and hooks
   * down on the far side, over the neighbour. Of a fan of leans the first that clears the teeth
   * already standing; else the one that clears most, shorter.
   */
  const shutGrown = [];
  const shutPose = (li, [a, y, u], onRim, len, sink, rb, long, meta) => {
    const f = deps.shutRootAt(li, a, y, u * F.SHUT_BARE, onRim);
    const hand = F.SHUT_HAND.find((h) => h[0] === li && Math.abs(h[1] - meta.a) < 0.006 && Math.abs(h[2] - meta.v) < 0.006);
    if (hand) {
      const to = [hand[3][0], hand[3][1], deps.hingeS - hand[3][2]];
      const way = to.map((x, i) => x - f.c[i]);
      const far = Math.hypot(way[0], way[1], way[2]);
      let k = far / (len + sink);
      let aim = way;
      // It curves: aim beside the point until its tip is there.
      for (let i = 0; i < 12; i++) {
        const [tip] = deps.toothAxis(f.c, norm(aim), (len + sink) * k, [1]);
        aim = aim.map((x, m) => x + 0.7 * (to[m] - tip[m]));
        k *= far / Math.hypot(...tip.map((x, m) => x - f.c[m]));
      }
      const d = norm(aim);
      const P = deps.toothAxis(f.c, d, (len + sink) * k, YS);
      shutGrown.push({ P, rb });
      return { c: f.c, d, k, P };
    }
    let best = null;
    let least = Infinity;
    for (const k of long ? F.SHUT_LEN_LONG : F.SHUT_LEN) {
      for (const up of long ? F.SHUT_UP_LONG : F.SHUT_UP) {
        for (const s of F.SHUT_SIDE) {
          // Back on the flanks they lie low over the cleft: standing up they would be horns.
          const rise = up * (f.n[2] < -0.6 ? 1 : 0.7);
          const d = norm(f.across.map((x, i) => x * Math.cos(rise) + (long ? (i === 2 ? -1 : 0) : f.n[i]) * Math.sin(rise) + f.along[i] * s));
          const P = deps.toothAxis(f.c, d, (len + sink) * k, YS);
          let n = 0;
          for (const t of shutGrown) {
            if ((t.P[3][0] - P[3][0]) ** 2 + (t.P[3][1] - P[3][1]) ** 2 + (t.P[3][2] - P[3][2]) ** 2 > 90) continue;
            let hit = false;
            for (let i = 1; i < YS.length && !hit; i++) {
              for (let j = 1; j < YS.length && !hit; j++) {
                const r = 0.8 * (rb * (1 - YS[i]) + t.rb * (1 - YS[j])) + 0.25;
                hit = (P[i][0] - t.P[j][0]) ** 2 + (P[i][1] - t.P[j][1]) ** 2 + (P[i][2] - t.P[j][2]) ** 2 < r * r;
              }
            }
            if (hit) n++;
          }
          if (n < least) [best, least] = [{ c: f.c, d, k, P }, n];
          if (n === 0) break;
        }
        if (least === 0) break;
      }
      if (least === 0) break;
    }
    // Along the clefts of the flanks they lie down into the notch: standing off it, or laid back
    // along the trunk, they would be horns.
    if (!onRim) {
      best.k = Math.min(best.k, F.SHUT_FLANK);
      const cl = Math.hypot(f.c[0], f.c[1]) || 1;
      const [ix, iy] = [-f.c[0] / cl, -f.c[1] / cl];
      best.d = norm([best.d[0], best.d[1], Math.min(best.d[2], -0.1)]);
      for (let i = 0; ; i++) {
        best.P = deps.toothAxis(f.c, best.d, (len + sink) * best.k, YS);
        if (i === 14 || best.P.every((p) => Math.hypot(p[0] / 1.06, p[1] / 0.94) < deps.trunkR + 0.8)) break;
        best.d = norm([best.d[0] + 0.12 * ix, best.d[1] + 0.12 * iy, best.d[2]]);
      }
    }
    shutGrown.push({ P: best.P, rb });
    return best;
  };
  const big = (at, spare, meta, tusk = 0) => {
    const r = rand();
    let len = tusk || lerp(F.LEN[0], F.LEN[1], r * r) * spare;
    const step = len;
    const gone = rand() < F.MISSING && !tusk;
    const broken = rand() < F.BROKEN && !tusk;
    const cut = 0.3 + 0.35 * rand();
    const seed01 = rand() * 0.999;
    const j = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
    if (gone) return step;
    let rb = 0;
    let sink = 0;
    let total = 0;
    // Turn one that would come out through the hide of a jaw, in any of the three poses, and
    // shorten it, until it does not; one that finds no way is one of the missing.
    let K = null;
    for (let turn = 0; turn <= F.TURNS && !K; turn++) {
      len = step * (1 - 0.08 * turn);
      rb = Math.min(F.R_MAX, F.R0 + F.RK * len);
      // Rooted in the flesh (c), out through the gum at p, its point where `d` from p leads.
      const k = keys.map((key) => {
        const q = at(key, j, turn * F.TURN, rb);
        const sk = Math.hypot(q.p[0] - q.c[0], q.p[1] - q.c[1], q.p[2] - q.c[2]);
        let d = norm(q.p.map((x, i) => x - q.c[i] + q.d[i] * len));
        // A tooth curves: lay a rim tooth down until its point, too, stays low over the hide.
        for (let i = 0; q.n && i < 14; i++) {
          const [o, tip] = deps.toothAxis(q.c, d, len + sk, [sk / (len + sk), 1]);
          const t = norm(tip.map((x, m) => x - o[m]));
          const over = t[0] * q.n[0] + t[1] * q.n[1] + t[2] * q.n[2] - F.STAND[meta.li];
          if (over <= 0) break;
          d = norm(d.map((x, m) => x - q.n[m] * (over + 0.03)));
        }
        return { c: q.c, phi: q.phi, d, sink: sk, root: q.root };
      });
      // On the rim it carries on the line of the jaw, ahead: from the foot it may have swung aside.
      if (meta.v === 1 && -k[0].d[2] < F.AHEAD) continue;
      if (!deps.rooted(meta.li, k.map((q) => q.c), k.map((q) => q.d), rb)) continue;
      sink = Math.max(...k.map((q) => q.sink));
      total = len + sink;
      const ys = YS.map((y) => (sink + y * len) / total);
      const P = k.map((q) => deps.toothAxis(q.c, q.d, total, ys));
      if (!P.some((x, key) => clash(key, x, rb)) && !deps.pierces(k.map((q) => q.c), k.map((q) => q.d), total, (sink + 0.5 * rb) / total)) {
        K = k;
        P.forEach((x, key) => grown[key].push({ P: x, rb }));
      }
    }
    if (!K) return step;
    const S3 = shutPose(meta.li, K[0].root, meta.v === 1, len, sink, rb, tusk >= F.LONG, meta);
    // A snapped stump is hollow: shut, with its open end in full view, it is folded away.
    if (broken) S3.k = 0.02;
    list.push({
      C: [...K.map((k) => k.c), [...S3.c, meta.li]],
      D: [...K.map((k) => k.d), [...S3.d, S3.k]],
      rb,
      len: len * (broken ? cut : 1) + sink,
      dors: 0.5 + 0.5 * Math.cos(K[0].phi),
      seed: seed01 + (broken ? 1 : 0),
      pri: -1,
      meta: { ring: 0, slot: 0, zone: 2, lobe: meta.li, m: 0, n: 0, az: 0, a: meta.a, v: meta.v, sink },
    });
    return step;
  };
  /** Turn d until at least `k` of it points ahead (-z). */
  const ahead = (d, k) => {
    if (-d[2] >= k) return d;
    const w = Math.hypot(d[0], d[1]) || 1;
    const q = Math.sqrt(1 - k * k) / w;
    return [d[0] * q, d[1] * q, -k];
  };
  // Every third gap or so is a wide one: a row that keeps its distance reads as a ring.
  const gap = (len) => lerp(F.GAP[0], F.GAP[1], rand()) * (0.65 + 0.1 * len) * (rand() < 0.3 ? 1.8 : 1);
  /** Metres across jaw li per unit of a, y metres out, at rest. */
  const wide = (li, y) => {
    const [p, q] = [deps.lipDeepAt(li, -0.5, y, 0, 0), deps.lipDeepAt(li, 0.5, y, 0, 0)];
    return Math.max(4, Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]));
  };
  const rimTooth = (li, a, beta, jit = 0.5) => (key, j, turn, rb) => {
    const f = deps.lipRimAt(li, a, key, beta);
    // Deep enough that the whole foot is in the jaw, though the rim falls away on either side.
    const span = Math.min(0.9, (0.6 * rb) / wide(li, deps.jawLength(li, a) - 2));
    const m = Math.min(1 - span, Math.max(span - 1, a));
    let y = Infinity;
    for (let t = -1; t <= 1; t += 0.25) y = Math.min(y, deps.jawLength(li, m + t * span));
    const u = Math.min(0.62, Math.max(0.38, beta / Math.PI));
    const c = deps.lipDeepAt(li, m, y - F.SINK[0] - F.SINK[1] * rb - 0.35 * turn, key, u + (0.5 - u) * Math.min(1, turn));
    return { root: [m, y - F.SINK[0] - F.SINK[1] * rb - 0.35 * turn, u + (0.5 - u) * Math.min(1, turn)], p: f.p, c, phi: f.phi, n: deps.lipFrame(li, a, 1, key).n, d: ahead(norm(f.d.map((q, i) => q * (1 + turn) + jit * j[i])), F.FORWARD[li] * (1 - 0.3 * key)) };
  };
  for (let li = 0; li < 4; li++) for (const [a, beta, len] of F.TUSKS[li]) big(rimTooth(li, a, beta, 0.12), 1, { li, a, v: 1 }, len);
  for (let li = 0; li < 4; li++) {
    const J = deps.jaws[li];
    const half = (J.w - J.gapR) * 19;
    for (let x = -half + 0.6 + rand(); x < half - 0.4; ) {
      const a = x / half;
      const out = rand() < F.OUT;
      const B = out ? F.BETA_OUT : F.BETA;
      const beta = lerp(B[0], B[1], rand());
      x += gap(big(rimTooth(li, a, beta), out ? 1.05 : 1, { li, a, v: 1 }));
    }
    for (const sg of [-1, 1]) {
      const end = deps.jawLength(li, sg) - 1.2;
      for (let y = F.SIDE_Y0 + 1.5 * rand(); y < end; ) {
        const v = y / J.len;
        const u = 0.35 + 0.4 * rand();
        // Short ones back in the corner of the cleft, long ones out where it is wide.
        y += gap(big((key, j, turn, rb) => {
          const f = deps.lipSideAt(li, sg, v, key, u);
          const c = deps.lipDeepAt(li, sg * (1 - (F.SINK[0] + 0.9 * rb + 0.7 * turn) / wide(li, f.y)), Math.min(f.y, end + 1.2 - rb), key, Math.min(0.62, u));
          return { root: [sg * (1 - (F.SINK[0] + 0.9 * rb + 0.7 * turn) / wide(li, f.y)), Math.min(f.y, end + 1.2 - rb), Math.min(0.62, u)], p: f.p, c, phi: f.phi, d: norm(f.across.map((q, i) => (0.85 + turn) * q - 0.5 * f.n[i] + (0.35 + 0.5 * turn) * f.tv[i] + 0.45 * j[i])) };
        }, 0.6 + 0.4 * Math.min(1, (y - F.SIDE_Y0) / 7), { li, a: sg, v }));
      }
    }
  }
  const front = list.length;
  const sHinge = deps.hingeS;
  let lips = 0;
  for (let li = 0; li < 4; li++) {
    for (let i = 0; i < T.LIP_RINGS; i++) {
      const shift = frac(i * T.SIGMA);
      const v0 = R.lipV[i];
      const lenV = deps.lipFrame(li, 0, v0, 2).lenV;
      for (let k = 0; k < T.N_LOBE; k++) {
        const slot = k + shift;
        const a = -T.A_SPAN + (2 * T.A_SPAN * (slot + (rand() - 0.5) * 2 * T.JIT_A)) / T.N_LOBE;
        const vv = Math.min(0.97, Math.max(0.03, v0 + ((rand() - 0.5) * 2 * T.JIT_S) / lenV));
        let len = R.lipLen[i] * (0.88 + 0.24 * rand());
        if (i <= 1) len = lerp(T.LEN_RIM[0], 3.6, rand());
        const C = [];
        const D = [];
        let dors = 0.5;
        for (let key = 0; key < 3; key++) {
          const f = deps.lipFrame(li, a, vv, /** @type {0|1|2} */ (key));
          const th = deps.lipThick(li, vv) - T.SINK;
          C.push([f.p[0] - f.n[0] * th, f.p[1] - f.n[1] * th, f.p[2] - f.n[2] * th]);
          const cl = Math.cos(T.LEAN[key]);
          const sl = Math.sin(T.LEAN[key]);
          D.push(norm([-f.n[0] * cl - f.tv[0] * sl, -f.n[1] * cl - f.tv[1] * sl, -f.n[2] * cl - f.tv[2] * sl]));
          if (key === 0) dors = 0.5 + 0.5 * Math.cos(f.phi);
        }
        // Shut they fold in behind the slab, inside its flank, points to the throat. Never along the
        // slab: behind its shoulder that way leads out through the hide.
        const g = deps.lipFrame(li, a, vv, 3);
        const deep = deps.lipThick(li, vv) - T.SINK;
        const c = g.p.map((x, i) => x - g.n[i] * deep);
        const out = Math.min(1, (deps.trunkR - T.SHUT_IN) / Math.hypot(c[0] / 1.06, c[1] / 0.94));
        const q = [c[0] * out, c[1] * out, c[2]];
        C.push([...q, li]);
        D.push([...norm([-q[0], -q[1], sHinge + T.SHUT_AIM - q[2]]), T.SHUT_SHARE]);
        if (add(C, D, len, dors, { ring: i, slot, zone: 0, lobe: li, m: R.lipM[i], n: T.N_LOBE * 4, az: li * T.N_LOBE + slot, a, v: vv })) lips++;
      }
    }
  }
  // Throat: the rings carry on down the gullet, the same turn per ring.
  let throat = 0;
  const mHinge = R.lipM[R.lipM.length - 1];
  // Phase so the first throat band continues the lips' columns (44 round the mouth).
  const phase0 = -T.A_SPAN / 4 + 0.5 / (T.N_LOBE * 4);
  for (let j = 0; j < T.N_BAND.length; j++) {
    const i = T.LIP_RINGS + j;
    const n = T.N_BAND[j];
    const shift = frac(i * T.SIGMA);
    const s0 = R.throatS[j];
    for (let k = 0; k < n; k++) {
      const slot = k + shift;
      const th = TAU * (phase0 + (slot + (rand() - 0.5) * 2 * T.JIT_A) / n);
      const ss = s0 + (rand() - 0.5) * 2 * T.JIT_S;
      const c = [...deps.gulletWall(th, ss, 0.15), ss];
      const cl = Math.cos(T.LEAN_THROAT);
      const sl = Math.sin(T.LEAN_THROAT);
      const d = norm([-Math.sin(th) * cl, -Math.cos(th) * cl, sl]);
      const C = deps.keyJaw.map((jaw) => {
        const g = deps.gapeAt(ss, jaw);
        return [c[0] * g, c[1] * g, c[2]];
      });
      const len = R.throatLen[j] * (0.85 + 0.3 * rand());
      C.push([...C[0], -1]);
      if (add(C, [d, d, d, [...d, 1]], len, 0.5 + 0.5 * Math.cos(th), { ring: i, slot, zone: 1, lobe: -1, m: mHinge + (s0 - sHinge), n, az: slot })) throat++;
    }
  }
  list.sort((x, y) => x.pri - y.pri);
  const n = list.length;
  // Rest, half, open (xyz) and shut (xyz + jaw, or + share of the length).
  const C = [3, 3, 3, 4].map((w) => new Float32Array(n * w));
  const D = [3, 3, 3, 4].map((w) => new Float32Array(n * w));
  const S = new Float32Array(n * 4);
  const meta = { ring: new Uint8Array(n), slot: new Float32Array(n), zone: new Uint8Array(n), lobe: new Int8Array(n), m: new Float32Array(n), perRing: new Uint8Array(n), a: new Float32Array(n), v: new Float32Array(n), sink: new Float32Array(n) };
  list.forEach((t, i) => {
    for (let k = 0; k < 4; k++) {
      C[k].set(t.C[k], i * (k === 3 ? 4 : 3));
      D[k].set(t.D[k], i * (k === 3 ? 4 : 3));
    }
    S[i * 4] = t.rb;
    S[i * 4 + 1] = t.len;
    S[i * 4 + 2] = t.dors;
    S[i * 4 + 3] = t.seed;
    meta.ring[i] = t.meta.ring;
    meta.slot[i] = t.meta.slot;
    meta.zone[i] = t.meta.zone;
    meta.lobe[i] = t.meta.lobe;
    meta.m[i] = t.meta.m;
    meta.perRing[i] = t.meta.zone !== 1 ? T.N_LOBE : t.meta.n;
    meta.a[i] = t.meta.a ?? 0;
    meta.v[i] = t.meta.v ?? 0;
    meta.sink[i] = t.meta.sink ?? 0;
  });
  return { count: n, front, lips, throat, C, D, S, meta };
}
