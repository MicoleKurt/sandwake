/**
 * Masonry texture array shared by the Beacon Spires, the column ruins and the buildings: nine
 * tileable layers (masonGen.js), 512 x 512 on High and Ultra, 256 x 256 below, one fetch a
 * layer. Generated in code in a worker, layer by layer; a flat grey stands in until a layer
 * arrives. Without workers `pumpMasonry(ms)` does the same work in slices.
 * @module world/structures/masonTex
 */
import * as THREE from 'three';
import { LAYER, LAYERS, packLayer } from './masonGen.js';

export { LAYER, LAYERS, TILE_M, SLOPE_RANGE } from './masonGen.js';

/** @type {{ tex: THREE.DataArrayTexture, n: number, job: Generator | null, worker: Worker | null, done: number } | null} */
let shared = null;
/** Uniform reference every masonry material uses (survives a change of resolution). */
export const masonUniform = { value: /** @type {THREE.DataArrayTexture | null} */ (null) };
/** Progress, for tests, tools and debug. */
export const masonState = {
  get done() {
    return shared?.done ?? 0;
  },
  get ready() {
    return (shared?.done ?? 0) >= LAYERS;
  },
};

/** Order of work: what the player sees first. */
const ORDER = [LAYER.RUBBED, LAYER.CHISEL, LAYER.EATEN, LAYER.PLASTER, LAYER.BRICK, LAYER.CLAW, LAYER.RUBBLE, LAYER.TIMBER, LAYER.CLOTH];

function store(s, layer, data) {
  if (data) s.tex.image.data.set(data, layer * s.n * s.n * 4);
  s.tex.addLayerUpdate(layer);
  s.tex.needsUpdate = true;
  s.done++;
}

function* fill(s) {
  for (const l of ORDER) {
    yield* packLayer(l, s.n, s.tex.image.data, l * s.n * s.n * 4);
    store(s, l, null);
    yield;
  }
}

/** Texture size for a quality preset. */
export const masonSize = (preset) => (preset === 'high' || preset === 'ultra' ? 512 : 256);

/**
 * The shared array at a resolution; a different resolution starts a new one and
 * `masonUniform` follows.
 * @param {THREE.WebGLRenderer | null} renderer
 * @param {number} [n]
 */
export function ensureMasonry(renderer, n = 512) {
  if (shared && shared.n === n) return shared.tex;
  shared?.worker?.terminate();
  shared?.tex.dispose();
  const data = new Uint8Array(n * n * 4 * LAYERS);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = 128;
    data[i + 3] = 235;
  }
  const t = new THREE.DataArrayTexture(data, n, n, LAYERS);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = Math.min(n >= 512 ? 8 : 2, renderer?.capabilities?.getMaxAnisotropy?.() ?? 4);
  t.needsUpdate = true;
  const s = { tex: t, n, job: null, worker: null, done: 0 };
  shared = s;
  try {
    if (typeof Worker !== 'undefined') {
      const w = new Worker(new URL('./mason.worker.js', import.meta.url), { type: 'module' });
      s.worker = w;
      w.onmessage = (ev) => {
        if (shared !== s) return;
        store(s, ev.data.layer, ev.data.data);
        if (s.done >= LAYERS) {
          w.terminate();
          s.worker = null;
        }
      };
      w.onerror = () => {
        w.terminate();
        s.worker = null;
        s.done = 0;
        s.job = fill(s);
      };
      w.postMessage({ n, order: ORDER });
    }
  } catch {
    s.worker = null;
  }
  if (!s.worker) s.job = fill(s);
  masonUniform.value = t;
  return t;
}

/** Main-thread fallback: up to `ms` of texture work. @returns {boolean} true when nothing is left to do here */
export function pumpMasonry(ms) {
  if (!shared?.job) return true;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) {
    if (shared.job.next().done) {
      shared.job = null;
      return true;
    }
  }
  return false;
}
