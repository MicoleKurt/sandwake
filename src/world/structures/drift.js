/**
 * Sand among the buildings (v2-structures plan 4.5). The walls of a site are drawn into a grid;
 * sand settles in their lee, banks up on their weather side and fills inside corners, then
 * relaxes to the angle of repose. One grid serves the drawn skin, the ground the player walks
 * on and the sand line on the walls, so nothing floats.
 *
 * Frame: site-local, world-aligned metres; heights over the site's datum.
 * @module world/structures/drift
 */
import { WIND, wallLength, wallTop, noise1 } from './plan.js';

/** tan of the steepest slope the sand holds. */
export const REPOSE = Math.tan((31.5 * Math.PI) / 180);

/**
 * @param {any} site plan record
 * @param {(x: number, z: number) => number} heightAt world height of the bare sand
 */
export function* driftJob(site, heightAt) {
  const cell = site.cell;
  const half = site.r + 6;
  const N = Math.ceil((2 * half) / cell) + 1;
  const terr = new Float32Array(N * N);
  const wall = new Float32Array(N * N);
  const shelter = new Float32Array(N * N).fill(1);
  const dep = new Float32Array(N * N);
  const X = (i) => -half + i * cell;
  for (let j = 0; j < N; j++) {
    if (j % 6 === 5) yield;
    for (let i = 0; i < N; i++) terr[j * N + i] = heightAt(site.x + X(i), site.z + X(j)) - site.y;
  }
  const idx = (x, z) => {
    const i = Math.round((x + half) / cell), j = Math.round((z + half) / cell);
    return i < 0 || j < 0 || i >= N || j >= N ? -1 : j * N + i;
  };
  const stamp = (x, z, top) => {
    const k = idx(x, z);
    if (k >= 0) wall[k] = Math.max(wall[k], top - terr[k]);
  };
  for (const b of site.buildings) {
    for (const w of b.walls) {
      const L = wallLength(w);
      const dx = (w.bx - w.ax) / L, dz = (w.bz - w.az) / L;
      for (let s = 0; s <= L; s += cell * 0.4) {
        // Sand blows through a door: no lee behind it.
        if (w.op.some((o) => s > o.s0 && s < o.s1 && o.kind !== 'window' && o.kind !== 'slot')) continue;
        stamp(w.ax + dx * s, w.az + dz * s, w.y0 + wallTop(w, s));
      }
    }
    for (const r of b.roofs) {
      const c = Math.cos(r.yaw), s = Math.sin(r.yaw);
      for (let u = -r.w / 2; u <= r.w / 2; u += cell * 0.5) {
        for (let v = -r.d / 2; v <= r.d / 2; v += cell * 0.5) {
          const k = idx(r.x + u * c - v * s, r.z + u * s + v * c);
          if (k >= 0) shelter[k] = Math.min(shelter[k], 0.12 + 0.88 * r.holes);
        }
      }
    }
    for (const m of b.modules) {
      if (m.type === 'windtower') for (const [a, q] of [[0, 0], [0.8, 0], [-0.8, 0], [0, 0.8], [0, -0.8]]) stamp(m.x + a, m.z + q, m.y + Math.min(5, m.h));
      else if (m.type === 'corbelarch') {
        const c = Math.cos(m.yaw), s = Math.sin(m.yaw);
        for (const sg of [-1, 1]) for (let u = m.span / 2; u <= m.span / 2 + m.wing; u += cell * 0.5) stamp(m.x + sg * u * c, m.z + sg * u * s, m.y + Math.min(4, m.top));
      } else if (m.type === 'cistern') {
        const c = Math.cos(m.yaw), s = Math.sin(m.yaw);
        for (let u = -m.w / 2; u <= m.w / 2; u += cell * 0.5) for (let v = -m.d / 2; v <= m.d / 2; v += cell * 0.5) stamp(m.x + u * c - v * s, m.z + u * s + v * c, m.y + m.h * Math.sqrt(Math.max(0, 1 - (2 * u / m.w) ** 2)));
      } else if (m.type === 'well') stamp(m.x, m.z, m.y + 0.8);
    }
  }
  // Kept clear by hand: doorways and the yard of a place people still use.
  for (const q of site.swept ?? []) {
    for (let a = -q.r; a <= q.r; a += cell * 0.7) for (let b = -q.r; b <= q.r; b += cell * 0.7) {
      const k = idx(q.x + a, q.z + b), e = Math.hypot(a, b) / q.r;
      if (k >= 0 && e < 1) shelter[k] = Math.min(shelter[k], q.k + (1 - q.k) * e * e * e);
    }
  }
  // Plain round obstacles (columns, piers, fallen drums): site-local { x, z, r, h }.
  for (const q of site.stamps ?? []) {
    for (let a = -q.r; a <= q.r; a += cell * 0.5) for (let b = -q.r; b <= q.r; b += cell * 0.5) if (a * a + b * b <= q.r * q.r + 0.01) {
      const k = idx(q.x + a, q.z + b);
      if (k >= 0) wall[k] = Math.max(wall[k], q.h);
    }
  }
  // Settle: look upwind for a wall that shelters the cell, downwind for one that stops the sand.
  const reach = Math.ceil(13 / cell);
  yield;
  const ox = [], oz = [];
  for (let q = 0; q <= reach; q++) {
    ox.push(Math.round(WIND.x * q));
    oz.push(Math.round(WIND.z * q));
  }
  const at = (i, j) => (i < 0 || j < 0 || i >= N || j >= N ? 0 : wall[j * N + i]);
  for (let j = 0; j < N; j++) {
    if (j % 12 === 11) yield;
    for (let i = 0; i < N; i++) {
      const x = X(i), z = X(j);
      const k = j * N + i;
      let d = 0;
      for (let q = 1; q <= reach; q++) {
        const m = q * cell;
        const wa = at(i - ox[q], j - oz[q]);
        if (wa > 0.2) {
          const h = Math.min(4.5, wa);
          const t = 1 - m / (3.6 * h + 0.6);
          if (t > 0) d = Math.max(d, 0.56 * h * Math.pow(t, 1.35));
        }
        if (m < 4) {
          const wb = at(i + ox[q], j + oz[q]);
          if (wb > 0.2) d = Math.max(d, 0.4 * Math.min(3, wb) * Math.exp(-(((m - 0.9) / 1.5) ** 2)));
        }
      }
      // Inside corners fill: walls on several sides.
      let near = 0;
      for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (at(i + Math.round((a * 1.3) / cell), j + Math.round((b * 1.3) / cell)) > 0.4) near++;
      }
      if (near >= 2) d = Math.max(d, 0.55);
      const n = 0.62 + 0.5 * noise1(x * 0.23 + 9, 11) * noise1(z * 0.21 + 5, 17) + 0.36 * noise1((x + z * 0.6) * 0.42, 23);
      const rim = Math.min(1, Math.max(0, (half - 1.5 - Math.hypot(x, z)) / 5));
      dep[k] = d * n * shelter[k] * rim;
    }
  }
  // Two smoothing passes, then relax to the angle of repose (walls hold the sand behind them).
  const tmp = new Float32Array(N * N);
  for (let p = 0; p < 2; p++) {
    tmp.set(dep);
    for (let j = 1; j < N - 1; j++) for (let i = 1; i < N - 1; i++) {
      const k = j * N + i;
      dep[k] = (tmp[k] * 4 + tmp[k - 1] + tmp[k + 1] + tmp[k - N] + tmp[k + N]) / 8;
    }
  }
  const lim = REPOSE * cell;
  for (let p = 0; p < 10; p++) {
    yield;
    for (let j = 1; j < N - 1; j++) {
      for (let i = 1; i < N - 1; i++) {
        const k = j * N + i;
        const y = terr[k] + dep[k];
        for (const o of [1, -1, N, -N]) {
          const e = y - (terr[k + o] + dep[k + o]) - lim;
          if (e > 0 && dep[k] > 0) dep[k] = Math.max(0, dep[k] - e * 0.5);
        }
      }
    }
  }
  const lerp = (f, x, z) => {
    const u = Math.min(N - 1.001, Math.max(0, (x + half) / cell)), v = Math.min(N - 1.001, Math.max(0, (z + half) / cell));
    const i = Math.floor(u), j = Math.floor(v), a = u - i, b = v - j, k = j * N + i;
    const p = f[k] + (f[k + 1] - f[k]) * a, q = f[k + N] + (f[k + N + 1] - f[k + N]) * a;
    return p + (q - p) * b;
  };
  const depth = (x, z) => (Math.abs(x) >= half || Math.abs(z) >= half ? 0 : lerp(dep, x, z));
  return {
    N, cell, half, terr, dep, wall,
    /** Depth of blown sand over the terrain at a local point (m). */
    depth,
    /** Top of the sand (m over the datum). */
    top: (x, z) => lerp(terr, x, z) + lerp(dep, x, z),
  };
}

