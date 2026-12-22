/**
 * The shut pose of the Waker's four jaws: a sprung trap of broken rock and horn.
 *
 * WHY IT LOOKS LIKE THIS. An older head closed to a smooth, tapered dome and read as something
 * obscene. A round pucker or one straight slit would be as bad. So the shut front is BLUNT: each
 * jaw runs straight ahead from the root, at the width of the trunk or more, breaks over a square
 * shoulder and lies across the front as a crooked slab. Four slabs at four heights meet along an
 * uneven X of zigzag seams that miss the middle; dark gaps stay between them, and the big teeth of
 * every jaw cross the seams to the outside. `tests/worm-jaw-shut.test.js` holds all of that.
 *
 * Seams are polylines in the front plane (x across, y up, metres). A jaw's long edges follow the
 * outer half of its two seams, its torn rim the inner half and the short crooked seam between the
 * two meeting points, so the rim teeth stand along the whole X and not in a bunch at its middle.
 *
 * Pure: no three.js, no game imports.
 * @module worm/mouth/jawShut
 */

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export const SHUT = Object.freeze({
  /** The two points where three jaws meet (right, left): neither lies on the axis. */
  MEET: [[5.2, 3.6], [-5.6, -2.6]],
  /** Crooked seam between them, upper jaw against lower. */
  MID: [[-3.4, 1.7], [-0.2, -2.1], [2.2, 2.2]],
  /** Sideways kinks of each cleft's seam, metres, evenly spaced from the shoulder in. */
  KINK: [[1.1, -1.6, 1.7, -1.8, 1.3], [-1.2, 1.5, -1.7, 1.4, -1.2], [1.3, -1.5, 1.8, -1.6, 1.1], [-1.1, 1.7, -1.5, 1.8, -1.4]],
  /** Metres each slab stands ahead of the root at its shoulder and at its rim: four heights. */
  SHOULDER: [13.6, 8.6, 11.6, 14.6],
  RIM: [10.2, 12.8, 14.6, 11.4],
  /** Radius at the shoulder over the radius at the root: never narrower than the trunk. */
  WIDE: [1.09, 1.12, 1.05, 1.13],
  /** Share of a jaw's length past the web that runs straight ahead, and half the length of the bend. */
  BEND: 0.36,
  BEND_W: 0.07,
  /** A jaw keeps this far off its seams: at the rim and at the long edges, metres. */
  GAP_RIM: 1.2,
  GAP_SIDE: 1.35,
  /** Share of the torn rim line (jawShape RIM) that stays, and height of the broken facets, metres. */
  TEAR: 0.1,
  CRAG: 1.7,
  /** Broken edges stand proud along the seams, metres. */
  PROUD: 1.5,
  /** The shoulders are broken too: points of them stand out this share of the radius, never in. */
  SNAG: 0.13,
  /** On the side jaws they are two or three big ones each, where the torn rim reaches furthest. */
  SNAG_SIDE: 0.15,
  /** Rounding of the rim ahead of the slab, as a share of the parted pose's: broken, no rolled lip. */
  ROLL: 0.4,
  /** Jaws swing round their hinge: the way from parted to shut bows forward by this share of it. */
  ARC: 0.8,
  /**
   * The lower jaw goes its own way. Halfway up from the parted pose it would be a loose strip on the
   * sand, so it first drops out of sight (over SINK, a share of the bite), takes its shut shape down
   * there (FORM) and then comes up through the sand as one slab, nearly closed (RISE). DROP metres
   * down, all of it from HOLD metres ahead of the web on; at the web it hangs on the throat. Its teeth
   * draw in as it sinks and come out again (TEETH) once the slab stands: no tip leaves the sand alone.
   * Nor does a peak of its torn edge: what stands higher than a level that climbs from CAP[0] to
   * CAP[1] metres (over GROW) is pressed down to it but for the share JAG, so it comes up full width.
   */
  LOWER: { SINK: [0, 0.12], FORM: [0.04, 0.4], RISE: [0.5, 0.8], DROP: 14, HOLD: 4, TEETH: [0.82, 0.99], CAP: [-8, 12], GROW: [0.7, 0.99], JAG: 0.04 },
  /**
   * Behind the seams the slabs of the upper and lower jaw run on under their neighbours: metres
   * sideways, metres past the rim, metres further back, and metres under the hide on
   * the flanks, so no sky and no hole shows through.
   */
  LEDGE: [4.2, 3.6, 3, 1.4],
  /**
   * Teeth on the way: between parted and shut they fold in over the mouth (share of the direction),
   * draw back into the flesh (metres) and are shorter by this share, so none stands up like a horn.
   */
  SWING: { IN: 0.9, SINK: 0.9, SHORT: 0.38 },
});

