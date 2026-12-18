/**
 * Far terrain self-shadow: pure maths shared by terrainShadow.worker.js and the tests.
 *
 * For a sun with horizontal direction (ax, az) (unit, pointing toward the sun) and
 * elevation tangent tanE, the SHADOW HEIGHT at p is
 *   S(p) = max over t > 0 of  h(p + a t) - t tanE
 * and p is in the terrain's shadow when h(p) < S(p). Each texel stores
 *   R = d = S(p) - h(p)  (metres, > 0 in shadow)
 *   G = t*               (metres, distance to the occluding sample that set the max)
 * so the shader can follow a sun that has moved since the bake without waiting for a new
 * one: d(tanNow) ~= d - t* (tanNow - tanBake), exact while the same occluder dominates and
 * a lower bound otherwise (it can briefly miss a shadow, never invent one).
 * @module world/terrainShadowCore
 */

/**
 * @typedef {Object} HeightLevel
 * @property {number} x0     world x of texel (0, 0) centre
 * @property {number} z0     world z of texel (0, 0) centre
 * @property {number} step   metres between texel centres
 * @property {number} n      texels per side
 * @property {Float32Array} h heights, row-major (z rows)
 */

/**
 * Fill a height level from a height function.
 * @param {number} x0
 * @param {number} z0
 * @param {number} step
 * @param {number} n
 * @param {(x: number, z: number) => number} heightFn
 * @param {Float32Array} [out]
 * @returns {HeightLevel}
 */
export function buildHeightLevel(x0, z0, step, n, heightFn, out) {
  const h = out && out.length === n * n ? out : new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    const z = z0 + j * step;
    for (let i = 0; i < n; i++) h[j * n + i] = heightFn(x0 + i * step, z);
  }
  return { x0, z0, step, n, h };
}

/**
 * Bilinear height from the first level that contains (x, z); the last level is clamped.
 * @param {HeightLevel[]} levels finest first
 * @param {number} x
 * @param {number} z
 */
export function sampleLevels(levels, x, z) {
  for (let l = 0; l < levels.length; l++) {
    const L = levels[l];
    let fx = (x - L.x0) / L.step;
    let fz = (z - L.z0) / L.step;
    const last = l === levels.length - 1;
    if (!last && (fx < 0 || fz < 0 || fx > L.n - 1 || fz > L.n - 1)) continue;
    if (fx < 0) fx = 0;
    if (fz < 0) fz = 0;
    if (fx > L.n - 1.001) fx = L.n - 1.001;
    if (fz > L.n - 1.001) fz = L.n - 1.001;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const k = j * L.n + i;
    const a = L.h[k];
    const b = L.h[k + 1];
    const c = L.h[k + L.n];
    const d = L.h[k + L.n + 1];
    return a + (b - a) * tx + (c - a) * tz + (a - b - c + d) * tx * tz;
  }
  return 0;
}

/**
 * Shadow height march for one point.
 * @param {HeightLevel[]} levels
 * @param {number} x
 * @param {number} z
 * @param {number} h0 height at the point
 * @param {number} ax sun direction x (horizontal unit vector toward the sun)
 * @param {number} az sun direction z
 * @param {number} tanE sun elevation tangent (> 0)
 * @param {number} t0 first step, metres
 * @param {number} maxDist march length, metres
 * @param {number} hMax highest terrain anywhere (early exit)
 * @param {number[]} out [d, tStar]
 */
export function marchShadow(levels, x, z, h0, ax, az, tanE, t0, maxDist, hMax, out) {
  let best = -1e9;
  let tBest = 0;
  let t = t0;
  let step = t0;
  while (t <= maxDist) {
    // Nothing further along can rise above the best value found so far.
    if (hMax - t * tanE <= best) break;
    const v = sampleLevels(levels, x + ax * t, z + az * t) - t * tanE;
    if (v > best) {
      best = v;
      tBest = t;
    }
    step *= 1.1;
    t += step;
  }
  out[0] = best - h0;
  out[1] = tBest;
  return out;
}

/**
 * Bake a shadow map for the texel grid of `level` (texel centres = height samples).
 * @param {HeightLevel[]} levels finest first; levels[target] is the grid to bake
 * @param {number} target index of the level to bake
 * @param {number} ax
 * @param {number} az
 * @param {number} tanE
 * @param {number} maxDist
 * @param {Uint16Array} out RG half floats, n * n * 2
 * @param {(v: number) => number} toHalf
 * @returns {number} texels in (or within 1 m of) shadow; 0 lets the shader skip the map
 */
export function bakeShadowMap(levels, target, ax, az, tanE, maxDist, out, toHalf) {
  const L = levels[target];
  let hMax = -1e9;
  for (const lv of levels) for (let k = 0; k < lv.h.length; k++) if (lv.h[k] > hMax) hMax = lv.h[k];
  const res = [0, 0];
  // March from slightly finer than a texel so neighbouring texels see their own crest.
  const t0 = L.step * 0.75;
  const tan = Math.max(tanE, 1e-3);
  let shadowed = 0;
  for (let j = 0; j < L.n; j++) {
    const z = L.z0 + j * L.step;
    for (let i = 0; i < L.n; i++) {
      const x = L.x0 + i * L.step;
      const k = j * L.n + i;
      marchShadow(levels, x, z, L.h[k], ax, az, tan, t0, maxDist, hMax, res);
      // Deep lit values carry no information; clamp to keep the half floats tidy.
      if (res[0] > -1) shadowed++;
      out[k * 2] = toHalf(Math.max(-500, Math.min(2000, res[0])));
      out[k * 2 + 1] = toHalf(res[1]);
    }
  }
  return shadowed;
}

/**
 * Sun elevation tangent and horizontal direction from a sun direction vector.
 * @param {{x: number, y: number, z: number}} sunDir
 * @returns {{ ax: number, az: number, tanE: number }}
 */
export function sunParams(sunDir) {
  const hl = Math.hypot(sunDir.x, sunDir.z);
  if (hl < 1e-5) return { ax: 1, az: 0, tanE: 1e3 };
  return { ax: sunDir.x / hl, az: sunDir.z / hl, tanE: sunDir.y / hl };
}

/**
 * Pack the newest bake (RG) and the previous bake (BA) of one level into a single RGBA half
 * texture, so the shader blends two bakes with one fetch. The previous bake is shifted by
 * whole texels (ox, oz) = (new origin - old origin) / texel; texels it does not cover repeat
 * the new bake.
 * @param {Uint16Array} cur RG halves, n * n * 2
 * @param {Uint16Array|null} prev RG halves of the previous bake, or null
 * @param {number} n
 * @param {number} ox
 * @param {number} oz
 * @param {Uint16Array} [out] RGBA halves, n * n * 4
 * @returns {Uint16Array}
 */
export function packBakes(cur, prev, n, ox, oz, out) {
  const o = out && out.length === n * n * 4 ? out : new Uint16Array(n * n * 4);
  for (let j = 0; j < n; j++) {
    const pj = j + oz;
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const pi = i + ox;
      o[k * 4] = cur[k * 2];
      o[k * 4 + 1] = cur[k * 2 + 1];
      if (prev && pi >= 0 && pj >= 0 && pi < n && pj < n) {
        const q = pj * n + pi;
        o[k * 4 + 2] = prev[q * 2];
        o[k * 4 + 3] = prev[q * 2 + 1];
      } else {
        o[k * 4 + 2] = cur[k * 2];
        o[k * 4 + 3] = cur[k * 2 + 1];
      }
    }
  }
  return o;
}
