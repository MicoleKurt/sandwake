/**
 * Terrain tile builder. Runs in a Web Worker (and on the main thread as a fallback).
 *
 * A tile is an (n+1) x (n+1) vertex grid of `size` metres with its min corner at (x0, z0),
 * followed by 4 * (n+1) skirt vertices hanging below the border to hide LOD cracks.
 * Positions are local to the tile corner (better float precision); the mesh is placed at
 * (x0, 0, z0). Attributes:
 *   position Float32 x3, normal Float32 x3,
 *   aSurf    Uint8 x4 normalised (rock, salt, red, dark),
 *   aMisc    Uint8 x4 normalised (crest, wet zone, n170, n900):
 *            wet zone = oasis shore band within ~0.8 m of height above the water (the shader
 *            draws the crisp swash line inside it from the fragment height);
 *            n170 / n900 = broad tone noises (170 m / 900 m features, 0.5 = mean), moved here
 *            from per-pixel texture fetches.
 *
 * Besides the mesh, every tile carries a DETAIL texture at twice the vertex density
 * ((2n+1)^2 texels, texel k centred on local coordinate k * size / 2n), RGBA half float:
 *   R, G = heightfield slope dh/dx, dh/dz from central differences of the true heightfield
 *          (never from mesh normals, which round the crests),
 *   B    = rock exposure 0..1 (crisper than the per-vertex value),
 *   A    = convexity (crest sharpness per metre, >0 on crests).
 * The terrain shader takes its macro normal from this texture, so shading never shows the
 * triangulation and a crest terminator is one texel (0.5 m near the camera) wide.
 *
 * The index buffer is per tile: each grid quad is split along the diagonal that best fits
 * the true height at the quad centre, so ridges and crests follow triangle edges instead of
 * being cut into stair-steps. On tiles with >= CREST_SNAP_SPACING m vertex spacing (never
 * under the player), a vertex next to a sharp crest is raised to the crest height found
 * between it and its neighbour, so the silhouette keeps the true crest height between
 * vertices instead of dipping into a scalloped polyline.
 * @module world/terrain.worker
 */
import { sampleTerrain, WATER_LEVEL } from './heightfield.js';
import { createNoise } from '../core/noise.js';
import { toHalf } from './halfFloat.js';

/** Vertex spacing (m) from which crest vertices are snapped up to the true crest. */
export const CREST_SNAP_SPACING = 2;
/** Padding of the half-spacing sample grid (samples beyond the tile edge). */
const PAD = 2;
const toneNoise = createNoise(0x70e5);

/**
 * Vertex count of a tile with n segments per side (grid plus skirts).
 * @param {number} n
 */
export function tileVertexCount(n) {
  return (n + 1) * (n + 1) + 4 * (n + 1);
}

/** Detail texture edge in texels for n segments. */
export function detailSize(n) {
  return 2 * n + 1;
}

/** Index count of a tile with n segments (grid plus double-sided skirts). */
export function tileIndexCount(n) {
  return n * n * 6 + 4 * n * 12;
}

/**
 * @typedef {Object} TileBuffers
 * @property {Float32Array} pos
 * @property {Float32Array} nor
 * @property {Uint8Array} surf
 * @property {Uint8Array} misc
 * @property {Uint16Array} detail  half floats, detailSize(n)^2 * 4
 * @property {Uint16Array|Uint32Array} index
 */

/** Scratch grids per n (with a one-sample border), reused between builds. */
const scratch = new Map();

function scratchFor(n) {
  let s = scratch.get(n);
  if (!s) {
    const W2 = 2 * n + 1 + 2 * PAD;
    s = { H: new Float64Array(W2 * W2), R: new Float32Array(W2 * W2), V: new Float64Array((n + 1) * (n + 1)) };
    scratch.set(n, s);
  }
  return s;
}

function q8(v) {
  return v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255);
}

export { toHalf, fromHalf } from './halfFloat.js';

/**
 * Choose the quad diagonal: true = split along a-d (corner (i,j) to (i+1,j+1)),
 * false = along b-c. Picks the diagonal whose midpoint best matches the true centre height.
 * @param {number} ha height at (i, j)
 * @param {number} hb height at (i+1, j)
 * @param {number} hc height at (i, j+1)
 * @param {number} hd height at (i+1, j+1)
 * @param {number} hm true height at the quad centre
 */
