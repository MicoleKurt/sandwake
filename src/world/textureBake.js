/**
 * Procedural, tileable textures generated at startup (no image files).
 *
 *  ripple  Wind-ripple SLOPE map (realism bible 2.3). One tile = RIPPLE_TILE_M metres in the
 *          wind frame (u downwind, v along the crests) holding RIPPLE_CRESTS crests
 *          (lambda = 11.1 cm). Asymmetric profile (gentle stoss, steep lee), crests bent by
 *          a periodic warp and forked by phase dislocations (Y-junctions).
 *          RG = (dh/du, dh/dv) / RIPPLE_SLOPE_MAX * 0.5 + 0.5, B = height 0..1,
 *          A = grain-size noise.
 *  grain   Near-camera grain layer: RG = fine grain slope (128 / 256 cells per tile),
 *          B = broad fbm, A = speckle. Sampled at 0.8 m and 0.15 m tiles.
 *  macro   MACRO_TILE_M metres per tile in the wind frame (u downwind, v across):
 *          RG = "dune skin" slope (6 m undulations) / MACRO_SLOPE_MAX * 0.5 + 0.5, also the
 *          ripple domain warp; B = 40 m fbm (albedo); A = wind streaks (20 m along the wind,
 *          2-3 m across). One fetch replaces four broad-noise fetches.
 *  rock    Rock surface micro detail, ROCK_TILE_M metres per tile: weathering cracks,
 *          laminae terraces, pits, grain (no joints, so its repeat never shows).
 *  rockJ   Rock joints and slabs, ROCKJ_TILE_M metres per tile: three non-orthogonal joint
 *          sets 1.5-5 m apart (some open-ended), slabs stepped 3-6 cm by connected-component
 *          labelling, rounded lips. The shader warps and rotates it and marches it for
 *          parallax occlusion.
 *          Both: RG = slope / ROCK_SLOPE_MAX * 0.5 + 0.5,
 *          B = (height - ROCK_H_MIN) / ROCK_H_RANGE (metres on a fixed scale, for parallax),
 *          A = cavity (cracks, pits).
 *  salt    Salt-crust polygons, SALT_TILE_M metres per tile. R = distance to the polygon
 *          crack (0 at the crack, 1 = 0.25 cell), G = cell random,
 *          BA = slope of the crust (raised rims beside each crack, dip into the crack).
 *  strata  4 x STRATA_ROWS sRGB bed colours repeating vertically every STRATA_REPEAT_M,
 *          A = bed hardness (hard beds form ledges).
 * Pure bake functions (no three.js): run in textures.worker.js, or on the main thread as a
 * fallback. textures.js wraps the results in DataTextures.
 * @module world/textureBake
 */
import { mulberry32 } from '../core/rng.js';

/** World size of one ripple tile, metres. */
export const RIPPLE_TILE_M = 12;
/** Ripple crests per tile (lambda = RIPPLE_TILE_M / RIPPLE_CRESTS = 11.1 cm). */
export const RIPPLE_CRESTS = 108;
/** Slope that maps to the edge of the RG range in the ripple texture. */
export const RIPPLE_SLOPE_MAX = 0.6;
/** World size of one rock-detail tile, metres. */
export const ROCK_TILE_M = 4;
/** Slope that maps to the edge of the RG range in the rock texture. */
export const ROCK_SLOPE_MAX = 1.6;
/** World size of one rock joint / slab tile, metres (sampled warped and rotated). */
export const ROCKJ_TILE_M = 19.2;
/** Rock height encoding: B = (h - ROCK_H_MIN) / ROCK_H_RANGE, metres. */
export const ROCK_H_MIN = -0.12;
export const ROCK_H_RANGE = 0.2;
/** World size of one macro tile (wind frame), metres. */
export const MACRO_TILE_M = 160;
/** Slope that maps to the edge of the RG range in the macro texture. */
export const MACRO_SLOPE_MAX = 0.3;
/** World size of one salt-crust tile, metres. */
export const SALT_TILE_M = 24;
/** World height of one strata repeat, metres. */
export const STRATA_REPEAT_M = 96;
/** Rows in the strata LUT (4.7 cm per row: crisp bed edges at arm's length). */
export const STRATA_ROWS = 2048;

