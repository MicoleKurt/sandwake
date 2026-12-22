/**
 * Terrain tile builder. Runs in a Web Worker (and on the main thread as a fallback).
 *
 * A tile is an (n+1) x (n+1) vertex grid of `size` metres with its min corner at (x0, z0),
 * followed by 4 * (n+1) skirt vertices hanging below the border to hide LOD cracks.
 * Positions are local to the tile corner (better float precision); the mesh is placed at
 * (x0, 0, z0). Attributes:
 *   position Float32 x3, normal Float32 x3,
 *   aSurf    Uint8 x4 normalised (rock, salt, red, dark),
 *   aLook    Uint8 x4 normalised (look-terrain T1a / T3): x form height / 16 m (the shader
 *            derives the 2-6 m gate and the 6-14 m big-dune weight), y interdune floor, z height on the dune (0.5 = neutral on pans), w lag gravel,
 *   aLook2   Uint8 x4 normalised (v2-terrain M2): x slip-face weight (S.lee, [1 2 1] blurred),
 *            y ripple turn: atan(1.2 dot(grad h, across-wind)) clamped to +-35 degrees, mapped
 *            to 0..1 (0.5 = straight across the wind); z, w free (0),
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
const lagNoise = createNoise(0x1a6e);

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
 * @property {Uint8Array} look
 * @property {Uint8Array} look2
 * @property {Uint16Array} detail  half floats, detailSize(n)^2 * 4
 * @property {Uint16Array|Uint32Array} index
 */

/** Scratch grids per n (with a one-sample border), reused between builds. */
const scratch = new Map();

function scratchFor(n) {
  let s = scratch.get(n);
  if (!s) {
    const W2 = 2 * n + 1 + 2 * PAD;
    s = {
      H: new Float64Array(W2 * W2),
      R: new Float32Array(W2 * W2),
      V: new Float64Array((n + 1) * (n + 1)),
      // look-terrain T1a: I1 form data per half-spacing sample, and smoothed heights.
      F: new Float32Array(W2 * W2),
      RL: new Float32Array(W2 * W2),
      P: new Float32Array(W2 * W2),
      LG: new Float32Array(W2 * W2),
      LE: new Float32Array(W2 * W2),
      HS: new Float64Array(W2 * W2),
    };
    scratch.set(n, s);
  }
  return s;
}

function ss(e0, e1, v) {
  const t = v <= e0 ? 0 : v >= e1 ? 1 : (v - e0) / (e1 - e0);
  return t * t * (3 - 2 * t);
}

/** v2-terrain M2: greatest ripple turn off the across-wind line, radians (35 degrees). */
export const RIPPLE_TURN_MAX = (35 * Math.PI) / 180;

/** Vertex spacing (m) up to which cliff vertices slide onto riser edges (T8). */
export const CLIFF_SPACING = 2;
const CLIFF_STEPS = 8;
const cliffH = new Float64Array(CLIFF_STEPS + 3);
/** Vertices moved onto riser edges by the last build (tests and stats). */
let cliffMoved = 0;
/** @returns {number} vertices moved onto riser edges by the last buildTileData() call */
export function lastCliffMoves() {
  return cliffMoved;
}

