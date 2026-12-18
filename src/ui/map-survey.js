/**
 * Chart survey: the pure half of the map package. No DOM, no ctx.
 *
 * It samples the real `heightAt` / `surfaceAt` / `regionAt` into grids (heights 1025²,
 * classes 513²), derives curvature and cast-shadow excess, and shades RGBA pixels:
 *   - the chart sheet (paper, washes, relief, contours, crests, water), in row bands;
 *   - tiles of any world rectangle at any resolution (zoomed chart, minimap detail), either
 *     from the grids (bicubic) or from fresh `heightAt` samples with their own shadows;
 *   - hachure strokes: rows of short pen strokes down the fall line of steep rock, seeded
 *     along contours at a fixed pixel pitch, so they read as a fringe on the faces.
 *
 * This file is also the Web Worker entry (`new Worker(new URL('./map-survey.js', ...))`):
 * when loaded in a worker it answers `sample`, `grids`, `sheet` and `tile` messages. On the
 * main thread `createChartSurvey` runs the same stages in time slices as a fallback.
 * @module ui/map-survey
 */
import { heightAt, surfaceAt, regionAt, REGIONS } from '../world/heightfield.js';
import { mulberry32, hash2 } from '../core/rng.js';

/** Conventions and fixed sizes (PLAN 6, WP2 spec 9). North is -z, east is +x. */
export const CONV = Object.freeze({
  /** charted half size, metres (ctx.world.CHART_HALF wins when present) */
  HALF: 6000,
  /** height nodes per side (11.7 m apart) */
  HEIGHT_NODES: 1025,
  /** region / surface nodes per side (23.4 m apart); (HEIGHT_NODES - 1) = 2 (CLASS_NODES - 1) */
  CLASS_NODES: 513,
  /** fog cells per side */
  FOG_N: 256,
  /** relief pixels per side at k = 1 */
  BASE_RELIEF: 1024,
  /** paper margin around the relief at k = 1, sheet pixels */
  BASE_MARGIN: 96,
  /** fog ramp width, metres */
  FOG_RAMP: 93.75,
  /** reveal a new disc after this much travel, metres */
  STAMP_STEP: 20,
  REVEAL_FOOT: 350,
  REVEAL_RIDE: 700,
  /** radius of the disc around First Camp that is seen from the start, metres */
  CAMP_SEEN: 200,
});

/** Surface classes in the S grid. */
export const SURFACE = Object.freeze({ SAND: 0, ROCK: 1, SALT: 2, WATER: 3 });
const SURFACE_CODE = { sand: 0, rock: 1, salt: 2, water: 3 };

// Palette (sRGB 0..255).
export const PAPER = [233, 220, 192];
const INK_MUL = [91 / 255, 64 / 255, 40 / 255];
const HILITE = [251, 243, 223];
const CONTOUR = [107, 74, 46];
const LETTER = [62, 42, 24];
const BURN = [138, 106, 68];
const WATER_RGB = [78, 106, 102];
const WATER_LINE = [150, 172, 160];
const ROCK_TINT = [176, 146, 112];

/** Region washes by region id (WP2 spec 9.2), with a name fallback for other id schemes. */
const WASH = {
  erg: ['#E3C690', 0.16],
  kessamir: ['#C9A27E', 0.18],
  saltglass: ['#F2EEE2', 0.3],
  ribs: ['#D9CDB0', 0.14],
  ashen: ['#A89C90', 0.2],
  narrows: ['#C9946A', 0.18],
  tharn: ['#A9B48C', 0.18],
  emberfall: ['#D08A5E', 0.2],
};
const WASH_BY_NAME = {
  'The Vael Erg': 'erg',
  'Kessamir Reach': 'kessamir',
  'Saltglass Pan': 'saltglass',
  'The Ribs': 'ribs',
  'Ashen Stair': 'ashen',
  'Windcut Narrows': 'narrows',
  'Tharn Hollow': 'tharn',
  'Emberfall Shelf': 'emberfall',
};

/** Cast shadows: light rises 0.5 m per metre toward the north-west; march this far. */
const RISE = 0.5;
const SHADOW_STEPS = 40;
/** Excess height (m) over which a cast shadow fades in: small keeps the edge crisp. */
const SHADOW_SOFT = 7;
/** Hand-drawn wobble of the relief, metres, and its two wavelengths. */
const WOB_M = 14;
const WOB_F1 = 1 / 445;
const WOB_F2 = 1 / 129;

const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

/** @param {string} hex '#RRGGBB' @returns {number[]} */
function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// ---------------------------------------------------------------------------------------
// Geometry, shading, contours

/**
 * World position to chart pixel (relief image). (0, 0) is the centre; -z (north) is up.
 * @param {number} x metres east
 * @param {number} z metres south
 * @param {number} size relief pixels per side
 * @param {number} half charted half size, metres
 * @param {{u: number, v: number}} out
 * @returns {{u: number, v: number}}
 */
export function chartPixel(x, z, size, half, out) {
  out.u = ((x + half) / (2 * half)) * size;
  out.v = ((z + half) / (2 * half)) * size;
  return out;
}

/**
 * Hill-shade value of a slope: 0 on flat ground, positive when lit (north-west key light,
 * 45° up, plus a fill from the north), negative in shade. Vertical exaggeration 2.
 * @param {number} gx dh/dx
 * @param {number} gz dh/dz
 * @returns {number}
 */
export function hillShade(gx, gz) {
  let nx = -2 * gx;
  let ny = 1;
  let nz = -2 * gz;
  const il = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
  nx *= il;
  ny *= il;
  nz *= il;
  const shade = 0.7 * (nx * -0.5 + ny * 0.7071 + nz * -0.5) + 0.3 * (ny * 0.866 + nz * -0.5);
  return (shade - (0.7 * 0.7071 + 0.3 * 0.866)) * 1.6;
}

/**
 * Contour ink alpha at a point: minor lines every 20 m, index lines every 100 m, about one
 * output pixel wide whatever the slope. Lines fade in smoothly with slope (no hard cut, so
 * they never break into dots on gentle ground) and minor lines fade where they would crowd
 * closer than about four pixels. 0 on flat ground.
 * @param {number} h height, metres
 * @param {number} gx dh/dx
 * @param {number} gz dh/dz
 * @param {number} mpp metres per output pixel
 * @returns {number} 0..0.45
 */
export function contourAlpha(h, gx, gz, mpp) {
  const slope = Math.sqrt(gx * gx + gz * gz);
  if (slope < 0.003) return 0;
  const fade = smoothstep(0.003, 0.012, slope);
  const run = Math.max(slope * mpp, 1e-4);
  const t20 = h / 20;
  const d20 = (Math.abs(t20 - Math.round(t20)) * 20) / run;
  const t100 = h / 100;
  const d100 = (Math.abs(t100 - Math.round(t100)) * 100) / run;
  const crowd = smoothstep(2.5, 6, 20 / run);
  const minor = (1 - smoothstep(0.45, 1.15, d20)) * 0.22 * crowd;
  const major = (1 - smoothstep(0.7, 1.6, d100)) * 0.45 * smoothstep(1.5, 3, 100 / run);
  return Math.max(minor, major) * fade;
}

/**
 * Value noise on a 256-periodic lattice, smooth, in [-1, 1].
 * @param {number} seed
 * @returns {(x: number, y: number) => number}
 */