/** Periodic value-noise lattice. */
function createLattice(seed) {
  const rand = mulberry32(seed);
  const vals = new Float32Array(256 * 256);
  for (let i = 0; i < vals.length; i++) vals[i] = rand() * 2 - 1;
  return vals;
}

/** Tileable value noise with independent integer periods along x and y. */
function tileValue2(vals, x, y, px, py) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const x0 = ((xi % px) + px) % px;
  const y0 = ((yi % py) + py) % py;
  const x1 = (x0 + 1) % px;
  const y1 = (y0 + 1) % py;
  const a = vals[(y0 & 255) * 256 + (x0 & 255)];
  const b = vals[(y0 & 255) * 256 + (x1 & 255)];
  const c = vals[(y1 & 255) * 256 + (x0 & 255)];
  const d = vals[(y1 & 255) * 256 + (x1 & 255)];
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/** Tileable value noise: integer `period` cells across [0, period). */
function tileValue(vals, x, y, period) {
  return tileValue2(vals, x, y, period, period);
}

/** Tileable fbm on the unit square: u, v in [0,1), base `cx` x `cy` cells per tile. */
function tileFbm2(vals, u, v, cx, cy, octaves) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let a = cx;
  let b = cy;
  for (let o = 0; o < octaves; o++) {
    sum += amp * tileValue2(vals, u * a + o * 17, v * b + o * 31, a, b);
    norm += amp;
    amp *= 0.5;
    a *= 2;
    b *= 2;
  }
  return sum / norm;
}

function tileFbm(vals, u, v, cells, octaves) {
  return tileFbm2(vals, u, v, cells, cells, octaves);
}

/**
 * Periodic central-difference slopes of a height array (height in metres, texel = `texelM`
 * metres), encoded as 0.5 + 0.5 * slope / slopeMax into channels rOff / gOff of `data`.
 */
function writePhysicalSlopes(height, size, texelM, slopeMax, data, rOff, gOff) {
  const k = 1 / (2 * texelM * slopeMax);
  for (let j = 0; j < size; j++) {
    const jm = ((j - 1 + size) % size) * size;
    const jp = ((j + 1) % size) * size;
    for (let i = 0; i < size; i++) {
      const im = (i - 1 + size) % size;
      const ip = (i + 1) % size;
      const o = (j * size + i) * 4;
      const gx = (height[j * size + ip] - height[j * size + im]) * k;
      const gy = (height[jp + i] - height[jm + i]) * k;
      data[o + rOff] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + 0.5 * gx)));
      data[o + gOff] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + 0.5 * gy)));
    }
  }
}

/**
 * Periodic central-difference slope normalised by the largest magnitude (legacy encoding
 * used by the grain texture).
 */
function writeSlopes(height, size, data, rOff, gOff) {
  let max = 1e-6;
  const gx = new Float32Array(size * size);
  const gy = new Float32Array(size * size);
  for (let j = 0; j < size; j++) {
    const jm = ((j - 1 + size) % size) * size;
    const jp = ((j + 1) % size) * size;
    for (let i = 0; i < size; i++) {
      const im = (i - 1 + size) % size;
      const ip = (i + 1) % size;
      const k = j * size + i;
      gx[k] = (height[j * size + ip] - height[j * size + im]) * 0.5 * size;
      gy[k] = (height[jp + i] - height[jm + i]) * 0.5 * size;
      max = Math.max(max, Math.abs(gx[k]), Math.abs(gy[k]));
    }
  }
  const scale = 1 / (max * 0.8);
  for (let k = 0; k < size * size; k++) {
    data[k * 4 + rOff] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + 0.5 * gx[k] * scale)));
    data[k * 4 + gOff] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + 0.5 * gy[k] * scale)));
  }
}