/** Detail spacing (m) from which detail slopes come from [1 2 1]-smoothed heights. */
export const SMOOTH_SLOPE_SPACING = 2;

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
  const look = ok && reuse.look && reuse.look.length === vc * 4 ? reuse.look : new Uint8Array(vc * 4);
  const look2 = ok && reuse.look2 && reuse.look2.length === vc * 4 ? reuse.look2 : new Uint8Array(vc * 4);
  const detail = ok ? reuse.detail : new Uint16Array(M * M * 4);
  const index = ok ? reuse.index : vc > 65535 ? new Uint32Array(ic) : new Uint16Array(ic);

  const e = size / n;
  const h2 = e / 2; // detail spacing
  const W2 = 2 * n + 1 + 2 * PAD; // padded detail grid
  const { H, R, V, F, RL, P, LG, HS, LE } = scratchFor(n);
  const snap = e >= CREST_SNAP_SPACING;
  let minY = Infinity;
  let maxY = -Infinity;
  cliffMoved = 0;

  for (let j = 0; j < W2; j++) {
    const z = z0 + (j - PAD) * h2;
    for (let i = 0; i < W2; i++) {
      const x = x0 + (i - PAD) * h2;
      const s = sampleTerrain(x, z);
      const k = j * W2 + i;
      H[k] = s.h;
      R[k] = s.rock - s.sandTop;
      F[k] = s.form;
      RL[k] = s.relief;
      P[k] = s.pot;
      LG[k] = s.lag;
      LE[k] = s.lee;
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

  // Coarse tiles: detail slopes from heights smoothed with a [1 2 1] / 4 kernel per axis, so
  // forms narrower than the sample spacing do not alias into beaded lines (look-terrain T1a).
  const smooth = h2 >= SMOOTH_SLOPE_SPACING;
  if (smooth) {
    for (let j = 1; j < W2 - 1; j++) {
      for (let i = 1; i < W2 - 1; i++) {
        const k = j * W2 + i;
        const r0 = H[k - W2 - 1] + 2 * H[k - W2] + H[k - W2 + 1];
        const r1 = H[k - 1] + 2 * H[k] + H[k + 1];
        const r2 = H[k + W2 - 1] + 2 * H[k + W2] + H[k + W2 + 1];
        HS[k] = (r0 + 2 * r1 + r2) / 16;
      }
    }
  }
  const HD = smooth ? HS : H;
  // Detail texture: slopes and convexity from the padded half-spacing grid.
  for (let dj = 0; dj < M; dj++) {
    for (let di = 0; di < M; di++) {
      const k = (dj + PAD) * W2 + (di + PAD);
      const hc = H[k];
      const hl = H[k - 1];
      const hr = H[k + 1];
      const hu = H[k - W2];
      const hd = H[k + W2];
      let sx = (HD[k + 1] - HD[k - 1]) / (2 * h2);
      let sz = (HD[k + W2] - HD[k - W2]) / (2 * h2);
      let lap = (4 * hc - hl - hr - hu - hd) / h2;
      // Forms under ~6 m are swells in the shading: where the heightfield still creases
      // them (the brink and narrow lee of a dune that tapers out) slope and convexity are
      // taken over a 4-sample span, blurred [1 2 1] across it, so no winding hairline is
      // shaded onto the sand. Uses only the padded grid, so tile borders agree.
      // Sand only (rock steps and cliffs keep their edges).
      const soft = (1 - ss(5, 9, F[k])) * (1 - ss(-1.0, -0.4, R[k]));
      if (soft > 0) {
        const wx = (H[k + 2 - W2] - H[k - 2 - W2] + 2 * (H[k + 2] - H[k - 2]) + H[k + 2 + W2] - H[k - 2 + W2]) / (16 * h2);
        const wz = (H[k + 2 * W2 - 1] - H[k - 2 * W2 - 1] + 2 * (H[k + 2 * W2] - H[k - 2 * W2]) + H[k + 2 * W2 + 1] - H[k - 2 * W2 + 1]) / (16 * h2);
        const wl = (4 * hc - H[k - 2] - H[k + 2] - H[k - 2 * W2] - H[k + 2 * W2]) / (4 * h2);
        sx += (wx - sx) * soft;
        sz += (wz - sz) * soft;
        lap += (wl - lap) * soft;
      }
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
      // Form gate: dunes over ~4 m (max form over the 3 x 3 half-spacing samples).
      let fm = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) fm = Math.max(fm, F[k + dz * W2 + dx]);
      // v2-terrain M3: only dunes of 6 m and more have crests sharp enough to snap; smaller
      // forms are round now and must not be lifted into welts.
      // Review 2: from 6.5 m, full only over 9 m, and blended (not switched at 0.5), so the
      // snapped rows fade in and do not step into terraces under the skyline.
      const gate = ss(6.5, 9.0, fm);
      // v2-terrain M1: the form blurred [1 2 1] over the vertex spacing in both axes (padded
      // grid only, so neighbouring tiles agree along their borders).
      let fb = 0;
      let lb = 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const w = (2 - Math.abs(dx)) * (2 - Math.abs(dz));
          fb += w * F[k + 2 * dz * W2 + 2 * dx];
          lb += w * LE[k + dz * W2 + dx];
        }
      }
      fb /= 16;
      lb /= 16;
      const v0 = gj * (n + 1) + gi;
      {
        const rl = RL[k];
        const rockAmt = ss(-0.5, 0.3, R[k]);
        const floorT = (1 - ss(0.4, 4.0, rl)) * (1 - rockAmt);
        const pot = P[k];
        const zr = Math.min(1, Math.max(0, rl / Math.max(0.6 * pot, 2)));
        const zt = 0.5 + (zr - 0.5) * ss(4, 12, pot);
        // Lag gravel: region base x floor x a wind-stretched sheet pattern.
        const xw = x0 + gi * e;
        const zw = z0 + gj * e;
        const a = xw * 0.866 + zw * 0.5;
        const c = -xw * 0.5 + zw * 0.866;
        const pn = lagNoise.simplex(a / 240, c / 60) + 0.5 * lagNoise.simplex(a / 90 + 7.3, c / 24 - 2.1);
        const lagT = LG[k] * floorT * ss(-0.1, 0.35, pn);
        // Form height over 16 m (the shader derives the 2-6 m gate and a 6-14 m big-dune weight).
        look[v0 * 4] = q8(fb / 16);
        // v2-terrain M2: slip-face weight and the ripple turn across the local slope.
        const gx = (H[k + 1] - H[k - 1]) / (2 * h2);
        const gz = (H[k + W2] - H[k - W2]) / (2 * h2);
        const across = -gx * 0.5 + gz * 0.866;
        const ang = Math.max(-RIPPLE_TURN_MAX, Math.min(RIPPLE_TURN_MAX, Math.atan(1.2 * across)));
        look2[v0 * 4] = q8(lb);
        look2[v0 * 4 + 1] = q8(0.5 + (0.5 * ang) / RIPPLE_TURN_MAX);
        look2[v0 * 4 + 2] = 0;
        look2[v0 * 4 + 3] = 0;
        look[v0 * 4 + 1] = q8(floorT);
        look[v0 * 4 + 2] = q8(zt);
        look[v0 * 4 + 3] = q8(lagT);
      }
      if (snap && gate > 0.01) {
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
        hv = h0 + (hv - h0) * gate;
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

  // look-terrain T8: crisp terrain cliffs. On fine tiles an interior vertex on a riser
  // (slope > 1.2) next to a tread (slope < 0.5 across the gradient) slides along the
  // gradient onto the largest slope break within +-0.45 spacing, so risers run along
  // triangle edges instead of sawing through them. Border vertices never move.
  if (e <= CLIFF_SPACING) {
    const row = n + 1;
    for (let gj = 1; gj < n; gj++) {
      for (let gi = 1; gi < n; gi++) {
        const k = (2 * gj + PAD) * W2 + (2 * gi + PAD);
        const gx = (H[k + 1] - H[k - 1]) / (2 * h2);
        const gz = (H[k + W2] - H[k - W2]) / (2 * h2);
        const sl = Math.sqrt(gx * gx + gz * gz);
        if (sl <= 1.2) continue;
        const ux = gx / sl;
        const uz = gz / sl;
        // Neighbouring vertices across the gradient (nearest grid direction).
        const si = Math.round(ux);
        const sj = Math.round(uz);
        let flat = false;
        for (let sgn = -1; sgn <= 1; sgn += 2) {
          const kn = k + sgn * (2 * sj * W2 + 2 * si);
          const nx = (H[kn + 1] - H[kn - 1]) / (2 * h2);
          const nz = (H[kn + W2] - H[kn - W2]) / (2 * h2);
          if (nx * nx + nz * nz < 0.25) flat = true;
        }
        if (!flat) continue;
        const x = x0 + gi * e;
        const z = z0 + gj * e;
        const st = (0.9 * e) / (CLIFF_STEPS + 1);
        for (let s = 0; s < CLIFF_STEPS + 3; s++) {
          const t = (s - 1 - CLIFF_STEPS / 2) * st;
          cliffH[s] = sampleTerrain(x + ux * t, z + uz * t).h;
        }
        let best = 0;
        let bt = 0;
        for (let s = 1; s < CLIFF_STEPS + 2; s++) {
          const c = Math.abs(cliffH[s + 1] - 2 * cliffH[s] + cliffH[s - 1]);
          if (c > best) {
            best = c;
            bt = (s - 1 - CLIFF_STEPS / 2) * st;
          }
        }
        if (bt === 0) continue;
        const v = gj * row + gi;
        const nxp = x + ux * bt;
        const nzp = z + uz * bt;
        const sm = sampleTerrain(nxp, nzp);
        pos[v * 3] = gi * e + ux * bt;
        pos[v * 3 + 2] = gj * e + uz * bt;
        pos[v * 3 + 1] = sm.h;
        V[v] = sm.h;
        if (sm.h < minY) minY = sm.h;
        if (sm.h > maxY) maxY = sm.h;
        surf[v * 4] = q8((sm.rock - sm.sandTop + 0.6) / 1.2);
        surf[v * 4 + 1] = q8(sm.salt);
        surf[v * 4 + 2] = q8(sm.red);
        surf[v * 4 + 3] = q8(sm.dark);
        // The look data and the normal follow the vertex too: stale riser values next to
        // re-sampled ones showed as alternating triangles on the risers.
        {
          const rockAmt = ss(-0.5, 0.3, sm.rock - sm.sandTop);
          const zr = Math.min(1, Math.max(0, sm.relief / Math.max(0.6 * sm.pot, 2)));
          look[v * 4] = q8(sm.form / 16);
          look2[v * 4] = q8(sm.lee);
          look[v * 4 + 1] = q8((1 - ss(0.4, 4.0, sm.relief)) * (1 - rockAmt));
          look[v * 4 + 2] = q8(0.5 + (zr - 0.5) * ss(4, 12, sm.pot));
          const above = (sm.h - WATER_LEVEL) / 0.8;
          misc[v * 4 + 1] = q8(sm.tharn * (1 - (above <= 0 ? 0 : above >= 1 ? 1 : above * above * (3 - 2 * above))));
        }
        // (sm is the shared sample object: nothing of it is read below this line.)
        const ndx = (sampleTerrain(nxp + h2, nzp).h - sampleTerrain(nxp - h2, nzp).h) / (2 * h2);
        const ndz = (sampleTerrain(nxp, nzp + h2).h - sampleTerrain(nxp, nzp - h2).h) / (2 * h2);
        const ninv = 1 / Math.sqrt(ndx * ndx + 1 + ndz * ndz);
        nor[v * 3] = -ndx * ninv;
        nor[v * 3 + 1] = ninv;
        nor[v * 3 + 2] = -ndz * ninv;
        cliffMoved++;
      }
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
        look[sv * 4 + c] = look[v * 4 + c];
        look2[sv * 4 + c] = look2[v * 4 + c];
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
  return { buffers: { pos, nor, surf, misc, look, look2, detail, index }, minY: minY - deepest, maxY };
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
  return [b.pos.buffer, b.nor.buffer, b.surf.buffer, b.misc.buffer, b.look.buffer, b.look2.buffer, b.detail.buffer, b.index.buffer];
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
