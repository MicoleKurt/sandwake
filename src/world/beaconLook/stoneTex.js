/**
 * Tileable dressed-stone map for the beacon masonry (spec beacon-realism B5): a 512^2 tile
 * covering 0.5 m of a block face, worked with a point chisel. Round pits 1-2 cm across are
 * struck in diagonal passes (rows about 1.4 cm apart, one pass direction per tile plus a
 * sparser cross pass), over a fine grain.
 *
 * Channels (RGBA8): R, G = height slope d h / d u, d h / d v (metres per metre) * 0.5 + 0.5;
 * B = height (0 = 4 mm deep, 1 = proud); A = cavity (1 = open face, 0 = bottom of a pit).
 * Mipmapped and anisotropic, so the tooling fades to an even rough surface with distance
 * rather than aliasing; the shader takes the normal from the stored slope (no screen-space
 * derivatives of a height).
 * @module world/beaconLook/stoneTex
 */
import * as THREE from 'three';
import { mulberry32 } from '../../core/rng.js';

/** Tile size in metres (block-local UV is in metres). */
export const STONE_TILE_M = 0.5;
const N = 512;
const DEPTH = 0.004;

/**
 * Height field of the tile (metres, <= 0), tileable. Pure; exported for tests.
 * @param {number} [n] resolution
 * @param {number} [seed]
 * @returns {Float32Array}
 */
export function dressedHeight(n = N, seed = 0x7e11) {
  const rnd = mulberry32(seed >>> 0);
  const h = new Float32Array(n * n);
  const px = STONE_TILE_M / n;
  // Fine grain: a few random octaves of tileable value noise, +-0.25 mm.
  const grain = (cells, amp) => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd() - 0.5;
    for (let y = 0; y < n; y++) {
      const fy = (y / n) * cells;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < n; x++) {
        const fx = (x / n) * cells;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const a = g[(y0 % cells) * cells + (x0 % cells)];
        const b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
        const c = g[((y0 + 1) % cells) * cells + (x0 % cells)];
        const d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
        h[y * n + x] += amp * (a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy);
      }
    }
  };
  grain(16, 0.0006);
  grain(64, 0.0004);
  grain(128, 0.00025);
  // Pits: spherical dents struck along diagonal passes.
  const pit = (cx, cy, r, d) => {
    const rp = Math.ceil(r / px);
    const ix = Math.round(cx / px);
    const iy = Math.round(cy / px);
    for (let j = -rp; j <= rp; j++) {
      for (let i = -rp; i <= rp; i++) {
        const dx = (ix + i) * px - cx;
        const dy = (iy + j) * px - cy;
        const q = (dx * dx + dy * dy) / (r * r);
        if (q >= 1) continue;
        // Slightly flat-bottomed dent with a soft lip.
        const v = -d * (1 - q) * (1 - q * 0.35);
        const k = (((iy + j) % n) + n) % n * n + ((((ix + i) % n) + n) % n);
        h[k] = Math.min(h[k], v + h[k] * 0.3);
      }
    }
  };
  const passes = [
    { a: 0.7 + rnd() * 0.25, gap: 0.014, step: 0.011, dens: 0.9 },
    { a: -0.75 - rnd() * 0.25, gap: 0.026, step: 0.015, dens: 0.4 },
  ];
  for (const p of passes) {
    const ca = Math.cos(p.a);
    const sa = Math.sin(p.a);
    const L = STONE_TILE_M;
    // Walk rotated rows across a square larger than the tile, keeping the pits inside it.
    for (let row = -L * 1.5; row < L * 1.5; row += p.gap * (0.85 + rnd() * 0.3)) {
      for (let s = -L * 1.5; s < L * 1.5; s += p.step * (0.75 + rnd() * 0.5)) {
        if (rnd() > p.dens) continue;
        const x = ca * s - sa * row + (rnd() - 0.5) * 0.004;
        const y = sa * s + ca * row + (rnd() - 0.5) * 0.004;
        // Each pit once (the dent itself wraps across the tile edge).
        if (x < 0 || x >= L || y < 0 || y >= L) continue;
        const r = 0.005 + rnd() * 0.0055;
        pit(x, y, r, DEPTH * (0.45 + rnd() * 0.55));
      }
    }
  }
  return h;
}

let tex = null;

/**
 * The shared dressed-stone texture (built once, about 30 ms).
 * @param {THREE.WebGLRenderer} [renderer] for the anisotropy limit
 * @returns {THREE.DataTexture}
 */
export function getDressedStone(renderer) {
  if (tex) return tex;
  const n = N;
  const h = dressedHeight(n);
  const px = STONE_TILE_M / n;
  // Local mean (box blur radius 6 px) for the cavity.
  const mean = new Float32Array(n * n);
  {
    const tmp = new Float32Array(n * n);
    const R = 6;
    for (let y = 0; y < n; y++) {
      let s = 0;
      for (let i = -R; i <= R; i++) s += h[y * n + ((i + n) % n)];
      for (let x = 0; x < n; x++) {
        tmp[y * n + x] = s / (2 * R + 1);
        s += h[y * n + ((x + R + 1) % n)] - h[y * n + ((x - R + n) % n)];
      }
    }
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let i = -R; i <= R; i++) s += tmp[((i + n) % n) * n + x];
      for (let y = 0; y < n; y++) {
        mean[y * n + x] = s / (2 * R + 1);
        s += tmp[((y + R + 1) % n) * n + x] - tmp[((y - R + n) % n) * n + x];
      }
    }
  }
  const data = new Uint8Array(n * n * 4);
  const b8 = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const k = y * n + x;
      const du = (h[y * n + ((x + 1) % n)] - h[y * n + ((x - 1 + n) % n)]) / (2 * px);
      const dv = (h[((y + 1) % n) * n + x] - h[((y - 1 + n) % n) * n + x]) / (2 * px);
      data[k * 4] = b8(du * 0.5 + 0.5);
      data[k * 4 + 1] = b8(dv * 0.5 + 0.5);
      data[k * 4 + 2] = b8(1 + h[k] / DEPTH);
      data[k * 4 + 3] = b8(1 - Math.max(0, mean[k] - h[k]) / (DEPTH * 0.6));
    }
  }
  const t = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = Math.min(4, renderer?.capabilities?.getMaxAnisotropy?.() ?? 4);
  t.needsUpdate = true;
  tex = t;
  return t;
}
