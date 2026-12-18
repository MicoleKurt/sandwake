/**
 * Baked skin maps for the Caller's head (docs/specs/face-realism.md 3): albedo (sRGB), a
 * tangent-space detail normal map and roughness, all in one atlas whose islands are laid out
 * by headMesh.js. Every texel finds its 3D point by rasterising the level-0 mesh into UV space,
 * so islands agree at their seams and nothing is mirrored (every noise is seeded over the whole
 * head; the face is never symmetric).
 *
 * Pure module (typed arrays only), run in the bake worker.
 */
import { lidAngles, marginBeta, EYE } from './headSdf.js';
import { REGION } from './headMesh.js';

// --- Palette (spec 3.1), sRGB hex -> linear ---------------------------------------------------
const lin = (h) => {
  const c = [(h >> 16) & 255, (h >> 8) & 255, h & 255].map((v) => v / 255);
  return c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
};
export const PAL = {
  ref: lin(0x8d6a54),
  tan: lin(0x86624c),
  ruddy: lin(0x946350),
  underEye: lin(0x7a584b),
  lid: lin(0x835a49),
  lip: lin(0x7b4a40),
  lipLine: lin(0x55302b),
  lipDry: lin(0x9a7468),
  wet: lin(0x9a5e55),
  beard: lin(0x6b5546),
  stubble: lin(0x2a1f18),
  brow: lin(0x241a13),
  lash: lin(0x1a130e),
  hairRoot: lin(0x2c221c),
  hairMid: lin(0x3a2c22),
  dust: lin(0xb79a6a),
  sclera: lin(0xcfc5b6),
  scleraCorner: lin(0xb9a091),
  irisOuter: lin(0x3b2616),
  irisMid: lin(0x5a3a1f),
  irisCollar: lin(0x6e4a26),
  limbus: lin(0x1c120b),
  pupil: lin(0x0c0907),
};

// --- Noise ---------------------------------------------------------------------------------------
function hash3(x, y, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(z | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function vnoise(x, y, z) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const w = zf * zf * (3 - 2 * zf);
  const a = hash3(xi, yi, zi) + (hash3(xi + 1, yi, zi) - hash3(xi, yi, zi)) * u;
  const b = hash3(xi, yi + 1, zi) + (hash3(xi + 1, yi + 1, zi) - hash3(xi, yi + 1, zi)) * u;
  const c = hash3(xi, yi, zi + 1) + (hash3(xi + 1, yi, zi + 1) - hash3(xi, yi, zi + 1)) * u;
  const d = hash3(xi, yi + 1, zi + 1) + (hash3(xi + 1, yi + 1, zi + 1) - hash3(xi, yi + 1, zi + 1)) * u;
  const ab = a + (b - a) * v;
  const cd = c + (d - c) * v;
  return ab + (cd - ab) * w;
}
const fbm = (x, y, z) => 0.55 * vnoise(x, y, z) + 0.3 * vnoise(x * 2.07 + 5.1, y * 2.07, z * 2.07) + 0.15 * vnoise(x * 4.3, y * 4.3 + 3.3, z * 4.3);
/** Nearest feature point distance in a 3D cell grid (cell size 1): [distance, cell hash]. */
function cell(x, y, z, out) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  let best = 9;
  let bh = 0;
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++)
      for (let k = -1; k <= 1; k++) {
        const cx = xi + i;
        const cy = yi + j;
        const cz = zi + k;
        const h = hash3(cx, cy, cz);
        const px = cx + hash3(cx + 17, cy, cz);
        const py = cy + hash3(cx, cy + 31, cz);
        const pz = cz + hash3(cx, cy, cz + 47);
        const d = (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2;
        if (d < best) {
          best = d;
          bh = h;
        }
      }
  out[0] = Math.sqrt(best);
  out[1] = bh;
  return out;
}

const sstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const g2 = (x, y, cx, cy, sx, sy) => Math.exp(-(((x - cx) / sx) ** 2) - ((y - cy) / sy) ** 2);
const mix3 = (c, d, t) => {
  c[0] += (d[0] - c[0]) * t;
  c[1] += (d[1] - c[1]) * t;
  c[2] += (d[2] - c[2]) * t;
};
const mul3 = (c, k) => {
  c[0] *= k;
  c[1] *= k;
  c[2] *= k;
};

// --- Hairline (spec 6.2) -------------------------------------------------------------------------
// Lowest y with hair by azimuth from the front (theta = atan2(|x|, f)).
const HAIRLINE = [
  [0, 72],
  [0.42, 72],
  [0.62, 64],
  [0.82, 52],
  [1.02, 30],
  [1.14, -12],
  [1.3, -10],
  [1.45, 30],
  [1.75, 34],
  [1.95, 12],
  [2.2, -40],
  [2.6, -70],
  [3.1416, -60],
];
export function hairlineY(theta) {
  const a = Math.abs(theta);
  for (let i = 0; i < HAIRLINE.length - 1; i++) {
    if (a <= HAIRLINE[i + 1][0]) {
      const t = (a - HAIRLINE[i][0]) / (HAIRLINE[i + 1][0] - HAIRLINE[i][0]);
      return HAIRLINE[i][1] + (HAIRLINE[i + 1][1] - HAIRLINE[i][1]) * t;
    }
  }
  return HAIRLINE[HAIRLINE.length - 1][1];
}
/** Hair coverage 0..1 on the scalp at H point (mm), ragged edge. */
export function hairCover(x, y, f) {
  const th = Math.atan2(x, f);
  // The sideburn is a narrow strip in front of the ear only.
  let line = hairlineY(th);
  const jag = 5 * (vnoise(th * 9 + 3, y * 0.05, 1.7) - 0.5) * 2 + 1.5 * (vnoise(th * 40, y * 0.3, 9.1) - 0.5) * 2;
  line += jag;
  return sstep(line - 2, line + 12, y);
}

// --- Hair strokes: tapered single hairs scattered in a local (along, across) frame (mm) ---------
export function hairStrokes(al, ac, seed, cellA = 4, cellC = 0.45, lenMin = 4, lenVar = 5, width = 0.13) {
  let best = 0;
  const ia = Math.floor(al / cellA);
  const ic = Math.floor(ac / cellC);
  for (let di = -2; di <= 0; di++) {
    for (let dj = -1; dj <= 1; dj++) {
      const a = ia + di;
      const c = ic + dj;
      const start = (a + hash3(a, c, seed)) * cellA;
      const len = lenMin + lenVar * hash3(a + 11, c, seed);
      const t = al - start;
      if (t < 0 || t > len) continue;
      const cc = (c + hash3(a, c + 7, seed)) * cellC + (hash3(a, c, seed + 3) - 0.5) * 0.18 * t;
      const w = width * (1 - 0.65 * (t / len));
      const v = (1 - sstep(w * 0.45, w, Math.abs(ac - cc))) * (0.7 + 0.3 * hash3(a, c, seed + 5));
      if (v > best) best = v;
    }
  }
  return best;
}