/** Periodic separable box blur (radius 1) of a square height array, in place. */
function blur3(height, size, passes) {
  const tmp = new Float32Array(size * size);
  for (let p = 0; p < passes; p++) {
    for (let j = 0; j < size; j++) {
      for (let i = 0; i < size; i++) {
        const r = j * size;
        tmp[r + i] = (height[r + ((i - 1 + size) % size)] + height[r + i] + height[r + ((i + 1) % size)]) / 3;
      }
    }
    for (let j = 0; j < size; j++) {
      const jm = ((j - 1 + size) % size) * size;
      const jp = ((j + 1) % size) * size;
      for (let i = 0; i < size; i++) height[j * size + i] = (tmp[jm + i] + tmp[j * size + i] + tmp[jp + i]) / 3;
    }
  }
}

function smooth01(t) {
  const c = t < 0 ? 0 : t > 1 ? 1 : t;
  return c * c * (3 - 2 * c);
}

/**
 * Asymmetric ripple profile on s = fract(phase): stoss rise over s < 0.70, lee fall over
 * the rest (bible 2.3). Returns 0..1.
 * @param {number} s
 */
export function rippleProfile(s) {
  return s < 0.7 ? Math.pow(s / 0.7, 1.15) : 1 - (s - 0.7) / 0.3;
}

/**
 * Ripple height field in metres on a size x size periodic grid (wind frame: i = u downwind,
 * j = v along the crests). Exported for tests.
 * @param {number} size
 * @returns {{ height: Float32Array, texelM: number }}
 */
export function makeRippleHeight(size) {
  const vals = createLattice(0x51a7e);
  const rand = mulberry32(0x7a11e);
  const lambda = RIPPLE_TILE_M / RIPPLE_CRESTS;
  const amp = lambda / 14;
  // Dislocation pairs (+1 / -1 phase charge): each end of a pair is a Y-junction where a
  // crest forks in two. Pair separation 0.4-1.6 m, oriented mostly along the crests.
  const PAIRS = 46;
  const pairs = [];
  for (let p = 0; p < PAIRS; p++) {
    const cx = rand() * RIPPLE_TILE_M;
    const cy = rand() * RIPPLE_TILE_M;
    const sep = 0.4 + 1.2 * rand();
    const ang = Math.PI / 2 + (rand() - 0.5) * 1.6;
    const ax = cx - 0.5 * sep * Math.cos(ang);
    const ay = cy - 0.5 * sep * Math.sin(ang);
    const bx = cx + 0.5 * sep * Math.cos(ang);
    const by = cy + 0.5 * sep * Math.sin(ang);
    pairs.push({ cx, cy, ax, ay, bx, by, r0: 0.75 * sep + 0.2, r1: 2.2 * sep + 0.8 });
  }
  const height = new Float32Array(size * size);
  const texelM = RIPPLE_TILE_M / size;
  const T = RIPPLE_TILE_M;
  // The warp and amplitude fields are smooth: evaluate them on a coarse periodic grid and
  // interpolate (keeps the 1024^2 bake fast).
  const C = 256;
  const warpC = new Float32Array(C * C);
  const ampC = new Float32Array(C * C);
  for (let jc = 0; jc < C; jc++) {
    for (let ic = 0; ic < C; ic++) {
      const u = ic / C;
      const v = jc / C;
      // Periodic warp: slow along the crests (v) so crests stay continuous for 10-20
      // wavelengths, faster across them so spacing breathes.
      warpC[jc * C + ic] = 1.6 * tileFbm2(vals, u, v, 9, 2, 3) + 0.35 * tileFbm2(vals, u + 0.4, v + 0.7, 23, 5, 2);
      ampC[jc * C + ic] = 0.8 + 0.4 * (0.5 + 0.5 * tileFbm2(vals, u + 0.5, v + 0.25, 3, 3, 2));
    }
  }
  const lerpC = (arr, u, v) => {
    const x = u * C;
    const y = v * C;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const i0 = x0 % C;
    const j0 = y0 % C;
    const i1 = (i0 + 1) % C;
    const j1 = (j0 + 1) % C;
    const a = arr[j0 * C + i0];
    const b = arr[j0 * C + i1];
    const c = arr[j1 * C + i0];
    const d = arr[j1 * C + i1];
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
  // Bucket the pairs on a 12 x 12 grid (1 m cells) so each texel tests only nearby ones.
  const B = 12;
  const buckets = Array.from({ length: B * B }, () => []);
  for (const pr of pairs) {
    const reach = Math.ceil(pr.r1 / (T / B)) + 1;
    const bi = Math.floor((pr.cx / T) * B);
    const bj = Math.floor((pr.cy / T) * B);
    for (let dj = -reach; dj <= reach; dj++) {
      for (let di = -reach; di <= reach; di++) {
        const list = buckets[(((bj + dj) % B) + B) % B * B + ((((bi + di) % B) + B) % B)];
        if (!list.includes(pr)) list.push(pr);
      }
    }
  }
  for (let j = 0; j < size; j++) {
    const v = j / size;
    const y = v * T;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const x = u * T;
      let phi = RIPPLE_CRESTS * u + lerpC(warpC, u, v);
      const list = buckets[Math.floor(v * B) * B + Math.floor(u * B)];
      for (let p = 0; p < list.length; p++) {
        const pr = list[p];
        // Minimum-image offsets so the defect field wraps with the tile.
        let dx = x - pr.cx;
        let dy = y - pr.cy;
        dx -= T * Math.round(dx / T);
        dy -= T * Math.round(dy / T);
        const r = Math.sqrt(dx * dx + dy * dy);
        if (r > pr.r1) continue;
        const px = dx - (pr.ax - pr.cx);
        const py = dy - (pr.ay - pr.cy);
        const qx = dx - (pr.bx - pr.cx);
        const qy = dy - (pr.by - pr.cy);
        // arg((z - a) / (z - b)): jumps by exactly 2 pi only on the segment a-b, where
        // the window is 1, so fract(phase) stays continuous.
        const ang = Math.atan2(py * qx - px * qy, px * qx + py * qy);
        const w = 1 - smooth01((r - pr.r0) / (pr.r1 - pr.r0));
        phi += (ang / (2 * Math.PI)) * w;
      }
      const s = phi - Math.floor(phi);
      const a = lerpC(ampC, u, v);
      height[j * size + i] = amp * (a * rippleProfile(s) + 0.05 * tileValue(vals, u * 128 + 3, v * 128 + 9, 128));
    }
  }
  blur3(height, size, size >= 1024 ? 1 : 0);
  return { height, texelM };
}