export function createValueNoise(seed) {
  const rand = mulberry32(seed);
  const table = new Float32Array(65536);
  for (let i = 0; i < table.length; i++) table[i] = rand() * 2 - 1;
  return function valueNoise(x, y) {
    const xf = Math.floor(x);
    const yf = Math.floor(y);
    let tx = x - xf;
    let ty = y - yf;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const x0 = xf & 255;
    const y0 = (yf & 255) << 8;
    const x1 = (x0 + 1) & 255;
    const y1 = (y0 + 256) & 65535;
    const a = table[y0 + x0];
    const b = table[y0 + x1];
    const c = table[y1 + x0];
    const d = table[y1 + x1];
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
}

const wobbleNoise = createValueNoise(0x9a17c3);
const paperNoise = createValueNoise(0x51ab07);
const washNoise = createValueNoise(0x3a5e11);

// ---------------------------------------------------------------------------------------
// Texel inking

/**
 * @typedef {Object} Texel  inputs and output of `inkTexel` (reused, never reallocated)
 * @property {number} r  colour in/out, 0..255 (paper and wash on entry)
 * @property {number} g
 * @property {number} b
 * @property {number} paper  paper brightness relative to the base tone (keeps fibre in water)
 * @property {number} h      height, metres
 * @property {number} gx     dh/dx
 * @property {number} gz     dh/dz
 * @property {number} lap    Laplacian of height at an 11.7 m stencil, 1/m
 * @property {number} cast   cast shadow 0..1
 * @property {number} rock   rock mask 0..1
 * @property {number} salt   salt mask 0..1
 * @property {number} wet    water mask 0..1
 * @property {number} level  water level, metres
 * @property {number} mpp    metres per output pixel
 * @property {number} k      line-width scale (1 at the base relief size)
 * @property {boolean} stipple  this pixel carries a salt stipple dot
 */

/** @returns {Texel} a zeroed texel record */
export function createTexel() {
  return { r: 0, g: 0, b: 0, paper: 1, h: 0, gx: 0, gz: 0, lap: 0, cast: 0, rock: 0, salt: 0, wet: 0, level: -Infinity, mpp: 1, k: 1, stipple: false };
}

/**
 * Ink one chart texel in place: hill shade with cast shadows, rock tint and rim light,
 * contours, dune crest lines, salt stipple, or still water with shoreline lines. Shared by
 * the sheet and every tile so all of them read as one drawing.
 * @param {Texel} t
 */
export function inkTexel(t) {
  let { r, g, b } = t;
  const slope = Math.sqrt(t.gx * t.gx + t.gz * t.gz);
  if (t.wet > 0.08 && t.h < t.level) {
    // Still water: flat tone with three shoreline lines 2 px apart inside the edge.
    r = WATER_RGB[0] * t.paper;
    g = WATER_RGB[1] * t.paper;
    b = WATER_RGB[2] * t.paper;
    const dpx = (t.level - t.h) / Math.max(slope * t.mpp, 1e-3) / t.k;
    let line = 0;
    for (let q = 1; q <= 3; q++) line = Math.max(line, (1 - smoothstep(0.25, 0.8, Math.abs(dpx - 2 * q))) * (0.75 - q * 0.15));
    r += (WATER_LINE[0] - r) * line;
    g += (WATER_LINE[1] - g) * line;
    b += (WATER_LINE[2] - b) * line;
  } else {
    let v = hillShade(t.gx, t.gz);
    const rockW = smoothstep(0.35, 0.65, t.rock);
    if (rockW > 0) {
      // Steep rock carries hachures; keep a slightly softened tone, a warmer tint and a
      // lit rim along convex edges so outcrops read as raised blocks.
      const steep = rockW * smoothstep(0.3, 0.6, slope);
      if (v < 0) v *= 1 - 0.55 * steep;
      v += t.cast * 0.35 * steep;
      v += smoothstep(0.003, 0.012, -t.lap) * 0.35 * rockW * smoothstep(0.15, 0.35, slope);
      r += (ROCK_TINT[0] - r) * 0.22 * rockW;
      g += (ROCK_TINT[1] - g) * 0.22 * rockW;
      b += (ROCK_TINT[2] - b) * 0.22 * rockW;
    }
    // Cast shadow from higher ground toward the light; hollows gather a little dark.
    v -= t.cast * 0.75;
    v -= smoothstep(0.001, 0.008, t.lap) * 0.16;
    if (v < 0) {
      const a = Math.pow(Math.min(1, -v), 0.85) * 0.74;
      r += (r * INK_MUL[0] - r) * a;
      g += (g * INK_MUL[1] - g) * a;
      b += (b * INK_MUL[2] - b) * a;
    } else {
      const a = Math.min(1, v) * 0.62;
      r += (HILITE[0] - r) * a;
      g += (HILITE[1] - g) * a;
      b += (HILITE[2] - b) * a;
    }
    let ink = contourAlpha(t.h, t.gx, t.gz, t.mpp);
    if (ink > 0) {
      r += (CONTOUR[0] - r) * ink;
      g += (CONTOUR[1] - g) * ink;
      b += (CONTOUR[2] - b) * ink;
    }
    if (t.rock < 0.5 && t.salt < 0.5) {
      // Dune crests: sharp negative curvature gets a thin pen line.
      ink = smoothstep(0.006, 0.016, -t.lap) * 0.3;
      if (ink > 0) {
        r += (LETTER[0] - r) * ink;
        g += (LETTER[1] - g) * ink;
        b += (LETTER[2] - b) * ink;
      }
    } else if (t.salt >= 0.5 && t.stipple) {
      r += (LETTER[0] - r) * 0.25;
      g += (LETTER[1] - g) * 0.25;
      b += (LETTER[2] - b) * 0.25;
    }
  }
  t.r = r;
  t.g = g;
  t.b = b;
}

/**
 * Region wash colour and alpha for a region, by id with a name fallback.
 * @param {string} id
 * @param {string} name
 * @returns {number[]} [r, g, b, alpha]
 */
export function washOf(id, name) {
  const key = WASH[id] ? id : WASH_BY_NAME[name];
  const [hex, a] = WASH[key] ?? ['#E9DCC0', 0];
  return [...hexRgb(hex), a];
}

/**
 * Paper tone at a sheet position in base pixels (k = 1): fibre (fbm stretched 6:1 at two
 * angles, ±4 %), large mottling and an irregular burnt edge reaching 25 % at the sheet edge.
 * Writes `out[0..2]` and returns the fibre factor.
 * @param {number} px base sheet x
 * @param {number} py base sheet y
 * @param {number} sw base sheet size (relief + margins)
 * @param {number[]|Float32Array} out
 * @returns {number}
 */
export function paperAt(px, py, sw, out) {
  const u1 = (px * PC1 + py * PS1) / 30;
  const v1 = (-px * PS1 + py * PC1) / 5;
  const u2 = (px * PC2 + py * PS2) / 30;
  const v2 = (-px * PS2 + py * PC2) / 5;
  const fib =
    0.5 * (paperNoise(u1, v1) + 0.5 * paperNoise(u1 * 2.7 + 9.1, v1 * 2.7)) +
    0.5 * (paperNoise(u2 + 31.7, v2) + 0.5 * paperNoise(u2 * 2.7 + 3.3, v2 * 2.7 + 7.7));
  const mott = paperNoise(px / 180 + 50.3, py / 180 + 11.9);
  const f = 1 + 0.04 * fib + 0.03 * mott;
  const de = Math.min(px, py, sw - px, sw - py);
  const ragged = paperNoise(px / 40 + 70.1, py / 40 + 3.3) * 0.35 + paperNoise(px / 9, py / 9 + 90.2) * 0.12;
  const burn = Math.min(0.6, 0.25 * (1 - smoothstep(0, 1, de / (0.075 * sw) + ragged * 0.5)) + 0.35 * (1 - smoothstep(0, 1, de / (0.012 * sw) + ragged)));
  for (let c = 0; c < 3; c++) {
    const base = PAPER[c] * f;
    out[c] = base + (BURN[c] - base) * burn;
  }
  return f;
}
const PC1 = Math.cos(0.42);
const PS1 = Math.sin(0.42);
const PC2 = Math.cos(-1.13);
const PS2 = Math.sin(-1.13);

// ---------------------------------------------------------------------------------------
// Interpolation

/** Bicubic result: value and derivatives per grid unit. */
const BC = { v: 0, dx: 0, dz: 0 };

/**
 * Catmull-Rom bicubic sample of a square-celled grid with analytic first derivatives.
 * @param {Float32Array} A grid, w × h row-major
 * @param {number} w @param {number} h
 * @param {number} fx @param {number} fz grid coordinates (clamped)
 */
function bicubic(A, w, h, fx, fz) {
  if (fx < 0) fx = 0;
  else if (fx > w - 1.0001) fx = w - 1.0001;
  if (fz < 0) fz = 0;
  else if (fz > h - 1.0001) fz = h - 1.0001;
  const x0 = fx | 0;
  const z0 = fz | 0;
  const tx = fx - x0;
  const tz = fz - z0;
  const tx2 = tx * tx;
  const tx3 = tx2 * tx;
  const tz2 = tz * tz;
  const tz3 = tz2 * tz;
  const wx0 = 0.5 * (-tx3 + 2 * tx2 - tx);
  const wx1 = 0.5 * (3 * tx3 - 5 * tx2 + 2);
  const wx2 = 0.5 * (-3 * tx3 + 4 * tx2 + tx);
  const wx3 = 0.5 * (tx3 - tx2);
  const dx0 = 0.5 * (-3 * tx2 + 4 * tx - 1);
  const dx1 = 0.5 * (9 * tx2 - 10 * tx);
  const dx2 = 0.5 * (-9 * tx2 + 8 * tx + 1);
  const dx3 = 0.5 * (3 * tx2 - 2 * tx);
  const wz0 = 0.5 * (-tz3 + 2 * tz2 - tz);
  const wz1 = 0.5 * (3 * tz3 - 5 * tz2 + 2);
  const wz2 = 0.5 * (-3 * tz3 + 4 * tz2 + tz);
  const wz3 = 0.5 * (tz3 - tz2);
  const dz0 = 0.5 * (-3 * tz2 + 4 * tz - 1);
  const dz1 = 0.5 * (9 * tz2 - 10 * tz);
  const dz2 = 0.5 * (-9 * tz2 + 8 * tz + 1);
  const dz3 = 0.5 * (3 * tz2 - 2 * tz);
  const xm = x0 > 0 ? x0 - 1 : 0;
  const xp = x0 + 1;
  const xq = x0 + 2 < w ? x0 + 2 : w - 1;
  let v = 0;
  let ddx = 0;
  let ddz = 0;
  for (let q = 0; q < 4; q++) {
    let zz = z0 - 1 + q;
    if (zz < 0) zz = 0;
    else if (zz > h - 1) zz = h - 1;
    const o = zz * w;
    const a = A[o + xm];
    const b = A[o + x0];
    const c = A[o + xp];
    const d = A[o + xq];
    const row = a * wx0 + b * wx1 + c * wx2 + d * wx3;
    const drow = a * dx0 + b * dx1 + c * dx2 + d * dx3;
    const wz = q === 0 ? wz0 : q === 1 ? wz1 : q === 2 ? wz2 : wz3;
    const dz = q === 0 ? dz0 : q === 1 ? dz1 : q === 2 ? dz2 : dz3;
    v += row * wz;
    ddx += drow * wz;
    ddz += row * dz;
  }
  BC.v = v;
  BC.dx = ddx;
  BC.dz = ddz;
  return BC;
}

/**
 * In-place separable [1 2 1] / 4 blur, repeated `passes` times, edges clamped.
 * @param {Float32Array} A w × w @param {number} w @param {number} passes
 */
function binomial(A, w, passes) {
  const tmp = new Float32Array(w);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < w; j++) {
      const o = j * w;
      for (let i = 0; i < w; i++) tmp[i] = 0.25 * A[o + (i > 0 ? i - 1 : 0)] + 0.5 * A[o + i] + 0.25 * A[o + (i < w - 1 ? i + 1 : i)];
      A.set(tmp, o);
    }
    for (let i = 0; i < w; i++) {
      for (let j = 0; j < w; j++) tmp[j] = 0.25 * A[(j > 0 ? j - 1 : 0) * w + i] + 0.5 * A[j * w + i] + 0.25 * A[(j < w - 1 ? j + 1 : j) * w + i];
      for (let j = 0; j < w; j++) A[j * w + i] = tmp[j];
    }
  }
}