// --- Brows (spec 3.2 layer 7) --------------------------------------------------------------------
function browField(x, y, f, out) {
  const s = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  out[0] = 0;
  out[1] = 0;
  if (f < 60 || ax < 6 || ax > 58) return out;
  const t = (ax - 9.5) / 43.5;
  const tc = Math.min(1, Math.max(0, t));
  // Centre line: rising to the arch at x 38, falling to the tail; low and straight overall.
  const yc = 17.5 + 4.2 * Math.sin(Math.PI * Math.min(1, tc / 0.66) * 0.5) - 3.2 * sstep(0.66, 1, tc) - (s < 0 ? 1.0 : 0);
  const half = 4.6 * (1 - tc) ** 0.55 + 1.3;
  const dy = (y - yc) / half;
  // Ragged ends and edges.
  const rag = 0.25 * (vnoise(ax * 0.9, y * 0.9, s * 7) - 0.5);
  const inner = sstep(-0.12, 0.06, t + rag * 0.2);
  const outer = 1 - sstep(0.92, 1.08, t + rag * 0.2);
  const m = (1 - sstep(0.55, 1.15, Math.abs(dy) + rag)) * inner * outer;
  if (m <= 0) return out;
  // Hairs: streaks along the growth direction (up at the head of the brow, out and up along
  // the upper edge, out and down along the lower edge).
  const ang = (1 - tc) * 1.2 + tc * 0.25 + (dy > 0 ? 0.35 : -0.35) * tc;
  const dx = Math.cos(ang);
  const dyy = Math.sin(ang);
  const along = ax * dx + y * dyy;
  const across = -ax * dyy + y * dx;
  const hair = Math.max(hairStrokes(along, across, s > 0 ? 101 : 202, 6, 0.42, 5, 5, 0.15), 0.8 * hairStrokes(along + 2.7, across + 0.2, s > 0 ? 303 : 404, 6, 0.42, 5, 5, 0.15));
  out[0] = m;
  out[1] = hair;
  return out;
}

// --- Lips (spec 1.3, 3.2 layer 5) ----------------------------------------------------------------
const lipUpper = (ax) => (ax < 6 ? -62.2 - 0.9 * Math.exp(-((ax / 2.6) ** 2)) : -62.2 - 6.5 * ((ax - 6) / 19) ** 1.5);
const lipLower = (ax) => -77.3 + 8.6 * (ax / 25) ** 2.1;
const lipLine = (ax) => -67.9 - 0.9 * (ax / 25) ** 2;

const tmp2 = [0, 0];
const tmpC = [0, 0];
const la = [0, 0, 0];

/**
 * Shade one texel. p: H point (mm), n: normal, region, ao. Writes linear albedo into col,
 * returns [height mm, roughness] through hr.
 */