export function bakeRipple(size) {
  const { height, texelM } = makeRippleHeight(size);
  const vals = createLattice(0x51a7f);
  const data = new Uint8Array(size * size * 4);
  writePhysicalSlopes(height, size, texelM, RIPPLE_SLOPE_MAX, data, 0, 1);
  const hMax = (RIPPLE_TILE_M / RIPPLE_CRESTS / 14) * 1.3;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const k = j * size + i;
      data[k * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, height[k] / hMax)));
      const g = 0.5 + 0.5 * (0.6 * tileValue(vals, (i / size) * 64, (j / size) * 64, 64) + 0.4 * tileValue(vals, (i / size) * 256 + 5, (j / size) * 256, 256));
      data[k * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, g)));
    }
  }
  return { data, width: size, height: size };
}

export function bakeGrain(size) {
  const vals = createLattice(0x9a17);
  const height = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const k = j * size + i;
      height[k] = 0.7 * tileValue(vals, u * 128, v * 128, 128) + 0.3 * tileValue(vals, u * 256 + 3, v * 256 + 5, 256);
      const macro = 0.5 + 0.5 * tileFbm(vals, u + 0.3, v + 0.6, 4, 5) * 1.4;
      data[k * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, macro)));
      data[k * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + 0.5 * tileValue(vals, u * 200 + 11, v * 200 + 7, 200))));
    }
  }
  writeSlopes(height, size, data, 0, 1);
  return { data, width: size, height: size };
}

/**
 * Macro texture (see the module header). Tile = MACRO_TILE_M metres in the wind frame.
 * @param {number} size
 */
