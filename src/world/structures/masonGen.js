/**
 * The nine tileable masonry layers (dressed stone, wind-eaten stone, rubble, mud brick, mud
 * plaster, timber, cloth) as pure functions: no three.js, so a worker and the tests run them.
 *
 * Channels (RGBA8): R, G = height slope dh/du, dh/dv (metres per metre, +-2, stored as a signed
 * square root so that gentle slopes keep their precision); B = tone (per
 * stone, per brick or fine grain, 0.5 = neutral) ; A = cavity (1 = open face, 0 = bottom of a
 * joint, pit or crack).
 * @module world/structures/masonGen
 */
import { mulberry32 } from '../../core/rng.js';

/** Layer numbers. */
export const LAYER = Object.freeze({ CHISEL: 0, CLAW: 1, RUBBED: 2, EATEN: 3, RUBBLE: 4, BRICK: 5, PLASTER: 6, TIMBER: 7, CLOTH: 8 });
/** Tile size of each layer, metres. */
export const TILE_M = Object.freeze([1.0, 1.0, 1.0, 1.0, 1.6, 1.6, 1.6, 0.8, 0.6]);
export const LAYERS = TILE_M.length;
/** Slope range stored in R and G. */
export const SLOPE_RANGE = 2;

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, v) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Add one octave of tileable value noise (cx by cy cells) to `h`. */
function octave(h, n, cx, cy, amp, rnd) {
  const g = new Float32Array(cx * cy);
  for (let i = 0; i < g.length; i++) g[i] = rnd() - 0.5;
  const X0 = new Int32Array(n), X1 = new Int32Array(n), SX = new Float32Array(n);
  for (let x = 0; x < n; x++) {
    const fx = (x / n) * cx;
    const x0 = Math.floor(fx);
    const t = fx - x0;
    X0[x] = x0 % cx;
    X1[x] = (x0 + 1) % cx;
    SX[x] = t * t * (3 - 2 * t);
  }
  for (let y = 0; y < n; y++) {
    const fy = (y / n) * cy;
    const y0 = Math.floor(fy);
    const t = fy - y0;
    const sy = t * t * (3 - 2 * t);
    const r0 = (y0 % cy) * cx, r1 = ((y0 + 1) % cy) * cx;
    for (let x = 0; x < n; x++) {
      const a = g[r0 + X0[x]] + (g[r0 + X1[x]] - g[r0 + X0[x]]) * SX[x];
      const b = g[r1 + X0[x]] + (g[r1 + X1[x]] - g[r1 + X0[x]]) * SX[x];
      h[y * n + x] += amp * (a + (b - a) * sy);
    }
  }
}

/** A fresh noise field: a list of [cellsX, cellsY, amplitude]. */
function field(n, list, rnd) {
  const h = new Float32Array(n * n);
  for (const [cx, cy, a] of list) octave(h, n, cx, cy, a, rnd);
  return h;
}

/** Nearest feature points of a tileable cellular field: F1 and F2 distances (cells). */
function cellular(n, c, rnd, sx = 1) {
  const cy = c, cx = Math.max(1, Math.round(c * sx));
  const px = new Float32Array(cx * cy), py = new Float32Array(cx * cy);
  for (let i = 0; i < px.length; i++) {
    px[i] = rnd();
    py[i] = rnd();
  }
  return (fx, fy) => {
    const u = fx * cx, v = fy * cy;
    const iu = Math.floor(u), iv = Math.floor(v);
    let f1 = 9, f2 = 9, id = 0;
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const k = ((((iv + j) % cy) + cy) % cy) * cx + ((((iu + i) % cx) + cx) % cx);
        const dx = iu + i + px[k] - u, dy = iv + j + py[k] - v;
        const d = dx * dx + dy * dy;
        if (d < f1) {
          f2 = f1;
          f1 = d;
          id = k;
        } else if (d < f2) f2 = d;
      }
    }
    cellular.f1 = Math.sqrt(f1);
    cellular.f2 = Math.sqrt(f2);
    return id;
  };
}

/**
 * Cut a groove (capsule with a rounded floor) into the wrapped height map.
 * @param {Float32Array} h @param {number} n @param {number} tile metres
 */