/** Bilinear sample of a grid (clamped). */
function bilinear(A, w, h, fx, fz) {
  if (fx < 0) fx = 0;
  else if (fx > w - 1.0001) fx = w - 1.0001;
  if (fz < 0) fz = 0;
  else if (fz > h - 1.0001) fz = h - 1.0001;
  const x0 = fx | 0;
  const z0 = fz | 0;
  const tx = fx - x0;
  const tz = fz - z0;
  const i = z0 * w + x0;
  return (A[i] * (1 - tx) + A[i + 1] * tx) * (1 - tz) + (A[i + w] * (1 - tx) + A[i + w + 1] * tx) * tz;
}

// ---------------------------------------------------------------------------------------
// Grids

/**
 * @typedef {Object} Grids
 * @property {number} half
 * @property {number} NH  height nodes per side
 * @property {number} NC  class nodes per side
 * @property {number} spacing   metres between height nodes
 * @property {number} cspacing  metres between class nodes
 * @property {Float32Array} H    heights
 * @property {Float32Array} LAP  Laplacian at the node spacing, 1/m
 * @property {Float32Array} EXC  cast-shadow excess, metres (0 = lit)
 * @property {Uint8Array} S      surface class per class node
 * @property {Uint8Array} R      dominant region index per class node
 * @property {Uint8Array} WASH   region wash per class node: r, g, b, alpha × 255 (weight-blended)
 * @property {Array<{id: string, name: string}>} regions  by index
 * @property {number} waterLevel
 * @property {boolean} derived  LAP and EXC are filled
 * @property {Float32Array} [ROCKM] smoothed rock mask per class node (lazy)
 */

/**
 * @param {number} half
 * @param {number} [nodes]
 * @returns {Grids}
 */
export function createGrids(half, nodes = CONV.HEIGHT_NODES) {
  const NC = (nodes - 1) / 2 + 1;
  return {
    half,
    NH: nodes,
    NC,
    spacing: (2 * half) / (nodes - 1),
    cspacing: (2 * half) / (NC - 1),
    H: new Float32Array(nodes * nodes),
    LAP: new Float32Array(nodes * nodes),
    EXC: new Float32Array(nodes * nodes),
    S: new Uint8Array(NC * NC),
    R: new Uint8Array(NC * NC),
    WASH: new Uint8Array(NC * NC * 4),
    regions: [],
    waterLevel: -Infinity,
    /** LAP and EXC are filled */
    derived: false,
  };
}

/**
 * Sample heights for node rows [j0, j1), or `count` nodes from flat index `i0`.
 * @param {import('./map.js').ChartWorld} world @param {Grids} G
 * @param {number} i0 first flat node index @param {number} i1 end flat node index
 */
export function sampleHeights(world, G, i0, i1) {
  const { NH, half, spacing, H } = G;
  for (let i = i0; i < i1; i++) H[i] = world.heightAt(-half + (i % NH) * spacing, -half + Math.floor(i / NH) * spacing);
}

/**
 * Sample surface classes, dominant regions and blended washes for flat class nodes [i0, i1).
 * The wash is the weight-blended sum over `regionAt().weights` when the world provides
 * weights (with a little low-frequency noise in its strength, like a watercolour bleed);
 * otherwise the dominant region's wash.
 * @param {import('./map.js').ChartWorld & { regions?: Array<{id: string, name: string}> }} world
 * @param {Grids} G @param {number} i0 @param {number} i1
 */