export function splitAlongAD(ha, hb, hc, hd, hm) {
  return Math.abs((ha + hd) * 0.5 - hm) < Math.abs((hb + hc) * 0.5 - hm);
}

/**
 * Build tile vertex data, detail texture and index buffer.
 * @param {number} x0 tile min x, metres
 * @param {number} z0 tile min z, metres
 * @param {number} size tile edge, metres
 * @param {number} n segments per side
 * @param {TileBuffers|null} reuse arrays to fill (must have the right lengths) or null
 * @returns {{ buffers: TileBuffers, minY: number, maxY: number }}
 */
export function buildTileData(x0, z0, size, n, reuse) {
  const vc = tileVertexCount(n);
  const M = detailSize(n);
  const ic = tileIndexCount(n);
  const ok = reuse && reuse.pos && reuse.pos.length === vc * 3 && reuse.detail && reuse.detail.length === M * M * 4 && reuse.index && reuse.index.length === ic;
  const pos = ok ? reuse.pos : new Float32Array(vc * 3);
  const nor = ok ? reuse.nor : new Float32Array(vc * 3);
  const surf = ok ? reuse.surf : new Uint8Array(vc * 4);
  const misc = ok ? reuse.misc : new Uint8Array(vc * 4);
  const detail = ok ? reuse.detail : new Uint16Array(M * M * 4);
  const index = ok ? reuse.index : vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);

  const e = size / n;
  const h2 = e / 2; // detail spacing
  const W2 = 2 * n + 1 + 2 * PAD; // padded detail grid
  const { H, R, V } = scratchFor(n);
  const snap = e >= CREST_SNAP_SPACING;
  let minY = Infinity;
  let maxY = -Infinity;

  for (let j = 0; j < W2; j++) {
    const z = z0 + (j - PAD) * h2;
    for (let i = 0; i < W2; i++) {
      const x = x0 + (i - PAD) * h2;
      const s = sampleTerrain(x, z);
      const k = j * W2 + i;
      H[k] = s.h;
      R[k] = s.rock - s.sandTop;
      // Vertices sit on the even detail samples.
      const di = i - PAD;
      const dj = j - PAD;
      if (di < 0 || dj < 0 || di > 2 * n || dj > 2 * n || di & 1 || dj & 1) continue;
      const gi = di >> 1;
      const gj = dj >> 1;
      const v = gj * (n + 1) + gi;
      const h = s.h;
      pos[v * 3] = gi * e;
      pos[v * 3 + 1] = h;
      pos[v * 3 + 2] = gj * e;
      surf[v * 4] = q8((R[k] + 0.6) / 1.2);
      surf[v * 4 + 1] = q8(s.salt);
      surf[v * 4 + 2] = q8(s.red);
      surf[v * 4 + 3] = q8(s.dark);
      // Wet zone: the last ~0.8 m of height above the oasis water (wet swash band plus the
      // damp ramp above it; the shader draws the swash line from the fragment height).
      const above = (h - WATER_LEVEL) / 0.8;
      misc[v * 4 + 1] = q8(s.tharn * (1 - (above <= 0 ? 0 : above >= 1 ? 1 : above * above * (3 - 2 * above))));
      // Broad tone noises (were three texture fetches per pixel).
      misc[v * 4 + 2] = q8(0.5 + 0.5 * Math.max(-1, Math.min(1, 1.25 * toneNoise.fbm(x / 170 + 3.1, z / 170 - 7.3, 3))));
      misc[v * 4 + 3] = q8(0.5 + 0.5 * Math.max(-1, Math.min(1, 1.25 * toneNoise.fbm(x / 900 - 11.7, z / 900 + 5.2, 2))));
    }
  }

  // Detail texture: slopes and convexity from the padded half-spacing grid.
  for (let dj = 0; dj < M; dj++) {
    for (let di = 0; di < M; di++) {
      const k = (dj + PAD) * W2 + (di + PAD);
      const hc = H[k];
      const hl = H[k - 1];
      const hr = H[k + 1];
      const hu = H[k - W2];
      const hd = H[k + W2];
      const sx = (hr - hl) / (2 * h2);
      const sz = (hd - hu) / (2 * h2);
      const lap = (4 * hc - hl - hr - hu - hd) / h2;
      const o = (dj * M + di) * 4;
      detail[o] = toHalf(sx);
      detail[o + 1] = toHalf(sz);
      const rm = (R[k] + 0.6) / 1.2;
      detail[o + 2] = toHalf(rm < 0 ? 0 : rm > 1 ? 1 : rm);
      detail[o + 3] = toHalf(lap);
    }
  }

  // Crest snapping (coarse tiles only): a vertex whose half-spacing neighbour sits on a
  // sharp crest (higher than both the vertex and the sample beyond it, with a slope break)
  // is raised to that crest height. Uses only world-position samples, so neighbouring tiles
  // of the same level agree on shared border vertices.
  for (let gj = 0; gj <= n; gj++) {
    for (let gi = 0; gi <= n; gi++) {
      const k = (2 * gj + PAD) * W2 + (2 * gi + PAD);
      let hv = H[k];
      if (snap) {
        const h0 = H[k];
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dz) continue;
            const d = dz * W2 + dx;
            const hm = H[k + d];
            const hb = H[k + 2 * d];
            const len = h2 * (dx && dz ? Math.SQRT2 : 1);
            // Slope break across the crest sample, per metre of run.
            if (hm > hv && hm > hb && (2 * hm - h0 - hb) / len > 0.25) hv = hm;
          }
        }
      }
      V[gj * (n + 1) + gi] = hv;
      pos[(gj * (n + 1) + gi) * 3 + 1] = hv;
      if (hv < minY) minY = hv;
      if (hv > maxY) maxY = hv;
    }
  }

  // Vertex normals and crest sharpness (one vertex spacing, kept for the wake and as a
  // fallback; the fragment shader uses the detail texture).
  for (let gj = 0; gj <= n; gj++) {
    for (let gi = 0; gi <= n; gi++) {
      const k = (2 * gj + PAD) * W2 + (2 * gi + PAD);
      const hc = H[k];
      const hl = H[k - 2];
      const hr = H[k + 2];
      const hu = H[k - 2 * W2];
      const hd = H[k + 2 * W2];
      // Normal from the nearer samples (half spacing): sharper than the mesh.
      const dx = (H[k + 1] - H[k - 1]) / (2 * h2);
      const dz = (H[k + W2] - H[k - W2]) / (2 * h2);
      const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
      const v = gj * (n + 1) + gi;
      nor[v * 3] = -dx * inv;
      nor[v * 3 + 1] = inv;
      nor[v * 3 + 2] = -dz * inv;
      const lap = (4 * hc - hl - hr - hu - hd) / e;
      misc[v * 4] = q8((lap - 0.06) * 1.1);
    }
  }

  // Skirts: copy each border vertex, dropped below the surface. The drop follows the local
  // relief along the edge: a coarser neighbour interpolates linearly between every other
  // border sample, so its edge can sit up to the along-edge height step away from ours.
  const skirtBase = Math.max(2, e * 1.5);
  let deepest = skirtBase;
  let sv = (n + 1) * (n + 1);
  for (let edge = 0; edge < 4; edge++) {
    for (let k = 0; k <= n; k++) {
      let gi;
      let gj;
      if (edge === 0) {
        gi = k;
        gj = 0;
      } else if (edge === 1) {
        gi = n;
        gj = k;
      } else if (edge === 2) {
        gi = n - k;
        gj = n;
      } else {
        gi = 0;
        gj = n - k;
      }
      const v = gj * (n + 1) + gi;
      const hcI = (2 * gj + PAD) * W2 + (2 * gi + PAD);
      const step = edge === 0 || edge === 2 ? 2 : 2 * W2; // neighbours along this edge
      const hc = H[hcI];
      const skirt = skirtBase + Math.max(Math.abs(hc - H[hcI - step]), Math.abs(hc - H[hcI + step])) + (V[gj * (n + 1) + gi] - hc);
      if (skirt > deepest) deepest = skirt;
      pos[sv * 3] = pos[v * 3];
      pos[sv * 3 + 1] = pos[v * 3 + 1] - skirt;
      pos[sv * 3 + 2] = pos[v * 3 + 2];
      nor[sv * 3] = nor[v * 3];
      nor[sv * 3 + 1] = nor[v * 3 + 1];
      nor[sv * 3 + 2] = nor[v * 3 + 2];
      for (let c = 0; c < 4; c++) {
        surf[sv * 4 + c] = surf[v * 4 + c];
        misc[sv * 4 + c] = misc[v * 4 + c];
      }
      sv++;
    }
  }

  // Indices: crest-following diagonals for the grid, then the shared skirt pattern.
  let p = 0;
  const row = n + 1;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      const ka = (2 * j + PAD) * W2 + (2 * i + PAD);
      const ad = splitAlongAD(V[a], V[b], V[c], V[d], H[ka + W2 + 1]);
      if (ad) {
        index[p++] = a;
        index[p++] = c;
        index[p++] = d;
        index[p++] = a;
        index[p++] = d;
        index[p++] = b;
      } else {
        index[p++] = a;
        index[p++] = c;
        index[p++] = b;
        index[p++] = b;
        index[p++] = c;
        index[p++] = d;
      }
    }
  }
  writeSkirtIndices(index, p, n);
  return { buffers: { pos, nor, surf, misc, detail, index }, minY: minY - deepest, maxY };
}

