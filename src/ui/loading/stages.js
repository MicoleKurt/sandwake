/**
 * The loading stages as data (docs/specs/loading.md L2). Pure.
 *
 * Each stage has a weight (all weights sum to 100), a label shown under the progress line,
 * the share of its weight that finishes inside `boot()` in order (`sync`), the async parts
 * that finish later and are polled (`parts`, relative weights inside the async share), and a
 * stall timeout in seconds (no unit finished in that time: the "taking longer" message).
 * @module ui/loading/stages
 */

/**
 * @typedef {Object} Stage
 * @property {string} id
 * @property {string} label
 * @property {number} weight  percent of the whole bar
 * @property {number} sync    0..1 share of the weight reported by wrapped calls
 * @property {Record<string, number>} parts  async parts and their relative weights
 * @property {number} timeout seconds without progress before the stall message
 */

/**
 * Weights from measured cold loads of the built game (headless Chrome, D3D11, shared busy
 * machine; per-unit times in `__sandwakeLoad.units`, docs/notes/v2-loading.md). The system
 * creation inside boot now takes 3 to 4 s; terrain tiles and the scatter build finish at
 * 8 to 16 s; the rock bake programs compile beside them in 2 to 4 s on a cold start (they took
 * 30 to 65 s before `singleCallSite` in core/preload-bakes.js). Should they take long again
 * on some device, that wait ends after everything else, so its weight is kept small and it has
 * its own step line (BAKE_WAIT_LABEL).
 * Terrain part `saved`: the ground at a saved spot, about two tiles for every three of the title
 * view. Without a save there is nothing to build and it follows `tiles`, so the bar runs as before.
 * @type {ReadonlyArray<Stage>}
 */
export const STAGES = Object.freeze([
  { id: 'module', label: 'Downloading the game', weight: 2, sync: 1, parts: {}, timeout: 30 },
  { id: 'engine', label: 'Starting the renderer', weight: 2, sync: 1, parts: {}, timeout: 15 },
  { id: 'terrain', label: 'Shaping the dunes', weight: 18, sync: 0.2, parts: { tiles: 3, saved: 2 }, timeout: 60 },
  { id: 'textures', label: 'Baking sand and stone', weight: 16, sync: 0.05, parts: { sand: 8, near: 4, far: 4, rock: 24 }, timeout: 75 },
  { id: 'scenery', label: 'Raising rock, ruins and beacons', weight: 17, sync: 0.3, parts: { dressing: 1, scatter: 1 }, timeout: 90 },
  { id: 'waker', label: 'Waking the Waker', weight: 3, sync: 1, parts: {}, timeout: 45 },
  { id: 'caller', label: 'Dressing the Caller', weight: 8, sync: 0.4, parts: { head: 1 }, timeout: 60 },
  { id: 'interface', label: 'Drawing the chart', weight: 8, sync: 0.4, parts: { chart: 1 }, timeout: 60 },
  { id: 'audio', label: 'Tuning the wind', weight: 1, sync: 1, parts: {}, timeout: 20 },
  { id: 'shaders', label: 'Preparing light and shadow', weight: 15, sync: 0, parts: { programs: 3, uploads: 1 }, timeout: 90 },
  { id: 'frames', label: 'Rehearsing the first moments', weight: 10, sync: 0, parts: { first: 15, groups: 45, quiet: 25, title: 15 }, timeout: 60 },
].map((s) => Object.freeze({ ...s, parts: Object.freeze(s.parts) })));

/**
 * The step line while the loader waits for the recorded rock bake programs to compile (only
 * when they are slower than everything else; nothing else is left by then).
 */
export const BAKE_WAIT_LABEL = 'Compiling stone detail';

/**
 * The secondary line under the step name. `first`: on a first visit (no finished load stored
 * in this browser) once the load has run for HINT_FIRST_S seconds, or while it waits for a
 * shader compile or stalls; `slow`: on a later visit
 * when the percentage has not moved for HINT_AFTER_S seconds.
 */
export const HINTS = Object.freeze({
  first: 'First visit: the graphics are prepared once, which can take a minute. Later visits start faster.',
  slow: 'Preparing the graphics can take a minute on some devices.',
});

/** Seconds without a new percent before the slow hint shows. */
export const HINT_AFTER_S = 8;

/** Seconds into a first visit before its hint shows (a fast machine never sees it). */
export const HINT_FIRST_S = 8;

/**
 * Which hint to show (pure).
 * @param {{ firstVisit: boolean, waiting: boolean, stalledS: number, elapsedS?: number }} s
 * @returns {string}
 */
export function hintFor({ firstVisit, waiting, stalledS, elapsedS = 0 }) {
  if (firstVisit && (waiting || stalledS > HINT_AFTER_S || elapsedS > HINT_FIRST_S)) return HINTS.first;
  if (stalledS > HINT_AFTER_S) return HINTS.slow;
  return '';
}

/** @param {string} id */
export function stageById(id) {
  return STAGES.find((s) => s.id === id) ?? null;
}

/**
 * The stage a percentage falls in (cumulative weights), for `?loadhold=N`.
 * @param {number} n percent 0..100
 * @param {ReadonlyArray<Stage>} [stages]
 */
export function stageAtPercent(n, stages = STAGES) {
  let acc = 0;
  for (const s of stages) {
    acc += s.weight;
    if (n < acc) return s;
  }
  return null; // 100: ready
}