export function sampleClasses(world, G, i0, i1) {
  const { NC, half, cspacing, S, R, WASH } = G;
  const table = washTable(world, G);
  for (let i = i0; i < i1; i++) {
    const x = -half + (i % NC) * cspacing;
    const z = -half + Math.floor(i / NC) * cspacing;
    S[i] = SURFACE_CODE[world.surfaceAt(x, z)] ?? 0;
    const reg = world.regionAt(x, z);
    R[i] = reg.index;
    if (!G.regions[reg.index]) G.regions[reg.index] = { id: reg.id, name: reg.name };
    let wr = 0;
    let wg = 0;
    let wb = 0;
    let wa = 0;
    const ws = reg.weights;
    if (ws && ws.length && table.length >= ws.length) {
      for (let r = 0; r < ws.length; r++) {
        const w = ws[r];
        if (w <= 0) continue;
        const c = table[r];
        const a = w * c[3];
        wr += c[0] * a;
        wg += c[1] * a;
        wb += c[2] * a;
        wa += a;
      }
    } else {
      const c = table[reg.index] ?? washOf(reg.id, reg.name);
      wr = c[0] * c[3];
      wg = c[1] * c[3];
      wb = c[2] * c[3];
      wa = c[3];
    }
    const o = i * 4;
    if (wa > 0) {
      WASH[o] = wr / wa;
      WASH[o + 1] = wg / wa;
      WASH[o + 2] = wb / wa;
    }
    const bleed = 0.8 + 0.2 * washNoise(x / 650 + 13.1, z / 650 - 4.2) + 0.12 * washNoise(x / 190, z / 190 + 30.7);
    WASH[o + 3] = Math.round(clamp01(wa * bleed) * 255);
  }
}

/** Wash per region index, from the world's region list when it has one. */
function washTable(world, G) {
  if (G._washTable) return G._washTable;
  const list = world.regions ?? [];
  const t = list.map((r) => washOf(r.id, r.name));
  for (const r of list) if (!G.regions[r.index]) G.regions[r.index] = { id: r.id, name: r.name };
  G._washTable = t;
  return t;
}

/**
 * Rock mask per class node, smoothed with a [1 2 1]² kernel so lone rock nodes in sand
 * (talus, single samples) never print as tinted diamonds. Built once per grids, lazily.
 * @param {Grids} G @returns {Float32Array}
 */
function rockMask(G) {
  if (G.ROCKM) return G.ROCKM;
  const { NC, S } = G;
  const out = new Float32Array(NC * NC);
  for (let j = 0; j < NC; j++) {
    for (let i = 0; i < NC; i++) {
      let s = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = Math.min(NC - 1, Math.max(0, j + dj));
        const wj = dj === 0 ? 2 : 1;
        for (let di = -1; di <= 1; di++) {
          const ii = Math.min(NC - 1, Math.max(0, i + di));
          if (S[jj * NC + ii] === SURFACE.ROCK) s += wj * (di === 0 ? 2 : 1);
        }
      }
      out[j * NC + i] = s / 16;
    }
  }
  G.ROCKM = out;
  return out;
}

/** Highest water surface: the highest height node on a water class node. */
export function computeWaterLevel(G) {
  const { NC, NH, S, H } = G;
  let lv = -Infinity;
  for (let j = 0; j < NC; j++) {
    for (let i = 0; i < NC; i++) {
      if (S[j * NC + i] !== SURFACE.WATER) continue;
      const h = H[j * 2 * NH + i * 2];
      if (h > lv) lv = h;
    }
  }
  G.waterLevel = lv;
  return lv;
}

/**
 * Laplacian and cast-shadow excess for node rows [j0, j1) (needs every height).
 * Excess: march toward the light along the node diagonal and keep the largest height of
 * terrain above a ray rising at RISE.
 * @param {Grids} G @param {number} j0 @param {number} j1
 */
export function deriveRows(G, j0, j1) {
  const { NH, H, LAP, EXC, spacing } = G;
  const inv = 1 / (spacing * spacing);
  const diag = Math.SQRT2 * spacing * RISE;
  for (let j = j0; j < j1; j++) {
    const jm = j > 0 ? j - 1 : 0;
    const jp = j < NH - 1 ? j + 1 : NH - 1;
    for (let i = 0; i < NH; i++) {
      const im = i > 0 ? i - 1 : 0;
      const ip = i < NH - 1 ? i + 1 : NH - 1;
      const c = H[j * NH + i];
      LAP[j * NH + i] = (H[j * NH + ip] + H[j * NH + im] + H[jp * NH + i] + H[jm * NH + i] - 4 * c) * inv;
      let excess = 0;
      const steps = Math.min(SHADOW_STEPS, i, j);
      for (let n = 1; n <= steps; n++) {
        const e = H[(j - n) * NH + i - n] - c - n * diag;
        if (e > excess) excess = e;
      }
      EXC[j * NH + i] = excess;
    }
  }
}

// ---------------------------------------------------------------------------------------
// Pixel shading (sheet and tiles)

/**
 * @typedef {Object} LocalGrid  fresh heights for a fine tile
 * @property {Float32Array} H @property {Float32Array} LAP @property {Float32Array} EXC
 * @property {number} x0 @property {number} z0 world position of node (0, 0)
 * @property {number} sp metres between nodes @property {number} w @property {number} h
 */

const PAPER_OUT = new Float32Array(3);

/**
 * Shade one output pixel at world (x, z) into `t` (r, g, b set on return).
 * @param {Grids} G
 * @param {LocalGrid|null} L
 * @param {number} x @param {number} z world centre of the pixel
 * @param {number} bx @param {number} by base-sheet position of the pixel (paper)
 * @param {number} bsw base sheet size
 * @param {number} hashI @param {number} hashJ stable pixel ids for the salt stipple
 * @param {Texel} t texel with mpp, k and level set
 * @param {boolean} smooth bicubic heights (false: bilinear, for the 1:1 sheet)
 */
