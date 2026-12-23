/**
 * The Caller's head as a control cage (docs/notes/v2-face.md, Round 7): a compact table of
 * landmark points in the head frame H (millimetres; x his right, y up, f forward, origin on the
 * midline at the eye line) joined into quads whose edge loops run round the eyes, the mouth, the
 * nostrils and along the jaw. headSubdiv.js smooths it (Catmull-Clark), so a loop placed close to
 * its neighbour stays a crisp fold and everything between is one clean surface.
 *
 * Half of the head is written (x >= 0); buildCage() mirrors it. The points lie ON the finished
 * surface: headSubdiv.js solves for the control points whose limit surface passes near them.
 *
 * Pure module: no three.js. An invented individual, drawn from general proportion canons only.
 */
import { EYE, lidDir, marginPoint, marginBeta } from './headLids.js';

/**
 * name: [x, y, f]. Rows read from the midline out to his right.
 */
const T = {
  // --- Midline, brow to throat ---
  b0: [0, 23.5, 98.6],
  g0: [0, 13, 99.8],
  n0: [0, 3, 95.8],
  n1: [0, -8, 99.2],
  n2: [0, -18, 104.8],
  n3: [0, -27.5, 109.2],
  n4: [0, -36, 111.6],
  n5: [0, -41.8, 108.6],
  n6: [0, -45.4, 103.4],
  n7: [0, -46.2, 97.4],
  // --- Nose: dorsum edge (a), side wall and wing (w, v), base line (s) ---
  ba: [7, 23, 98.8],
  ga: [6.5, 13, 99.2],
  a0: [5, 3, 94.4],
  a1: [4.4, -8, 97.4],
  a2: [4.4, -18, 102.4],
  a3: [4.7, -28, 106.4],
  a4: [5.4, -35.6, 108.5],
  a5: [4.6, -41.3, 106.6],
  p6: [2.9, -44, 102.6],
  q1: [3.9, -44.5, 97],
  w2: [9, -18, 94.6],
  w3: [8.5, -28.4, 98],
  w4: [10, -35.8, 101.8],
  v4: [14.7, -37.6, 95.8],
  t3: [8.5, -41.5, 101.6],
  t2: [11.2, -42.5, 96.6],
  t1: [8.2, -43.5, 95.4],
  s2: [17, -19.5, 86.8],
  s3: [14.6, -29, 88.4],
  s4: [15.4, -38.3, 87.2],
  s5: [13, -43.2, 90.2],
  // --- Orbit: the fold over the lid (f), the rim (o), brow and cheekbone ring (b) ---
  f0: [11.5, -2.5, 83.4],
  f1: [16.2, 6, 86.2],
  f2: [23.6, 9.6, 88.2],
  f3: [31.6, 10.6, 88.4],
  f4: [39.6, 9.4, 84.4],
  f5: [46.1, 5.4, 78.2],
  f6: [48.7, 0, 74],
  f7: [46.6, -5.6, 75.2],
  f8: [40.1, -10.4, 79.2],
  f9: [31.6, -12.3, 82],
  f10: [23.1, -11, 83.4],
  f11: [15.6, -7.4, 83.6],
  o0: [8.4, 0.3, 90],
  o1: [11.9, 8.9, 92.8],
  o2: [21.1, 12.4, 93.6],
  o3: [32.1, 13.6, 92.2],
  o4: [42.6, 12.5, 86.3],
  o5: [49.9, 8.2, 77],
  o6: [52.7, 0, 70.8],
  o7: [50.6, -9, 71.8],
  o8: [42.6, -15.6, 77.6],
  o9: [32.1, -18, 81.7],
  o10: [22.1, -16.3, 84],
  o11: [13.3, -9, 86],
  b1: [15, 19.6, 97.6],
  b2: [25, 21.4, 95.3],
  b3: [36, 22, 91],
  b4: [47, 20.2, 82.3],
  b5: [56, 14.4, 68.5],
  b6: [59.5, 2, 60.5],
  b7: [60, -11, 64.4],
  b8: [50, -20.6, 76],
  b9: [35, -26.5, 82.8],
  // --- Mouth: line (m), fullest line of the lips (l), red border (r), ring round it (k) ---
  m0: [0, -66.15, 97.1],
  m1: [5.6, -65.2, 97.9],
  m2: [12.2, -65.75, 95.3],
  m3: [18.6, -65.4, 90.9],
  mc: [23.6, -64.7, 87.1],
  lu0: [0, -64.1, 99.5],
  lu1: [5.4, -63.2, 99.6],
  lu2: [12.2, -63.9, 96.5],
  lu3: [18.7, -64.3, 91.3],
  ll3: [18.6, -66.8, 90.8],
  ll2: [12.2, -68.6, 96.2],
  ll1: [6, -69.2, 99.2],
  ll0: [0, -69.2, 98.9],
  ru0: [0, -59.2, 98],
  ru1: [5.2, -58.1, 98.4],
  ru2: [12.6, -60, 95],
  ru3: [19.3, -62.3, 90.4],
  rc: [26, -64.5, 85.6],
  rl3: [19.3, -70.3, 89.6],
  rl2: [12.6, -74.1, 93.9],
  rl1: [6.2, -75.8, 95.4],
  rl0: [0, -75.8, 95.3],
  ku0: [0, -50.2, 95.8],
  ku1: [5.5, -49.7, 96.6],
  ku2: [12.4, -49.4, 93],
  ku3: [20.8, -53.4, 88.8],
  kc: [29.8, -64.9, 82.6],
  kl3: [22.4, -78, 84.4],
  kl2: [15, -80.9, 89.4],
  kl1: [7, -81.8, 90.6],
  kl0: [0, -81.9, 90.7],
  // --- Chin rows: above the point, the point, the border, under the chin ---
  h10: [0, -89, 92.8],
  h11: [7.5, -89, 92.2],
  h12: [14.8, -88.5, 88],
  h13: [21.6, -87, 80],
  h20: [0, -97.6, 94.2],
  h21: [9, -97.6, 92.6],
  h22: [15.8, -97, 86.2],
  h23: [22, -95.7, 76],
  h30: [0, -106.7, 89],
  h31: [8.5, -106.6, 87],
  h32: [15, -105, 80],
  h33: [21.6, -102.8, 69.5],
  u0: [0, -110, 75.5],
  u1: [8.5, -109.6, 74],
  u2: [15.6, -108.1, 68],
  u3: [20.6, -105.5, 59],
  // --- Cheek columns c (beside the mouth), d, e, k (under the cheekbone), z, y (at the ear) ---
  c3: [27.5, -35, 86.4],
  cm: [26, -42, 87],
  c4: [24.5, -48.9, 87.6],
  c5: [32.2, -59.4, 81.5],
  c7: [29.9, -76.1, 77],
  c8: [29.8, -85.5, 71],
  c9: [30.4, -93.5, 65],
  cs: [30.6, -98.6, 56.5],
  cu: [27.6, -103.4, 43],
  d3: [42, -34, 79.5],
  dm: [40, -42.5, 80],
  d4: [38.8, -50.3, 78.4],
  d5: [40.4, -60.5, 70.6],
  d7: [37.6, -75.5, 68],
  d8: [36.9, -85, 59.5],
  d9: [38, -91.5, 54],
  ds: [38, -94.6, 44],
  du: [34, -100.6, 33],
  e3: [55.6, -25.4, 69],
  e4: [47.8, -46.5, 64.2],
  e5: [48.4, -61, 57.4],
  e7: [47, -75.5, 51.5],
  e8: [46.2, -83, 41.5],
  es: [45.4, -89.4, 29.5],
  eu: [39.6, -97, 19],
  ka: [66.2, -10.5, 45],
  k3: [63.2, -26.5, 51.6],
  k4: [56.3, -45.5, 47.6],
  k6: [55.4, -65, 40],
  k8: [51.8, -78, 26],
  ks: [50.4, -83.5, 15],
  ku: [44.6, -93, 6],
  za: [67.5, -11, 22],
  z3: [66.5, -28, 27],
  z4: [60.8, -45, 26.3],
  z6: [59.8, -62, 19],
  z8: [55, -69, 9],
  zs: [52.4, -77, 1.5],
  zu: [47, -89, -7],
  ya: [67, -10, 2],
  y3: [65.5, -28, 6],
  y4: [62.9, -44, 6],
  y6: [59, -58, 2],
  y8: [53.6, -67, -6],
  ys: [50.8, -78, -13],
  yu: [46.8, -92, -17],
  // --- Forehead and temple columns 0 .. 7, rows 1 .. 3 ---
  s10: [0, 41, 96.6],
  s11: [8, 41, 96.3],
  s12: [17, 40.5, 94.8],
  s13: [28, 39.5, 91.2],
  s14: [39.5, 38, 84],
  s15: [50.5, 34, 71.5],
  s16: [62, 21, 50],
  s17: [65, 4, 43],
  s20: [0, 58, 91],
  s21: [9, 58, 90.6],
  s22: [19, 57.5, 88.3],
  s23: [31, 56, 82.5],
  s24: [43.5, 53, 72.5],
  s25: [55.5, 46, 56.5],
  s26: [66.5, 30, 35],
  s27: [69, 6.5, 22],
  s30: [0, 76, 79],
  s31: [10, 76, 78.4],
  s32: [21.5, 75, 75.4],
  s33: [34.5, 72.5, 68.5],
  s34: [48, 67, 57],
  s35: [61, 56, 38.5],
  s36: [71, 36, 15],
  s37: [70.5, 8, 0],
  // --- The back of the head: midline (0) and the line over and behind the ear (7) ---
  s40: [0, 98, 51],
  s47: [71, 6, -22],
  s50: [0, 113, 10],
  s57: [68.5, -9, -32],
  s60: [0, 112, -40],
  s67: [67, -26, -36],
  s70: [0, 88, -80],
  s77: [63.5, -44, -39],
  s80: [0, 45, -99],
  s87: [57.4, -64, -38],
  s90: [0, 0, -98],
  s97: [51.4, -83, -38],
  sa0: [0, -48, -84],
  sa7: [47, -96, -37],
  // --- Neck rings: top, middle, bottom (front midline round to the back midline) ---
  x0: [0, -115.6, 50],
  x1: [8.5, -115.4, 48],
  x2: [16, -114.6, 42.5],
  x3: [22.8, -112.9, 35.5],
  x4: [28.8, -112.6, 29],
  x5: [33.8, -112.4, 21],
  x6: [38, -112.6, 12],
  x7: [41.2, -112.4, 2.5],
  x8: [43.4, -111.4, -8],
  x9: [44.3, -109, -20.5],
  sb7: [44, -109, -34],
  sb0: [0, -98, -66],
  v0: [0, -139, 47.2],
  v1: [7, -138, 45],
  v2: [15, -142, 37],
  v3: [22.8, -146, 32.4],
  v44: [31.2, -148, 28.6],
  v5: [37.2, -148, 20.2],
  v6: [40.4, -149, 9.4],
  v7: [42.2, -149, -1],
  v8: [43.2, -149, -11.5],
  v9: [43.8, -148, -22],
  sc7: [43.6, -148, -35],
  sc0: [0, -146, -66],
  w0: [0, -192, 42],
  w1: [9, -192, 43],
  w22: [18, -192, 42.8],
  w33: [26.6, -192, 36.4],
  w44: [33.8, -192, 27.6],
  w5: [39.8, -192, 18.6],
  w6: [44, -192, 8],
  w7: [46.8, -192, -2],
  w8: [48.4, -192, -13],
  w9: [49, -192, -24],
  sd7: [48.6, -192, -37],
  sd0: [0, -192, -70],
};

