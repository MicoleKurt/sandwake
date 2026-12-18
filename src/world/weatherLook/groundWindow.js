/**
 * Camera-centred terrain height textures (spec item 0): two square levels stored toroidally
 * (texel (i, j) holds world cell (i, j) modulo N), filled from `heightAt` a bounded number of
 * cells per frame, nearest first. Shells hug the ground with them, sprites fade into the sand
 * and crest plumes stay above the slip face, without a scene depth texture.
 * @module world/weatherLook/groundWindow
 */
import * as THREE from 'three';

/** Texels per side of a level. */
export const GW_N = 128;
/** Cell sizes (m) of the near and far levels. */
export const GW_NEAR_CELL = 0.5;
export const GW_FAR_CELL = 2.5;

/** Texel index holding world cell `c` (toroidal). */
export const cellToTexel = (c, n = GW_N) => ((c % n) + n) % n;

/**
 * One level's pure bookkeeping: which world cell every texel holds, and the scan that finds
 * the missing cells nearest the centre first.
 * @param {number} n
 */
export function createLevelState(n = GW_N) {
  const cellX = new Int32Array(n * n).fill(0x7fffffff);
  const cellZ = new Int32Array(n * n).fill(0x7fffffff);
  const half = n >> 1;
  const st = {
    n,
    cx: 0,
    cz: 0,
    /** first Chebyshev ring that may still hold a gap */
    ring: 0,
    filled: 0,
    cellX,
    cellZ,
    /** Move the window centre to cell (cx, cz). */
    center(cx, cz) {
      if (cx === st.cx && cz === st.cz) return;
      // Every ring that was complete round the old centre is complete round the new one, less
      // the distance moved: the scan resumes there instead of walking the whole window again.
      // (The window is [c - half, c + half - 1], so on its high sides the last full ring is
      // half - 1: a complete window counts as `half` complete rings here.)
      const moved = Math.max(Math.abs(cx - st.cx), Math.abs(cz - st.cz));
      st.cx = cx;
      st.cz = cz;
      st.ring = Math.max(0, Math.min(st.ring, half) - moved);
    },
    /** Forget everything (teleport). */
    clear() {
      cellX.fill(0x7fffffff);
      cellZ.fill(0x7fffffff);
      st.ring = 0;
      st.filled = 0;
    },
    /** True if the texel for cell (x, z) holds that cell. */
    has(x, z) {
      const k = cellToTexel(z, n) * n + cellToTexel(x, n);
      return cellX[k] === x && cellZ[k] === z;
    },
    /**
     * Find up to `budget` missing cells, nearest rings first; `write(x, z, texelIndex)` fills
     * each. Returns how many were written.
     */
    fill(budget, write) {
      let done = 0;
      // The window is [c - half, c + half - 1]: the last ring exists only on its low sides.
      const xHi = st.cx + half - 1;
      const zHi = st.cz + half - 1;
      for (let r = st.ring; r <= half && done < budget; r++) {
        let gap = false;
        const x0 = st.cx - r;
        const x1 = st.cx + r;
        const z0 = st.cz - r;
        const z1 = st.cz + r;
        for (let z = z0; z <= z1 && done < budget; z++) {
          const edge = z === z0 || z === z1;
          const step = edge || r === 0 ? 1 : x1 - x0;
          if (z > zHi) break;
          for (let x = x0; x <= x1 && done < budget; x += step) {
            if (x > xHi) break;
            const k = cellToTexel(z, n) * n + cellToTexel(x, n);
            if (cellX[k] !== x || cellZ[k] !== z) {
              cellX[k] = x;
              cellZ[k] = z;
              write(x, z, k);
              done++;
              gap = true;
            }
            if (step === 0) break;
          }
        }
        // A ring only counts as complete when a full pass over it wrote nothing.
        if (!gap && r === st.ring) st.ring = r + 1;
      }
      st.filled = Math.min(1, st.ring / (half + 1));
      return done;
    },
  };
  return st;
}

/**
 * Cells that enter a window of size n when its centre moves from (ax, az) to (bx, bz).
 * Pure helper used by the tests (the live fill finds them by scanning rings).
 * @returns {Array<[number, number]>}
 */
export function cellsEntering(ax, az, bx, bz, n = GW_N) {
  const half = n >> 1;
  const out = [];
  const inA = (x, z) => x >= ax - half && x < ax + half && z >= az - half && z < az + half;
  for (let z = bz - half; z < bz + half; z++)
    for (let x = bx - half; x < bx + half; x++) if (!inA(x, z)) out.push([x, z]);
  return out;
}