function shadePixel(G, L, x, z, bx, by, bsw, hashI, hashJ, t, smooth) {
  const half = G.half;
  const wx = WOB_M * (0.65 * wobbleNoise(x * WOB_F1, z * WOB_F1) + 0.35 * wobbleNoise(x * WOB_F2 + 17.3, z * WOB_F2 + 5.1));
  const wz = WOB_M * (0.65 * wobbleNoise(x * WOB_F1 + 41.7, z * WOB_F1 + 11.2) + 0.35 * wobbleNoise(x * WOB_F2 + 3.9, z * WOB_F2 + 29.6));
  const sx = x + wx;
  const sz = z + wz;
  const NH = G.NH;
  const gfx = (sx + half) / G.spacing;
  const gfz = (sz + half) / G.spacing;
  let h;
  let gx;
  let gz;
  let lap;
  let exc;
  if (L) {
    const lfx = (sx - L.x0) / L.sp;
    const lfz = (sz - L.z0) / L.sp;
    const s = bicubic(L.H, L.w, L.h, lfx, lfz);
    h = s.v;
    gx = s.dx / L.sp;
    gz = s.dz / L.sp;
    lap = bilinear(L.LAP, L.w, L.h, lfx, lfz);
    // Long shadows (beyond the local march) come from the shared grid, but only where
    // clearly deeper, so its coarse steps never show along a local terminator.
    exc = Math.max(bilinear(L.EXC, L.w, L.h, lfx, lfz), bilinear(G.EXC, NH, NH, gfx, gfz) - 6);
  } else {
    if (smooth) {
      const s = bicubic(G.H, NH, NH, gfx, gfz);
      h = s.v;
      gx = s.dx / G.spacing;
      gz = s.dz / G.spacing;
    } else {
      // Bilinear heights with smooth (bilinear) central-difference slopes.
      h = bilinear(G.H, NH, NH, gfx, gfz);
      const e = 0.5;
      gx = (bilinear(G.H, NH, NH, gfx + e, gfz) - bilinear(G.H, NH, NH, gfx - e, gfz)) / (2 * e * G.spacing);
      gz = (bilinear(G.H, NH, NH, gfx, gfz + e) - bilinear(G.H, NH, NH, gfx, gfz - e)) / (2 * e * G.spacing);
    }
    lap = bilinear(G.LAP, NH, NH, gfx, gfz);
    exc = bilinear(G.EXC, NH, NH, gfx, gfz);
  }

  // Class grid: smooth surface masks and the blended wash.
  const NC = G.NC;
  let cfx = (sx + half) / G.cspacing;
  let cfz = (sz + half) / G.cspacing;
  if (cfx < 0) cfx = 0;
  else if (cfx > NC - 1.0001) cfx = NC - 1.0001;
  if (cfz < 0) cfz = 0;
  else if (cfz > NC - 1.0001) cfz = NC - 1.0001;
  const cx0 = cfx | 0;
  const cz0 = cfz | 0;
  const tx = cfx - cx0;
  const tz = cfz - cz0;
  const c00 = (1 - tx) * (1 - tz);
  const c10 = tx * (1 - tz);
  const c01 = (1 - tx) * tz;
  const c11 = tx * tz;
  const m0 = cz0 * NC + cx0;
  const m1 = m0 + NC;
  const S = G.S;
  const s00 = S[m0];
  const s10 = S[m0 + 1];
  const s01 = S[m1];
  const s11 = S[m1 + 1];
  const RM = G.ROCKM ?? rockMask(G);
  const rock = RM[m0] * c00 + RM[m0 + 1] * c10 + RM[m1] * c01 + RM[m1 + 1] * c11;
  const salt = (s00 === 2 ? c00 : 0) + (s10 === 2 ? c10 : 0) + (s01 === 2 ? c01 : 0) + (s11 === 2 ? c11 : 0);
  const wet = (s00 === 3 ? c00 : 0) + (s10 === 3 ? c10 : 0) + (s01 === 3 ? c01 : 0) + (s11 === 3 ? c11 : 0);
  const W = G.WASH;
  const a00 = W[m0 * 4 + 3] * c00;
  const a10 = W[m0 * 4 + 7] * c10;
  const a01 = W[m1 * 4 + 3] * c01;
  const a11 = W[m1 * 4 + 7] * c11;
  const wsum = a00 + a10 + a01 + a11;

  const f = paperAt(bx, by, bsw, PAPER_OUT);
  let r = PAPER_OUT[0];
  let g = PAPER_OUT[1];
  let b = PAPER_OUT[2];
  if (wsum > 0) {
    const inv = 1 / wsum;
    const wr = (W[m0 * 4] * a00 + W[m0 * 4 + 4] * a10 + W[m1 * 4] * a01 + W[m1 * 4 + 4] * a11) * inv;
    const wg = (W[m0 * 4 + 1] * a00 + W[m0 * 4 + 5] * a10 + W[m1 * 4 + 1] * a01 + W[m1 * 4 + 5] * a11) * inv;
    const wb = (W[m0 * 4 + 2] * a00 + W[m0 * 4 + 6] * a10 + W[m1 * 4 + 2] * a01 + W[m1 * 4 + 6] * a11) * inv;
    const wa = wsum / 255;
    // Multiply-style wash keeps the paper fibre visible.
    const fr = r / PAPER[0];
    r += (wr * fr - r) * wa;
    g += (wg * fr - g) * wa;
    b += (wb * fr - b) * wa;
  }
  t.r = r;
  t.g = g;
  t.b = b;
  t.paper = f;
  t.h = h;
  t.gx = gx;
  t.gz = gz;
  t.lap = lap;
  t.cast = smoothstep(0, SHADOW_SOFT, exc);
  t.rock = rock;
  t.salt = salt;
  t.wet = wet;
  t.stipple = hash2(hashI, hashJ, 0x5a17) < 1 / 40;
  inkTexel(t);
}

/**
 * Sheet geometry for a relief size.
 * @param {number} relief pixels per side of the relief (1024 or 2048)
 * @param {number} half
 */
export function sheetGeometry(relief, half) {
  const k = relief / CONV.BASE_RELIEF;
  const M = Math.round(CONV.BASE_MARGIN * k);
  return { P: relief, k, M, SW: relief + 2 * M, mpp: (2 * half) / relief, bsw: CONV.BASE_RELIEF + 2 * CONV.BASE_MARGIN };
}

/**
 * Shade sheet rows [y0, y1) (paper everywhere, relief inside the chart square) into `out`,
 * whose row 0 is sheet row `y0`.
 * @param {Grids} G
 * @param {number} relief
 * @param {Uint8ClampedArray} out (y1 - y0) × SW × 4
 * @param {number} y0 @param {number} y1
 */
export function shadeSheetRows(G, relief, out, y0, y1) {
  const { P, k, M, SW, mpp, bsw } = sheetGeometry(relief, G.half);
  const t = createTexel();
  t.mpp = mpp;
  t.k = k;
  t.level = G.waterLevel;
  // Pixel spacing at or above the node spacing: bilinear is as good and 3x cheaper.
  const smooth = mpp < G.spacing * 0.9;
  for (let y = y0; y < y1; y++) {
    const by = (y + 0.5) / k;
    const inRows = y >= M && y < M + P;
    const z = -G.half + (y - M + 0.5) * mpp;
    let o = (y - y0) * SW * 4;
    for (let xx = 0; xx < SW; xx++, o += 4) {
      const bx = (xx + 0.5) / k;
      if (inRows && xx >= M && xx < M + P) {
        const x = -G.half + (xx - M + 0.5) * mpp;
        shadePixel(G, null, x, z, bx, by, bsw, xx - M, y - M, t, smooth);
        out[o] = t.r;
        out[o + 1] = t.g;
        out[o + 2] = t.b;
      } else {
        paperAt(bx, by, bsw, PAPER_OUT);
        out[o] = PAPER_OUT[0];
        out[o + 1] = PAPER_OUT[1];
        out[o + 2] = PAPER_OUT[2];
      }
      out[o + 3] = 255;
    }
  }
}

// ---------------------------------------------------------------------------------------
// Hachures

/** Rock mask (0..1) at a world point, from the class grid. */
function rockAt(G, x, z) {
  const NC = G.NC;
  const fx = Math.min(NC - 1.0001, Math.max(0, (x + G.half) / G.cspacing));
  const fz = Math.min(NC - 1.0001, Math.max(0, (z + G.half) / G.cspacing));
  const x0 = fx | 0;
  const z0 = fz | 0;
  const tx = fx - x0;
  const tz = fz - z0;
  const m = z0 * NC + x0;
  const RM = G.ROCKM ?? rockMask(G);
  return (RM[m] * (1 - tx) + RM[m + 1] * tx) * (1 - tz) + (RM[m + NC] * (1 - tx) + RM[m + NC + 1] * tx) * tz;
}

/**
 * Hachures for steep rock, as strokes in output pixels: `[x0, y0, x1, y1, heavy, ...]`.
 * Contours are traced (marching squares) every `dh` metres over the height grid; along each
 * piece a seed is placed every `pitch` pixels and a stroke runs from it down the fall line
 * (perpendicular to the contour) for 80 % of the way to the next contour, so the strokes
 * stand in rows that follow the face. Strokes on faces turned from the light are heavier.
 * @param {Grids} G class grid source (rock mask)
 * @param {{H: Float32Array, w: number, h: number, x0: number, z0: number, sp: number}} src heights
 * @param {{ x0: number, z0: number, mpp: number, i0?: number, i1?: number, j0?: number, j1?: number, pitch?: number, maxLen?: number, dhPx?: number }} o
 *   output pixel (0, 0) corner in world metres, metres per output pixel, cell range, stroke
 *   pitch and longest stroke (px), contour interval of the rows (px of run at slope 1)
 * @returns {Float32Array}
 */
