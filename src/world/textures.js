/**
 * Shared procedural terrain textures (no image files). The pixel data is baked by the
 * pure functions in textureBake.js, in a Web Worker so the ~1 s bake never stalls the main
 * thread; the DataTexture objects exist at once (filled with neutral texels) and receive
 * their data when the worker answers. Without workers (tests, old browsers) the bake runs
 * synchronously. Channel layouts are documented in textureBake.js.
 * @module world/textures
 */
import * as THREE from 'three';
import { bakeAll } from './textureBake.js';

export {
  RIPPLE_TILE_M,
  RIPPLE_CRESTS,
  RIPPLE_SLOPE_MAX,
  ROCK_TILE_M,
  ROCK_SLOPE_MAX,
  ROCK_H_MIN,
  ROCKJ_TILE_M,
  ROCK_H_RANGE,
  MACRO_TILE_M,
  MACRO_SLOPE_MAX,
  SALT_TILE_M,
  STRATA_REPEAT_M,
  STRATA_ROWS,
} from './textureBake.js';

/** Neutral texel per texture: flat slope, mid height, no cavity. */
const NEUTRAL = {
  ripple: [128, 128, 0, 128],
  grain: [128, 128, 128, 128],
  macro: [128, 128, 128, 128],
  rock: [128, 128, 128, 0],
  rockJ: [128, 128, 153, 0],
  salt: [255, 128, 128, 128],
  strata: [170, 110, 75, 0],
};

const SIZES = {
  grain: [512, 512],
  macro: [512, 512],
  rock: [512, 512],
  rockJ: [1024, 1024],
  salt: [1024, 1024],
  strata: [4, 2048],
};

function makeTexture(name, w, h) {
  const data = new Uint8Array(w * h * 4);
  const n = NEUTRAL[name];
  for (let i = 0; i < w * h; i++) data.set(n, i * 4);
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = name === 'strata' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.name = `sandwake-${name}`;
  tex.needsUpdate = true;
  return tex;
}

/** Copy baked arrays into the textures. */
function fill(textures, baked) {
  for (const key of Object.keys(baked)) {
    const t = textures[key];
    const b = baked[key];
    if (!t || !b) continue;
    t.image = { data: b.data, width: b.width, height: b.height };
    t.needsUpdate = true;
  }
  textures.ready = true;
}

/**
 * @typedef {Object} TerrainTextures
 * @property {THREE.DataTexture} ripple
 * @property {THREE.DataTexture} grain
 * @property {THREE.DataTexture} macro
 * @property {THREE.DataTexture} rock
 * @property {THREE.DataTexture} rockJ
 * @property {THREE.DataTexture} salt
 * @property {THREE.DataTexture} strata
 * @property {boolean} ready true once the baked data is in place
 */

/** @type {TerrainTextures|null} */
let cached = null;

/**
 * Generate (once) and return the shared procedural textures.
 * @param {THREE.WebGLRenderer} renderer used for the anisotropy limit
 * @param {number} rippleSize ripple texture resolution (512, 1024 or 2048 on High+, bible 9)
 * @returns {TerrainTextures}
 */
export function getTerrainTextures(renderer, rippleSize = 1024) {
  if (cached) return cached;
  const aniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const textures = /** @type {TerrainTextures} */ ({
    ripple: makeTexture('ripple', rippleSize, rippleSize),
    grain: makeTexture('grain', ...SIZES.grain),
    macro: makeTexture('macro', ...SIZES.macro),
    rock: makeTexture('rock', ...SIZES.rock),
    rockJ: makeTexture('rockJ', ...SIZES.rockJ),
    salt: makeTexture('salt', ...SIZES.salt),
    strata: makeTexture('strata', ...SIZES.strata),
    ready: false,
  });
  for (const t of [textures.ripple, textures.grain, textures.macro, textures.rock, textures.rockJ, textures.salt]) t.anisotropy = aniso;
  textures.strata.anisotropy = 1;
  cached = textures;

  let worker = null;
  try {
    if (typeof Worker !== 'undefined') worker = new Worker(new URL('./textures.worker.js', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  if (worker) {
    worker.onmessage = (ev) => {
      fill(textures, ev.data);
      worker.terminate();
    };
    worker.onerror = (err) => {
      console.warn('[textures] bake worker failed, baking on the main thread', err);
      worker.terminate();
      fill(textures, bakeAll(rippleSize));
    };
    worker.postMessage({ rippleSize });
  } else {
    fill(textures, bakeAll(rippleSize));
  }
  return textures;
}