function writeSkirtIndices(idx, start, n) {
  let p = start;
  const row = n + 1;
  const borderIndex = (edge, k) => {
    if (edge === 0) return k;
    if (edge === 1) return k * row + n;
    if (edge === 2) return n * row + (n - k);
    return (n - k) * row;
  };
  const base = row * row;
  for (let edge = 0; edge < 4; edge++) {
    for (let k = 0; k < n; k++) {
      const g0 = borderIndex(edge, k);
      const g1 = borderIndex(edge, k + 1);
      const s0 = base + edge * row + k;
      const s1 = s0 + 1;
      // Both windings so the skirt hides cracks from either side.
      idx[p++] = g0;
      idx[p++] = s0;
      idx[p++] = g1;
      idx[p++] = g1;
      idx[p++] = s0;
      idx[p++] = s1;
      idx[p++] = g0;
      idx[p++] = g1;
      idx[p++] = s0;
      idx[p++] = g1;
      idx[p++] = s1;
      idx[p++] = s0;
    }
  }
  return p;
}

/**
 * Regular index buffer (b-c diagonals) for tiles with n segments, kept for callers that
 * want a shared buffer. The skirt vertex order matches buildTileData.
 * @param {number} n
 * @returns {Uint16Array|Uint32Array}
 */
export function buildTileIndices(n) {
  const vc = tileVertexCount(n);
  const idx = vc > 65535 ? new Uint32Array(tileIndexCount(n)) : new Uint16Array(tileIndexCount(n));
  let p = 0;
  const row = n + 1;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * row + i;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      idx[p++] = a;
      idx[p++] = c;
      idx[p++] = b;
      idx[p++] = b;
      idx[p++] = c;
      idx[p++] = d;
    }
  }
  writeSkirtIndices(idx, p, n);
  return idx;
}