/** Polygons of the half head: strips between two lines of points (a triangle where a name repeats). */
const STRIPS = [
  // Bridge and nose.
  ['b0 g0 n0 n1 n2 n3 n4 n5 n6 n7', 'ba ga a0 a1 a2 a3 a4 a5 p6 q1'],
  ['ba ga a0 a1', 'b1 o1 o0 o11'],
  ['a1 a2 a3 a4 a5', 'o11 w2 w3 w4 t3'],
  ['o11 w2 w3', 'o10 s2 s3'],
  ['w3 w4 t3', 's3 v4 t2'],
  ['v4 t2', 's4 s5'],
  // Orbit: rim to fold.
  ['o0 o1 o2 o3 o4 o5 o6 o7 o8 o9 o10 o11 o0', 'f0 f1 f2 f3 f4 f5 f6 f7 f8 f9 f10 f11 f0'],
  // Brow and cheekbone ring.
  ['b1 b2 b3 b4 b5 b6 b7 b8 b9 s2', 'o1 o2 o3 o4 o5 o6 o7 o8 o9 o10'],
  // Under the nose, round the mouth.
  ['n7 q1 s5 c4', 'ku0 ku1 ku2 ku3'],
  ['ku0 ku1 ku2 ku3 kc kl3 kl2 kl1 kl0', 'ru0 ru1 ru2 ru3 rc rl3 rl2 rl1 rl0'],
  ['ru0 ru1 ru2 ru3', 'lu0 lu1 lu2 lu3'],
  ['lu0 lu1 lu2 lu3', 'm0 m1 m2 m3'],
  ['m0 m1 m2 m3', 'll0 ll1 ll2 ll3'],
  ['ll0 ll1 ll2 ll3', 'rl0 rl1 rl2 rl3'],
  // Cheek beside the nose, round the mouth's ring.
  ['s2 s3 s4 s5', 'b9 c3 cm c4'],
  ['c4 c5 c7', 'ku3 kc kl3'],
  // Chin.
  ['kl0 kl1 kl2 kl3 c7', 'h10 h11 h12 h13 c8'],
  ['h10 h11 h12 h13 c8', 'h20 h21 h22 h23 c9'],
  ['h20 h21 h22 h23 c9 d9', 'h30 h31 h32 h33 cs ds'],
  ['h30 h31 h32 h33 cs ds es ks zs ys', 'u0 u1 u2 u3 cu du eu ku zu yu'],
  // Cheek columns.
  ['b9 c3 cm c4 c5 c7 c8 c9', 'b8 d3 dm d4 d5 d7 d8 d9'],
  ['b8 d3', 'b7 e3'],
  ['d4 d5 d7 d8', 'e4 e5 e7 e8'],
  ['b7 b6', 'ka s17'],
  ['e3 e4', 'k3 k4'],
  ['e8 es', 'k8 ks'],
  ['ka k3 k4 k6 k8 ks', 'za z3 z4 z6 z8 zs'],
  ['za z3 z4 z6 z8 zs', 'ya y3 y4 y6 y8 ys'],
  ['ya y3 y4 y6 y8 ys yu x9', 's57 s67 s77 s87 s97 sa7 sa7 sb7'],
  // Top of the side: the temple line over the ear.
  ['s17 s27 s37 s47', 'ka za ya s57'],
  // Neck.
  ['u0 u1 u2 u3 cu du eu ku zu yu', 'x0 x1 x2 x3 x4 x5 x6 x7 x8 x9'],
  ['x0 x1 x2 x3 x4 x5 x6 x7 x8 x9 sb7', 'v0 v1 v2 v3 v44 v5 v6 v7 v8 v9 sc7'],
  ['v0 v1 v2 v3 v44 v5 v6 v7 v8 v9 sc7', 'w0 w1 w22 w33 w44 w5 w6 w7 w8 w9 sd7'],
  // Forehead and skull (columns 0 .. 7).
  ['b0 ba b1 b2 b3 b4 b5 b6', 's10 s11 s12 s13 s14 s15 s16 s17'],
  ['s10 s11 s12 s13 s14 s15 s16 s17', 's20 s21 s22 s23 s24 s25 s26 s27'],
  ['s20 s21 s22 s23 s24 s25 s26 s27', 's30 s31 s32 s33 s34 s35 s36 s37'],
];
/** Polygons with more than four corners, and single faces that close a loop's corner. */
const POLYS = [
  'q1 t1 t2 s5',
  'v4 s3 s4',
  'lu3 mc m3',
  'm3 mc ll3',
  'ru3 rc mc lu3',
  'rc rl3 ll3 mc',
  'd3 e3 e4 d4 dm',
  'b7 ka k3 e3',
  'd8 e8 es ds d9',
  'e4 k4 k6 e7 e5',
  'e7 k6 k8 e8',
];
/** The nostril rim, front round to the back (its lining turns up into the nose). */
const NOSTRIL_RIM = ['a5', 'p6', 'q1', 't1', 't2', 't3'];
const BACK_ROWS = ['3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd'];