/** How far a tooth is on its way: 0 parted and shut, 1 between; the lower jaw's lie still on their slab. */
export const swingK = (k, lobe = -1) => (lobe === 2 ? 0 : sstep(0, 0.3, k) * (1 - sstep(0.75, 1, k)));
/** How far a jaw has the shape of its shut pose at the share `k` of the bite. */
export const formK = (k, lobe) => (lobe === 2 ? sstep(SHUT.LOWER.FORM[0], SHUT.LOWER.FORM[1], k) + Math.max(0, k - 1) : k);
/** Share of their size the lower jaw's teeth have at the share `k` of the bite. */
export const lowerTeeth = (k) => 1 - 0.98 * sstep(SHUT.LOWER.SINK[0], SHUT.LOWER.SINK[1] / 2, k) * (1 - sstep(SHUT.LOWER.TEETH[0], SHUT.LOWER.TEETH[1], k));
/** Metres the lower jaw is down in the sand at the share `k` of the bite. */
export const lowerDrop = (k) => SHUT.LOWER.DROP * sstep(SHUT.LOWER.SINK[0], SHUT.LOWER.SINK[1], k) * (1 - sstep(SHUT.LOWER.RISE[0], SHUT.LOWER.RISE[1], k));

/** Triangle wave, -1..1, period 1. */
const tri = (x) => 4 * Math.abs(x - Math.floor(x) - 0.5) - 1;

