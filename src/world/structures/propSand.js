/**
 * Blown sand that matches the ground it lies on. The terrain's prop material takes one look
 * for a whole mesh; a drift skin 180 m across needs the look of the ground under every vertex,
 * or its rim shows as a pale patch. This gives the mesh the look as vertex attributes.
 * @module world/structures/propSand
 */
import * as THREE from 'three';

const STEP = 5;

/**
 * Generator (yields between rows): add `aPropLook`, `aPropSurf` and `aPropNoise` to a geometry whose
 * positions are relative to (cx, cz).
 * @param {THREE.BufferGeometry} g @param {number} cx @param {number} cz
 * @param {(x: number, z: number, out?: any) => any} sampleLook terrain look (interface I2)
 */
export function* groundLook(g, cx, cz, sampleLook) {
  const p = g.attributes.position.array;
  let r = 1;
  for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.abs(p[i]), Math.abs(p[i + 2]));
  // A coarse grid of samples (the terrain's own vertices are no closer), read bilinearly.
  const n = Math.ceil((2 * r) / STEP) + 2;
  const grid = new Float32Array(n * n * 9);
  let out;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      out = sampleLook(cx - r + i * STEP, cz - r + j * STEP, out);
      if (!(out.surf[2] >= 0)) throw new Error('groundLook: no ground there');
      grid.set([out.look[0], out.look[1], out.look[2], out.look[3], out.surf[1], out.surf[2], out.surf[3], out.noise[0], out.noise[1]], (j * n + i) * 9);
    }
    if (j % 6 === 5) yield;
  }
  const count = p.length / 3;
  const a = new Uint8Array(count * 4), b = new Uint8Array(count * 4), c = new Uint8Array(count * 4);
  const v = new Float32Array(9);
  for (let i = 0; i < count; i++) {
    const u = (p[i * 3] + r) / STEP, w = (p[i * 3 + 2] + r) / STEP;
    const iu = Math.min(n - 2, Math.floor(u)), iw = Math.min(n - 2, Math.floor(w));
    const fu = u - iu, fw = w - iw;
    const k = (iw * n + iu) * 9;
    for (let q = 0; q < 9; q++) {
      const s = grid[k + q] + (grid[k + 9 + q] - grid[k + q]) * fu, t = grid[k + n * 9 + q] + (grid[k + n * 9 + 9 + q] - grid[k + n * 9 + q]) * fu;
      v[q] = Math.round(Math.min(1, Math.max(0, s + (t - s) * fw)) * 255);
    }
    a.set([v[0], v[1], v[2], v[3]], i * 4);
    b.set([0, v[4], v[5], v[6]], i * 4);
    c.set([v[7], v[8], 0, 0], i * 4);
  }
  g.setAttribute('aPropLook', new THREE.BufferAttribute(a, 4, true));
  g.setAttribute('aPropSurf', new THREE.BufferAttribute(b, 4, true));
  g.setAttribute('aPropNoise', new THREE.BufferAttribute(c, 4, true));
}

/** Make a prop sand material read those attributes instead of its uniforms. */
export function readGroundLook(m) {
  const before = m.onBeforeCompile;
  const key = m.customProgramCacheKey;
  m.onBeforeCompile = function (shader, renderer) {
    before.call(this, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('uniform vec4 uPropSurf;', 'attribute vec4 aPropLook;\nattribute vec4 aPropSurf;\nattribute vec4 aPropNoise;\nuniform vec4 uPropSurf;')
      .replace('vSwSurf = uPropSurf;', 'vSwSurf = aPropSurf;')
      .replace('vec4( 0.0, 0.0, uPropNoise )', 'vec4( 0.0, 0.0, aPropNoise.xy )')
      .replace('vSwLook = uPropLook;', 'vSwLook = aPropLook;');
  };
  m.customProgramCacheKey = () => `${key.call(m)}-ground`;
  return m;
}