/** The whole job at once (tests, tools). */
export function createDrift(site, heightAt) {
  const g = driftJob(site, heightAt);
  let r = g.next();
  while (!r.done) r = g.next();
  return r.value;
}

/**
 * The drawn sand of a site: cells with blown sand on them, rim tucked under the terrain.
 * @param {ReturnType<typeof createDrift>} g
 * @returns {{ position: Float32Array, normal: Float32Array, index: Uint32Array }}
 */
export function driftMesh(g) {
  const { N, cell, half, terr, dep } = g;
  const map = new Int32Array(N * N).fill(-1);
  const pos = [], nor = [], idx = [];
  const EPS = 0.025;
  const Y = (k) => (dep[k] > EPS ? terr[k] + dep[k] : terr[k] - 0.09);
  const vert = (i, j) => {
    const k = j * N + i;
    if (map[k] >= 0) return map[k];
    const il = Math.max(0, i - 1), ir = Math.min(N - 1, i + 1), jd = Math.max(0, j - 1), ju = Math.min(N - 1, j + 1);
    const hx = (terr[j * N + ir] + dep[j * N + ir] - terr[j * N + il] - dep[j * N + il]) / ((ir - il) * cell);
    const hz = (terr[ju * N + i] + dep[ju * N + i] - terr[jd * N + i] - dep[jd * N + i]) / ((ju - jd) * cell);
    const l = Math.hypot(hx, 1, hz);
    map[k] = pos.length / 3;
    pos.push(-half + i * cell, Y(k), -half + j * cell);
    nor.push(-hx / l, 1 / l, -hz / l);
    return map[k];
  };
  for (let j = 0; j + 1 < N; j++) {
    for (let i = 0; i + 1 < N; i++) {
      const k = j * N + i;
      if (dep[k] <= EPS && dep[k + 1] <= EPS && dep[k + N] <= EPS && dep[k + N + 1] <= EPS) continue;
      const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
      // Split along the flatter diagonal.
      if (Math.abs(Y(k) - Y(k + N + 1)) < Math.abs(Y(k + 1) - Y(k + N))) idx.push(a, c, d, a, d, b);
      else idx.push(a, c, b, b, c, d);
    }
  }
  return { position: new Float32Array(pos), normal: new Float32Array(nor), index: new Uint32Array(idx) };
}