export function hachureStrokes(G, src, o) {
  const { H, w, x0: gx0, z0: gz0, sp } = src;
  const mpp = o.mpp;
  const pitch = o.pitch ?? 3.6;
  const dh = (o.dhPx ?? 7) * mpp;
  const maxLen = o.maxLen ?? 11;
  const i0 = Math.max(0, o.i0 ?? 0);
  const i1 = Math.min(w - 1, o.i1 ?? w - 1);
  const j0 = Math.max(0, o.j0 ?? 0);
  const j1 = Math.min(src.h - 1, o.j1 ?? src.h - 1);
  const k = sp / mpp;
  const ox = (gx0 - o.x0) / mpp;
  const oy = (gz0 - o.z0) / mpp;
  /** @type {number[]} */
  const out = [];
  const px = [0, 0, 0, 0];
  for (let j = j0; j < j1; j++) {
    for (let i = i0; i < i1; i++) {
      const a = H[j * w + i];
      const b = H[j * w + i + 1];
      const c = H[(j + 1) * w + i];
      const d = H[(j + 1) * w + i + 1];
      const lo = Math.min(a, b, c, d);
      const hi = Math.max(a, b, c, d);
      const kLo = Math.ceil(lo / dh);
      const kHi = Math.floor(hi / dh);
      if (kLo > kHi) continue;
      const gx = (b - a + d - c) / (2 * sp);
      const gz = (c - a + d - b) / (2 * sp);
      const slope = Math.sqrt(gx * gx + gz * gz);
      if (slope < 0.35) continue;
      if (rockAt(G, gx0 + (i + 0.5) * sp, gz0 + (j + 0.5) * sp) < 0.5) continue;
      const len = Math.min(maxLen, (0.8 * dh) / slope / mpp);
      if (len < 2.5) continue;
      const ux = -gx / slope;
      const uy = -gz / slope;
      const heavy = hillShade(gx, gz) < -0.08 ? 1 : 0;
      for (let kk = kLo; kk <= kHi; kk++) {
        const L = kk * dh;
        let n = 0;
        if ((a - L) * (b - L) < 0) {
          px[n++] = i + (L - a) / (b - a);
          px[n++] = j;
        }
        if ((b - L) * (d - L) < 0) {
          px[n++] = i + 1;
          px[n++] = j + (L - b) / (d - b);
        }
        if (n < 4 && (c - L) * (d - L) < 0) {
          px[n++] = i + (L - c) / (d - c);
          px[n++] = j + 1;
        }
        if (n < 4 && (a - L) * (c - L) < 0) {
          px[n++] = i;
          px[n++] = j + (L - a) / (c - a);
        }
        if (n < 4) continue;
        const sx = ox + px[0] * k;
        const sy = oy + px[1] * k;
        const ex = ox + px[2] * k;
        const ey = oy + px[3] * k;
        const seg = Math.hypot(ex - sx, ey - sy);
        // Global cell ids keep the jitter identical across tiles and the sheet.
        const ci = Math.round((gx0 + i * sp) / sp);
        const cj = Math.round((gz0 + j * sp) / sp);
        const count = Math.floor(seg / pitch + hash2(ci * 31 + kk, cj, 0x4ac4));
        for (let s = 0; s < count; s++) {
          const tt = (s + 0.5 + (hash2(ci + s * 7, cj + kk, 0x91e2) - 0.5) * 0.35) / count;
          const qx = sx + (ex - sx) * tt;
          const qy = sy + (ey - sy) * tt;
          const l = len * (0.85 + 0.15 * hash2(ci, cj + s, 0x77a1));
          out.push(qx, qy, qx + ux * l, qy + uy * l, heavy);
        }
      }
    }
  }
  return Float32Array.from(out);
}

/**
 * Hachures for sheet rows of height-grid cells [j0, j1), in sheet pixels.
 * @param {Grids} G @param {number} relief @param {number} j0 @param {number} j1
 */
export function sheetHachures(G, relief, j0, j1) {
  const { M, mpp } = sheetGeometry(relief, G.half);
  return hachureStrokes(
    G,
    { H: G.H, w: G.NH, h: G.NH, x0: -G.half, z0: -G.half, sp: G.spacing },
    { x0: -G.half - M * mpp, z0: -G.half - M * mpp, mpp, j0, j1 },
  );
}

// ---------------------------------------------------------------------------------------
// Tiles

/**
 * @typedef {Object} TileOpts
 * @property {number} x0 world x of the tile's left edge (pixel 0's left edge)
 * @property {number} z0 world z of the tile's top edge
 * @property {number} mpp metres per tile pixel
 * @property {number} n pixels per side
 * @property {boolean} [fine] sample fresh heights (every `stride` pixels) with their own shadows
 * @property {number} [stride] pixels per fresh height sample (default 2)
 * @property {number} [feather] alpha feather width in pixels at the tile edge (0 = opaque)
 * @property {{pitch?: number, maxLen?: number, dhPx?: number}} [hach] hachure size (see hachureStrokes)
 */

/**
 * Render a tile of the chart at any resolution, with its hachures (tile pixels).
 * @param {import('./map.js').ChartWorld} world
 * @param {Grids} G finished grids (heights, classes, derivatives)
 * @param {TileOpts} o
 * @returns {{ rgba: Uint8ClampedArray, hach: Float32Array }}
 */