export function shadeSkin(x, y, f, nx, ny, nf, region, ao, col, hr) {
  const ax = Math.abs(x);
  const s = x >= 0 ? 1 : -1;
  const front = sstep(20, 60, f);
  col[0] = PAL.ref[0];
  col[1] = PAL.ref[1];
  col[2] = PAL.ref[2];
  let h = 0;
  let rough = 0.56;

  // 1. Zones.
  mix3(col, PAL.tan, 0.75 * front);
  const nose = g2(x, y, 0, -20, 9, 26);
  const cheekR = g2(ax, y, 44, -24, 14, 10);
  const ruddy = Math.min(1, 0.85 * nose + 0.75 * cheekR + 0.5 * g2(x, y, 0, 52, 40, 18));
  mix3(col, PAL.ruddy, 0.38 * ruddy * front);
  mix3(col, PAL.underEye, 0.3 * g2(ax, y, 30, -12, 10, 5) * front);
  // Paler under the jaw and on the neck; a tan line where the cowl sits.
  const under = sstep(-95, -125, y) * sstep(0.2, -0.6, ny);
  mul3(col, 1 + 0.07 * under);
  mul3(col, 1 + 0.05 * sstep(-120, -140, y));
  // Behind the ears, paler.
  mul3(col, 1 + 0.05 * g2(ax, y, 62, -20, 10, 25) * sstep(10, -10, f));
  // 2. Goggle tan: lighter and less red round the eyes.
  const gog = Math.exp(-(((ax - 32) / 22) ** 4) - ((y - 4) / 17) ** 4) * front;
  col[0] *= 1 + 0.02 * gog;
  col[1] *= 1 + 0.035 * gog;
  col[2] *= 1 + 0.04 * gog;
  // 3. Mottle and capillaries.
  const mot = fbm(x * 0.2, y * 0.2, f * 0.2) - 0.5;
  col[0] *= 1 + 0.07 * mot;
  col[1] *= 1 + 0.05 * (fbm(x * 0.17 + 9, y * 0.17, f * 0.17) - 0.5);
  const cap = vnoise(x * 1.3, y * 1.3, f * 1.3);
  col[1] *= 1 - 0.05 * sstep(0.6, 0.9, cap) * (nose + cheekR);
  h += 0.03 * mot;
  // 4. Sun freckles over the bridge and upper cheeks.
  const frM = Math.min(1, g2(x, y, 0, -10, 22, 12) + 0.8 * g2(ax, y, 36, -16, 16, 9)) * front;
  if (frM > 0.05) {
    cell(x * 0.45, y * 0.45, f * 0.45, tmpC);
    const r = (0.3 + 0.5 * tmpC[1]) * 0.45;
    if (tmpC[1] < 0.55 * frM && tmpC[0] < r) mul3(col, 1 - (0.06 + 0.1 * tmpC[1]) * (1 - tmpC[0] / r));
  }
  // 5. Lips.
  if (ax < 30 && y < -55 && y > -82 && f > 75) {
    const up = lipUpper(ax);
    const lo = lipLower(ax);
    const ml = lipLine(ax);
    const cornerFade = 1 - sstep(22, 26, ax);
    const inLip = sstep(up + 0.6, up - 0.6, y) * sstep(lo - 0.7, lo + 0.7, y) * cornerFade;
    if (inLip > 0) {
      mix3(col, PAL.lip, 0.7 * inLip);
      // Vertical creases converging on the lip line; dry flakes on the lower lip.
      const cr = Math.sin(x * 4.6 + 0.6 * Math.sin(y * 0.8)) * 0.5 + 0.5;
      h -= 0.06 * inLip * sstep(0.65, 1, cr) * (1 - g2(y, 0, ml, 0, 1.2, 1));
      const dry = sstep(0.55, 0.85, vnoise(x * 1.6, y * 1.6, 3)) * g2(x, y, 0, -73, 9, 2.5);
      mix3(col, PAL.lipDry, 0.35 * dry * inLip);
      rough = 0.42 - 0.12 * sstep(0.65, 1, cr) * inLip + 0.12 * dry;
    }
    // A slightly lighter rim just above the upper border.
    mul3(col, 1 + 0.05 * Math.exp(-(((y - up - 1.2) / 0.8) ** 2)) * cornerFade);
    // The lip line, darker into the corners.
    const lineM = Math.exp(-(((y - ml) / (0.7 + 0.3 * sstep(18, 24, ax))) ** 2)) * (1 - sstep(21, 25.5, ax));
    mix3(col, PAL.lipLine, 0.5 * lineM);
    h -= 0.15 * lineM;
  }
  // 6. Beard shadow and stubble.
  const lipsZone = ax < 27 && y < -60 && y > -79 ? sstep(lipUpper(ax) + 1, lipUpper(ax) - 1, y) * sstep(lipLower(ax) - 1.5, lipLower(ax) + 1, y) : 0;
  let beard = 0;
  if (y < -30) {
    const cheek = sstep(-32, -48, y) * sstep(70, 55, ax) * sstep(-5, 15, f);
    const chin = sstep(-78, -90, y) * sstep(10, 40, f);
    const upperLip = g2(x, y, 0, -55.5, 20, 3.5) * (1 - sstep(14, 22, ax)) * 0.6;
    const underJaw = sstep(-92, -105, y) * sstep(-0.1, -0.5, ny) * sstep(-130, -118, y);
    beard = Math.max(cheek * 0.5, chin * 0.9, upperLip * 0.85, underJaw * 0.55, sstep(-80, -95, y) * sstep(60, 40, ax) * sstep(0, 30, f) * 0.75);
    // Bare patches beside the lower lip; none on the lips.
    beard *= 1 - 0.8 * g2(ax, y, 12, -80, 5, 3);
    beard *= 1 - lipsZone;
    beard *= 0.85 + 0.3 * (vnoise(x * 0.3, y * 0.3, f * 0.3) - 0.5);
  }
  if (beard > 0.02) {
    mix3(col, PAL.beard, 0.32 * beard);
    // Single stubble hairs (two days): small dark dots elongated along the growth direction.
    cell(x * 1.25, y * 0.75, f * 1.25, tmpC);
    if (tmpC[1] < 0.85 * beard) {
      const k = 1 - sstep(0.2, 0.42, tmpC[0]);
      mix3(col, PAL.stubble, 0.42 * k);
      h += 0.04 * k;
    }
    rough = Math.max(rough, 0.62 * beard + rough * (1 - beard));
  }
  // 7. Brows.
  browField(x, y, f, tmp2);
  if (tmp2[0] > 0) {
    mix3(col, PAL.brow, 0.22 * tmp2[0]);
    mix3(col, PAL.brow, 0.8 * tmp2[0] * tmp2[1]);
    h += 0.12 * tmp2[0] * tmp2[1];
    rough = rough + (0.6 - rough) * tmp2[0];
  }
  // 8. Lids, the lash line and the waterline.
  if (region === REGION.lid || region === REGION.wet || (ax > 8 && ax < 60 && y > -22 && y < 26 && f > 60)) {
    lidAngles(s, x, y, f, la);
    const up = marginBeta(s, la[0], true);
    const lo = marginBeta(s, la[0], false);
    const inAlpha = sstep(EYE.alphaL + 0.15, EYE.alphaL - 0.1, la[0]) * sstep(EYE.alphaM - 0.15, EYE.alphaM + 0.1, la[0]);
    const aboveUp = la[1] - up;
    // Upper lid skin, the crease 5 mm above the margin, and the lash line.
    if (aboveUp > -0.05 && aboveUp < 0.7) {
      mix3(col, PAL.lid, 0.5 * inAlpha * (1 - sstep(0.3, 0.6, aboveUp)));
      const crease = Math.exp(-(((aboveUp - 0.36) / 0.06) ** 2)) * inAlpha;
      mul3(col, 1 - 0.12 * crease);
      h -= 0.15 * crease;
      const lash = (1 - sstep(0.0, 0.07, aboveUp)) * inAlpha;
      mix3(col, PAL.lash, 0.85 * lash);
    }
    const belowLo = lo - la[1];
    if (belowLo > -0.05 && belowLo < 0.3) {
      mix3(col, PAL.lid, 0.4 * inAlpha * (1 - sstep(0.12, 0.3, belowLo)));
      mix3(col, PAL.lash, 0.4 * (1 - sstep(0.0, 0.04, belowLo)) * inAlpha);
    }
    // Inner corner: pink and wet.
    const inner = sstep(EYE.alphaM + 0.25, EYE.alphaM - 0.05, la[0]) * sstep(0.3, 0.05, Math.abs(la[1] - (up + lo) / 2));
    mix3(col, PAL.wet, 0.5 * inner);
    // Fine lines under the eye and crow's feet at the outer corner.
    const under = sstep(0.06, 0.12, -la[1] + lo) * (1 - sstep(0.2, 0.45, -la[1] + lo));
    const ul = Math.sin(la[1] * 160 + la[0] * 8) * 0.5 + 0.5;
    h -= 0.05 * under * sstep(0.8, 1, ul) * inAlpha;
  }
  if (region === REGION.wet) {
    col[0] = PAL.wet[0];
    col[1] = PAL.wet[1];
    col[2] = PAL.wet[2];
    rough = 0.13;
  }
  // Crow's feet.
  if (ax > 44 && ax < 66 && y > -14 && y < 12 && f > 40) {
    const dx = ax - 47;
    const dy = y - 1;
    const r = Math.hypot(dx, dy);
    const ang = Math.atan2(dy, dx);
    const lines = Math.pow(Math.abs(Math.sin(ang * 5.5 + (s > 0 ? 0.3 : 0.9))), 30) * sstep(4, 7, r) * (1 - sstep(10, 15, r));
    mul3(col, 1 - 0.1 * lines);
    h -= 0.18 * lines;
  }
  // Forehead lines (broken), one frown line on his right.
  if (y > 30 && y < 70 && f > 50) {
    const brk = sstep(0.35, 0.6, vnoise(x * 0.08, y * 0.02, 4));
    const fl = (Math.exp(-(((y - 44 - 2 * Math.sin(x * 0.03)) / 0.9) ** 2)) + 0.7 * Math.exp(-(((y - 54 - 2 * Math.sin(x * 0.025 + 1)) / 0.9) ** 2))) * brk * (1 - sstep(30, 50, ax));
    mul3(col, 1 - 0.07 * fl);
    h -= 0.12 * fl;
  }
  if (x > 3 && x < 10 && y > 6 && y < 22 && f > 90) {
    const fr = Math.exp(-(((x - 6.5 + (y - 14) * 0.12) / 0.7) ** 2)) * g2(0, y, 0, 14, 1, 6);
    mul3(col, 1 - 0.08 * fr);
    h -= 0.12 * fr;
  }
  // Scar on the right cheekbone: 7 mm diagonal, paler, slightly raised.
  if (x > 36 && x < 52 && y > -32 && y < -14) {
    const u = (x - 44) * 0.8 + (y + 22) * 0.6;
    const v = -(x - 44) * 0.6 + (y + 22) * 0.8;
    const sc = Math.exp(-((v / 0.55) ** 2)) * (1 - sstep(2.8, 3.6, Math.abs(u)));
    mix3(col, [col[0] * 1.15, col[1] * 1.12, col[2] * 1.1], sc);
    h += 0.06 * sc;
  }
  // 9. Hairline and scalp.
  const cov = region === REGION.skin ? hairCover(x, y, f) : 0;
  if (cov > 0) {
    // Strands flowing down and back from the crown (a streak noise), single hairs at the edge.
    const th = Math.atan2(x, f);
    const st = vnoise(th * 60, y * 0.12, 2.2) * 0.6 + vnoise(th * 140, y * 0.25, 5.5) * 0.4;
    const hairC = [PAL.hairRoot[0], PAL.hairRoot[1], PAL.hairRoot[2]];
    mix3(hairC, PAL.hairMid, 0.5 * st);
    const edgeHairs = sstep(0.45, 0.75, st);
    mix3(col, hairC, Math.min(1, cov * (0.9 + 0.4 * edgeHairs)));
    rough = rough + (0.8 - rough) * cov;
    h += 0.08 * cov * st;
  }
  // 10. Dust in the creases, round the wings, at the hairline and in the brows.
  const dust = (0.15 + 0.1 * vnoise(x * 0.4, y * 0.4, f * 0.4)) * Math.min(1, (1 - ao) * 1.6 * front + 0.6 * g2(ax, y, 20, -44, 5, 5) + 0.5 * Math.exp(-(((cov - 0.3) / 0.25) ** 2)) * front);
  mix3(col, PAL.dust, Math.min(0.25, dust));
  rough += 0.08 * Math.min(1, dust * 4);
  // Ears.
  if (region === REGION.ear) {
    mix3(col, PAL.ruddy, 0.5);
    mul3(col, 0.55 + 0.45 * ao);
    mix3(col, PAL.dust, 0.18 * (1 - ao));
    rough = 0.6;
  }
  // Roughness by zone (spec 3.2), with noise so no area is one flat value.
  if (region === REGION.skin && cov < 0.5 && tmp2[0] < 0.3 && lipsZone < 0.3) {
    const zr = 0.56 - 0.08 * Math.min(1, nose * 1.3 + g2(x, y, 0, 50, 22, 14)) - 0.06 * g2(ax, y, 30, -8, 12, 8);
    rough = Math.max(rough, zr);
    if (y < -110 || f < 0) rough = Math.max(rough, 0.6);
  }
  rough += 0.05 * (vnoise(x * 0.5, y * 0.5, f * 0.5) - 0.5) * 2;
  hr[0] = h;
  hr[1] = Math.min(0.95, Math.max(0.1, rough));
  return col;
}