/**
 * The live ground window: two levels (near optional), their textures and uniforms.
 * @param {(x: number, z: number) => number} heightAt
 * @param {{ floatLinear: boolean }} caps
 */
export function createGroundWindow(heightAt, caps) {
  const mk = () => {
    const data = new Float32Array(GW_N * GW_N);
    const tex = new THREE.DataTexture(data, GW_N, GW_N, THREE.RedFormat, THREE.FloatType);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.minFilter = tex.magFilter = caps.floatLinear ? THREE.LinearFilter : THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return { data, tex, st: createLevelState(GW_N), ready: 0 };
  };
  const near = mk();
  const far = mk();
  const gw = {
    near,
    far,
    nearOn: true,
    /** Mark both levels empty (teleport); dependants fade with `ready`. */
    clear() {
      near.st.clear();
      far.st.clear();
      near.ready = far.ready = 0;
    },
    /**
     * Recentre on the camera and fill up to `budget` cells per level.
     * @param {number} x camera x
     * @param {number} z camera z
     * @param {number} budget
     * @param {boolean} nearOn
     */
    update(x, z, budget, nearOn) {
      gw.nearOn = nearOn;
      const lv = nearOn ? [near, far] : [far];
      for (const L of lv) {
        const cell = L === near ? GW_NEAR_CELL : GW_FAR_CELL;
        L.st.center(Math.floor(x / cell), Math.floor(z / cell));
        const wrote = L.st.fill(budget, (cx, cz, k) => {
          L.data[k] = heightAt((cx + 0.5) * cell, (cz + 0.5) * cell);
        });
        if (wrote) L.tex.needsUpdate = true;
        // Dependants fade in as the rings arrive (90% of the window: 28 m near, 140 m far).
        L.ready = Math.min(1, L.st.ring / (GW_N * 0.45));
      }
      if (!nearOn) near.ready = 0;
    },
    /** CPU height from the far level (bilinear, as the GPU), or NaN where not filled. */
    farHeight(x, z) {
      const tx = x / GW_FAR_CELL - 0.5;
      const tz = z / GW_FAR_CELL - 0.5;
      const ix = Math.floor(tx);
      const iz = Math.floor(tz);
      const fx = tx - ix;
      const fz = tz - iz;
      const st = far.st;
      if (!st.has(ix, iz) || !st.has(ix + 1, iz + 1) || !st.has(ix + 1, iz) || !st.has(ix, iz + 1)) return NaN;
      const d = far.data;
      const k = (a, b) => d[cellToTexel(b) * GW_N + cellToTexel(a)];
      const a = k(ix, iz);
      const b = k(ix + 1, iz);
      const c = k(ix, iz + 1);
      const e = k(ix + 1, iz + 1);
      return a + (b - a) * fx + (c - a) * fz + (a - b - c + e) * fx * fz;
    },
    dispose() {
      near.tex.dispose();
      far.tex.dispose();
    },
  };
  return gw;
}

/** GLSL: `groundH(xz)` (needs uGwNear, uGwFar, uGwInfo, uGwCam) and its validity `groundOk`. */
export const GROUND_GLSL = /* glsl */ `
float gwSample( sampler2D t, vec2 xz, float cell ) {
#ifdef GW_MANUAL
	vec2 q = xz / cell - 0.5;
	vec2 i = floor( q );
	vec2 f = q - i;
	float k = 1.0 / ${GW_N.toFixed(1)};
	float a = texture( t, ( i + 0.5 ) * k ).r;
	float b = texture( t, ( i + vec2( 1.5, 0.5 ) ) * k ).r;
	float c = texture( t, ( i + vec2( 0.5, 1.5 ) ) * k ).r;
	float d = texture( t, ( i + 1.5 ) * k ).r;
	return mix( mix( a, b, f.x ), mix( c, d, f.x ), f.y );
#else
	return texture( t, xz / ( cell * ${GW_N.toFixed(1)} ) ).r;
#endif
}
// uGwInfo: near ready, far ready, unused, unused. uGwCam: camera xz.
float groundH( vec2 xz ) {
	float d = length( xz - uGwCam );
	float hf = gwSample( uGwFar, xz, ${GW_FAR_CELL.toFixed(2)} );
	if ( uGwInfo.x <= 0.0 || d > 28.0 ) return hf;
	float hn = gwSample( uGwNear, xz, ${GW_NEAR_CELL.toFixed(2)} );
	return mix( hn, hf, max( smoothstep( 24.0, 28.0, d ), 1.0 - uGwInfo.x ) );
}
float groundOk( vec2 xz ) {
	return uGwInfo.y * ( 1.0 - smoothstep( 135.0, 150.0, length( xz - uGwCam ) ) );
}
`;