function groove(h, n, tile, x, y, a, len, w, d, lip = 0) {
  const px = tile / n;
  const ca = Math.cos(a), sa = Math.sin(a);
  const R = (len / 2 + w) / px;
  const ex = Math.ceil(Math.abs(ca) * R + Math.abs(sa) * (w / px) + 1), ey = Math.ceil(Math.abs(sa) * R + Math.abs(ca) * (w / px) + 1);
  const ix = Math.round(x / px), iy = Math.round(y / px);
  for (let j = -ey; j <= ey; j++) {
    for (let i = -ex; i <= ex; i++) {
      const dx = i * px, dy = j * px;
      const s = dx * ca + dy * sa;
      const t = -dx * sa + dy * ca;
      const es = Math.max(0, Math.abs(s) - len / 2) / w;
      const q = es * es + (t / w) * (t / w);
      if (q >= 1.35) continue;
      const k = (((iy + j) % n) + n) % n * n + ((((ix + i) % n) + n) % n);
      if (q < 1) {
        // Deeper where the tool bit in, running out at the far end.
        const run = 0.55 + 0.45 * (0.5 - s / len);
        h[k] = Math.min(h[k], -d * (1 - q) * run + h[k] * 0.35);
      } else if (lip > 0) h[k] += lip * (1.35 - q);
    }
  }
}

/** Courses of stones or bricks: a table of rows with their vertical joints (tile units 0..1). */
function courseTable(rows, perRow, jitterY, jitterX, bond, rnd) {
  const ys = [0];
  for (let r = 0; r < rows; r++) ys.push(ys[r] + 1 + (rnd() - 0.5) * jitterY);
  const H = ys[rows];
  for (let r = 0; r <= rows; r++) ys[r] /= H;
  const out = [];
  for (let r = 0; r < rows; r++) {
    const xs = [];
    const off = bond ? (r % 2) * 0.5 : rnd();
    const m = Math.max(2, Math.round(perRow + (rnd() - 0.5) * (bond ? 0 : 2.2)));
    for (let k = 0; k < m; k++) xs.push((((k + off + (rnd() - 0.5) * jitterX) / m) % 1 + 1) % 1);
    xs.sort((a, b) => a - b);
    out.push({ y0: ys[r], y1: ys[r + 1], xs, tone: xs.map(() => rnd()), deep: xs.map(() => rnd()), tilt: xs.map(() => [rnd() - 0.5, rnd() - 0.5]) });
  }
  return out;
}

/** Rows of stones of the rubble layer (the wall builder breaks its tops along them). */
export const rubbleCourses = () => courseTable(8, 5.2, 0.8, 0.55, false, mulberry32(0x3a50 + LAYER.RUBBLE * 7919));

/**
 * Height (metres) and tone of one layer. Generator: yields between slices of work.
 * @param {number} layer @param {number} n resolution
 * @returns {Generator<void, { h: Float32Array, tone: Float32Array, cavR: number, cavK: number }>}
 */
