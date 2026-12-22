/**
 * Baked skin maps for the Caller's head: albedo (sRGB), a tangent-space detail normal map and
 * roughness, all in one atlas laid out by headMesh.js. Every texel finds its 3D point by
 * rasterising the finest mesh into UV space and is painted from that point, so nothing depends on
 * the layout and nothing is mirrored (every noise is seeded over the whole head).
 *
 * Round 7: painted for the new surface, in its own millimetres. Form comes from the mesh and the
 * light; paint only shifts hue by zone (warm nose, cheeks and ears, a yellower forehead, a cooler
 * beard area) and adds what is too fine for the mesh.
 *
 * Pure module (typed arrays only), run in the bake worker.
 */
import { lidAngles, marginBeta, marginRadius, EYE } from './headLids.js';
import { lipLineY, lipBorderUpper, lipBorderLower } from './headSurface.js';
import { browLineY, browHalf, BROW_X } from './headBrow.js';
import { REGION } from './headMesh.js';
import { scalpLineD } from './hairGroom.js';

// --- Palette, sRGB hex -> linear -----------------------------------------------------------------
const lin = (h) => {
  const c = [(h >> 16) & 255, (h >> 8) & 255, h & 255].map((v) => v / 255);
  return c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
};
/** A little sun over a fair skin tone (v3: lighter; the hands and neck of the body are 8d6a54). */
const tan = (c) => [c[0] * 0.91, c[1] * 0.835, c[2] * 0.77];
export const PAL = {
  ref: tan(lin(0xb8957f)),
  sallow: tan(lin(0xb8977c)),
  ruddy: tan(lin(0xb67d6f)),
  flush: tan(lin(0xa85e55)),
  cool: tan(lin(0x9a8a82)),
  lid: tan(lin(0xaa8470)),
  under: tan(lin(0x9f7f74)),
  lip: tan(lin(0x96595d)),
  lipLine: lin(0x4c2c25),
  wet: lin(0x8a6a5e),
  caruncle: lin(0x9f6f64),
  stubble: lin(0x33271f),
  brow: lin(0x241a13),
  lash: lin(0x150f0b),
  lashRoot: lin(0x3b261d),
  hairRoot: lin(0x2c221c),
  hairMid: lin(0x3a2c22),
  mole: lin(0x5e3f30),
  sclera: lin(0xc9c2b8),
  scleraCorner: lin(0xa98479),
  // (Round 8: a quarter less colour, a grey-green.)
  irisOuter: lin(0x3e4541),
  irisMid: lin(0x6a7066),
  irisCollar: lin(0x7b6d51),
  limbus: lin(0x141b1a),
  pupil: lin(0x080605),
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
// Spec v2 6: a slight widow's peak, temple recess, a straight temple edge into a short square
// sideburn (y -8), a clean arc over and behind the ear, the nape at y -62.
const HAIRLINE = [
  [0, 74],
  [0.3, 70],
  [0.45, 70.5],
  [0.7, 60],
  [0.88, 50],
  [1.0, 30],
  [1.04, 0],
  [1.2, 0],
  [1.27, 30],
  [1.45, 41],
  [1.75, 38],
  [1.95, 15],
  [2.2, -32],
  [2.6, -58],
  [3.1416, -62],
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
  const jag = 2.2 * (vnoise(th * 9 + 3, y * 0.05, 1.7) - 0.5) * 2 + 1.2 * (vnoise(th * 40, y * 0.3, 9.1) - 0.5) * 2;
  line += jag;
  return sstep(line - 2, line + 12, y);
}

/**
 * Round 6: the painted scalp's cover: the groom's scalpCover (hairGroom.js, the same uneven root
 * line) averaged over +-6 mm round the head, so its near-vertical runs (the sideburn, the temple
 * corner) get a soft edge too (scalpCover ramps in y only), and with a wider ramp.
 */
const SC_TAPS = [-6, -3, 0, 3, 6];
function paintScalpCover(x, y, f) {
  const r = Math.hypot(x, f) || 1;
  let sum = 0;
  for (let i = 0; i < SC_TAPS.length; i++) {
    const k = SC_TAPS[i] / 3;
    // Rotate (x, f) about the vertical axis by k * 3 mm of arc.
    const ck = k === 0 ? 1 : Math.cos((k * 3) / r);
    const sk = k === 0 ? 0 : Math.sin((k * 3) / r);
    const xr = x * ck + f * sk;
    const fr = f * ck - x * sk;
    sum += sstep(-3, 10, scalpLineD(xr, y, fr));
  }
  return sum / SC_TAPS.length;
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

// --- Brows ---------------------------------------------------------------------------------------
function browField(x, y, f, out) {
  const s = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  out[0] = 0;
  out[1] = 0;
  if (f < 55 || ax < BROW_X[0] - 3 || ax > BROW_X[1] + 5) return out;
  const t = (ax - BROW_X[0]) / (BROW_X[1] - BROW_X[0]);
  const tc = Math.min(1, Math.max(0, t));
  const dy = (y - browLineY(ax, s)) / browHalf(ax, s);
  const rag = 0.3 * (vnoise(ax * 0.9, y * 0.9, s * 7) - 0.5);
  // A soft start at the head, a thin tail.
  const m = (1 - sstep(0.45, 1.12, Math.abs(dy) + rag)) * sstep(-0.05, 0.16, t + rag * 0.1) * (1 - sstep(0.9, 1.06, t + rag * 0.2));
  if (m <= 0) return out;
  const ang = (1 - tc) * 0.6 + tc * 0.1;
  const dx = Math.cos(ang);
  const dyy = Math.sin(ang);
  const along = ax * dx + y * dyy;
  const across = -ax * dyy + y * dx;
  out[0] = m;
  out[1] = Math.max(hairStrokes(along, across, s > 0 ? 101 : 202, 5, 0.4, 4, 4, 0.16), 0.8 * hairStrokes(along + 2.7, across + 0.2, s > 0 ? 303 : 404, 5, 0.4, 4, 4, 0.16));
  // (A 512 map cannot hold the single hairs, which came out as grain on Low: mostly their mean.)
  if (coarse) out[1] = 0.3 * out[1] + 0.45;
  return out;
}

const tmp2 = [0, 0];
const tmpC = [0, 0];
const la = [0, 0, 0];
/** Set while baking the far level's own map (no brow or lash cards there). */
let farBake = false;
let coarse = false;

/** Beard cover 0..1 at a point: upper lip, chin and jaw, fading out under the cheekbone. */
export function beardCover(x, y, f, ny) {
  if (y > -40) return 0;
  const ax = Math.abs(x);
  const lipTop = lipBorderUpper(ax);
  const lipLow = lipBorderLower(ax);
  // The cheek line: from the sideburn down in a soft curve to the mouth corner.
  const line = -50 - 0.26 * Math.max(0, 60 - ax);
  let b = sstep(line + 7, line - 17, y) * sstep(-14, 6, f);
  // The moustache: feathered all round, thinner in the philtrum and out toward the mouth's corners.
  if (ax < 34) {
    const w = 2.4 * (vnoise(x * 0.33 + 7, y * 0.33, 3.1) - 0.5) + 1.4 * (vnoise(x * 0.9, y * 0.9, 8.3) - 0.5);
    b = Math.max(b, 0.85 * sstep(-45.5, -55, y + 0.12 * ax + 2 * w) * (1 - 0.45 * g2(x, 0, 0, 0, 3, 1)) * sstep(32, 9, ax + 2.5 * w));
  }
  // Bare beside the lower lip, but for the tuft in the middle.
  b *= 1 - 0.75 * g2(ax, y, 13, -81, 6, 3.5);
  if (ax < 28 && f > 74) b *= Math.max(sstep(lipTop - 0.4, lipTop + 1.6, y), sstep(lipLow + 0.4, lipLow - 1.6, y));
  // Thins out down the throat.
  return b * (1 - 0.95 * sstep(-108, -126, y)) * (ny < -0.5 ? 0.8 : 1);
}

/**
 * Shade one texel. p: H point (mm), n: normal, region, ao. Writes linear albedo into col,
 * returns [height mm, roughness, beard cover] through hr.
 */
export function shadeSkin(x, y, f, nx, ny, nf, region, ao, col, hr) {
  const ax = Math.abs(x);
  const s = x >= 0 ? 1 : -1;
  const front = sstep(15, 55, f);
  col[0] = PAL.ref[0];
  col[1] = PAL.ref[1];
  col[2] = PAL.ref[2];
  let h = 0;
  let rough = 0.54;

  // 1. Zones: shifts of hue, hardly any of value.
  mix3(col, PAL.sallow, 0.42 * sstep(22, 48, y) * front);
  const noseM = g2(x, y, 0, -30, 12, 16) * sstep(80, 92, f);
  const tip = g2(x, y, 0, -37, 11, 8) * sstep(84, 96, f);
  const cheek = g2(ax, y, 42, -27, 16, 13) * sstep(40, 62, f);
  mix3(col, PAL.ruddy, Math.min(0.75, 0.42 * noseM + 0.2 * cheek + 0.28 * g2(x, y, 0, -100, 15, 9) * front + 0.04 * g2(x, y, 0, 12, 9, 9) * front));
  mix3(col, PAL.flush, 0.12 * tip + 0.05 * cheek);
  // Thin skin round the eyes: a little cooler under them, a little warmer on the lids.
  mix3(col, PAL.under, 0.3 * g2(ax, y, 29, -12, 13, 5) * front);
  // Paler under the jaw and down the throat, where the scarf sits.
  mul3(col, 1 + 0.05 * sstep(-108, -124, y));

  // The lower face of a grown man is cooler than his nose and cheeks.
  mix3(col, PAL.cool, 0.26 * sstep(-52, -84, y) * sstep(-20, 20, f) * (1 - 0.8 * g2(x, y, 0, -66, 24, 13)));

  // 2. Uneven tone: blotches at 20, 7, 4 and 2 mm, reds moving against yellows (round 8: the middle
  // sizes stronger, they are what is left of it at a metre and a half).
  const m1 = fbm(x * 0.055, y * 0.055, f * 0.055) - 0.5;
  const m2 = fbm(x * 0.15 + 3, y * 0.15, f * 0.15) - 0.5;
  const m3 = vnoise(x * 0.55 + 9, y * 0.55, f * 0.55) - 0.5;
  // (Round 9: over half of the 3 to 10 mm part moved to 1 to 2 mm, and the open forehead and cheeks are
  // the calmest: patches a centimetre across read as make-up.)
  const m4 = vnoise(x * 1.15 + 2, y * 1.15 + 6, f * 1.15) - 0.5;
  const red = 0.5 * (vnoise(x * 0.23 + 40, y * 0.23, f * 0.23) - 0.5) + 0.65 * (vnoise(x * 0.8 + 12, y * 0.8, f * 0.8) - 0.5);
  const calm = 1 - 0.4 * front * Math.max(g2(x, y, 0, 46, 46, 22), g2(ax, y, 40, -32, 22, 20));
  const c1 = 0.075 * m1 * calm;
  const c2 = 0.07 * m2 * calm;
  const c3 = 0.085 * m3 + 0.075 * m4;
  col[0] *= 1 + c1 + c2 + c3 + 0.02 * red;
  col[1] *= 1 + 1.1 * c1 + 1.2 * c2 + 1.15 * c3 - 0.13 * calm * red;
  col[2] *= 1 + 1.1 * c1 + 1.25 * c2 + 1.15 * c3 - 0.14 * calm * red;
  // Fine vessels by the nose and on the cheeks.
  const cap = vnoise(x * 1.1, y * 1.1, f * 1.1);
  const capM = sstep(0.62, 0.9, cap) * Math.min(1, cheek + tip + 0.6 * g2(ax, y, 16.5, -40, 5, 6) * front);
  col[1] *= 1 - 0.07 * capM;
  col[2] *= 1 - 0.07 * capM;
  // Sun freckles, light and scattered: thickest over the bridge and the tops of the cheeks, a few on the
  // forehead. Two sizes; every one its own strength, with a soft ragged edge (v3: they show at portrait
  // distance, where the first ones were lost).
  const frM = Math.min(1, 0.9 * g2(x, y, 0, -15, 21, 12) + g2(ax, y, 34, -21, 19, 11) + 0.22 * g2(x, y, 0, 42, 44, 22)) * front;
  if (frM > 0.04) {
    for (let k = 0; k < 2; k++) {
      const q = k ? 0.27 : 0.46;
      cell(x * q + 31 * k, y * q + 5, f * q, tmpC);
      const own = (tmpC[1] * 57.3) % 1;
      const r = (k ? 0.21 : 0.26) * (0.6 + 0.7 * own) * (0.85 + 0.5 * (vnoise(x * 1.6, y * 1.6, f * 1.6) - 0.5));
      if (tmpC[1] < (k ? 0.3 : 0.62) * frM) {
        const a = (0.16 + 0.3 * own) * (1 - sstep(0.35 * r, 1.15 * r, tmpC[0]));
        col[0] *= 1 - 0.7 * a;
        col[1] *= 1 - 0.95 * a;
        col[2] *= 1 - 1.2 * a;
      }
    }
  }
  // Two small moles and one tiny one.
  if (f > 20) {
    for (const [mx, my, mr] of [[47, -30, 0.85], [-34, -51, 0.7], [-17, -90, 0.5]]) {
      const md = Math.hypot(x - mx, y - my) / mr;
      if (md < 1.6) {
        const k = 1 - sstep(0.5, 1.4, md);
        mix3(col, PAL.mole, 0.62 * k);
        h += 0.08 * k;
      }
    }
  }

  // 3. Lips: a muted rose, darkest toward the line and the corners, no drawn border.
  let lip = 0;
  if (ax < 33 && y < -54 && y > -82 && f > 74) {
    const up = lipBorderUpper(ax);
    const lo = lipBorderLower(ax);
    const ml = lipLineY(ax);
    // The border breaks: it wanders by a millimetre and is lost in places.
    const wob = 0.9 * (vnoise(x * 0.34, 1.5, 5) - 0.5) + 0.7 * (vnoise(x * 1.1, y * 0.4, 5) - 0.5);
    const soft = 1.1 * vnoise(x * 0.27 + 20, y > ml ? 1.5 : 7.5, 9);
    lip = sstep(up + 0.9 + wob + soft, up - 1.5 + wob - soft, y) * sstep(lo - 1.6 + wob - soft, lo + 1.9 + wob + soft, y) * (1 - sstep(24, 28.2, ax));
    if (lip > 0) {
      mix3(col, PAL.lip, (farBake ? 0.5 : 0.7) * lip * (1 - 0.25 * sstep(14, 27, ax)) * (0.92 + 0.16 * (vnoise(x * 0.5, y * 0.5, 2) - 0.5)));
      mul3(col, 1 - (y > ml ? 0.2 : 0.13) * lip);
      if (y <= ml) mul3(col, 1 + 0.03 * lip * g2(x, y, 0, ml - 5, 13, 2.6));
      // Fine creases across the red, gathering toward the line.
      const w = x * 3.6 + 1.3 * Math.sin(y * 0.55 + x * 0.35) + 2 * vnoise(x * 0.4, y * 0.25, 8);
      const cr = Math.pow(0.5 + 0.5 * Math.sin(w), 3);
      h -= 0.035 * lip * cr;
      mul3(col, 1 - 0.045 * lip * cr);
      rough += ((y < ml ? 0.5 : 0.56) + 0.1 * cr - rough) * lip;
    }
    // The closed line, a soft dark thread; the corners tuck in.
    // (Round 9: uneven. Deepest under the middle and at the corners, nearly lost between, and it ends
    // inside the corner.)
    const deep = Math.max(gaussD(ax, 4.5), 0.2 * gaussD(ax - 21.6, 2.6), 0.35 + 0.35 * (vnoise(x * 0.45, 3.1, 6) - 0.2));
    const lm = gaussD(y - ml, 0.26 + 0.22 * deep) * (1 - sstep(15, 22.5, ax));
    mix3(col, PAL.lipLine, 0.8 * deep * lm);
    // The corners sink in: a soft shade that runs out past the line's end.
    // (v3: and the upper lip shades the lower where they touch.)
    mul3(col, 1 - 0.14 * lip * gaussD(y - ml + 0.7, 1));
    mul3(col, 1 - 0.07 * g2(ax, y, 27.2, ml - 0.3, 2.6, 2.2) - 0.04 * g2(ax, y, 29.4, ml - 3, 5.5, 5.5));
  }

  // 4. Beard: a cool cast under the skin and two days of stubble.
  const beard = region === REGION.skin ? beardCover(x, y, f, ny) * (1 - lip) * (0.82 + 0.36 * (vnoise(x * 0.22, y * 0.22, f * 0.22) - 0.5)) : 0;
  if (beard > 0.01) {
    mix3(col, PAL.cool, 0.38 * beard);
    mul3(col, 1 - 0.15 * beard * (1 + 0.7 * (vnoise(x * 1.9, y * 1.5, f * 1.9) - 0.5)));
    // Hair ends as a soft grain (seen from a metre or two); close up the shader draws them.
    cell(x * 2.3, y * 1.9, f * 2.3, tmpC);
    if (tmpC[1] < 0.75 * beard) mix3(col, PAL.stubble, (0.16 + 0.2 * hash3(Math.floor(x * 5), Math.floor(y * 5), 3)) * (1 - sstep(0.12, 0.5, tmpC[0])));
    rough += (0.6 - rough) * beard * 0.8;
  }

  // 5. Brows: the soft shadow of the hairs' roots; the cards (headEye.js) carry the hairs.
  browField(x, y, f, tmp2);
  const brow = tmp2[0];
  if (brow > 0) {
    mix3(col, PAL.hairMid, (farBake ? 0.85 : 0.42) * brow);
    mix3(col, PAL.brow, (farBake || coarse ? 0.6 : 0.42) * brow * tmp2[1]);
    rough += (0.62 - rough) * brow;
  }

  // 6. Lids: lash line, crease, the pink corner.
  if (region === REGION.lid || (region === REGION.skin && ax > 8 && ax < 58 && y > -20 && y < 24 && f > 58)) {
    lidAngles(s, x, y, f, la);
    const a = Math.min(EYE.alphaL, Math.max(EYE.alphaM, la[0]));
    const t = (a - EYE.alphaM) / (EYE.alphaL - EYE.alphaM);
    const up = marginBeta(s, a, true);
    const lo = marginBeta(s, a, false);
    const rM = marginRadius(a);
    const near = region === REGION.skin ? 1 - sstep(rM + 2, rM + 7, la[2]) : 1;
    const inA = sstep(EYE.alphaL + 0.2, EYE.alphaL - 0.08, la[0]) * sstep(EYE.alphaM - 0.18, EYE.alphaM + 0.08, la[0]) * near;
    const above = (la[1] - up) * EYE.lidR;
    const below = (lo - la[1]) * EYE.lidR;
    if (above > -1 && above < 9) {
      mix3(col, PAL.lid, 0.3 * inA * (1 - sstep(2, 6, above)));
      // Roots of the upper lashes: dark, thicker toward the outer half.
      mix3(col, PAL.lashRoot, (0.3 + 0.42 * sstep(0.5, 0.95, t)) * inA * sstep(EYE.alphaL + 0.03, EYE.alphaL - 0.05, la[0]) * sstep(0.1, 0.4, t) * (1 - sstep(0.1, 0.45 + 0.3 * t, above)));
      // The crease under the fold.
      const cy = 2.5 - 0.6 * sstep(0.55, 0.95, t);
      const cr = gaussD(above - cy, 0.7) * inA * sstep(0.1, 0.3, t) * (1 - sstep(0.88, 1, t));
      mul3(col, 1 - 0.2 * cr);
      h -= 0.12 * cr;
      // Fine cross lines on the thin skin.
      h -= 0.015 * inA * sstep(0.7, 1, Math.sin(above * 5.2 + 2 * vnoise(x * 0.5, y * 0.5, 3)));
    }
    if (below > -1 && below < 6) {
      mix3(col, PAL.lid, 0.3 * inA * (1 - sstep(1, 4, below)));
      // (No line along the lower lid: only its lashes, and those from the middle outward.)
      mix3(col, PAL.lash, 0.1 * inA * sstep(EYE.alphaL + 0.03, EYE.alphaL - 0.05, la[0]) * (1 - sstep(0.1, 0.6, below)) * sstep(0.45, 0.8, t));
      h -= 0.02 * inA * sstep(1.2, 2.5, below) * sstep(0.75, 1, Math.sin(below * 3.6 + x * 0.25));
    }
    const inner = sstep(EYE.alphaM + 0.12, EYE.alphaM - 0.04, la[0]) * sstep(0.22, 0.04, Math.abs(la[1] - (up + lo) / 2)) * near;
    mix3(col, PAL.caruncle, 0.4 * inner);
    if (region === REGION.lid && la[1] < (up + lo) / 2) mix3(col, PAL.wet, 0.3);
    if (region === REGION.lid && la[1] >= (up + lo) / 2) mix3(col, PAL.lashRoot, (0.45 + 0.4 * sstep(0.5, 0.95, t)) * sstep(0.18, 0.45, t));
  }
  if (region === REGION.wet) {
    lidAngles(s, x, y, f, la);
    const a = Math.min(EYE.alphaL, Math.max(EYE.alphaM, la[0]));
    const upper = la[1] > (marginBeta(s, a, true) + marginBeta(s, a, false)) / 2;
    const corner = sstep(EYE.alphaM + 0.5, EYE.alphaM + 0.3, la[0]);
    col[0] = PAL.wet[0];
    col[1] = PAL.wet[1];
    col[2] = PAL.wet[2];
    // The upper edge is the dark root of the lashes; only the lower shows a wet line.
    if (upper) mix3(col, PAL.lashRoot, 0.78 * (1 - corner));
    else mix3(col, PAL.caruncle, 0.25 * (1 - corner));
    mix3(col, PAL.caruncle, corner);
    // (The lower rim is wet in places, not one smooth band.)
    const wb = vnoise(x * 1.3, y * 1.3 + 2, f * 1.3) - 0.5;
    if (!upper) mul3(col, 1 + 0.3 * wb);
    rough = upper ? 0.4 : 0.27 + 0.3 * wb;
  }

  // 7. Lines that only show in raking light: forehead, between the brows, at the outer corners.
  if (y > 28 && y < 66 && f > 50) {
    const brk = sstep(0.35, 0.65, vnoise(x * 0.07, y * 0.03, 4));
    const fl = (gaussD(y - 41 - 1.8 * Math.sin(x * 0.045), 1.2) + 0.7 * gaussD(y - 51 - 2 * Math.sin(x * 0.04 + 1), 1.3)) * brk * (1 - sstep(26, 44, ax));
    h -= 0.045 * fl;
    mul3(col, 1 - 0.02 * fl);
  }
  if (ax > 45 && ax < 62 && y > -10 && y < 9 && f > 45) {
    const r = Math.hypot(ax - 46, y);
    const ln = Math.pow(Math.abs(Math.sin(Math.atan2(y, ax - 46) * 5 + s)), 9) * sstep(3, 6, r) * (1 - sstep(9, 14, r));
    h -= 0.04 * ln;
  }
  // The fold beside the wing, warm and soft.
  if (ax > 11.5 && ax < 25 && y < -31 && y > -50 && f > 76) mix3(col, PAL.flush, 0.16 * gaussD(Math.hypot(ax - 9.3, (y + 38) / 1.35) - 7.2, 1.5));

  // 8. Scalp: the paint follows the groom's own root line.
  // Down the nape the roots thin out over 30 mm instead of ending on a line.
  const cov0 = region === REGION.skin && y > -100 ? paintScalpCover(x, y, f) * (1 - (1 - sstep(-66, -30, y)) * sstep(-10, -40, f) * 0.75) : 0;
  const cov = cov0 > 0 ? Math.min(1, cov0 * (0.9 + 0.2 * vnoise(x * 0.35 + 4, y * 0.35, f * 0.35))) : 0;
  if (cov > 0.001) {
    // (Round 8: noise in head space, in mm: by azimuth it drew upright bars down the nape.)
    const st = fbm(x * 0.16, y * 0.09 + 2.2, f * 0.16);
    const hc = [PAL.hairRoot[0], PAL.hairRoot[1], PAL.hairRoot[2]];
    mix3(hc, PAL.hairMid, 0.35 * st);
    mix3(col, hc, 0.88 * Math.pow(cov, 1.25));
    rough += (0.8 - rough) * cov;
  }
  // Behind the ears and down the nape the skin sits in the hair's shade.
  {
    const nape = sstep(0, -26, f) * (1 - sstep(10, 40, y));
    mix3(col, PAL.hairRoot, 0.22 * nape);
    mul3(col, 1 - 0.2 * nape);
  }

  // 9. Ears: the face's tone, warmer where they are thin.
  if (region === REGION.ear) {
    mix3(col, PAL.ruddy, 0.35);
    mix3(col, PAL.flush, 0.06 + 0.26 * (1 - ao));
    mul3(col, 0.7 + 0.3 * ao);
    rough = 0.55;
  }

  // 10. Sheen: an oilier forehead and nose, matt cheeks and jaw, broken at two scales.
  if (region === REGION.skin && lip < 0.3 && brow < 0.4 && cov < 0.5) {
    rough = 0.56;
    rough += (0.44 - rough) * Math.max(sstep(24, 40, y) * (1 - sstep(24, 46, ax)), g2(x, y, 0, 14, 12, 12)) * front;
    rough += (0.42 - rough) * Math.min(1, 1.3 * noseM);
    rough += (0.5 - rough) * g2(ax, y, 44, -18, 12, 8);
    rough += (0.62 - rough) * Math.min(1, beard);
    rough += (0.6 - rough) * sstep(-104, -122, y);
    if (f < 0) rough = Math.max(rough, 0.6);
  }
  rough += 0.11 * (vnoise(x * 0.24, y * 0.24, f * 0.24) - 0.5) * 2 + 0.12 * (vnoise(x * 1.1 + 5, y * 1.1, f * 1.1) - 0.5) * 2;

  // 11. Skin relief (the nostril lining is darkened by the skin shader, from its occlusion): pores (denser and deeper on the nose and cheeks) over a fine net of lines.
  if (region === REGION.skin || region === REGION.ear) {
    const por = 0.45 + 0.55 * Math.min(1, noseM + cheek + 0.7 * g2(x, y, 0, 40, 34, 18) + 0.6 * g2(x, y, 0, -98, 16, 10));
    cell(x * 1.15, y * 1.15, f * 1.15, tmpC);
    const pit = 1 - sstep(0.1, 0.42, tmpC[0]);
    h -= 0.1 * por * pit * (0.4 + 0.6 * tmpC[1]) * (1 - lip) * (1 - cov);
    mul3(col, 1 - 0.13 * por * pit * (1 - cov));
    h += 0.03 * (vnoise(x * 1.7, y * 1.7, f * 1.7) - 0.5) * (1 - cov);
    h += 0.07 * m3 + 0.22 * m2 * (1 - cov);
  }
  // 12. Low down the back of the neck the atlas is stretched (a texel is many millimetres tall):
  // anything fine there showed as upright bars, so the paint goes plain (round 8).
  const plain = region === REGION.skin ? sstep(-8, -34, f) * sstep(-62, -86, y) : 0;
  if (plain > 0) {
    const b = [PAL.ref[0], PAL.ref[1], PAL.ref[2]];
    const nape = sstep(0, -26, f);
    mix3(b, PAL.hairRoot, 0.22 * nape);
    mul3(b, 1 - 0.2 * nape);
    mix3(col, b, plain);
    h *= 1 - plain;
    rough += (0.62 - rough) * plain;
  }
  hr[2] = beard * (1 - plain);
  // The lower lip carries the stronger half of the mask (the wet light sits there).
  hr[3] = lip * (y < lipLineY(ax) ? 1 : 0.55);
  hr[0] = h;
  hr[1] = Math.min(0.95, Math.max(0.1, rough));
  return col;
}
const gaussD = (d, s) => Math.exp(-((d / s) ** 2));

/**
 * Painted eye (the far levels have no eye geometry): the white, iris and lash line as seen from
 * the front, inside the lid margins. Returns false outside the opening.
 */
export function paintEye(x, y, f, col) {
  const s = x >= 0 ? 1 : -1;
  lidAngles(s, x, y, f, la);
  const a = Math.min(EYE.alphaL, Math.max(EYE.alphaM, la[0]));
  const up = marginBeta(s, a, true);
  const lo = marginBeta(s, a, false);
  if (la[1] > up + 0.02 || la[1] < lo - 0.02) return false;
  const r = Math.hypot(x - s * EYE.cx, y - EYE.cy);
  for (let i = 0; i < 3; i++) col[i] = PAL.sclera[i] * 0.62;
  mix3(col, PAL.scleraCorner, 0.7 * sstep(6.5, 12, r));
  const t = r / EYE.irisR;
  if (t < 1.07) {
    const iris = [PAL.irisMid[0], PAL.irisMid[1], PAL.irisMid[2]];
    mix3(iris, PAL.irisOuter, sstep(0.5, 1, t));
    mix3(iris, PAL.limbus, 0.8 * sstep(0.78, 1.02, t));
    mul3(iris, 0.6); // (v3: as dark as the real iris is drawn; pale, they stared)
    mix3(col, iris, 1 - sstep(1.0, 1.07, t));
    mix3(col, PAL.pupil, 1 - sstep(0.26, 0.34, t));
  }
  // Under the lid's shadow, a dark lash line on the margin.
  mul3(col, 0.3 + 0.7 * sstep(0, 0.55, up - la[1]));
  mix3(col, PAL.lash, 0.85 * (1 - sstep(0.03, 0.13, up - la[1])));
  mul3(col, 0.75 + 0.25 * sstep(0, 0.1, la[1] - lo));
  return true;
}

// --- Atlas bake ------------------------------------------------------------------------------------
/** Rasterise triangles into UV space: position, normal, ao and region per texel. */
function raster(mesh, size, buf) {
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
    const reg = Math.max(R[i0], R[i1], R[i2]);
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
        buf.ao[o] = w0 * A[i0] + w1 * A[i1] + w2 * A[i2];
        buf.reg[o] = reg;
        buf.cov[o] = 1;
      }
    }
  }
}