/**
 * Painted eye (levels without eye geometry, spec 3.2 layer 12): sclera, iris and lid line as
 * seen from the front, inside the lid margins. Returns false outside the opening.
 */
export function paintEye(x, y, f, col) {
  const s = x >= 0 ? 1 : -1;
  lidAngles(s, x, y, f, la);
  const up = marginBeta(s, la[0], true);
  const lo = marginBeta(s, la[0], false);
  if (la[1] > up || la[1] < lo || la[0] < EYE.alphaM || la[0] > EYE.alphaL) return false;
  // Gaze straight ahead; iris radius 5.9 on a 12 mm ball.
  const qx = x - s * EYE.cx;
  const qy = y - EYE.cy;
  const r = Math.hypot(qx, qy);
  const ir = 5.9;
  col[0] = PAL.sclera[0];
  col[1] = PAL.sclera[1];
  col[2] = PAL.sclera[2];
  mix3(col, PAL.scleraCorner, sstep(6, 11, r));
  if (r < ir + 0.4) {
    const t = r / ir;
    const iris = [PAL.irisMid[0], PAL.irisMid[1], PAL.irisMid[2]];
    mix3(iris, PAL.irisOuter, sstep(0.55, 1, t));
    mix3(iris, PAL.limbus, sstep(0.85, 1.02, t));
    mix3(col, iris, 1 - sstep(1.0, 1.07, t));
    if (t < 0.3) mix3(col, PAL.pupil, 1 - sstep(0.24, 0.3, t));
  }
  // Lid shadow under the upper margin.
  mul3(col, 0.55 + 0.45 * sstep(0, 0.25, up - la[1]));
  return true;
}