export function bakeMacro(size) {
  const vals = createLattice(0x3ac0);
  const height = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  const texelM = MACRO_TILE_M / size;
  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const k = j * size + i;
      // Dune skin: 6 m undulations (27 cells / 160 m), 12 cm high, a finer octave on top.
      height[k] = 0.12 * (0.75 * tileValue(vals, u * 27 + 0.5, v * 27 + 2.5, 27) + 0.25 * tileValue(vals, u * 54 + 9, v * 54 + 4, 54));
      const n40 = 0.5 + 0.5 * tileFbm(vals, u + 0.3, v + 0.6, 4, 5) * 1.4;
      // Wind streaks: elongated along u (downwind), 2-3 m across.
      const st = 0.62 * tileValue2(vals, u * 8 + 3, v * 64 + 7, 8, 64) + 0.38 * tileValue2(vals, u * 16 + 11, v * 128 + 1, 16, 128);
      data[k * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, n40)));
      data[k * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, 0.5 + 0.75 * st)));
    }
  }
  writePhysicalSlopes(height, size, texelM, MACRO_SLOPE_MAX, data, 0, 1);
  return { data, width: size, height: size };
}

/**
 * Periodic Worley (F1, F2) on a G x G jittered grid. Writes into `out` = [f1, f2, id].
 * Coordinates in cells (0..G).
 */