// --- The skull (hair covers it): rows between the midline and the ear line -------------------
const SKULL = [
  [0, 32, -12, 74, 84, 84],
  [0, 38, 32, 58, 52, 66],
  [0, 8, -66, 50, 40, 20],
];
function skullDist(x, y, f) {
  let d = 1e9;
  for (const [cx, cy, cf, rx, ry, rf] of SKULL) {
    const qx = x - cx;
    const qy = y - cy;
    const qf = f - cf;
    const k0 = Math.hypot(qx / rx, qy / ry, qf / rf);
    const k1 = Math.hypot(qx / (rx * rx), qy / (ry * ry), qf / (rf * rf)) || 1e-9;
    const e = (k0 * (k0 - 1)) / k1;
    const h = Math.max(25 - Math.abs(d - e), 0) / 25;
    d = d > 1e8 ? e : Math.min(d, e) - (h * h * 25) / 4;
  }
  return d;
}
function skullShoot(o, d) {
  let t = 220;
  for (let i = 0; i < 200; i++) {
    const s = skullDist(o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t);
    if (s < 0.01) break;
    t -= s * 0.9;
  }
  return t;
}

// --- The eye loop: 12 sectors, inner corner (0), over the upper lid to the outer corner (6), back
// along the lower lid -----------------------------------------------------------------------------
export const EYE_SECTORS = 12;
/** Fissure parameter (0 inner corner .. 1 outer) at each sector of the loop. */
export const EYE_T = [0, 0.15, 0.32, 0.5, 0.68, 0.85, 1, 0.85, 0.68, 0.5, 0.32, 0.15];
/** Alpha at fissure parameter t. */
export const alphaAt = (t) => EYE.alphaM + (EYE.alphaL - EYE.alphaM) * t;