const SRGB = Uint8Array.from({ length: 4097 }, (_, i) => {
  const v = i / 4096;
  return Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055));
});
const toSRGB = (v) => SRGB[Math.max(0, Math.min(4096, Math.round(v * 4096)))];

/**
 * Bake the skin atlas from a mesh.
 * @param {object} mesh a buildHead() level
 * @param {number} size
 * @param {{ far?: boolean }} [opts] far: the far level's own map (brows and lashes are paint only)
 * @returns {{ size: number, albedo: Uint8Array, normal: Uint8Array, rough: Uint8Array }} rough: G
 *   roughness, R beard cover (the skin shader draws the hairs' ends close up)
 */
export function bakeSkin(mesh, size = 512, opts = {}) {
  farBake = !!opts.far;
  coarse = size <= 512;
  const n = size * size;
  const buf = { p: new Float32Array(n * 3), n: new Float32Array(n * 3), ao: new Float32Array(n), reg: new Uint8Array(n), cov: new Uint8Array(n) };
  raster(mesh, size, buf);
  const height = new Float32Array(n);
  const albedo = new Uint8Array(n * 4);
  const rough = new Uint8Array(n * 4);
  const col = [0, 0, 0];
  const hr = [0, 0, 0, 0];
  for (let i = 0; i < n; i++) {
    if (!buf.cov[i]) continue;
    const x = buf.p[i * 3];
    const y = buf.p[i * 3 + 1];
    const f = buf.p[i * 3 + 2];
    const reg = buf.reg[i];
    shadeSkin(x, y, f, buf.n[i * 3], buf.n[i * 3 + 1], buf.n[i * 3 + 2], reg === REGION.eyeCap ? REGION.lid : reg, buf.ao[i], col, hr);
    if (reg === REGION.eyeCap && paintEye(x, y, f, col)) hr[1] = 0.25;
    height[i] = hr[0];
    albedo[i * 4] = toSRGB(col[0]);
    albedo[i * 4 + 1] = toSRGB(col[1]);
    albedo[i * 4 + 2] = toSRGB(col[2]);
    albedo[i * 4 + 3] = 255;
    rough[i * 4] = Math.round(255 * hr[2]);
    rough[i * 4 + 1] = Math.round(hr[1] * 255);
    rough[i * 4 + 2] = Math.round(hr[3] * 255);
    rough[i * 4 + 3] = 255;
  }
  farBake = false;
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
