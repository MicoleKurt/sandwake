/**
 * The Caller's groom, round 3 (docs/notes/v2-face.md, "Round 3", 4.1 and 4.2): thick, dark,
 * medium-long hair, falling from a loose part on his left to both sides (round 11: curtains), big soft
 * waves on top breaking into loose curls and flicks at the sides and ends, to the jaw at the
 * sides and the nape at the back, with a few loose locks over the forehead (round 7).
 *
 * Guides (one per clump) are integrated from the scalp through a flow field with gravity and
 * bake-time collision (head field, ears, cowl, shoulders), held at their layer of the hair's
 * volume (over the skull) and of its hull (where it hangs), then given their waves and curls,
 * shared by neighbours in curl families;
 * children follow their guide and are pushed out of the same proxies. Pure module (plain
 * arrays, H millimetres: x his right, y up, f forward), run in the bake worker.
 */
import { headSdf, headGrad, shootInward } from './headSdf.js';
import { earFrame } from './headMesh.js';

export const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const lerp = (a, b, t) => a + (b - a) * t;

export function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function norm(v) {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  v[0] /= l;
  v[1] /= l;
  v[2] /= l;
  return v;
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
function cross(a, b, out) {
  const x = a[1] * b[2] - a[2] * b[1];
  const y = a[2] * b[0] - a[0] * b[2];
  const z = a[0] * b[1] - a[1] * b[0];
  out[0] = x;
  out[1] = y;
  out[2] = z;
  return out;
}

// --- Hairline (spec 4.1): root line height by |azimuth| from the front (atan2(x, f)) ----------
// Round 3 fix: 13 mm lower than the first round-3 line (no high, bare forehead). Centre (0, 63),
// temple corners at about x 46 (y 58), full temples down to the temple points (62, 34), a wispy
// sideburn to y -6 in front of the ear, over the ear's root, behind the ear, the nape at y -62.
// Symmetric (by |azimuth|), so both temples fill the same.
// Round 4 hair fix: centre 2 mm lower (61), fuller temple corners (55 at 0.65, 48 at 0.8).
// Round 5 hair fix: an M-shaped front line (a slight point in the middle, the corners above the
// outer brows receding 5 mm, the temple points coming down again), not one even arc.
const HAIRLINE = [
  [0, 55],
  [0.14, 56.5],
  [0.3, 60],
  [0.44, 61],
  [0.56, 57],
  [0.67, 52.5],
  [0.8, 46.5],
  [0.92, 38],
  [1.0, 22],
  [1.03, 8],
  [1.06, -6],
  [1.24, -6],
  [1.32, 22],
  [1.55, 26],
  [1.85, 24],
  [2.05, 4],
  [2.25, -34],
  [2.55, -58],
  [Math.PI, -62],
];
export function rootLineY(theta) {
  const a = Math.abs(theta);
  for (let i = 0; i < HAIRLINE.length - 1; i++) {
    if (a <= HAIRLINE[i + 1][0]) {
      const t = (a - HAIRLINE[i][0]) / (HAIRLINE[i + 1][0] - HAIRLINE[i][0]);
      return HAIRLINE[i][1] + (HAIRLINE[i + 1][1] - HAIRLINE[i][1]) * t;
    }
  }
  return HAIRLINE[HAIRLINE.length - 1][1];
}
function hash(x, y) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function vnoise(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Root coverage 0..1 at a scalp point: soft, uneven hairline (2 mm noise). */
export function hairRootMask(x, y, f) {
  const th = Math.atan2(x, f);
  return sstep(-1, 6, y - lineNoisy(th));
}
/** The root line with its unevenness (round 5: two octaves, about +-4 mm in all). */
export function lineNoisy(th) {
  return rootLineY(th) + 3 * (vnoise(th * 14 + 5, 0.3) - 0.5) * 2 + 1.7 * (vnoise(th * 41 + 2, 1.7) - 0.5) * 2;
}

/**
 * Scalp paint under the groom (round 4 hair fix): 0 on bare skin, 1 where the hair grows thick,
 * a soft 11 mm edge on the same uneven line as the roots. The hair's scalp layer uses it, and
 * the face's scalp paint (headTexture.js) should follow it so paint and groom match.
 */
export function scalpCover(x, y, f) {
  return sstep(-1.5, 8, scalpLineD(x, y, f));
}
/** Height over the uneven root line (mm) at a scalp point: the scalp layer's shader input. */
export function scalpLineD(x, y, f) {
  return y - lineNoisy(Math.atan2(x, f));
}

/** Part on his left: x at depth f (from x -20 at the hairline back to the whorl). */
export const WHORL = [-10, 102, -42];
export function partX(f) {
  return lerp(-20, WHORL[0], sstep(70, WHORL[2], f));
}

// --- Collision proxies (bake only) ----------------------------------------------------------
const EARS = [1, -1].map((s) => {
  const F = earFrame(s);
  // Centre of the ear shell, a little out from its root; radii along a (back), b (up), n (out).
  const c = [0, 1, 2].map((k) => F.o[k] + F.a[k] * 9 + F.b[k] * -1 + F.n[k] * 7);
  return { c, a: F.a, b: F.b, n: F.n, r: [20, 35, 13] };
});
/** Cowl turns (riderMesh.js cowl rings, in H mm): centre y, radius x, radius f, tube h, w. */
const COWL = [
  { y: -117, drop: 30, rx: 84, rxf: 10, rf: 79, rff: 20, h: 22, w: 18 },
  { y: -149, drop: 22, rx: 104, rxf: 18, rf: 94, rff: 26, h: 27, w: 21 },
];
const COWL_F0 = -11;
/** The face keep-out's front limit (f, mm) by height: 47 at the temples, 14 under the jaw (merge:
 * the side hair stays back at the ear, so the cheekbone and the jaw show). */
export function faceKeepF(y) {
  return 14 + 33 * sstep(-70, 18, y);
}
const tmpG = [0, 0, 0];
const tmpL = [0, 0, 0]; // settle()

/**
 * Push p out of the head field (by `minH`), the ears, the cowl and the shoulders.
 * Returns the push normal in `nOut` (zero if nothing pushed). In place.
 */
export function collide(p, minH, nOut, tuck = false) {
  collide.cowl = false;
  nOut[0] = nOut[1] = nOut[2] = 0;
  // Face keep-out (round 5 hair fix): beside and below the face nothing hangs forward of the
  // cheek plane (a curl crossed the jaw and sat under the mouth); the head push below then
  // moves a point that lands inside the cheek out to the side.
  if (p[1] < 18 && Math.abs(p[0]) > 22) {
    const fm = faceKeepF(p[1]);
    if (p[2] > fm) {
      p[2] = fm;
      nOut[2] -= 1;
    }
  }
  // Head field.
  const d = headSdf(p[0], p[1], p[2]);
  if (d < minH) {
    headGrad(p[0], p[1], p[2], tmpG);
    const m = minH - d;
    for (let k = 0; k < 3; k++) {
      p[k] += tmpG[k] * m;
      nOut[k] += tmpG[k];
    }
  }
  // Ears: ellipsoids in the ear frame.
  for (const E of EARS) {
    const dx = p[0] - E.c[0];
    const dy = p[1] - E.c[1];
    const dz = p[2] - E.c[2];
    const la = (dx * E.a[0] + dy * E.a[1] + dz * E.a[2]) / (E.r[0] + 2);
    const lb = (dx * E.b[0] + dy * E.b[1] + dz * E.b[2]) / (E.r[1] + 2);
    const ln = (dx * E.n[0] + dy * E.n[1] + dz * E.n[2]) / (E.r[2] + 2);
    const q = la * la + lb * lb + ln * ln;
    if (q < 1) {
      // Out along the ear's normal mostly (hair lies over the ear, not round its rim).
      const k = 1 / Math.sqrt(Math.max(q, 1e-6));
      const ta = la * k;
      const tb = lb * k;
      let tn = ln * k;
      if (ln < 0.2) {
        // Points inside toward the skull: lift to the outer surface instead of through.
        tn = Math.sqrt(Math.max(0, 1 - ta * ta - tb * tb));
      }
      const tx = E.c[0] + (E.a[0] * ta * (E.r[0] + 2) + E.b[0] * tb * (E.r[1] + 2) + E.n[0] * tn * (E.r[2] + 2));
      const ty = E.c[1] + (E.a[1] * ta * (E.r[0] + 2) + E.b[1] * tb * (E.r[1] + 2) + E.n[1] * tn * (E.r[2] + 2));
      const tz = E.c[2] + (E.a[2] * ta * (E.r[0] + 2) + E.b[2] * tb * (E.r[1] + 2) + E.n[2] * tn * (E.r[2] + 2));
      nOut[0] += E.n[0];
      nOut[1] += E.n[1];
      nOut[2] += E.n[2];
      p[0] = tx;
      p[1] = ty;
      p[2] = tz;
    }
  }
  // Cowl turns: elliptical tubes round the neck (a little larger than the cloth for its bunching).
  // (tuck: the under-layer at the nape goes down inside the collar, as long hair does.)
  for (const C of COWL) {
    if (tuck) break;
    const fx = p[0];
    const ff = p[2] - COWL_F0;
    const a = Math.atan2(fx, ff);
    const fr = 0.5 + 0.5 * Math.cos(a);
    const R = Math.hypot(Math.sin(a) * (C.rx + C.rxf * fr), Math.cos(a) * (C.rf + C.rff * fr));
    const cy = C.y - C.drop * fr;
    const rr = Math.hypot(fx, ff) - R;
    const dy = p[1] - cy;
    // (Round 7: the cloth itself with 1 mm to spare; the old wide margin held the ends out and up.)
    const h = C.h * (1 + 0.25 * fr) + 1;
    const w = C.w + 1;
    const q = (rr / w) ** 2 + (dy / h) ** 2;
    if (q < 1) {
      collide.cowl = true;
      const k = 1 / Math.sqrt(Math.max(q, 1e-6));
      // Over the top of the tube or out past it, never inside toward the neck.
      let nr = (rr / w) * k;
      let ny = (dy / h) * k;
      if (nr < 0 && ny < 0.5) {
        nr = 0.3;
        ny = Math.sqrt(1 - 0.09);
      }
      const nrr = R + nr * w;
      const ux = Math.sin(a);
      const uf = Math.cos(a);
      const r0 = Math.hypot(fx, ff) || 1;
      p[0] = (fx / r0) * nrr;
      p[2] = COWL_F0 + (ff / r0) * nrr;
      p[1] = cy + ny * h;
      nOut[0] += ux * Math.max(0, nr);
      nOut[1] += ny;
      nOut[2] += uf * Math.max(0, nr);
    }
  }
  // Shoulders: the yoke line from (98, -100) falling 0.44 per mm outward.
  const ax = Math.abs(p[0]);
  if (ax > 88 && p[2] > -110 && p[2] < 100) {
    const top = -100 - 0.44 * (ax - 98) + 4;
    if (p[1] < top) {
      p[1] = top;
      nOut[1] += 1;
    }
  }
  const nl = Math.hypot(nOut[0], nOut[1], nOut[2]);
  if (nl > 0) {
    nOut[0] /= nl;
    nOut[1] /= nl;
    nOut[2] /= nl;
  }
  return nl > 0;
}

// --- Style fields ------------------------------------------------------------------------------
/** Region weights at a scalp point: front (top front), side, back. */
function regions(p) {
  const th = Math.abs(Math.atan2(p[0], p[2]));
  const front = sstep(1.05, 0.45, th) * sstep(30, 62, p[1]);
  const top = sstep(78, 104, p[1]);
  const back = sstep(1.9, 2.6, th) * (1 - top);
  const side = Math.max(0, 1 - front - top - back);
  return { th, front, top, side, back };
}

/** Volume above the scalp (mm) for the outer layer at a point (spec 4.1). */
export function volumeAt(p) {
  const R = regions(p);
  // (Low along the part, rising away from it into one smooth dome: no row of tufts at the part.)
  // (Round 9: the skull's own top lies on the larger side, so the hair is higher on the smaller one:
  // both sides meet at the part in one arc with a shallow dip.)
  const pq = p[0] - partX(p[2]);
  const pd = pq > 0 ? 0.5 + 0.42 * sstep(-4, 54, pq) : 0.52 + 0.56 * sstep(-4, 46, -pq); // (round 11: a shallow dip)
  // (Front and top share the space where they overlap; summed they stood 45 mm over the forehead.)
  const sum = Math.max(1, R.front + R.top);
  return ((22 * R.front + 23 * R.top) / sum) * pd + (20 + 10 * sstep(0.9, 1.45, R.th)) * R.side + 28 * R.back;
}

/** Phase of the broad waves on top by depth f: crests at the same distance back from the hairline. */
const topPhase = (f) => (-2 * Math.PI * (92 - f)) / 72;
/**
 * The hair's outer surface over the skull (round 8): its height above the scalp at p, one smooth
 * dome that rises out of the front hairline, with the broad waves as a shallow relief. Every lock on
 * top runs within a few millimetres under it, so the crown's outline is one line from any side
 * (locks at their own heights, seen end on, were a row of square steps).
 */
export function hairHeight(p) {
  const R = regions(p);
  const tw = Math.min(1, R.front + R.top);
  const ld = p[1] - rootLineY(Math.atan2(p[0], p[2]));
  const rise = lerp(1, 0.3 + 0.7 * sstep(-6, 38, ld), R.front);
  // (Round 11: lower round the whorl; the locks that leave it backwards stood up as a tuft from the front.)
  const wl = 1 - 0.22 * tw * sstep(44, 10, Math.hypot(p[0] - WHORL[0] - 4, p[2] - WHORL[2] + 12));
  return volumeAt(p) * rise * wl + 1.6 * tw * sstep(14, 50, Math.abs(p[0] - partX(p[2]))) * Math.cos(topPhase(p[2]) + 0.012 * p[0]);
}

/**
 * How far a lock has come up into its layer after l mm from its root (round 9): it leaves the scalp
 * under the locks that come from farther up and reaches the surface only past them, so no lock's
 * start lies open on the crown or the back. Where the hair comes from (src 0..1: the front line, the
 * part, the whorl) there is nothing above to cover it.
 */
export function riseAt(l, src = 0) {
  return lerp(0.3 * sstep(0, 26, l) + 0.7 * sstep(18, 105, l), sstep(0, 30, l), src);
}
/** Is a root one of the first, with no hair above it (0..1)? */
export function sourceAt(p, front) {
  const d = p[2] > WHORL[2] ? Math.abs(p[0] - partX(p[2])) : Math.hypot(p[0] - WHORL[0], (p[2] - WHORL[2]) * 1.15);
  return Math.max(front, sstep(38, 14, d) * sstep(60, 80, p[1]));
}

const refR = new Map();
/** Skull radius from the hair axis (0, f -8) at the temple line, by azimuth (the hull's reference). */
function skullRef(a) {
  const k = Math.round(a * 40);
  let r = refR.get(k);
  if (r === undefined) {
    r = shootInward(0, 8, -8, Math.sin(k / 40), 0, Math.cos(k / 40), 220);
    refR.set(k, r);
  }
  return r;
}
/**
 * The hanging hair's hull (round 7): its distance from the hair axis at height y for a strand in
 * layer u (0 inner, 1 outer). Widest beside the ears and the cheekbones, coming in again toward
 * the jaw and the nape, so the outline is round and full instead of a bell flaring over the collar.
 */
export function hullR(a, y, u) {
  const t = sstep(-15, -100, y);
  return skullRef(a) * (1 - 0.04 * t) + (6 + 27 * u) * (1 - 0.3 * t) * (0.55 + 0.45 * sstep(0.85, 1.45, Math.abs(a)));
}

/**
 * The big waves in the mass of the hanging hair (round 8): how far (mm) a bunch swings out from the
 * hull at azimuth a and height y. Neighbouring locks share it, so the outline itself is wavy, also
 * from the game camera, where single curls are smaller than a pixel.
 */
export function massWave(a, y) {
  return (4 + 3.5 * sstep(0, -70, y)) * sstep(66, 24, y) * sstep(0.8, 1.3, Math.abs(a)) * Math.cos((2 * Math.PI * y) / 66 + 2.4 * Math.sin(2.3 * a + 0.7) + 1.1 * Math.sin(5.1 * a));
}

/** How far (mm) a point lies under the hair's outer surface: over the skull, and where it hangs. */
export function depthUnder(p) {
  const w = sstep(46, 14, p[1]);
  const top = w < 1 ? hairHeight(p) - headSdf(p[0], p[1], p[2]) : 0;
  if (w === 0) return top;
  const a = Math.atan2(p[0], p[2] + 8);
  return lerp(top, hullR(a, p[1], 0.92) + massWave(a, p[1]) - Math.hypot(p[0], p[2] + 8), w);
}

/** Preferred strand direction (unit, tangent to the scalp normal n) at point p. */
export function flowDir(p, n, out) {
  const R = regions(p);
  const ps = p[0] > partX(p[2]) ? 1 : -1;
  // Height over the hairline: the first centimetre grows up out of it, then the sweep takes over.
  const ld = p[1] - rootLineY(Math.atan2(p[0], p[2]));
  // Top and front: up and back off the forehead, away from the part.
  // The larger side sweeps across toward his right, the smaller one to his left.
  // Left of the part the hair falls sideways over the left temple (and covers it from behind).
  // Round 3 fix: both sides go up and BACK off the forehead (no comb-over, no bare temple on his
  // left); the larger side drifts toward his right, the smaller toward his left.
  const tx = (ps > 0 ? 0.62 : -0.72) * (1 + 0.75 * R.front * sstep(2, 24, ld)) * (1 - 0.45 * R.front * sstep(16, 0, ld));
  const tf = (ps > 0 ? -0.9 : -0.8) * (1 - 0.25 * R.front);
  out[0] = tx * (R.front + R.top) * (1 - 0.3 * R.top);
  out[1] = 1.1 * R.front * sstep(20, 0, ld);
  out[2] = tf * (R.front + R.top) - 0.3 * R.top;
  // Sides: down, and back except at the temples, where the hair falls a little forward and
  // frames the face.
  out[0] += 0.12 * Math.sign(p[0]) * R.side;
  out[1] += -1 * R.side;
  // (Round 7: one gentle turn from the temples back, so the hair does not part over the ear.)
  // (Merge: from the temples the hair sweeps back toward the ear before it falls.)
  out[2] += (-0.55 * sstep(-30, 25, p[1]) * sstep(2.0, 1.1, R.th) - 0.16 * sstep(0.9, 2.0, R.th)) * R.side;
  // Back: down, a little out from the middle.
  out[0] += 0.06 * Math.sign(p[0]) * R.back;
  out[1] += -1 * R.back;
  out[2] += -0.12 * R.back;
  // The whorl: away from it near the crown.
  const wx = p[0] - WHORL[0];
  const wy = p[1] - WHORL[1];
  const wf = p[2] - WHORL[2];
  const wd = Math.hypot(wx, wy, wf);
  // Only behind and beside the whorl (in front of it the sweep wins).
  const ww = sstep(45, 12, wd) * sstep(WHORL[2] + 25, WHORL[2] - 5, p[2]);
  if (ww > 0) {
    const l = wd || 1;
    // A slight clockwise swirl round the whorl.
    out[0] += ww * 0.8 * (wx / l + 0.5 * (wf / l));
    out[1] += ww * 0.8 * (wy / l);
    out[2] += ww * 0.8 * (wf / l - 0.5 * (wx / l));
  }
  const d = dot(out, n);
  out[0] -= n[0] * d;
  out[1] -= n[1] * d;
  out[2] -= n[2] * d;
  return norm(out);
}

// --- Guides ----------------------------------------------------------------------------------
// Round 3 fix: fewer, thicker locks (each drawn as a body plus strands, headHair.js).
export const GROOM = { guides: 92, always: 24, steps: 40, seed: 9001 };

/**
 * Scalp roots for the guides: Poisson-like samples inside the root mask, denser along the front
 * hairline and the part.
 */
export function sampleRoots(count = GROOM.guides, seed = GROOM.seed) {
  const rnd = rng(seed);
  const roots = [];
  const O = [0, 20, -8];
  let rmin = 17;
  let tries = 0;
  while (roots.length < count && rmin > 4) {
    tries++;
    if (tries > 4000) {
      tries = 0;
      rmin *= 0.93;
    }
    const u = rnd() * 2 - 1;
    const ph = rnd() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    const dx = r * Math.cos(ph);
    const dy = u;
    const df = r * Math.sin(ph);
    if (dy < -0.8) continue;
    const t = shootInward(O[0], O[1], O[2], dx, dy, df, 220);
    if (t < 0) continue;
    const p = [O[0] + dx * t, O[1] + dy * t, O[2] + df * t];
    const m = hairRootMask(p[0], p[1], p[2]);
    if (m < 0.5) continue;
    // Denser at the front hairline and along the part.
    const th = Math.atan2(p[0], p[2]);
    const nearLine = sstep(14, 0, p[1] - rootLineY(th)) * sstep(1.2, 0.6, Math.abs(th));
    const nearPart = sstep(10, 2, Math.abs(p[0] - partX(p[2]))) * sstep(-50, -30, p[2]) * sstep(70, 95, p[1]);
    const nearFront = sstep(0.2, 0.9, Math.cos(th)) * sstep(60, 80, p[1]);
    // (Round 7: and round the whorl, where the locks fan out and the scalp would show.)
    const nearWhorl = sstep(48, 14, Math.hypot(p[0] - WHORL[0], p[1] - WHORL[1], p[2] - WHORL[2]));
    const rr = rmin * (1 - 0.35 * Math.max(nearLine, nearPart, nearWhorl)) * (1 - 0.27 * nearFront);
    let ok = true;
    for (const q of roots) {
      if ((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 < rr * rr) {
        ok = false;
        break;
      }
    }
    if (ok) roots.push(p);
  }
  return roots;
}

/** Move p to `inset` mm under the hair's outer surface (up: 0 on the scalp, 1 there), flicked out by `flick`. */
function hang(p, inset, up, flick) {
  for (let it = 0; it < 8; it++) {
    const w = sstep(46, 14, p[1]);
    const h = headSdf(p[0], p[1], p[2]);
    let m = depthUnder(p) - inset;
    if (up < 1) m = Math.min(m, lerp(3.4, h + m, up) - h);
    m = Math.max(-14, Math.min(14, m + flick)) * 0.7;
    if (w < 1) {
      headGrad(p[0], p[1], p[2], tmpG);
      for (let j = 0; j < 3; j++) p[j] += tmpG[j] * m * (1 - w);
    }
    if (w > 0) {
      const rl = Math.hypot(p[0], p[2] + 8) || 1;
      p[0] += (p[0] / rl) * m * w;
      p[2] += ((p[2] + 8) / rl) * m * w;
    }
  }
}

/**
 * The curtains (round 11): most of what is seen from the front. Narrow locks start on and just across the
 * part, one close behind the other, rise off it into the volume, roll over the top to their own side and
 * fall beside the forehead, over the temples and the ears, in three depths and several lengths, their
 * ends turned out. Neighbours share the big wave, a little later from the front to the back.
 */
export const CURTAINS = { perSide: 46 };
function curtainPaths(rnd) {
  const out = [];
  for (const side of [1, -1]) {
    // (Two more on his right, where the last curtains and the whorl's locks part.)
    for (let i = 0; i < CURTAINS.perSide + (side > 0 ? 2 : 0); i++) {
      // Closer together at the front; u 0 there, 1 at the whorl.
      const last = i - CURTAINS.perSide + 1; // 1, 2: the extra ones
      const u = Math.min(1, Math.pow((i + 0.2 + 0.6 * rnd()) / CURTAINS.perSide, 1.12));
      const f = lerp(77, WHORL[2] - 1, u);
      // Rooted within a few millimetres of the part, some across it: the part is a soft, uneven line.
      const x = partX(f) + side * (lerp(-lerp(7, 16, sstep(0.4, 0.8, u)), 3, rnd()) + 1.5 * Math.sin(f * 0.21));
      const t = shootInward(x, 0, f, 0, 1, 0, 200);
      if (t < 0 || hairRootMask(x, t, f) < 0.4) continue;
      const lay = i % 3; // 0 outermost
      // (Every sixth is a thin loose one on top that runs across its neighbours.)
      const fine = i % 6 === 3;
      const inset = fine ? 0.2 : [0.8, 3.2, 6][lay] + 2.4 * rnd();
      const front = sstep(0.3, 0, u);
      // The lengths: face-framing locks to the cheekbone and the jaw, longer toward the nape.
      const short = front > 0.2 && i % 4 === 1;
      const tip = short ? lerp(-14, -44, rnd()) : lerp(lerp(-58, -84, rnd()), lerp(-72, -108, rnd()), u);
      const jit = (rnd() - 0.5) * (fine ? 0.5 : 0.24) * (1 - 0.7 * u) + (last > 0 ? 0.1 * last : 0);
      // (On his right the way back to the whorl's own locks is longer.)
      const az = (a0, a1) => side * (lerp(a0, a1, u) + (side > 0 ? 0.2 * u ** 3 : 0) + jit);
      const path = [];
      for (const [a, y] of [
        [az(0.5, 2.2), lerp(83, 97, u)],
        [az(0.78, 2.26), lerp(66, 78, u)],
        [az(0.98, 2.3), lerp(42, 50, u)],
        [az(1.1, 2.32), 14],
        [az(1.17, 2.34), -14],
        [az(1.27, 2.36), -40],
        [az(1.36, 2.38), -66],
        [az(1.42, 2.4), -92],
        [az(1.46, 2.42), -114],
      ]) {
        const yy = Math.max(y, tip);
        let rr = 80;
        for (let it = 0; it < 24; it++) rr += Math.max(-12, Math.min(12, depthUnder([Math.sin(a) * rr, yy, -8 + Math.cos(a) * rr]) - inset)) * 0.6;
        path.push([Math.sin(a) * rr, yy, -8 + Math.cos(a) * rr]);
        if (y <= tip) break;
      }
      out.push({
        r: [x, t, f],
        fwd: false,
        line: false,
        path,
        curtain: {
          inset,
          side,
          u,
          fine,
          w: (fine ? 0.34 : lerp(0.5, 1.05, rnd() ** 1.4)) * (short ? 0.8 : 1),
          flick: lerp(4, 10, rnd()) * (lay === 2 ? 0.5 : 1),
          amp: lerp(8.5, 12, rnd()),
          lam: lerp(62, 80, rnd()),
          phase: side * 0.3 + f * 0.024 + (rnd() - 0.5) * 0.7,
          tier: fine ? 0 : lay === 0 || (u > 0.72 && lay === 1) ? 2 : lay === 1 || u > 0.85 ? 1 : 0,
        },
      });
    }
  }
  // Under them, locks that grow from just inside the front hairline and join the sweep: the hair starts at
  // the forehead, there is no dark hollow between the hairline and the curtains.
  for (const [side, a0] of [[1, -0.14], [1, 0.02], [1, 0.18], [1, 0.34], [1, 0.5], [-1, 0.36], [-1, 0.5], [-1, 0.64]]) {
    const th = side * a0;
    const y = rootLineY(th) + 9 + 5 * rnd();
    let r = null;
    for (let el = -0.2; el < 1.4 && !r; el += 0.01) {
      const d = [Math.cos(el) * Math.sin(th), Math.sin(el), Math.cos(el) * Math.cos(th)];
      const t = shootInward(0, 20, -8, d[0], d[1], d[2], 220);
      if (t > 0 && 20 + d[1] * t >= y) r = [d[0] * t, 20 + d[1] * t, -8 + d[2] * t];
    }
    if (!r) continue;
    const inset = 2.5 + 2 * rnd();
    const tip = lerp(-20, -62, rnd());
    const path = [];
    for (const [a, yy] of [[lerp(a0, 0.86, 0.5), 74], [0.88, 60], [1.02, 40], [1.12, 14], [1.18, -14], [1.27, -40], [1.36, -66]]) {
      const A = side * (a + 0.05 * (rnd() - 0.5));
      const h = Math.max(yy, tip);
      let rr = 80;
      for (let it = 0; it < 24; it++) rr += Math.max(-12, Math.min(12, depthUnder([Math.sin(A) * rr, h, -8 + Math.cos(A) * rr]) - inset)) * 0.6;
      path.push([Math.sin(A) * rr, h, -8 + Math.cos(A) * rr]);
      if (yy <= tip) break;
    }
    out.push({ r, fwd: false, line: false, path, curtain: { inset, side, u: 0, under: true, w: 0.6, flick: 5, amp: 7.5, lam: 70, phase: side * 0.3 + r[2] * 0.024, tier: 1 } });
  }
  return out;
}

/**
 * Build the guides: centreline (steps + 1 points), tangents, outward normals, curled path.
 * @returns {Array<{ root: number[], pts: Float32Array, nrm: Float32Array, len: number, vol: number, phase: number, hand: number, region: object, fwd: boolean }>}
 */
export function buildGuides(opts = {}) {
  const count = opts.count ?? GROOM.guides;
  const K = opts.steps ?? GROOM.steps;
  const rnd = rng((opts.seed ?? GROOM.seed) + 17);
  const roots = sampleRoots(count, opts.seed ?? GROOM.seed);
  // A few loose locks break forward out of the sweep (round 7): one from the part over the
  // forehead, a finer one beside it, and one at each temple that frames the face.
  // (Round 11: led along paths, so that the main one falls as one soft S over the brow on his right.)
  const fwdRoots = [
    { x: -9, y: 83, side: 1, w: 1.2, path: [[6, 83, 8], [18, 74, 10], [28, 60, 11], [33, 46, 9], [32, 35, 7], [35, 27, 6]] },
    { x: 2, y: 80, side: 1, w: 0.7, path: [[14, 80, 8], [27, 69, 10], [37, 54, 9], [41, 41, 6], [40, 31, 5], [46, 23, 5]] },
    { x: -26, y: 77, side: -1, w: 0.5, path: [[-36, 75, 8], [-49, 64, 8], [-57, 51, 6], [-59, 38, 4], [-58, 28, 5]] },
  ].map((o) => {
    const O = [o.x, o.y - 40, 20];
    const dir = norm([0, 0.8, 1]);
    const t = shootInward(O[0], O[1], O[2], dir[0], dir[1], dir[2], 200);
    return { ...o, r: [O[0] + dir[0] * t, O[1] + dir[1] * t, O[2] + dir[2] * t] };
  });
  const guides = [];
  const n = [0, 0, 0];
  const fl = [0, 0, 0];
  const cn = [0, 0, 0];
  // Hairline fill: short strands every few millimetres just inside the front hairline and the
  // temples, lying back on the scalp (the hairline reads as hair, not as the edge of a cap).
  const lineRoots = [];
  const innerRoots = [];
  {
    const O = [0, 20, -8];
    // Baby hairs (a dense first row, short and fine) and rows lying back into the hair. Round 4
    // fix: the second and third rows run on round the sideburn, over and behind the ear (no bare
    // skin there); two rows of inner locks (sides and back) fill the volume over the ears.
    for (const [rowOff, rowGap, thMin, thMax, inner] of [
      [1.5, 2.6, 0, 1.08, false],
      // Round 5: wisps at the temples and the sideburns (the side hair's front edge feathered).
      [3.5, 4, 0.86, 1.3, false],
      [6, 4.2, 0, 2.5, false],
      [12, 6, 0, 2.5, false],
      [20, 11, 0.5, 2.9, true],
      [36, 12, 0.8, 2.9, true],
      // Round 7: and one behind the ears (no neck between the side hair and the back).
      [10, 9, 1.3, 2.4, true],
      // Round 5: an under-layer along the nape and behind the ears (no neck showing through).
      [4, 13, 1.5, 3.1, true],
    ]) {
    let last = null;
    for (let th = -thMax; th <= thMax; th += 0.01) {
      if (Math.abs(th) < thMin) continue;
      const want = rootLineY(th) + rowOff;
      let lo = -0.6;
      let hi = 1.45;
      let p = null;
      for (let it = 0; it < 18; it++) {
        const el = (lo + hi) / 2;
        const dx = Math.cos(el) * Math.sin(th);
        const dy = Math.sin(el);
        const df = Math.cos(el) * Math.cos(th);
        const t = shootInward(O[0], O[1], O[2], dx, dy, df, 220);
        if (t < 0) break;
        p = [O[0] + dx * t, O[1] + dy * t, O[2] + df * t];
        if (p[1] < want) lo = el;
        else hi = el;
      }
      if (!p) continue;
      // (The search runs by the direction's azimuth; the hit's own may sit past a step of the line.)
      if (hairRootMask(p[0], p[1], p[2]) < (inner ? 0.5 : 0.25)) continue;
      if (last && Math.hypot(p[0] - last[0], p[1] - last[1], p[2] - last[2]) < rowGap) continue;
      if (inner) innerRoots.push(p);
      else lineRoots.push(p);
      last = p;
    }
    }
  }
  // Round the back of the whorl and the end of the part (round 9): the flow leaves that place on every
  // side, so without its own locks the solid inner mass lay open there. Drawn at every level.
  const whorlRoots = [];
  for (const [r, n0, a0] of [[8, 5, 2.1], [21, 7, 2.1]]) {
    for (let i = 0; i < n0; i++) {
      const a = lerp(-a0, a0, (i + (r === 19 ? 0.2 : 0.5)) / n0);
      const x = WHORL[0] + r * Math.sin(a);
      const f = WHORL[2] - r * Math.cos(a) * 0.9;
      const t = shootInward(x, 0, f, 0, 1, 0, 200);
      if (t > 0) whorlRoots.push([x, t, f]);
    }
  }
  // And down both sides of the part, so the hair on either side starts from it in one row.
  for (const side of [1, -1]) {
    for (let f = 74 - (side > 0 ? 0 : 5); f > WHORL[2] + 8; f -= 11.5) {
      const x = partX(f) + side * (5 + 2.5 * rnd());
      const t = shootInward(x, 0, f, 0, 1, 0, 200);
      if (t > 0 && hairRootMask(x, t, f) > 0.5) whorlRoots.push([x, t, f]);
    }
  }
  // Locks in front of each ear (round 8): from the temple down over it, facing forward, so that from
  // the front the ear is under the hair (cut across by the side hair it showed as a pale spike).
  const earRoots = [];
  for (const side of [1, -1]) {
    for (const [y, f, path] of [
      [26, 24, [[73, 4, 23], [75, -16, 19], [77, -36, 13], [79, -56, 5], [84, -76, -3]]],
      [14, 21, [[70, -4, 21], [71, -20, 18], [70, -38, 15], [73, -56, 6], [79, -72, -2]]],
      [34, 27, [[79, 14, 23], [86, -8, 15], [89, -30, 8], [89, -52, 2], [93, -84, -8]]],
    ]) {
      const t = shootInward(0, y, f, side, 0, 0, 200);
      if (t < 0) continue;
      const jig = side > 0 ? 0 : 2.5;
      earRoots.push({ r: [side * t, y, f], path: path.map((q) => [side * q[0], q[1] - jig, q[2] - 0.4 * jig]) });
    }
  }
  // Over the middle of the back (round 9): the flow parts behind the whorl, so these are led straight
  // from it down the outer surface, side by side.
  const overRoots = [];
  for (const [i, da] of [-0.42, -0.2, 0.02, 0.24, 0.46, 0.13].entries()) {
    const x = WHORL[0] + 9 * Math.sin(da * 2.2);
    const f = WHORL[2] + 4 - 5 * Math.cos(da * 2.2);
    const t = shootInward(x, 0, f, 0, 1, 0, 200);
    const path = [];
    for (const y of [107, 98, 82, 62, 38, 12, -16, -44, -70, -88 - 6 * (i % 3)]) {
      // (Round the same axis as the hull, a little apart lower down.)
      const a = Math.PI + da * lerp(0.62, 1, sstep(100, 40, y)) + 0.06;
      let rr = 70;
      const inset = y > 100 ? 5 : i === 5 ? 7 : 2.5 + (i % 2) * 1.5; // (the sixth lies behind, where the middle ones part)
      for (let it = 0; it < 24; it++) rr += Math.max(-12, Math.min(12, depthUnder([Math.sin(a) * rr, y, -8 + Math.cos(a) * rr]) - inset)) * 0.6;
      path.push([Math.sin(a) * rr, y, -8 + Math.cos(a) * rr]);
    }
    if (t > 0) overRoots.push({ r: [x, t, f], path });
  }
  const curtains = curtainPaths(rng((opts.seed ?? GROOM.seed) + 71));
  const all = roots
    // (Round 11: the front and the top belong to the curtains; the field-grown locks keep the back and the sides.)
    .filter((r) => !(r[2] > (Math.abs(r[0] - WHORL[0]) < 22 ? -36 : -20) && r[1] > 26))
    .map((r) => ({ r, fwd: false, line: false }))
    .concat(whorlRoots.filter((r) => r[2] < -26).map((r) => ({ r, fwd: false, line: false, keep: true })))
    .concat(innerRoots.map((r) => ({ r, fwd: false, line: false, inner: true })))
    .concat(earRoots.map((o) => ({ r: o.r, fwd: false, line: false, path: o.path })))
    .concat(overRoots.slice(0, 5).map((o) => ({ r: o.r, fwd: false, line: false, path: o.path, over: true, keep: true })))
    .concat(fwdRoots.map((o) => ({ r: o.r, fwd: o, line: false, path: o.path.map(([x, y, h]) => {
      // (Each point h mm off the skin.)
      const f = shootInward(x, y, 0, 0, 0, 1, 200);
      const q = [x, y, f];
      headGrad(x, y, f, n);
      for (let j = 0; j < 3; j++) q[j] += n[j] * h;
      return q;
    }) })))
    .concat(lineRoots.map((r) => ({ r, fwd: false, line: true, part: false })))
    .concat(curtains);
  const grow = ({ r: root, fwd, line, part, inner, path, keep, open, over, curtain }) => {
    const R = regions(root);
    const topW = Math.min(1, R.front + R.top);
    const src = inner || path || open ? 1 : sourceAt(root, R.front);
    // The strand's layer in the volume (round 7): outer locks fill the upper half of it at their
    // own height, inner locks lie close over the scalp and the ears.
    const layer = inner ? 0.12 + 0.22 * rnd() : lerp(0.42, 0.84, topW) + lerp(0.58, 0.16, topW) * Math.sqrt(rnd()); // (merge: even on top, so the crest by the part is smooth)
    const vol = volumeAt(root) * layer;
    headGrad(root[0], root[1], root[2], n);
    // Length: a lock runs until it reaches its own tip height (jaw at the sides, nape behind) or
    // its cut length; the top is long enough to lie over the crown into the back.
    let len;
    let tipY = -400;
    if (fwd) len = fwd.len;
    else if (part) len = 62 + 26 * rnd();
    else if (line) len = lerp(12, 46, sstep(1, 12, root[1] - rootLineY(Math.atan2(root[0], root[2])))) * (0.8 + 0.4 * rnd());
    else {
      // (Round 8: the top runs on over the crown and down the side in one piece, to a tip among the
      // ends; cut at 150 to 205 mm its tips lay on the crown like shingles.)
      len = lerp(330, 230, 1 - topW);
      tipY = lerp(lerp(-60, -112, rnd()), lerp(-78, -132, rnd()), sstep(1.6, 2.4, R.th)) /* (round 10: the ends at more different heights) */;
      if (inner) tipY = lerp(-64, -94, rnd());
    }
    const p = [root[0], root[1], root[2]];
    const d = [0, 0, 0];
    if (fwd) {
      // Up and out off the hairline, then over onto the forehead.
      for (let k = 0; k < 3; k++) d[k] = 0.35 * n[k];
      d[0] += 0.5 * fwd.side;
      d[1] += 0.2;
      d[2] += 0.6;
      norm(d);
    } else {
      flowDir(p, n, fl);
      if (line && !part && R.front > 0.1) {
        // The hairline's first rows grow up out of it (never lying along the line as a bar).
        for (let j = 0; j < 3; j++) fl[j] *= 0.55;
        fl[1] += 0.8 * R.front;
        const dn = dot(fl, n);
        for (let j = 0; j < 3; j++) fl[j] -= n[j] * dn;
        norm(fl);
      }
      // Root lift: the fringe sweeps up off the forehead, the sides stand off the skull.
      const lift = line ? (part ? 0.24 : 0.24) : inner ? 0.12 : ((0.34 * R.front + 0.24 * R.top) * (0.1 + 0.6 * sstep(2, 40, Math.abs(root[0] - partX(root[2])))) + 0.42 * R.side + 0.34 * R.back) * (0.8 + 0.4 * rnd());
      for (let k = 0; k < 3; k++) d[k] = fl[k] * Math.cos(lift) + n[k] * Math.sin(lift);
      norm(d);
    }
    const jitter = (rnd() - 0.5) * 0.5;
    // Integrated in even steps, then resampled to the guide's K steps.
    const DS = line ? 3 : 5;
    const fine = [p[0], p[1], p[2], n[0], n[1], n[2]];
    const q0 = [0, 0, 0];
    const nMax = path ? 0 : Math.max(4, Math.round(len / DS));
    if (path) {
      const c = [root, ...path];
      for (let i = 0; i < c.length - 1; i++) {
        const nq = curtain && i === 0 ? 14 : 5;
        for (let q = 1; q <= nq; q++) {
          const [a, b, e, g] = [c[Math.max(0, i - 1)], c[i], c[i + 1], c[Math.min(c.length - 1, i + 2)]];
          const t = q / nq;
          for (let j = 0; j < 3; j++) fine.push(0.5 * (2 * b[j] + (e[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * e[j] - g[j]) * t * t + (3 * b[j] - a[j] - 3 * e[j] + g[j]) * t * t * t));
          if (over || curtain || fwd) {
            headGrad(...fine.slice(-3), n);
            fine.push(n[0], n[1], n[2]);
            continue;
          }
          // It faces forward and out.
          const w = sstep(0, 1.4, i + t);
          const m = norm([lerp(n[0], Math.sign(root[0]) * 0.4, w), lerp(n[1], 0, w), lerp(n[2], 0.92, w)]);
          fine.push(m[0], m[1], m[2]);
        }
      }
    }
    for (let k = 1; k <= nMax; k++) {
      const l = k * DS;
      const s = k / nMax;
      // Gravity grows along the strand; the front holds up longer (the sweep).
      let g = fwd ? 0.5 * sstep(0.1, 0.5, s) : lerp(0.02, 0.5, s * s) * (1 - 0.45 * R.front * (1 - s));
      d[1] -= g * (DS / 5);
      headGrad(p[0], p[1], p[2], n);
      if (!fwd) {
        // Follow the flow field: strongly near the root, then as far as the skull carries it.
        flowDir(p, n, fl);
        const pull = 0.3 * (1 - s) * (1 - s) + 0.1;
        for (let j = 0; j < 3; j++) d[j] += (fl[j] - d[j]) * pull;
      } else if (s > 0.2) {
        d[0] += 0.05 * fwd.side;
        d[2] += 0.05;
      }
      // A little sideways wander per strand.
      cross(n, d, fl);
      for (let j = 0; j < 3; j++) d[j] += fl[j] * jitter * 0.06;
      norm(d);
      q0[0] = p[0];
      q0[1] = p[1];
      q0[2] = p[2];
      for (let j = 0; j < 3; j++) p[j] += d[j] * DS;
      if (!fwd && !line) {
        // Height control (round 7): over the skull the lock settles at its layer of the volume
        // (no loops standing off the crown, no bare scalp under them); below it, on the hull.
        const wH = sstep(16, -14, p[1]);
        if (wH < 1) {
          const h = headSdf(p[0], p[1], p[2]);
          const want = 2 + hairHeight(p) * layer * riseAt(l, src);
          const m = (want - h) * 0.4 * (1 - wH);
          for (let j = 0; j < 3; j++) p[j] += n[j] * m;
        }
        if (wH > 0) {
          const rx = p[0];
          const rf = p[2] + 8;
          const rl = Math.hypot(rx, rf) || 1;
          const m = (hullR(Math.atan2(rx, rf), p[1], layer * lerp(0.2, 1, riseAt(l))) - rl) * 0.22 * wH;
          p[0] += (rx / rl) * m;
          p[2] += (rf / rl) * m;
        }
      }
      if (line) {
        // (Merge: the short rows lie down; their ends stood up as a row of tufts by the part.)
        const over = headSdf(p[0], p[1], p[2]) - (part ? 9 : 7);
        if (over > 0) for (let j = 0; j < 3; j++) p[j] -= n[j] * over * 0.6;
      }
      const minH = line ? 1.5 + 3 * sstep(0, 0.6, s) : fwd ? 3 + 3 * sstep(0, 0.2, s) * (1 - sstep(0.4, 0.9, s)) : 1.5 + 3 * sstep(0, 0.3, s);
      if (fwd) {
        // A loose lock lies over the forehead (4 to 7 mm off it), it does not arch out past it.
        const h = headSdf(p[0], p[1], p[2]);
        const m = (lerp(7, 4, s) - h) * 0.8;
        if (m < 0) for (let j = 0; j < 3; j++) p[j] += n[j] * m;
      }
      collide(p, minH, cn, inner);
      // Round 7: a lock ends where it meets the collar (its curl sits on the cloth) instead of
      // running out flat along it, which gave the hair a straight lower edge and flared ends.
      if (collide.cowl && !line && !fwd && k > 8) {
        fine.length -= 6;
        break;
      }
      // The direction follows what the lock really did.
      for (let j = 0; j < 3; j++) d[j] = 0.45 * d[j] + (0.55 * (p[j] - q0[j])) / DS;
      norm(d);
      headGrad(p[0], p[1], p[2], n);
      fine.push(p[0], p[1], p[2], n[0], n[1], n[2]);
      if (p[1] < tipY && k > 4) break;
    }
    const nF = fine.length / 6 - 1;
    // Round the path (round 7): hair bends in long arcs. Relaxing it takes out the corners where
    // the root lift, the flow and the volume limit hand over (a sharp loop at the forehead).
    if (!line && !path) {
      const passes = fwd ? 6 : 16;
      for (let ps = 0; ps < passes; ps++) {
        for (let j = 0; j < 3; j++) {
          let prev = fine[j];
          for (let k = 1; k < nF; k++) {
            const c = fine[k * 6 + j];
            fine[k * 6 + j] = 0.5 * c + 0.25 * (prev + fine[k * 6 + 6 + j]);
            prev = c;
          }
        }
      }
      for (let k = 1; k <= nF; k++) {
        for (let j = 0; j < 3; j++) p[j] = fine[k * 6 + j];
        // Back to its own depth under the outer surface (the relaxing cut the corners of the dome).
        const wT = fwd ? 0 : sstep(20, 60, p[1]);
        if (wT > 0) {
          headGrad(p[0], p[1], p[2], n);
          const m = (2 + hairHeight(p) * layer * riseAt(k * DS, src) - headSdf(p[0], p[1], p[2])) * 0.85 * wT;
          for (let j = 0; j < 3; j++) p[j] += n[j] * m;
        }
        if (!fwd && p[1] < 46) {
          const rl = Math.hypot(p[0], p[2] + 8) || 1;
          const m = massWave(Math.atan2(p[0], p[2] + 8), p[1]) * (0.35 + 0.65 * layer);
          p[0] += (p[0] / rl) * m;
          p[2] += ((p[2] + 8) / rl) * m;
        }
        collide(p, 1.5 + 3 * sstep(0, 0.3, k / nF), cn, true);
        for (let j = 0; j < 3; j++) fine[k * 6 + j] = p[j];
      }
    }
    if (path) {
      let run = 0;
      const was = [...root];
      for (let k = 1; k <= nF; k++) {
        for (let j = 0; j < 3; j++) p[j] = fine[k * 6 + j];
        run += Math.hypot(p[0] - was[0], p[1] - was[1], p[2] - was[2]);
        for (let j = 0; j < 3; j++) was[j] = p[j];
        // (Round 13: over the crest all at nearly one depth. Each at its own, they made a row of steps against the sky.)
        if (curtain) hang(p, lerp(curtain.inset, 1.8 * (1 - sstep(0.35, 0.7, curtain.u)) + 0.1 * curtain.inset, sstep(30, 88, p[1])), sstep(-12, 48, run), curtain.flick * sstep(0.76, 1, k / nF) ** 2);
        collide(p, curtain || fwd ? 2 : 3.2, cn, !curtain);
        for (let j = 0; j < 3; j++) fine[k * 6 + j] = p[j];
      }
    }
    const pts = new Float32Array((K + 1) * 3);
    const nrm = new Float32Array((K + 1) * 3);
    len = 0;
    for (let k = 1; k <= nF; k++) len += Math.hypot(fine[k * 6] - fine[k * 6 - 6], fine[k * 6 + 1] - fine[k * 6 - 5], fine[k * 6 + 2] - fine[k * 6 - 4]);
    for (let k = 0; k <= K; k++) {
      const x = (k / K) * nF;
      const i = Math.min(nF - 1, Math.floor(x));
      const t = x - i;
      for (let j = 0; j < 3; j++) {
        pts[k * 3 + j] = lerp(fine[i * 6 + j], fine[i * 6 + 6 + j], t);
        nrm[k * 3 + j] = lerp(fine[i * 6 + 3 + j], fine[i * 6 + 9 + j], t);
      }
    }
    guides.push({
      root,
      pts,
      nrm,
      len,
      vol,
      layer,
      region: R,
      fwd: !!fwd,
      wide: fwd ? fwd.w : curtain ? curtain.w : path && !over ? 0.66 : 1,
      line,
      inner: !!inner,
      phase: rnd() * Math.PI * 2,
      hand: rnd() < 0.5 ? -1 : 1,
      // Big soft waves on top; loose open curls at the sides, the back and every end.
      ear: !!path && !over && !curtain,
      curtain: curtain || null,
      keep: !!keep,
      src,
      atip: line ? 1.5 : curtain ? curtain.amp : path && !over ? 6 : fwd ? 5 + 1.5 * rnd() : inner ? lerp(6, 7.5, rnd()) : lerp(lerp(7.2, 10.2, rnd()), lerp(6.6, 8.6, rnd()), topW), // (round 10: curlier where it hangs)
      lamTip: line ? 40 : curtain ? curtain.lam : fwd ? 46 : lerp(lerp(56, 74, rnd()), lerp(56, 74, rnd()), topW),
      eTip: fwd ? 0.8 : 0.95,
      // Wave plane: along the surface on top (a clean silhouette), freer at the sides and back.
      psi: (rnd() - 0.5) * lerp(1.0, 0.14, topW),
      rnd: rnd(),
    });
  };
  for (const o of all) grow(o);
  // (The sixth back lock last, so the locks before it keep the shapes they were tuned with.)
  for (const o of overRoots.slice(5)) grow({ r: o.r, fwd: false, line: false, path: o.path, over: true, keep: true });
  // A lock rooted in the sideburn is a wisp (round 9): at full width its blunt start stood on the cheek
  // beside the eye as a tuft.
  for (const G of guides) if (!G.line && !G.inner && !G.ear && !G.fwd && G.root[2] > 22 && G.root[1] < 14) G.wide = Math.min(G.wide, 0.34);
  // (Round 12: the locks that grew out of the sideburn itself went: one was the black, jagged patch by his ear.)
  // (Marked, not taken out: the far levels draw the first so many of the list.)
  for (const G of guides) if (!G.line && !G.inner && !G.ear && !G.fwd && !G.curtain && !G.keep && G.root[2] > 8 && G.root[1] < 34) G.drop = true;
  // Close the gaps (round 9): over a grid of points on the hair's outer surface from the ears back, where no
  // lock that every level draws passes near enough, one more grows from the scalp just above.
  {
    const near = guides.filter((G, i) => !G.drop && !G.line && !G.inner && !G.fwd && (G.curtain ? G.curtain.tier === 2 : G.keep || G.ear || i < GROOM.always));
    const gap = (x, y, f, list = near) => {
      let best = 1e9;
      for (const G of list) {
        for (let k = 3; k <= K; k++) {
          const q = [G.pts[k * 3], G.pts[k * 3 + 1], G.pts[k * 3 + 2]];
          const d = (q[0] - x) ** 2 + (q[1] - y) ** 2 + (q[2] - f) ** 2;
          if (d < best && (d > 900 || depthUnder(q) < 8)) best = d;
        }
      }
      return Math.sqrt(best);
    };
    // In front, over the temples and the top, the close groom has locks enough: where the far levels'
    // share leaves the shell bare, the nearest of those is drawn at every level too.
    for (const y of [102, 94, 84, 74]) {
      for (const s of [1, -1]) {
        for (let th = 0.5; th < 1.75; th += 0.16) {
          const S = Math.sin(th) * s;
          const C = Math.cos(th);
          let rr = 60;
          for (let it = 0; it < 14; it++) rr += (depthUnder([S * rr, y, -8 + C * rr]) - 5) * 0.7;
          if (!(rr > 8 && rr < 160) || gap(S * rr, y, -8 + C * rr) < 15) continue;
          let best = null;
          let bd = 11;
          for (const G of guides) {
            if (G.drop || G.line || G.inner || G.fwd || G.curtain || near.includes(G)) continue;
            const d = gap(S * rr, y, -8 + C * rr, [G]);
            if (d < bd) {
              bd = d;
              best = G;
            }
          }
          if (!best) continue;
          best.keep = true;
          near.push(best);
        }
      }
    }
    for (let y = 96; y >= -28; y -= 11) {
      for (let i = 0; i <= 29; i++) {
        const a = Math.PI + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.13;
        const S = Math.sin(a);
        const C = Math.cos(a);
        // The surface there, a few millimetres in.
        let rr = 60;
        for (let it = 0; it < 14; it++) rr += (depthUnder([S * rr, y, -8 + C * rr]) - 5) * 0.7;
        if (!(rr > 8 && rr < 160)) continue;
        if (gap(S * rr, y, -8 + C * rr) < 10) continue;
        // Its root: on the scalp 30 mm farther up.
        const t = shootInward(0, Math.min(y + 34, 92), -8, S, 0, C, 220);
        let root = [S * t, Math.min(y + 34, 92), -8 + C * t];
        if (!(t > 12) || y > 70) {
          const x = S * rr * 0.72 + WHORL[0] * 0.28;
          const f = (-8 + C * rr) * 0.72 + WHORL[2] * 0.28;
          root = [x, shootInward(x, 0, f, 0, 1, 0, 200), f];
        }
        if (!(root[1] > -60) || hairRootMask(root[0], root[1], root[2]) < 0.5) continue;
        grow({ r: root, fwd: false, line: false, keep: true, open: true });
        near.push(guides[guides.length - 1]);
      }
    }
  }
  // Round 12: inner locks down the middle of the nape, into the collar (no bare neck, no dark split there),
  // and one short lock behind the root of the forehead lock.
  for (const da of [-0.5, -0.3, -0.1, 0.1, 0.3, 0.5]) {
    const a = Math.PI + da;
    const y0 = -8 - 14 * Math.abs(da);
    const t = shootInward(0, y0, -8, Math.sin(a), 0, Math.cos(a), 220);
    if (t < 0) continue;
    const path = [];
    for (const y of [-24, -44, -64, -84, -104, -118]) {
      const A = a + 0.05 * Math.sin(y * 0.09 + da * 9);
      let rr = 70;
      for (let it = 0; it < 24; it++) rr += Math.max(-12, Math.min(12, depthUnder([Math.sin(A) * rr, y, -8 + Math.cos(A) * rr]) - 13)) * 0.6;
      path.push([Math.sin(A) * rr, y, -8 + Math.cos(A) * rr]);
    }
    grow({ r: [Math.sin(a) * t, y0, -8 + Math.cos(a) * t], fwd: false, line: false, inner: true, path, over: true, keep: true });
  }
  // Curl families (round 7): hair curls in bunches. Locks near one another join the family of the
  // closest leader and share its wave (phase, hand, plane, wavelength) with a little of their own,
  // so a few locks make one big wave or curl and the next bunch breaks another way.
  const leaders = [];
  for (const G of guides) {
    if (G.line || G.fwd || G.inner || G.ear || G.curtain) continue;
    if (leaders.every((H) => Math.hypot(H.root[0] - G.root[0], H.root[1] - G.root[1], H.root[2] - G.root[2]) > 27)) leaders.push(G);
  }
  // (A leader on top turns to the common hand below: its family must not depend on who came first.)
  const hands = new Map(leaders.map((G) => [G, G.hand]));
  for (const G of guides) {
    G.phase2 = G.phase;
    if (G.line || G.fwd) continue;
    if (G.curtain) {
      G.hand = 1;
      G.phase2 = G.curtain.phase;
      continue;
    }
    let best = null;
    let bd = 1e9;
    for (const H of leaders) {
      const dd = Math.hypot(H.root[0] - G.root[0], H.root[1] - G.root[1], H.root[2] - G.root[2]);
      if (dd < bd) {
        bd = dd;
        best = H;
      }
    }
    if (!best) continue;
    const topW = Math.min(1, G.region.top + G.region.front);
    G.family = leaders.indexOf(best);
    G.phase2 = best.phase + (G.rnd - 0.5) * 1.1;
    G.hand = hands.get(best);
    if (best !== G) {
      G.psi = 0.7 * best.psi + 0.3 * G.psi;
      G.lamTip = topW > 0.5 ? G.lamTip : 0.5 * best.lamTip + 0.5 * G.lamTip;
    }
    // On top the waves line up across neighbouring locks (crests at the same distance back from
    // the hairline, one hand), so the sweep reads as a few broad waves.
    if (!G.inner && topW > 0.5) {
      G.hand = 1;
      G.phase2 = topPhase(G.root[2]) + (G.rnd - 0.5) * 0.7;
    }
  }
  for (const G of guides) curlGuide(G, K);
  return guides;
}

const LAM0 = 92;
const cT = [0, 0, 0];
const cN = [0, 0, 0];
const cB = [0, 0, 0];
/**
 * Point on a guide's waved and curled path at s (0..1), into out; the frame (tangent T and
 * outward N of the centreline) into tOut / nOut when given (spec 4.2 step 2): the offset grows
 * from 1.5 mm at the root to the tip amplitude, the wavelength shortens from 72 mm to the tip
 * wavelength, and the flat wave opens into a helix over the last half. `step` (mm) is the
 * sample spacing of the caller: waves shorter than about three steps are faded out, so coarse
 * levels keep the waves and lose only the curls they cannot draw.
 */
export function curlAt(G, s, step, out, tOut, nOut, gain = 1) {
  const P = G.pts;
  const K = P.length / 3 - 1;
  const x = Math.min(K, Math.max(0, s * K));
  const i = Math.min(K - 1, Math.floor(x));
  const t = x - i;
  for (let j = 0; j < 3; j++) {
    out[j] = P[i * 3 + j] + (P[(i + 1) * 3 + j] - P[i * 3 + j]) * t;
    cT[j] = P[(i + 1) * 3 + j] - P[i * 3 + j];
    cN[j] = G.nrm[i * 3 + j] + (G.nrm[(i + 1) * 3 + j] - G.nrm[i * 3 + j]) * t;
  }
  norm(cT);
  const d = dot(cN, cT);
  for (let j = 0; j < 3; j++) cN[j] -= cT[j] * d;
  norm(cN);
  cross(cT, cN, cB);
  if (tOut) for (let j = 0; j < 3; j++) tOut[j] = cT[j];
  if (nOut) for (let j = 0; j < 3; j++) nOut[j] = cN[j];
  // Phase: integral of 1/lambda with lambda linear in s.
  const lt = G.lamTip;
  const lam = LAM0 + (lt - LAM0) * s;
  const phi = G.phase2 + G.hand * 2 * Math.PI * (G.len / (lt - LAM0)) * Math.log(lam / LAM0);
  // (Round 7: the wave is there from a third of the way up, not only at the ends.)
  let amp = 1.5 + (G.atip - 1.5) * (0.55 * sstep(0.06, 0.5, s) + 0.45 * sstep(0.45, 1, s));
  // The last quarter opens into a loose curl.
  if (!G.line && !G.fwd) amp *= 1 + 0.25 * sstep(0.7, 1, s);
  curlAt.phi = phi;
  // (Coarse levels keep the curls they can draw: about 2.5 samples per turn is enough.)
  amp *= gain * sstep(1.6, 2.8, lam / Math.max(step, 1e-3));
  // (On top the wave lies in the surface: broad S-bends, no humps standing off the crown.)
  // (Round 9: lower down it opens into a round coil early. A flat wave that tight has bends sharper than
  // the lock is wide, and its card folded at each of them: the zigzag.)
  const e = lerp(G.curtain ? 0.35 : G.region.top + G.region.front > 0.5 ? 0.1 : 0.3, G.eTip, sstep(48, 0, out[1]) * sstep(0.2, 0.6, s));
  const c = Math.cos(G.psi);
  const sn = Math.sin(G.psi);
  const ca = Math.cos(phi) * amp;
  const sa = Math.sin(phi) * amp * e;
  for (let j = 0; j < 3; j++) {
    const a1 = cB[j] * c + cN[j] * sn;
    const a2 = cN[j] * c - cB[j] * sn;
    out[j] += a1 * ca + a2 * sa;
  }
  return out;
}

/**
 * Over the top of the head a wave may lift a lock only so far (rounds 7 and 8): past the hair's outer
 * surface the rest is pressed to a fifth, so no lock stands up like a hook or a step. In place.
 */
export function settle(p, slack = 1.8, press = 0.8) {
  const w = sstep(45, 68, p[1]);
  if (w <= 0) return;
  const over = headSdf(p[0], p[1], p[2]) - hairHeight(p) - slack;
  if (over <= 0) return;
  headGrad(p[0], p[1], p[2], tmpL);
  for (let j = 0; j < 3; j++) p[j] -= tmpL[j] * over * press * w;
}

/** The curled path at the guide's own resolution (tests and previews): G.curl. */
function curlGuide(G, K) {
  const out = new Float32Array((K + 1) * 3);
  const q = [0, 0, 0];
  const cn = [0, 0, 0];
  for (let k = 0; k <= K; k++) {
    curlAt(G, k / K, G.len / K, q);
    settle(q);
    if (k > 0) collide(q, 1.5, cn, G.inner);
    out.set(q, k * 3);
  }
  G.curl = out;
}

/** Point along a guide's curled path at s (0..1), linear between steps. */
export function guideAt(G, s, arr, out) {
  const K = arr.length / 3 - 1;
  const x = Math.min(K, Math.max(0, s * K));
  const i = Math.min(K - 1, Math.floor(x));
  const t = x - i;
  for (let j = 0; j < 3; j++) out[j] = arr[i * 3 + j] + (arr[(i + 1) * 3 + j] - arr[i * 3 + j]) * t;
  return out;
}