// --- Atlas bake ------------------------------------------------------------------------------------
/**
 * Rasterise triangles into UV space. Writes position, normal, ao and region per texel.
 */
function raster(mesh, size, buf, regionOverride = -1) {
  const { position: P, normal: N, uv: U, index: I, ao: A, region: R } = mesh;
  for (let t = 0; t < I.length; t += 3) {
    const i0 = I[t];
    const i1 = I[t + 1];
    const i2 = I[t + 2];
    const x0 = U[i0 * 2] * size - 0.5;
    const y0 = U[i0 * 2 + 1] * size - 0.5;
    const x1 = U[i1 * 2] * size - 0.5;
    const y1 = U[i1 * 2 + 1] * size - 0.5;
    const x2 = U[i2 * 2] * size - 0.5;
    const y2 = U[i2 * 2 + 1] * size - 0.5;
    const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(det) < 1e-12) continue;
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(size - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(size - 1, Math.ceil(Math.max(y0, y1, y2)));
    const reg = regionOverride >= 0 ? regionOverride : Math.max(R[i0], R[i1], R[i2]);
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const w0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / det;
        const w1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / det;
        const w2 = 1 - w0 - w1;
        if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
        const o = py * size + px;
        for (let k = 0; k < 3; k++) {
          buf.p[o * 3 + k] = w0 * P[i0 * 3 + k] + w1 * P[i1 * 3 + k] + w2 * P[i2 * 3 + k];
          buf.n[o * 3 + k] = w0 * N[i0 * 3 + k] + w1 * N[i1 * 3 + k] + w2 * N[i2 * 3 + k];
        }
        buf.ao[o] = A ? w0 * A[i0] + w1 * A[i1] + w2 * A[i2] : 1;
        buf.reg[o] = reg;
        buf.cov[o] = 1;
      }
    }
  }
}