/** Running length of each polyline `along` has seen (they never change). @type {WeakMap<object, number[]>} */
const LENGTHS = new WeakMap();
/** Point a share `t` of the way along a polyline, by length. */
function along(P, t) {
  let L = LENGTHS.get(P);
  if (!L) {
    L = [0];
    for (let i = 1; i < P.length; i++) L.push(L[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
    LENGTHS.set(P, L);
  }
  const d = clamp01(t) * L[L.length - 1];
  let i = 1;
  while (i < P.length - 1 && L[i] < d) i++;
  const f = (d - L[i - 1]) / (L[i] - L[i - 1] || 1);
  return [lerp(P[i - 1][0], P[i][0], f), lerp(P[i - 1][1], P[i][1], f)];
}

/**
 * `fn(i, x)`, a pure function, remembering its last eight answers: building the head asks for the
 * same few places over and over (finite differences, bisections), a second of work at load.
 * @param {(i: number, x: number) => number} fn
 */
export function recall(fn) {
  const is = new Int32Array(8).fill(-1);
  const xs = new Float64Array(8);
  const vs = new Float64Array(8);
  let next = 0;
  return (/** @type {number} */ i, /** @type {number} */ x) => {
    for (let k = 0; k < 8; k++) if (xs[k] === x && is[k] === i) return vs[k];
    const v = fn(i, x);
    is[next] = i;
    xs[next] = x;
    vs[next] = v;
    next = (next + 1) & 7;
    return v;
  };
}

/**
 * @param {{ CLEFTS: number[], WEB: number, SX: number, SY: number }} L  jawShape LAYOUT
 * @param {{ c: number, w: number, len: number }[]} jaws
 * @param {{ rootS: number, rootR: number[] }} o
 * @param {(li: number, a: number) => number} tear  rim line, metres past (+) or short of (-) plain
 * @param {typeof SHUT} [K]
 */
export function createShutShape(L, jaws, o, tear, K = SHUT) {
  const R = o.rootR[0];
  const wideOf = recall((_, phi) => {
    // Shoulder width by direction, from jaw to jaw without a step.
    let s = 0;
    let n = 0;
    for (let i = 0; i < 4; i++) {
      const d = Math.cos(phi - jaws[i].c);
      const w = Math.exp(4 * d);
      s += w * K.WIDE[i];
      n += w;
    }
    return s / n;
  });
  const wide = (phi) => wideOf(0, phi);
  const corner = (phi) => [Math.sin(phi) * R * wide(phi) * L.SX, Math.cos(phi) * R * wide(phi) * L.SY];
  const snag = (li, a) => 1 + (li % 2 ? K.SNAG_SIDE * clamp01((tear(li, a) + 4) / 4.5) : K.SNAG * Math.max(0, tri(a * 1.55 + li * 0.29 + 0.1))) * (1 - Math.pow(Math.abs(a), 6));
  /** Seam of cleft i from the shoulder to its meeting point. */
  const seams = L.CLEFTS.map((deg, i) => {
    const A = corner((deg * Math.PI) / 180);
    const B = K.MEET[i < 2 ? 0 : 1];
    const l = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const q = [-(B[1] - A[1]) / l, (B[0] - A[0]) / l];
    const n = K.KINK[i].length + 1;
    return [A, ...K.KINK[i].map((k, j) => [lerp(A[0], B[0], (j + 1) / n) + q[0] * k, lerp(A[1], B[1], (j + 1) / n) + q[1] * k]), B];
  });
  const seamAt = (i, t) => {
    // Straight from kink to kink, spaced evenly.
    const P = seams[i];
    const x = clamp01(t) * (P.length - 1);
    const j = Math.min(P.length - 2, Math.floor(x));
    return [lerp(P[j][0], P[j + 1][0], x - j), lerp(P[j][1], P[j + 1][1], x - j)];
  };
  const inner = (i) => {
    const n = seams[i].length - 1;
    return [seamAt(i, 0.5), ...seams[i].slice(Math.floor(n / 2) + 1)];
  };
  const rims = [0, 1, 2, 3].map((li) => {
    const a = inner((li + 3) % 4);
    const b = inner(li).reverse();
    return li === 0 ? [...a, ...K.MID, ...b] : li === 2 ? [...a, ...[...K.MID].reverse(), ...b] : [...a, ...b.slice(1)];
  });
  /** A point well inside each slab: "away from the seam" is toward it. */
  const heart = jaws.map((j) => corner(j.c).map((x) => x * 0.62));
  const inset = (li, p, d) => {
    const [hx, hy] = [heart[li][0] - p[0], heart[li][1] - p[1]];
    const l = Math.hypot(hx, hy) || 1;
    return [p[0] + (hx / l) * d, p[1] + (hy / l) * d];
  };
  /** Front-plane point of the slab at `a`, u of the way from its shoulder to its rim. */
  function slab(li, a, u) {
    const j = jaws[li];
    const e = 1 - K.GAP_SIDE / (R * j.w);
    const S = corner(j.c + a * j.w * e).map((x) => x * snag(li, a));
    const T = inset(li, along(rims[li], (a + 1) / 2), K.GAP_RIM + 0.4 * tri(a * 3.7 + li * 0.31) - K.TEAR * tear(li, a));
    const p = [lerp(S[0], T[0], u), lerp(S[1], T[1], u)];
    // The long edges follow the zigzag of their seam.
    const k = Math.pow(Math.abs(a), 5);
    if (k > 1e-3) {
      const sg = a < 0 ? -1 : 1;
      const s0 = corner(j.c + sg * j.w * e);
      const t0 = inset(li, along(rims[li], sg < 0 ? 0 : 1), K.GAP_RIM - K.TEAR * tear(li, sg) + 0.4 * tri(sg * 3.7 + li * 0.31));
      const q = inset(li, seamAt(sg < 0 ? (li + 3) % 4 : li, 0.5 * u), K.GAP_SIDE);
      const w = k * sstep(0, 0.15, u) * (1 - sstep(0.85, 1, u));
      p[0] += (q[0] - lerp(s0[0], t0[0], u)) * w;
      p[1] += (q[1] - lerp(s0[1], t0[1], u)) * w;
    }
    return p;
  }
  /** Metres the slab stands ahead of the root: tilted, faceted, its broken edges proud. */
  function height(li, a, u, p) {
    const edge = Math.max(Math.pow(Math.abs(a), 4), sstep(0.6, 1, u));
    const crag = 0.6 * tri(p[0] * 0.093 + p[1] * 0.051 + li * 0.37) + 0.4 * tri(p[1] * 0.17 - p[0] * 0.11 + li * 0.71);
    return lerp(K.SHOULDER[li], K.RIM[li], u) + K.CRAG * crag * (0.5 + 0.5 * edge) + K.PROUD * edge * tri(a * 2.3 + u * 1.7 + li * 0.43);
  }
  /**
   * The shut counterpart of jawShape's crown(): same address, same result.
   */
  function crown(li, a, v, lift) {
    const j = jaws[li];
    const y = v * j.len;
    if (y <= L.WEB) {
      const phi = j.c + a * j.w;
      const r = R + lift;
      return { p: [Math.sin(phi) * r * L.SX, Math.cos(phi) * r * L.SY, o.rootS - y], phi, al: 0 };
    }
    const x = (y - L.WEB) / (j.len - L.WEB);
    const e = K.GAP_SIDE / (R * j.w);
    const phi = j.c + a * j.w * (1 - e * sstep(0, 0.5 * K.BEND, x));
    // Straight on ahead, widening to the shoulder ...
    const wall = (t) => {
      const c = corner(phi);
      const k = lerp(1 / wide(phi), 1, sstep(0, 1, t)) * lerp(1, snag(li, a), sstep(0.35, 1, t));
      return [c[0] * k, c[1] * k, lerp(L.WEB, height(li, a, 0, slab(li, a, 0)), t)];
    };
    // ... and across the front.
    const face = (t) => {
      const p = slab(li, a, t);
      return [p[0], p[1], height(li, a, t, p)];
    };
    let q;
    const b = (x - K.BEND) / K.BEND_W;
    if (b <= -1) q = wall(x / K.BEND);
    else if (b >= 1) q = face((x - K.BEND) / (1 - K.BEND));
    else {
      const [p0, p1, p2] = [wall(1 - K.BEND_W / K.BEND), wall(1), face(K.BEND_W / (1 - K.BEND))];
      const t = (b + 1) / 2;
      q = p0.map((c, i) => (1 - t) * (1 - t) * c + 2 * t * (1 - t) * p1[i] + t * t * p2[i]);
    }
    const al = (-Math.PI / 2) * sstep(-1, 1, b);
    const r = lift * Math.cos(al);
    return { p: [q[0] + Math.sin(phi) * r, q[1] + Math.cos(phi) * r, o.rootS - q[2] + lift * Math.sin(al)], phi, al };
  }
  return { crown, heart, seams, rims };
}

/**
 * Blend a parted point toward its shut place (GLSL twin: wkShutTo in wormMaterial.js).
 * `rootS`: arc position of the root ring. The result goes into `out` (which may be `q` itself).
 */
export function shutTo(q, s, k, lobe = -1, rootS = 4, out = [0, 0, 0]) {
  if (lobe === 2) {
    const m = formK(k, 2);
    const K = SHUT.LOWER;
    const w = clamp01((rootS - 3.2 - s[2]) / K.HOLD);
    const over = Math.max(0, s[1] - lerp(K.CAP[0], K.CAP[1], sstep(K.GROW[0], K.GROW[1], k))) * (1 - K.JAG);
    out[0] = q[0] + (s[0] - q[0]) * m;
    out[1] = q[1] + (s[1] - w * over - q[1]) * m - w * lowerDrop(k);
    out[2] = q[2] + (s[2] - q[2]) * m;
    return out;
  }
  const ex = s[0] - q[0];
  const ey = s[1] - q[1];
  const ez = s[2] - q[2];
  const b = SHUT.ARC * k * (1 - k) * Math.hypot(ex, ey, ez);
  out[0] = q[0] + ex * k;
  out[1] = q[1] + ey * k;
  out[2] = q[2] + ez * k - b;
  return out;
}