/** Lid ring between the margin and the fold: height above / below the margin (mm) per sector. */
const LID_RISE = [2.2, 2.6, 3.0, 3.2, 3.0, 2.6, 2.4, 2.6, 2.8, 2.8, 2.7, 2.5];

/**
 * The whole cage.
 * @returns {{ names: string[], P: Float64Array, faces: number[][], W: Float64Array,
 *   eyeLoops: Record<string, number[]>, margin: Map<number, object>, inner: Set<number>, half: Map<string, number> }}
 */
export function buildCage() {
  const names = [];
  const pts = [];
  const ids = new Map();
  const add = (name, p) => {
    ids.set(name, pts.length);
    names.push(name);
    pts.push(p);
    return pts.length - 1;
  };
  // Half points: midline once, the rest twice (suffix ' for his left).
  const half = { ...T };
  // Skull rows.
  const O = [0, 10, -8];
  for (const r of BACK_ROWS.slice(1)) {
    const A = half[`s${r}0`];
    const B = half[`s${r}7`];
    const da = [A[0] - O[0], A[1] - O[1], A[2] - O[2]];
    const db = [B[0] - O[0], B[1] - O[1], B[2] - O[2]];
    const neck = r === 'a' || r === 'b' || r === 'c' || r === 'd';
    for (let j = 1; j < 7; j++) {
      const t = j / 7;
      if (neck) {
        // Round the back of the neck: an elliptic arc.
        const a = (t * Math.PI) / 2;
        half[`s${r}${j}`] = [B[0] * Math.sin(a) ** 0.95, A[1] + (B[1] - A[1]) * Math.sin(a) ** 1.4, A[2] + (B[2] - A[2]) * (1 - Math.cos(a))];
        continue;
      }
      const la = Math.hypot(...da);
      const lb = Math.hypot(...db);
      const c = (da[0] * db[0] + da[1] * db[1] + da[2] * db[2]) / (la * lb);
      const w = Math.acos(Math.max(-1, Math.min(1, c)));
      const ka = Math.sin((1 - t) * w) / Math.sin(w);
      const kb = Math.sin(t * w) / Math.sin(w);
      const d = [0, 1, 2].map((k) => (ka * da[k]) / la + (kb * db[k]) / lb);
      const l = Math.hypot(...d);
      for (let k = 0; k < 3; k++) d[k] /= l;
      const s = skullShoot(O, d);
      // Blend to the hand-set ends, so the ear line and the nape keep their numbers.
      const ra = la - skullShoot(O, da.map((v) => v / la));
      const rb = lb - skullShoot(O, db.map((v) => v / lb));
      const sr = s + ra * (1 - t) + rb * t;
      half[`s${r}${j}`] = [O[0] + d[0] * sr, O[1] + d[1] * sr, O[2] + d[2] * sr];
    }
  }
  // Nostril lining: a ring just inside the rim, then one deep in the nose.
  const nc = [0, 0, 0];
  for (const n of NOSTRIL_RIM) for (let k = 0; k < 3; k++) nc[k] += half[n][k] / NOSTRIL_RIM.length;
  NOSTRIL_RIM.forEach((n, i) => {
    const p = half[n];
    // (Round 9: a shallower first step, so the rim is a rounded edge.)
    half[`ni${i}`] = [nc[0] + (p[0] - nc[0]) * 0.86, p[1] + 1.1, nc[2] + (p[2] - nc[2]) * 0.9];
    half[`nd${i}`] = [nc[0] + 0.2 + (p[0] - nc[0]) * 0.55, p[1] + 9, nc[2] - 1 + (p[2] - nc[2]) * 0.6];
  });
  // Lid rings from the lid sphere.
  const d3 = [0, 0, 0];
  for (let i = 0; i < EYE_SECTORS; i++) {
    const a = alphaAt(EYE_T[i]);
    const up = i <= 6;
    half[`e${i}m`] = marginPoint(1, a, up, [0, 0, 0]);
    const m = half[`e${i}m`];
    const f = half[`f${i}`];
    const rise = LID_RISE[i];
    if (i === 0 || i === 6) {
      // Corners: a third of the way to the fold ring.
      half[`e${i}l`] = [0, 1, 2].map((k) => m[k] + (f[k] - m[k]) * 0.45);
    } else {
      const b = marginBeta(1, a, up) + ((up ? 1 : -1) * rise) / EYE.lidR;
      lidDir(1, a * 0.99, b, d3);
      const R = EYE.lidR + (up ? 0.1 : 0.25);
      half[`e${i}l`] = [EYE.cx + d3[0] * R, EYE.cy + d3[1] * R, EYE.cf + d3[2] * R];
    }
  }

  for (const [n, p] of Object.entries(half)) {
    if (p[0] === 0) add(n, p);
    else {
      add(n, p);
      add(`${n}'`, [-p[0], p[1], p[2]]);
    }
  }
  const faces = [];
  const poly = (list) => {
    const uniq = list.filter((n, i) => list.indexOf(n) === i);
    if (uniq.length < 3) return;
    for (const n of uniq) if (!ids.has(n)) throw new Error(`cage: no point ${n}`);
    faces.push(uniq.map((n) => ids.get(n)));
    faces.push(uniq.map((n) => ids.get(half[n][0] === 0 ? n : `${n}'`)));
  };
  const strip = (A, B) => {
    for (let i = 0; i < A.length - 1; i++) poly([A[i], A[i + 1], B[i + 1], B[i]]);
  };
  for (const [a, b] of STRIPS) {
    const A = a.split(' ');
    const B = b.split(' ');
    if (A.length !== B.length) throw new Error(`cage strip ${a} / ${b}`);
    strip(A, B);
  }
  for (const p of POLYS) poly(p.split(' '));
  for (let i = 0; i < BACK_ROWS.length - 1; i++) strip(...[0, 1].map((k) => Array.from({ length: 8 }, (_, j) => `s${BACK_ROWS[i + k]}${j}`)));
  const loop = (s) => Array.from({ length: EYE_SECTORS + 1 }, (_, i) => `e${i % EYE_SECTORS}${s}`);
  strip(Array.from({ length: EYE_SECTORS + 1 }, (_, i) => `f${i % EYE_SECTORS}`), loop('l'));
  strip(loop('l'), loop('m'));
  const ring = (p) => [...NOSTRIL_RIM.keys(), 0].map((i) => (p ? `${p}${i}` : NOSTRIL_RIM[i]));
  strip(ring(''), ring('ni'));
  strip(ring('ni'), ring('nd'));
  poly(NOSTRIL_RIM.map((_, i) => `nd${i}`));

  // Eye margin vertices: pinned to the analytic lid margin at every level.
  const margin = new Map();
  for (let i = 0; i < EYE_SECTORS; i++) for (const s of [1, -1]) margin.set(ids.get(`e${i}m${s < 0 ? "'" : ''}`), { s, t: EYE_T[i], up: i === 0 || i === 6 ? 0 : i < 6 ? 1 : -1 });
  // Nostril lining (dark, its own patch of the atlas).
  const inner = new Set();
  for (let i = 0; i < NOSTRIL_RIM.length; i++) for (const p of ['ni', 'nd']) for (const q of ['', "'"]) inner.add(ids.get(`${p}${i}${q}`));
  return { names, ids, P: Float64Array.from(pts.flat()), faces: orientFaces(faces, pts), margin, inner };
}