const toSRGB = (v) => {
  v = Math.max(0, Math.min(1, v));
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
};

/**
 * Bake the skin atlas.
 * @param {object | object[]} mesh the mesh to rasterise, or several (coarser levels first: their
 *   larger eye windows need texels the finer level does not cover)
 * @param {{ position: Float32Array, normal: Float32Array, uv: Float32Array, index: Uint32Array }} [fill] the shell under the eye windows (painted eyes)
 * @param {number} size
 * @returns {{ size: number, albedo: Uint8Array, normal: Uint8Array, rough: Uint8Array }}
 */
export function bakeSkin(mesh, fill, size = 512) {
  const n = size * size;
  const buf = { p: new Float32Array(n * 3), n: new Float32Array(n * 3), ao: new Float32Array(n), reg: new Uint8Array(n), cov: new Uint8Array(n) };
  if (fill) raster(fill, size, buf, 4);
  for (const m of Array.isArray(mesh) ? mesh : [mesh]) raster(m, size, buf);
  const height = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  const col = [0, 0, 0];
  const hr = [0, 0];
  for (let i = 0; i < n; i++) {
    if (!buf.cov[i]) continue;
    const x = buf.p[i * 3];
    const y = buf.p[i * 3 + 1];
    const f = buf.p[i * 3 + 2];
    const reg = buf.reg[i];
    shadeSkin(x, y, f, buf.n[i * 3], buf.n[i * 3 + 1], buf.n[i * 3 + 2], reg === 4 ? REGION.skin : reg, buf.ao[i], col, hr);
    if (reg === 4) paintEye(x, y, f, col);
    height[i] = hr[0];
    albedo[i * 4] = toSRGB(col[0]);
    albedo[i * 4 + 1] = toSRGB(col[1]);
    albedo[i * 4 + 2] = toSRGB(col[2]);
    albedo[i * 4 + 3] = 255;
    rough[i * 4 + 1] = Math.round(hr[1] * 255);
    rough[i * 4 + 3] = 255;
  }
  // Tangent-space normal from the height (mm), slopes true to size via the texel spacing.
  const normal = new Uint8Array(n * 4);
  const dist = (a, b) => Math.hypot(buf.p[a * 3] - buf.p[b * 3], buf.p[a * 3 + 1] - buf.p[b * 3 + 1], buf.p[a * 3 + 2] - buf.p[b * 3 + 2]);
  for (let yy = 0; yy < size; yy++) {
    for (let xx = 0; xx < size; xx++) {
      const i = yy * size + xx;
      let nx = 0;
      let ny = 0;
      if (buf.cov[i]) {
        const l = xx > 0 && buf.cov[i - 1] ? i - 1 : i;
        const r = xx < size - 1 && buf.cov[i + 1] ? i + 1 : i;
        const d = yy > 0 && buf.cov[i - size] ? i - size : i;
        const u = yy < size - 1 && buf.cov[i + size] ? i + size : i;
        const du = dist(l, r);
        const dv = dist(d, u);
        if (du > 1e-4) nx = -(height[r] - height[l]) / du;
        if (dv > 1e-4) ny = -(height[u] - height[d]) / dv;
      }
      const len = Math.hypot(nx, ny, 1);
      normal[i * 4] = Math.round((nx / len) * 127.5 + 127.5);
      normal[i * 4 + 1] = Math.round((ny / len) * 127.5 + 127.5);
      normal[i * 4 + 2] = Math.round((1 / len) * 127.5 + 127.5);
      normal[i * 4 + 3] = 255;
    }
  }
  // Dilate every island 8 texels so mips and seams never pull in empty texels.
  dilate([albedo, normal, rough], buf.cov, size, 8);
  return { size, albedo, normal, rough };
}

function dilate(maps, cov, size, passes) {
  const c = Uint8Array.from(cov);
  for (let pass = 0; pass < passes; pass++) {
    const next = Uint8Array.from(c);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = y * size + x;
        if (c[i]) continue;
        let src = -1;
        if (x > 0 && c[i - 1]) src = i - 1;
        else if (x < size - 1 && c[i + 1]) src = i + 1;
        else if (y > 0 && c[i - size]) src = i - size;
        else if (y < size - 1 && c[i + size]) src = i + size;
        if (src < 0) continue;
        for (const m of maps) for (let k = 0; k < 4; k++) m[i * 4 + k] = m[src * 4 + k];
        next[i] = 1;
      }
    }
    c.set(next);
  }
}