function worley(px, _unused, pyy, pr, G, x, y, out) {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  let f1 = 1e9;
  let f2 = 1e9;
  let id = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const gx = cx + dx;
      const gy = cy + dy;
      const c = (((gy % G) + G) % G) * G + (((gx % G) + G) % G);
      const ddx = gx + px[c] - x;
      const ddy = gy + pyy[c] - y;
      const d = Math.sqrt(ddx * ddx + ddy * ddy);
      if (d < f1) {
        f2 = f1;
        f1 = d;
        id = c;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  out[0] = f1;
  out[1] = f2;
  out[2] = pr[id];

  return out;
}

function jitterGrid(seed, G, lo = 0.12, hi = 0.88) {
  const rand = mulberry32(seed);
  const px = new Float32Array(G * G);
  const py = new Float32Array(G * G);
  const pr = new Float32Array(G * G);
  for (let i = 0; i < G * G; i++) {
    px[i] = lo + (hi - lo) * rand();
    py[i] = lo + (hi - lo) * rand();
    pr[i] = rand();
  }
  return { px, py, pr };
}

/**
 * Rock ground height (metres) over one tile. Exported for tests.
 *   joints = false: the ROCK_TILE_M micro layer (slab surface only: weathering cracks,
 *                   laminae terraces, pits, grain; no joints, so nothing repeats visibly);
 *   joints = true:  the ROCKJ_TILE_M slab layer described below.
 *
 * Three joint sets at non-orthogonal angles (lines dot(uv, k) = phase with integer k, so
 * the tile stays periodic): set A always open, set B mostly open, set C intermittent
 * (open-ended cracks that taper out). Closed joint loops cut the surface into slabs; the
 * slabs are found by connected-component labelling and each sits at its own height, so
 * neighbouring slabs step by 3-6 cm at the joints.
 * @param {number} size
 */
export function makeRockHeight(size, joints = false) {
  const vals = createLattice(joints ? 0x70d4 : 0x70c4);
  const rand = mulberry32(0x70c5);
  const mid = jitterGrid(0x70c6, joints ? 9 : 5);
  const pit = jitterGrid(0x70c7, 48, 0.2, 0.8);
  const T = joints ? ROCKJ_TILE_M : ROCK_TILE_M;
  // Joint spacing 1.5-5 m, irregular: set A along u, B and C at ~63 and ~108 degrees.
  const sets = joints
    ? [
        { kx: 0, ky: 1, ph: Array.from({ length: 6 }, (_, i) => (i + 0.2 + 0.6 * rand()) / 6), thr: -0.6, open: 1 },
        { kx: 2, ky: 1, ph: Array.from({ length: 2 }, (_, i) => (i + rand()) / 2), thr: -0.25, open: 0.9 },
        { kx: -1, ky: 3, ph: Array.from({ length: 2 }, (_, i) => (i + rand()) / 2), thr: 0.15, open: 0.75 },
      ]
    : [];
  for (const s of sets) s.len = Math.hypot(s.kx, s.ky);
  const n = size * size;
  const height = new Float32Array(n);
  const cavity = new Float32Array(n);
  const edge = new Float32Array(n); // metres to the nearest active joint
  const act = new Float32Array(n); // activity of that joint 0..1
  const label = new Int32Array(n).fill(-1);
  const wrapD = (d) => Math.abs(d - Math.round(d));
  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const k = j * size + i;
      // Domain warp so joints wander instead of running ruler-straight.
      const wu = 0.022 * tileValue(vals, u * 6, v * 6, 6) + 0.006 * tileValue(vals, u * 24 + 3, v * 24, 24);
      const wv = 0.022 * tileValue(vals, u * 6 + 5, v * 6 + 9, 6) + 0.006 * tileValue(vals, u * 24, v * 24 + 7, 24);
      const uu = u + wu;
      const vv = v + wv;
      let best = 1e9;
      let bestA = 0;
      for (let s = 0; s < sets.length; s++) {
        const S = sets[s];
        // Activity: set C (and a little of B) fades in and out along its lines.
        const a = smooth01((tileValue(vals, u * 5 + s * 13.1, v * 5 + s * 7.7, 5) - S.thr) / 0.18);
        if (a <= 0) continue;
        const f = uu * S.kx + vv * S.ky;
        for (const p of S.ph) {
          const d = (wrapD(f - p) / S.len) * T;
          // A fading joint narrows before it ends.
          const de = d / Math.max(0.05, a * S.open);
          if (de < best) {
            best = de;
            bestA = a * S.open;
          }
        }
      }
      edge[k] = best;
      act[k] = bestA;
    }
  }
  // Slabs: connected components of non-joint texels (periodic), closed joints only.
  const texelM = T / size;
  const isJoint = (k) => edge[k] < Math.max(0.012, texelM * 1.2) && act[k] > 0.45;
  const queue = new Int32Array(n);
  let comps = 0;
  const compH = [];
  for (let s = 0; s < n; s++) {
    if (label[s] >= 0 || isJoint(s)) continue;
    const id = comps++;
    // 3-6 cm steps between neighbouring slabs, a few higher or lower outliers.
    compH.push((rand() - 0.5) * 0.08 + (rand() < 0.15 ? (rand() - 0.5) * 0.05 : 0));
    let qh = 0;
    let qt = 0;
    queue[qt++] = s;
    label[s] = id;
    while (qh < qt) {
      const c = queue[qh++];
      const ci = c % size;
      const cj = (c - ci) / size;
      const nb = [cj * size + ((ci + 1) % size), cj * size + ((ci - 1 + size) % size), ((cj + 1) % size) * size + ci, ((cj - 1 + size) % size) * size + ci];
      for (const q of nb) {
        if (label[q] < 0 && !isJoint(q)) {
          label[q] = id;
          queue[qt++] = q;
        }
      }
    }
  }
  // Joint texels take the lower neighbouring slab (dilate labels into the joints).
  for (let pass = 0; pass < 6; pass++) {
    let changed = 0;
    for (let k = 0; k < n; k++) {
      if (label[k] >= 0) continue;
      const ci = k % size;
      const cj = (k - ci) / size;
      let lo = -1;
      for (const q of [cj * size + ((ci + 1) % size), cj * size + ((ci - 1 + size) % size), ((cj + 1) % size) * size + ci, ((cj - 1 + size) % size) * size + ci]) {
        const l = label[q];
        if (l >= 0 && (lo < 0 || compH[l] < compH[lo])) lo = l;
      }
      if (lo >= 0) {
        label[k] = -2 - lo; // provisional, resolved after the pass
        changed++;
      }
    }
    for (let k = 0; k < n; k++) if (label[k] <= -2) label[k] = -2 - label[k];
    if (!changed) break;
  }
  const w = [0, 0, 0];
  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const k = j * size + i;
      const e = edge[k];
      const a = act[k];
      let h = label[k] >= 0 ? compH[label[k]] : 0;
      // Slab tops undulate gently; edges round over into the joint.
      h += 0.008 * tileValue(vals, u * 3 + 1.7, v * 3 + 4.1, 3);
      h -= 0.016 * a * (1 - smooth01(e / 0.1)); // rounded lips
      h -= 0.065 * a * (1 - smooth01(e / 0.018)); // open joint
      const cJ = a * (1 - smooth01(e / 0.024));
      // Weathering cracks inside slabs: shallow, short.
      worley(mid.px, null, mid.py, mid.pr, 9, u * 9 + 0.3 * tileValue(vals, u * 12, v * 12, 12), v * 9, w);
      const eMid = (w[1] - w[0]) * (T / 9);
      const minor = (1 - smooth01(eMid / 0.008)) * smooth01((w[2] - 0.45) / 0.2);
      h -= 0.008 * minor;
      // Thin laminae eroded into micro-terraces with crisp risers.
      const lam = (0.5 + 0.5 * tileFbm(vals, u + 0.21, v + 0.67, 3, 3)) * 6.0;
      const lf = lam - Math.floor(lam);
      h += 0.005 * (Math.floor(lam) + smooth01((lf - 0.85) / 0.15));
      // Sparse solution pits 1-4 cm across.
      worley(pit.px, null, pit.py, pit.pr, 48, u * 48, v * 48, w);
      const pr = 0.06 + 0.12 * w[2];
      const pitD = w[2] > 0.82 ? 1 - smooth01(w[0] / pr) : 0;
      h -= 0.008 * pitD;
      // Grainy weathering.
      h += 0.003 * tileFbm(vals, u + 0.9, v + 0.1, 96, 3) + 0.004 * tileFbm(vals, u + 0.3, v + 0.3, 24, 2);
      height[k] = h;
      cavity[k] = Math.min(1, Math.max(cJ, minor * 0.45, pitD * 0.5));
    }
  }
  return { height, cavity, texelM };
}