/**
 * Water depth (metres below WATER_LEVEL, 0 on dry ground) on an n x n grid of texel centres
 * covering the square [cx - r, cx + r] x [cz - r, cz + r]: the oasis water's shallows.
 * @param {number} cx
 * @param {number} cz
 * @param {number} r
 * @param {number} n
 */
export function buildWaterDepth(cx, cz, r, n) {
  const out = new Float32Array(n * n);
  const step = (2 * r) / n;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const h = sampleTerrain(cx - r + (i + 0.5) * step, cz - r + (j + 0.5) * step).h;
      out[j * n + i] = Math.max(0, WATER_LEVEL - h);
    }
  }
  return out;
}

/** Transferable buffers of a TileBuffers object. */
export function tileTransfer(b) {
  return [b.pos.buffer, b.nor.buffer, b.surf.buffer, b.misc.buffer, b.detail.buffer, b.index.buffer];
}

// Worker entry point (only when running as a worker).
const isWorker = typeof self !== 'undefined' && typeof self.postMessage === 'function' && typeof window === 'undefined';
if (isWorker) {
  self.onmessage = (ev) => {
    const m = ev.data;
    if (m.type === 'waterDepth') {
      const depth = buildWaterDepth(m.cx, m.cz, m.r, m.n);
      self.postMessage({ type: 'waterDepth', depth }, [depth.buffer]);
      return;
    }
    if (m.type !== 'build') return;
    const { buffers, minY, maxY } = buildTileData(m.x0, m.z0, m.size, m.n, m.reuse || null);
    self.postMessage({ type: 'built', id: m.id, buffers, minY, maxY }, tileTransfer(buffers));
  };
}
