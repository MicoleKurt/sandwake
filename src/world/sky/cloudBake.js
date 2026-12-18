/**
 * High-cloud tile bake (look-terrain T2). Pure: runs in a worker (cloudBake.worker.js) or in
 * slices on the main thread. Every channel tiles seamlessly (periodic lattices).
 *   R  cirrus: fbm stretched 6:1 and domain-warped, so streaks wave instead of ruling lines
 *   G  puffs: Worley fbm (soft cells, altocumulus flecks)
 *   B  fine detail fbm
 *   A  low-frequency coverage
 * Values are contrast-stretched to 0..255 so the shader thresholds mean the same coverage on
 * every seed.
 * @module world/sky/cloudBake
 */

function hash2(i, j, seed) {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 2246822519)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const mod = (a, n) => ((a % n) + n) % n;

/** Periodic value noise on a px x py lattice over the unit square, in [0, 1]. */
function vnoise(u, v, px, py, seed) {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let fx = x - ix;
  let fy = y - iy;
  fx = fx * fx * (3 - 2 * fx);
  fy = fy * fy * (3 - 2 * fy);
  const x0 = mod(ix, px);
  const x1 = mod(ix + 1, px);
  const y0 = mod(iy, py);
  const y1 = mod(iy + 1, py);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

function fbm(u, v, px, py, oct, seed) {
  let s = 0;
  let w = 0.5;
  let n = 0;
  for (let o = 0; o < oct; o++) {
    s += w * vnoise(u, v, px << o, py << o, seed + o * 101);
    n += w;
    w *= 0.5;
  }
  return s / n;
}

/** Periodic Worley F1 on an n x n jittered grid, returns 1 - distance (cells) clamped. */
function worley(u, v, n, seed) {
  const x = u * n;
  const y = v * n;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let best = 9;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const cx = ix + i;
      const cy = iy + j;
      const hx = hash2(mod(cx, n), mod(cy, n), seed);
      const hy = hash2(mod(cx, n), mod(cy, n), seed + 7);
      const dx = cx + 0.15 + 0.7 * hx - x;
      const dy = cy + 0.15 + 0.7 * hy - y;
      const d = dx * dx + dy * dy;
      if (d < best) best = d;
    }
  }
  return Math.max(0, 1 - Math.sqrt(best));
}

/**
 * Raw (unnormalised) channel values for one texel.
 * @param {number} u 0..1
 * @param {number} v 0..1
 * @param {number} seed
 * @param {Float32Array} out length >= 4
 */
export function cloudTexel(u, v, seed, out) {
  // Domain warp (periodic) so cirrus streaks wave and fork.
  const wu = u + 0.06 * (fbm(u, v, 3, 3, 2, seed + 11) - 0.5);
  const wv = v + 0.12 * (fbm(u, v, 2, 4, 2, seed + 23) - 0.5);
  // Streaks: long along u, narrow across (6:1).
  out[0] = fbm(wu, wv, 2, 12, 4, seed + 31);
  out[1] = 0.6 * worley(u, v, 6, seed + 41) + 0.3 * worley(u, v, 12, seed + 43) + 0.1 * worley(u, v, 24, seed + 47);
  out[2] = fbm(u, v, 16, 16, 3, seed + 53);
  out[3] = fbm(u, v, 2, 2, 3, seed + 61);
  return out;
}

/**
 * Bake rows [row0, row1) of a size x size tile into raw float channels.
 * @param {Float32Array} raw size * size * 4
 */
export function bakeCloudRows(raw, size, seed, row0, row1) {
  const t = new Float32Array(4);
  for (let j = row0; j < row1; j++) {
    for (let i = 0; i < size; i++) {
      cloudTexel((i + 0.5) / size, (j + 0.5) / size, seed, t);
      const o = (j * size + i) * 4;
      raw[o] = t[0];
      raw[o + 1] = t[1];
      raw[o + 2] = t[2];
      raw[o + 3] = t[3];
    }
  }
}

/** Contrast-stretch each channel to the 1st..99th percentile and quantise to bytes. */
export function finishCloudTile(raw, size) {
  const n = size * size;
  const out = new Uint8Array(n * 4);
  const hist = new Uint32Array(1024);
  for (let c = 0; c < 4; c++) {
    let mn = Infinity;
    let mx = -Infinity;
    for (let k = 0; k < n; k++) {
      const v = raw[k * 4 + c];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    hist.fill(0);
    const span = mx - mn || 1;
    for (let k = 0; k < n; k++) hist[Math.min(1023, Math.floor(((raw[k * 4 + c] - mn) / span) * 1024))]++;
    let acc = 0;
    let lo = 0;
    let hi = 1023;
    for (let b = 0; b < 1024; b++) {
      acc += hist[b];
      if (acc < n * 0.01) lo = b;
      if (acc < n * 0.99) hi = b;
    }
    const a = mn + (lo / 1024) * span;
    const z = mn + ((hi + 1) / 1024) * span;
    for (let k = 0; k < n; k++) {
      const v = (raw[k * 4 + c] - a) / (z - a);
      out[k * 4 + c] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
    }
  }
  return out;
}

/**
 * Whole tile in one call (worker or tests).
 * @param {number} size
 * @param {number} seed
 */
export function bakeCloudTile(size, seed) {
  const raw = new Float32Array(size * size * 4);
  bakeCloudRows(raw, size, seed, 0, size);
  return finishCloudTile(raw, size);
}