export function bakeRock(size, joints = false) {
  const { height, cavity, texelM } = makeRockHeight(size, joints);
  const data = new Uint8Array(size * size * 4);
  writePhysicalSlopes(height, size, texelM, ROCK_SLOPE_MAX, data, 0, 1);
  for (let k = 0; k < height.length; k++) {
    data[k * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, (height[k] - ROCK_H_MIN) / ROCK_H_RANGE)));
    data[k * 4 + 3] = Math.round(255 * cavity[k]);
  }
  return { data, width: size, height: size };
}

export function bakeSalt(size) {
  const G = 12; // 2 m polygons
  const cells = jitterGrid(0x5a17, G, 0.15, 0.85);
  const vals = createLattice(0x5a18);
  const height = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  const w = [0, 0, 0];
  const cellM = SALT_TILE_M / G;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const u = i / size;
      const v = j / size;
      // look-terrain T7: the 15 cm wobble is weak (a strong one beaded the rims into zips).
      const wu = 0.006 * tileValue(vals, u * 48, v * 48, 48) + 0.0003 * tileValue(vals, u * 160, v * 160, 160);
      const wv = 0.006 * tileValue(vals, u * 48 + 7, v * 48 + 3, 48) + 0.0003 * tileValue(vals, u * 160 + 2, v * 160 + 8, 160);
      worley(cells.px, null, cells.py, cells.pr, G, (u + wu) * G, (v + wv) * G, w);
      const edge = w[1] - w[0];
      const e = edge * cellM; // metres to the crack
      // Raised pressure rim (peaks ~6 cm from the crack, 2.5 cm high), crack 1.5 cm wide.
      // look-terrain T7: one broad ridge (peak ~7 cm out, several texels wide), not a bead row.
      const rim = Math.exp(-Math.pow((e - 0.07) / 0.06, 2)) * 0.024;
      const crack = (1 - smooth01(e / 0.01)) * 0.022;
      const crust = 0.002 * tileValue(vals, u * 200, v * 200, 200);
      const k = j * size + i;
      height[k] = rim - crack + crust + (w[2] - 0.5) * 0.004;
      data[k * 4] = Math.round(255 * Math.min(1, edge / 0.25));
      data[k * 4 + 1] = Math.round(255 * w[2]);
    }
  }
  writePhysicalSlopes(height, size, SALT_TILE_M / size, 1.0, data, 2, 3);
  return { data, width: size, height: size };
}

const STRATA_PALETTE = [
  [142, 75, 51],
  [166, 106, 72],
  [176, 122, 69],
  [201, 169, 131],
  [87, 58, 46],
  [184, 112, 70],
  [156, 88, 58],
  [196, 140, 92],
  [128, 70, 50],
  [212, 176, 134],
];