export function* masonLayer(layer, n) {
  const rnd = mulberry32(0x3a50 + layer * 7919);
  const tile = TILE_M[layer];
  const px = tile / n;
  const tone = new Float32Array(n * n).fill(0.5);
  let h;
  let cavR = 5;
  let cavK = 0.003;
  /** Copy a noise field into the tone. */
  const toneFrom = (f, k) => {
    for (let i = 0; i < tone.length; i++) tone[i] = clamp(tone[i] + f[i] * k, 0, 1);
  };
  if (layer === LAYER.CHISEL) {
    // Broad-chisel work: rows of short strokes, 2 to 3.5 cm apart, uneven depth, some missing.
    h = field(n, [[5, 5, 0.0022], [17, 17, 0.001], [64, 64, 0.0005], [170, 170, 0.0004]], rnd);
    yield;
    const a = 0.42;
    for (let row = -1.2; row < 1.2; row += 0.024 + rnd() * 0.012) {
      for (let s = -1.2; s < 1.2; s += 0.07 + rnd() * 0.13) {
        if (rnd() < 0.24) continue;
        const x = Math.cos(a) * s - Math.sin(a) * row, y = Math.sin(a) * s + Math.cos(a) * row;
        if (x < 0 || x >= 1 || y < 0 || y >= 1) continue;
        groove(h, n, tile, x, y, a + (rnd() - 0.5) * 0.22, 0.05 + rnd() * 0.14, 0.008 + rnd() * 0.007, 0.0008 + rnd() * rnd() * 0.0036, 0.0002);
      }
    }
    toneFrom(field(n, [[7, 7, 0.4], [40, 40, 0.3], [150, 150, 0.4]], rnd), 0.5);
  } else if (layer === LAYER.CLAW) {
    // Claw chisel: combs of five fine lines in short bands, and scattered point marks.
    h = field(n, [[6, 6, 0.002], [21, 21, 0.0008], [150, 150, 0.0005]], rnd);
    yield;
    for (let k = 0; k < 120; k++) {
      const x = rnd(), y = rnd();
      const a = -0.9 + (rnd() - 0.5) * 0.5 + (rnd() < 0.25 ? 1.3 : 0);
      const len = 0.04 + rnd() * 0.09;
      const d = 0.0007 + rnd() * 0.0016;
      for (let q = -2; q <= 2; q++) groove(h, n, tile, x - Math.sin(a) * q * 0.0085, y + Math.cos(a) * q * 0.0085, a, len * (0.8 + rnd() * 0.3), 0.0036, d * (0.7 + rnd() * 0.5));
    }
    yield;
    for (let k = 0; k < 420; k++) groove(h, n, tile, rnd(), rnd(), rnd() * TAU, 0.002 + rnd() * 0.006, 0.004 + rnd() * 0.004, 0.0006 + rnd() * rnd() * 0.004);
    toneFrom(field(n, [[9, 9, 0.4], [44, 44, 0.3], [150, 150, 0.4]], rnd), 0.5);
  } else if (layer === LAYER.RUBBED) {
    // Rubbed smooth: a slow swell, fine grain, a few scratches and lost grains.
    h = field(n, [[4, 4, 0.0028], [11, 11, 0.0014], [36, 36, 0.0005], [120, 120, 0.0004], [256, 256, 0.0003]], rnd);
    yield;
    for (let k = 0; k < 26; k++) groove(h, n, tile, rnd(), rnd(), 0.2 + (rnd() - 0.5) * 1.1, 0.05 + rnd() * 0.2, 0.0025, 0.0004 + rnd() * 0.0006);
    for (let k = 0; k < 160; k++) groove(h, n, tile, rnd(), rnd(), rnd() * TAU, 0.001 + rnd() * 0.01, 0.003 + rnd() * 0.005, 0.0004 + rnd() * rnd() * 0.004);
    toneFrom(field(n, [[6, 9, 0.4], [30, 44, 0.3], [170, 170, 0.45]], rnd), 0.5);
  } else if (layer === LAYER.EATEN) {
    // Wind-eaten: shallow connected hollows, 3 to 12 cm, drawn out along the bedding.
    const w1 = field(n, [[5, 5, 1], [13, 13, 0.5]], rnd), w2 = field(n, [[5, 5, 1], [13, 13, 0.5]], rnd);
    const mask = field(n, [[4, 6, 1], [9, 13, 0.6]], rnd);
    const bed = field(n, [[2, 19, 1], [4, 47, 0.7]], rnd);
    h = field(n, [[23, 31, 0.002], [70, 70, 0.0012], [190, 190, 0.0008]], rnd);
    yield;
    const ca = cellular(n, 13, rnd, 0.7), cb = cellular(n, 27, rnd, 0.7);
    for (let y = 0; y < n; y++) {
      if (y % 48 === 0) yield;
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const u = x / n + w1[i] * 0.045, v = y / n + w2[i] * 0.03;
        const m = sstep(-0.28, 0.35, mask[i]);
        ca(u, v);
        const A = 1 - sstep(0.12, 0.62, cellular.f1);
        cb(u, v);
        const B = 1 - sstep(0.1, 0.58, cellular.f1);
        h[i] += -0.011 * A * (0.3 + 0.7 * m) - 0.004 * B * m + 0.0045 * bed[i];
        tone[i] = clamp(0.5 + 0.28 * bed[i] - 0.16 * A * m + 0.2 * (w1[(i * 7) % (n * n)] * 0.2), 0, 1);
      }
    }
    cavR = 8;
    cavK = 0.008;
  } else if (layer === LAYER.RUBBLE || layer === LAYER.BRICK) {
    const brick = layer === LAYER.BRICK;
    const rows = brick ? courseTable(14, 4, 0.16, 0.12, true, rnd) : courseTable(8, 5.2, 0.8, 0.55, false, rnd);
    const wx = field(n, brick ? [[9, 9, 0.006], [40, 40, 0.004]] : [[7, 7, 0.03], [23, 23, 0.014], [60, 60, 0.005]], rnd);
    const wy = field(n, brick ? [[7, 5, 0.006], [40, 40, 0.004]] : [[7, 7, 0.028], [23, 23, 0.013], [60, 60, 0.005]], rnd);
    const wear = field(n, [[8, 8, 1], [22, 22, 0.8]], rnd);
    h = field(n, brick ? [[30, 30, 0.0018], [90, 90, 0.0016], [220, 220, 0.0012]] : [[16, 16, 0.006], [48, 48, 0.003], [160, 160, 0.0014]], rnd);
    yield;
    const joint = brick ? 0.007 : 0.011;
    const round = brick ? 0.013 : 0.034;
    const depth = brick ? 0.013 : 0.03;
    let r = 0;
    for (let y = 0; y < n; y++) {
      if (y % 40 === 0) yield;
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const u = ((x / n + wx[i]) % 1 + 1) % 1, v = ((y / n + wy[i]) % 1 + 1) % 1;
        while (v < rows[r].y0) r--;
        while (v >= rows[r].y1) r++;
        const R = rows[r];
        const xs = R.xs;
        let c = xs.length - 1;
        for (let q = 0; q < xs.length; q++) if (u >= xs[q]) c = q;
        if (u < xs[0]) c = xs.length - 1;
        const x0 = xs[c], x1 = xs[(c + 1) % xs.length];
        const wid = ((x1 - x0) % 1 + 1) % 1 || 1;
        const du = ((u - x0) % 1 + 1) % 1;
        const ax = Math.min(du, wid - du) * tile, ay = Math.min(v - R.y0, R.y1 - v) * tile;
        // Rounded-rectangle distance to the edge.
        const w = wear[i];
        const rr = round * (1 + 0.9 * w);
        const qx = Math.max(0, rr - ax), qy = Math.max(0, rr - ay);
        const e = Math.min(rr, rr - Math.hypot(qx, qy)) - joint * (1 + 0.8 * w);
        const face = sstep(-0.002, rr * 0.9, e);
        const D = R.deep[c];
        const lost = brick && D > 0.86 ? 0.007 : 0;
        const tl = R.tilt[c];
        const tilt = (tl[0] * (du / wid - 0.5) + tl[1] * ((v - R.y0) / (R.y1 - R.y0) - 0.5)) * (brick ? 0.006 : 0.03);
        h[i] = h[i] * (0.35 + 0.65 * face) + (face - 1) * depth + face * (tilt - lost - (brick ? 0.004 : 0.012) * D);
        tone[i] = face * (0.18 + 0.64 * R.tone[c]) + (1 - face) * 0.52 + h[i] * (brick ? 4 : 2);
      }
    }
    toneFrom(field(n, [[60, 60, 0.3], [200, 200, 0.4]], rnd), 0.35);
    cavR = brick ? 7 : 10;
    cavK = brick ? 0.007 : 0.014;
  } else if (layer === LAYER.PLASTER) {
    // Mud plaster: hand-smoothed swells, chopped straw, shrinkage cracks, small spalls.
    h = field(n, [[4, 4, 0.011], [9, 9, 0.007], [24, 24, 0.0026], [70, 70, 0.0012], [230, 230, 0.0009]], rnd);
    const w1 = field(n, [[8, 8, 1], [21, 21, 0.6], [70, 70, 0.25]], rnd), w2 = field(n, [[8, 8, 1], [21, 21, 0.6], [70, 70, 0.25]], rnd);
    const mask = field(n, [[4, 4, 1], [10, 10, 0.6]], rnd);
    toneFrom(field(n, [[5, 5, 0.7], [15, 15, 0.45], [60, 60, 0.3], [220, 220, 0.4]], rnd), 0.42);
    yield;
    const cel = cellular(n, 9, rnd);
    for (let y = 0; y < n; y++) {
      if (y % 48 === 0) yield;
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const u = x / n + w1[i] * 0.03, v = y / n + w2[i] * 0.03;
        cel(u, v);
        const e = (cellular.f2 - cellular.f1) * (tile / 9);
        const m = sstep(-0.18, 0.28, mask[i]);
        const c = (1 - sstep(0.0008, 0.0065, e)) * m;
        h[i] -= 0.0055 * c;
        // The edges of a cracked plate curl up a little.
        h[i] += 0.0022 * m * Math.exp(-e / 0.018);
        tone[i] = clamp(tone[i] - 0.3 * c, 0, 1);
      }
    }
    // Straw: pale flecks and the dark casts of lost ones.
    for (let k = 0; k < 900; k++) {
      const a = rnd() * TAU, len = 0.012 + rnd() * 0.035;
      const x = rnd() * n, y = rnd() * n;
      const cast = rnd() < 0.45;
      const m = Math.ceil(len / px);
      for (let s = 0; s < m; s++) {
        const i = ((Math.round(y + Math.sin(a) * s) % n) + n) % n * n + (((Math.round(x + Math.cos(a) * s) % n) + n) % n);
        tone[i] = clamp(tone[i] + (cast ? -0.16 : 0.2), 0, 1);
        h[i] += cast ? -0.0012 : 0.0008;
      }
    }
    cavR = 5;
    cavK = 0.004;
  } else if (layer === LAYER.TIMBER) {
    // Weathered palm-wood and scrub timber: grain along v, long checks, a few knots.
    const warp = field(n, [[3, 2, 1], [9, 4, 0.4]], rnd);
    const fine = field(n, [[90, 5, 1], [200, 9, 0.7]], rnd);
    const wide = field(n, [[22, 3, 1], [46, 4, 0.7]], rnd);
    h = new Float32Array(n * n);
    yield;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const xs = ((Math.round(x + warp[i] * 16) % n) + n) % n;
        const f = fine[y * n + xs], w = wide[y * n + xs];
        h[i] = 0.0022 * f + 0.003 * w;
        // Drying checks open where the slow grain runs lowest.
        const chk = sstep(0.3, 0.52, -w - 0.12 * f);
        h[i] -= 0.0065 * chk;
        tone[i] = clamp(0.5 + 0.34 * f + 0.3 * w - 0.2 * chk, 0, 1);
      }
    }
    cavR = 5;
    cavK = 0.004;
  } else {
    // Hand-woven cloth: a plain weave with slubs and a darker stripe now and then.
    const slubX = field(n, [[128, 4, 1], [60, 7, 0.6]], rnd), slubY = field(n, [[4, 128, 1], [7, 60, 0.6]], rnd);
    h = field(n, [[6, 6, 0.004], [15, 15, 0.002]], rnd);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        const wv = Math.sin((x / n) * TAU * 64) * Math.sin((y / n) * TAU * 64);
        h[i] += 0.0007 * wv + 0.0005 * (slubX[i] + slubY[i]);
        tone[i] = clamp(0.5 + 0.12 * wv + 0.26 * slubX[i] + 0.26 * slubY[i], 0, 1);
      }
    }
    cavR = 4;
    cavK = 0.003;
  }
  yield;
  return { h, tone, cavR: Math.max(2, Math.round((cavR * n) / 512)), cavK };
}

