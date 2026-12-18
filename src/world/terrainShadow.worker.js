/**
 * Far terrain self-shadow worker (see terrainShadow.js). Keeps two height levels:
 *   far  - the whole charted region plus a margin, FAR_N^2 samples,
 *   near - NEAR_N^2 samples at NEAR_STEP metres around the camera, re-centred on request.
 * (sent to a sibling worker with setFar, or built here on the first far request)
 * and bakes shadow maps for either. Each result is RGBA half float: RG = this bake (shadow
 * depth d, occluder distance t*), BA = the previous bake of the same level shifted into this
 * bake's rect (the shader blends the two with one fetch).
 * @module world/terrainShadow.worker
 */
import { heightAt } from './heightfield.js';
import { buildHeightLevel, bakeShadowMap, packBakes } from './terrainShadowCore.js';
import { toHalf } from './halfFloat.js';
import { FAR_N, FAR_HALF, NEAR_N, NEAR_STEP, MAX_DIST } from './terrainShadowConfig.js';

let far = null;
let near = null;
/** Previous bake per level: { rg, x0, z0, tanE, ax, az } */
const prev = { near: null, far: null };

function ensureFar() {
  if (far) return far;
  const step = (2 * FAR_HALF) / FAR_N;
  far = buildHeightLevel(-FAR_HALF + step / 2, -FAR_HALF + step / 2, step, FAR_N, heightAt);
  return far;
}

function finish(which, m, rg, n, step, x0, z0, size, shadowed, t0) {
  const p = m.reset ? null : prev[which];
  const ox = p ? Math.round((x0 - p.x0) / step) : 0;
  const oz = p ? Math.round((z0 - p.z0) / step) : 0;
  const data = packBakes(rg, p ? p.rg : null, n, ox, oz);
  const tanA = p ? p.tanE : m.tanE;
  const axA = p ? p.ax : m.ax;
  const azA = p ? p.az : m.az;
  prev[which] = { rg, x0, z0, tanE: m.tanE, ax: m.ax, az: m.az, shadowed };
  const anyA = p ? p.shadowed > 0 : shadowed > 0;
  self.postMessage(
    { type: which, id: m.id, data, rg: rg.slice(), x0, z0, size, tanE: m.tanE, ax: m.ax, az: m.az, tanA, axA, azA, shadowed, anyA, ms: performance.now() - t0 },
    [data.buffer],
  );
}

self.onmessage = (ev) => {
  const m = ev.data;
  const t0 = performance.now();
  if (m.type === 'near') {
    const x0 = m.cx - (NEAR_N / 2 - 0.5) * NEAR_STEP;
    const z0 = m.cz - (NEAR_N / 2 - 0.5) * NEAR_STEP;
    if (!near || near.x0 !== x0 || near.z0 !== z0) near = buildHeightLevel(x0, z0, NEAR_STEP, NEAR_N, heightAt, near ? near.h : undefined);
    const rg = new Uint16Array(NEAR_N * NEAR_N * 2);
    const shadowed = bakeShadowMap(far ? [near, far] : [near], 0, m.ax, m.az, m.tanE, MAX_DIST, rg, toHalf);
    finish('near', m, rg, NEAR_N, NEAR_STEP, x0 - NEAR_STEP / 2, z0 - NEAR_STEP / 2, NEAR_N * NEAR_STEP, shadowed, t0);
  } else if (m.type === 'setFar') {
    far = m.level;
  } else if (m.type === 'far') {
    if (!far) {
      ensureFar();
      // Share the far heights so a near-map worker can see distant occluders.
      self.postMessage({ type: 'farHeights', level: { x0: far.x0, z0: far.z0, step: far.step, n: far.n, h: far.h.slice() } });
    }
    const rg = new Uint16Array(FAR_N * FAR_N * 2);
    const shadowed = bakeShadowMap([far], 0, m.ax, m.az, m.tanE, MAX_DIST, rg, toHalf);
    finish('far', m, rg, FAR_N, (2 * FAR_HALF) / FAR_N, -FAR_HALF, -FAR_HALF, 2 * FAR_HALF, shadowed, t0);
  }
};