/**
 * Bed colours of the terrain's cliffs. Units of 4 to 14 m (cliff-formers from the paler half of
 * the palette, slope-formers from the deeper half) keep a family likeness; the beds inside a
 * unit differ by a little value and hue, and about half of the contacts grade into each other.
 * (Every bed used to take any palette colour at full strength: cream against maroon every few
 * metres, which read as painted stripes.)
 */
export function bakeStrata() {
  const H = STRATA_ROWS;
  const W = 4;
  const rand = mulberry32(0x57a7a);
  const data = new Uint8Array(W * H * 4);
  const rowM = STRATA_REPEAT_M / H;
  const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const cols = [...STRATA_PALETTE].sort((a, b) => lum(a) - lum(b));
  const half = cols.length / 2;
  const mean = [0, 1, 2].map((c) => cols.reduce((t, col) => t + col[c], 0) / cols.length);
  const base = new Float32Array(H * 3);
  const shade = new Float32Array(H);
  const hardness = new Uint8Array(H);
  const soft = new Uint8Array(H); // half width (rows) of the graded contact at this row
  let y = 0;
  let cliff = true;
  while (y < H) {
    const unitEnd = Math.min(H, y + Math.round((4 + 10 * rand()) / rowM));
    const unit = cols[Math.floor(rand() * half) + (cliff ? half : 0)];
    const unitTint = 0.95 + 0.1 * rand();
    while (y < unitEnd) {
      // Log-distributed bed thickness 0.3-4 m.
      const thickM = 0.3 * Math.pow(4 / 0.3, rand() * rand() * 1.3);
      const thick = Math.max(4, Math.round(thickM / rowM));
      const other = cols[Math.floor(rand() * cols.length)];
      const k = 0.06 + 0.16 * rand();
      const hard = rand() < (cliff ? 0.6 : 0.2) ? 190 + rand() * 65 : rand() * 90;
      const tint = unitTint * (0.94 + 0.12 * rand());
      const graded = rand() < 0.5 ? 3 + Math.floor(rand() * 9) : 1;
      // Fine laminae inside a bed (random 1-4 rows, each its own shade: no regular period).
      const lamAmp = 0.03 + 0.05 * rand();
      let lamLeft = 0;
      let lamShade = 1;
      for (let q = 0; q < thick && y < unitEnd; q++, y++) {
        if (lamLeft <= 0) {
          lamLeft = 1 + Math.floor(rand() * rand() * 4.99);
          lamShade = 1 + lamAmp * (rand() * 2 - 1);
        }
        lamLeft--;
        for (let c = 0; c < 3; c++) base[y * 3 + c] = (mean[c] * 0.42 + unit[c] * (0.58 - k) + other[c] * k) * tint;
        shade[y] = 0.97 * lamShade + 0.02 * (rand() - 0.5);
        hardness[y] = hard;
        soft[y] = graded;
      }
    }
    cliff = rand() < (cliff ? 0.3 : 0.75);
  }
  for (y = 0; y < H; y++) {
    const r = soft[y];
    for (let c = 0; c < 3; c++) {
      let sum = 0;
      for (let q = -r; q <= r; q++) sum += base[((y + q + H) % H) * 3 + c];
      const v = Math.min(255, (sum / (2 * r + 1)) * shade[y]);
      for (let x = 0; x < W; x++) data[(y * W + x) * 4 + c] = v;
    }
    for (let x = 0; x < W; x++) data[(y * W + x) * 4 + 3] = hardness[y];
  }
  return { data, width: W, height: H };
}

/**
 * Bake every terrain texture. Returns plain RGBA8 arrays.
 * @param {number} rippleSize 512, 1024 or 2048
 */
export function bakeAll(rippleSize) {
  return {
    ripple: bakeRipple(rippleSize),
    grain: bakeGrain(512),
    macro: bakeMacro(512),
    rock: bakeRock(512),
    rockJ: bakeRock(1024, true),
    salt: bakeSalt(1024),
    strata: bakeStrata(),
  };
}
