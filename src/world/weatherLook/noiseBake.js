/**
 * Tiling noise bakes for the storm look (pure, no three.js): 2D value / ridged fBm and a 3D
 * billow volume (inverted Worley fBm) baked slab by slab so no frame pays for all of it.
 * @module world/weatherLook/noiseBake
 */

/** Integer hash to [0, 1). */
export function hash3(x, y, z, seed) {
  let h = (Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ Math.imul(z, 0x9e3779b1) ^ seed) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
const wrap = (i, p) => ((i % p) + p) % p;

/**
 * Tiling 2D value noise: lattice period `p` cells over the unit square, sampled at (u, v) in 0..1.
 * @returns {number} 0..1
 */
export function valueNoise2(u, v, p, seed) {
  const x = u * p;
  const y = v * p;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const a = hash3(wrap(ix, p), wrap(iy, p), 0, seed);
  const b = hash3(wrap(ix + 1, p), wrap(iy, p), 0, seed);
  const c = hash3(wrap(ix, p), wrap(iy + 1, p), 0, seed);
  const d = hash3(wrap(ix + 1, p), wrap(iy + 1, p), 0, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/**
 * Tiling 2D fBm with anisotropic lattice periods (`px` along u, `py` along v), `oct` octaves.
 * @param {boolean} ridged sharp ridges (streamer cores) instead of soft blobs
 */
export function fbm2(u, v, px, py, oct, seed, ridged) {
  let s = 0;
  let a = 0.5;
  let norm = 0;
  for (let o = 0; o < oct; o++) {
    const k = 1 << o;
    let n = valueNoise2Aniso(u, v, px * k, py * k, seed + o * 101);
    if (ridged) {
      n = 1 - Math.abs(2 * n - 1);
      n *= n;
    }
    s += a * n;
    norm += a;
    a *= 0.5;
  }
  return s / norm;
}

function valueNoise2Aniso(u, v, px, py, seed) {
  const x = u * px;
  const y = v * py;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const a = hash3(wrap(ix, px), wrap(iy, py), 0, seed);
  const b = hash3(wrap(ix + 1, px), wrap(iy, py), 0, seed);
  const c = hash3(wrap(ix, px), wrap(iy + 1, py), 0, seed);
  const d = hash3(wrap(ix + 1, px), wrap(iy + 1, py), 0, seed);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/**
 * Flow texture (RG, `n` x `n`, tiling): R = ridged fBm (streamer cores, stretched 1:1 here; the
 * shaders stretch it along the wind), G = soft value fBm.
 * @param {number} n
 * @param {number} seed
 * @returns {Uint8Array} n*n*2 bytes
 */
export function bakeFlow(n = 256, seed = 0x51a7) {
  const out = new Uint8Array(n * n * 2);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const u = i / n;
      const v = j / n;
      const r = fbm2(u, v, 4, 4, 4, seed, true);
      const g = fbm2(u, v, 4, 4, 4, seed ^ 0x9e37, false);
      const k = (j * n + i) * 2;
      out[k] = Math.max(0, Math.min(255, Math.round(r * 255)));
      out[k + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
    }
  }
  return out;
}

/**
 * Gust texture (R, `n` x `n`, tiling): smooth value noise with a contrast stretch, so bands
 * of strong wind alternate with lulls.
 * @returns {Uint8Array} n*n bytes
 */
export function bakeGust(n = 64, seed = 0x6a57) {
  const out = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const v = fbm2(i / n, j / n, 4, 4, 2, seed, false);
      out[j * n + i] = Math.max(0, Math.min(255, Math.round((0.5 + (v - 0.5) * 1.8) * 255)));
    }
  }
  return out;
}

/**
 * Byte scale of the stored billow gradient: `128 + (R[x + 2] - R[x - 2]) * VOL_GRAD_SCALE`.
 * The difference spans four texels (the finest billows are four texels wide), so the slope is
 * that of the rounded shapes, not of every pinched crease between them.
 */
export const VOL_GRAD_SCALE = 1.0;

/**
 * Incremental 3D billow volume: `n`^3 RGBA8, R = inverted Worley fBm (cauliflower), G = value
 * fBm (warp / erosion), B and A = the gradient of R along x and y (central differences, wrapped),
 * so one fetch gives a billow and the slope of its surface. Call `step(budgetMs)` each frame
 * until `done`.
 * @param {number} n
 * @param {number} seed
 * @param {() => number} now ms clock
 */
export function createVolumeBake(n = 64, seed = 0x77b1, now = () => Date.now()) {
  const data = new Uint8Array(n * n * n * 4);
  const OCT = [4, 8, 16];
  // One feature point per cell for each octave.
  const feats = OCT.map((p, o) => {
    const f = new Float32Array(p * p * p * 3);
    for (let z = 0; z < p; z++)
      for (let y = 0; y < p; y++)
        for (let x = 0; x < p; x++) {
          const k = ((z * p + y) * p + x) * 3;
          f[k] = hash3(x, y, z, seed + o * 7 + 1);
          f[k + 1] = hash3(x, y, z, seed + o * 7 + 2);
          f[k + 2] = hash3(x, y, z, seed + o * 7 + 3);
        }
    return f;
  });
  function worley(u, v, w, o) {
    const p = OCT[o];
    const f = feats[o];
    const x = u * p;
    const y = v * p;
    const z = w * p;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    let best = 9;
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const cx = ix + dx;
          const cy = iy + dy;
          const cz = iz + dz;
          const k = ((wrap(cz, p) * p + wrap(cy, p)) * p + wrap(cx, p)) * 3;
          const ex = cx + f[k] - x;
          const ey = cy + f[k + 1] - y;
          const ez = cz + f[k + 2] - z;
          const d = ex * ex + ey * ey + ez * ez;
          if (d < best) best = d;
        }
    return Math.min(1, Math.sqrt(best));
  }
  function value3(u, v, w, p, s) {
    const x = u * p;
    const y = v * p;
    const z = w * p;
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = fade(x - ix);
    const fy = fade(y - iy);
    const fz = fade(z - iz);
    const h = (a, b, c) => hash3(wrap(a, p), wrap(b, p), wrap(c, p), s);
    const l = (a, b, t) => a + (b - a) * t;
    return l(
      l(l(h(ix, iy, iz), h(ix + 1, iy, iz), fx), l(h(ix, iy + 1, iz), h(ix + 1, iy + 1, iz), fx), fy),
      l(l(h(ix, iy, iz + 1), h(ix + 1, iy, iz + 1), fx), l(h(ix, iy + 1, iz + 1), h(ix + 1, iy + 1, iz + 1), fx), fy),
      fz,
    );
  }
  const st = { data, n, slab: 0, gradSlab: 0, done: false };
  st.step = (budgetMs = 4) => {
    if (st.done) return true;
    const t0 = now();
    // Second pass, once every slab holds R: the gradient of R along x and y.
    while (st.slab >= n && st.gradSlab < n) {
      const z = st.gradSlab;
      for (let y = 0; y < n; y++) {
        const yp = wrap(y + 2, n);
        const ym = wrap(y - 2, n);
        for (let x = 0; x < n; x++) {
          const k = ((z * n + y) * n + x) * 4;
          const dx = data[((z * n + y) * n + wrap(x + 2, n)) * 4] - data[((z * n + y) * n + wrap(x - 2, n)) * 4];
          const dy = data[((z * n + yp) * n + x) * 4] - data[((z * n + ym) * n + x) * 4];
          data[k + 2] = Math.max(0, Math.min(255, Math.round(128 + dx * VOL_GRAD_SCALE)));
          data[k + 3] = Math.max(0, Math.min(255, Math.round(128 + dy * VOL_GRAD_SCALE)));
        }
      }
      st.gradSlab++;
      if (now() - t0 > budgetMs) break;
    }
    while (st.slab < n) {
      const z = st.slab;
      const w = (z + 0.5) / n;
      for (let y = 0; y < n; y++) {
        const v = (y + 0.5) / n;
        for (let x = 0; x < n; x++) {
          const u = (x + 0.5) / n;
          const b = 0.625 * (1 - worley(u, v, w, 0)) + 0.25 * (1 - worley(u, v, w, 1)) + 0.125 * (1 - worley(u, v, w, 2));
          const g = (0.6 * value3(u, v, w, 4, seed + 31) + 0.4 * value3(u, v, w, 8, seed + 37));
          const k = ((z * n + y) * n + x) * 4;
          data[k] = Math.round(Math.min(1, Math.max(0, (b - 0.2) / 0.7)) * 255);
          data[k + 1] = Math.round(g * 255);
          data[k + 2] = 128;
          data[k + 3] = 128;
        }
      }
      st.slab++;
      if (now() - t0 > budgetMs) break;
    }
    st.done = st.slab >= n && st.gradSlab >= n;
    return st.done;
  };
  return st;
}