export function renderTile(world, G, o) {
  const n = o.n;
  const mpp = o.mpp;
  const rgba = new Uint8ClampedArray(n * n * 4);
  /** @type {LocalGrid|null} */
  let L = null;
  if (o.fine) {
    const sp = mpp * (o.stride ?? 2);
    const A = Math.ceil(220 / sp);
    const B = Math.ceil((WOB_M + 4) / sp) + 2;
    const w = Math.ceil((n * mpp) / sp) + A + 2 * B + 1;
    const x0 = o.x0 - (A + B) * sp;
    const z0 = o.z0 - (A + B) * sp;
    const H = new Float32Array(w * w);
    for (let j = 0; j < w; j++) for (let i = 0; i < w; i++) H[j * w + i] = world.heightAt(x0 + i * sp, z0 + j * sp);
    // Generalise like a cartographer: two binomial passes (about 1.4 samples) drop the
    // blocky talus and ledge noise that would otherwise speckle rock faces and dot lines.
    binomial(H, w, 2);
    // Laplacian at an 11.7 m stencil (the sheet's), cast-shadow excess at this spacing.
    const s = Math.max(1, Math.round(G.spacing / sp));
    const inv = 1 / (s * sp * s * sp);
    const LAP = new Float32Array(w * w);
    const EXC = new Float32Array(w * w);
    const diag = Math.SQRT2 * sp * RISE;
    for (let j = 0; j < w; j++) {
      const jm = Math.max(0, j - s);
      const jp = Math.min(w - 1, j + s);
      for (let i = 0; i < w; i++) {
        const c = H[j * w + i];
        LAP[j * w + i] = (H[j * w + Math.min(w - 1, i + s)] + H[j * w + Math.max(0, i - s)] + H[jp * w + i] + H[jm * w + i] - 4 * c) * inv;
        let excess = 0;
        const steps = Math.min(A, i, j);
        for (let q = 1; q <= steps; q++) {
          const e = H[(j - q) * w + i - q] - c - q * diag;
          if (e > excess) excess = e;
        }
        EXC[j * w + i] = excess;
      }
    }
    L = { H, LAP, EXC, x0, z0, sp, w, h: w };
  }
  const t = createTexel();
  t.mpp = mpp;
  t.k = mpp > 0 ? Math.max(0.5, Math.min(1, mpp / ((2 * G.half) / CONV.BASE_RELIEF))) : 1;
  t.level = G.waterLevel;
  const bscale = CONV.BASE_RELIEF / (2 * G.half);
  const bsw = CONV.BASE_RELIEF + 2 * CONV.BASE_MARGIN;
  const feather = o.feather ?? 0;
  for (let j = 0; j < n; j++) {
    const z = o.z0 + (j + 0.5) * mpp;
    const by = CONV.BASE_MARGIN + (z + G.half) * bscale;
    const hj = Math.round((z + G.half) / mpp);
    for (let i = 0; i < n; i++) {
      const x = o.x0 + (i + 0.5) * mpp;
      const bx = CONV.BASE_MARGIN + (x + G.half) * bscale;
      shadePixel(G, L, x, z, bx, by, bsw, Math.round((x + G.half) / mpp), hj, t, true);
      const p = (j * n + i) * 4;
      rgba[p] = t.r;
      rgba[p + 1] = t.g;
      rgba[p + 2] = t.b;
      if (feather > 0) {
        const e = Math.min(i, j, n - 1 - i, n - 1 - j);
        const f = e >= feather ? 1 : smoothstep(0, 1, e / feather);
        rgba[p + 3] = 255 * f;
      } else rgba[p + 3] = 255;
    }
  }
  let hach;
  if (L) {
    hach = hachureStrokes(G, L, { x0: o.x0, z0: o.z0, mpp, ...o.hach });
  } else {
    // Hachures from the shared grid, over the cells that touch the tile.
    const sp = G.spacing;
    const i0 = Math.floor((o.x0 + G.half) / sp) - 2;
    const j0 = Math.floor((o.z0 + G.half) / sp) - 2;
    const i1 = Math.ceil((o.x0 + n * mpp + G.half) / sp) + 2;
    const j1 = Math.ceil((o.z0 + n * mpp + G.half) / sp) + 2;
    hach = hachureStrokes(G, { H: G.H, w: G.NH, h: G.NH, x0: -G.half, z0: -G.half, sp }, { x0: o.x0, z0: o.z0, mpp, i0, i1, j0, j1, ...o.hach });
  }
  return { rgba, hach };
}

/**
 * Where to letter each region: centroid of its dominant cells (or the nearest own cell if
 * the centroid falls outside the region), the principal axis of those cells folded to read
 * left to right and capped at ±0.45 rad, and its area.
 * @param {Uint8Array} R region index per class node, CLASS_NODES² row-major
 * @param {number} nodes nodes per side
 * @param {number} half charted half size, metres
 * @param {number} count number of regions
 * @param {{x: number, z: number, r: number}} [avoid] keep label centres outside this disc
 * @returns {Array<{index: number, x: number, z: number, angle: number, area: number}>}
 */
export function layoutRegionLabels(R, nodes, half, count, avoid) {
  const cell = (2 * half) / (nodes - 1);
  const n = new Float64Array(count);
  const sx = new Float64Array(count);
  const sz = new Float64Array(count);
  const sxx = new Float64Array(count);
  const szz = new Float64Array(count);
  const sxz = new Float64Array(count);
  for (let j = 0; j < nodes; j++) {
    const z = -half + j * cell;
    for (let i = 0; i < nodes; i++) {
      const r = R[j * nodes + i];
      const x = -half + i * cell;
      n[r]++;
      sx[r] += x;
      sz[r] += z;
      sxx[r] += x * x;
      szz[r] += z * z;
      sxz[r] += x * z;
    }
  }
  const out = [];
  for (let r = 0; r < count; r++) {
    if (n[r] < 8) continue;
    let cx = sx[r] / n[r];
    let cz = sz[r] / n[r];
    const vxx = sxx[r] / n[r] - cx * cx;
    const vzz = szz[r] / n[r] - cz * cz;
    const vxz = sxz[r] / n[r] - cx * cz;
    let angle = 0.5 * Math.atan2(2 * vxz, vxx - vzz);
    if (angle > Math.PI / 2) angle -= Math.PI;
    if (angle < -Math.PI / 2) angle += Math.PI;
    angle = Math.max(-0.45, Math.min(0.45, angle));
    const nodeAt = (x, z) => {
      const i = Math.round((x + half) / cell);
      const j = Math.round((z + half) / cell);
      return R[Math.min(nodes - 1, Math.max(0, j)) * nodes + Math.min(nodes - 1, Math.max(0, i))];
    };
    const blocked = (x, z) => avoid && Math.hypot(x - avoid.x, z - avoid.z) < avoid.r;
    if (nodeAt(cx, cz) !== r || blocked(cx, cz)) {
      // Nearest own cell that is well inside the region (all 4-neighbours two cells out agree).
      let best = Infinity;
      let bx = cx;
      let bz = cz;
      for (let j = 2; j < nodes - 2; j++) {
        for (let i = 2; i < nodes - 2; i++) {
          if (R[j * nodes + i] !== r) continue;
          if (R[j * nodes + i - 2] !== r || R[j * nodes + i + 2] !== r) continue;
          if (R[(j - 2) * nodes + i] !== r || R[(j + 2) * nodes + i] !== r) continue;
          const x = -half + i * cell;
          const z = -half + j * cell;
          if (blocked(x, z)) continue;
          const d = (x - cx) * (x - cx) + (z - cz) * (z - cz);
          if (d < best) {
            best = d;
            bx = x;
            bz = z;
          }
        }
      }
      cx = bx;
      cz = bz;
    }
    out.push({ index: r, x: cx, z: cz, angle, area: n[r] * cell * cell });
  }
  return out;
}

/**
 * Label layout for finished grids: regions at half the class resolution (labels need no
 * more), around a disc kept clear for First Camp. Largest region first.
 * @param {Grids} G @param {{x: number, z: number, r: number}} [avoid]
 */
export function labelLayout(G, avoid) {
  const NC = G.NC;
  const n2 = (NC - 1) / 2 + 1;
  const R2 = new Uint8Array(n2 * n2);
  for (let j = 0; j < n2; j++) for (let i = 0; i < n2; i++) R2[j * n2 + i] = G.R[j * 2 * NC + i * 2];
  const lay = layoutRegionLabels(R2, n2, G.half, G.regions.length, avoid);
  lay.sort((a, b) => b.area - a.area);
  return { lay, R2, n2 };
}

// ---------------------------------------------------------------------------------------
// Main-thread fallback: the whole survey in time slices

/**
 * Time-sliced survey of the chart into an RGBA sheet buffer, on the calling thread. Call
 * `step(timeUp)` until it returns true; `timeUp()` is polled between small work units.
 * The workers run the same stages; this is the fallback, the synchronous debug path and
 * what the unit tests drive.
 * @param {import('./map.js').ChartWorld & { regions?: Array<{id: string, name: string}> }} world
 * @param {{ half: number, relief: number, nodes?: number, grids?: Grids }} opts relief = pixels
 *   per side (1024 or 2048); `grids` reuses finished grids and only shades the sheet
 */