/** Wind every polygon the same way round (outward, counter-clockwise seen from outside). */
function orientFaces(faces, pts) {
  const edge = new Map();
  const key = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a);
  faces.forEach((f, i) => {
    for (let k = 0; k < f.length; k++) {
      const e = key(f[k], f[(k + 1) % f.length]);
      if (!edge.has(e)) edge.set(e, []);
      edge.get(e).push(i);
    }
  });
  for (const [e, l] of edge) if (l.length > 2) throw new Error(`cage: edge ${Math.floor(e / 65536)}-${e % 65536} has ${l.length} faces`);
  const done = new Uint8Array(faces.length);
  const dir = (f, a, b) => {
    const i = f.indexOf(a);
    return f[(i + 1) % f.length] === b;
  };
  for (let s = 0; s < faces.length; s++) {
    if (done[s]) continue;
    done[s] = 1;
    const st = [s];
    const comp = [s];
    while (st.length) {
      const i = st.pop();
      const f = faces[i];
      for (let k = 0; k < f.length; k++) {
        const a = f[k];
        const b = f[(k + 1) % f.length];
        for (const j of edge.get(key(a, b))) {
          if (done[j]) continue;
          if (dir(faces[j], a, b)) faces[j].reverse();
          done[j] = 1;
          comp.push(j);
          st.push(j);
        }
      }
    }
    // Outward: the signed volume about the head centre.
    let vol = 0;
    for (const i of comp) {
      const f = faces[i];
      for (let k = 1; k < f.length - 1; k++) {
        const [a, b, c] = [pts[f[0]], pts[f[k]], pts[f[k + 1]]].map((p) => [p[0], p[1], p[2]]);
        vol += a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
      }
    }
    if (vol < 0) for (const i of comp) faces[i].reverse();
  }
  return faces;
}

/** How firmly each point keeps its place against the fairing (headSubdiv.js solveCage). */
export function holdOf(cage, i) {
  const n = cage.names[i].replace("'", '');
  if (cage.margin.has(i) || /^e\d+l$|^[mlrk][ulc0-9]|^n[id0-9]|^a\d$|^[pqtwv]\d$|^ga$/.test(n)) return /^(v44|[vw]\d)$/.test(n) && T[n][1] < -100 ? 0.5 : 1;
  if (/^f\d|^o\d|^s[2345]$|^b\d$|^ba$|^g0$/.test(n)) return 0.85;
  if (/^h\d|^u\d/.test(n)) return 0.8;
  if (/^[cdekzyx]/.test(n)) return 0.7;
  return 0.4;
}