/** Pack a layer into RGBA8 (slopes, tone, cavity). Generator. */
export function* packLayer(layer, n, out, offset = 0) {
  const { h, tone, cavR: R, cavK } = yield* masonLayer(layer, n);
  const px = TILE_M[layer] / n;
  // Local mean (wrapped box blur) for the cavity.
  const tmp = new Float32Array(n * n), mean = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    let s = 0;
    const row = y * n;
    for (let i = -R; i <= R; i++) s += h[row + ((i + n) % n)];
    for (let x = 0; x < n; x++) {
      tmp[row + x] = s / (2 * R + 1);
      s += h[row + ((x + R + 1) % n)] - h[row + ((x - R + n) % n)];
    }
  }
  yield;
  for (let x = 0; x < n; x++) {
    let s = 0;
    for (let i = -R; i <= R; i++) s += tmp[((i + n) % n) * n + x];
    for (let y = 0; y < n; y++) {
      mean[y * n + x] = s / (2 * R + 1);
      s += tmp[((y + R + 1) % n) * n + x] - tmp[((y - R + n) % n) * n + x];
    }
  }
  yield;
  const b8 = (v) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));
  const enc = (s) => 0.50196 + 0.498 * Math.sign(s) * Math.sqrt(Math.min(1, Math.abs(s) / SLOPE_RANGE));
  // A little noise under one step hides the last of the banding.
  const dith = mulberry32(0x5eed + layer);
  for (let y = 0; y < n; y++) {
    if (y % 128 === 64) yield;
    const yu = ((y + 1) % n) * n, yd = ((y - 1 + n) % n) * n;
    for (let x = 0; x < n; x++) {
      const k = y * n + x;
      const o = offset + k * 4;
      out[o] = b8(enc((h[y * n + ((x + 1) % n)] - h[y * n + ((x - 1 + n) % n)]) / (2 * px)) + (dith() - 0.5) / 255);
      out[o + 1] = b8(enc((h[yu + x] - h[yd + x]) / (2 * px)) + (dith() - 0.5) / 255);
      out[o + 2] = b8(tone[k]);
      out[o + 3] = b8(1 - Math.max(0, mean[k] - h[k] - cavK * 0.12) / cavK);
    }
  }
  return out;
}