export function createChartSurvey(world, opts) {
  const half = opts.half;
  const P = opts.relief;
  const geo = sheetGeometry(P, half);
  const { M, SW, k, mpp } = geo;
  const G = opts.grids ?? createGrids(half, opts.nodes ?? CONV.HEIGHT_NODES);
  const NH = G.NH;
  const NC = G.NC;
  const sheet = new Uint8ClampedArray(SW * SW * 4);
  /** @type {number[]} */
  const hach = [];

  const survey = {
    relief: P,
    margin: M,
    size: SW,
    k,
    half,
    mpp,
    grids: G,
    get H() {
      return G.H;
    },
    get R() {
      return G.R;
    },
    get S() {
      return G.S;
    },
    get regions() {
      return G.regions;
    },
    get waterLevel() {
      return G.waterLevel;
    },
    sheet,
    /** hachure strokes in sheet pixels, filled by the last stage */
    hachures: /** @type {Float32Array|null} */ (null),
    /** rows of the sheet buffer finished since the consumer last reset this range */
    dirty: { y0: SW, y1: 0 },
    done: false,
    get progress() {
      let p = 0;
      for (let s = 0; s < stage; s++) p += STAGE_WEIGHT[s];
      if (stage < STAGE_WEIGHT.length) p += STAGE_WEIGHT[stage] * stageFrac();
      return Math.min(1, p);
    },
    step,
  };

  const reuse = !!opts.grids;
  // heights, classes, derivatives, sheet rows, hachure rows
  const STAGE_WEIGHT = reuse ? [0, 0, 0.15, 0.65, 0.2] : [0.55, 0.12, 0.08, 0.2, 0.05];
  let stage = reuse ? (G.derived ? 3 : 2) : 0;
  let cursor = 0;
  function stageFrac() {
    switch (stage) {
      case 0:
        return cursor / (NH * NH);
      case 1:
        return cursor / (NC * NC);
      case 2:
        return cursor / NH;
      case 3:
        return cursor / SW;
      case 4:
        return cursor / NH;
      default:
        return 1;
    }
  }

  /** @param {() => boolean} timeUp @returns {boolean} survey complete */
  function step(timeUp) {
    while (!survey.done) {
      if (timeUp()) return false;
      if (stage === 0) {
        const end = Math.min(NH * NH, cursor + 64);
        sampleHeights(world, G, cursor, end);
        cursor = end;
        if (cursor >= NH * NH) {
          stage = 1;
          cursor = 0;
        }
      } else if (stage === 1) {
        const end = Math.min(NC * NC, cursor + 32);
        sampleClasses(world, G, cursor, end);
        cursor = end;
        if (cursor >= NC * NC) {
          computeWaterLevel(G);
          stage = 2;
          cursor = 0;
        }
      } else if (stage === 2) {
        deriveRows(G, cursor, cursor + 1);
        if (++cursor >= NH) {
          G.derived = true;
          stage = 3;
          cursor = 0;
        }
      } else if (stage === 3) {
        const y1 = Math.min(SW, cursor + 2);
        shadeSheetRows(G, P, sheet.subarray(cursor * SW * 4, y1 * SW * 4), cursor, y1);
        if (cursor < survey.dirty.y0) survey.dirty.y0 = cursor;
        if (y1 > survey.dirty.y1) survey.dirty.y1 = y1;
        cursor = y1;
        if (cursor >= SW) {
          stage = 4;
          cursor = 0;
        }
      } else {
        const j1 = Math.min(NH - 1, cursor + 8);
        const part = sheetHachures(G, P, cursor, j1);
        for (let i = 0; i < part.length; i++) hach.push(part[i]);
        cursor = j1;
        if (cursor >= NH - 1) {
          survey.hachures = Float32Array.from(hach);
          stage = 5;
          survey.done = true;
        }
      }
    }
    return true;
  }

  return survey;
}

// ---------------------------------------------------------------------------------------
// Worker entry

/** The real world, for workers (the main thread passes `ctx.world`). */
export const WORKER_WORLD = { heightAt, surfaceAt, regionAt, regions: REGIONS };

const inWorker =
  typeof self !== 'undefined' &&
  typeof window === 'undefined' &&
  typeof (/** @type {any} */ (globalThis).WorkerGlobalScope) !== 'undefined' &&
  self instanceof /** @type {any} */ (globalThis).WorkerGlobalScope;

/** @returns {Promise<ImageBitmap|null>} */
function toBitmap(rgba, w, h) {
  if (typeof createImageBitmap !== 'function' || typeof ImageData === 'undefined') return Promise.resolve(null);
  return createImageBitmap(new ImageData(rgba, w, h)).catch(() => null);
}

if (inWorker) {
  /** @type {Grids|null} */
  let grids = null;
  /** @type {{gen: number, G: Grids}|null} grids being received */
  let incoming = null;
  const post = (msg, transfer) => /** @type {any} */ (self).postMessage(msg, transfer ?? []);
  self.onmessage = (ev) => {
    const m = ev.data;
    try {
      if (m.type === 'sample') {
        // Heights for flat node range [h0, h1) and classes for [c0, c1).
        const G = createGrids(m.half);
        sampleHeights(WORKER_WORLD, G, m.h0, m.h1);
        sampleClasses(WORKER_WORLD, G, m.c0, m.c1);
        const H = G.H.slice(m.h0, m.h1);
        const S = G.S.slice(m.c0, m.c1);
        const R = G.R.slice(m.c0, m.c1);
        const WASH = G.WASH.slice(m.c0 * 4, m.c1 * 4);
        post({ type: 'sampled', gen: m.gen, h0: m.h0, c0: m.c0, H, S, R, WASH, regions: G.regions }, [H.buffer, S.buffer, R.buffer, WASH.buffer]);
      } else if (m.type === 'gridsH') {
        // A piece of the height grid; 'grids' follows with the rest.
        if (!incoming || incoming.gen !== m.gen) incoming = { gen: m.gen, G: createGrids(m.half) };
        incoming.G.H.set(m.H, m.off);
      } else if (m.type === 'grids') {
        if (!incoming || incoming.gen !== m.gen) throw new Error('grids before heights');
        const G = incoming.G;
        incoming = null;
        G.S.set(m.S);
        G.R.set(m.R);
        G.WASH.set(m.WASH);
        G.regions = m.regions;
        G.waterLevel = m.waterLevel;
        deriveRows(G, 0, G.NH);
        G.derived = true;
        grids = G;
        // The label layout is computed here once, so the main thread does not pay for it.
        const lay = m.labels ? labelLayout(G, m.avoid) : null;
        post({ type: 'ready', gen: m.gen, labels: lay }, lay ? [lay.R2.buffer] : []);
      } else if (m.type === 'sheet') {
        if (!grids) throw new Error('sheet before grids');
        const { SW } = sheetGeometry(m.relief, grids.half);
        const rgba = new Uint8ClampedArray((m.y1 - m.y0) * SW * 4);
        shadeSheetRows(grids, m.relief, rgba, m.y0, m.y1);
        const hach = sheetHachures(grids, m.relief, m.hj0, m.hj1);
        // Decode to an ImageBitmap here: putImageData of these rows on the main thread costs
        // 8-25 ms a band, drawImage of a bitmap well under 1 ms.
        toBitmap(rgba, SW, m.y1 - m.y0).then((bitmap) => {
          if (bitmap) post({ type: 'sheet', gen: m.gen, relief: m.relief, y0: m.y0, y1: m.y1, bitmap, hach }, [bitmap, hach.buffer]);
          else post({ type: 'sheet', gen: m.gen, relief: m.relief, y0: m.y0, y1: m.y1, rgba, hach }, [rgba.buffer, hach.buffer]);
        });
      } else if (m.type === 'tile') {
        if (!grids) throw new Error('tile before grids');
        const { rgba, hach } = renderTile(WORKER_WORLD, grids, m.opts);
        toBitmap(rgba, m.opts.n, m.opts.n).then((bitmap) => {
          if (bitmap) post({ type: 'tile', id: m.id, bitmap, hach }, [bitmap, hach.buffer]);
          else post({ type: 'tile', id: m.id, rgba, hach }, [rgba.buffer, hach.buffer]);
        });
      }
    } catch (err) {
      post({ type: 'error', gen: m.gen, id: m.id, message: String(/** @type {any} */ (err)?.message ?? err) });
    }
  };
}
